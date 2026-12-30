// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {act, createElement as h} from 'react'
import {beforeEach, describe, test, vi} from 'vitest'
import type {CatToolsModel} from '../../../src/client/components/browserRows'
import {ToolsCatCount, ToolsCategoryBody, type ToolsCategoryBodyProps} from '../../../src/client/components/browserToolsTab'
import {makeRichText, type RichKit} from '../../../src/client/components/richText'
import type {SurfaceWindow} from '../../../src/client/components/useRowWindow'
import {DICT_EN} from '../../../src/client/i18n'
import {parsePtcSdk, ptcSdkActiveOf, type PtcSdkActive} from '../../../src/shared/ptcSdk'
import {UNKNOWN_TOOL_SOURCE, type ContextHeaders, type HeaderEpochContent, type HeaderRecord, type SystemPromptNode, type SystemPromptSection} from '../../../src/shared/types'
import {assertElementCount, click, flush, makeKit, mount, type Mounted, query, queryAll, text, typeText, until} from '../helpers/kit'
import {Browser, catRow, pickStep, props, req, silenceFetchWarn, tl} from './browserHarness'

const BT = String.fromCharCode(96)
const fence = BT + BT + BT
const kit = makeKit('en')
const rich: RichKit = makeRichText(kit)

const NO_SDK_ACTIVE: PtcSdkActive = {sdk: undefined, toolSections: new Map()}

const fakeScope: SurfaceWindow = {
  from: 0,
  to: 100,
  topPad: 0,
  bottomPad: 0,
  enabled: false,
  measure: () => () => {},
  scrollToKey: () => {},
  scrollToIndex: () => {},
  activeKey: null,
  setActiveKey: () => {},
  onKeyDown: () => {},
  tabIndexFor: () => 0,
}

function availBlock(name: string, desc: string, sig: string): string {
  return `Available ${BT}run_code${BT} tool ${BT}${name}${BT}:\n\n${desc !== '' ? `${desc}\n` : ''}${fence}ts\n${sig}\n${fence}`
}

function sysNode(seq: number, sections: SystemPromptSection[], position = seq): SystemPromptNode {
  return {seq, time: seq, tokens: 1000, position, sections}
}

function sdkSetup(toolsText: string) {
  const sysNodes = [sysNode(10, [{name: 'tools:sdk', state: 'active', contentIndex: 0}], 1)]
  const sdkActive = ptcSdkActiveOf(sysNodes)
  const headerContent = new Map<number, HeaderEpochContent>([
    [20, {tools: []}],
    [10, {tools: [], systemBlocks: [{text: toolsText}]}],
  ])
  return {sdkActive, headerContent, sdkTools: parsePtcSdk(toolsText)}
}

const LONG_NAME = 'L'.repeat(125)
const LONG_KEY = LONG_NAME.slice(0, 120)

function richToolsText(): string {
  return [
    availBlock('read', 'Read file description', 'tools.read: (args: {\n  /** Path doc */\n  file_path: string;\n  limit?: number;\n}) => Promise<string>'),
    availBlock('emptyObj', 'Empty params tool', 'tools.emptyObj: (args: {}) => Promise<void>'),
    availBlock('recordTool', 'Record tool desc', 'tools.recordTool: (args: Record<string, string>) => Promise<unknown>'),
    availBlock('valueOf', 'Prototype named tool', 'tools.valueOf: (args: {}) => Promise<unknown>'),
    availBlock(LONG_NAME, 'Long named tool', 'tools.longNamed: (args: { a: string }) => Promise<string>'),
  ].join('\n\n')
}

function baseProps(over: Partial<ToolsCategoryBodyProps> = {}): ToolsCategoryBodyProps {
  const header: HeaderRecord = {
    seq: 20,
    time: 20,
    tools: [
      {name: 'topA', tokens: 10, plugin: 'plug1'},
      {name: 'topB', tokens: 5},
      {name: 'topC', tokens: 8, plugin: UNKNOWN_TOOL_SOURCE},
    ],
  }
  const topModel: CatToolsModel = {shown: header.tools, contentByName: new Map(), shownTokens: 23}
  const headerNote = h('span', {className: 'custom-hnote'}, 'HEADER NOTE')
  return {
    header,
    headersMissing: false,
    headerContent: new Map(),
    headerNote,
    innerNote: headerNote,
    rich,
    lineLabel: n => `${String(n)} lines`,
    t: kit.t,
    topModel,
    toolSort: 'size',
    setToolSort: () => {},
    rowQuery: '',
    setRowQuery: () => {},
    catScope: fakeScope,
    setCatRowsEl: () => {},
    stampFor: seq => ({turn: 1, step: seq, pending: false}),
    elemRow: (key, _tag, preview, _tokens, _time, body, _err, trailing) => h('div', {key, className: 'lc-br-elem-row-stub'}, h('span', {className: 'pv'}, preview), trailing, body),
    toolHitsOf: () => 3,
    sdkActive: NO_SDK_ACTIVE,
    fetchHeader: undefined,
    sessionScope: 'test-session',
    ...over,
  }
}

function mountDirect(over: Partial<ToolsCategoryBodyProps> = {}) {
  return mount(h(ToolsCategoryBody, baseProps(over)))
}

function rowByName(container: ParentNode, name: string): HTMLElement {
  const row = [...container.querySelectorAll<HTMLElement>('.lc-ptc-inner-rows > .lc-br-elem')].find(r => r.querySelector('.lc-br-preview')?.textContent === name)
  if (row === undefined) throw new Error(`inner row not found: ${name}`)
  return row
}

function digitsOf(textValue: string): number {
  return Number(textValue.replace(/[^0-9]/g, ''))
}

describe('ToolsCategoryBody top-level and lifecycle branches', () => {
  test('header null with no sdk shows noHeader/noEpoch; header null with active inner sdk defaults to inner panel', async () => {
    const {sdkActive, headerContent} = sdkSetup(richToolsText())
    const m1 = await mountDirect({header: null, headersMissing: true, sdkActive})
    assert.ok(text(m1.container).includes('HEADER NOTE'), text(m1.container))
    await click(queryAll(query(m1.container, '.lc-ptc-tools-bar'), '.lc-gran-btn')[0])
    assert.ok(text(m1.container).includes(DICT_EN['browser.noHeader']), text(m1.container))
    assertElementCount(m1.container, '.lc-ptc-tools-bar', 1, 'header null with active sdk meta shows mode bar over note when subMode top')
    await m1.unmount()

    const mInit = await mount(h(ToolsCategoryBody, baseProps({header: null, sdkActive, headerContent})))
    await until(() => queryAll(mInit.container, '.lc-ptc-inner-rows > .lc-br-elem').length === 5, 'header null inner default renders inner rows')
    const barBtns = queryAll(query(mInit.container, '.lc-ptc-tools-bar'), '.lc-gran-btn')
    assert.equal(text(query(barBtns[0], '.lc-kind-n')), '0', 'top badge count falls back to 0 when header is null')
    await click(barBtns[0])
    assert.ok(text(mInit.container).includes(DICT_EN['browser.noEpoch']), 'switching to top when header null renders noEpoch note')
    await click(barBtns[1])
    assertElementCount(mInit.container, '.lc-ptc-inner-rows > .lc-br-elem', 5)
    await mInit.unmount()

    const m2 = await mountDirect({header: null, headersMissing: false})
    assert.ok(text(m2.container).includes(DICT_EN['browser.noEpoch']), text(m2.container))
    assertElementCount(m2.container, '.lc-ptc-tools-bar', 0)
    await m2.unmount()
  })

  test('loaded empty or whitespace tools:sdk and missing contentIndex never show inner mode bar or eternal loading', async () => {
    const {sdkActive} = sdkSetup(richToolsText())
    const emptyContent = new Map<number, HeaderEpochContent>([[10, {tools: [], systemBlocks: [{text: '   '}]}]])
    const mEmpty = await mountDirect({sdkActive, headerContent: emptyContent})
    assertElementCount(mEmpty.container, '.lc-ptc-tools-bar', 0, 'loaded empty tools:sdk hides mode bar')
    assert.ok(text(mEmpty.container).includes('topA'))
    assert.ok(!text(mEmpty.container).includes(DICT_EN['browser.loading']))
    await mEmpty.unmount()

    const mMissingBlock = await mountDirect({sdkActive, headerContent: new Map([[10, {tools: [], systemBlocks: []}]])})
    assertElementCount(mMissingBlock.container, '.lc-ptc-tools-bar', 0, 'loaded sdk content with missing block index hides mode bar instead of eternal loading')
    assert.ok(!text(mMissingBlock.container).includes(DICT_EN['browser.loading']))
    await mMissingBlock.unmount()

    const noIdxActive = ptcSdkActiveOf([sysNode(10, [{name: 'tools:sdk', state: 'active'}])])
    const mNoIdx = await mountDirect({sdkActive: noIdxActive})
    assertElementCount(mNoIdx.container, '.lc-ptc-tools-bar', 0, 'active sdk section without contentIndex never opens dead inner tab')
    await mNoIdx.unmount()
  })

  test('defaults directly to inner view when sole top tool is run_code and inner SDK exists, otherwise stays top', async () => {
    const {sdkActive, headerContent} = sdkSetup(richToolsText())
    const runHeader: HeaderRecord = {seq: 20, time: 20, tools: [{name: 'run_code', tokens: 20}]}
    const mInner = await mountDirect({header: runHeader, sdkActive, headerContent, topModel: {shown: runHeader.tools, contentByName: new Map(), shownTokens: 20}})
    const btns = queryAll(query(mInner.container, '.lc-ptc-tools-bar'), '.lc-gran-btn')
    assert.equal(btns[1].getAttribute('aria-pressed'), 'true')
    assert.equal(btns[0].getAttribute('aria-pressed'), 'false')
    assertElementCount(mInner.container, '.lc-ptc-inner-rows > .lc-br-elem', 5, 'sole run_code renders inner list immediately without user click')
    await mInner.unmount()

    const twoHeader: HeaderRecord = {
      seq: 20,
      time: 20,
      tools: [
        {name: 'run_code', tokens: 20},
        {name: 'extra', tokens: 5},
      ],
    }
    const mTwo = await mountDirect({header: twoHeader, sdkActive, headerContent})
    assert.equal(queryAll(query(mTwo.container, '.lc-ptc-tools-bar'), '.lc-gran-btn')[0].getAttribute('aria-pressed'), 'true')
    await mTwo.unmount()

    const oneOtherHeader: HeaderRecord = {seq: 20, time: 20, tools: [{name: 'bash', tokens: 20}]}
    const mOneOther = await mountDirect({header: oneOtherHeader, sdkActive, headerContent})
    assert.equal(queryAll(query(mOneOther.container, '.lc-ptc-tools-bar'), '.lc-gran-btn')[0].getAttribute('aria-pressed'), 'true')
    await mOneOther.unmount()

    const mNoInner = await mountDirect({header: runHeader, sdkActive: NO_SDK_ACTIVE})
    assertElementCount(mNoInner.container, '.lc-ptc-tools-bar', 0)
    await mNoInner.unmount()
  })

  test('non-PTC topBody renders plugin chips, all topToolBodyOf states, sort callbacks and noMatch cases', async () => {
    const picked: string[] = []
    const toolA = {name: 'topA', description: 'Top A desc text', schema: {type: 'object', properties: {x: {type: 'string'}}, required: ['x']}}
    const content: HeaderEpochContent = {tools: [toolA]}
    const topModel: CatToolsModel = {
      shown: [
        {name: 'topA', tokens: 10, plugin: 'plug1'},
        {name: 'topB', tokens: 5},
        {name: 'topC', tokens: 8, plugin: UNKNOWN_TOOL_SOURCE},
      ],
      contentByName: new Map([[toolA.name, toolA]]),
      shownTokens: 23,
    }
    const m = await mountDirect({topModel, headerContent: new Map([[20, content]]), toolHitsOf: () => 4, setToolSort: k => picked.push(k)})
    assertElementCount(m.container, '.lc-ptc-tools-bar', 0)
    assertElementCount(m.container, '.lc-br-tool-plugin', 2)
    assert.ok(text(m.container).includes('plug1') && text(m.container).includes(DICT_EN['tool.unknown']))
    assert.ok(text(m.container).includes('Top A desc text'), text(m.container))
    assert.ok(text(m.container).includes(DICT_EN['browser.notInLog']))
    const sortBtns = queryAll(m.container, '.lc-br-toolctl .lc-gran-btn')
    assert.equal(sortBtns.length, 3)
    assert.equal(sortBtns[0].getAttribute('aria-pressed'), 'true')
    assert.equal(sortBtns[1].getAttribute('aria-pressed'), 'false')
    for (const b of sortBtns) await click(b)
    assert.deepEqual(picked, ['size', 'count', 'name'])
    await m.unmount()

    const mNoContent = await mountDirect({topModel})
    assert.ok(text(mNoContent.container).includes('HEADER NOTE'))
    await mNoContent.unmount()
    const mNull = await mountDirect({topModel: null})
    assert.ok(text(mNull.container).includes(DICT_EN['tool.noMatch']))
    await mNull.unmount()
    const mEmpty = await mountDirect({topModel: {shown: [], contentByName: new Map(), shownTokens: 0}})
    assert.ok(text(mEmpty.container).includes(DICT_EN['tool.noMatch']))
    await mEmpty.unmount()
  })

  test('mode bar shows with ellipsis while loading, renders headerNote, and hides on sdk removal', async () => {
    const {sdkActive} = sdkSetup(richToolsText())
    const m = await mountDirect({sdkActive})
    const bar = query(m.container, '.lc-ptc-tools-bar')
    const group = query(bar, '.lc-gran')
    assert.equal(group.getAttribute('aria-label'), DICT_EN['tool.viewSwitchTip'])
    assert.equal(group.getAttribute('title'), DICT_EN['tool.viewSwitchTip'])
    assertElementCount(m.container, '.lc-ptc-tools-gran', 0)
    const badges = queryAll(bar, '.lc-kind-n')
    assert.equal(text(badges[0]), '3')
    assert.equal(text(badges[1]), '…')
    const btns = queryAll(bar, '.lc-gran-btn')
    await click(btns[1])
    assert.ok(text(m.container).includes('HEADER NOTE'))
    await click(btns[0])
    assert.equal(btns[0].getAttribute('aria-pressed'), 'true')
    await click(btns[1])
    await m.update(h(ToolsCategoryBody, baseProps({sdkActive: NO_SDK_ACTIVE})))
    assertElementCount(m.container, '.lc-ptc-tools-bar', 0)
    assert.ok(text(m.container).includes('topA'))
    await m.unmount()
  })
})

describe('ToolsCategoryBody inner SDK tool panel and lazy guidance', () => {
  test('lazy guidance fetched only on expand from own sysSeq; exact reconciliation, tally and card interactions', async () => {
    const {sdkActive, headerContent} = sdkSetup(richToolsText())
    const sysWithGuide = [sysNode(10, [{name: 'tools:sdk', state: 'active', contentIndex: 0}], 1), sysNode(12, [{name: 'tool:read', state: 'active', contentIndex: 1}], 2)]
    const activeWithGuide = ptcSdkActiveOf(sysWithGuide)
    void sdkActive
    const fetchCalls: number[] = []
    const fetchHeader = (seq: number) => {
      fetchCalls.push(seq)
      return Promise.resolve(seq === 12 ? {tools: [], systemBlocks: [{text: 'UNRELATED BLOCK'}, {text: 'READ GUIDE FROM SEQ 12'}]} : null)
    }
    const m = await mountDirect({sdkActive: activeWithGuide, headerContent, toolSort: 'count', toolTally: {read: 7, [LONG_KEY]: 5}, fetchHeader})
    const btns = queryAll(query(m.container, '.lc-ptc-tools-bar'), '.lc-gran-btn')
    assert.equal(text(query(btns[1], '.lc-kind-n')), '5')
    await click(btns[1])
    await flush()
    assert.deepEqual(fetchCalls, [], 'no guidance content fetched before expanding a card')

    assertElementCount(m.container, '.lc-ptc-inner-note', 0, 'token note paragraph removed')
    const cards = queryAll(m.container, '.lc-ptc-inner-rows > .lc-br-elem')
    assert.equal(cards.length, 5)
    const namesInOrder = cards.map(c => text(query(c, '.lc-br-preview')))
    assert.equal(namesInOrder[0], 'read')
    assert.equal(namesInOrder[1], LONG_NAME)
    assert.equal(text(query(cards[0], '.lc-br-hits')), '×7')
    assert.equal(text(query(cards[1], '.lc-br-hits')), '×5')
    assert.equal(text(query(rowByName(m.container, 'valueOf'), '.lc-br-hits')), '×0')

    const tokenSum = cards.reduce((sum, c) => sum + digitsOf(text(query(c, '.lc-br-tokens'))), 0)
    const toolbarEl = query(m.container, '.lc-br-toolctl')
    const tokenMatch = /≈[\d,]+/.exec(text(toolbarEl))
    assert.ok(tokenMatch !== null)
    assert.equal(digitsOf(tokenMatch[0]), tokenSum, 'unfiltered inner toolbar tokens equal exact sum of row tokens')

    await click(query(cards[0], '.lc-br-elem-row'))
    await until(() => text(cards[0]).includes('READ GUIDE FROM SEQ 12'), 'lazy guidance fetched and rendered after expanding read card')
    assert.deepEqual(fetchCalls, [12], 'only read guidance sysSeq fetched on expand')
    const cardText = text(cards[0])
    assert.ok(!cardText.includes('UNRELATED BLOCK'))
    assert.ok(cardText.includes('Tool guidance · tool:read'))
    const readBtn = query(cards[0], '.lc-br-elem-row')
    assert.equal(readBtn.getAttribute('aria-controls'), query(cards[0], '.lc-br-content').id, 'aria-controls wired to expanded body id')

    const paramRows = queryAll(cards[0], '.lc-ts-param-row')
    assert.equal(paramRows.length, 2)
    assert.equal(text(query(paramRows[0], '.lc-ts-param-req')), '✓')
    assert.equal(text(query(paramRows[0], '.lc-ts-param-desc')), 'Path doc')
    assert.equal(text(query(paramRows[1], '.lc-ts-param-req-off')), '·')
    assertElementCount(paramRows[1], '.lc-ts-param-desc', 0)
    assert.equal(queryAll(cards[0], '.lc-ptc-ret').length, 1)

    const tsBtn = query(cards[0], '.lc-ts-json-toggle')
    assert.equal(tsBtn.getAttribute('aria-expanded'), 'false')
    assert.ok(text(tsBtn).startsWith('▸'))
    await click(tsBtn)
    assert.equal(tsBtn.getAttribute('aria-expanded'), 'true')
    assert.ok(text(tsBtn).startsWith('▾'))
    await click(tsBtn)
    assert.equal(tsBtn.getAttribute('aria-expanded'), 'false')
    await click(readBtn)
    assert.equal(readBtn.getAttribute('aria-expanded'), 'false')
    assert.equal(readBtn.getAttribute('aria-controls'), null, 'aria-controls cleared when collapsed')

    const emptyCard = rowByName(m.container, 'emptyObj')
    await click(query(emptyCard, '.lc-br-elem-row'))
    assert.equal(text(query(emptyCard, '.lc-ts-params-empty')), DICT_EN['tool.paramsEmpty'])
    const recordCard = rowByName(m.container, 'recordTool')
    await click(query(recordCard, '.lc-br-elem-row'))
    assert.ok(text(recordCard).includes('Record<string, string>'))
    assertElementCount(recordCard, '.lc-ts-json-toggle', 0)

    const searchInput = m.container.querySelector<HTMLInputElement>('.lc-br-toolctl input')!
    await typeText(searchInput, 'empty params tool')
    assert.deepEqual(
      queryAll(m.container, '.lc-ptc-inner-rows > .lc-br-elem').map(c => text(query(c, '.lc-br-preview'))),
      ['emptyObj'],
    )
    await typeText(searchInput, 'zzzz-nothing')
    assert.ok(text(m.container).includes(DICT_EN['tool.noMatch']))
    assertElementCount(m.container, '.lc-ptc-inner-rows > .lc-br-elem', 0)
    await typeText(searchInput, '')
    assertElementCount(m.container, '.lc-ptc-inner-rows > .lc-br-elem', 5)

    const innerSortBtns = queryAll(query(m.container, '.lc-br-toolctl'), '.lc-gran-btn')
    await click(innerSortBtns[2])
    assert.equal(queryAll(m.container, '.lc-ptc-inner-rows > .lc-br-elem').map(c => text(query(c, '.lc-br-preview')))[0], 'emptyObj')
    await click(innerSortBtns[0])
    assert.equal(queryAll(m.container, '.lc-ptc-inner-rows > .lc-br-elem').length, 5)
    await click(innerSortBtns[1])
    assert.equal(text(query(queryAll(m.container, '.lc-ptc-inner-rows > .lc-br-elem')[0], '.lc-br-preview')), 'read')
    await m.unmount()
  })

  test('guidance absent, loaded-empty text, and undefined fetcher render clean non-looping states', async () => {
    const toolsText = [
      availBlock('absentTool', '', 'tools.absentTool: (args: {}) => Promise<string>'),
      availBlock('emptyGuideTool', '', 'tools.emptyGuideTool: (args: {}) => Promise<string>'),
      availBlock('noFetcherTool', '', 'tools.noFetcherTool: (args: {}) => Promise<string>'),
    ].join('\n\n')
    const systems = [
      sysNode(10, [{name: 'tools:sdk', state: 'active', contentIndex: 0}], 1),
      sysNode(12, [{name: 'tool:emptyGuideTool', state: 'active', contentIndex: 1}], 2),
      sysNode(14, [{name: 'tool:absentTool', state: 'active', contentIndex: 0}], 3),
      sysNode(15, [{name: 'tool:noFetcherTool', state: 'active', contentIndex: 0}], 4),
    ]
    const sdkActive = ptcSdkActiveOf(systems)
    const headerContent = new Map<number, HeaderEpochContent>([[10, {tools: [], systemBlocks: [{text: toolsText}]}]])
    const fetchHeader = (seq: number): Promise<HeaderEpochContent | null> => Promise.resolve(seq === 12 ? {tools: [], systemBlocks: [{text: 'x'}, {text: '   '}, {text: 'unused'}]} : null)
    const m = await mountDirect({sdkActive, headerContent, fetchHeader})
    await click(queryAll(query(m.container, '.lc-ptc-tools-bar'), '.lc-gran-btn')[1])
    const absentCard = rowByName(m.container, 'absentTool')
    await click(query(absentCard, '.lc-br-elem-row'))
    await until(() => text(absentCard).includes(DICT_EN['browser.notInLog']), 'absent guidance fetch renders notInLog note')
    assert.ok(!text(absentCard).includes(DICT_EN['browser.loading']))

    const emptyGuideCard = rowByName(m.container, 'emptyGuideTool')
    await click(query(emptyGuideCard, '.lc-br-elem-row'))
    await flush()
    assert.ok(!text(emptyGuideCard).includes(DICT_EN['browser.loading']), 'loaded empty guidance text shows no eternal loading')
    assert.ok(!text(emptyGuideCard).includes('Tool guidance'), 'empty guidance text omits guidance section')
    await m.unmount()

    const mNoFetcher = await mountDirect({sdkActive, headerContent, fetchHeader: undefined})
    await click(queryAll(query(mNoFetcher.container, '.lc-ptc-tools-bar'), '.lc-gran-btn')[1])
    const nfCard = rowByName(mNoFetcher.container, 'noFetcherTool')
    await click(query(nfCard, '.lc-br-elem-row'))
    assert.ok(text(nfCard).includes(DICT_EN['browser.headerMetaOnly']), text(nfCard))
    await mNoFetcher.unmount()
  })

  test('guidance fetch failure shows retry button after auto-retries and manual retry recovers', async () => {
    silenceFetchWarn()
    vi.useFakeTimers()
    const toolsText = availBlock('retryTool', '', 'tools.retryTool: (args: {}) => Promise<string>')
    const sdkActive = ptcSdkActiveOf([sysNode(10, [{name: 'tools:sdk', state: 'active', contentIndex: 0}], 1), sysNode(12, [{name: 'tool:retryTool', state: 'active', contentIndex: 0}], 2)])
    const headerContent = new Map<number, HeaderEpochContent>([[10, {tools: [], systemBlocks: [{text: toolsText}]}]])
    let shouldSucceed = false
    const fetchHeader = (): Promise<HeaderEpochContent | null> => (shouldSucceed ? Promise.resolve({tools: [], systemBlocks: [{text: 'RECOVERED GUIDE TEXT'}]}) : Promise.reject(new Error('offline')))
    try {
      const m = await mountDirect({sdkActive, headerContent, fetchHeader})
      await click(queryAll(query(m.container, '.lc-ptc-tools-bar'), '.lc-gran-btn')[1])
      const card = rowByName(m.container, 'retryTool')
      await click(query(card, '.lc-br-elem-row'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
      })
      assertElementCount(card, '.lc-br-retry', 1, 'failed guidance fetch renders retry button after retry limit')
      assert.ok(text(card).includes(DICT_EN['browser.loadFailed']))
      shouldSucceed = true
      await click(query(card, '.lc-br-retry'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50)
      })
      assert.ok(text(card).includes('RECOVERED GUIDE TEXT'), text(card))
      await m.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  test('tallyHitsOf handles undefined toolTally and Format B cards omit returns when outputType unknown', async () => {
    const mapText = 'interface ToolArgsMap { onlyArgs: { a: string } }'
    const sdkActive = ptcSdkActiveOf([sysNode(10, [{name: 'tools:sdk', state: 'active', contentIndex: 0}])])
    const headerContent = new Map<number, HeaderEpochContent>([[10, {tools: [], systemBlocks: [{text: mapText}]}]])
    const m = await mountDirect({sdkActive, headerContent})
    await click(queryAll(query(m.container, '.lc-ptc-tools-bar'), '.lc-gran-btn')[1])
    const card = rowByName(m.container, 'onlyArgs')
    assert.equal(text(query(card, '.lc-br-hits')), '×0')
    await click(query(card, '.lc-br-elem-row'))
    assert.ok(text(card).includes(DICT_EN['tool.params']))
    assert.ok(!text(card).includes(DICT_EN['tool.returns']))
    assertElementCount(card, '.lc-ts-json-toggle', 1)
    await m.unmount()
  })

  test('raw fallback renders raw text section without token note paragraph', async () => {
    const rawText = 'brand new future SDK layout without any recognised markers'
    const {sdkActive} = sdkSetup(rawText)
    const headerContent = new Map<number, HeaderEpochContent>([[10, {tools: [], systemBlocks: [{text: rawText}]}]])
    const m = await mountDirect({sdkActive, headerContent})
    const barBtns = queryAll(query(m.container, '.lc-ptc-tools-bar'), '.lc-gran-btn')
    assert.equal(text(query(barBtns[1], '.lc-kind-n')), '0')
    await click(barBtns[1])
    assert.ok(text(m.container).includes(rawText))
    assertElementCount(m.container, '.lc-ptc-inner-note', 0)
    assert.ok(text(m.container).includes(DICT_EN['tool.innerRawSdk']))
    await m.unmount()
  })

  test('changing header.seq remounts inner panel and resets inner query', async () => {
    const {sdkActive, headerContent} = sdkSetup(richToolsText())
    const m = await mountDirect({sdkActive, headerContent, toolTally: {read: 7}})
    await click(queryAll(query(m.container, '.lc-ptc-tools-bar'), '.lc-gran-btn')[1])
    const searchInput = m.container.querySelector<HTMLInputElement>('.lc-br-toolctl input')!
    await typeText(searchInput, 'read')
    assert.equal(searchInput.value, 'read')
    assertElementCount(m.container, '.lc-ptc-inner-rows > .lc-br-elem', 1)
    const nextHeader: HeaderRecord = {seq: 40, time: 40, tools: []}
    await m.update(h(ToolsCategoryBody, baseProps({header: nextHeader, sdkActive, headerContent})))
    const nextInput = m.container.querySelector<HTMLInputElement>('.lc-br-toolctl input')!
    assert.equal(nextInput.value, '')
    assertElementCount(m.container, '.lc-ptc-inner-rows > .lc-br-elem', 5)
    await m.unmount()
  })
})

describe('Browser tools tab end-to-end PTC integration', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = () => {}
  })

  test('reflects post-header tools:sdk deltas at unchanged header, lazy-loads guidance on expand, and retires on live', async () => {
    const v1Text = [
      availBlock('read', 'Read v1', 'tools.read: (args: { file_path: string }) => Promise<string>'),
      availBlock('grep', 'Grep v1', 'tools.grep: (args: { pattern: string }) => Promise<string>'),
    ].join('\n\n')
    const v2Text = [
      availBlock('read', 'Read v2', 'tools.read: (args: { file_path: string }) => Promise<string>'),
      availBlock('glob', 'Glob v2', 'tools.glob: (args: { pattern: string }) => Promise<string>'),
    ].join('\n\n')
    const headers: ContextHeaders = {headers: [{seq: 18, time: 18, tools: [{name: 'run_code', tokens: 120}]}]}
    const map: Record<number, HeaderEpochContent> = {
      18: {tools: [{name: 'run_code', description: 'Program entry', schema: {type: 'object'}}]},
      10: {tools: [], systemBlocks: [{text: v1Text}]},
      12: {tools: [], systemBlocks: [{text: 'SECOND BLOCK INDEX 0'}, {text: 'GUIDE FROM SEQ 12 IDX 1'}]},
      25: {tools: [], systemBlocks: [{text: v2Text}]},
      45: {tools: [], systemBlocks: []},
    }
    const fetched: number[] = []
    const systems: SystemPromptNode[] = [
      sysNode(10, [{name: 'tools:sdk', state: 'active', contentIndex: 0}], 1),
      sysNode(12, [{name: 'tool:read', state: 'active', contentIndex: 1}], 2),
      sysNode(25, [{name: 'tools:sdk', state: 'active', contentIndex: 0}], 3),
      sysNode(45, [{name: 'tools:sdk', state: 'retired'}], 4),
    ]
    const data = tl({
      current: {system: 5000, tools: 120, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 5120},
      systems,
      requests: [req({seq: 20, time: 20, turn: 1, step: 1}), req({seq: 40, time: 40, turn: 1, step: 2})],
      toolTally: {read: 5, grep: 2, glob: 1},
    })
    const m = await mount(
      h(
        Browser,
        props({
          data,
          headers,
          fetchHeader: (seq: number) => {
            fetched.push(seq)
            return Promise.resolve(map[seq] ?? null)
          },
        }),
      ),
    )
    await click(catRow(m, 'tools'))
    await flush()
    assertElementCount(m.container, '.lc-ptc-tools-bar', 0, 'live systems include seq 45 retirement of tools:sdk')

    await pickStep(m, '20')
    await click(catRow(m, 'tools'))
    await until(() => text(m.container).includes('Inner tools2'), 'step 1 inner tools badge shows v1 count 2')
    await until(() => queryAll(m.container, '.lc-ptc-inner-rows > .lc-br-elem').length === 2, 'sole run_code header defaults directly to v1 inner rows without clicking')
    const stepBtns = queryAll(query(m.container, '.lc-ptc-tools-bar'), '.lc-gran-btn')
    assert.equal(stepBtns[1].getAttribute('aria-pressed'), 'true')
    await click(stepBtns[0])
    assert.ok(text(m.container).includes('Program entry'), 'top switch button still shows single run_code schema on demand')
    await click(queryAll(query(m.container, '.lc-ptc-tools-bar'), '.lc-gran-btn')[1])
    await until(() => queryAll(m.container, '.lc-ptc-inner-rows > .lc-br-elem').length === 2, 'switching back to inner restores v1 rows')
    assert.ok(fetched.includes(18) && fetched.includes(10), `header and v1 sdk sysSeq fetched: ${fetched.join(',')}`)
    assert.ok(!fetched.includes(12) && !fetched.includes(25), `guidance and future v2 sdk not fetched at step 1: ${fetched.join(',')}`)
    assert.ok(queryAll(m.container, '.lc-ptc-inner-rows .lc-br-preview').some(e => text(e) === 'grep'))

    const readCard = rowByName(m.container, 'read')
    await click(query(readCard, '.lc-br-elem-row'))
    await until(() => text(readCard).includes('GUIDE FROM SEQ 12 IDX 1'), 'expanding read fetches cross-node guidance from seq 12')
    assert.ok(fetched.includes(12), 'guidance sysSeq 12 lazily fetched on expand')
    assert.ok(!text(readCard).includes('SECOND BLOCK INDEX 0'))

    await pickStep(m, '40')
    await click(catRow(m, 'tools'))
    await until(() => !!m.container.querySelector('.lc-ptc-tools-bar'), 'step 2 mode bar present')
    await click(queryAll(query(m.container, '.lc-ptc-tools-bar'), '.lc-gran-btn')[1])
    await until(() => queryAll(m.container, '.lc-ptc-inner-rows .lc-br-preview').some(e => text(e) === 'glob'), 'step 2 shows v2 inner tool glob from post-header system/message seq 25')
    assert.ok(fetched.includes(25), 'v2 tools:sdk at seq 25 fetched even though request/header stayed at seq 18')
    assert.ok(!queryAll(m.container, '.lc-ptc-inner-rows .lc-br-preview').some(e => text(e) === 'grep'))

    await pickStep(m, 'live')
    await click(catRow(m, 'tools'))
    await flush()
    assertElementCount(m.container, '.lc-ptc-tools-bar', 0, 'returning to live restores retired state with no inner switcher')
    await m.unmount()
  })

  test('delta mode with null inc.header and zero tool count still opens and defaults to inner SDK tools', async () => {
    const sdkText = availBlock('read', 'Read d', 'tools.read: (args: {}) => Promise<string>')
    const headers: ContextHeaders = {
      headers: [
        {seq: 18, time: 18, tools: [{name: 'run_code', tokens: 100}]},
        {seq: 38, time: 38, tools: [{name: 'run_code', tokens: 100}]},
      ],
    }
    const map: Record<number, HeaderEpochContent> = {
      18: {tools: [{name: 'run_code', schema: {type: 'object'}}]},
      38: {tools: [{name: 'run_code', schema: {type: 'object'}}]},
      10: {tools: [], systemBlocks: [{text: sdkText}]},
    }
    const systems = [sysNode(10, [{name: 'tools:sdk', state: 'active', contentIndex: 0}], 1)]
    const data = tl({
      current: {system: 100, tools: 100, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 200},
      systems,
      requests: [req({seq: 20, time: 20, turn: 1, step: 1, system: 100, tools: 100, total: 200}), req({seq: 40, time: 40, turn: 1, step: 2, system: 100, tools: 100, total: 200})],
    })
    const m = await mount(h(Browser, props({data, headers, fetchHeader: (seq: number) => Promise.resolve(map[seq] ?? null)})))
    const deltaBtn = queryAll(m.container, '.lc-br-mode-ctl button')[1]
    if (deltaBtn.getAttribute('aria-pressed') !== 'true') await click(deltaBtn)
    await click(catRow(m, 'tools'))
    await flush()
    await pickStep(m, '40')
    await click(catRow(m, 'tools'))
    assert.ok(catRow(m, 'tools').className.includes('lc-br-cat-open'), 'tools category stays openable and highlighted in delta even with 0 top-tool changes')
    await until(() => queryAll(m.container, '.lc-ptc-inner-rows > .lc-br-elem').length === 1, 'delta mode with inc.header null defaults to inner view from full view.systems')
    assert.equal(text(query(queryAll(m.container, '.lc-ptc-inner-rows > .lc-br-elem')[0], '.lc-br-preview')), 'read')
    await m.unmount()
  })
})

describe('ToolsCategoryBody inner tool source badges', () => {
  const sourceSdkText = [
    availBlock('read', 'Read file description', 'tools.read: (args: { file_path: string }) => Promise<string>'),
    availBlock('mcp__srv__t', 'MCP tool description', 'tools["mcp__srv__t"]: (args: {}) => Promise<string>'),
    availBlock('custom_unknown', 'Unknown source tool', 'tools.custom_unknown: (args: {}) => Promise<string>'),
    availBlock('no_source_tool', 'No source tool', 'tools.no_source_tool: (args: {}) => Promise<string>'),
  ].join('\n\n')

  const innerHeader: HeaderRecord = {seq: 20, time: 20, tools: [{name: 'run_code', tokens: 100}]}

  test('inner rows show plugin badges like top-level rows and filter by source', async () => {
    const {sdkActive, headerContent} = sdkSetup(sourceSdkText)
    const requested: string[][] = []
    const fetchToolSources = (names: readonly string[]): Promise<ReadonlyMap<string, string> | null> => {
      requested.push([...names])
      return Promise.resolve(
        new Map([
          ['read', '@deepseek-ai/dsh-tool-fs'],
          ['mcp__srv__t', 'mcp:srv'],
          ['custom_unknown', UNKNOWN_TOOL_SOURCE],
        ]),
      )
    }
    const m = await mountDirect({header: innerHeader, sdkActive, headerContent, fetchToolSources})
    await until(() => queryAll(m.container, '.lc-ptc-inner-rows .lc-br-tool-plugin').length === 3, 'inner plugin badges render once sources resolve')
    assert.equal(requested.length, 1)
    assert.equal(requested[0].length, 4)

    const readBadge = query(rowByName(m.container, 'read'), '.lc-br-tool-plugin')
    assert.equal(text(readBadge), '@deepseek-ai/dsh-tool-fs')
    assert.equal(readBadge.getAttribute('title'), `@deepseek-ai/dsh-tool-fs · ${DICT_EN['tool.plugin']}`)
    const rowBtn = query(rowByName(m.container, 'read'), '.lc-br-elem-row')
    const kids = [...rowBtn.children]
    assert.ok(kids.findIndex(el => el.classList.contains('lc-br-tool-plugin')) < kids.findIndex(el => el.classList.contains('lc-br-hits')), 'badge sits before hit count like top-level rows')

    assert.equal(text(query(rowByName(m.container, 'mcp__srv__t'), '.lc-br-tool-plugin')), 'mcp:srv')
    const unknownBadge = query(rowByName(m.container, 'custom_unknown'), '.lc-br-tool-plugin')
    assert.equal(text(unknownBadge), DICT_EN['tool.unknown'])
    assert.equal(unknownBadge.getAttribute('title'), DICT_EN['tool.unknownTitle'])
    assertElementCount(rowByName(m.container, 'no_source_tool'), '.lc-br-tool-plugin', 0)

    const searchInput = m.container.querySelector<HTMLInputElement>('.lc-br-toolctl input')!
    await typeText(searchInput, 'dsh-tool-fs')
    assert.deepEqual(
      queryAll(m.container, '.lc-ptc-inner-rows > .lc-br-elem').map(c => text(query(c, '.lc-br-preview'))),
      ['read'],
    )
    await typeText(searchInput, 'mcp:srv')
    assert.deepEqual(
      queryAll(m.container, '.lc-ptc-inner-rows > .lc-br-elem').map(c => text(query(c, '.lc-br-preview'))),
      ['mcp__srv__t'],
    )
    await m.unmount()
  })

  test('Browser forwards fetchToolSources to the inner panel', async () => {
    const sysNodes = [sysNode(10, [{name: 'tools:sdk', state: 'active', contentIndex: 0}], 1)]
    const headers: ContextHeaders = {headers: [{seq: 20, time: 20, tools: [{name: 'run_code', tokens: 100}]}]}
    const map: Record<number, HeaderEpochContent> = {20: {tools: [{name: 'run_code', schema: {type: 'object'}}]}, 10: {tools: [], systemBlocks: [{text: sourceSdkText}]}}
    const data = tl({
      current: {system: 100, tools: 100, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 200},
      systems: sysNodes,
      requests: [req({seq: 20, time: 20, turn: 1, step: 1, system: 100, tools: 100, total: 200})],
    })
    const m = await mount(
      h(
        Browser,
        props({
          data,
          headers,
          fetchHeader: (seq: number) => Promise.resolve(map[seq] ?? null),
          fetchToolSources: names => Promise.resolve(new Map(names.filter(n => n === 'read').map(n => [n, '@deepseek-ai/dsh-tool-fs']))),
        }),
      ),
    )
    await click(catRow(m, 'tools'))
    await until(() => queryAll(m.container, '.lc-ptc-inner-rows .lc-br-tool-plugin').length === 1, 'Browser inner row renders forwarded source badge')
    assert.equal(text(query(rowByName(m.container, 'read'), '.lc-br-tool-plugin')), '@deepseek-ai/dsh-tool-fs')
    await m.unmount()
  })

  test('missing fetcher, raw SDK without parsed tools, and post-unmount resolution never leave stale badges', async () => {
    const {sdkActive, headerContent} = sdkSetup(sourceSdkText)
    const mNoFetcher = await mountDirect({header: innerHeader, sdkActive, headerContent, fetchToolSources: undefined})
    await until(() => queryAll(mNoFetcher.container, '.lc-ptc-inner-rows > .lc-br-elem').length === 4, 'inner rows render without a source fetcher')
    assertElementCount(mNoFetcher.container, '.lc-ptc-inner-rows .lc-br-tool-plugin', 0)
    await mNoFetcher.unmount()

    const rawSetup = sdkSetup('raw sdk prose without declarations')
    let rawCalls = 0
    const mRaw = await mountDirect({
      header: innerHeader,
      sdkActive: rawSetup.sdkActive,
      headerContent: rawSetup.headerContent,
      fetchToolSources: () => {
        rawCalls++
        return Promise.resolve(new Map([['read', 'pkg']]))
      },
    })
    assert.ok(text(mRaw.container).includes('raw sdk prose without declarations'), text(mRaw.container))
    assert.equal(rawCalls, 0, 'unparseable raw SDK skips source fetch')
    await mRaw.unmount()

    let release: ((value: ReadonlyMap<string, string>) => void) | undefined
    const pending = new Promise<ReadonlyMap<string, string>>(resolve => {
      release = resolve
    })
    const mUnmount = await mountDirect({header: innerHeader, sdkActive, headerContent, fetchToolSources: () => pending})
    await mUnmount.unmount()
    release?.(new Map([['read', 'pkg']]))
    await act(async () => {})
    await flush()
  })
})

describe('tools category row count with inner SDK tools', () => {
  const countText = (m: Mounted): string => text(query(catRow(m, 'tools'), '.lc-br-cat-count'))
  function innerSdkFixture() {
    const twoTools = [availBlock('read', 'Read file', 'tools.read: (args: {}) => Promise<string>'), availBlock('write', 'Write file', 'tools.write: (args: {}) => Promise<string>')].join('\n\n')
    const headers: ContextHeaders = {headers: [{seq: 20, time: 20, tools: [{name: 'run_code', tokens: 100}]}]}
    const data = tl({
      current: {system: 100, tools: 100, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 200},
      systems: [sysNode(10, [{name: 'tools:sdk', state: 'active', contentIndex: 0}], 1)],
      requests: [req({seq: 20, time: 20, turn: 1, step: 1, system: 100, tools: 100, total: 200})],
    })
    const map: Record<number, HeaderEpochContent> = {20: {tools: [{name: 'run_code', schema: {type: 'object'}}]}, 10: {tools: [], systemBlocks: [{text: twoTools}]}}
    return {data, headers, map}
  }

  test('ToolsCatCount formats localized base and inner item counts with wrappable chunks only when inner tools exist', async () => {
    const zh = makeKit('zh').t
    const m1 = await mount(h(ToolsCatCount, {t: zh, count: 1, innerCount: 45}))
    assert.equal(text(m1.container), '1 项 (45 项)')
    assertElementCount(m1.container, '.lc-br-cat-count-part', 2)
    assert.ok(query(m1.container, '.lc-br-cat-count').className.includes('lc-br-cat-count-multi'))
    await m1.unmount()

    const m0 = await mount(h(ToolsCatCount, {t: zh, count: 1, innerCount: 0}))
    assert.equal(text(m0.container), '1 项')
    assertElementCount(m0.container, '.lc-br-cat-count-part', 0)
    assert.ok(!query(m0.container, '.lc-br-cat-count').className.includes('lc-br-cat-count-multi'))
    await m0.unmount()

    const mEn = await mount(h(ToolsCatCount, {t: makeKit('en').t, count: 1, innerCount: 45}))
    assert.equal(text(mEn.container), '1 Items (45 Items)')
    await mEn.unmount()
  })

  test('CSS wraps multi-part count between chunks without splitting or overlapping token badges', () => {
    const css = readFileSync(new URL('../../../src/client/styles/browser.css', import.meta.url), 'utf8')
    const baseIdx = css.indexOf('.lc-br-cat-count {')
    const multiIdx = css.indexOf('.lc-br-cat-count-multi {')
    assert.ok(baseIdx > 0 && multiIdx > baseIdx, 'multi-part rule follows base nowrap rule so override wins cascade')
    const sliceRule = (selector: string) => css.slice(css.indexOf(selector), css.indexOf('}', css.indexOf(selector)))
    assert.ok(sliceRule('.lc-br-cat-count-multi {').includes('white-space: normal') && sliceRule('.lc-br-cat-count-multi {').includes('min-width: 0'))
    assert.ok(sliceRule('.lc-br-cat-count-part {').includes('white-space: nowrap') && sliceRule('.lc-br-cat-count-part {').includes('inline-block'))
    assert.ok(sliceRule('.lc-br-count-grp:has(> .lc-br-cat-count-multi) {').includes('min-width: min-content'))
  })

  test('Browser shows 1 (N) items once inner SDK content is loaded and keeps plain top count otherwise', async () => {
    const {data: baseData, headers, map} = innerSdkFixture()
    const fetchHeader = (seq: number) => Promise.resolve(map[seq] ?? null)

    const asked: number[] = []
    const m = await mount(
      h(
        Browser,
        props({
          data: baseData,
          headers,
          fetchHeader: (seq: number) => {
            asked.push(seq)
            return fetchHeader(seq)
          },
        }),
      ),
    )
    await until(() => countText(m) === '1 Items (2 Items)', 'collapsed tools row shows inner item count without user expanding category')
    assert.ok(asked.includes(10), 'active tools:sdk block fetched on mount to compute collapsed inner count')
    assert.ok(!catRow(m, 'tools').className.includes('lc-br-cat-open'), 'tools category remains unopened while count shows')
    await click(catRow(m, 'tools'))
    assert.equal(countText(m), '1 Items (2 Items)', 'expanding keeps loaded inner count')
    await click(catRow(m, 'tools'))
    assert.equal(countText(m), '1 Items (2 Items)', 'collapsing keeps loaded inner count')

    const deltaBtn = queryAll(m.container, '.lc-br-mode-ctl button')[1]
    if (deltaBtn.getAttribute('aria-pressed') !== 'true') await click(deltaBtn)
    await flush()
    assert.ok(!countText(m).includes('('), 'delta mode keeps plain delta top count without mixing total inner count')
    await m.unmount()

    const rawMap: Record<number, HeaderEpochContent> = {...map, 10: {tools: [], systemBlocks: [{text: 'unstructured sdk prose'}]}}
    const mRaw = await mount(h(Browser, props({data: baseData, headers, fetchHeader: (seq: number) => Promise.resolve(rawMap[seq] ?? null)})))
    await click(catRow(mRaw, 'tools'))
    await flush()
    assert.equal(countText(mRaw), '1 Items', 'raw unparsed SDK with zero parsed tools omits parenthetical')
    await mRaw.unmount()

    const nativeData = tl({
      current: {system: 100, tools: 200, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 300},
      requests: [req({seq: 20, time: 20, turn: 1, step: 1, system: 100, tools: 200, total: 300})],
    })
    const nativeHeaders: ContextHeaders = {
      headers: [
        {
          seq: 20,
          time: 20,
          tools: [
            {name: 'read', tokens: 50},
            {name: 'write', tokens: 60},
          ],
        },
      ],
    }
    const mNative = await mount(h(Browser, props({data: nativeData, headers: nativeHeaders, fetchHeader: undefined})))
    assert.equal(countText(mNative), '2 Items')
    await mNative.unmount()
  })

  test('failed or absent inner SDK prefetch surfaces retry and missing hints in tools tab', async () => {
    silenceFetchWarn()
    vi.useFakeTimers()
    try {
      const {data, headers, map} = innerSdkFixture()
      let sdkOnline = false
      let sdkFetches = 0
      const fetchHeader = (seq: number): Promise<HeaderEpochContent | null> => {
        if (seq === 10) {
          sdkFetches++
          return sdkOnline ? Promise.resolve(map[10]) : Promise.reject(new Error('offline'))
        }
        return Promise.resolve(map[seq] ?? null)
      }
      const m = await mount(h(Browser, props({data, headers, fetchHeader})))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
      })
      assert.equal(sdkFetches, 4, 'inner SDK prefetch auto-retried three times before failing')
      assert.equal(countText(m), '1 Items', 'failed prefetch never shows a stale inner count')
      sdkOnline = true
      await click(catRow(m, 'tools'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10)
      })
      assertElementCount(m.container, '.lc-ptc-inner-rows > .lc-br-elem', 0)
      assertElementCount(m.container, '.lc-br-retry', 1, 'failed inner SDK prefetch shows retry button')
      assert.ok(text(m.container).includes(DICT_EN['browser.loadFailed']), text(m.container))
      assert.ok(!text(m.container).includes(DICT_EN['browser.loading']), text(m.container))
      await click(catRow(m, 'tools'))
      await click(catRow(m, 'tools'))
      assertElementCount(m.container, '.lc-br-retry', 1, 'collapse and reopen keeps retry available')
      await click(query(m.container, '.lc-br-retry'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10)
      })
      assert.equal(sdkFetches, 5, 'manual retry refetches the SDK record')
      assertElementCount(m.container, '.lc-ptc-inner-rows > .lc-br-elem', 2, 'retry loads inner SDK tools')
      assert.equal(countText(m), '1 Items (2 Items)', 'retry restores the collapsed inner count')
      await m.unmount()

      const mAbsent = await mount(h(Browser, props({data, headers, fetchHeader: (seq: number) => Promise.resolve(seq === 20 ? map[20] : null)})))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10)
      })
      await click(catRow(mAbsent, 'tools'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10)
      })
      assert.ok(text(mAbsent.container).includes(DICT_EN['browser.notInLog']), text(mAbsent.container))
      assert.ok(!text(mAbsent.container).includes(DICT_EN['browser.loading']), text(mAbsent.container))
      assertElementCount(mAbsent.container, '.lc-br-retry', 0)
      await mAbsent.unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})
