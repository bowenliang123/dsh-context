// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { afterEach, describe, test, vi } from 'vitest'
import { panelFlagsOf, panelHeadRows, panelShownRowsOf, panelStepsOf, readPanelBriefs, readPanelRecent, PANEL_STEP_COUNT, PANEL_SERIES_ROWS } from '../../src/client/panelSeries'
import type { ContextEventRecord, ContextTimeline, RequestRecord } from '../../src/shared/types'

function request(over: Partial<RequestRecord> & { seq: number }): RequestRecord {
  return { turn: 1, step: 1, time: 0, total: 100, system: 10, tools: 20, user: 30, inject: 0, skill: 0, assistant: 30, tool: 10, ...over }
}

function event(seq: number, kind: ContextEventRecord['kind'], over: Partial<ContextEventRecord> = {}): ContextEventRecord {
  return { seq, time: 0, kind, ...over }
}

function head(over: Partial<ContextTimeline> = {}): ContextTimeline {
  return {
    ok: true,
    current: { system: 10, tools: 20, user: 30, inject: 0, skill: 0, assistant: 30, tool: 10, total: 100 },
    requests: [],
    events: [],
    nodes: [],
    droppedNodes: 0,
    archive: [],
    ...over,
  }
}

function series(count: number, over: (index: number) => Partial<RequestRecord> = () => ({})): RequestRecord[] {
  return Array.from({ length: count }, (_, index) => request({ seq: 1 + index, step: index + 1, user: 100 + index * 10, assistant: 100 + index * 20, total: 240 + index * 30, ...over(index) }))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('panelSeries: step increments', () => {
  test('an empty series yields no steps', () => {
    assert.deepEqual(panelStepsOf([]), [])
  })

  test('a short series prices only the deltas after its first request', () => {
    const rows = [
      request({ seq: 1 }),
      request({ seq: 3, turn: 2, step: 1, user: 35, assistant: 40, total: 115 }),
      request({ seq: 5, turn: undefined, step: undefined, user: 40, assistant: 50, total: 130 }),
    ]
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
    assert.deepEqual(panelStepsOf([request({ seq: 1 })]), [])
  })

  test('a step carries the request active time only when the request reports one', () => {
    const steps = panelStepsOf([request({ seq: 1, activeMs: 700 }), request({ seq: 3, activeMs: 4_250 }), request({ seq: 5, activeMs: 0 }), request({ seq: 7 })])
    assert.deepEqual(
      steps.map(step => step.activeMs),
      [4_250, 0, undefined],
    )
    assert.equal('activeMs' in steps[2], false)
  })

  test('a long series shows the last twenty requests, each against the request before it', () => {
    const rows = Array.from({ length: 22 }, (_, index) => request({ seq: 1 + index, step: index + 1, user: 100 + index * 10, assistant: 100 + index * 20, total: 240 + index * 30 }))
    const steps = panelStepsOf(rows)
    assert.equal(steps.length, 20)
    assert.equal(steps[0].seq, 3)
    assert.equal(steps[19].seq, 22)
    assert.equal(steps[1].gross, 30)
    assert.equal(steps[1].net, 30)
  })

  test('a shrinking step keeps its net drop and shows no growth segments', () => {
    const rows = [request({ seq: 1, user: 100, assistant: 100, tool: 100, total: 330 }), request({ seq: 2, user: 90, assistant: 90, tool: 90, total: 300 })]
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
    assert.deepEqual(panelShownRowsOf([request({ seq: 1 })]), [])
    const short = [request({ seq: 1 }), request({ seq: 2 }), request({ seq: 3 })]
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
    assert.deepEqual(panelFlagsOf([request({ seq: 1 })], [event(2, 'compaction')]), [])
  })

  test('an event lands on the first step that carries it, and the baseline and older events stay out', () => {
    const rows = [request({ seq: 10 }), request({ seq: 12 }), request({ seq: 14 })]
    const flags = panelFlagsOf(rows, [
      event(9, 'compaction'),
      event(10, 'prune'),
      event(11, 'inject', { sub: 'skill', name: 'tdd' }),
      event(13, 'inject', { sub: 'skill', name: 'review' }),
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
    const rows = [request({ seq: 1, total: 100 }), request({ seq: 3, total: 130, activeMs: 4_000 }), request({ seq: 5, total: 300, activeMs: 900 })]
    const flags = panelFlagsOf(rows, [event(4, 'inject', { sub: 'skill', name: 'tdd' }), event(4, 'compaction', { tokens: 900 }), event(4, 'todo-add', { count: 2 })])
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
    const flags = panelFlagsOf(rows, [event(2, 'compaction'), event(3, 'prune'), event(22, 'model', { from: 'a', to: 'b' })])
    assert.deepEqual(
      flags.map(flag => [flag.targetIdx, flag.targetSeq]),
      [
        [0, 3],
        [19, 22],
      ],
    )
  })

  test('an event newer than the newest painted step has no bar to land on', () => {
    const rows = [request({ seq: 1 }), request({ seq: 3 }), request({ seq: 5 })]
    assert.deepEqual(panelFlagsOf(rows, [event(6, 'compaction')]), [])
  })

  test('a cua event becomes a boundary flag on the step that carries it', () => {
    const rows = [request({ seq: 1, total: 100 }), request({ seq: 3, total: 200, activeMs: 5 })]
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
    const rows = [request({ seq: 10 }), request({ seq: 12 }), request({ seq: 14 }), request({ seq: 16 })]
    const flags = panelFlagsOf(rows, [
      event(9, 'timeline-tree-create', { name: 'Old plan' }),
      event(11, 'timeline-tree-create', { name: 'Ship' }),
      event(11, 'timeline-task-blocked', { count: 1, items: ['stuck'] }),
      event(13, 'timeline-task-add', { count: 2, items: ['a', 'b'] }),
      event(13, 'timeline-task-done', { count: 1, items: ['c'] }),
      event(15, 'timeline-task-done', { count: 1, items: ['d'] }),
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
    assert.deepEqual(panelHeadRows(null), { rows: null, events: [], seq: null })
  })

  test('a full head serves its own tail and names the last sequence it holds', () => {
    const rows = [request({ seq: 1 }), request({ seq: 2 })]
    const events = [event(2, 'compaction')]
    const read = panelHeadRows(head({ requests: rows, events, last: { seq: 2, total: 100 } }))
    assert.deepEqual(read.rows, rows)
    assert.deepEqual(read.events, events)
    assert.equal(read.seq, 2)
    const fallback = panelHeadRows(head({ requests: rows }))
    assert.equal(fallback.seq, 2)
  })

  test('a slim head names its last sequence and fetches the rows', () => {
    assert.deepEqual(panelHeadRows(head({ last: { seq: 9, total: 100 } })), { rows: null, events: [], seq: 9 })
    assert.deepEqual(panelHeadRows(head()), { rows: null, events: [], seq: null })
  })
})

describe('panelSeries: facts read', () => {
  function stubFetch(value: unknown, calls: { body?: Record<string, unknown>; signal?: AbortSignal }[] = []): void {
    vi.stubGlobal('fetch', async (input: unknown, init?: { body?: string; signal?: AbortSignal }) => {
      const body = JSON.parse(init?.body ?? '{}') as Record<string, unknown>
      calls.push({ body, ...(init?.signal === undefined ? {} : { signal: init.signal }) })
      return { ok: String(input) === 'api/dsh-context/facts', json: async () => value }
    })
  }

  test('posts the bounded panel window and returns its rows with the in-window events', async () => {
    const rows = [request({ seq: 1 }), request({ seq: 2 })]
    const events = [event(2, 'compaction', { tokens: 40 })]
    const calls: { body?: Record<string, unknown>; signal?: AbortSignal }[] = []
    stubFetch({ ok: true, value: { rev: 3, live: true, parts: { recent: { requests: rows, events } } } }, calls)
    const controller = new AbortController()
    const read = await readPanelRecent('s1', controller.signal)
    assert.deepEqual(read.requests, rows)
    assert.deepEqual(read.events, events)
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0].body, { sessionId: 's1', parts: ['recent'], window: { requestsTail: PANEL_SERIES_ROWS } })
    assert.equal(calls[0].signal, controller.signal)
  })

  test('a null, missing, or incomplete recent window is not served', async () => {
    stubFetch({ ok: true, value: null })
    assert.deepEqual(await readPanelRecent('s1', new AbortController().signal), { requests: null, events: [] })
    stubFetch({ ok: true, value: { rev: 3, live: true, parts: {}, missing: ['recent'] } })
    assert.deepEqual(await readPanelRecent('s1', new AbortController().signal), { requests: null, events: [] })
    stubFetch({ ok: true, value: { rev: 3, live: true, parts: {}, missing: ['nodes'] } })
    assert.deepEqual(await readPanelRecent('s1', new AbortController().signal), { requests: null, events: [] })
    stubFetch({ ok: true, value: { rev: 3, live: true, parts: {} } })
    assert.deepEqual(await readPanelRecent('s1', new AbortController().signal), { requests: null, events: [] })
    stubFetch({ ok: true, value: { rev: 3, live: true, parts: { recent: { requests: [request({ seq: 2 })] } } } })
    assert.deepEqual(await readPanelRecent('s1', new AbortController().signal), { requests: null, events: [] })
    stubFetch({ ok: true, value: { rev: 3, live: true, parts: { recent: { events: [] } } } })
    assert.deepEqual(await readPanelRecent('s1', new AbortController().signal), { requests: null, events: [] })
  })

  test('posts the brief part and serves only a decoded window', async () => {
    const calls: { body?: Record<string, unknown>; signal?: AbortSignal }[] = []
    stubFetch({ ok: true, value: { rev: 3, live: true, parts: { brief: [{ seq: 3, inputs: [] }] } } }, calls)
    assert.deepEqual(await readPanelBriefs('s1', new AbortController().signal), [{ seq: 3, inputs: [] }])
    assert.deepEqual(calls[0].body, { sessionId: 's1', parts: ['brief'], window: { requestsTail: PANEL_SERIES_ROWS } })
    stubFetch({ ok: true, value: null })
    assert.equal(await readPanelBriefs('s1', new AbortController().signal), null)
    stubFetch({ ok: true, value: { rev: 3, live: true, parts: {}, missing: ['brief'] } })
    assert.equal(await readPanelBriefs('s1', new AbortController().signal), null)
    stubFetch({ ok: true, value: { rev: 3, live: true, parts: {} } })
    assert.equal(await readPanelBriefs('s1', new AbortController().signal), null)
  })
})
