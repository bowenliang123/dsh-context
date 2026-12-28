// @vitest-environment node

import assert from 'node:assert/strict'
import {describe, test, vi} from 'vitest'
import type {FileOpRecord, TimingSpan} from '../../src/shared/types'
import {head} from './helpers/factsFixtures'
import {advanceUntil, fileOp, historyPagesOf, historyStoreOf, injectEvent, node, pageOf, request, untilCondition} from './helpers/historyFixtures'

describe('history collections', () => {
  test.concurrent('queues a collection requested before the core detail lands', async () => {
    let releaseCore: (() => void) | undefined
    const coreGate = new Promise<void>(resolve => {
      releaseCore = resolve
    })
    const store = historyStoreOf(historyPagesOf({requests: [request(1)], events: [injectEvent(1)], archive: [], nodes: [node(2), node(3)]}), {
      core: async () => {
        await coreGate
        return {rev: 1, live: true, parts: {head: head(1), series: [request(1)]}}
      },
    })
    store.subscribe(() => {})
    store.request(1)
    store.ensurePart('nodes')
    assert.equal(store.getSnapshot().detail, null)
    releaseCore?.()
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.nodes.length === 2, 'the queued nodes never landed')
    store.release()
  })

  test.concurrent('loads full nodes and archive only when the browser asks for them', async () => {
    const store = historyStoreOf(historyPagesOf({requests: [request(1)], events: [injectEvent(1)], archive: [node(2), node(3)], nodes: [node(4), node(5)]}))
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    assert.equal(store.getSnapshot().detail?.nodes.length, 0)
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the core history never landed')
    store.ensurePart('nodes')
    await untilCondition(() => store.getSnapshot().detail?.nodes.length === 2, 'the nodes never landed')
    assert.deepEqual(
      store.getSnapshot().detail?.archive.map(row => row.seq),
      [2, 3],
    )
    assert.equal(store.getSnapshot().detail?.droppedNodes, 0)
    assert.equal(store.getSnapshot().detail?.surfaceFloor, undefined)
    store.release()
  })

  test.concurrent('loads full files, archive and spans independently of nodes', async () => {
    const store = historyStoreOf(
      historyPagesOf({
        requests: [request(1)],
        events: [injectEvent(1)],
        archive: [node(2)],
        files: [fileOp(3, 'a.ts'), fileOp(4, 'b.ts')],
        spans: [
          {kind: 'ttft', start: 1, end: 2},
          {kind: 'other', start: 2, end: 3},
        ] as TimingSpan[],
      }),
    )
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the core history never landed')
    store.ensurePart('files')
    store.ensurePart('spans')
    await untilCondition(() => store.getSnapshot().detail?.fileOps?.length === 2, 'the files never landed')
    await untilCondition(() => store.getSnapshot().detail?.spans?.length === 2, 'the spans never landed')
    assert.deepEqual(
      store.getSnapshot().detail?.archive.map(row => row.seq),
      [2],
    )
    assert.equal(store.getSnapshot().detail?.fileOpsFloor, undefined)
    store.release()
  })

  test.concurrent('refreshes append-only collections and reloads nodes when archive changes', async () => {
    let rev = 1
    const store = historyStoreOf(
      historyPagesOf(
        {
          requests: current => [request(current)],
          events: current => [injectEvent(current)],
          nodes: current => (current === 1 ? [node(1), node(2)] : [node(1), node(2), node(5)]),
          archive: current => (current === 1 ? [] : [node(3)]),
          files: current => (current === 1 ? [fileOp(1, 'a.ts')] : [fileOp(1, 'a.ts'), fileOp(2, 'b.ts')]),
          spans: current =>
            current === 1
              ? [{kind: 'ttft', start: 1, end: 2}]
              : [
                  {kind: 'ttft', start: 1, end: 2},
                  {kind: 'other', start: 2, end: 3},
                ],
        },
        () => rev,
      ),
      {rev: () => rev},
    )
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the core history never landed')
    store.ensurePart('nodes')
    await untilCondition(() => store.getSnapshot().detail?.nodes.length === 2, 'the nodes never landed')
    store.ensurePart('files')
    store.ensurePart('spans')
    await untilCondition(() => store.getSnapshot().detail?.fileOps?.length === 1, 'the files never landed')
    await untilCondition(() => store.getSnapshot().detail?.spans?.length === 1, 'the spans never landed')
    rev = 2
    store.request(2)
    await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.some(row => row.seq === 2) === true, 'the core refresh never landed')
    await untilCondition(() => store.getSnapshot().detail?.archive.length === 1, 'the archive refresh never landed')
    await untilCondition(() => store.getSnapshot().detail?.nodes.length === 3, 'the nodes refresh never landed')
    await untilCondition(() => store.getSnapshot().detail?.fileOps?.length === 2, 'the files refresh never landed')
    await untilCondition(() => store.getSnapshot().detail?.spans?.length === 2, 'the spans refresh never landed')
    store.release()
  })

  test.concurrent('walks index pages and appends a multi-page tail without rebuilding the prefix', async () => {
    let rev = 1
    let filePages = 0
    const store = historyStoreOf(
      async (part, cursor) => {
        const current = rev
        if (part === 'requests') return pageOf(part, [request(current)], current)
        if (part === 'events') return pageOf(part, [injectEvent(current)], current)
        if (part === 'archive') return pageOf(part, [], current)
        const total = part === 'files' ? (current === 1 ? 1 : 2_500) : current === 1 ? 1_001 : 2_502
        if (part === 'files') filePages++
        const all = Array.from({length: total}, (_, index) => (part === 'files' ? fileOp(index + 1, `f${String(index + 1)}`) : {kind: 'ttft' as const, start: index, end: index + 1}))
        const end = cursor?.beforeIndex ?? all.length
        const start = Math.max(0, end - 1_000)
        return {rev: current, live: true, part, rows: all.slice(start, end), first: start, last: end - 1, total, atStart: start === 0, atEnd: end === total, ...(start > 0 ? {beforeIndex: start} : {})}
      },
      {rev: () => rev},
    )
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the core history never landed')
    store.ensurePart('files')
    store.ensurePart('files')
    store.ensurePart('spans')
    await untilCondition(() => store.getSnapshot().detail?.fileOps?.length === 1, 'the files never landed')
    await untilCondition(() => store.getSnapshot().detail?.spans?.length === 1_001, 'the spans never landed')
    const filesBefore = store.getSnapshot().detail?.fileOps
    rev = 2
    store.request(2)
    await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.fileOps?.length === 2_500, 'the files tail never landed')
    await untilCondition(() => store.getSnapshot().detail?.spans?.length === 2_502, 'the spans tail never landed')
    assert.notEqual(store.getSnapshot().detail?.fileOps, filesBefore)
    assert.equal(store.getSnapshot().detail?.fileOps?.[0]?.path, 'f1')
    store.ensurePart('files')
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.ok(filePages >= 4)
    store.release()
  })

  for (const scenario of ['throwing part', 'null archive'] as const) {
    test(`a failed refresh keeps the loaded collections and retries (${scenario})`, async () => {
      vi.useFakeTimers()
      try {
        let rev = 1
        let failing = false
        let fileCalls = 0
        let archiveCalls = 0
        const filesOf = (): FileOpRecord[] => {
          fileCalls++
          if (scenario === 'throwing part' && (fileCalls === 1 || failing)) throw new Error('files failed')
          if (scenario === 'null archive' && failing) throw new Error('files refresh failed')
          return [fileOp(1, 'a.ts')]
        }
        const store = historyStoreOf(
          historyPagesOf(
            {
              requests: current => [request(current)],
              events: current => [injectEvent(current)],
              archive: () => {
                archiveCalls++
                return scenario === 'null archive' && failing ? null : []
              },
              files: filesOf,
            },
            () => rev,
          ),
          {rev: () => rev},
        )
        store.subscribe(() => {})
        store.request(1)
        await advanceUntil(() => store.getSnapshot().detail !== null, 'the core payload never landed')
        store.ensureHistory()
        await advanceUntil(() => store.getSnapshot().detail?.events.length === 1, 'the core history never landed')
        store.ensurePart('files')
        await advanceUntil(() => store.getSnapshot().detail?.fileOps?.length === 1, 'the files never landed')
        rev = 2
        failing = true
        store.request(2)
        await advanceUntil(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
        store.ensureHistory()
        await advanceUntil(() => fileCalls >= 3 && archiveCalls >= 2, 'the failed refresh never ran')
        await vi.advanceTimersByTimeAsync(10)
        assert.deepEqual(
          store.getSnapshot().detail?.fileOps?.map(row => row.path),
          ['a.ts'],
        )
        store.release()
      } finally {
        vi.useRealTimers()
      }
    })
  }

  test.concurrent('releasing during a collection read cancels the queue', async () => {
    let releaseArchive: (() => void) | undefined
    const gate = new Promise<void>(resolve => {
      releaseArchive = resolve
    })
    let archiveCalls = 0
    const store = historyStoreOf(async (part, cursor) => {
      if (part === 'archive') {
        archiveCalls++
        await gate
        return pageOf(part, [node(2)])
      }
      return historyPagesOf({requests: [request(1)], events: [injectEvent(1)]})(part, cursor)
    })
    store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the core history never landed')
    store.ensurePart('files')
    await untilCondition(() => archiveCalls === 1, 'the archive read never started')
    store.release()
    releaseArchive?.()
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(store.getSnapshot().detail, null)
  })

  test.concurrent('a paged read restarts when the revision advances mid-flight', async () => {
    for (const phase of ['initial', 'refresh'] as const) {
      let rev = 1
      let block = phase === 'initial'
      let releaseFiles: (() => void) | undefined
      const gate = new Promise<void>(resolve => {
        releaseFiles = resolve
      })
      const store = historyStoreOf(
        async (part, cursor) => {
          if (part !== 'files') return historyPagesOf({requests: (current: number) => [request(current)], events: (current: number) => [injectEvent(current)], archive: []}, () => rev)(part, cursor)
          const pageRev = rev
          if (block) {
            block = false
            await gate
          }
          return pageOf(part, pageRev === 1 ? [fileOp(1, 'f1')] : [fileOp(1, 'f1'), fileOp(pageRev, `f${String(pageRev)}`)], pageRev)
        },
        {rev: () => rev},
      )
      store.subscribe(() => {})
      store.request(1)
      await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
      store.ensureHistory()
      await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the core history never landed')
      store.ensurePart('files')
      if (phase === 'initial') {
        await untilCondition(() => !block, 'the files read never started')
        rev = 2
        store.request(2)
        await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
        releaseFiles?.()
        await untilCondition(() => store.getSnapshot().detail?.fileOps?.length === 2, 'the restarted collection read never landed')
      } else {
        await untilCondition(() => store.getSnapshot().detail?.fileOps?.length === 1, 'the files never landed')
        rev = 2
        block = true
        store.request(2)
        await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
        store.ensureHistory()
        await untilCondition(() => !block, 'the files refresh never blocked')
        rev = 3
        store.request(3)
        await untilCondition(() => store.getSnapshot().detail?.rev === 3, 'the newer revision never landed')
        releaseFiles?.()
        await untilCondition(() => store.getSnapshot().detail?.fileOps?.length === 2, 'the restarted refresh never landed')
      }
      store.release()
    }
  })

  test.concurrent('parking cancels a collection walk and resumes on the next subscriber', async () => {
    let releaseFiles: (() => void) | undefined
    const gate = new Promise<void>(resolve => {
      releaseFiles = resolve
    })
    let blocked = false
    const store = historyStoreOf(async (part, cursor) => {
      if (part !== 'files') return historyPagesOf({requests: [request(1)], events: [injectEvent(1)]})(part, cursor)
      if (blocked) {
        blocked = false
        await gate
      }
      return pageOf(part, [fileOp(1, 'a.ts')])
    })
    const off = store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the core history never landed')
    blocked = true
    store.ensurePart('files')
    await untilCondition(() => !blocked, 'the files walk never blocked')
    off()
    releaseFiles?.()
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(store.getSnapshot().detail?.fileOps, undefined)
    store.subscribe(() => {})
    await untilCondition(() => store.getSnapshot().detail?.fileOps?.length === 1, 'the collection never resumed')
    store.release()
  })

  test.concurrent('does not schedule a collection retry after the last subscriber leaves', async () => {
    let rev = 1
    let releaseFiles: (() => void) | undefined
    const gate = new Promise<void>(resolve => {
      releaseFiles = resolve
    })
    let blocked = false
    const store = historyStoreOf(
      async (part, cursor) => {
        if (part !== 'files') return historyPagesOf({requests: (current: number) => [request(current)], events: (current: number) => [injectEvent(current)], archive: []}, () => rev)(part, cursor)
        if (blocked) {
          blocked = false
          await gate
          return null
        }
        return pageOf(part, [fileOp(1, 'a.ts')], rev)
      },
      {rev: () => rev},
    )
    const off = store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the core history never landed')
    store.ensurePart('files')
    await untilCondition(() => store.getSnapshot().detail?.fileOps?.length === 1, 'the files never landed')
    rev = 2
    blocked = true
    store.request(2)
    await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
    store.ensureHistory()
    await untilCondition(() => !blocked, 'the files refresh never blocked')
    off()
    releaseFiles?.()
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.deepEqual(
      store.getSnapshot().detail?.fileOps?.map(row => row.path),
      ['a.ts'],
    )
    store.release()
  })

  test.concurrent('parking aborts an append-only refresh before later pages', async () => {
    let rev = 1
    let blocked = false
    let releaseFiles: (() => void) | undefined
    const gate = new Promise<void>(resolve => {
      releaseFiles = resolve
    })
    const all = Array.from({length: 2_001}, (_, index) => fileOp(index + 1, `f${String(index + 1)}`))
    let fileCalls = 0
    const store = historyStoreOf(
      async (part, cursor) => {
        const current = rev
        if (part !== 'files') return historyPagesOf({requests: (value: number) => [request(value)], events: (value: number) => [injectEvent(value)], archive: []}, () => rev)(part, cursor)
        fileCalls++
        if (current === 2 && cursor?.beforeIndex === 1_001 && blocked) {
          blocked = false
          await gate
        }
        const rows = current === 1 ? [fileOp(1, 'f1')] : all
        const end = cursor?.beforeIndex ?? rows.length
        const start = Math.max(0, end - 1_000)
        return {
          rev: current,
          live: true,
          part,
          rows: rows.slice(start, end),
          first: start,
          last: end - 1,
          total: rows.length,
          atStart: start === 0,
          atEnd: end === rows.length,
          ...(start > 0 ? {beforeIndex: start} : {}),
        }
      },
      {rev: () => rev},
    )
    const off = store.subscribe(() => {})
    store.request(1)
    await untilCondition(() => store.getSnapshot().detail !== null, 'the core payload never landed')
    store.ensureHistory()
    await untilCondition(() => store.getSnapshot().detail?.events.length === 1, 'the core history never landed')
    store.ensurePart('files')
    await untilCondition(() => store.getSnapshot().detail?.fileOps?.length === 1, 'the files never landed')
    rev = 2
    blocked = true
    store.request(2)
    await untilCondition(() => store.getSnapshot().detail?.rev === 2, 'the next revision never landed')
    store.ensureHistory()
    await untilCondition(() => fileCalls === 3 && !blocked, 'the refresh never reached its second page')
    off()
    releaseFiles?.()
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(fileCalls, 3, 'no later page is fetched after parking')
    assert.deepEqual(
      store.getSnapshot().detail?.fileOps?.map(row => row.path),
      ['f1'],
      'the partial refresh is not published',
    )
    store.release()
  })
})
