import assert from 'node:assert/strict'
import { afterEach, describe, test, vi } from 'vitest'
import { panelHeadRows, panelStepsOf, readPanelSeries, PANEL_SERIES_ROWS } from '../../src/client/panelSeries'
import type { ContextTimeline, RequestRecord } from '../../src/shared/types'

function request(over: Partial<RequestRecord> & { seq: number }): RequestRecord {
  return {
    turn: 1,
    step: 1,
    time: 0,
    total: 100,
    system: 10,
    tools: 20,
    user: 30,
    inject: 0,
    skill: 0,
    assistant: 30,
    tool: 10,
    ...over,
  }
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
    assert.deepEqual(steps[0].up.map(part => [part.key, part.value]), [['user', 5], ['assistant', 10]])
    assert.equal(steps[1].gross, 15)
    assert.equal(steps[1].net, 15)
    assert.equal('turn' in steps[1], false)
    assert.equal('step' in steps[1], false)
  })

  test('a single request has no delta yet', () => {
    assert.deepEqual(panelStepsOf([request({ seq: 1 })]), [])
  })

  test('a long series shows the last twenty requests, each against the request before it', () => {
    const rows = Array.from({ length: 22 }, (_, index) => request({
      seq: 1 + index,
      step: index + 1,
      user: 100 + index * 10,
      assistant: 100 + index * 20,
      total: 240 + index * 30,
    }))
    const steps = panelStepsOf(rows)
    assert.equal(steps.length, 20)
    assert.equal(steps[0].seq, 3)
    assert.equal(steps[19].seq, 22)
    assert.equal(steps[1].gross, 30)
    assert.equal(steps[1].net, 30)
  })

  test('a shrinking step keeps its net drop and shows no growth segments', () => {
    const rows = [
      request({ seq: 1, user: 100, assistant: 100, tool: 100, total: 330 }),
      request({ seq: 2, user: 90, assistant: 90, tool: 90, total: 300 }),
    ]
    const steps = panelStepsOf(rows)
    assert.equal(steps[0].gross, 0)
    assert.equal(steps[0].up.length, 0)
    assert.equal(steps[0].net, -30)
  })
})

describe('panelSeries: head rows', () => {
  test('no head has no rows or sequence', () => {
    assert.deepEqual(panelHeadRows(null), { rows: null, seq: null })
  })

  test('a full head serves its own tail and names the last sequence it holds', () => {
    const rows = [request({ seq: 1 }), request({ seq: 2 })]
    const read = panelHeadRows(head({ requests: rows, last: { seq: 2, total: 100 } }))
    assert.deepEqual(read.rows, rows)
    assert.equal(read.seq, 2)
    const fallback = panelHeadRows(head({ requests: rows }))
    assert.equal(fallback.seq, 2)
  })

  test('a slim head names its last sequence and fetches the rows', () => {
    assert.deepEqual(panelHeadRows(head({ last: { seq: 9, total: 100 } })), { rows: null, seq: 9 })
    assert.deepEqual(panelHeadRows(head()), { rows: null, seq: null })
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

  test('posts the bounded series window and returns decoded rows', async () => {
    const rows = [request({ seq: 1 }), request({ seq: 2 })]
    const calls: { body?: Record<string, unknown>; signal?: AbortSignal }[] = []
    stubFetch({ ok: true, value: { rev: 3, live: true, parts: { series: rows } } }, calls)
    const controller = new AbortController()
    const read = await readPanelSeries('s1', controller.signal)
    assert.deepEqual(read.rows, rows)
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0].body, { sessionId: 's1', parts: ['series'], window: { requestsTail: PANEL_SERIES_ROWS } })
    assert.equal(calls[0].signal, controller.signal)
  })

  test('a null, missing, or absent series is not served', async () => {
    stubFetch({ ok: true, value: null })
    assert.deepEqual(await readPanelSeries('s1', new AbortController().signal), { rows: null })
    stubFetch({ ok: true, value: { rev: 3, live: true, parts: {}, missing: ['series'] } })
    assert.deepEqual(await readPanelSeries('s1', new AbortController().signal), { rows: null })
    stubFetch({ ok: true, value: { rev: 3, live: true, parts: {}, missing: ['nodes'] } })
    assert.deepEqual(await readPanelSeries('s1', new AbortController().signal), { rows: null })
    stubFetch({ ok: true, value: { rev: 3, live: true, parts: {} } })
    assert.deepEqual(await readPanelSeries('s1', new AbortController().signal), { rows: null })
  })
})
