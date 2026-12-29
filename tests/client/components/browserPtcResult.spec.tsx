// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {createElement as h} from 'react'
import {describe, test} from 'vitest'
import type {ConversationNodeLike} from '../../../src/client/seats'
import type {SurfaceNode} from '../../../src/shared/types'
import {assertElementCount, click, flush, mount, query, queryAll, text} from '../helpers/kit'
import {Browser, catRow, node, props, tl} from './browserHarness'

function runNode(seq: number, tool = 'run_code'): SurfaceNode {
  return {...node(seq, 'tool', 64), tool, err: false}
}

function toolConv(seq: number, over: Partial<ConversationNodeLike> = {}): ConversationNodeLike {
  return {
    kind: 'tool-result',
    seq,
    call: {name: 'run_code', argsRaw: JSON.stringify({code: 'await tools.read({file_path: "/ws/src/a.ts"})', description: 'Read source'})},
    content: [{type: 'text', text: 'INSPECTED MODEL TEXT'}],
    isError: false,
    ...over,
  }
}

async function mountOne(toolSurface: SurfaceNode, conv: ConversationNodeLike, workspace = '/ws') {
  const data = tl({current: {system: 0, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 64, total: 64}, nodes: [toolSurface]})
  const m = await mount(h(Browser, props({data, convNodes: [conv], workspace})))
  await click(catRow(m, 'tool'))
  await flush()
  return m
}

describe('browser run_code result details', () => {
  test('non-PTC tool results render unchanged without the inner/model switcher', async () => {
    const m = await mountOne(
      {...node(31, 'tool', 20), tool: 'read'},
      {kind: 'tool-result', seq: 31, call: {name: 'read', argsRaw: '{"file_path":"/a"}'}, content: [{type: 'text', text: 'plain content'}]},
    )
    assertElementCount(m.container, '.lc-ptc-bar', 0)
    assert.ok(text(query(m.container, '.lc-br-content')).includes('plain content'))
    await m.unmount()
  })

  test('inner view renders per-tool cards, statuses, durations, nested calls and toggles to model view', async () => {
    const subCalls: unknown[] = [
      {
        kind: 'tool-result',
        seq: 11,
        callId: 'sub-read',
        name: 'read',
        callTime: 100,
        time: 250,
        isError: false,
        call: {name: 'read', argsRaw: JSON.stringify({file_path: '/ws/src/a.ts'})},
        content: [{type: 'text', text: 'INNER READ BODY'}],
        subCalls: [
          {
            kind: 'tool-result',
            seq: 12,
            callId: 'sub-grep',
            name: 'grep',
            callTime: 170,
            time: 180,
            isError: false,
            call: {name: 'grep', argsRaw: '{"pattern":"x"}'},
            content: [{type: 'text', text: 'NESTED GREP HIT'}],
          },
        ],
      },
      {phase: 'start', callId: 'live-pwsh', name: 'pwsh', argsRaw: JSON.stringify({command: 'npm test', description: 'Run unit tests'}), time: 120},
      {kind: 'tool-result', seq: 13, name: 'grepStopped', error: {code: 'interrupted'}, content: [], callTime: 100},
      {
        kind: 'tool-result',
        seq: 14,
        call: {name: 'bash', argsRaw: '{"command":"bad"}'},
        isError: false,
        content: [{type: 'text', text: 'oops\n[exit code: 7]'}],
        error: {code: 'E_FAIL', reason: 'bad input'},
      },
      {kind: 'tool-result', seq: 15, call: {name: 'custom', argsRaw: '{}'}, error: {name: 'NamedOnly'}, content: []},
      {kind: 'tool-result', seq: 16, call: null, argsRaw: '{"a":1}', isError: false, error: {code: 'interrupted', reason: 'user stopped'}},
    ]
    const m = await mountOne(runNode(30), toolConv(30, {subCalls}))
    const barBtns = queryAll(m.container, '.lc-ptc-bar .lc-gran-btn')
    assert.equal(barBtns.length, 2)
    assert.equal(barBtns[0].getAttribute('aria-pressed'), 'true')
    assert.ok(text(barBtns[0]).includes('7'), 'inner badge counts nested sub-calls recursively')
    assert.ok(text(m.container).includes('INNER READ BODY'))
    assert.ok(text(m.container).includes('NESTED GREP HIT'))
    assert.ok(text(m.container).includes('Run unit tests'))
    assert.ok(text(m.container).includes('Interrupted'))
    assert.ok(!text(query(m.container, '.lc-ptc-view')).includes('Running'), 'inner calls of a settled result never show Running')
    assert.ok(text(m.container).includes('E_FAIL · bad input'))
    assert.ok(text(m.container).includes('user stopped'), 'reason preserved while synthetic interrupted code omitted')
    assert.ok(!text(m.container).includes(' · user stopped'), 'interrupted code not duplicated into error line')
    assert.ok(!text(m.container).includes('>interrupted<'), 'raw interrupted code not rendered')
    assert.ok(text(m.container).includes('src/a.ts'), 'path summary relativized to workspace')
    assertElementCount(m.container, '.lc-ptc-sub-nested', 1)
    const cardOf = (headText: string): HTMLElement => queryAll(m.container, '.lc-ptc-sub').find(el => text(query(el, ':scope > .lc-ptc-sub-head')).includes(headText))!
    const namedOnlyCard = cardOf('custom')
    assertElementCount(query(namedOnlyCard, ':scope > .lc-ptc-sub-body'), '.lc-ptc-errline', 0, 'error with only name produces no code/reason line')
    const interruptedCard = cardOf('grepStopped')
    assertElementCount(query(interruptedCard, ':scope > .lc-ptc-sub-body'), '.lc-ptc-errline', 0, 'plain interrupted code produces no raw english line')
    assertElementCount(interruptedCard, ':scope > .lc-ptc-sub-head > .lc-ts-card-meta', 0, 'unsettled call with no end time shows no fabricated duration')
    assertElementCount(cardOf('pwsh'), ':scope > .lc-ptc-sub-head > .lc-ts-card-meta', 0, 'live dangling start shows no duration')
    const bashHead = query(cardOf('bash'), ':scope > .lc-ptc-sub-head')
    assert.ok(text(bashHead).includes('7'), 'non-zero shell exit surfaces exit code even with isError false')
    assert.ok(query(bashHead, '.lc-ts-call-state').className.includes('lc-ts-call-err'), 'non-zero shell exit with isError false renders error badge not green OK')

    await click(barBtns[1])
    assert.equal(barBtns[1].getAttribute('aria-pressed'), 'true')
    const modelText = text(query(m.container, '.lc-ptc-view'))
    assert.ok(modelText.includes('INSPECTED MODEL TEXT'))
    assertElementCount(m.container, '.lc-ptc-note', 0, 'both view notes removed')
    assertElementCount(m.container, '.lc-ptc-sub', 0)
    await click(queryAll(m.container, '.lc-ptc-bar .lc-gran-btn')[0])
    assert.ok(text(m.container).includes('INNER READ BODY'), 'switching back restores inner cards')
    await m.unmount()
  })

  test('auto-opens only the first six inner cards and toggles individual cards on click', async () => {
    const subCalls = Array.from({length: 8}, (_, i) => ({
      kind: 'tool-result',
      seq: 100 + i,
      name: `tool${String(i)}`,
      call: {name: `tool${String(i)}`, argsRaw: '{}'},
      content: [{type: 'text', text: `body${String(i)}`}],
      isError: false,
    }))
    const m = await mountOne(runNode(40), toolConv(40, {subCalls}))
    const heads = queryAll(m.container, '.lc-ptc-sub-head')
    assert.equal(heads.length, 8)
    assert.deepEqual(
      heads.map(h => h.getAttribute('aria-expanded')),
      ['true', 'true', 'true', 'true', 'true', 'true', 'false', 'false'],
    )
    assertElementCount(m.container, '.lc-ptc-sub-body', 6)
    await click(heads[7])
    assert.equal(heads[7].getAttribute('aria-expanded'), 'true')
    assertElementCount(m.container, '.lc-ptc-sub-body', 7)
    await click(heads[0])
    assert.equal(heads[0].getAttribute('aria-expanded'), 'false')
    assertElementCount(m.container, '.lc-ptc-sub-body', 6)
    await m.unmount()
  })

  test('stops deep subcall nesting at the UI depth ceiling and marks count as truncated', async () => {
    let chain: Record<string, unknown> = {kind: 'tool-result', seq: 999, name: 'deepest', call: {name: 'deepest', argsRaw: '{}'}, content: [], isError: false}
    for (let i = 0; i < 12; i++) chain = {kind: 'tool-result', seq: 500 + i, name: `lvl${String(i)}`, call: {name: `lvl${String(i)}`, argsRaw: '{}'}, content: [], isError: false, subCalls: [chain]}
    const m = await mountOne(runNode(50), toolConv(50, {subCalls: [chain]}))
    assertElementCount(m.container, '.lc-ptc-sub', 9, 'depths 0..8 mount, deeper children excluded by normalizer')
    assert.ok(!text(m.container).includes('deepest'))
    const countBadge = query(m.container, '.lc-ptc-bar .lc-kind-n')
    assert.ok(text(countBadge).endsWith('+'), 'truncated tree renders + suffix rather than exact-looking total')
    assert.ok((countBadge.title ?? '').includes('truncated'), 'truncation tooltip explains the cap')
    await m.unmount()
  })

  test('outer-only run_code and cua_run_code show model view first and explain empty inner records', async () => {
    const m = await mountOne(runNode(60, 'cua_run_code'), toolConv(60, {subCalls: undefined}))
    const btns = queryAll(m.container, '.lc-ptc-bar .lc-gran-btn')
    assert.equal(btns[1].getAttribute('aria-pressed'), 'true', 'model view default when zero inner calls')
    assert.ok(text(query(m.container, '.lc-ptc-view')).includes('INSPECTED MODEL TEXT'), 'model body text shown directly without explanatory note')
    await click(btns[0])
    assert.ok(text(query(m.container, '.lc-ptc-view')).includes('No inner tool dispatches are recorded'))
    assertElementCount(m.container, '.lc-ptc-list', 0)
    await m.unmount()
  })

  test('normalizer total and default mode stay consistent with rendered cards on junk or unnamed surfaces', async () => {
    const mJunk = await mountOne(runNode(71, 'run_code'), toolConv(71, {subCalls: [{foo: 1}]}))
    const junkBtns = queryAll(mJunk.container, '.lc-ptc-bar .lc-gran-btn')
    assert.equal(junkBtns[1].getAttribute('aria-pressed'), 'true', 'junk-only subCalls normalize to total 0 -> model default')
    await click(junkBtns[0])
    assert.ok(text(mJunk.container).includes('No inner tool dispatches are recorded'), 'zero normalized cards shows empty note, never blank list')
    await mJunk.unmount()

    const mCustom = await mountOne(runNode(72, 'custom_program'), toolConv(72, {subCalls: [{foo: 1}]}))
    assertElementCount(mCustom.container, '.lc-ptc-bar', 0, 'non-program tool with only junk subCalls stays plain')
    await mCustom.unmount()

    const mUnnamed = await mountOne({...node(73, 'tool', 10)}, toolConv(73, {subCalls: [{phase: 'start', name: 'childOnly', argsRaw: '{}'}], call: null, content: undefined}))
    assert.ok(text(mUnnamed.container).includes('childOnly'))
    const btns = queryAll(mUnnamed.container, '.lc-ptc-bar .lc-gran-btn')
    await click(btns[1])
    assertElementCount(query(mUnnamed.container, '.lc-ptc-view'), '.lc-ptc-note', 0)
    assertElementCount(query(mUnnamed.container, '.lc-ptc-view'), '.lc-ts-call-name', 0, 'outer call card omitted when conv.call is null')
    await mUnnamed.unmount()
  })
  test('inner cards flatten arguments without duplicate tool headers and render plain result/tool-call/other blocks', async () => {
    const subCalls: unknown[] = [
      {
        kind: 'tool-result',
        seq: 80,
        name: 'mixTool',
        callTime: 100,
        time: 130,
        isError: false,
        call: {name: 'mixTool', argsRaw: '{"command":"echo hi"}'},
        content: [
          {type: 'tool-call', name: 'helper', argsRaw: '{"x":1}'},
          {type: 'tool-result', content: [{type: 'text', text: 'NESTED BLOCK TEXT'}]},
          {type: 'custom-block', v: 2},
        ],
      },
      {phase: 'start', callId: 'rawArgsCall', name: 'rawArgsTool', argsRaw: 'positional-raw-args', time: 140},
      {phase: 'start', callId: 'emptyArgsCall', name: 'emptyArgsTool', argsRaw: '{}', time: 150},
    ]
    const m = await mountOne(runNode(90), toolConv(90, {subCalls}))
    assertElementCount(m.container, '.lc-ptc-note', 0)
    assertElementCount(m.container, '.lc-ptc-gran', 0)
    assert.ok(m.container.querySelector('.lc-ptc-bar > .lc-gran') !== null, 'switch group sits directly inside right-aligned bar')
    const firstBody = query(m.container, '.lc-ptc-sub-body')
    assertElementCount(firstBody, ':scope .lc-ptc-sub-args .lc-ts-arg-row', 1, 'arguments rendered directly as key-value rows')
    assert.ok(text(firstBody).includes('echo hi'))
    assertElementCount(firstBody, ':scope > .lc-ts-card', 0, 'no nested bordered card boxes inside inner card body')
    assert.ok(
      queryAll(firstBody, '.lc-ts-plain-head').some(el => text(el).includes('Result')),
      'plain result header keeps label',
    )
    assert.ok(text(firstBody).includes('NESTED BLOCK TEXT'), 'nested tool-result block text rendered')
    assert.ok(text(firstBody).includes('helper'), 'tool-call block inside result rendered')
    const plainToolCall = queryAll(firstBody, '.lc-ts-plain').find(el => text(el).includes('helper'))
    assert.ok(plainToolCall !== undefined, 'tool-call block uses plain header')
    assert.ok(text(firstBody).includes('custom-block'), 'unknown block rendered via plain other section')

    const rawCard = queryAll(m.container, '.lc-ptc-sub').find(el => text(el).includes('rawArgsTool'))!
    assert.equal(query(rawCard, ':scope > .lc-ptc-sub-head').getAttribute('aria-expanded'), 'true')
    assert.ok(text(rawCard).includes('positional-raw-args'), 'raw string args rendered in ToolCallArgs pre')

    const emptyCard = queryAll(m.container, '.lc-ptc-sub').find(el => text(el).includes('emptyArgsTool'))!
    assert.equal(query(emptyCard, ':scope > .lc-ptc-sub-head').getAttribute('aria-expanded'), 'true')
    assertElementCount(emptyCard, '.lc-ts-arg-row', 0, 'empty object args render zero rows')
    await m.unmount()
  })
})
