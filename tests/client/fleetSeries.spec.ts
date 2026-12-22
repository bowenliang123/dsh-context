// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h } from 'react'
import { afterEach, describe, test, vi } from 'vitest'
import { FACTS_ROUTE } from '../../src/client/apiRoutes'
import {
  fetchFleetActivity,
  fetchFleetSeries,
  useFleetActivity,
  useFleetIncrement,
  useFleetSeries,
  type FleetActivityState,
  type FleetIncrementState,
  type FleetSeriesState,
} from '../../src/client/fleetSeries'
import { flush, mount, until } from './helpers/kit'

function factsReply(requests: readonly { time: number; total: number }[]): Response {
  return {
    ok: true,
    status: 200,
    json: () =>
      Promise.resolve({
        ok: true,
        value: { rev: 1, live: true, parts: { series: requests.map(request => ({ ...request, seq: 1, system: 0, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0 })) } },
      }),
  } as Response
}

function missingReply(): Response {
  return { ok: true, status: 200, json: () => Promise.resolve({ ok: true, value: null }) } as Response
}

interface PageOptions {
  rev?: number
  first?: number
  total?: number
  atStart?: boolean
  beforeSeq?: number
  beforeIndex?: number
}

function historyPageReply(part: 'requests' | 'spans', rows: readonly unknown[], options: PageOptions = {}): Response {
  const first = options.first ?? 0
  const total = options.total ?? rows.length
  return {
    ok: true,
    status: 200,
    json: () =>
      Promise.resolve({
        ok: true,
        value: {
          rev: options.rev ?? 1,
          live: true,
          part,
          rows,
          first,
          last: first + rows.length - 1,
          total,
          atStart: options.atStart ?? true,
          atEnd: true,
          ...(options.beforeSeq === undefined ? {} : { beforeSeq: options.beforeSeq }),
          ...(options.beforeIndex === undefined ? {} : { beforeIndex: options.beforeIndex }),
        },
      }),
  } as Response
}

function historyReply(rows: readonly { seq: number; time: number; total: number }[], options: Omit<PageOptions, 'beforeIndex'> = {}): Response {
  return historyPageReply('requests', rows, options)
}

function spansReply(rows: readonly { kind: 'tools' | 'other'; start: number; end: number }[], options: Omit<PageOptions, 'beforeSeq'> = {}): Response {
  return historyPageReply('spans', rows, options)
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('fetchFleetSeries', () => {
  test('empty ids stay local without a request', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const series = await fetchFleetSeries([])
    assert.equal(series.size, 0)
    assert.equal(fetchMock.mock.calls.length, 0)
  })

  test('reads each agent through the facts series part when the rows cover the request count', async () => {
    const bodies: { url: string; body: { sessionId: string; parts: string[] } }[] = []
    vi.stubGlobal('fetch', async (url: unknown, init: { body: string }) => {
      const body = JSON.parse(init.body) as { sessionId: string; parts: string[] }
      bodies.push({ url: String(url), body })
      const { sessionId } = body
      return sessionId === 'a'
        ? factsReply([
            { time: 1000, total: 5 },
            { time: 2000, total: 8 },
          ])
        : factsReply([{ time: 3000, total: 4 }])
    })
    const series = await fetchFleetSeries([
      { id: 'a', updatedAt: 1, requests: 2 },
      { id: 'b', updatedAt: 1, requests: 1 },
    ])
    assert.deepEqual(bodies, [
      { url: FACTS_ROUTE, body: { sessionId: 'a', parts: ['series'] } },
      { url: FACTS_ROUTE, body: { sessionId: 'b', parts: ['series'] } },
    ])
    assert.deepEqual(
      [...series],
      [
        [
          'a',
          [
            { time: 1000, total: 5 },
            { time: 2000, total: 8 },
          ],
        ],
        ['b', [{ time: 3000, total: 4 }]],
      ],
    )
  })

  test('missing facts series without a request count rejects the read', async () => {
    vi.stubGlobal('fetch', async () => missingReply())
    await assert.rejects(fetchFleetSeries([{ id: 'a', updatedAt: 1 }]), /fleet-series missing for a/)
  })

  test('loads full request history when the facts tail is incomplete', async () => {
    const calls: { route: 'facts' | 'history'; body: Record<string, unknown> }[] = []
    vi.stubGlobal('fetch', async (url: unknown, init: { body: string }) => {
      const body = JSON.parse(init.body) as Record<string, unknown>
      if (String(url).includes('facts')) {
        calls.push({ route: 'facts', body })
        return factsReply([
          { time: 2000, total: 8 },
          { time: 3000, total: 9 },
        ])
      }
      calls.push({ route: 'history', body })
      return body.beforeSeq === undefined
        ? historyReply(
            [
              { seq: 2, time: 2000, total: 8 },
              { seq: 3, time: 3000, total: 9 },
            ],
            { first: 1, total: 3, beforeSeq: 2, atStart: false },
          )
        : historyReply([{ seq: 1, time: 1000, total: 5 }], { total: 3 })
    })
    const controller = new AbortController()
    const series = await fetchFleetSeries([{ id: 'a', updatedAt: 1, requests: 3 }], controller.signal)
    const historyRequests = series.get('a') ?? []
    assert.deepEqual(
      [...historyRequests],
      [
        { time: 1000, total: 5 },
        { time: 2000, total: 8 },
        { time: 3000, total: 9 },
      ],
    )
    assert.deepEqual(
      calls.map(call => call.route),
      ['facts', 'history', 'history'],
    )
    assert.deepEqual(calls[1]?.body, { sessionId: 'a', part: 'requests', limit: 1000 })
    assert.equal(calls[2]?.body.beforeSeq, 2)
  })

  test('a missing facts series falls back to history when a request count is known', async () => {
    const routes: string[] = []
    vi.stubGlobal('fetch', async (url: unknown) => {
      routes.push(String(url))
      if (String(url).includes('facts')) return missingReply()
      return historyReply([{ seq: 1, time: 1000, total: 5 }])
    })
    const series = await fetchFleetSeries([{ id: 'a', updatedAt: 1, requests: 1 }])
    const fallbackRequests = series.get('a') ?? []
    assert.deepEqual([...fallbackRequests], [{ time: 1000, total: 5 }])
    assert.deepEqual(
      routes.map(route => (route.includes('facts') ? 'facts' : 'history')),
      ['facts', 'history'],
    )
  })

  test('a malformed history page rejects the read', async () => {
    vi.stubGlobal('fetch', async (url: unknown) => {
      if (String(url).includes('facts')) return factsReply([{ time: 2000, total: 8 }])
      return missingReply()
    })
    await assert.rejects(fetchFleetSeries([{ id: 'a', updatedAt: 1, requests: 2 }]), /fleet-series history read failed/)
  })

  test('a revision change while paging history rejects the read', async () => {
    vi.stubGlobal('fetch', async (url: unknown, init: { body: string }) => {
      if (String(url).includes('facts')) return factsReply([{ time: 2000, total: 8 }])
      const body = JSON.parse(init.body) as { beforeSeq?: number }
      return body.beforeSeq === undefined
        ? historyReply([{ seq: 2, time: 2000, total: 8 }], { rev: 1, first: 1, total: 2, beforeSeq: 2, atStart: false })
        : historyReply([{ seq: 1, time: 1000, total: 5 }], { rev: 2, total: 2 })
    })
    await assert.rejects(fetchFleetSeries([{ id: 'a', updatedAt: 1, requests: 2 }]), /fleet-series history read failed/)
  })

  test('a failed agent read rejects the whole series', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 503 }) as Response)
    await assert.rejects(fetchFleetSeries([{ id: 'a', updatedAt: 1 }]), /fleet-series route HTTP 503/)
  })
})

function targetsOf(...entries: [string, number][]): { id: string; updatedAt: number }[] {
  return entries.map(([id, updatedAt]) => ({ id, updatedAt }))
}

describe('useFleetSeries', () => {
  test('inactive and empty target sets stay empty without a request', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const inactive: { current: FleetSeriesState | null } = { current: null }
    function Inactive(): null {
      inactive.current = useFleetSeries(targetsOf(['a', 1]), false)
      return null
    }
    const m = await mount(h(Inactive))
    await flush()
    assert.equal(inactive.current?.pending, false)
    assert.equal(inactive.current?.failed, false)
    assert.equal(inactive.current?.series.size, 0)
    assert.equal(fetchMock.mock.calls.length, 0)
    await m.unmount()

    const empty: { current: FleetSeriesState | null } = { current: null }
    function Empty(): null {
      empty.current = useFleetSeries([], true)
      return null
    }
    const emptyMount = await mount(h(Empty))
    await flush()
    assert.equal(empty.current?.pending, false)
    assert.equal(empty.current?.failed, false)
    assert.equal(fetchMock.mock.calls.length, 0)
    await emptyMount.unmount()
  })

  test('loads series, exposes pending while reading, and refetches when the target revision changes', async () => {
    let release: (() => void) | null = null
    let releaseRefresh: (() => void) | null = null
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls += 1
      if (calls === 1) {
        return await new Promise<Response>(resolve => {
          release = () => {
            resolve(factsReply([{ time: 1000, total: 5 }]))
          }
        })
      }
      return await new Promise<Response>(resolve => {
        releaseRefresh = () => {
          resolve(factsReply([{ time: 1000, total: 9 }]))
        }
      })
    })
    const box: { current: FleetSeriesState | null } = { current: null }
    function Probe(props: { targets: { id: string; updatedAt: number; requests?: number }[] }): null {
      box.current = useFleetSeries(props.targets, true)
      return null
    }
    const first = [{ id: 'a', updatedAt: 1, requests: 1 }]
    const m = await mount(h(Probe, { targets: first }))
    await until(() => box.current?.pending === true, 'pending never appeared')
    assert.equal(box.current?.series.size, 0)
    await act(async () => {
      release?.()
    })
    await until(() => box.current?.pending === false && box.current.series.size === 1, 'series never landed')
    const current = box.current
    assert.ok(current !== null)
    assert.deepEqual([...current.series], [['a', [{ time: 1000, total: 5 }]]])
    await m.update(h(Probe, { targets: [{ id: 'a', updatedAt: 2, requests: 1 }] }))
    await until(() => calls === 2, 'refresh never started')
    assert.equal(box.current?.pending, false)
    const stale = box.current?.series.get('a') ?? []
    assert.deepEqual([...stale], [{ time: 1000, total: 5 }])
    await act(async () => {
      releaseRefresh?.()
    })
    await until(() => box.current?.pending === false && box.current.series.get('a')?.[0]?.total === 9, 'revision never refetched')
    assert.equal(calls, 2)
    await m.unmount()
  })

  test('a failed read clears pending without crashing', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls += 1
      return calls === 1 ? ({ ok: false, status: 503 } as Response) : factsReply([{ time: 1000, total: 7 }])
    })
    const box: { current: FleetSeriesState | null } = { current: null }
    function Probe(): null {
      box.current = useFleetSeries(targetsOf(['a', 1]), true)
      return null
    }
    const m = await mount(h(Probe))
    await until(() => box.current?.pending === false, 'failure never settled')
    assert.equal(box.current?.series.size, 0)
    assert.equal(box.current?.failed, true)
    await act(async () => {
      box.current?.retry()
    })
    await until(() => box.current?.pending === false && !box.current?.failed && box.current?.series.size === 1, 'retry never landed')
    assert.equal(calls, 2)
    const requests = box.current?.series.get('a') ?? []
    assert.deepEqual([...requests], [{ time: 1000, total: 7 }])
    await m.unmount()
  })

  test('a failed refresh keeps the previous rows without showing pending again', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls += 1
      return calls === 1 ? factsReply([{ time: 1000, total: 5 }]) : calls === 2 ? ({ ok: false, status: 503 } as Response) : factsReply([{ time: 1000, total: 9 }])
    })
    const box: { current: FleetSeriesState | null } = { current: null }
    function Probe(): null {
      box.current = useFleetSeries(targetsOf(['a', 1]), true)
      return null
    }
    const m = await mount(h(Probe))
    await until(() => box.current?.pending === false && box.current?.series.size === 1, 'initial series never landed')
    await act(async () => {
      box.current?.retry()
    })
    await until(() => calls === 2 && box.current?.failed === true, 'refresh failure never settled')
    assert.equal(box.current?.pending, false)
    const stale = box.current?.series.get('a') ?? []
    assert.deepEqual([...stale], [{ time: 1000, total: 5 }])
    await act(async () => {
      box.current?.retry()
    })
    await until(() => calls === 3 && box.current?.failed === false && box.current?.series.get('a')?.[0]?.total === 9, 'refresh retry never landed')
    assert.equal(box.current?.pending, false)
    await m.unmount()
  })

  test('a target scope change clears the previous value and shows pending again', async () => {
    let release: (() => void) | null = null
    let calls = 0
    vi.stubGlobal('fetch', async (_url: unknown, init: { body: string }) => {
      const body = JSON.parse(init.body) as { sessionId: string }
      calls += 1
      if (body.sessionId === 'a') return factsReply([{ time: 1000, total: 5 }])
      return await new Promise<Response>(resolve => {
        release = () => {
          resolve(factsReply([{ time: 2000, total: 7 }]))
        }
      })
    })
    const box: { current: FleetSeriesState | null } = { current: null }
    function Probe(props: { targets: { id: string; updatedAt: number }[] }): null {
      box.current = useFleetSeries(props.targets, true)
      return null
    }
    const m = await mount(h(Probe, { targets: [{ id: 'a', updatedAt: 1 }] }))
    await until(() => box.current?.pending === false && box.current?.series.size === 1, 'initial scope never landed')
    await m.update(h(Probe, { targets: [{ id: 'b', updatedAt: 1 }] }))
    await until(() => calls === 2, 'scope refresh never started')
    assert.equal(box.current?.pending, true)
    assert.equal(box.current?.series.size, 0)
    await act(async () => {
      release?.()
    })
    await until(() => box.current?.pending === false && box.current?.series.get('b')?.[0]?.total === 7, 'new scope never landed')
    assert.equal(box.current?.series.has('a'), false)
    await m.unmount()
  })

  test('unmounting before a late success or failure ignores the read', async () => {
    const resolvers: ((response: Response) => void)[] = []
    const rejecters: ((error: unknown) => void)[] = []
    vi.stubGlobal(
      'fetch',
      () =>
        new Promise<Response>((resolve, reject) => {
          resolvers.push(resolve)
          rejecters.push(reject)
        }),
    )
    function Probe(): null {
      useFleetSeries(targetsOf(['a', 1]), true)
      return null
    }
    const first = await mount(h(Probe))
    const second = await mount(h(Probe))
    const lateSuccess = resolvers[0]
    const lateFailure = rejecters[1]
    await first.unmount()
    await second.unmount()
    await act(async () => {
      lateSuccess(factsReply([{ time: 1000, total: 1 }]))
      lateFailure(new Error('late failure'))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
  })
})

describe('fetchFleetActivity', () => {
  test('empty targets stay local without a request', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const spans = await fetchFleetActivity([])
    assert.equal(spans.size, 0)
    assert.equal(fetchMock.mock.calls.length, 0)
  })

  test('loads the complete span history with index cursors', async () => {
    const older = Array.from({ length: 1000 }, (_, index) => ({ kind: 'tools' as const, start: index * 10, end: index * 10 + 5 }))
    const newer = Array.from({ length: 1000 }, (_, index) => ({ kind: 'tools' as const, start: 10_000 + index * 10, end: 10_000 + index * 10 + 5 }))
    const calls: { route: 'history'; body: Record<string, unknown> }[] = []
    vi.stubGlobal('fetch', async (url: unknown, init: { body: string }) => {
      assert.ok(String(url).includes('history'))
      const body = JSON.parse(init.body) as Record<string, unknown>
      calls.push({ route: 'history', body })
      return body.beforeIndex === undefined ? spansReply(newer, { first: 1000, total: 2000, beforeIndex: 1000, atStart: false }) : spansReply(older, { first: 0, total: 2000 })
    })
    const spans = await fetchFleetActivity([{ id: 'a', updatedAt: 1 }])
    const rows = spans.get('a') ?? []
    assert.equal(rows.length, 2000)
    assert.deepEqual(rows[0], { start: 0, end: 5 })
    assert.deepEqual(rows[1999], { start: 19_990, end: 19_995 })
    assert.deepEqual(
      calls.map(call => call.route),
      ['history', 'history'],
    )
    assert.deepEqual(calls[0]?.body, { sessionId: 'a', part: 'spans', limit: 1000 })
    assert.deepEqual(calls[1]?.body, { sessionId: 'a', part: 'spans', limit: 1000, beforeIndex: 1000 })
  })

  test('a missing first span page rejects the read', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: () => Promise.resolve({ ok: true, value: null }) }) as Response)
    await assert.rejects(fetchFleetActivity([{ id: 'a', updatedAt: 1 }]), /fleet-series history read failed/)
  })

  test('an empty session id rejects the span read', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await assert.rejects(fetchFleetActivity([{ id: '', updatedAt: 1 }]), /fleet-series history read failed/)
    assert.equal(fetchMock.mock.calls.length, 0)
  })
})

describe('useFleetActivity', () => {
  test('loads spans, exposes pending while reading, and refetches when the target revision changes', async () => {
    let release: (() => void) | null = null
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls += 1
      if (calls === 1) {
        return await new Promise<Response>(resolve => {
          release = () => {
            resolve(spansReply([{ kind: 'tools', start: 1000, end: 2000 }]))
          }
        })
      }
      return calls === 2 ? spansReply([{ kind: 'tools', start: 2000, end: 3000 }]) : spansReply([{ kind: 'tools', start: 3000, end: 4000 }])
    })
    const box: { current: FleetActivityState | null } = { current: null }
    function Probe(props: { targets: { id: string; updatedAt: number; detailRev?: number }[] }): null {
      box.current = useFleetActivity(props.targets, true)
      return null
    }
    const m = await mount(h(Probe, { targets: [{ id: 'a', updatedAt: 1 }] }))
    await until(() => box.current?.pending === true, 'pending never appeared')
    await act(async () => {
      release?.()
    })
    await until(() => box.current?.pending === false && box.current.spans.size === 1, 'spans never landed')
    assert.deepEqual(box.current?.spans.get('a'), [{ start: 1000, end: 2000 }])
    await m.update(h(Probe, { targets: [{ id: 'a', updatedAt: 2 }] }))
    await until(() => box.current?.pending === false && box.current.spans.get('a')?.[0]?.start === 2000, 'revision never refetched')
    assert.equal(calls, 2)
    await m.update(h(Probe, { targets: [{ id: 'a', updatedAt: 2, detailRev: 7 }] }))
    await until(() => box.current?.pending === false && box.current.spans.get('a')?.[0]?.start === 3000, 'detail revision never refetched')
    assert.equal(calls, 3)
    await m.unmount()
  })

  test('a failed read reports failure and retry loads spans', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls += 1
      return calls === 1 ? ({ ok: false, status: 503 } as Response) : spansReply([{ kind: 'tools', start: 1000, end: 2000 }])
    })
    const box: { current: FleetActivityState | null } = { current: null }
    function Probe(): null {
      box.current = useFleetActivity(targetsOf(['a', 1]), true)
      return null
    }
    const m = await mount(h(Probe))
    await until(() => box.current?.pending === false, 'failure never settled')
    assert.equal(box.current?.spans.size, 0)
    assert.equal(box.current?.failed, true)
    await act(async () => {
      box.current?.retry()
    })
    await until(() => box.current?.pending === false && !box.current.failed && box.current.spans.size === 1, 'retry never loaded spans')
    assert.equal(calls, 2)
    assert.deepEqual(box.current?.spans.get('a'), [{ start: 1000, end: 2000 }])
    await m.unmount()
  })
})

describe('useFleetIncrement', () => {
  test('combines series and spans and retries both reads', async () => {
    let failSeries = true
    let seriesCalls = 0
    let activityCalls = 0
    vi.stubGlobal('fetch', async (url: unknown, init: { body: string }) => {
      const body = JSON.parse(init.body) as { parts?: string[] }
      if (String(url).includes('facts') || body.parts?.includes('series') === true) {
        seriesCalls += 1
        return failSeries ? ({ ok: false, status: 503 } as Response) : factsReply([{ time: 1000, total: 5 }])
      }
      activityCalls += 1
      return spansReply([{ kind: 'tools', start: 1000, end: 2000 }])
    })
    const box: { current: FleetIncrementState | null } = { current: null }
    function Probe(): null {
      box.current = useFleetIncrement(targetsOf(['a', 1]), true)
      return null
    }
    const m = await mount(h(Probe))
    await until(() => box.current?.pending === false && box.current?.failed, 'failure never settled')
    assert.equal(box.current?.series.size, 0)
    assert.equal(box.current?.spans.size, 0)
    failSeries = false
    await act(async () => {
      box.current?.retry()
    })
    await until(() => box.current?.pending === false && !box.current?.failed && box.current?.series.size === 1, 'retry never landed')
    assert.equal(box.current?.spans?.size, 1)
    assert.ok(seriesCalls >= 2)
    assert.ok(activityCalls >= 2)
    await m.unmount()
  })

  test('reports an activity failure as a combined read failure and retries both', async () => {
    let failActivity = true
    vi.stubGlobal('fetch', async (url: unknown, init: { body: string }) => {
      const body = JSON.parse(init.body) as { parts?: string[] }
      if (String(url).includes('facts') || body.parts?.includes('series') === true) return factsReply([{ time: 1000, total: 5 }])
      return failActivity ? ({ ok: false, status: 503 } as Response) : spansReply([{ kind: 'tools', start: 1000, end: 2000 }])
    })
    const box: { current: FleetIncrementState | null } = { current: null }
    function Probe(): null {
      box.current = useFleetIncrement(targetsOf(['a', 1]), true)
      return null
    }
    const m = await mount(h(Probe))
    await until(() => box.current?.pending === false && box.current?.failed, 'failure never settled')
    assert.equal(box.current?.series.size, 0)
    assert.equal(box.current?.spans.size, 0)
    failActivity = false
    await act(async () => {
      box.current?.retry()
    })
    await until(() => box.current?.pending === false && !box.current?.failed && box.current?.spans.size === 1, 'retry never loaded spans')
    assert.equal(box.current?.series.size, 1)
    await m.unmount()
  })

  test('refreshes series and spans atomically without pending or clearing the chart', async () => {
    let factsCalls = 0
    let spanCalls = 0
    let releaseSeries: (() => void) | null = null
    let releaseSpans: (() => void) | null = null
    vi.stubGlobal('fetch', async (url: unknown, init: { body: string }) => {
      const body = JSON.parse(init.body) as { parts?: string[] }
      if (String(url).includes('facts') || body.parts?.includes('series') === true) {
        factsCalls += 1
        if (factsCalls === 1) return factsReply([{ time: 1000, total: 5 }])
        return await new Promise<Response>(resolve => {
          releaseSeries = () => {
            resolve(factsReply([{ time: 1000, total: 9 }]))
          }
        })
      }
      spanCalls += 1
      if (spanCalls === 1) return spansReply([{ kind: 'tools', start: 1000, end: 2000 }])
      return await new Promise<Response>(resolve => {
        releaseSpans = () => {
          resolve(spansReply([{ kind: 'tools', start: 3000, end: 4000 }]))
        }
      })
    })
    const box: { current: FleetIncrementState | null } = { current: null }
    function Probe(props: { targets: { id: string; updatedAt: number }[] }): null {
      box.current = useFleetIncrement(props.targets, true)
      return null
    }
    const m = await mount(h(Probe, { targets: [{ id: 'a', updatedAt: 1 }] }))
    await until(() => box.current?.pending === false && box.current?.series.size === 1, 'initial combined read never landed')
    await m.update(h(Probe, { targets: [{ id: 'a', updatedAt: 2 }] }))
    await until(() => factsCalls === 2 && spanCalls === 2, 'refresh never started')
    assert.equal(box.current?.pending, false)
    assert.equal(box.current?.series.get('a')?.[0]?.total, 5)
    assert.deepEqual(box.current?.spans.get('a'), [{ start: 1000, end: 2000 }])
    await act(async () => {
      releaseSeries?.()
    })
    await flush()
    assert.equal(box.current?.pending, false)
    assert.equal(box.current?.series.get('a')?.[0]?.total, 5)
    assert.deepEqual(box.current?.spans.get('a'), [{ start: 1000, end: 2000 }])
    await act(async () => {
      releaseSpans?.()
    })
    await until(() => box.current?.pending === false && box.current?.series.get('a')?.[0]?.total === 9 && box.current?.spans.get('a')?.[0]?.start === 3000, 'refresh never landed atomically')
    await m.unmount()
  })
})
