import { act, createElement as h } from 'react'
import assert from 'node:assert/strict'
import { afterEach, describe, test, vi } from 'vitest'
import {
  aggregateFleetFileActivity,
  resetFleetFileActivityCache,
  useFleetFileActivity,
  type FleetFileActivityState,
  type FleetFileTarget,
} from '../../src/client/fleetFileActivity'
import { FACTS_ROUTE, HISTORY_ROUTE } from '../../src/client/apiRoutes'
import type { FileOpRecord, HistoryPage, HistoryPart, HistoryRow, SurfaceNode } from '../../src/shared/types'
import { cleanupMounts, flush, mount, until } from './helpers/kit'
import { stubFetch, valueReply, type FetchCall } from './helpers/fetch'
import { disposeRetention } from '../../src/client/retention'

const T0 = 1_700_000_000_000

afterEach(async () => {
  await cleanupMounts()
  resetFleetFileActivityCache()
  disposeRetention()
  vi.unstubAllGlobals()
})

function op(seq: number, path: string, over: Partial<FileOpRecord> = {}): FileOpRecord {
  return { seq, path, kind: 'read', tool: 'read', err: false, added: 0, removed: 0, ...over }
}

function node(seq: number, gone: number): SurfaceNode {
  return { seq, cat: 'tool', tokens: 1, gone }
}

function factsBody(
  rev: number,
  files: FileOpRecord[],
  archive: SurfaceNode[] = [],
  filesFloor?: number,
  archiveFloor?: number,
): unknown {
  return {
    rev,
    live: true,
    parts: {
      files: { fileOps: files, ...(filesFloor === undefined ? {} : { fileOpsFloor: filesFloor }) },
      nodes: {
        nodes: [],
        archive,
        droppedNodes: 0,
        ...(archiveFloor === undefined ? {} : { archiveFloor }),
      },
    },
  }
}

function historyPage(part: HistoryPart, rows: HistoryRow[], over: Partial<HistoryPage> = {}): HistoryPage {
  return {
    rev: 1,
    live: true,
    part,
    rows,
    first: 0,
    last: rows.length - 1,
    total: rows.length,
    atStart: true,
    atEnd: true,
    ...over,
  }
}

interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: Error): void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

interface Handlers {
  facts?: (body: Record<string, unknown>, index: number) => unknown
  history?: (body: Record<string, unknown>, index: number) => unknown
}

function stubRoutes(handlers: Handlers): FetchCall[] {
  return stubFetch(async (call, index) => {
    if (call.url === FACTS_ROUTE) {
      const value = handlers.facts === undefined ? null : await handlers.facts(call.body, index)
      return valueReply(value)
    }
    if (call.url === HISTORY_ROUTE) {
      const value = handlers.history === undefined ? null : await handlers.history(call.body, index)
      return valueReply(value)
    }
    throw new Error(`unexpected route ${call.url}`)
  })
}

function factsCalls(calls: readonly FetchCall[]): FetchCall[] {
  return calls.filter(call => call.url === FACTS_ROUTE)
}

function historyCalls(calls: readonly FetchCall[]): FetchCall[] {
  return calls.filter(call => call.url === HISTORY_ROUTE)
}

async function probeOf(initialTargets: FleetFileTarget[], initialEnabled?: boolean) {
  const box: { current: FleetFileActivityState | null } = { current: null }
  let targets = initialTargets
  let enabled = initialEnabled
  function Probe(): null {
    box.current = useFleetFileActivity(targets, enabled === undefined ? undefined : { enabled })
    return null
  }
  const mounted = await mount(h(Probe))
  return {
    box,
    mounted,
    async set(next: FleetFileTarget[], nextEnabled: boolean | undefined = enabled): Promise<void> {
      targets = next
      enabled = nextEnabled
      await mounted.update(h(Probe))
    },
  }
}

describe('useFleetFileActivity', () => {
  test('fetches only the scoped agents and paints progressively', async () => {
    const a = deferred<unknown>()
    const b = deferred<unknown>()
    const calls = stubRoutes({
      facts: (body) => {
        if (body.sessionId === 'subset-a') return a.promise
        if (body.sessionId === 'subset-b') return b.promise
        throw new Error(`unexpected session ${String(body.sessionId)}`)
      },
    })
    const probe = await probeOf([
      { id: 'subset-a', updatedAt: 1 },
      { id: 'subset-b', updatedAt: 1 },
    ])
    await until(() => factsCalls(calls).length === 2, 'both scoped facts never started')
    assert.equal(probe.box.current?.pending, true)
    assert.equal(probe.box.current?.loaded, 0)
    assert.equal(probe.box.current?.total, 2)
    assert.equal(probe.box.current?.activity.entries.length, 0)
    assert.deepEqual(factsCalls(calls).map(call => call.body.sessionId).sort(), ['subset-a', 'subset-b'])
    for (const call of factsCalls(calls)) {
      assert.deepEqual(call.body.parts, ['files', 'nodes'])
      assert.deepEqual(call.body.window, { nodesTail: 1 })
    }
    a.resolve(factsBody(1, [op(1, 'a.ts', { time: T0 + 10 })]))
    await until(() => probe.box.current?.loaded === 1, 'agent a never landed')
    assert.equal(probe.box.current?.pending, true)
    assert.equal(probe.box.current?.activity.entries[0]?.path, 'a.ts')
    b.resolve(factsBody(1, [op(1, 'b.ts', { time: T0 + 20 })]))
    await until(() => probe.box.current?.loaded === 2, 'agent b never landed')
    assert.equal(probe.box.current?.pending, false)
    assert.equal(probe.box.current?.failed, 0)
    assert.deepEqual(probe.box.current?.activity.entries.map(entry => entry.path), ['b.ts', 'a.ts'])
    assert.equal(factsCalls(calls).some(call => call.body.sessionId === 'subset-excluded'), false)
    assert.equal(historyCalls(calls).length, 0)
  })

  test('sums totals and deltas across agents and orders ops chronologically', async () => {
    stubRoutes({
      facts: (body) => {
        if (body.sessionId === 'agg-a') {
          return factsBody(1, [
            op(1, 'src/a.ts', { time: T0 + 100, added: 2, removed: 1, read: { start: 1, count: 10 } }),
            op(2, 'src/a.ts', { kind: 'write', tool: 'edit', time: T0 + 300, added: 5, removed: 0, err: true, detail: 'edit' }),
          ], [node(2, T0 + 350)])
        }
        return factsBody(1, [
          op(1, 'src/a.ts', { kind: 'write', tool: 'write', time: T0 + 200, added: 1, removed: 1, parent: 99 }),
          op(2, '*.ts', { kind: 'search', tool: 'grep', time: T0 + 400, pattern: true, detail: 'foo', hits: 3 }),
          op(3, 'src/b.ts', { time: T0 + 50 }),
        ], [node(99, T0 + 250)])
      },
    })
    const probe = await probeOf([
      { id: 'agg-a', updatedAt: 1 },
      { id: 'agg-b', updatedAt: 1 },
    ])
    await until(() => probe.box.current?.loaded === 2, 'both agents never landed')
    const state = probe.box.current
    assert.ok(state !== null)
    assert.equal(state.pending, false)
    assert.equal(state.failed, 0)
    assert.equal(state.total, 2)
    assert.deepEqual(state.activity.totals.read, { files: 2, ops: 2 })
    assert.deepEqual(state.activity.totals.write, { files: 1, ops: 2 })
    assert.deepEqual(state.activity.totals.search, { files: 1, ops: 1 })
    assert.equal(state.activity.totals.added, 8)
    assert.equal(state.activity.totals.removed, 2)
    assert.deepEqual(state.activity.entries.map(entry => entry.path), ['*.ts', 'src/a.ts', 'src/b.ts'])
    const a = state.activity.entries[1]
    assert.equal(a.reads, 1)
    assert.equal(a.writes, 2)
    assert.equal(a.added, 8)
    assert.equal(a.removed, 2)
    assert.deepEqual(a.ops.map(entry => entry.seq), [4, 3, 2])
    assert.equal(a.ops[0].time, T0 + 300)
    assert.equal(a.ops[0].gone, T0 + 350)
    assert.equal(a.ops[0].err, true)
    assert.equal(a.ops[0].detail, 'edit')
    assert.equal(a.ops[0].added, 5)
    assert.equal(a.ops[0].parent, undefined)
    assert.equal(a.ops[2].read?.count, 10)
    const write = a.ops[1]
    assert.equal(write.gone, T0 + 250)
    assert.equal(write.parent, undefined)
    const search = state.activity.entries[0]
    assert.equal(search.searches, 1)
    assert.equal(search.ops[0].seq, 5)
    assert.equal(search.ops[0].hits, 3)
    assert.equal(search.ops[0].detail, 'foo')
    assert.equal(search.pattern, true)
    assert.equal(state.activity.entries[2].ops[0].seq, 1)
  })

  test('a files floor loads every history page and the full archive', async () => {
    const firstFiles = deferred<unknown>()
    const firstArchive = deferred<unknown>()
    let filesPage = 0
    let archivePage = 0
    const calls = stubRoutes({
      facts: () => factsBody(
        5,
        [op(3, 'f3.ts', { time: T0 + 30 }), op(4, 'f4.ts', { time: T0 + 40 })],
        [node(3, T0 + 35)],
        2,
        2,
      ),
      history: (body) => {
        if (body.part === 'files') {
          filesPage += 1
          if (filesPage === 1) return firstFiles.promise
          return historyPage('files', [op(1, 'f1.ts', { time: T0 + 10 }), op(2, 'f2.ts', { time: T0 + 20 })], {
            rev: 5, first: 0, last: 1, total: 4, atStart: true, atEnd: false,
          })
        }
        archivePage += 1
        if (archivePage === 1) return firstArchive.promise
        return historyPage('archive', [node(1, T0 + 15)], {
          rev: 5, first: 0, last: 0, total: 2, atStart: true, atEnd: false,
        })
      },
    })
    const probe = await probeOf([{ id: 'floor-a', updatedAt: 1 }])
    await until(() => historyCalls(calls).length === 1, 'the files history never started')
    assert.equal(probe.box.current?.pending, true)
    assert.equal(probe.box.current?.loaded, 0)
    assert.equal(probe.box.current?.activity.entries.length, 2)
    assert.equal(probe.box.current?.activity.entries[0]?.path, 'f4.ts')
    firstFiles.resolve(historyPage('files', [op(3, 'f3.ts', { time: T0 + 30 }), op(4, 'f4.ts', { time: T0 + 40 })], {
      rev: 5, first: 2, last: 3, total: 4, atStart: false, atEnd: true, beforeIndex: 2,
    }))
    await until(() => historyCalls(calls).length === 3, 'the archive history never started')
    assert.equal(probe.box.current?.pending, true)
    assert.equal(probe.box.current?.loaded, 0)
    assert.equal(probe.box.current?.activity.entries.length, 2)
    firstArchive.resolve(historyPage('archive', [node(3, T0 + 35)], {
      rev: 5, first: 1, last: 1, total: 2, atStart: false, atEnd: true, beforeIndex: 1,
    }))
    await until(() => probe.box.current?.loaded === 1, 'the complete files never landed')
    assert.equal(probe.box.current?.pending, false)
    assert.equal(probe.box.current?.failed, 0)
    const entries = probe.box.current?.activity.entries ?? []
    assert.deepEqual(entries.map(entry => entry.path), ['f4.ts', 'f3.ts', 'f2.ts', 'f1.ts'])
    const byPath = new Map(entries.map(entry => [entry.path, entry]))
    assert.equal(byPath.get('f1.ts')?.ops[0].gone, T0 + 15)
    assert.equal(byPath.get('f3.ts')?.ops[0].gone, T0 + 35)
    assert.equal(byPath.get('f2.ts')?.ops[0].gone, undefined)
    assert.equal(byPath.get('f1.ts')?.ops[0].seq, 1)
    assert.equal(byPath.get('f4.ts')?.ops[0].seq, 4)
    assert.equal(probe.box.current?.activity.totals.read.ops, 4)
    const history = historyCalls(calls)
    assert.deepEqual(history.map(call => call.body.part), ['files', 'files', 'archive', 'archive'])
    assert.equal(history[0].body.limit, 1000)
    assert.equal(history[1].body.beforeIndex, 2)
    assert.equal(history[3].body.beforeIndex, 1)
    assert.equal(history.some(call => call.body.part === 'requests' || call.body.part === 'events'), false)
  })

  test('an archive floor alone loads only the archive history', async () => {
    const calls = stubRoutes({
      facts: () => factsBody(3, [op(1, 'x.ts', { time: T0 + 10 }), op(2, 'y.ts', { time: T0 + 20 })], [node(2, T0 + 25)], undefined, 1),
      history: () => historyPage('archive', [node(1, T0 + 15), node(2, T0 + 25)], { rev: 3 }),
    })
    const probe = await probeOf([{ id: 'arch-only', updatedAt: 1 }])
    await until(() => probe.box.current?.loaded === 1, 'the archive-only scope never landed')
    assert.deepEqual(historyCalls(calls).map(call => call.body.part), ['archive'])
    const entries = probe.box.current?.activity.entries ?? []
    assert.equal(entries.find(entry => entry.path === 'x.ts')?.ops[0].gone, T0 + 15)
    assert.equal(probe.box.current?.pending, false)
  })

  test('a missing nodes part still completes the archive through history', async () => {
    const calls = stubRoutes({
      facts: () => ({ rev: 2, live: true, parts: { files: { fileOps: [op(1, 'only.ts', { time: T0 + 10 })] } } }),
      history: () => historyPage('archive', [], { rev: 2 }),
    })
    const probe = await probeOf([{ id: 'nodes-missing', updatedAt: 1 }])
    await until(() => probe.box.current?.loaded === 1, 'the missing-nodes scope never landed')
    assert.deepEqual(historyCalls(calls).map(call => call.body.part), ['archive'])
    assert.equal(probe.box.current?.activity.entries[0]?.path, 'only.ts')
  })

  test('legacy detail payloads are decoded, including their floor', async () => {
    stubRoutes({
      facts: () => ({ rev: 4, requests: [], events: [], nodes: [], droppedNodes: 0, archive: [node(1, T0 + 15)], fileOps: [op(1, 'legacy.ts', { time: T0 + 10 })] }),
    })
    const first = await probeOf([{ id: 'legacy-a', updatedAt: 1 }])
    await until(() => first.box.current?.loaded === 1, 'the legacy payload never landed')
    assert.equal(first.box.current?.activity.entries[0]?.ops[0].gone, T0 + 15)
    await first.mounted.unmount()
    const calls = stubRoutes({
      facts: () => ({ rev: 6, requests: [], events: [], nodes: [], droppedNodes: 0, archive: [], fileOps: [op(2, 'legacy2.ts', { time: T0 + 20 })], fileOpsFloor: 1 }),
      history: () => historyPage('files', [op(1, 'legacy1.ts', { time: T0 + 10 }), op(2, 'legacy2.ts', { time: T0 + 20 })], { rev: 6 }),
    })
    const second = await probeOf([{ id: 'legacy-b', updatedAt: 1 }])
    await until(() => second.box.current?.loaded === 1, 'the legacy floor never landed')
    assert.deepEqual(historyCalls(calls).map(call => call.body.part), ['files'])
    assert.equal(second.box.current?.activity.entries.length, 2)
  })

  test('a stamp change refreshes while an unchanged stamp stays cached', async () => {
    const second = deferred<unknown>()
    let callsForAgent = 0
    const calls = stubRoutes({
      facts: () => {
        callsForAgent += 1
        if (callsForAgent === 2) return second.promise
        return factsBody(1, [op(1, 'one.ts', { time: T0 + 10 })])
      },
    })
    const probe = await probeOf([{ id: 'stamp-a', updatedAt: 1 }])
    await until(() => probe.box.current?.loaded === 1, 'the first stamp never landed')
    assert.equal(callsForAgent, 1)
    await probe.set([{ id: 'stamp-a', updatedAt: 1 }])
    await flush()
    assert.equal(callsForAgent, 1)
    await probe.set([{ id: 'stamp-a', updatedAt: 2 }])
    await until(() => callsForAgent === 2, 'the new stamp never fetched')
    assert.equal(probe.box.current?.pending, true)
    assert.equal(probe.box.current?.loaded, 0)
    assert.equal(probe.box.current?.activity.entries[0]?.path, 'one.ts')
    second.resolve(factsBody(2, [op(1, 'one.ts', { time: T0 + 10 }), op(2, 'two.ts', { time: T0 + 20 })]))
    await until(() => probe.box.current?.loaded === 1, 'the refreshed stamp never landed')
    assert.equal(probe.box.current?.pending, false)
    assert.equal(probe.box.current?.activity.entries.length, 2)
    assert.equal(probe.box.current?.activity.entries[0]?.path, 'two.ts')
    assert.equal(factsCalls(calls).length, 2)
  })

  test('failed reads keep loaded data and retry recovers', async () => {
    let call = 0
    const calls = stubRoutes({
      facts: () => {
        call += 1
        if (call === 1) throw new Error('offline')
        if (call === 2) return factsBody(1, [op(1, 'ok.ts', { time: T0 + 10 })])
        if (call === 3) throw new Error('still offline')
        return factsBody(2, [op(1, 'ok.ts', { time: T0 + 10 }), op(2, 'new.ts', { time: T0 + 20 })])
      },
    })
    const probe = await probeOf([{ id: 'fail-a', updatedAt: 1 }])
    await until(() => probe.box.current?.failed === 1, 'the initial failure never landed')
    assert.equal(probe.box.current?.pending, false)
    assert.equal(probe.box.current?.loaded, 0)
    assert.equal(probe.box.current?.activity.entries.length, 0)
    await act(async () => { probe.box.current?.retry() })
    await until(() => probe.box.current?.loaded === 1, 'the first retry never recovered')
    assert.equal(probe.box.current?.failed, 0)
    assert.equal(probe.box.current?.activity.entries[0]?.path, 'ok.ts')
    await act(async () => { probe.box.current?.retry() })
    await flush()
    assert.equal(call, 2)
    await probe.set([{ id: 'fail-a', updatedAt: 2 }])
    await until(() => probe.box.current?.failed === 1, 'the refresh failure never landed')
    assert.equal(probe.box.current?.loaded, 0)
    assert.equal(probe.box.current?.pending, false)
    assert.equal(probe.box.current?.activity.entries[0]?.path, 'ok.ts')
    await act(async () => { probe.box.current?.retry() })
    await until(() => probe.box.current?.loaded === 1, 'the second retry never recovered')
    assert.equal(probe.box.current?.failed, 0)
    assert.equal(probe.box.current?.activity.entries.length, 2)
    assert.equal(factsCalls(calls).length, 4)
  })

  test('a history failure keeps the tail, retries automatically with a bounded budget, then recovers on retry', async () => {
    let failHistory = true
    const calls = stubRoutes({
      facts: () => factsBody(7, [op(3, 't3.ts', { time: T0 + 30 })], [], 2),
      history: () => {
        if (failHistory) return null
        return historyPage('files', [op(1, 't1.ts', { time: T0 + 10 }), op(2, 't2.ts', { time: T0 + 20 }), op(3, 't3.ts', { time: T0 + 30 })], { rev: 7 })
      },
    })
    const probe = await probeOf([{ id: 'hist-fail', updatedAt: 1 }])
    await until(() => probe.box.current?.failed === 1, 'the history failure never landed')
    assert.equal(probe.box.current?.pending, false)
    assert.equal(probe.box.current?.loaded, 0)
    assert.equal(probe.box.current?.activity.entries[0]?.path, 't3.ts')
    assert.equal(factsCalls(calls).length, 3)
    assert.equal(historyCalls(calls).length, 3)
    failHistory = false
    await act(async () => { probe.box.current?.retry() })
    await until(() => probe.box.current?.loaded === 1, 'the history retry never landed')
    assert.equal(probe.box.current?.failed, 0)
    assert.equal(probe.box.current?.activity.entries.length, 3)
    assert.equal(factsCalls(calls).length, 4)
    assert.equal(historyCalls(calls).length, 4)
  })

  test('a thrown history read and a null archive both fail without losing the tail', async () => {
    let throwHistory = true
    const thrownCalls = stubRoutes({
      facts: () => factsBody(8, [op(2, 's2.ts', { time: T0 + 20 })], [], 1),
      history: () => {
        if (throwHistory) throw new Error('history offline')
        return historyPage('files', [op(1, 's1.ts', { time: T0 + 10 }), op(2, 's2.ts', { time: T0 + 20 })], { rev: 8 })
      },
    })
    const thrown = await probeOf([{ id: 'hist-throw', updatedAt: 1 }])
    await until(() => thrown.box.current?.failed === 1, 'the thrown history never failed')
    assert.equal(thrown.box.current?.activity.entries[0]?.path, 's2.ts')
    assert.equal(factsCalls(thrownCalls).length, 1)
    throwHistory = false
    await act(async () => { thrown.box.current?.retry() })
    await until(() => thrown.box.current?.loaded === 1, 'the thrown history never recovered')
    assert.equal(thrown.box.current?.activity.entries.length, 2)
    const archiveCalls = stubRoutes({
      facts: () => factsBody(9, [op(1, 'ar.ts', { time: T0 + 10 })], [], undefined, 1),
      history: () => null,
    })
    const archive = await probeOf([{ id: 'arch-null', updatedAt: 1 }])
    await until(() => archive.box.current?.failed === 1, 'the null archive never failed')
    assert.equal(archive.box.current?.activity.entries[0]?.path, 'ar.ts')
    assert.equal(factsCalls(archiveCalls).length, 3)
    assert.equal(historyCalls(archiveCalls).length, 3)
  })

  test('cancels a scheduled history retry when its scope is released', async () => {
    const calls = stubRoutes({
      facts: () => factsBody(1, [op(2, 'tail.ts', { time: T0 + 20 })], [], 1),
      history: () => null,
    })
    const probe = await probeOf([{ id: 'retry-cancel', updatedAt: 1 }])
    await until(() => factsCalls(calls).length === 1 && historyCalls(calls).length === 1, 'the first history attempt never landed')
    await probe.set([])
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.equal(factsCalls(calls).length, 1)
    assert.equal(historyCalls(calls).length, 1)
    assert.equal(probe.box.current?.pending, false)
    assert.equal(probe.box.current?.loaded, 0)
    await probe.mounted.unmount()
  })

  test('missing files payloads fail gracefully', async () => {
    let mode = 0
    const calls = stubRoutes({
      facts: () => {
        mode += 1
        if (mode === 1) return null
        if (mode === 2) return { rev: 1, live: true, parts: { nodes: { nodes: [], archive: [], droppedNodes: 0 } } }
        return { rev: 1, requests: [], events: [], nodes: [], droppedNodes: 0, archive: [] }
      },
    })
    const probe = await probeOf([{ id: 'missing-a', updatedAt: 1 }])
    await until(() => probe.box.current?.failed === 1, 'the null payload never failed')
    assert.equal(probe.box.current?.pending, false)
    await act(async () => { probe.box.current?.retry() })
    await until(() => factsCalls(calls).length === 2 && probe.box.current?.failed === 1 && probe.box.current !== null && !probe.box.current.pending, 'the missing-files payload never settled')
    await act(async () => { probe.box.current?.retry() })
    await until(() => factsCalls(calls).length === 3 && probe.box.current?.failed === 1 && probe.box.current !== null && !probe.box.current.pending, 'the legacy missing payload never settled')
    assert.equal(probe.box.current?.activity.entries.length, 0)
  })

  test('an empty target id fails without touching the network', async () => {
    const calls = stubRoutes({})
    const probe = await probeOf([{ id: '', updatedAt: 1 }])
    await until(() => probe.box.current?.failed === 1, 'the empty id never failed')
    assert.equal(calls.length, 0)
    assert.equal(probe.box.current?.pending, false)
  })

  test('unmounting or narrowing scope cancels late results', async () => {
    const late = deferred<unknown>()
    stubRoutes({
      facts: (body) => {
        if (body.sessionId === 'scope-a') return late.promise
        return factsBody(1, [op(1, 'b.ts', { time: T0 + 20 })])
      },
    })
    const probe = await probeOf([
      { id: 'scope-a', updatedAt: 1 },
      { id: 'scope-b', updatedAt: 1 },
    ])
    await until(() => probe.box.current?.loaded === 1, 'agent b never landed')
    await probe.set([{ id: 'scope-b', updatedAt: 1 }])
    late.resolve(factsBody(1, [op(1, 'a.ts', { time: T0 + 10 })]))
    await flush()
    assert.equal(probe.box.current?.total, 1)
    assert.equal(probe.box.current?.loaded, 1)
    assert.equal(probe.box.current?.pending, false)
    assert.deepEqual(probe.box.current?.activity.entries.map(entry => entry.path), ['b.ts'])
    await probe.mounted.unmount()
    const after = deferred<unknown>()
    let mounted = 0
    const calls = stubRoutes({
      facts: () => {
        mounted += 1
        if (mounted === 1) return after.promise
        return factsBody(1, [op(1, 'back.ts', { time: T0 + 30 })])
      },
    })
    const second = await probeOf([{ id: 'late-a', updatedAt: 1 }])
    await until(() => factsCalls(calls).length === 1, 'the late fetch never started')
    await second.mounted.unmount()
    after.reject(new Error('late failure'))
    await flush()
    const third = await probeOf([{ id: 'late-a', updatedAt: 1 }])
    await until(() => third.box.current?.loaded === 1, 'the remount never landed')
    assert.equal(third.box.current?.activity.entries[0]?.path, 'back.ts')
    assert.equal(factsCalls(calls).length, 2)
  })

  test('a disabled hook is inert and releases its scope', async () => {
    const pending = deferred<unknown>()
    let callsForAgent = 0
    const calls = stubRoutes({
      facts: () => {
        callsForAgent += 1
        if (callsForAgent === 1) return pending.promise
        return factsBody(1, [op(1, 'en.ts', { time: T0 + 10 })])
      },
    })
    const probe = await probeOf([{ id: 'enabled-a', updatedAt: 1 }], false)
    await flush()
    assert.equal(factsCalls(calls).length, 0)
    assert.equal(probe.box.current?.pending, false)
    assert.equal(probe.box.current?.total, 0)
    assert.equal(probe.box.current?.loaded, 0)
    await probe.set([{ id: 'enabled-a', updatedAt: 1 }], true)
    await until(() => callsForAgent === 1, 'the enabled hook never fetched')
    assert.equal(probe.box.current?.pending, true)
    assert.equal(probe.box.current?.total, 1)
    await probe.set([{ id: 'enabled-a', updatedAt: 1 }], false)
    pending.resolve(factsBody(1, [op(1, 'en.ts', { time: T0 + 10 })]))
    await flush()
    assert.equal(probe.box.current?.pending, false)
    assert.equal(probe.box.current?.total, 0)
    assert.equal(probe.box.current?.activity.entries.length, 0)
    await probe.set([{ id: 'enabled-a', updatedAt: 1 }], true)
    await until(() => probe.box.current?.loaded === 1, 'the re-enabled hook never landed')
    assert.equal(probe.box.current?.activity.entries[0]?.path, 'en.ts')
  })

  test('cancelling during history ignores late pages', async () => {
    const filesPending = deferred<unknown>()
    const archivePending = deferred<unknown>()
    let filesCalls = 0
    let archiveCalls = 0
    const calls = stubRoutes({
      facts: (body) => {
        if (body.sessionId === 'cancel-files') return factsBody(1, [op(1, 'cf.ts', { time: T0 + 10 })], [], 0)
        return factsBody(1, [op(1, 'ca.ts', { time: T0 + 10 })], [], undefined, 0)
      },
      history: (body) => {
        if (body.sessionId === 'cancel-files') {
          filesCalls += 1
          if (filesCalls === 1) return filesPending.promise
          return historyPage('files', [op(1, 'cf.ts', { time: T0 + 10 })], { rev: 1 })
        }
        archiveCalls += 1
        if (archiveCalls === 1) return archivePending.promise
        return historyPage('archive', [], { rev: 1 })
      },
    })
    const first = await probeOf([{ id: 'cancel-files', updatedAt: 1 }])
    await until(() => historyCalls(calls).length === 1, 'the cancellable files history never started')
    await first.mounted.unmount()
    filesPending.resolve(historyPage('files', [op(1, 'cf.ts', { time: T0 + 10 })], { rev: 1 }))
    await flush()
    const second = await probeOf([{ id: 'cancel-archive', updatedAt: 1 }])
    await until(() => historyCalls(calls).length === 2, 'the cancellable archive history never started')
    await second.mounted.unmount()
    archivePending.resolve(historyPage('archive', [], { rev: 1 }))
    await flush()
    const third = await probeOf([{ id: 'cancel-files', updatedAt: 1 }])
    await until(() => third.box.current?.loaded === 1, 'the cancelled files scope never reloaded')
    assert.equal(third.box.current?.activity.entries[0]?.path, 'cf.ts')
    const fourth = await probeOf([{ id: 'cancel-archive', updatedAt: 1 }])
    await until(() => fourth.box.current?.loaded === 1, 'the cancelled archive scope never reloaded')
    assert.equal(fourth.box.current?.activity.entries[0]?.path, 'ca.ts')
  })

  test('target changes reuse cached agents and the cache stays bounded', async () => {
    const perAgent = new Map<string, number>()
    const calls = stubRoutes({
      facts: (body) => {
        const id = String(body.sessionId)
        perAgent.set(id, (perAgent.get(id) ?? 0) + 1)
        return factsBody(1, [op(1, `${id}.ts`, { time: T0 + 10 })])
      },
    })
    const probe = await probeOf([{ id: 'cache-a', updatedAt: 1 }])
    await until(() => probe.box.current?.loaded === 1, 'cache-a never landed')
    await probe.set([{ id: 'cache-a', updatedAt: 1 }, { id: 'cache-b', updatedAt: 1 }])
    await until(() => probe.box.current?.loaded === 2, 'cache-b never landed')
    assert.equal(perAgent.get('cache-a'), 1)
    assert.equal(perAgent.get('cache-b'), 1)
    assert.equal(probe.box.current?.activity.entries.length, 2)
    await probe.set([{ id: 'cache-b', updatedAt: 1 }])
    assert.equal(probe.box.current?.loaded, 1)
    assert.equal(probe.box.current?.total, 1)
    assert.deepEqual(probe.box.current?.activity.entries.map(entry => entry.path), ['cache-b.ts'])
    await probe.mounted.unmount()
    const remounted = await probeOf([{ id: 'cache-b', updatedAt: 1 }])
    await flush()
    assert.equal(remounted.box.current?.loaded, 1)
    assert.equal(perAgent.get('cache-b'), 1)
    for (let index = 0; index < 70; index++) {
      const id = `evict-${String(index)}`
      await remounted.set([{ id, updatedAt: 1 }])
      await until(() => remounted.box.current?.loaded === 1, `${id} never landed`)
      await remounted.set([])
    }
    await remounted.set([{ id: 'evict-0', updatedAt: 1 }])
    await until(() => remounted.box.current?.loaded === 1, 'the evicted agent never reloaded')
    assert.equal(perAgent.get('evict-0'), 2)
    assert.equal(factsCalls(calls).length, 73)
  })

  test('retry ignores ready, released, and evicted targets', async () => {
    let fail = true
    let retryCalls = 0
    const calls = stubRoutes({
      facts: (body) => {
        const id = String(body.sessionId)
        if (id === 'retry-a') {
          retryCalls += 1
          if (fail) throw new Error('offline')
          return factsBody(1, [op(1, 'r.ts', { time: T0 + 10 })])
        }
        return factsBody(1, [op(1, `${id}.ts`, { time: T0 + 10 })])
      },
    })
    const probe = await probeOf([{ id: 'retry-a', updatedAt: 1 }])
    await until(() => probe.box.current?.failed === 1, 'retry-a never failed')
    const retry = probe.box.current?.retry
    await probe.mounted.unmount()
    retry?.()
    await flush()
    assert.equal(retryCalls, 1)
    fail = false
    const filler = await probeOf([{ id: 'retry-fill-0', updatedAt: 1 }])
    for (let index = 0; index < 70; index++) {
      const id = `retry-fill-${String(index)}`
      await filler.set([{ id, updatedAt: 1 }])
      await until(() => filler.box.current?.loaded === 1, `${id} never landed`)
      await filler.set([])
    }
    retry?.()
    await flush()
    assert.equal(retryCalls, 1)
    await filler.set([{ id: 'retry-a', updatedAt: 1 }])
    await until(() => filler.box.current?.loaded === 1, 'the evicted retry never reloaded')
    assert.equal(retryCalls, 2)
    assert.equal(filler.box.current?.failed, 0)
    filler.box.current?.retry()
    await flush()
    assert.equal(retryCalls, 2)
    assert.equal(factsCalls(calls).some(call => call.body.sessionId === 'retry-a'), true)
  })

  test('two consumers share one cached load', async () => {
    const shared = deferred<unknown>()
    let fetchCount = 0
    const calls = stubRoutes({
      facts: () => {
        fetchCount += 1
        return shared.promise
      },
    })
    const firstBox: { current: FleetFileActivityState | null } = { current: null }
    const secondBox: { current: FleetFileActivityState | null } = { current: null }
    function First(): null {
      firstBox.current = useFleetFileActivity([{ id: 'shared-a', updatedAt: 1 }])
      return null
    }
    function Second(): null {
      secondBox.current = useFleetFileActivity([{ id: 'shared-a', updatedAt: 1 }])
      return null
    }
    const first = await mount(h(First))
    const second = await mount(h(Second))
    await until(() => factsCalls(calls).length === 1, 'the shared fetch never started')
    await flush()
    assert.equal(fetchCount, 1)
    await first.unmount()
    shared.resolve(factsBody(1, [op(1, 'shared.ts', { time: T0 + 10 })]))
    await until(() => secondBox.current?.loaded === 1, 'the surviving consumer never landed')
    assert.equal(secondBox.current?.activity.entries[0]?.path, 'shared.ts')
    assert.equal(firstBox.current?.loaded, 0)
    await second.unmount()
    const remounted = await probeOf([{ id: 'shared-a', updatedAt: 1 }])
    await flush()
    assert.equal(remounted.box.current?.loaded, 1)
    assert.equal(fetchCount, 1)
  })

  test('resetFleetFileActivityCache forces the next mount to reload', async () => {
    const calls = stubRoutes({ facts: () => factsBody(1, [op(1, 'reset.ts', { time: T0 + 10 })]) })
    const first = await probeOf([{ id: 'reset-a', updatedAt: 1 }])
    await until(() => first.box.current?.loaded === 1, 'reset-a never landed')
    await first.mounted.unmount()
    resetFleetFileActivityCache()
    const second = await probeOf([{ id: 'reset-a', updatedAt: 1 }])
    await until(() => second.box.current?.loaded === 1, 'the reset scope never landed')
    assert.equal(factsCalls(calls).length, 2)
    assert.equal(second.box.current?.activity.entries[0]?.path, 'reset.ts')
  })
})

describe('aggregateFleetFileActivity', () => {
  test('orders ops by time with deterministic agent, seq, path, and index ties', () => {
    const sources = [
      {
        id: 'b',
        ops: [op(1, 'b1.ts', { time: T0 + 20 }), op(2, 'b0.ts', { time: T0 + 10 })],
        archive: [],
      },
      {
        id: 'a',
        ops: [
          op(1, 'a1.ts', { time: T0 + 20 }),
          op(2, 'a0.ts', { time: T0 + 10 }),
          op(0, 'untimed.ts'),
          op(5, 'same.ts', { time: T0 + 30 }),
          op(5, 'same.ts', { time: T0 + 30 }),
          op(4, 'p2.ts', { time: T0 + 40 }),
          op(4, 'p1.ts', { time: T0 + 40 }),
          op(8, 'q3.ts', { time: T0 + 60 }),
          op(8, 'q1.ts', { time: T0 + 60 }),
          op(8, 'q2.ts', { time: T0 + 60 }),
          op(7, 'seq7.ts', { time: T0 + 50 }),
          op(6, 'seq6.ts', { time: T0 + 50 }),
        ],
        archive: [],
      },
    ]
    const activity = aggregateFleetFileActivity(sources)
    const byPath = new Map(activity.entries.map(entry => [entry.path, entry]))
    assert.equal(byPath.get('untimed.ts')?.ops[0].seq, 1)
    assert.equal(byPath.get('a0.ts')?.ops[0].seq, 2)
    assert.equal(byPath.get('b0.ts')?.ops[0].seq, 3)
    assert.equal(byPath.get('a1.ts')?.ops[0].seq, 4)
    assert.equal(byPath.get('b1.ts')?.ops[0].seq, 5)
    assert.deepEqual(byPath.get('same.ts')?.ops.map(entry => entry.seq), [7, 6])
    assert.equal(byPath.get('p1.ts')?.ops[0].seq, 8)
    assert.equal(byPath.get('p2.ts')?.ops[0].seq, 9)
    assert.equal(byPath.get('seq6.ts')?.ops[0].seq, 10)
    assert.equal(byPath.get('seq7.ts')?.ops[0].seq, 11)
    assert.equal(byPath.get('q1.ts')?.ops[0].seq, 12)
    assert.equal(byPath.get('q2.ts')?.ops[0].seq, 13)
    assert.equal(byPath.get('q3.ts')?.ops[0].seq, 14)
    const reversed = aggregateFleetFileActivity([...sources].reverse())
    assert.deepEqual(reversed, activity)
    assert.equal(activity.entries[0]?.path, 'q3.ts')
  })

  test('merges duplicate paths and display-equivalent paths with the workspace', () => {
    const sources = [
      { id: 'a', ops: [op(1, '/ws/a.ts', { time: T0 + 10, added: 1 })], archive: [] },
      { id: 'b', ops: [op(1, 'a.ts', { time: T0 + 20, added: 2 })], archive: [] },
    ]
    const separate = aggregateFleetFileActivity(sources)
    assert.equal(separate.entries.length, 2)
    assert.equal(separate.totals.read.ops, 2)
    const merged = aggregateFleetFileActivity(sources, '/ws')
    assert.equal(merged.entries.length, 1)
    assert.equal(merged.entries[0]?.path, '/ws/a.ts')
    assert.equal(merged.entries[0]?.reads, 2)
    assert.equal(merged.entries[0]?.added, 3)
    assert.equal(merged.totals.read.ops, 2)
    assert.equal(merged.totals.added, 3)
    assert.equal(aggregateFleetFileActivity([]).entries.length, 0)
    assert.equal(aggregateFleetFileActivity([{ id: 'empty', ops: [], archive: [] }]).totals.read.ops, 0)
  })
})
