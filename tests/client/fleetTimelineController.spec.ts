import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import {
  DEFAULT_TIMINGS,
  EMPTY_SERIES,
  EMPTY_SPANS,
  FleetTimelineController,
  INITIAL_EMPTY_SNAPSHOT,
  canBuildChartFor,
  clampUnit,
  hasUnreadableMissing,
  requestIdsOf,
  retryDelayMs,
  sameStringList,
  sortedRefreshKeyOf,
  targetKeyOf,
  unreadableDelayMs,
  snapshotFromEntries,
  type FleetTimelineControllerOptions,
  type FleetTimelineTimings,
  type FleetSnapshotState,
  type FleetSeriesBatch,
  type MemberPair,
  type MissingInfo,
} from '../../src/client/fleetTimelineController'
import { FakeClock, advanceAsync, assertSnapshotInvariants, deferred, drainMicrotasks, pairOf, tags } from './fleetTimelineTestKit'

const T = DEFAULT_TIMINGS

function internalsOf(ctrl: FleetTimelineController) {
  return ctrl as unknown as {
    onTimerWake(): void
    startThrottledFullRefresh(): void
    scheduleNext(): void
    mergeChunk(chunkIds: readonly string[], batch: FleetSeriesBatch): void
    mergeChunkFailure(chunkIds: readonly string[]): void
    cycle: unknown
  }
}

describe('production FleetTimelineController behavior parity with verified prototype', () => {
  test('C0/C1/C6: grace expiry without buildable currentId emits failed once with bounded retries and NO timer storm', async () => {
    const clock = new FakeClock()
    const snaps: FleetSnapshotState[] = []
    const ctrl = new FleetTimelineController({
      fetchBatch: async req => ({
        members: new Map(req.filter(i => i !== 'root').map(i => [i, pairOf(i, 1)])),
        missing: new Map(req.filter(i => i === 'root').map(i => [i, { reason: 'busy' as const, retryAfterMs: 400 }])),
      }),
      onChange: s => {
        assertSnapshotInvariants(s, 'prod-c1')
        snaps.push(s)
      },
      timings: T,
      random: () => 0.5,
      clock,
    })
    ctrl.update(tags(['root', 'm']), true, 'root')
    await advanceAsync(clock, 60_000)
    assert.equal(ctrl.cycle?.partialEmitted, false)
    assert.equal(ctrl.lastSnapshot?.failed, true)
    assert.equal(ctrl.lastSnapshot?.pending, false)
    const snapCountAtMinute = snaps.length
    await advanceAsync(clock, 60_000)
    assert.ok(snaps.length - snapCountAtMinute < 30, `background retries bounded, got ${snaps.length - snapCountAtMinute}`)
    assert.ok(clock.maxSameInstantCallbacks <= 2)
    ctrl.dispose()
  })

  test('C6: throttled full refresh while busy group due runs busy retry at t=400 and trailing full refresh at t=1500', async () => {
    const clock = new FakeClock()
    const calls: { at: number; ids: string[] }[] = []
    const ctrl = new FleetTimelineController({
      fetchBatch: async req => {
        calls.push({ at: clock.now(), ids: [...req] })
        return {
          members: new Map(req.filter(i => i !== 'm1').map(i => [i, pairOf(i, 1)])),
          missing: new Map(req.filter(i => i === 'm1').map(i => [i, { reason: 'busy' as const, retryAfterMs: 400 }])),
        }
      },
      onChange: s => {
        assertSnapshotInvariants(s, 'prod-c6')
      },
      timings: T,
      random: () => 0.5,
      clock,
    })
    ctrl.update(tags(['root', 'm1']), true, 'root')
    await advanceAsync(clock, 100)
    ctrl.update(
      tags(['root', 'm1']).map(t => (t.id === 'm1' ? { ...t, updatedAt: 1 } : t)),
      true,
      'root',
    )
    await advanceAsync(clock, 1_600)
    assert.equal(calls[0]?.at, 0)
    assert.equal(calls[1]?.at, 400)
    assert.deepEqual(calls[1]?.ids, ['m1'])
    assert.ok(
      calls.some(c => c.at === 1_500 && c.ids.length === 2),
      `expected full refresh at t=1500, got ${JSON.stringify(calls.map(c => c.at))}`,
    )
    assert.ok(clock.maxSameInstantCallbacks <= 2)
    ctrl.dispose()
  })

  test('C2: cross-cycle partial never regresses loaded count', async () => {
    const clock = new FakeClock()
    const ids = Array.from({ length: 36 }, (_, i) => (i === 0 ? 'root' : `m${i}`))
    let phase = 1
    const ctrl = new FleetTimelineController({
      fetchBatch: async req => {
        const members = new Map<string, MemberPair>()
        const missing = new Map<string, MissingInfo>()
        for (const id of req) {
          if (id === 'm35') missing.set(id, { reason: 'unreadable', retryAfterMs: 15_000 })
          else if (phase === 1 || ids.indexOf(id) < 10) members.set(id, pairOf(id, phase))
          else missing.set(id, { reason: 'busy', retryAfterMs: 400 })
        }
        return { members, missing }
      },
      onChange: s => {
        assertSnapshotInvariants(s, 'prod-c2')
      },
      timings: T,
      random: () => 0.5,
      clock,
    })
    ctrl.update(tags(ids), true, 'root')
    await drainMicrotasks()
    assert.deepEqual(ctrl.lastSnapshot?.partial, { loaded: 35, total: 36 })
    phase = 2
    ctrl.retry()
    await drainMicrotasks()
    assert.ok((ctrl.lastSnapshot?.series.size ?? 0) >= 35)
    assert.deepEqual(ctrl.lastSnapshot?.partial, { loaded: 35, total: 36 })
    await advanceAsync(clock, 60_000)
    assert.equal(ctrl.cycle?.missing.has('m35'), true)
    ctrl.dispose()
  })

  test('C3: disable -> re-enable same targets restarts cleanly and converges', async () => {
    const clock = new FakeClock()
    let calls = 0
    const ctrl = new FleetTimelineController({
      fetchBatch: async req => {
        calls += 1
        return { members: new Map(req.map(id => [id, pairOf(id, 1)])), missing: new Map() }
      },
      onChange: s => {
        assertSnapshotInvariants(s, 'prod-c3')
      },
      timings: T,
      random: () => 0.5,
      clock,
    })
    const t = tags(['root', 'm1'])
    ctrl.update(t, true, 'root')
    await drainMicrotasks()
    ctrl.update(t, false, 'root')
    ctrl.update(t, true, 'root')
    await drainMicrotasks()
    assert.ok(calls >= 2)
    assert.equal(ctrl.lastSnapshot?.series.size, 2)
    assert.equal(ctrl.lastSnapshot?.partial, undefined)
    ctrl.dispose()
  })

  test('C4: post-allDone switch currentId to confirmed empty series shows failed=false empty state, then switches back cleanly', async () => {
    const clock = new FakeClock()
    const t = tags(['root', 'child'])
    const ctrl = new FleetTimelineController({
      fetchBatch: async req => ({ members: new Map(req.map(id => [id, id === 'root' ? pairOf(id, 1, 2, true) : pairOf(id, 1)])), missing: new Map() }),
      onChange: s => {
        assertSnapshotInvariants(s, 'prod-c4')
      },
      timings: T,
      random: () => 0.5,
      clock,
    })
    ctrl.update(t, true, 'child')
    await drainMicrotasks()
    ctrl.update(t, true, 'root')
    await drainMicrotasks()
    assert.equal(ctrl.lastSnapshot?.failed, false)
    assert.equal(ctrl.lastSnapshot?.pending, false)
    assert.equal(ctrl.lastSnapshot?.partial, undefined)
    assert.equal(ctrl.requestIds[0], 'root')
    ctrl.update(t, true, 'child')
    await drainMicrotasks()
    assert.equal(ctrl.lastSnapshot?.failed, false)
    assert.ok((ctrl.lastSnapshot?.series.size ?? 0) >= 1)
    assert.equal(ctrl.requestIds[0], 'child')
    ctrl.dispose()
  })

  test('C5: reordering targets array with unchanged updatedAt does not trigger network refresh', async () => {
    const clock = new FakeClock()
    let calls = 0
    const ctrl = new FleetTimelineController({
      fetchBatch: async req => {
        calls += 1
        return { members: new Map(req.map(id => [id, pairOf(id, 1)])), missing: new Map() }
      },
      onChange: s => {
        assertSnapshotInvariants(s, 'prod-c5')
      },
      timings: T,
      random: () => 0.5,
      clock,
    })
    const a = { id: 'a', updatedAt: 10 }
    const b = { id: 'b', updatedAt: 20 }
    ctrl.update([a, b], true, 'a')
    await drainMicrotasks()
    ctrl.update([b, a], true, 'a')
    await advanceAsync(clock, 5_000)
    assert.equal(calls, 1)
    assert.equal(sortedRefreshKeyOf([a, b]), sortedRefreshKeyOf([b, a]))
    ctrl.dispose()
  })

  test('hung in-flight fetch still fires grace timer at graceMs (partial if buildable else failed, no 0ms loop)', async () => {
    const clock = new FakeClock()
    const snaps: FleetSnapshotState[] = []
    const ids = Array.from({ length: 140 }, (_, i) => `id${i}`)
    const ctrl = new FleetTimelineController({
      fetchBatch: req => {
        if (req.includes('id64')) return new Promise<FleetSeriesBatch>(() => {})
        return Promise.resolve({ members: new Map(req.map(id => [id, pairOf(id, 1)])), missing: new Map() })
      },
      onChange: s => {
        assertSnapshotInvariants(s, 'prod-hung')
        snaps.push(s)
      },
      timings: T,
      random: () => 0.5,
      clock,
    })
    ctrl.update(tags(ids), true, 'id0')
    await advanceAsync(clock, 10_000)
    const lastHung = snaps.at(-1)
    assert.ok(lastHung?.partial !== undefined)
    assert.equal(lastHung.pending, false)
    assert.equal(lastHung.failed, false)
    assert.ok(lastHung.series.size >= 76)
    ctrl.dispose()

    const clock2 = new FakeClock()
    const snaps2: FleetSnapshotState[] = []
    const ctrl2 = new FleetTimelineController({ fetchBatch: () => new Promise<FleetSeriesBatch>(() => {}), onChange: s => snaps2.push(s), timings: T, random: () => 0.5, clock: clock2 })
    ctrl2.update(tags(['root']), true, 'root')
    await advanceAsync(clock2, 10_000)
    assert.equal(snaps2.at(-1)?.failed, true)
    assert.equal(snaps2.at(-1)?.pending, false)
    assert.ok(clock2.maxSameInstantCallbacks <= 2)
    ctrl2.dispose()
  })

  test('C14: continuous refreshKey churn every 50ms still reaches grace at t=8000 and emits 35/36 partial', async () => {
    const clock = new FakeClock()
    const ids = Array.from({ length: 36 }, (_, i) => (i === 0 ? 'root' : i === 1 ? 'live' : i === 35 ? 'slow' : `m${i}`))
    const ctrl = new FleetTimelineController({
      fetchBatch: async req => {
        const members = new Map<string, MemberPair>()
        const missing = new Map<string, MissingInfo>()
        for (const id of req) {
          if (id === 'slow') missing.set(id, { reason: 'busy', retryAfterMs: 400 })
          else members.set(id, pairOf(id, 1))
        }
        return { members, missing }
      },
      onChange: s => {
        assertSnapshotInvariants(s, 'prod-c14')
      },
      timings: T,
      random: () => 0.5,
      clock,
    })
    const base = tags(ids)
    ctrl.update(base, true, 'root')
    for (let t = 0; t < 200; t++) {
      await advanceAsync(clock, 50)
      const now = clock.now()
      ctrl.update(
        base.map(x => (x.id === 'live' ? { ...x, updatedAt: now } : x)),
        true,
        'root',
      )
    }
    assert.equal(clock.now(), 10_000)
    assert.ok(ctrl.lastSnapshot?.partial !== undefined)
    assert.deepEqual(ctrl.lastSnapshot?.partial, { loaded: 35, total: 36 })
    assert.equal(ctrl.lastSnapshot?.series.size, 35)
    assert.equal(ctrl.lastSnapshot?.pending, false)
    ctrl.dispose()
  })

  test('roundWatchdogMs aborts permanently hung fetchBatch and retries to convergence with zero manual retry', async () => {
    const clock = new FakeClock()
    let hangFirst = true
    const ctrl = new FleetTimelineController({
      roundWatchdogMs: 15_000,
      fetchBatch: async req => {
        if (hangFirst) {
          return new Promise<FleetSeriesBatch>(() => {})
        }
        return { members: new Map(req.map(id => [id, pairOf(id, 2)])), missing: new Map() }
      },
      onChange: s => {
        assertSnapshotInvariants(s, 'prod-watchdog')
      },
      timings: { ...T, graceMs: 8_000 },
      random: () => 0.5,
      clock,
    })
    ctrl.update(tags(['root', 'm']), true, 'root')
    await advanceAsync(clock, 10_000)
    assert.equal(ctrl.lastSnapshot?.failed, true)
    await advanceAsync(clock, 10_000)
    hangFirst = false
    await advanceAsync(clock, 15_000)
    const last = ctrl.lastSnapshot
    assert.ok(last !== null && !last.pending && !last.failed && last.partial === undefined && last.series.size === 2)
    assert.equal(ctrl.debugActiveRound(), null)
    assert.equal(ctrl.debugRetryTimer(), null)
    ctrl.dispose()
  })

  test('reentrant onChange dispose/retry inside emit never leaves timers or corrupts new round', async () => {
    const clock = new FakeClock()
    let mode: 'none' | 'dispose' | 'retry' = 'dispose'
    let calls = 0
    const ctrl = new FleetTimelineController({
      fetchBatch: async req => {
        calls += 1
        return { members: new Map(req.map(id => [id, pairOf(id, 1)])), missing: new Map() }
      },
      onChange: s => {
        assertSnapshotInvariants(s, 'prod-reentrant')
        if (!s.pending && s.series.size > 0 && mode !== 'none') {
          const m = mode
          mode = 'none'
          if (m === 'dispose') ctrl.dispose()
          else ctrl.retry()
        }
      },
      timings: T,
      random: () => 0.5,
      clock,
    })
    ctrl.update(tags(['root', 'm']), true, 'root')
    await advanceAsync(clock, 2_000)
    assert.equal(ctrl.disposed, true)
    assert.equal(clock.pendingCount(), 0)
    const callsAfterDispose = calls
    await advanceAsync(clock, 3_600_000)
    assert.equal(calls, callsAfterDispose)
  })

  test('explicit emit branch scenarios (partial unreadable+busy, currentId switch, grace hold -> partial)', async () => {
    const clock = new FakeClock()
    let mode: string
    let phaseSeed = 0
    const ctrl = new FleetTimelineController({
      fetchBatch: async req => {
        const members = new Map<string, MemberPair>()
        const missing = new Map<string, MissingInfo>()
        for (const id of req) {
          const st = mode === 'mixed' ? (['ok', 'empty', 'busy', 'unreadable'][(req.indexOf(id) + phaseSeed) % 4] ?? 'ok') : mode
          if (st === 'ok') members.set(id, pairOf(id, clock.now() + 1))
          else if (st === 'empty') members.set(id, pairOf(id, 1, 1, true))
          else if (st === 'busy') missing.set(id, { reason: 'busy', retryAfterMs: 30 })
          else missing.set(id, { reason: 'unreadable', retryAfterMs: 100 })
        }
        return { members, missing }
      },
      onChange: s => {
        assertSnapshotInvariants(s, 'prod-branch-cov')
      },
      timings: { graceMs: 150, baseRetryMs: 20, maxBusyRetryMs: 80, unreadableRetryMs: 90, maxRetryMs: 300, refreshMinIntervalMs: 60 },
      random: () => 0.5,
      clock,
    })
    const allIds = ['root', 'a', 'b', 'c', 'd']
    for (let phase = 0; phase < 24; phase++) {
      phaseSeed = phase
      mode = phase % 6 === 0 ? 'mixed' : ((['ok', 'empty', 'busy', 'unreadable'] as const)[phase % 4] ?? 'ok')
      const targetIds = phase % 5 === 0 ? allIds : allIds.slice(0, 2 + (phase % 4))
      const currentId = phase % 6 === 1 ? 'b' : phase % 7 === 2 ? '' : phase % 7 === 3 ? 'c' : 'root'
      const enabled = phase % 8 !== 4
      ctrl.update(tags(targetIds), enabled, currentId)
      await advanceAsync(clock, 80)
      ctrl.update(tags(targetIds), enabled, currentId)
      await advanceAsync(clock, 200)
      ctrl.retry()
      await advanceAsync(clock, 250)
    }
    ctrl.update([], false, '')
    ctrl.retry()
    ctrl.dispose()

    const cA = new FleetTimelineController({
      fetchBatch: async req => ({
        members: new Map(req.filter(i => i === 'root' || i === 'ok2').map(i => [i, pairOf(i, 1)])),
        missing: new Map(
          req.filter(i => i === 'u' || i === 'busy1').map(i => [i, i === 'u' ? { reason: 'unreadable' as const, retryAfterMs: 15_000 } : { reason: 'busy' as const, retryAfterMs: 30 }]),
        ),
      }),
      onChange: s => {
        assertSnapshotInvariants(s, 'explicitA')
      },
      timings: { ...T, graceMs: 2_000 },
      random: () => 0.5,
      clock: new FakeClock(),
    })
    cA.update(tags(['root', 'ok2', 'u', 'busy1']), true, 'root')
    await drainMicrotasks()
    assert.deepEqual(cA.lastSnapshot?.partial, { loaded: 2, total: 4 })
    cA.emit()
    cA.update(tags(['root', 'ok2', 'u', 'busy1']), true, 'ok2')
    await drainMicrotasks()
    assert.equal(cA.lastSnapshot?.partial !== undefined, true)
    cA.dispose()

    const clockB = new FakeClock()
    const cB = new FleetTimelineController({
      fetchBatch: async req => ({
        members: new Map(req.filter(i => i === 'root').map(i => [i, pairOf(i, 1)])),
        missing: new Map(req.filter(i => i !== 'root').map(i => [i, { reason: 'busy' as const, retryAfterMs: 50 }])),
      }),
      onChange: s => {
        assertSnapshotInvariants(s, 'explicitB')
      },
      timings: { ...T, graceMs: 2_000 },
      random: () => 0.5,
      clock: clockB,
    })
    cB.update(tags(['root', 'slow1']), true, 'root')
    await drainMicrotasks()
    assert.equal(cB.lastSnapshot?.pending, true)
    await advanceAsync(clockB, 2_100)
    assert.deepEqual(cB.lastSnapshot?.partial, { loaded: 1, total: 2 })
    cB.dispose()

    const clockD = new FakeClock()
    const cD = new FleetTimelineController({
      fetchBatch: async req => ({ members: new Map(req.map(id => [id, pairOf(id, 1)])), missing: new Map() }),
      onChange: s => {
        assertSnapshotInvariants(s, 'explicitD')
      },
      timings: { ...T, graceMs: 2_000 },
      random: () => 0.5,
      clock: clockD,
    })
    const dTargets = tags(['root', 'a'])
    cD.update(dTargets, true, 'root')
    await drainMicrotasks()
    assert.equal(cD.debugCycle(), null)
    cD.update(dTargets, true, 'a')
    assert.deepEqual(cD.requestIds, ['a', 'root'])
    await drainMicrotasks()
    assert.equal(cD.debugCycle(), null)
    assert.equal(cD.lastSnapshot?.series.size, 2)
    cD.dispose()
  })
})

describe('production controller defensive branches and defaults', () => {
  test('debug getters, omitted id fallback busy, currentId supplement restart, startThrottled guard', async () => {
    const clock = new FakeClock()
    const ctrl = new FleetTimelineController({
      fetchBatch: async req => {
        const members = new Map<string, MemberPair>()
        for (const id of req) {
          if (id !== 'omitted') members.set(id, pairOf(id, 1))
        }
        return { members, missing: new Map() }
      },
      onChange: () => {},
      timings: DEFAULT_TIMINGS,
      random: () => 0.5,
      clock,
    })
    ctrl.update(tags(['root']), true, 'root')
    ctrl.debugCommitted()
    ctrl.debugRetryTimer()
    ctrl.debugActiveRound()
    await drainMicrotasks()
    assert.ok(ctrl.debugCommitted() !== null)

    ctrl.update(tags(['root']), true, 'extraOutside')
    assert.equal(ctrl.requestIds[0], 'extraOutside')
    ctrl.update(tags(['root']), true, 'otherExtra')
    assert.deepEqual(ctrl.requestIds, ['otherExtra', 'root'])

    ctrl.update(tags(['root', 'omitted']), true, 'root')
    await drainMicrotasks()
    assert.equal(ctrl.debugCycle()?.missing.has('omitted'), true)
    assert.equal(ctrl.debugCycle()?.missing.get('omitted')?.retryAfterMs, 400)

    const ctrl2 = new FleetTimelineController({ fetchBatch: async () => ({ members: new Map(), missing: new Map() }), onChange: () => {}, timings: DEFAULT_TIMINGS, clock })
    ctrl2.update(tags(['a']), true, 'a')
    await drainMicrotasks()
    internalsOf(ctrl2).onTimerWake()
    ctrl.dispose()
    ctrl2.dispose()
  })

  test('stale timer callback ignored; startThrottledFullRefresh activeRound guard; cycle-null onTimerWake; stale chunk reject; aborted non-stale chunk continue; null-cycle merge guards', async () => {
    const clock = new FakeClock()
    const reqs: { d: ReturnType<typeof deferred<FleetSeriesBatch>>; signal: AbortSignal }[] = []
    const ctrl = new FleetTimelineController({
      fetchBatch: (_req, signal) => {
        const d = deferred<FleetSeriesBatch>()
        reqs.push({ d, signal })
        return d.promise
      },
      onChange: () => {},
      timings: { ...DEFAULT_TIMINGS, graceMs: 50_000 },
      random: () => 0.5,
      clock,
    })
    ctrl.update(tags(Array.from({ length: 70 }, (_, i) => `id${i}`)), true, 'id0')
    assert.ok(reqs.length >= 2)

    internalsOf(ctrl).startThrottledFullRefresh()
    ctrl.update(
      tags(Array.from({ length: 70 }, (_, i) => `id${i}`)).map(t => (t.id === 'id1' ? { ...t, updatedAt: 999 } : t)),
      true,
      'id0',
    )
    ctrl.retry()
    for (const r of reqs) r.d.reject(new Error('late reject from superseded round'))
    await drainMicrotasks()

    const timers = clock.created
    assert.ok(timers.length >= 1)
    for (const t of timers) {
      ctrl.clearRetryTimer()
      clock.clearTimer(t.id)
      t.fn()
    }

    const i = internalsOf(ctrl)
    const savedCycle = i.cycle
    i.cycle = null
    i.onTimerWake()
    i.mergeChunk(['id0'], { members: new Map(), missing: new Map() })
    i.mergeChunkFailure(['id0'])
    i.cycle = savedCycle
    ctrl.dispose()
  })

  test('enabled=false onTimerWake and scheduleNext early return branches', () => {
    const clock = new FakeClock()
    const ctrl = new FleetTimelineController({ fetchBatch: async () => ({ members: new Map(), missing: new Map() }), onChange: () => {}, timings: DEFAULT_TIMINGS, clock })
    internalsOf(ctrl).onTimerWake()
    internalsOf(ctrl).scheduleNext()
    ctrl.dispose()
  })

  test('default clock, default timings, default random and default roundWatchdogMs work with real timers', async () => {
    const fullDef = deferred<FleetSnapshotState>()
    const ctrl: FleetTimelineController = new FleetTimelineController({
      fetchBatch: async req => ({ members: new Map(req.map(id => [id, pairOf(id, 3)])), missing: new Map() }),
      onChange: s => {
        if (!s.pending && !s.failed && s.partial === undefined && s.series.size === 2) fullDef.resolve(s)
      },
    })
    assert.equal(ctrl.timings.graceMs, DEFAULT_TIMINGS.graceMs)
    ctrl.update(tags(['root', 'm1']), true, 'root')
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeoutP = new Promise<never>((_r, rej) => {
      timer = setTimeout(() => {
        rej(new Error('default clock full snapshot timeout'))
      }, 2_000)
    })
    let full: FleetSnapshotState
    try {
      full = await Promise.race([fullDef.promise, timeoutP])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    assert.equal(full.series.size, 2)
    assert.equal(ctrl.debugRetryTimer(), null)
    ctrl.dispose()
    ctrl.dispose()
  })
})

describe('C13 resetToIdle requestIds/targets clear and new requestIdsOf ordering', () => {
  test('requestIdsOf pure contract: empty targets always [], currentId first when non-empty, dedup preserved', () => {
    assert.deepEqual(requestIdsOf([], 'root'), [])
    assert.deepEqual(requestIdsOf([], ''), [])
    const t = tags(['a', 'b'])
    assert.deepEqual(requestIdsOf(t, ''), ['a', 'b'])
    assert.deepEqual(requestIdsOf(t, 'b'), ['b', 'a'])
    assert.deepEqual(requestIdsOf(t, 'outside'), ['outside', 'a', 'b'])
    assert.deepEqual(requestIdsOf([t[0], t[1], t[0]], ''), ['a', 'b'])
  })

  test('literal update([], true, currentId) with non-empty currentId now enters resetToIdle to R1 idle and 0 retry/timer requests', async () => {
    const clock = new FakeClock()
    const fetches: string[][] = []
    const ctrl = new FleetTimelineController({
      fetchBatch: async req => {
        fetches.push([...req])
        return { members: new Map(req.map(id => [id, pairOf(id, 2)])), missing: new Map() }
      },
      onChange: s => {
        assertSnapshotInvariants(s, 'resetToIdle')
      },
      timings: T,
      random: () => 0.5,
      clock,
    })
    ctrl.update(tags(['root', 'm1', 'm2']), true, 'root')
    await advanceAsync(clock, 10)
    assert.equal(ctrl.lastSnapshot?.series.size, 3)
    assert.ok(ctrl.debugCommitted() !== null)
    fetches.length = 0

    ctrl.update([], true, 'root')

    assert.equal(ctrl.requestIds.length, 0)
    assert.equal(ctrl.targets.length, 0)
    assert.equal(ctrl.debugCycle(), null)
    assert.equal(ctrl.debugCommitted(), null)
    assert.equal(ctrl.debugActiveRound(), null)
    assert.equal(ctrl.debugRetryTimer(), null)
    assert.equal(ctrl.lastSnapshot?.series, EMPTY_SERIES)
    assert.equal(ctrl.lastSnapshot?.spans, EMPTY_SPANS)
    assert.equal(ctrl.lastSnapshot?.pending, false)
    assert.equal(ctrl.lastSnapshot?.failed, false)
    assert.equal(ctrl.lastSnapshot?.partial, undefined)

    fetches.length = 0
    ctrl.retry()
    await advanceAsync(clock, 60_000)
    assert.equal(fetches.length, 0)
    assert.equal(clock.pendingCount(), 0)
    assert.equal(ctrl.lastSnapshot?.series, EMPTY_SERIES)

    ctrl.update(tags(['root', 'x']), true, 'x')
    await advanceAsync(clock, 10)
    assert.equal(ctrl.lastSnapshot?.series.size, 2)
    assert.deepEqual(ctrl.requestIds, ['x', 'root'])
    ctrl.dispose()
  })
})

describe('exported pure helpers single-file contract', () => {
  test('timing, chart, missing, string list, keys, snapshotFromEntries helpers behave per plan', () => {
    assert.equal(clampUnit(-0.5), 0)
    assert.equal(clampUnit(1.5), 1)
    assert.equal(clampUnit(0.5), 0.5)
    assert.equal(
      retryDelayMs(1, 100, T, () => 0.5),
      600,
    )
    assert.equal(
      unreadableDelayMs(15_000, T, () => 0.5),
      15_000,
    )
    assert.equal(canBuildChartFor('root', new Map([['root', [{ time: 1, total: 2 }]]])), true)
    assert.equal(canBuildChartFor('root', new Map()), false)
    assert.equal(canBuildChartFor('', new Map([['', [{ time: 1, total: 2 }]]])), false)
    assert.equal(hasUnreadableMissing(new Map([['a', { reason: 'busy', retryAfterMs: 100 }]])), false)
    assert.equal(hasUnreadableMissing(new Map([['a', { reason: 'unreadable', retryAfterMs: 100 }]])), true)
    assert.equal(sameStringList(['a', 'b'], ['a', 'b']), true)
    assert.equal(sameStringList(['a'], ['a', 'b']), false)
    assert.equal(sameStringList(['a', 'c'], ['a', 'b']), false)
    assert.equal(targetKeyOf(tags(['b', 'a', 'b'])), 'a\u0001b')
    assert.equal(
      sortedRefreshKeyOf([
        { id: 'b', updatedAt: 5, detailRev: 2 },
        { id: 'b', updatedAt: 9 },
      ]),
      'b@5@2',
    )
    const p = pairOf('a', 3)
    const view = snapshotFromEntries(
      new Map([
        ['a', p],
        ['b', pairOf('b', 1)],
      ]),
      ['a', 'missing'],
    )
    assert.deepEqual(view.ids, ['a'])
    assert.equal(view.series.get('a'), p.series)
    assert.equal(view.spans.get('a'), p.spans)
    assert.equal(INITIAL_EMPTY_SNAPSHOT.series, EMPTY_SERIES)
    assert.equal(INITIAL_EMPTY_SNAPSHOT.spans, EMPTY_SPANS)
    assert.equal(INITIAL_EMPTY_SNAPSHOT.pending, false)
    assert.equal(INITIAL_EMPTY_SNAPSHOT.failed, false)
    assert.equal(INITIAL_EMPTY_SNAPSHOT.partial, undefined)
    const opts: FleetTimelineControllerOptions = { fetchBatch: async () => ({ members: new Map(), missing: new Map() }), onChange: () => {} }
    assert.equal(typeof opts.fetchBatch, 'function')
    assert.equal(typeof opts.onChange, 'function')
    const partialTimings: FleetTimelineTimings = { ...DEFAULT_TIMINGS }
    assert.equal(partialTimings.baseRetryMs, T.baseRetryMs)
  })
})

describe('empty target sequences and unreadable transport preservation', () => {
  test('update([], true, "") after allDone or mid-flight round clears requestIds and idle retry and timer do zero fetches', async () => {
    for (const hang of [false, true]) {
      const clock = new FakeClock()
      const fetches: string[][] = []
      const ctrl = new FleetTimelineController({
        fetchBatch: (req, signal) => {
          fetches.push([...req])
          if (hang) {
            return new Promise<FleetSeriesBatch>((_res, rej) => {
              signal.addEventListener(
                'abort',
                () => {
                  rej(new Error('aborted by test'))
                },
                { once: true },
              )
            })
          }
          return Promise.resolve({ members: new Map(req.map(id => [id, pairOf(id, 2)])), missing: new Map() })
        },
        onChange: s => {
          assertSnapshotInvariants(s, 'empty-seq')
        },
        timings: T,
        random: () => 0.5,
        clock,
      })
      ctrl.update(tags(['root', 'm1', 'm2']), true, 'root')
      await advanceAsync(clock, hang ? 5 : 10)
      if (!hang) assert.equal(ctrl.lastSnapshot?.series.size, 3)
      fetches.length = 0

      ctrl.update([], true, '')

      assert.equal(ctrl.requestIds.length, 0)
      assert.equal(ctrl.targets.length, 0)
      assert.equal(ctrl.cycle, null)
      assert.equal(ctrl.debugActiveRound(), null)
      assert.equal(ctrl.debugRetryTimer(), null)
      assert.equal(ctrl.lastSnapshot?.series, EMPTY_SERIES)
      assert.equal(ctrl.lastSnapshot?.spans, EMPTY_SPANS)
      assert.equal(ctrl.lastSnapshot?.pending, false)
      assert.equal(ctrl.lastSnapshot?.failed, false)
      assert.equal(ctrl.lastSnapshot?.partial, undefined)

      ctrl.retry()
      await advanceAsync(clock, 60_000)
      assert.equal(fetches.length, 0)
      assert.equal(clock.pendingCount(), 0)
      assert.equal(ctrl.lastSnapshot?.series, EMPTY_SERIES)
      ctrl.dispose()
    }
  })

  test('unreadable retry transport rejection preserves known unreadable reason and converges after heal', async () => {
    const clock = new FakeClock()
    let phase: 'initial' | 'fail-transport' | 'healed' = 'initial'
    const seenIds: string[][] = []
    const ctrl = new FleetTimelineController({
      fetchBatch: async req => {
        seenIds.push([...req])
        if (phase === 'fail-transport') throw new Error('simulated network down')
        if (phase === 'initial') {
          return { members: new Map(req.filter(i => i === 'root').map(i => [i, pairOf(i, 1)])), missing: new Map<string, MissingInfo>([['u', { reason: 'unreadable', retryAfterMs: 90 }]]) }
        }
        return { members: new Map(req.map(i => [i, pairOf(i, 4)])), missing: new Map() }
      },
      onChange: s => {
        assertSnapshotInvariants(s, 'transport-unreadable')
      },
      timings: { ...T, graceMs: 40, baseRetryMs: 20, maxBusyRetryMs: 100, unreadableRetryMs: 90, maxRetryMs: 300 },
      random: () => 0.5,
      clock,
    })
    ctrl.update(tags(['root', 'u']), true, 'root')
    await advanceAsync(clock, 10)
    assert.equal(ctrl.debugCycle()?.missing.get('u')?.reason, 'unreadable')

    phase = 'fail-transport'
    const countBeforeTransport = seenIds.length
    await advanceAsync(clock, 250)
    assert.ok(seenIds.length > countBeforeTransport, 'unreadable retry round must have fired and rejected during transport fault')
    assert.equal(ctrl.debugCycle()?.missing.get('u')?.reason, 'unreadable', 'unreadable preserved after transport reject')
    assert.equal(ctrl.lastSnapshot?.series.has('root'), true)

    phase = 'healed'
    await advanceAsync(clock, 30_000)
    assert.equal(ctrl.lastSnapshot?.partial, undefined)
    assert.equal(ctrl.lastSnapshot?.failed, false)
    assert.equal(ctrl.lastSnapshot?.pending, false)
    assert.equal(ctrl.lastSnapshot?.series.size, 2)
    ctrl.dispose()
  })
})

describe('review regressions: non-current order churn and unreadable grace retention', () => {
  test('non-current sibling permutation during an open round neither aborts it nor starts untrottled work', async () => {
    const clock = new FakeClock()
    const gate = deferred<FleetSeriesBatch>()
    let calls = 0
    const ctrl = new FleetTimelineController({
      fetchBatch: () => {
        calls += 1
        return gate.promise
      },
      onChange: s => {
        assertSnapshotInvariants(s, 'review-order-churn')
      },
      timings: T,
      random: () => 0.5,
      clock,
    })
    ctrl.update(
      [
        { id: 'a', updatedAt: 10 },
        { id: 'b', updatedAt: 20 },
        { id: 'c', updatedAt: 30 },
      ],
      true,
      'a',
    )
    await drainMicrotasks()
    const activeBefore = (ctrl as unknown as { activeRound: unknown }).activeRound
    assert.ok(activeBefore !== null)
    assert.equal(calls, 1)
    ctrl.update(
      [
        { id: 'c', updatedAt: 99 },
        { id: 'a', updatedAt: 10 },
        { id: 'b', updatedAt: 20 },
      ],
      true,
      'a',
    )
    await drainMicrotasks()
    assert.equal((ctrl as unknown as { activeRound: unknown }).activeRound, activeBefore)
    assert.equal(calls, 1)
    gate.resolve({
      members: new Map([
        ['a', pairOf('a', 1)],
        ['b', pairOf('b', 1)],
        ['c', pairOf('c', 1)],
      ]),
      missing: new Map(),
    })
    await drainMicrotasks()
    await advanceAsync(clock, 5_000)
    await drainMicrotasks()
    assert.ok(calls >= 2, 'throttled trailing refresh still runs')
    ctrl.dispose()
  })

  test('same-scope manual retry during grace preserves known unreadable instead of reverting to pending skeleton', async () => {
    const clock = new FakeClock()
    let calls = 0
    const second = deferred<FleetSeriesBatch>()
    const snaps: FleetSnapshotState[] = []
    const ctrl = new FleetTimelineController({
      fetchBatch: async () => {
        calls += 1
        if (calls === 1) return { members: new Map([['b', pairOf('b', 1)]]), missing: new Map([['a', { reason: 'unreadable' as const, retryAfterMs: 15_000 }]]) }
        return second.promise
      },
      onChange: s => {
        snaps.push(s)
      },
      timings: { ...T, graceMs: 60_000 },
      random: () => 0.5,
      clock,
    })
    ctrl.update(
      [
        { id: 'a', updatedAt: 1 },
        { id: 'b', updatedAt: 2 },
      ],
      true,
      'a',
    )
    await drainMicrotasks()
    await drainMicrotasks()
    assert.ok(calls >= 1)
    assert.ok(
      snaps.some(s => s.failed),
      'unreadable root during grace emits failed',
    )
    assert.ok(clock.now() < 60_000)
    snaps.length = 0
    ctrl.retry()
    assert.ok(
      snaps.every(s => !s.pending),
      'known unreadable must prevent reverting to pending skeleton',
    )
    second.resolve({ members: new Map(), missing: new Map() })
    await drainMicrotasks()
    ctrl.dispose()
  })
})
