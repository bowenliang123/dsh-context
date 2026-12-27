// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {afterEach, describe, test, vi} from 'vitest'
import {panelFlagsOf, panelHeadRows, panelShownRowsOf, panelStepsOf, readPanelBriefs, readPanelRecent, PANEL_STEP_COUNT, PANEL_SERIES_ROWS} from '../../src/client/panelSeries'
import {capPanelBlocks, maxPanelBlocksOf, panelBlocksOf, panelWindowOf} from '../../src/shared/panel'
import type {ContextEventRecord, ContextTimeline, RequestRecord, SurfaceNode, SystemPromptNode} from '../../src/shared/types'

function request(over: Partial<RequestRecord> & {seq: number}): RequestRecord {
  return {turn: 1, step: 1, time: 0, total: 100, system: 10, tools: 20, user: 30, inject: 0, skill: 0, assistant: 30, tool: 10, ...over}
}

function event(seq: number, kind: ContextEventRecord['kind'], over: Partial<ContextEventRecord> = {}): ContextEventRecord {
  return {seq, time: 0, kind, ...over}
}

function surfaceNode(seq: number, cat: SurfaceNode['cat'], tokens: number, over: Partial<SurfaceNode> = {}): SurfaceNode {
  return {seq, cat, tokens, ...over}
}

function systemNode(seq: number, tokens: number): SystemPromptNode {
  return {seq, time: 0, tokens}
}

function head(over: Partial<ContextTimeline> = {}): ContextTimeline {
  return {ok: true, current: {system: 10, tools: 20, user: 30, inject: 0, skill: 0, assistant: 30, tool: 10, total: 100}, requests: [], events: [], nodes: [], droppedNodes: 0, archive: [], ...over}
}

function series(count: number, over: (index: number) => Partial<RequestRecord> = () => ({})): RequestRecord[] {
  return Array.from({length: count}, (_, index) => request({seq: 1 + index, step: index + 1, user: 100 + index * 10, assistant: 100 + index * 20, total: 240 + index * 30, ...over(index)}))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('panelSeries: step increments', () => {
  test('an empty series yields no steps', () => {
    assert.deepEqual(panelStepsOf([]), [])
  })

  test('a short series prices only the deltas after its first request', () => {
    const rows = [request({seq: 1}), request({seq: 3, turn: 2, step: 1, user: 35, assistant: 40, total: 115}), request({seq: 5, turn: undefined, step: undefined, user: 40, assistant: 50, total: 130})]
    const steps = panelStepsOf(rows)
    assert.equal(steps.length, 2)
    assert.equal(steps[0].seq, 3)
    assert.equal(steps[0].gross, 15)
    assert.equal(steps[0].net, 15)
    assert.deepEqual(
      steps[0].up.map(part => [part.key, part.value]),
      [
        ['user', 5],
        ['assistant', 10],
      ],
    )
    assert.deepEqual(
      steps[0].changes.map(part => [part.key, part.value]),
      [
        ['user', 5],
        ['assistant', 10],
      ],
    )
    assert.equal(steps[1].gross, 15)
    assert.equal(steps[1].net, 15)
    assert.equal('turn' in steps[1], false)
    assert.equal('step' in steps[1], false)
  })

  test('a single request has no delta yet', () => {
    assert.deepEqual(panelStepsOf([request({seq: 1})]), [])
  })

  test('a step carries the request active time only when the request reports one', () => {
    const steps = panelStepsOf([request({seq: 1, activeMs: 700}), request({seq: 3, activeMs: 4_250}), request({seq: 5, activeMs: 0}), request({seq: 7})])
    assert.deepEqual(
      steps.map(step => step.activeMs),
      [4_250, 0, undefined],
    )
    assert.equal('activeMs' in steps[2], false)
  })

  test('a long series shows the last twenty requests, each against the request before it', () => {
    const rows = Array.from({length: 22}, (_, index) => request({seq: 1 + index, step: index + 1, user: 100 + index * 10, assistant: 100 + index * 20, total: 240 + index * 30}))
    const steps = panelStepsOf(rows)
    assert.equal(steps.length, 20)
    assert.equal(steps[0].seq, 3)
    assert.equal(steps[19].seq, 22)
    assert.equal(steps[1].gross, 30)
    assert.equal(steps[1].net, 30)
  })

  test('a shrinking step keeps its net drop and shows no growth segments', () => {
    const rows = [request({seq: 1, user: 100, assistant: 100, tool: 100, total: 330}), request({seq: 2, user: 90, assistant: 90, tool: 90, total: 300})]
    const steps = panelStepsOf(rows)
    assert.equal(steps[0].gross, 0)
    assert.equal(steps[0].up.length, 0)
    assert.deepEqual(
      steps[0].changes.map(part => [part.key, part.value]),
      [
        ['user', -10],
        ['assistant', -10],
        ['tool', -10],
      ],
    )
    assert.equal(steps[0].net, -30)
  })

  test('the painted rows keep the same window as the step bars', () => {
    assert.deepEqual(panelShownRowsOf([]), [])
    assert.deepEqual(panelShownRowsOf([request({seq: 1})]), [])
    const short = [request({seq: 1}), request({seq: 2}), request({seq: 3})]
    assert.deepEqual(
      panelShownRowsOf(short).map(row => row.seq),
      [2, 3],
    )
    const long = series(PANEL_STEP_COUNT + 2)
    const shown = panelShownRowsOf(long)
    assert.equal(shown.length, PANEL_STEP_COUNT)
    assert.equal(shown[0].seq, 3)
    assert.equal(shown[PANEL_STEP_COUNT - 1].seq, 22)
  })
})

describe('panelSeries: milestone flags', () => {
  test('no rows or a lone baseline row has no flags', () => {
    assert.deepEqual(panelFlagsOf([], [event(1, 'compaction')]), [])
    assert.deepEqual(panelFlagsOf([request({seq: 1})], [event(2, 'compaction')]), [])
  })

  test('an event lands on the first step that carries it, and the baseline and older events stay out', () => {
    const rows = [request({seq: 10}), request({seq: 12}), request({seq: 14})]
    const flags = panelFlagsOf(rows, [
      event(9, 'compaction'),
      event(10, 'prune'),
      event(11, 'inject', {sub: 'skill', name: 'tdd'}),
      event(13, 'inject', {sub: 'skill', name: 'review'}),
      event(15, 'goal-create'),
    ])
    assert.deepEqual(
      flags.map(flag => [flag.targetIdx, flag.targetSeq, flag.leadKind]),
      [
        [0, 12, 'skill'],
        [1, 14, 'skill'],
      ],
    )
    assert.equal(
      flags.some(flag => flag.entries.some(entry => entry.kind === 'compaction' || entry.kind === 'prune')),
      false,
    )
  })

  test('several kinds on one step merge into the leading flag, and metric peaks never flag', () => {
    const rows = [request({seq: 1, total: 100}), request({seq: 3, total: 130, activeMs: 4_000}), request({seq: 5, total: 300, activeMs: 900})]
    const flags = panelFlagsOf(rows, [event(4, 'inject', {sub: 'skill', name: 'tdd'}), event(4, 'compaction', {tokens: 900}), event(4, 'todo-add', {count: 2})])
    assert.equal(flags.length, 1)
    assert.equal(flags[0].targetIdx, 1)
    assert.equal(flags[0].targetSeq, 5)
    assert.equal(flags[0].leadKind, 'compaction')
    assert.deepEqual(
      flags[0].entries.map(entry => entry.kind),
      ['compaction', 'todo-add', 'skill'],
    )
  })

  test('a long series keeps only the flags of the painted twenty steps', () => {
    const rows = series(PANEL_STEP_COUNT + 2)
    const flags = panelFlagsOf(rows, [event(2, 'compaction'), event(3, 'prune'), event(22, 'model', {from: 'a', to: 'b'})])
    assert.deepEqual(
      flags.map(flag => [flag.targetIdx, flag.targetSeq]),
      [
        [0, 3],
        [19, 22],
      ],
    )
  })

  test('an event newer than the newest painted step has no bar to land on', () => {
    const rows = [request({seq: 1}), request({seq: 3}), request({seq: 5})]
    assert.deepEqual(panelFlagsOf(rows, [event(6, 'compaction')]), [])
  })

  test('a cua event becomes a boundary flag on the step that carries it', () => {
    const rows = [request({seq: 1, total: 100}), request({seq: 3, total: 200, activeMs: 5})]
    const flags = panelFlagsOf(rows, [event(2, 'cua')])
    assert.deepEqual(
      flags.map(flag => [flag.targetIdx, flag.targetSeq, flag.leadKind]),
      [[0, 3, 'cua']],
    )
    assert.deepEqual(
      flags[0].entries.map(entry => entry.kind),
      ['cua'],
    )
  })

  test('timeline task milestones land as boundary flags on the panel steps that carry them', () => {
    const rows = [request({seq: 10}), request({seq: 12}), request({seq: 14}), request({seq: 16})]
    const flags = panelFlagsOf(rows, [
      event(9, 'timeline-tree-create', {name: 'Old plan'}),
      event(11, 'timeline-tree-create', {name: 'Ship'}),
      event(11, 'timeline-task-blocked', {count: 1, items: ['stuck']}),
      event(13, 'timeline-task-add', {count: 2, items: ['a', 'b']}),
      event(13, 'timeline-task-done', {count: 1, items: ['c']}),
      event(15, 'timeline-task-done', {count: 1, items: ['d']}),
    ])
    assert.deepEqual(
      flags.map(flag => [flag.targetIdx, flag.targetSeq, flag.leadKind, flag.anchor]),
      [
        [0, 12, 'timeline-task-blocked', 'boundary'],
        [1, 14, 'timeline-task-done', 'boundary'],
        [2, 16, 'timeline-task-done', 'boundary'],
      ],
    )
    assert.equal(
      flags[0].entries.some(entry => entry.kind === 'timeline-tree-create'),
      true,
    )
    assert.equal(
      flags[1].entries.some(entry => entry.kind === 'timeline-task-add'),
      true,
    )
  })
})

describe('panelSeries: head rows', () => {
  test('no head has no rows, events or sequence', () => {
    assert.deepEqual(panelHeadRows(null), {rows: null, events: [], seq: null})
  })

  test('a full head serves its own tail and names the last sequence it holds', () => {
    const rows = [request({seq: 1}), request({seq: 2})]
    const events = [event(2, 'compaction')]
    const read = panelHeadRows(head({requests: rows, events, last: {seq: 2, total: 100}}))
    assert.deepEqual(read.rows, rows)
    assert.deepEqual(read.events, events)
    assert.equal(read.seq, 2)
    const fallback = panelHeadRows(head({requests: rows}))
    assert.equal(fallback.seq, 2)
  })

  test('a slim head names its last sequence and fetches the rows', () => {
    assert.deepEqual(panelHeadRows(head({last: {seq: 9, total: 100}})), {rows: null, events: [], seq: 9})
    assert.deepEqual(panelHeadRows(head()), {rows: null, events: [], seq: null})
  })
})

describe('panelSeries: facts read', () => {
  function stubFetch(value: unknown, calls: {body?: Record<string, unknown>; signal?: AbortSignal}[] = []): void {
    vi.stubGlobal('fetch', async (input: unknown, init?: {body?: string; signal?: AbortSignal}) => {
      const body = JSON.parse(init?.body ?? '{}') as Record<string, unknown>
      calls.push({body, ...(init?.signal === undefined ? {} : {signal: init.signal})})
      return {ok: String(input) === 'api/dsh-context/facts', json: async () => value}
    })
  }

  test('posts the bounded panel window and returns its rows with the in-window events', async () => {
    const rows = [request({seq: 1}), request({seq: 2})]
    const events = [event(2, 'compaction', {tokens: 40})]
    const calls: {body?: Record<string, unknown>; signal?: AbortSignal}[] = []
    stubFetch({ok: true, value: {rev: 3, live: true, parts: {recent: {requests: rows, events}}}}, calls)
    const controller = new AbortController()
    const read = await readPanelRecent('s1', controller.signal)
    assert.deepEqual(read.requests, rows)
    assert.deepEqual(read.events, events)
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0].body, {sessionId: 's1', parts: ['recent'], window: {requestsTail: PANEL_SERIES_ROWS}})
    assert.equal(calls[0].signal, controller.signal)
  })

  test('a null, missing, or incomplete recent window is not served', async () => {
    stubFetch({ok: true, value: null})
    assert.deepEqual(await readPanelRecent('s1', new AbortController().signal), {requests: null, events: []})
    stubFetch({ok: true, value: {rev: 3, live: true, parts: {}, missing: ['recent']}})
    assert.deepEqual(await readPanelRecent('s1', new AbortController().signal), {requests: null, events: []})
    stubFetch({ok: true, value: {rev: 3, live: true, parts: {}, missing: ['nodes']}})
    assert.deepEqual(await readPanelRecent('s1', new AbortController().signal), {requests: null, events: []})
    stubFetch({ok: true, value: {rev: 3, live: true, parts: {}}})
    assert.deepEqual(await readPanelRecent('s1', new AbortController().signal), {requests: null, events: []})
    stubFetch({ok: true, value: {rev: 3, live: true, parts: {recent: {requests: [request({seq: 2})]}}}})
    assert.deepEqual(await readPanelRecent('s1', new AbortController().signal), {requests: null, events: []})
    stubFetch({ok: true, value: {rev: 3, live: true, parts: {recent: {events: []}}}})
    assert.deepEqual(await readPanelRecent('s1', new AbortController().signal), {requests: null, events: []})
  })

  test('posts the brief part and serves only a decoded window', async () => {
    const calls: {body?: Record<string, unknown>; signal?: AbortSignal}[] = []
    stubFetch({ok: true, value: {rev: 3, live: true, parts: {brief: [{seq: 3, inputs: []}]}}}, calls)
    assert.deepEqual(await readPanelBriefs('s1', new AbortController().signal), [{seq: 3, inputs: []}])
    assert.deepEqual(calls[0].body, {sessionId: 's1', parts: ['brief'], window: {requestsTail: PANEL_SERIES_ROWS}})
    stubFetch({ok: true, value: null})
    assert.equal(await readPanelBriefs('s1', new AbortController().signal), null)
    stubFetch({ok: true, value: {rev: 3, live: true, parts: {}, missing: ['brief']}})
    assert.equal(await readPanelBriefs('s1', new AbortController().signal), null)
    stubFetch({ok: true, value: {rev: 3, live: true, parts: {}}})
    assert.equal(await readPanelBriefs('s1', new AbortController().signal), null)
  })
})

describe('panelSeries: stacked blocks', () => {
  test('panelWindowOf names its baseline and shown tail', () => {
    assert.equal(panelWindowOf([]), null)
    const rows = [request({seq: 1}), request({seq: 2}), request({seq: 3})]
    assert.deepEqual(panelWindowOf(rows), {baseline: rows[0], shown: [rows[1], rows[2]]})
  })

  test('splits each positive category delta into its own blocks stacked bottom-to-top from old to new', () => {
    const rows = [
      request({seq: 1, system: 10, tools: 20, user: 30, inject: 0, skill: 0, assistant: 100, tool: 50}),
      request({seq: 10, system: 100, tools: 120, user: 30, inject: 60, skill: 40, assistant: 300, tool: 450}),
    ]
    const nodes = [
      surfaceNode(10, 'tool', 999),
      surfaceNode(6, 'tool', 300),
      surfaceNode(1, 'assistant', 200),
      surfaceNode(3, 'tool', 0),
      surfaceNode(8, 'inject', 60),
      surfaceNode(4, 'tool', 100),
      surfaceNode(0, 'user', 30),
    ]
    const archive = [surfaceNode(5, 'tool', 500, {gone: 8}), surfaceNode(2, 'user', 50, {gone: 3})]
    const systems = [systemNode(7, 60), systemNode(3, 30), systemNode(9, 0), systemNode(0, 10), systemNode(10, 5)]
    const blocks = panelBlocksOf(rows, {nodes, archive, systems})
    assert.deepEqual(Object.keys(blocks), ['10'])
    assert.deepEqual(
      blocks[10].map(block => [block.key, block.value]),
      [
        ['assistant', 200],
        ['system', 30],
        ['tool', 100],
        ['tool', 300],
        ['system', 60],
        ['inject', 60],
        ['tools', 100],
        ['skill', 40],
      ],
    )
    assert.equal(
      blocks[10].reduce((sum, block) => sum + block.value, 0),
      890,
    )
    assert.deepEqual(
      blocks[10].map(block => block.color),
      [
        'var(--color-blue-500)',
        'var(--color-indigo-500)',
        'var(--color-teal-500)',
        'var(--color-teal-500)',
        'var(--color-indigo-500)',
        'var(--color-purple-500)',
        'var(--color-amber-500)',
        'var(--color-orange-500)',
      ],
    )
    assert.deepEqual(
      panelBlocksOf(rows, {nodes, archive})[10].map(block => block.key),
      ['assistant', 'tool', 'tool', 'inject', 'system', 'tools', 'skill'],
    )
  })

  test('keeps archived nodes still live at the step and advances the pool window across steps', () => {
    const rows = [request({seq: 1, tool: 0, user: 0}), request({seq: 8, tool: 200, user: 0}), request({seq: 20, tool: 230, user: 10})]
    const nodes = [surfaceNode(6, 'tool', 60), surfaceNode(12, 'tool', 30), surfaceNode(4, 'tool', 100), surfaceNode(15, 'user', 10)]
    const archive = [surfaceNode(5, 'tool', 40, {gone: 9}), surfaceNode(3, 'tool', 500, {gone: 4})]
    const blocks = panelBlocksOf(rows, {nodes, archive})
    assert.deepEqual(
      blocks[8].map(block => [block.key, block.value]),
      [
        ['tool', 100],
        ['tool', 40],
        ['tool', 60],
      ],
    )
    assert.deepEqual(
      blocks[20].map(block => [block.key, block.value]),
      [
        ['tool', 30],
        ['user', 10],
      ],
    )
    const many = Array.from({length: 24}, (_, index) => request({seq: 1 + index, tool: index * 10}))
    const longPool = Array.from({length: 23}, (_, index) => surfaceNode(2 + index, 'tool', 10))
    const longBlocks = panelBlocksOf(many, {nodes: longPool, archive: []})
    assert.equal(Object.keys(longBlocks).length, PANEL_STEP_COUNT)
    assert.equal(longBlocks[24].length, 1)
    assert.deepEqual(panelBlocksOf([], {nodes, archive}), {})
    assert.deepEqual(panelBlocksOf([request({seq: 1})], {nodes, archive}), {})
  })

  test('anchors system blocks from archived system prompts by their real seq and tools at the exact request header seq', () => {
    const rows = [request({seq: 100, system: 10, tools: 20, user: 0, assistant: 50, tool: 10}), request({seq: 110, system: 70, tools: 60, user: 30, inject: 20, assistant: 80, tool: 10})]
    const nodes = [surfaceNode(100, 'assistant', 30), surfaceNode(104, 'user', 30), surfaceNode(106, 'inject', 20)]
    const systems = [systemNode(500, 50)]
    const systemArchive = [
      {...systemNode(102, 30), gone: 200},
      {...systemNode(103, 20), gone: 200},
      {...systemNode(105, 999), gone: 108},
    ]
    const headerSeqs = [99, 105, 111]
    const blocks = panelBlocksOf(rows, {nodes, archive: [], systems, systemArchive, headerSeqs})[110]
    assert.deepEqual(
      blocks.map(block => [block.key, block.value]),
      [
        ['assistant', 30],
        ['system', 36],
        ['system', 24],
        ['user', 30],
        ['tools', 40],
        ['inject', 20],
      ],
    )
    assert.equal(
      blocks.reduce((sum, block) => sum + block.value, 0),
      180,
    )
    const fallbackTools = panelBlocksOf(rows, {nodes, archive: []})[110]
    assert.deepEqual(fallbackTools[fallbackTools.length - 1].key, 'tools')
    assert.deepEqual(fallbackTools[fallbackTools.length - 2].key, 'system')
  })

  test('caps dense blocks for short bars while preserving total value and chronological span, and caps every positive bar', () => {
    const tiny = Array.from({length: 40}, (_, index) => ({key: index % 2 === 0 ? 'tool' : 'inject', color: index % 2 === 0 ? 'teal' : 'purple', value: 10 + index}))
    assert.equal(capPanelBlocks(tiny, 5).length, 5)
    assert.equal(capPanelBlocks(tiny, 0), tiny)
    assert.equal(capPanelBlocks(tiny, 40), tiny)
    const capped = capPanelBlocks(tiny, 5)
    assert.ok(Math.abs(capped.reduce((sum, block) => sum + block.value, 0) - tiny.reduce((sum, block) => sum + block.value, 0)) < 1e-9)
    assert.ok(capped.every((block, index) => index === 0 || block.value > 0))
    assert.equal(maxPanelBlocksOf(1), 1)
    assert.equal(maxPanelBlocksOf(10), 6)
    assert.ok(maxPanelBlocksOf(52) >= 30)

    const nodes = [...Array.from({length: 40}, (_, index) => surfaceNode(2 + index, 'tool', 10)), surfaceNode(61, 'tool', 40000), surfaceNode(62, 'user', 100)]
    const rows = [request({seq: 1, tool: 0, user: 0, system: 0}), request({seq: 60, tool: 400, user: 0, system: 0}), request({seq: 63, tool: 40400, user: 100, system: 0})]
    const steps = panelStepsOf(rows, panelBlocksOf(rows, {nodes, archive: []}))
    assert.equal(steps.length, 2)
    assert.equal(steps[0].blocks.length, 2)
    assert.ok(Math.abs(steps[0].blocks.reduce((sum, block) => sum + block.value, 0) - steps[0].gross) < 1e-9)
    assert.deepEqual(
      steps[1].blocks.map(block => block.key),
      ['tool', 'user'],
    )

    const fallbackEmpty = panelStepsOf([request({seq: 1, tool: 0}), request({seq: 3, tool: 50})], {3: []})
    assert.deepEqual(fallbackEmpty[0].blocks, fallbackEmpty[0].up)
  })

  test('panelStepsOf uses provided blocks by sequence and falls back to category up parts', () => {
    const rows = [request({seq: 1, user: 10, assistant: 10}), request({seq: 3, user: 15, assistant: 25})]
    const custom = [
      {key: 'assistant', color: 'a', value: 10},
      {key: 'user', color: 'u', value: 5},
    ]
    const withBlocks = panelStepsOf(rows, {3: custom})
    assert.deepEqual(withBlocks[0].blocks, custom)
    const partial = panelStepsOf(rows, {99: custom})
    assert.deepEqual(partial[0].blocks, partial[0].up)
    assert.deepEqual(panelStepsOf(rows)[0].blocks, panelStepsOf(rows)[0].up)
    assert.deepEqual(panelStepsOf([], {3: custom}), [])
  })

  test('panelHeadRows derives blocks from head nodes, archive and systems', () => {
    const rows = [request({seq: 1, tool: 10, tools: 10}), request({seq: 3, tool: 50, tools: 30})]
    const data = head({requests: rows, nodes: [surfaceNode(2, 'tool', 40)], last: {seq: 3, total: 50}})
    const read = panelHeadRows(data, [2, 3])
    assert.deepEqual(
      read.blocks?.[3].map(block => block.key),
      ['tools', 'tool'],
    )
    assert.equal(panelHeadRows(head()).blocks, undefined)
    assert.equal(panelHeadRows(null).blocks, undefined)
  })

  test('readPanelRecent returns decoded blocks when the host serves them', async () => {
    const rows = [request({seq: 1}), request({seq: 2})]
    const events = [event(2, 'prune')]
    const blocks = {2: [{key: 'user', color: 'var(--color-green-500)', value: 4}]}
    vi.stubGlobal('fetch', async () => ({ok: true, json: async () => ({ok: true, value: {rev: 3, live: true, parts: {recent: {requests: rows, events, blocks}}}})}))
    const read = await readPanelRecent('s1', new AbortController().signal)
    assert.deepEqual(read, {requests: rows, events, blocks})
    vi.stubGlobal('fetch', async () => ({ok: true, json: async () => ({ok: true, value: {rev: 3, live: true, parts: {recent: {requests: rows, events}}}})}))
    assert.deepEqual(await readPanelRecent('s1', new AbortController().signal), {requests: rows, events})
  })
})
