// @vitest-environment node

import assert from 'node:assert/strict'
import { afterEach, describe, test, vi } from 'vitest'
import { RouteError } from '../../src/client/route'
import type { HistoryFetcher } from '../../src/client/timelineSource'
import { type ContextTimelineDetail, type HistoryPage, type HistoryPart, type RequestRecord } from '../../src/shared/types'
import { core, head, legacyStoreOf, series, storeOf } from './helpers/factsFixtures'
import { until } from './helpers/kit'

describe('DetailStore facts recovery', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  test('a missing core series falls back temporarily and retries facts on the next head', async () => {
    const legacyDetail: ContextTimelineDetail = {
      rev: 1,
      requests: [
        { seq: 1, time: 1, total: 1 },
        { seq: 2, time: 2, total: 2 },
        { seq: 3, time: 3, total: 3 },
      ] as never,
      events: [],
      nodes: [],
      droppedNodes: 0,
      archive: [],
    }
    let coreCalls = 0
    let legacyReads = 0
    const store = legacyStoreOf(
      async () => {
        coreCalls++
        if (coreCalls === 1) return { rev: 1, live: true, parts: { head: head(1) as never }, missing: ['series'] }
        return { rev: 2, live: true, parts: { head: head(2) as never, series: series(2) as never } }
      },
      async () => {
        legacyReads++
        return legacyDetail
      },
    )
    store.subscribe(() => {})
    store.request(1)
    await until(() => store.hasPayload, 'the fallback detail never landed')
    assert.equal(coreCalls, 1)
    assert.equal(legacyReads, 1)
    assert.equal(store.getSnapshot().detail?.requests.length, 3)
    store.request(2)
    await until(() => store.getSnapshot().detail?.head?.detailRev === 2, 'the facts cut never replaced the temporary fallback')
    assert.equal(coreCalls, 2, 'facts is retried on the next head after a transient missing series')
    assert.equal(legacyReads, 1, 'legacy is not latched')
    store.release()
  })

  test('a missing core series with failing or empty legacy reads neither latches nor spins', async () => {
    vi.useFakeTimers()
    for (const legacyMode of ['throw', 'null'] as const) {
      let coreCalls = 0
      let legacyReads = 0
      const store = legacyStoreOf(
        async () => {
          coreCalls++
          return { rev: 1, live: true, parts: {}, missing: ['series'] }
        },
        async () => {
          legacyReads++
          if (legacyMode === 'throw') throw new RouteError('legacy down', 500)
          return null
        },
      )
      store.subscribe(() => {})
      store.request(1)
      await vi.advanceTimersByTimeAsync(60_000)
      assert.equal(coreCalls, 1, `${legacyMode}: an unfilled missing-series read does not spin`)
      assert.equal(legacyReads, 1, `${legacyMode}: legacy is tried once for the failed read`)
      assert.equal(store.getSnapshot().failed, true)
      store.release()
    }
  })

  test('a missing core series with an empty legacy keeps already served detail without failing the view', async () => {
    let coreCalls = 0
    const store = legacyStoreOf(
      async () => {
        coreCalls++
        if (coreCalls === 1) return core(1)
        return { rev: 2, live: true, parts: {}, missing: ['series'] }
      },
      async () => null,
    )
    store.subscribe(() => {})
    store.request(1)
    await until(() => store.hasPayload, 'the initial facts payload never landed')
    store.request(2)
    await until(() => coreCalls === 2, 'the second core read never ran')
    await vi.waitFor(() => {
      assert.equal(store.getSnapshot().pending, false)
    })
    assert.equal(store.getSnapshot().failed, false)
    assert.equal(store.getSnapshot().detail?.rev, 1, 'the previous good cut stays visible')
    store.release()
  })

  test('a null core read with failing or empty legacy reads keeps facts armed', async () => {
    for (const legacyMode of ['throw', 'null'] as const) {
      let coreCalls = 0
      const store = legacyStoreOf(
        async () => {
          coreCalls++
          if (coreCalls === 1) return null
          return core(2)
        },
        async () => {
          if (legacyMode === 'throw') throw new Error('legacy offline')
          return null
        },
      )
      store.subscribe(() => {})
      store.request(1)
      await until(() => store.getSnapshot().failed, 'the empty first read settles as failed without latching')
      store.request(2)
      await until(() => coreCalls === 2, 'facts was permanently disabled by an empty legacy read')
      await until(() => store.hasPayload, 'the retried facts cut never landed')
      store.release()
    }
  })

  test('a part missing response is honored before a foreign revision check', async () => {
    vi.useFakeTimers()
    let coreCalls = 0
    let partCalls = 0
    const store = storeOf(
      async () => {
        coreCalls++
        return core(1)
      },
      async () => {
        partCalls++
        return { rev: 99, parts: {}, missing: ['commands'] }
      },
    )
    store.subscribe(() => {})
    store.request(1)
    await vi.advanceTimersByTimeAsync(20)
    assert.equal(coreCalls, 1)
    store.ensurePart('commands')
    await vi.advanceTimersByTimeAsync(10_000)
    assert.equal(partCalls, 1, 'the missing part is not retried within the revision')
    assert.equal(coreCalls, 1, 'a missing part response does not trigger a core chase')
    store.release()
  })

  function seqPage(part: HistoryPart, rows: RequestRecord[], rev: number, beforeSeq: number | undefined, limit: number): HistoryPage {
    let end = rows.length
    if (beforeSeq !== undefined) {
      const idx = rows.findIndex(row => row.seq >= beforeSeq)
      end = idx === -1 ? rows.length : idx
    }
    const start = Math.max(0, end - limit)
    return {
      rev,
      live: true,
      part,
      rows: rows.slice(start, end),
      first: start,
      last: end - 1,
      total: rows.length,
      atStart: start === 0,
      atEnd: end === rows.length,
      ...(start > 0 ? { beforeSeq: rows[start].seq } : {}),
    }
  }

  function reqRows(count: number): RequestRecord[] {
    return Array.from({ length: count }, (_, i) => ({ seq: i + 1, time: i, total: 10, turn: 1, step: i + 1, system: 1, tools: 1, user: 1, inject: 0, assistant: 1, tool: 1 }))
  }

  test('a same-revision fallback never overwrites loaded full requests and events with capped legacy windows', async () => {
    const allRequests = reqRows(50)
    const allEvents = Array.from({ length: 40 }, (_, i) => ({ seq: i + 1, ord: 0, kind: 'inject' })) as never[]
    let coreCalls = 0
    const history: HistoryFetcher = async (part, cursor) => {
      if (part === 'requests') return seqPage('requests', allRequests, 5, cursor?.beforeSeq, 1_000)
      const rows = allEvents as unknown as RequestRecord[]
      return { ...seqPage('events', rows, 5, cursor?.beforeSeq, 1_000), part: 'events' }
    }
    const store = storeOf(
      async () => {
        coreCalls++
        if (coreCalls === 1) return { rev: 5, live: true, parts: { head: head(5) as never, series: allRequests.slice(-10) as never } }
        return { rev: 5, live: true, parts: {}, missing: ['series'] }
      },
      async () => ({ rev: 5, parts: {} }),
      history,
      async () => ({ rev: 5, requests: allRequests.slice(-3), events: allEvents.slice(-2), nodes: [], droppedNodes: 0, archive: [] }),
    )
    store.subscribe(() => {
      store.ensureHistory()
    })
    store.request(5)
    await until(() => {
      const d = store.getSnapshot().detail
      return d !== null && d.requests.length === 50 && d.events.length === 40 && !store.getSnapshot().pending
    }, 'full history never landed')
    store.refresh()
    await until(() => coreCalls === 2 && !store.getSnapshot().pending, 'the refresh never settled')
    const detail = store.getSnapshot().detail as ContextTimelineDetail
    assert.equal(detail.requests.length, 50, 'full requests survive the same-revision capped fallback')
    assert.equal(detail.events.length, 40, 'full events survive the same-revision capped fallback')
    store.release()
  })

  test('an advanced-revision capped fallback never drops the older history prefix', async () => {
    const allRequests = reqRows(1_200)
    let coreCalls = 0
    let readRev = 5
    const history: HistoryFetcher = async (part, cursor, limit) => {
      if (part === 'requests') return seqPage('requests', allRequests, readRev, cursor?.beforeSeq, limit ?? 1_000)
      return seqPage(part, [], readRev, cursor?.beforeSeq, limit ?? 1_000)
    }
    const store = storeOf(
      async () => {
        coreCalls++
        if (coreCalls === 1) return { rev: 5, live: true, parts: { head: head(5) as never, series: allRequests.slice(-50) as never } }
        return { rev: 6, live: true, parts: {}, missing: ['series'] }
      },
      async () => ({ rev: readRev, parts: {} }),
      history,
      async () => ({ rev: 6, requests: allRequests.slice(-1_000), events: [], nodes: [], droppedNodes: 0, archive: [] }),
    )
    store.subscribe(() => {
      store.ensureHistory()
    })
    store.request(5)
    await until(() => store.getSnapshot().detail?.requests.length === 1_200 && !store.getSnapshot().pending, 'initial 1,200 full requests never landed')
    readRev = 6
    allRequests.push(...reqRows(1_201).slice(1_200))
    store.request(6)
    await until(() => {
      const detail = store.getSnapshot().detail
      return detail !== null && detail.requests.length === 1_201 && detail.requests[0]?.seq === 1 && !store.getSnapshot().pending
    }, 'the full 1,201 prefix plus tail never converged')
    const detail = store.getSnapshot().detail as ContextTimelineDetail
    assert.equal(detail.requests[0]?.seq, 1)
    assert.equal(detail.requests.at(-1)?.seq, 1_201)
    store.release()
  })
})
