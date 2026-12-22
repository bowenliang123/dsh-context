// @vitest-environment node

import assert from 'node:assert/strict'
import { afterEach, describe, test, vi } from 'vitest'
import type { HistoryFetcher } from '../../src/client/timelineSource'
import type { ContextTimelineDetail, HistoryPage } from '../../src/shared/types'
import { core, head, storeOf } from './helpers/factsFixtures'
import { historyPagesOf, historyStoreOf, injectEvent, node, pageOf, request as hRequest } from './helpers/historyFixtures'
import { until } from './helpers/kit'

describe('DetailStore refresh cascade convergence', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  test('single-flight prevents overlapping tail walks per part while blocked', async () => {
    let rev = 1
    let inFlightReq = 0
    let maxInFlightReq = 0
    let reqCalls = 0
    let releaseBlocked: (() => void) | undefined
    const blockedGate = new Promise<void>(resolve => {
      releaseBlocked = resolve
    })
    const pages: HistoryFetcher = async part => {
      if (part !== 'requests') return pageOf('events', [injectEvent(rev)], rev)
      reqCalls++
      const callRev = rev
      inFlightReq++
      maxInFlightReq = Math.max(maxInFlightReq, inFlightReq)
      if (reqCalls === 2) await blockedGate
      inFlightReq--
      return pageOf('requests', [hRequest(callRev)], callRev)
    }
    const store = historyStoreOf(pages, { rev: () => rev, core: async () => ({ rev, live: true, parts: { head: head(rev), series: [hRequest(rev)] } }) })
    store.subscribe(() => {
      store.ensureHistory()
    })
    store.request(1)
    await until(() => store.getSnapshot().detail?.events.length === 1 && reqCalls === 1, 'initial history never landed')

    rev = 2
    store.request(2)
    await until(() => reqCalls >= 2, 'first refresh never started')
    rev = 3
    store.request(3)
    await until(() => store.getSnapshot().detail?.rev === 3, 'third core never landed')
    for (let i = 0; i < 6; i++) store.ensureHistory()
    await new Promise(resolve => setTimeout(resolve, 20))
    const callsWhileBlocked = reqCalls
    releaseBlocked?.()
    await until(() => store.getSnapshot().detail?.requests.some(row => row.seq === 3) === true, 'trailing single refresh never landed')
    assert.equal(callsWhileBlocked, 2, `only one refresh walk ran while the first was blocked: ${callsWhileBlocked}`)
    assert.equal(maxInFlightReq, 1, 'requests page walks never overlapped')
    store.release()
  })

  test('consecutive stale-revision tail pages never exhaust retries or stop convergence', async () => {
    let rev = 1
    let staleRounds = 0
    const history: HistoryFetcher = async part => {
      if (part === 'events') return pageOf('events', [injectEvent(rev)], rev)
      if (rev === 1) return pageOf('requests', [hRequest(1)], 1)
      staleRounds++
      if (staleRounds <= 5) return { ...pageOf('requests', [hRequest(1)], rev - 1), total: 2 }
      return { ...pageOf('requests', [hRequest(1), hRequest(2)], rev), total: 2 }
    }
    const store = historyStoreOf(history, { rev: () => rev, core: async () => ({ rev, live: true, parts: { head: head(rev), series: [hRequest(rev)] } }) })
    store.subscribe(() => {
      store.ensureHistory()
    })
    store.request(1)
    await until(() => store.getSnapshot().detail?.events.length === 1, 'initial history never landed')
    await until(() => store.getSnapshot().detail !== null && !store.getSnapshot().pending, 'initial history never settled')
    rev = 2
    store.request(2)
    await until(() => store.getSnapshot().detail?.requests.some(row => row.seq === 2) === true, 'five stale-revision rounds never exhausted history retries')
    assert.ok(staleRounds >= 5)
    store.release()
  })

  test('unchanged history and collection tail refreshes reuse the canonical detail and skip extra notifications', async () => {
    let rev = 1
    const sharedHead = head(1)
    const pages = historyPagesOf(
      { requests: () => [hRequest(1)], events: () => [injectEvent(1)], nodes: () => [node(1), node(2)], archive: () => [node(9)], files: () => [], spans: () => [] },
      () => rev,
    )
    const store = historyStoreOf(
      async (part, cursor, limit, knownTotal) => {
        const page = await pages(part, cursor, limit)
        if (page !== null && knownTotal !== undefined && (part === 'archive' || part === 'nodes') && page.total === knownTotal) {
          return { ...page, rows: [] }
        }
        return page
      },
      { rev: () => rev, core: async () => ({ rev, live: true, parts: { head: { ...sharedHead, detailRev: rev }, series: [hRequest(1)] } }) },
    )
    const notified: (ContextTimelineDetail | null)[] = []
    store.subscribe(() => {
      notified.push(store.getSnapshot().detail)
      store.ensureHistory()
    })
    store.request(1)
    store.ensurePart('nodes')
    await until(() => {
      const d = store.getSnapshot().detail
      return d !== null && d.nodes.length === 2 && d.events.length === 1
    }, 'initial history and nodes never landed')
    store.ensurePart('files')
    store.ensurePart('spans')
    await new Promise(resolve => setTimeout(resolve, 30))

    rev = 2
    notified.length = 0
    store.request(2)
    await until(() => notified.some(d => d?.rev === 2), 'rev 2 core never landed')
    const coreIndex = notified.findIndex(d => d?.rev === 2)
    const afterCore = notified[coreIndex] as ContextTimelineDetail
    await new Promise(resolve => setTimeout(resolve, 80))
    const afterCoreNotifications = notified.slice(coreIndex + 1)
    assert.deepEqual(afterCoreNotifications, [], `no further detail notifications after unchanged history/collections settle: ${afterCoreNotifications.length}`)
    assert.equal(store.getSnapshot().detail, afterCore, 'canonical detail reference unchanged across no-op refreshes')
    assert.equal(store.getSnapshot().detail?.droppedNodes, 0)
    store.release()
  })

  test('initial history pages at a stale revision restart on a short timer without failure backoff', async () => {
    for (const stalePart of ['requests', 'events'] as const) {
      let attempt = 0
      const history: HistoryFetcher = async part => {
        attempt++
        const isStaleTarget = part === stalePart && attempt <= (stalePart === 'requests' ? 1 : 2)
        const pageRev = isStaleTarget ? 0 : 1
        if (part === 'requests') return pageOf('requests', [hRequest(1)], pageRev)
        return pageOf('events', [injectEvent(1)], pageRev)
      }
      const store = historyStoreOf(history)
      store.subscribe(() => {
        store.ensureHistory()
      })
      store.request(1)
      await until(() => {
        const d = store.getSnapshot().detail
        return d !== null && d.events.length === 1 && d.requests.length === 1 && !store.getSnapshot().pending
      }, `initial load never converged after stale ${stalePart}`)
      assert.equal(store.getSnapshot().failed, false)
      store.release()
    }
  })

  test('a history commit with unchanged requests still refreshes changed collections', async () => {
    let rev = 1
    const store = historyStoreOf(
      historyPagesOf({ requests: () => [hRequest(1)], events: () => [injectEvent(1)], nodes: current => (current === 1 ? [node(1)] : [node(1), node(2)]), archive: () => [] }, () => rev),
      { rev: () => rev, core: async () => ({ rev, live: true, parts: { head: head(rev), series: [hRequest(1)] } }) },
    )
    store.subscribe(() => {
      store.ensureHistory()
    })
    store.request(1)
    store.ensurePart('nodes')
    await until(() => {
      const d = store.getSnapshot().detail
      return d !== null && d.nodes.length === 1 && d.events.length === 1
    }, 'initial nodes never landed')
    rev = 2
    store.request(2)
    await until(() => store.getSnapshot().detail?.nodes.length === 2, 'collection did not refresh when history rows were unchanged')
    store.release()
  })

  test('same-target stale pages wait on a short timer instead of spinning immediately and never burn retry budget', async () => {
    vi.useFakeTimers()
    let rev = 1
    let staleCalls = 0
    const history: HistoryFetcher = async part => {
      if (part === 'events') {
        return new Promise<HistoryPage>(resolve => {
          setTimeout(() => {
            resolve(pageOf('events', [injectEvent(1)], rev))
          }, 5)
        })
      }
      if (rev === 1) return pageOf('requests', [hRequest(1)], 1)
      staleCalls++
      const pageRev = staleCalls <= 5 ? 1 : rev
      await new Promise<void>(resolve => {
        setTimeout(resolve, 5)
      })
      return pageOf('requests', [hRequest(pageRev === rev ? 2 : 1)], pageRev)
    }
    const store = historyStoreOf(history, { rev: () => rev, core: async () => ({ rev, live: true, parts: { head: head(rev), series: [hRequest(rev)] } }) })
    store.subscribe(() => {
      store.ensureHistory()
    })
    store.request(1)
    await vi.advanceTimersByTimeAsync(60)
    assert.equal(store.getSnapshot().detail?.events.length, 1, 'initial history landed')

    rev = 2
    store.request(2)
    await vi.advanceTimersByTimeAsync(25)
    assert.equal(staleCalls, 1, `first stale walk completed once: ${staleCalls}`)
    await vi.advanceTimersByTimeAsync(20)
    assert.equal(staleCalls, 1, `no immediate microtask re-walk within 20ms after a same-target stale failure: ${staleCalls}`)
    await vi.advanceTimersByTimeAsync(400)
    assert.ok(staleCalls <= 12, `stale retries stay rate-limited by the timer rather than spinning: ${staleCalls}`)
    assert.ok(staleCalls >= 5, `stale retries keep running past the failure-retry limit without user action: ${staleCalls}`)
    assert.equal(hasSeq(store.getSnapshot().detail?.requests, 2), true)
    store.release()
  })

  test('unsubscribe or reset invalidates a hung history slot so a fresh walk is not blocked or clobbered', async () => {
    for (const mode of ['unsubscribe', 'release'] as const) {
      let rev = 1
      let hangNextRequests = false
      let hungStarted = false
      let newWalkEvents = false
      let releaseOld: ((value: HistoryPage) => void) | undefined
      const oldPage = new Promise<HistoryPage>(resolve => {
        releaseOld = resolve
      })
      const history: HistoryFetcher = async part => {
        const pageRev = rev
        if (part === 'requests' && hangNextRequests) {
          hangNextRequests = false
          hungStarted = true
          return oldPage
        }
        if (part === 'events') return pageOf('events', [injectEvent(newWalkEvents ? 99 : 1)], pageRev)
        return pageOf('requests', [hRequest(1)], pageRev)
      }
      const store = historyStoreOf(history, { rev: () => rev })
      let off = store.subscribe(() => {
        store.ensureHistory()
      })
      store.request(1)
      await until(() => store.getSnapshot().detail?.events.length === 1, 'initial history never landed')

      hangNextRequests = true
      rev = 2
      store.request(2)
      await until(() => store.getSnapshot().detail?.rev === 2, 'second core never landed')
      store.ensureHistory()
      await until(() => hungStarted, 'the refresh hung request never started')

      if (mode === 'unsubscribe') {
        off()
        off = store.subscribe(() => {
          store.ensureHistory()
        })
      } else {
        store.release()
        off = store.subscribe(() => {
          store.ensureHistory()
        })
      }
      newWalkEvents = true
      rev = 3
      store.request(3)
      await until(() => store.getSnapshot().detail?.rev === 3, 'third core never landed')
      store.ensureHistory()
      await until(() => hasSeq(store.getSnapshot().detail?.events, 99), `${mode}: a fresh history walk never ran while an old HTTP hung`)

      releaseOld?.(pageOf('requests', [hRequest(2)], 2))
      await new Promise(resolve => setTimeout(resolve, 20))
      assert.equal(hasSeq(store.getSnapshot().detail?.events, 99), true, `${mode}: late old settle never clobbers the new slot`)
      off()
      store.release()
    }
  }, 15_000)

  test('background reads with zero listeners never fetch wanted parts', async () => {
    const partCalls: string[] = []
    let rev = 1
    const store = storeOf(
      async () => core(rev),
      async part => {
        partCalls.push(part)
        return { rev, parts: { commands: { commands: [], commandStats: { runs: 0, failed: 0, ms: 0, bg: 0 } } } }
      },
    )
    const off = store.subscribe(() => {})
    store.request(1)
    await until(() => store.hasPayload, 'core never landed')
    store.ensurePart('commands')
    await until(() => partCalls.length === 1, 'commands part never fetched')
    off()
    rev = 2
    store.warm(2)
    await until(() => store.getSnapshot().detail?.rev === 2, 'background warm core never landed')
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.deepEqual(partCalls, ['commands'], 'a background read with zero listeners fetches core only')
    store.release()
  })
})

function hasSeq(rows: readonly { seq: number }[] | undefined, seq: number): boolean {
  return rows?.some(row => row.seq === seq) ?? false
}
