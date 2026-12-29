// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act, createElement as h} from 'react'
import {describe, test, vi} from 'vitest'
import type {AttachmentKit} from '../../../src/client/components/attachments'
import {AssistantBlocksBody, ProgramCallCard, type CallInnerLoader} from '../../../src/client/components/browserProgramCall'
import type {DetailLabels} from '../../../src/client/components/browserToolCard'
import {makeRichText, type RichKit} from '../../../src/client/components/richText'
import {DICT_EN} from '../../../src/client/i18n'
import type {CallSubCalls} from '../../../src/client/ptcSubCalls'
import {assertElementCount, click, flush, makeKit, mount, query, queryAll, text, until} from '../helpers/kit'
import {Browser, catRow, node, props, silenceFetchWarn, tl} from './browserHarness'

const kit = makeKit('en')
const rich: RichKit = makeRichText(kit)
const labels: DetailLabels = {
  thinking: 'Thinking',
  answer: 'Answer',
  content: 'Content',
  result: 'Result',
  summary: 'Summary',
  other: 'Other',
  lines: n => `${String(n)} lines`,
  callState: () => h('span', null, 'OK'),
}

function makeAtt(recorder?: string[][]): AttachmentKit {
  return {
    Section: ({attachments}) => {
      recorder?.push(attachments.map(a => a.attachmentId))
      return h('div', {className: 'stub-att'}, String(attachments.length))
    },
  }
}

const SAMPLE_SUB_CALLS = [{kind: 'tool-result', seq: 9, callId: 'sub1', call: {name: 'read', argsRaw: '{"file_path":"/a"}'}, content: [{type: 'text', text: 'INNER BODY TEXT'}], isError: false}]

function mountBody(blocks: readonly unknown[], innerByCall?: ReadonlyMap<string, CallSubCalls>, innerLoader?: CallInnerLoader, att: AttachmentKit = makeAtt()) {
  return mount(h(AssistantBlocksBody, {blocks, rich, att, labels, t: kit.t, innerByCall, innerLoader}))
}

describe('AssistantBlocksBody via shared BlocksBody and ProgramCallCard', () => {
  test('renders text/reasoning/non-program tool-call via BlocksBody and program inner cards with code switch', async () => {
    const innerMap = new Map<string, CallSubCalls>([['prog-1', {subCalls: SAMPLE_SUB_CALLS, truncated: true}]])
    const blocks = [
      {kind: 'reasoning', text: 'THINK TEXT'},
      {type: 'text', text: 'TEXT BODY'},
      {kind: 'tool-call', name: 'read', argsRaw: '{"file_path":"/x"}'},
      {kind: 'tool-call', argsRaw: '{}'},
      {kind: 'tool-call', name: 'run_code', callId: 'prog-1', argsRaw: JSON.stringify({code: 'await tools.read({})\nconsole.log(1)', description: 'Do inner work', extraFlag: 'keepMe'})},
      {kind: 'custom-thing', value: 7},
      null,
    ]
    const m = await mountBody(blocks, innerMap)
    const allText = text(m.container)
    assert.ok(allText.includes('THINK TEXT') && allText.includes('TEXT BODY'))
    assert.ok(allText.includes('/x'))
    assert.ok(allText.includes('Do inner work') && allText.includes('run_code'))
    assert.ok(allText.includes('INNER BODY TEXT'))
    const progCard = query(m.container, '.lc-program-call')
    const barBtns = queryAll(progCard, '.lc-ptc-bar .lc-gran-btn')
    assert.equal(barBtns[0].getAttribute('aria-pressed'), 'true')
    const countBadge = query(barBtns[0], '.lc-kind-n')
    assert.ok(text(countBadge).endsWith('+'))
    assert.ok(countBadge.title.includes('truncated'))
    await click(barBtns[1])
    assert.ok(query(progCard, 'pre.lc-program-code') !== null)
    assert.ok(text(progCard).includes('console.log(1)'))
    assertElementCount(progCard, '.lc-ts-arg-row', 1, 'only extraFlag renders as an extra arg row')
    assert.ok(text(progCard).includes('keepMe'))
    await click(barBtns[0])
    assert.ok(text(progCard).includes('INNER BODY TEXT'))
    await m.unmount()
  })

  test('preserves grouped multi-attachment section and relative order (F2)', async () => {
    const seen: string[][] = []
    const blocks = [
      {type: 'image', attachment: {attachmentId: 'imgA'}},
      {kind: 'text', text: 'middle text'},
      {kind: 'tool-call', name: 'run_code', callId: 'c-no', argsRaw: '{"code":"c()"}'},
      {type: 'image', attachment: {attachmentId: 'imgB'}},
    ]
    const m = await mountBody(blocks, undefined, undefined, makeAtt(seen))
    assert.equal(seen.length, 1, 'BlocksBody groups all message attachments into ONE att.Section call')
    assert.deepEqual(seen[0], ['imgA', 'imgB'])
    const attEl = query(m.container, '.stub-att')
    assert.equal(m.container.firstElementChild, attEl)
    assert.equal(text(attEl), '2')
    assert.ok(text(m.container).indexOf('middle text') < text(m.container).indexOf('c()'))
    await m.unmount()
  })

  test('fallback code view preserves non-string and empty code fields and handles non-object args', async () => {
    const blocks = [
      {kind: 'tool-call', name: 'run_code', callId: 'c-a', argsRaw: '{"code":"const a = 1"}'},
      {kind: 'tool-call', name: 'run_code', callId: 'c-b', argsRaw: 'raw-broken-json'},
      {kind: 'tool-call', name: 'run_code', callId: 'c-c', argsRaw: '{"code":""}'},
      {kind: 'tool-call', name: 'run_code', callId: 'c-d', argsRaw: '{"code":123,"description":"non-str code"}'},
      {kind: 'tool-call', name: 'run_code', argsRaw: '{"foo":"onlyExtra"}'},
      {kind: 'text', text: 123},
      {kind: 9, type: 8},
      'primitive-junk',
    ]
    const innerMap = new Map<string, CallSubCalls>([['zero-entry', {subCalls: [], truncated: false}]])
    const withZero = [...blocks, {kind: 'tool-call', name: 'cua_run_code', callId: 'zero-entry', argsRaw: '{"code":"const z = 2","description":""}'}]
    const m = await mountBody(withZero, innerMap)
    const cards = queryAll(m.container, '.lc-program-call')
    assert.equal(cards.length, 6)
    assertElementCount(cards[0], '.lc-ptc-bar', 0)
    assert.ok(text(cards[0]).includes('const a = 1'))
    assert.ok(text(cards[1]).includes('raw-broken-json'))
    assert.ok(text(cards[2]).includes('code'), 'empty code string renders explicit code row rather than blank box')
    assert.ok(text(cards[3]).includes('123'), 'non-string numeric code preserved in fallback ToolCallArgs')
    assertElementCount(cards[3], '.lc-program-desc', 1)
    assert.ok(text(cards[4]).includes('onlyExtra'))
    assertElementCount(cards[4], '.lc-program-desc', 0)
    const zeroCard = cards[5]
    const zBtns = queryAll(zeroCard, '.lc-ptc-bar .lc-gran-btn')
    assert.equal(zBtns[1].getAttribute('aria-pressed'), 'true')
    assert.equal(text(query(zBtns[0], '.lc-kind-n')), '0')
    await click(zBtns[0])
    assert.ok(text(zeroCard).includes(DICT_EN['browser.ptcNoInner']))
    await click(zBtns[1])
    assert.ok(text(zeroCard).includes('const z = 2'))
    assertElementCount(zeroCard, '.lc-program-desc', 0)
    await m.unmount()
    const mNoMap = await mountBody([{kind: 'tool-call', name: 'run_code', callId: 'any', argsRaw: '{"code":"x()"}'}], undefined)
    assertElementCount(mNoMap.container, '.lc-ptc-bar', 0)
    await mNoMap.unmount()
    const mNonStrArgs = await mountBody([{kind: 'tool-call', name: 'run_code', argsRaw: undefined}])
    assert.ok(mNonStrArgs.container.textContent !== undefined)
    await mNonStrArgs.unmount()
  })

  test('Browser integration links in-store tool-result subCalls by callId without fetch', async () => {
    const aNode = {...node(100, 'assistant', 50), calls: ['run_code'], text: 'Running program now'}
    const tNode = {...node(105, 'tool', 30), tool: 'run_code'}
    const assistantConv = {
      kind: 'assistant',
      seq: 100,
      blocks: [
        {kind: 'tool-call', callId: 'prog-link-1', name: 'run_code', argsRaw: JSON.stringify({code: 'await tools.grep({pattern:"x"})', description: 'Run grep inner'})},
        {kind: 'tool-call', callId: 'prog-link-missing', name: 'run_code', argsRaw: JSON.stringify({code: 'await tools.glob({})'})},
      ],
    }
    const toolConv = {kind: 'tool-result', seq: 105, callId: 'prog-link-1', call: {name: 'run_code', argsRaw: '{}'}, content: [{type: 'text', text: 'MODEL RESULT'}], subCalls: SAMPLE_SUB_CALLS}
    const data = tl({current: {system: 0, tools: 0, user: 0, inject: 0, skill: 0, assistant: 50, tool: 30, total: 80}, nodes: [aNode, tNode]})
    const m = await mount(h(Browser, props({data, convNodes: [assistantConv, toolConv]})))
    await click(catRow(m, 'assistant'))
    await flush()
    const rowBtn = query(m.container, '.lc-br-elem-row')
    if (rowBtn.getAttribute('aria-expanded') !== 'true') await click(rowBtn)
    await flush()
    assertElementCount(m.container, '.lc-program-call', 2)
    const cards = queryAll(m.container, '.lc-program-call')
    assert.ok(text(cards[0]).includes('INNER BODY TEXT'))
    assert.ok(text(cards[1]).includes('await tools.glob({})'))
    await m.unmount()
  })
})

describe('ProgramCallCard lazy inner lookup via innerLoader', () => {
  const lazyArgs = JSON.stringify({code: 'await tools.read({})', description: 'lazy run'})
  const mountCard = (props: Partial<Parameters<typeof ProgramCallCard>[0]>) => mount(h(ProgramCallCard, {name: 'run_code', argsRaw: lazyArgs, rich, att: makeAtt(), labels, t: kit.t, ...props}))

  test('background lazy fetch upgrades auto mode to inner cards and stays mounted on later re-renders (S3)', async () => {
    let calls = 0
    const fetchInner = (callId: string, cutSeq: number) => {
      calls++
      assert.equal(callId, 'lazy-c1')
      assert.equal(cutSeq, 200, 'fetch receives cutSeq from loader closure, not fetchKey anchorSeq')
      return Promise.resolve({subCalls: SAMPLE_SUB_CALLS, truncated: false})
    }
    const loader: CallInnerLoader = {cutSeqFor: () => 200, scope: 's-lazy', fetch: fetchInner}
    const baseProps = {name: 'run_code', callId: 'lazy-c1', anchorSeq: 100, argsRaw: lazyArgs, rich, att: makeAtt(), labels, t: kit.t}
    const m = await mount(h(ProgramCallCard, {...baseProps, innerLoader: loader}))
    await until(() => text(m.container).includes('INNER BODY TEXT'), 'lazy inner cards auto-upgrade without click')
    assert.equal(calls, 1)
    const innerDomBefore = query(m.container, '.lc-ptc-sub')
    const loader2: CallInnerLoader = {cutSeqFor: () => 310, scope: 's-lazy', fetch: fetchInner}
    await m.update(h(ProgramCallCard, {...baseProps, innerLoader: loader2}))
    assert.ok(text(m.container).includes('INNER BODY TEXT'))
    assert.equal(query(m.container, '.lc-ptc-sub'), innerDomBefore, 'inner card DOM node identity preserved (zero remount) when cutSeq advances')
    assert.equal(calls, 1, 'stable fetcher identity prevents refetch and store wipe on cutSeq change')
    await m.unmount()
  })

  test('lazy null stays on code with neutral dash count; manual inner shows pending note and retry refresh works', async () => {
    let ok = false
    let calls = 0
    const fetchInner = () => {
      calls++
      return ok ? Promise.resolve({subCalls: SAMPLE_SUB_CALLS, truncated: false}) : Promise.resolve(null)
    }
    const m = await mountCard({callId: 'lazy-null', innerLoader: {cutSeqFor: () => 300, fetch: fetchInner}})
    await until(() => text(query(m.container, '.lc-kind-n')) === '—', 'unverified null shows neutral dash count, never 0')
    assert.ok(text(m.container).includes('await tools.read({})'), 'auto mode stays on code without misleading zero-dispatch note')
    assert.ok(!text(m.container).includes(DICT_EN['browser.ptcNoInner']))
    await click(queryAll(query(m.container, '.lc-ptc-bar'), '.lc-gran-btn')[0])
    assert.ok(text(m.container).includes(DICT_EN['browser.ptcInnerPending']), 'manual inner on absent shows pending note instead of ptcNoInner')
    assert.ok(!text(m.container).includes(DICT_EN['browser.ptcNoInner']))
    assert.equal(text(query(m.container, '.lc-kind-n')), '—')
    ok = true
    await click(query(m.container, '.lc-br-retry'))
    await until(() => text(m.container).includes('INNER BODY TEXT'), 'retry after program settles loads inner cards')
    assert.equal(text(query(m.container, '.lc-kind-n')), '1')
    assert.ok(calls >= 2, 'manual retry re-ran lookup')
    await m.unmount()
  })

  test('loader without fetch, missing callId, zero cutSeq or omitted loader fall back cleanly without fetch', async () => {
    const m1 = await mountCard({callId: 'x', innerLoader: {cutSeqFor: () => 10}})
    assertElementCount(m1.container, '.lc-ptc-bar', 0)
    await m1.unmount()
    const m2 = await mountCard({innerLoader: {cutSeqFor: () => 10, fetch: () => Promise.resolve({subCalls: SAMPLE_SUB_CALLS, truncated: false})}})
    assertElementCount(m2.container, '.lc-ptc-bar', 0)
    await m2.unmount()
    const m3 = await mountCard({callId: 'z', innerLoader: {cutSeqFor: () => 0, fetch: () => Promise.resolve({subCalls: SAMPLE_SUB_CALLS, truncated: false})}})
    assertElementCount(m3.container, '.lc-ptc-bar', 0, 'zero cutSeq disables lazy inner fetch')
    await m3.unmount()
    const mNoLoader = await mountCard({callId: 'nl'})
    assertElementCount(mNoLoader.container, '.lc-ptc-bar', 0)
    await mNoLoader.unmount()
  })

  test('manual inner click while lazy pending shows loading note then resolves', async () => {
    const resolvers: Array<(v: {subCalls: typeof SAMPLE_SUB_CALLS; truncated: boolean}) => void> = []
    const fetchInner = () =>
      new Promise<{subCalls: typeof SAMPLE_SUB_CALLS; truncated: boolean}>(resolve => {
        resolvers.push(resolve)
      })
    const m = await mountCard({callId: 'lazy-pending', innerLoader: {cutSeqFor: () => 500, fetch: fetchInner}})
    await click(queryAll(query(m.container, '.lc-ptc-bar'), '.lc-gran-btn')[0])
    assert.ok(text(m.container).includes(DICT_EN['browser.loading']), 'manual inner while unresolved shows loading note')
    resolvers[0]({subCalls: SAMPLE_SUB_CALLS, truncated: false})
    await until(() => text(m.container).includes('INNER BODY TEXT'), 'release renders inner cards')
    await m.unmount()
  })

  test('failed lazy inner fetch shows retry on inner tab and recovers on retry', async () => {
    silenceFetchWarn()
    vi.useFakeTimers()
    let ok = false
    const fetchInner = () => (ok ? Promise.resolve({subCalls: SAMPLE_SUB_CALLS, truncated: false}) : Promise.reject(new Error('net down')))
    try {
      const m = await mountCard({callId: 'lazy-fail', innerLoader: {cutSeqFor: () => 40, fetch: fetchInner}})
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
      })
      assert.ok(text(m.container).includes('await tools.read({})'), 'background prefetch failure stays on code view by default')
      await click(queryAll(query(m.container, '.lc-ptc-bar'), '.lc-gran-btn')[0])
      assertElementCount(m.container, '.lc-br-retry', 1)
      ok = true
      await click(query(m.container, '.lc-br-retry'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50)
      })
      assert.ok(text(m.container).includes('INNER BODY TEXT'), text(m.container))
      await m.unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})
