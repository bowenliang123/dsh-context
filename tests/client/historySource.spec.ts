// @vitest-environment node

import assert from 'node:assert/strict'
import {describe, test, vi} from 'vitest'
import {historyOf} from '../../src/client/timelineSource'
import type {ContextEventRecord, RequestRecord} from '../../src/shared/types'
import {head, storeOf, T0} from './helpers/factsFixtures'
import {advanceUntil, historyPagesOf, historyStoreOf, injectEvent, pageOf, request, untilCondition} from './helpers/historyFixtures'

describe('history pages', () => {
  test.concurrent('decodes valid pages and rejects unusable metadata', () => {
    const empty = historyOf({rev: 1, live: false, part: 'requests', rows: [], first: 0, last: -1, total: 0, atStart: true, atEnd: true})
    assert.equal(empty?.last, -1)
    assert.equal(historyOf(null), null)
    assert.equal(historyOf({rev: 1, live: false, part: 'nope', rows: [], first: 0, last: -1, total: 0, atStart: true, atEnd: true}), null)
    assert.equal(historyOf({rev: 1, part: 'events', rows: [], first: 0, last: 0, total: 1, atStart: true}), null)
    assert.equal(historyOf({rev: 1, part: 'events', rows: [], first: -1, last: 0, total: 1, atStart: true, atEnd: true}), null)
    const indexed = historyOf({rev: 1, live: false, part: 'nodes', rows: [], first: 2, last: 1, total: 3, atStart: false, atEnd: false, beforeIndex: 2})
    assert.equal(indexed?.beforeIndex, 2)
  })

  test.concurrent('loads every request and event page into the detail payload and appends a tail refresh', async () => {
    const event = (seq: number): ContextEventRecord => injectEvent(seq, {time: T0 + seq})
    const page = <T>(rows: T[], first: number, total: number, atStart: boolean, beforeSeq: number | undefined, revision: number) => ({
      rev: revision,
      live: true,
      part: 'requests' as const,
      rows,
      first,
      last: first + rows.length - 1,
      total,
      atStart,
      atEnd: !beforeSeq,
      ...(beforeSeq === undefined ? {} : {beforeSeq}),
    })
    const calls: string[] = []
    let rev = 1
    const store = historyStoreOf(
      async (part, cursor) => {
        const beforeSeq = cursor?.beforeSeq
        calls.push(`${part}:${String(beforeSeq)}`)
        if (part === 'requests') {
          return beforeSeq === undefined
            ? page(rev === 1 ? [request(3), request(4)] : [request(4), request(5)], 2, rev === 1 ? 4 : 5, false, 3, rev)
            : page([request(1), request(2)], 0, 4, true, undefined, rev)
        }
        return beforeSeq === undefined ? {...page([event(3)], 2, 3, false, 3, rev), part} : {...page([event(1)], 0, 3, true, undefined, rev), part}
      },
      {rev: () => rev, core: async () => ({rev, live: true, parts: {head: head(rev), series: [request(3), request(4)]}})},
    )
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.requests.length === 4, 'the full requests never landed')
    assert.deepEqual(
      store.getSnapshot().detail?.requests.map(row => row.seq),
      [1, 2, 3, 4],
    )
    assert.deepEqual(
      store.getSnapshot().detail?.events.map(row => row.seq),
      [1, 3],
    )
    assert.deepEqual(
      ['requests:3', 'events:3'].filter(call => !calls.includes(call)),
      [],
      'both parts read a page anchored past the seq',
    )

    rev = 2
    store.request(2)
    await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.requests.length === 5, 'the tail refresh never merged')
    assert.deepEqual(
      store.getSnapshot().detail?.requests.map(row => row.seq),
      [1, 2, 3, 4, 5],
    )
    store.release()
  })

  test.concurrent('keeps loaded history against a late events part refetch', async () => {
    let partCalls = 0
    const store = historyStoreOf(historyPagesOf({requests: [request(1)], events: [injectEvent(1)]}), {
      part: async () => {
        partCalls++
        return null
      },
    })
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the full history never landed')
    store.ensurePart('events')
    store.ensurePart('requests')
    assert.equal(partCalls, 0)
    store.release()
  })

  test.concurrent('a history failure leaves the tail payload in place', async () => {
    const store = historyStoreOf(async () => {
      throw new Error('offline')
    })
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.deepEqual(
      store.getSnapshot().detail?.requests.map(row => row.seq),
      [1],
    )
    store.release()
  })

  test.concurrent('a null request or event page leaves the tail untouched', async () => {
    for (const nullPart of ['requests', 'events'] as const) {
      const store = historyStoreOf(historyPagesOf({requests: () => (nullPart === 'requests' ? null : [request(1)]), events: () => (nullPart === 'events' ? null : [injectEvent(1)])}))
      store.subscribe(() => {})
      store.request(1)
      await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
      store.ensureHistory()
      await new Promise(resolve => setTimeout(resolve, 5))
      assert.deepEqual(
        store.getSnapshot().detail?.requests.map(row => row.seq),
        [1],
      )
      store.release()
    }
  })

  test.concurrent('a revision advancing during the event load restarts the history fetch', async () => {
    let rev = 1
    let triggered = false
    const holder: {store: ReturnType<typeof historyStoreOf> | null} = {store: null}
    const page = (part: 'requests' | 'events', revision = rev): never =>
      ({
        rev: revision,
        live: true,
        part,
        rows: part === 'requests' ? [request(revision === 1 ? 1 : 2)] : [{seq: revision, time: T0, kind: 'inject', form: 'context'}],
        first: 0,
        last: 0,
        total: 1,
        atStart: true,
        atEnd: true,
      }) as never
    const store = historyStoreOf(
      async part => {
        if (part === 'events' && !triggered) {
          triggered = true
          rev = 2
          holder.store?.request(2)
          await new Promise(resolve => setTimeout(resolve, 5))
          return page('events', 1)
        }
        return page(part === 'events' ? 'events' : 'requests')
      },
      {rev: () => rev},
    )
    holder.store = store
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the retry never landed')
    await untilCondition(() => store.getSnapshot().detail?.events.some(row => row.seq === 2) === true, 'the restarted history never landed')
    store.release()
  })

  test.concurrent('ensureHistory is inert without history, before detail, while loading and once ready', async () => {
    const noHistory = storeOf(async () => ({rev: 1, live: true, parts: {head: head(1), series: [request(1)]}}))
    noHistory.ensureHistory()
    noHistory.subscribe(() => {})
    noHistory.request(1)
    await untilCondition(() => noHistory.getSnapshot().detail !== null, 'the core payload never landed')
    noHistory.ensureHistory()
    noHistory.release()

    let resolvePage: ((value: unknown) => void) | undefined
    const blocked = new Promise(resolve => {
      resolvePage = resolve
    })
    const store = historyStoreOf(async part => {
      await blocked
      return pageOf(part, part === 'requests' ? [request(1)] : [injectEvent(1)])
    })
    store.ensureHistory()
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    store.ensureHistory()
    resolvePage?.(undefined)
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the full history never landed')
    store.ensureHistory()
    store.release()
  })

  test.concurrent('a failed tail refresh keeps the loaded full history', async () => {
    let rev = 1
    const store = historyStoreOf(
      historyPagesOf({requests: (_current: number) => [request(1)], events: (current: number) => (current === 2 ? null : [injectEvent(1)])}, () => rev),
      {rev: () => rev, core: async () => ({rev, live: true, parts: {head: head(rev), series: [request(1)]}})},
    )
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the full history never landed')
    rev = 2
    store.request(2)
    await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
    store.ensureHistory()
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(store.getSnapshot().detail?.requests.length, 1)
    store.release()
  })

  test.concurrent('merges a first page into an empty history and keeps the fast append path', async () => {
    let rev = 1
    const store = historyStoreOf(
      historyPagesOf(
        {requests: (current: number) => (current === 1 || current === 3 ? [] : [request(2)]), events: (current: number) => (current === 1 || current === 3 ? [] : [injectEvent(2)])},
        () => rev,
      ),
      {rev: () => rev, core: async () => ({rev, live: true, parts: {head: head(rev), series: rev === 1 ? [] : [request(2)]}})},
    )
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(store.getSnapshot().detail?.requests.length, 0)
    rev = 2
    store.request(2)
    await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
    store.ensureHistory()
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.deepEqual(
      store.getSnapshot().detail?.requests.map(row => row.seq),
      [2],
    )
    assert.deepEqual(
      store.getSnapshot().detail?.events.map(row => row.seq),
      [2],
    )
    rev = 3
    store.request(3)
    await untilCondition(() => store.getSnapshot().detail?.rev === 3, 'the empty refresh never landed')
    store.ensureHistory()
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.deepEqual(
      store.getSnapshot().detail?.requests.map(row => row.seq),
      [2],
    )
    store.release()
  })

  test.concurrent('a tail refresh released mid-flight leaves no half-merged history', async () => {
    let rev = 1
    const store = historyStoreOf(
      async part => {
        if (rev === 2) await new Promise(resolve => setTimeout(resolve, 5))
        return pageOf(part, part === 'requests' ? [request(1)] : [injectEvent(1)], rev)
      },
      {rev: () => rev},
    )
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the full history never landed')
    rev = 2
    store.request(2)
    await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
    store.ensureHistory()
    store.release()
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(store.getSnapshot().detail, null)
  })

  test.concurrent('a refresh keeps same-seq events distinct', async () => {
    let rev = 1
    let eventCalls = 0
    const events: ContextEventRecord[] = [
      {seq: 9, ord: 0, time: T0, kind: 'todo-add', count: 1},
      {seq: 9, ord: 1, time: T0, kind: 'todo-done', count: 1, items: ['a']},
    ]
    const store = historyStoreOf(
      async part => {
        if (part === 'events') eventCalls++
        return pageOf(part, part === 'events' ? events : [request(9)], rev)
      },
      {rev: () => rev},
    )
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 2, 'the full history never landed')
    rev = 2
    store.request(2)
    await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
    store.ensureHistory()
    await untilCondition(() => eventCalls >= 2, 'the tail refresh never ran')
    assert.deepEqual(
      store.getSnapshot().detail?.events.map(row => row.kind),
      ['todo-add', 'todo-done'],
    )
    store.release()
  })

  test.concurrent('a tail refresh closes a gap larger than one page', async () => {
    const all = Array.from({length: 2_505}, (_, index) => request(index + 1))
    let rev = 1
    let requestCalls = 0
    const pageOfGap = (beforeSeq: number | undefined): {rows: RequestRecord[]; first: number; last: number; total: number; atStart: boolean; atEnd: boolean; beforeSeq?: number} => {
      if (rev === 1) return {rows: all.slice(0, 2), first: 0, last: 1, total: 2, atStart: true, atEnd: true}
      const end = beforeSeq === undefined ? all.length : all.findIndex(row => row.seq >= beforeSeq)
      const start = Math.max(0, end - 1_000)
      return {rows: all.slice(start, end), first: start, last: end - 1, total: all.length, atStart: start === 0, atEnd: end === all.length, ...(start > 0 ? {beforeSeq: all[start].seq} : {})}
    }
    const store = historyStoreOf(
      async (part, cursor) => {
        if (part === 'requests') {
          requestCalls++
          return {rev, live: true, part, ...pageOfGap(cursor?.beforeSeq)}
        }
        return pageOf(part, [injectEvent(1)], rev)
      },
      {rev: () => rev},
    )
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.requests.length === 2, 'the short history never landed')
    rev = 2
    store.request(2)
    await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.requests.length === 2_505, 'the gap never closed')
    assert.equal(store.getSnapshot().detail?.requests.at(-1)?.seq, 2_505)
    assert.ok(requestCalls >= 4)
    store.release()
  })

  test.concurrent('parking during the core load leaves it retriable', async () => {
    for (const cancelPart of ['requests', 'events'] as const) {
      let releasePage: (() => void) | undefined
      const gate = new Promise<void>(resolve => {
        releasePage = resolve
      })
      let calls = 0
      const store = historyStoreOf(async part => {
        calls++
        if (part === cancelPart) await gate
        return pageOf(part, part === 'requests' ? [request(1)] : [injectEvent(1)])
      })
      const off = store.subscribe(() => {})
      store.request(1)
      await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
      store.ensureHistory()
      await untilCondition(() => calls === (cancelPart === 'requests' ? 1 : 2), 'the cancelling page never started')
      off()
      releasePage?.()
      await new Promise(resolve => setTimeout(resolve, 10))
      assert.equal(store.getSnapshot().detail?.events.length, 0)
      store.subscribe(() => {})
      await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the core history never resumed')
      store.release()
    }
  })

  test.concurrent('a stalled cursor fails the walk instead of looping', async () => {
    let calls = 0
    const store = historyStoreOf(async part => {
      calls++
      return {...pageOf(part, [request(1)]), atStart: false, atEnd: false, beforeSeq: 1}
    })
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => calls >= 2, 'the stalled cursor was not followed')
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(store.getSnapshot().detail?.requests.length, 1)
    store.release()
  })

  test.concurrent('a stalled refresh cursor keeps the loaded history', async () => {
    let rev = 1
    let calls = 0
    const store = historyStoreOf(
      async part => {
        calls++
        return {
          rev,
          live: true,
          part,
          rows: [part === 'requests' ? request(rev) : injectEvent(rev)],
          first: 0,
          last: 0,
          total: rev === 1 ? 1 : 100,
          atStart: rev === 1,
          atEnd: rev === 1,
          ...(rev === 1 ? {} : {beforeSeq: rev}),
        }
      },
      {rev: () => rev},
    )
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the full history never landed')
    rev = 2
    store.request(2)
    await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
    const before = calls
    store.ensureHistory()
    await untilCondition(() => calls >= before + 2, 'the stalled refresh never ran')
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(store.getSnapshot().detail?.events.length, 1)
    store.release()
  })

  test('a null page retries automatically and then lands', async () => {
    vi.useFakeTimers()
    try {
      const calls = new Map<string, number>()
      const store = historyStoreOf(async part => {
        const count = (calls.get(part) ?? 0) + 1
        calls.set(part, count)
        if (count === 1) return null
        return pageOf(part, part === 'requests' ? [request(1)] : [injectEvent(1)])
      })
      store.subscribe(() => {})
      store.request(1)
      await advanceUntil(() => store.getSnapshot().detail !== null, 'the core payload never landed')
      store.ensureHistory()
      await advanceUntil(() => store.getSnapshot().detail?.events.length === 1, 'the retry never landed')
      assert.equal(store.getSnapshot().detail?.requests.length, 1)
      store.release()
    } finally {
      vi.useRealTimers()
    }
  })

  test.concurrent('a refresh restarts when the revision advances mid-flight', async () => {
    let rev = 1
    let blocked = false
    let releaseRefresh: (() => void) | undefined
    const gate = new Promise<void>(resolve => {
      releaseRefresh = resolve
    })
    const store = historyStoreOf(
      async part => {
        if (rev === 2 && !blocked) {
          blocked = true
          await gate
          return {rev: 2, live: true, part, rows: [part === 'requests' ? request(1) : injectEvent(1)], first: 0, last: 0, total: 1, atStart: true, atEnd: true}
        }
        return {rev, live: true, part, rows: [part === 'requests' ? request(1) : injectEvent(1)], first: 0, last: 0, total: 1, atStart: true, atEnd: true}
      },
      {rev: () => rev},
    )
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the full history never landed')
    rev = 2
    store.request(2)
    await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
    store.ensureHistory()
    await untilCondition(() => blocked, 'the refresh never blocked')
    rev = 3
    store.request(3)
    await untilCondition(() => store.getSnapshot().detail?.rev === 3, 'the newer revision never landed')
    releaseRefresh?.()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the restarted refresh never landed')
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(store.getSnapshot().detail?.events.length, 1)
    store.release()
  })

  test.concurrent('a part landing after full history cannot overwrite it', async () => {
    let releasePart: (() => void) | undefined
    const partGate = new Promise<void>(resolve => {
      releasePart = resolve
    })
    let partCalls = 0
    const store = historyStoreOf(historyPagesOf({requests: [request(1)], events: [injectEvent(1), injectEvent(2, {kind: 'prune'})]}), {
      part: async part => {
        partCalls++
        await partGate
        return {rev: 1, live: true, parts: part === 'requests' ? {requests: [request(1)]} : {events: [injectEvent(1)]}}
      },
    })
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensurePart('events')
    store.ensurePart('requests')
    await untilCondition(() => partCalls === 2, 'the part requests never started')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 2, 'the full history never landed')
    releasePart?.()
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.deepEqual(
      store.getSnapshot().detail?.events.map(row => row.seq),
      [1, 2],
    )
    store.release()
  })

  test.concurrent('releasing during an initial page read cancels either part without a failure', async () => {
    for (const cancelPart of ['requests', 'events'] as const) {
      let releasePage: (() => void) | undefined
      const gate = new Promise<void>(resolve => {
        releasePage = resolve
      })
      let calls = 0
      const store = historyStoreOf(async part => {
        calls++
        if (part === cancelPart) {
          await gate
          return null
        }
        return pageOf(part, [request(1)])
      })
      store.subscribe(() => {})
      store.request(1)
      await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
      store.ensureHistory()
      await untilCondition(() => calls === (cancelPart === 'requests' ? 1 : 2), 'the cancelling page never started')
      store.release()
      releasePage?.()
      await new Promise(resolve => setTimeout(resolve, 10))
      assert.equal(store.getSnapshot().detail, null)
    }
  })

  test.concurrent('a throwing refresh keeps the loaded history and retries', async () => {
    let rev = 1
    let failing = false
    let eventCalls = 0
    const store = historyStoreOf(
      async part => {
        if (part === 'events') eventCalls++
        if (failing && part === 'events') throw new Error('refresh failed')
        return pageOf(part, part === 'requests' ? [request(1)] : [injectEvent(1)])
      },
      {rev: () => rev},
    )
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the full history never landed')
    rev = 2
    failing = true
    store.request(2)
    await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
    store.ensureHistory()
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(store.getSnapshot().detail?.events.length, 1)
    assert.ok(eventCalls >= 2)
    store.release()
  })

  test.concurrent('a failing refresh after release schedules nothing', async () => {
    let rev = 1
    let releaseRefresh: (() => void) | undefined
    const gate = new Promise<void>(resolve => {
      releaseRefresh = resolve
    })
    const store = historyStoreOf(
      async part => {
        if (rev === 2 && part === 'events') {
          await gate
          throw new Error('released refresh')
        }
        return pageOf(part, part === 'requests' ? [request(1)] : [injectEvent(1)])
      },
      {rev: () => rev},
    )
    const off = store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the full history never landed')
    rev = 2
    store.request(2)
    await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
    store.ensureHistory()
    await new Promise(resolve => setTimeout(resolve, 5))
    off()
    store.release()
    releaseRefresh?.()
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(store.getSnapshot().detail, null)
  })

  test('stops automatic history retries after the limit', async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      const store = historyStoreOf(async () => {
        calls++
        return null
      })
      store.subscribe(() => {})
      store.request(1)
      await vi.advanceTimersByTimeAsync(0)
      store.ensureHistory()
      await vi.advanceTimersByTimeAsync(1_000)
      await vi.advanceTimersByTimeAsync(2_000)
      await vi.advanceTimersByTimeAsync(4_000)
      assert.equal(calls, 4)
      await vi.advanceTimersByTimeAsync(8_000)
      assert.equal(calls, 4)
      store.release()
    } finally {
      vi.useRealTimers()
    }
  })
})
