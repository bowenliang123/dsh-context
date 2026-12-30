// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createElement as h} from 'react'
import {describe, test} from 'vitest'
import {assistantSubRowTags, subRowTags} from '../../../src/client/components/browserPtcBits'
import {rowMatches, type NodeRow} from '../../../src/client/components/browserRows'
import {innerTalliesOf} from '../../../src/client/ptcSubCalls'
import type {ConversationNodeLike} from '../../../src/client/seats'
import type {SurfaceNode} from '../../../src/shared/types'
import {assertElementCount, click, flush, makeTranslate, mount, query, queryAll, text} from '../helpers/kit'
import {Browser, catRow, elemRows, node, props, tl, typeToolSearch} from './browserHarness'

const tEn = makeTranslate('en')

async function mountRowNode(n: SurfaceNode) {
  return mount(h('div', null, subRowTags(n, tEn)))
}

describe('subRowTags and ContextBrowser PTC row tags', () => {
  test('subRowTags returns null for non-tool or empty/invalid subTools', async () => {
    for (const n of [
      {...node(1, 'user', 5), subTools: [{name: 'read', count: 1}]},
      {...node(2, 'tool', 5), tool: 'run_code', subTools: []},
      {...node(3, 'tool', 5), tool: 'run_code', subTools: undefined},
    ]) {
      const m = await mountRowNode(n)
      assert.equal(m.container.querySelector('span'), null)
      await m.unmount()
    }
  })

  test('subRowTags caps chips at 3 with error badge and complete count tooltip without remainder when sum equals total', async () => {
    const m = await mountRowNode({
      ...node(4, 'tool', 5),
      tool: 'run_code',
      subTools: [
        {name: 'read', count: 4},
        {name: 'pwsh', count: 3},
        {name: 'edit', count: 2},
        {name: 'grep', count: 2},
        {name: 'web', count: 1},
      ],
      subTotal: 12,
      subErr: 2,
    })
    const chips = queryAll(m.container, '.lc-ptc-inner-tag')
    assert.deepEqual(
      chips.map(c => text(c)),
      ['read ×4', 'pwsh ×3', 'edit ×2'],
    )
    assertElementCount(m.container, '.lc-ptc-total-tag', 0, 'standalone total count badge removed')
    const errChip = query(m.container, '.lc-ptc-err-tag')
    assert.equal(text(errChip), '!2')
    assert.ok(errChip.title.includes('2'))
    const wrap = query(m.container, '.lc-ptc-row-tags')
    assert.ok(wrap.title.includes('Inner calls of run_code: 12 total, 2 failed'))
    assert.ok(wrap.title.includes('grep ×2') && wrap.title.includes('web ×1'))
    assert.ok(!wrap.title.includes('Calls from other inner tools'), 'no remainder line when item counts sum to total')
    await m.unmount()
  })

  test('subRowTags appends remainder line when subTools display cap leaves unlisted calls', async () => {
    const m = await mountRowNode({
      ...node(41, 'tool', 5),
      tool: 'run_code',
      subTools: [
        {name: 'a', count: 4},
        {name: 'b', count: 3},
        {name: 'c', count: 2},
        {name: 'd', count: 2},
      ],
      subTotal: 16,
    })
    assert.ok(query(m.container, '.lc-ptc-row-tags').title.includes('Calls from other inner tools not listed above: 5'), '16 - (4+3+2+2) = 5 unlisted calls reported')
    await m.unmount()
  })

  test('subRowTags tooltip total sums all subTools items rather than only displayed chips', async () => {
    const m = await mountRowNode({
      ...node(5, 'tool', 5),
      subTools: [
        {name: 'grep', count: 1},
        {name: 'a', count: 2},
        {name: 'b', count: 3},
        {name: 'c', count: 4},
      ],
    })
    assert.equal(text(query(m.container, '.lc-ptc-inner-tag')), 'grep')
    assertElementCount(m.container, '.lc-ptc-total-tag', 0)
    assertElementCount(m.container, '.lc-ptc-err-tag', 0)
    assert.ok(query(m.container, '.lc-ptc-row-tags').title.includes('Inner calls of run_code: 10 total, 0 failed'))
    await m.unmount()
  })

  test('ContextBrowser renders no session PTC summary strip above the category list', async () => {
    const m = await mount(h(Browser, props({data: tl({ptcRuns: 4, ptcInnerCalls: 19, ptcIncomplete: true})})))
    assertElementCount(m.container, '.lc-br-ptc-summary', 0)
    await m.unmount()
  })

  test('CSS folds chips via display:none after base rules and never crushes chip names or clips error badges', () => {
    const css = readFileSync(new URL('../../../src/client/styles/browser.css', import.meta.url), 'utf8')
    const baseIdx = css.indexOf('.lc-ptc-row-tags {')
    const c680Idx = css.indexOf('@container lc-card (max-width: 680px)')
    const c480Idx = css.indexOf('@container lc-card (max-width: 480px)')
    assert.ok(baseIdx > 0 && c680Idx > baseIdx && c480Idx > c680Idx, 'base rules precede container overrides so narrow rules win cascade')
    const baseRule = css.slice(baseIdx, css.indexOf('}', baseIdx))
    assert.ok(!baseRule.includes('overflow: hidden'), 'wrapper has no overflow hidden that could clip error badges')
    assert.ok(!baseRule.includes('max-width: 60%'))
    const tagRuleStart = css.indexOf('.lc-ptc-row-tags .lc-ptc-inner-tag {')
    const tagRule = css.slice(tagRuleStart, css.indexOf('}', tagRuleStart))
    assert.ok(tagRule.includes('flex: none'), 'chip names never flex-shrink into unreadable fragments')
    const c680Rule = css.slice(c680Idx, css.indexOf('}', css.indexOf('}', c680Idx) + 1))
    const c480Rule = css.slice(c480Idx, css.indexOf('}', css.indexOf('}', c480Idx) + 1))
    assert.ok(c680Rule.includes('nth-child(n+3)') && c680Rule.includes('display: none'))
    assert.ok(c480Rule.includes('nth-child(n+2)') && c480Rule.includes('display: none'))
  })
})

describe('rowMatches and ContextBrowser collapsed PTC row filtering', () => {
  test('rowMatches uses exact inner name fields for PTC subTool rows and preview for other rows', () => {
    const mk = (n: SurfaceNode, preview: string, searchText = ''): NodeRow => ({
      n,
      conv: undefined,
      rowErr: false,
      tag: n.tool ?? null,
      tagNames: null,
      preview,
      reasoning: '',
      searchText,
      kinds: {think: false, tool: false, answer: false},
    })
    const ptcRow = mk({seq: 1, cat: 'tool', tokens: 1, tool: 'run_code', subTools: [{name: 'read', count: 1}]}, 'already read spread', 'read pwsh')
    assert.equal(rowMatches(ptcRow, 'read'), true)
    assert.equal(rowMatches(ptcRow, 'pwsh'), true)
    assert.equal(rowMatches(ptcRow, 'already'), false, 'prose preview containing already does not false-positive on read query')
    assert.equal(rowMatches(ptcRow, 'run_code'), true, 'outer tag still matches')
    const plain = mk({seq: 2, cat: 'tool', tokens: 1, tool: 'read'}, 'src/a.ts', '')
    assert.equal(rowMatches(plain, 'src/a'), true, 'non-PTC row still matches preview path')
    assert.equal(rowMatches(plain, 'zzzz'), false)
  })

  test('catFocus query from stats chip and manual search match inner names without matching run_code description prose', async () => {
    const nodes: SurfaceNode[] = [
      {seq: 11, cat: 'tool', tokens: 30, tool: 'run_code', subTools: [{name: 'read', count: 3}], subNames: ['read', 'web_search'], subTotal: 3},
      {seq: 21, cat: 'tool', tokens: 30, tool: 'run_code', subTools: [{name: 'grep', count: 1}], subNames: ['grep'], subTotal: 1},
      {seq: 31, cat: 'tool', tokens: 30, tool: 'bash'},
      {seq: 41, cat: 'tool', tokens: 30, tool: 'run_code', subTools: [{name: 'pwsh', count: 1}], subNames: ['pwsh'], subTotal: 1},
      {seq: 51, cat: 'tool', tokens: 30, tool: 'run_code', subTools: [{name: 'edit', count: 1}], subTotal: 1},
    ]
    const convs: ConversationNodeLike[] = [
      {kind: 'tool-result', seq: 11, call: {name: 'run_code', argsRaw: JSON.stringify({description: 'first job', code: '1'})}, content: []},
      {kind: 'tool-result', seq: 21, call: {name: 'run_code', argsRaw: JSON.stringify({description: 'second job', code: '2'})}, content: []},
      {kind: 'tool-result', seq: 31, call: {name: 'bash', argsRaw: '{"command":"ls"}'}, content: []},
      {kind: 'tool-result', seq: 41, call: {name: 'run_code', argsRaw: JSON.stringify({description: 'read already spread', code: '4'})}, content: []},
      {kind: 'tool-result', seq: 51, call: {name: 'run_code', argsRaw: JSON.stringify({description: 'fifth job', code: '5'})}, content: []},
    ]
    const data = tl({current: {system: 0, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 150, total: 150}, nodes})
    const m = await mount(h(Browser, props({data, convNodes: convs, catFocus: {cat: 'tool', query: 'read'}})))
    await flush()
    const filtered = elemRows(m)
    assert.equal(filtered.length, 1, 'only inner subNames containing read matches, never preview prose containing already')
    assert.ok(text(filtered[0]).includes('first job'), 'the matching row is the inner-read run_code row')

    await typeToolSearch(m, 'web_search')
    assert.equal(elemRows(m).length, 1, 'subNames entry beyond subTools chips is searchable')

    await typeToolSearch(m, 'run_code')
    assert.equal(elemRows(m).length, 4, 'outer run_code tag still matches all four run_code rows')
    await m.unmount()
  })

  test('collapsed tool rows render inner chips in list and controlled DNA modes', async () => {
    const nodes: SurfaceNode[] = [
      {
        seq: 10,
        cat: 'tool',
        tokens: 50,
        tool: 'run_code',
        subTools: [
          {name: 'read', count: 2},
          {name: 'pwsh', count: 1},
        ],
        subTotal: 3,
      },
      {seq: 20, cat: 'tool', tokens: 40, tool: 'bash'},
    ]
    const data = tl({current: {system: 0, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 90, total: 90}, nodes})
    const m = await mount(h(Browser, props({data})))
    await click(catRow(m, 'tool'))
    await flush()
    const rows = elemRows(m)
    const innerRow = rows.find(r => queryAll(r, '.lc-ptc-inner-tag').length > 0)!
    assert.deepEqual(
      queryAll(innerRow, '.lc-ptc-inner-tag').map(c => text(c)),
      ['read ×2', 'pwsh'],
    )
    assert.equal(rows.filter(r => queryAll(r, '.lc-ptc-inner-tag').length === 0).length, 1, 'bash row without subTools keeps plain tag')
    await m.unmount()

    const dna = await mount(h(Browser, props({data, dna: true, onDnaChange: () => {}})))
    assert.ok(queryAll(dna.container, '.lc-ptc-inner-tag').some(c => text(c) === 'read ×2'))
    await dna.unmount()
  })
})

describe('assistantSubRowTags and collapsed assistant rows inner chips', () => {
  test('assistantSubRowTags returns subRowTags element for matched inner calls and null otherwise', async () => {
    const conv: ConversationNodeLike = {kind: 'assistant', seq: 30, blocks: [{kind: 'tool-call', name: 'run_code', callId: 'ac-1'}]}
    const inner = new Map([
      [
        'ac-1',
        {
          truncated: false,
          subCalls: [
            {seq: 31, kind: 'tool-result', callId: 's1', call: {name: 'read', argsRaw: '{}'}, content: []},
            {seq: 32, kind: 'tool-result', callId: 's2', call: {name: 'read', argsRaw: '{}'}, content: [], isError: true},
            {seq: 33, kind: 'tool-result', callId: 's3', call: {name: 'pwsh', argsRaw: '{}'}, content: []},
          ],
        },
      ],
    ])
    const tallies = innerTalliesOf(inner)
    assert.equal(assistantSubRowTags(node(30, 'assistant', 5), undefined, tallies, tEn), null)
    const m = await mount(h('div', null, assistantSubRowTags(node(30, 'assistant', 5), conv, tallies, tEn)))
    assert.deepEqual(
      queryAll(m.container, '.lc-ptc-inner-tag').map(c => text(c)),
      ['read ×2', 'pwsh'],
    )
    assert.equal(text(query(m.container, '.lc-ptc-err-tag')), '!1')
    assert.ok(query(m.container, '.lc-ptc-row-tags').title.includes('Inner calls of run_code: 3 total, 1 failed'))
    await m.unmount()
  })

  test('collapsed assistant rows show inner chips in list and DNA modes while unmatched assistant rows keep original tags', async () => {
    const nodes: SurfaceNode[] = [
      {seq: 10, cat: 'assistant', tokens: 50, text: 'first assistant', calls: ['run_code']},
      {seq: 20, cat: 'assistant', tokens: 40, text: 'second assistant', calls: ['run_code']},
      {seq: 30, cat: 'assistant', tokens: 20, text: 'plain prose'},
    ]
    const convs: ConversationNodeLike[] = [
      {
        kind: 'assistant',
        seq: 10,
        blocks: [
          {type: 'text', text: 'first assistant'},
          {kind: 'tool-call', name: 'run_code', callId: 'p-1', argsRaw: '{"code":"1"}'},
          {kind: 'tool-call', name: 'run_code', callId: 'p-2', argsRaw: '{"code":"2"}'},
        ],
      },
      {
        kind: 'assistant',
        seq: 20,
        blocks: [
          {type: 'text', text: 'second assistant'},
          {kind: 'tool-call', name: 'run_code', callId: 'p-none', argsRaw: '{"code":"3"}'},
        ],
      },
      {kind: 'assistant', seq: 30, blocks: [{type: 'text', text: 'plain prose'}]},
      {
        kind: 'tool-result',
        seq: 11,
        callId: 'p-1',
        call: {name: 'run_code', argsRaw: '{"code":"1"}'},
        content: [],
        subCalls: [
          {seq: 12, kind: 'tool-result', callId: 's1', call: {name: 'read', argsRaw: '{}'}, content: []},
          {seq: 13, kind: 'tool-result', callId: 's2', call: {name: 'read', argsRaw: '{}'}, content: []},
          {seq: 14, kind: 'tool-result', callId: 's3', call: {name: 'grep', argsRaw: '{}'}, content: [], isError: true},
        ],
      },
      {
        kind: 'tool-result',
        seq: 15,
        callId: 'p-2',
        call: {name: 'run_code', argsRaw: '{"code":"2"}'},
        content: [],
        subCalls: [{seq: 16, kind: 'tool-result', callId: 's4', call: {name: 'pwsh', argsRaw: '{}'}, content: []}],
      },
    ]
    const data = tl({current: {system: 0, tools: 0, user: 0, inject: 0, skill: 0, assistant: 110, tool: 0, total: 110}, nodes})
    const m = await mount(h(Browser, props({data, convNodes: convs})))
    await click(catRow(m, 'assistant'))
    await flush()
    const rows = elemRows(m)
    const matched = rows.find(r => text(r).includes('first assistant'))!
    assert.deepEqual(
      queryAll(matched, '.lc-ptc-inner-tag').map(c => text(c)),
      ['read ×2', 'grep', 'pwsh'],
    )
    assert.equal(text(query(matched, '.lc-ptc-err-tag')), '!1')
    assert.ok(query(matched, '.lc-ptc-row-tags').title.includes('Inner calls of run_code: 4 total, 1 failed'))

    const unmatched = rows.find(r => text(r).includes('second assistant'))!
    assertElementCount(unmatched, '.lc-ptc-inner-tag', 0)
    assert.ok(text(unmatched).includes('run_code'), 'assistant row without loaded inner subCalls falls back to run_code tag')

    const plain = rows.find(r => text(r).includes('plain prose'))!
    assertElementCount(plain, '.lc-ptc-inner-tag', 0)
    await m.unmount()

    const dna = await mount(h(Browser, props({data, convNodes: convs, dna: true, onDnaChange: () => {}})))
    assert.ok(
      queryAll(dna.container, '.lc-ptc-inner-tag').some(c => text(c) === 'read ×2'),
      'DNA flat stream also renders inner chips on matched assistant row',
    )
    await dna.unmount()
  })
})
