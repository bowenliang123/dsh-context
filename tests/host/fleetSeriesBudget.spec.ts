import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'vitest'
import type { ColdReadGate } from '../../src/host/coldRead'
import { createFleetSeriesHandler, FLEET_SERIES_ROUTE, watchFleetSeriesChannel } from '../../src/host/fleetSeries'
import type { ObserveSession } from '../../src/host/postRoute'
import {
  HIGH_HEAP,
  LOW_HEAP,
  TEST_BOUNDS,
  codedError,
  counterDisposer,
  constantObserve,
  groundTruthSeries,
  installTimerTracker,
  makeCounter,
  makeMockPersistence,
  makeMockScope,
  makePost,
  noStatResult,
  okObservation,
  openTailRawEvents,
  openTailWithClosers,
  passThroughGate,
  readEnvelope,
  realColdReadGate,
  rejectingObserve,
  sessionsWithLive,
  sleep,
  validEvents,
  withDispose,
  type MockScopeBundle,
} from './helpers/fleetSeries'

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn()
})

function trackScope(scope: MockScopeBundle): MockScopeBundle {
  cleanups.push(() => {
    scope.disposeAll()
  })
  return scope
}

function trackTimers(): { pending(): number; restore(): void } {
  const tracker = installTimerTracker()
  cleanups.push(() => {
    tracker.restore()
  })
  return tracker
}

function trackUnhandled(): { errors: unknown[]; stop(): void } {
  const errors: unknown[] = []
  let stopped = false
  const onUnhandled = (err: unknown): void => {
    errors.push(err)
  }
  process.on('unhandledRejection', onUnhandled)
  const stop = (): void => {
    if (stopped) return
    stopped = true
    process.off('unhandledRejection', onUnhandled)
  }
  cleanups.push(stop)
  return { errors, stop }
}

function rejectingRun(error: unknown): ColdReadGate['run'] {
  return () => Promise.reject(error)
}

function fixedRev(rev: string): () => { revision: string } {
  return () => ({ revision: rev })
}

describe('fleetSeries Policy B budget and lifecycle', () => {
  test('budget expiry detaches slow fold and skips queued shells before readCut, then caches slow once', async () => {
    const unhandled = trackUnhandled()
    const timers = trackTimers()
    const scope = trackScope(makeMockScope({ sessions: sessionsWithLive([]) }))
    const observedIds: string[] = []
    const disposed = makeCounter()
    let obsReturned = 0
    const mp = makeMockPersistence({ identity: 'P-BUD', revisionFor: (id: string) => ({ revision: `REV-${id}` }) })
    scope.services.set('sessionPersistence', mp.persistence)

    const ids = ['slow', 'late1', 'late2']
    const observe: ObserveSession = async id => {
      observedIds.push(id)
      await sleep(id === 'slow' ? 220 : 3)
      obsReturned++
      return { ...okObservation(`REV-${id}`), [Symbol.dispose]: counterDisposer(disposed) }
    }
    const gate = realColdReadGate({ maxConcurrent: 1 })
    const handler = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, { coldReads: gate, observe, batchBudgetMs: 60 })

    const t0 = performance.now()
    const res = await handler(makePost({ ids }))
    const budgetWallMs = performance.now() - t0
    const cloneRes = res.clone()
    const env1 = await readEnvelope(res)
    assert.ok(budgetWallMs < 200, `budget wall ${budgetWallMs}`)
    assert.equal(env1.ok, true)
    assert.equal(env1.value.missing.slow?.reason, 'busy')
    assert.deepEqual(observedIds, ['slow'])
    assert.equal(mp.stats.statCalls, 0)

    await sleep(400)
    const bodyAfterDrain: unknown = await cloneRes.json()
    assert.deepEqual(bodyAfterDrain, { ok: true, value: env1.value, unchanged: false })
    assert.deepEqual(observedIds, ['slow'])
    assert.equal(obsReturned, 1)
    assert.equal(disposed.value(), 1)

    const res2 = await readEnvelope(await handler(makePost({ ids: ['slow'] })))
    assert.ok(res2.value.members.slow !== undefined)
    assert.equal(observedIds.filter(id => id === 'slow').length, 1)

    assert.equal(unhandled.errors.length, 0)
    scope.disposeAll()
    assert.equal(timers.pending(), 0)
    timers.restore()
    unhandled.stop()
  })

  test('external request.signal mid-abort settles loadMember promptly, releases leases and clears budget timer', async () => {
    const unhandled = trackUnhandled()
    const timers = trackTimers()
    const scope = trackScope(makeMockScope({ sessions: sessionsWithLive([]) }))
    scope.services.set('sessionPersistence', { identity: 'P-EXT' })
    let obsDone = 0
    let obsReturned = 0
    const disposed = makeCounter()
    const ids = Array.from({ length: 20 }, (_, i) => `q${i}`)
    const observe: ObserveSession = async id => {
      await sleep(id === 'q0' ? 120 : 5)
      obsDone++
      obsReturned++
      return { ...okObservation(`R-${id}`), [Symbol.dispose]: counterDisposer(disposed) }
    }
    const handler = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, { coldReads: realColdReadGate({ maxConcurrent: 1 }), observe, batchBudgetMs: 5_000 })

    const ac = new AbortController()
    const pending = handler(makePost({ ids }, ac.signal))
    await sleep(35)
    const tAbort = performance.now()
    ac.abort()
    const res = await pending
    const dtAfterAbortMs = performance.now() - tAbort

    const env = await readEnvelope(res)
    assert.equal(env.ok, true)
    const mKeys = Object.keys(env.value.members)
    const missKeys = Object.keys(env.value.missing)
    assert.equal(mKeys.length + missKeys.length, ids.length)
    assert.equal(new Set([...mKeys, ...missKeys]).size, ids.length)
    assert.ok(dtAfterAbortMs < 150, `abort settle ms ${dtAfterAbortMs}`)

    await sleep(250)
    assert.equal(disposed.value(), obsDone)
    assert.equal(obsReturned, obsDone)
    assert.equal(unhandled.errors.length, 0)
    scope.disposeAll()
    assert.equal(timers.pending(), 0)
    timers.restore()
    unhandled.stop()
  })

  test('pre-aborted request.signal settles all missing busy immediately with zero observe calls', async () => {
    const scope = trackScope(makeMockScope({ sessions: sessionsWithLive([]) }))
    scope.services.set('sessionPersistence', { identity: 'P-PRE' })
    const timers = trackTimers()
    const ac = new AbortController()
    ac.abort()
    const obs = makeCounter()
    const handler = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, {
      coldReads: realColdReadGate(),
      observe: async (id: string) => {
        obs.inc()
        return okObservation(`R-${id}`)
      },
      batchBudgetMs: 2_000,
    })
    const res = await readEnvelope(await handler(makePost({ ids: ['a', 'b', 'c'] }, ac.signal)))
    assert.equal(res.ok, true)
    assert.deepEqual(Object.keys(res.value.members), [])
    assert.equal(Object.keys(res.value.missing).length, 3)
    for (const m of Object.values(res.value.missing)) {
      assert.equal(m.reason, 'busy')
      assert.equal(m.retryAfterMs, 400)
    }
    assert.equal(obs.value(), 0)
    scope.disposeAll()
    assert.equal(timers.pending(), 0)
  })

  test('allDone wins race before budget and clearTimeout prevents late budget effects', async () => {
    const timers = trackTimers()
    const scope = trackScope(makeMockScope({ sessions: sessionsWithLive([]) }))
    scope.services.set('sessionPersistence', { identity: 'P-ALL' })
    const obsCalls = makeCounter()
    const handler = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, {
      coldReads: realColdReadGate(),
      observe: async (id: string) => {
        obsCalls.inc()
        await sleep(2)
        return okObservation(`R-${id}`)
      },
      batchBudgetMs: 250,
    })
    const t0 = performance.now()
    const res = await readEnvelope(await handler(makePost({ ids: ['a', 'b', 'c'] })))
    assert.ok(performance.now() - t0 < 200)
    assert.equal(Object.keys(res.value.members).length, 3)
    await sleep(320)
    assert.equal(obsCalls.value(), 3)
    scope.disposeAll()
    assert.equal(timers.pending(), 0)
  })

  test('idle sweep clears cached entry after idleMs and scope dispose cancels pending sweep timer', async () => {
    const timers = trackTimers()
    const mp = makeMockPersistence({ identity: 'P-IDLE', revisionFor: fixedRev('REV-idle') })
    const scope = trackScope(makeMockScope({ sessionPersistence: mp.persistence, sessions: sessionsWithLive([]) }))
    const obs = makeCounter()
    const handler = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, {
      coldReads: passThroughGate(),
      observe: async () => {
        obs.inc()
        return okObservation('REV-idle')
      },
      idleSweepMs: 40,
    })
    await handler(makePost({ ids: ['sw'] }))
    await handler(makePost({ ids: ['sw'] }))
    assert.equal(obs.value(), 1)
    assert.equal(mp.stats.statCalls, 1)

    await sleep(120)
    const afterSweep = await readEnvelope(await handler(makePost({ ids: ['sw'] })))
    assert.ok(afterSweep.value.members.sw !== undefined)
    assert.equal(obs.value(), 2)
    assert.equal(mp.stats.statCalls, 1)

    assert.equal(timers.pending(), 1)
    scope.disposeAll()
    assert.equal(timers.pending(), 0)
    await sleep(60)
    assert.equal(timers.pending(), 0)
  })

  test('heap high water during fold returns ok false busy 800 without caching and releases lease', async () => {
    let heapHigh = true
    const scope = trackScope(makeMockScope({ sessionPersistence: { identity: 'PH' }, sessions: sessionsWithLive([]) }))
    const obs = makeCounter()
    const disposed = makeCounter()
    const handler = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, {
      coldReads: realColdReadGate(),
      observe: async () => {
        obs.inc()
        return withDispose(okObservation('HH', 40), counterDisposer(disposed))
      },
      heapReading: () => (heapHigh ? HIGH_HEAP : LOW_HEAP),
    })
    const r1 = await readEnvelope(await handler(makePost({ ids: ['hm'] })))
    assert.equal(r1.value.missing.hm?.reason, 'busy')
    assert.equal(r1.value.missing.hm?.retryAfterMs, 800)
    assert.equal(r1.value.members.hm, undefined)
    assert.equal(disposed.value(), 1)

    heapHigh = false
    const r2 = await readEnvelope(await handler(makePost({ ids: ['hm'] })))
    assert.ok(r2.value.members.hm !== undefined)
    assert.equal(obs.value(), 2)
    assert.equal(disposed.value(), 2)
  })

  test('watchFleetSeriesChannel works with undefined observeFn via sessionQuery service on real route', async () => {
    const mp = makeMockPersistence()
    const scope = trackScope(makeMockScope({ sessionPersistence: mp.persistence, sessions: sessionsWithLive([]) }))
    const query = {
      async observeSession(id: string): Promise<unknown> {
        return okObservation(`Q-${id}`, 30)
      },
    }
    scope.services.set('sessionQuery', query)
    watchFleetSeriesChannel(scope.ctx, TEST_BOUNDS, { coldReads: realColdReadGate({ maxConcurrent: 2 }) })
    const route = scope.routes.get(FLEET_SERIES_ROUTE)
    assert.ok(route !== undefined)
    const res = await readEnvelope(await route(makePost({ ids: ['r1', 'r2'] })))
    assert.equal(res.ok, true)
    assert.equal(Object.keys(res.value.members).length, 2)
    assert.equal(Object.keys(res.value.missing).length, 0)
  })
})

describe('fleetSeries rescue and lease lifecycle', () => {
  test('non-corrupt observe error, unsupported cause, live corrupt and missing openFn skip rescue appropriately', async () => {
    const mpWithOpen = makeMockPersistence({ identity: 'PN', openRawEvents: () => validEvents(40) })
    const scope = trackScope(makeMockScope({ sessionPersistence: mpWithOpen.persistence, sessions: sessionsWithLive([]) }))

    const h1 = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, { coldReads: passThroughGate(), observe: rejectingObserve(codedError('SESSION_QUERY_PERSISTENCE_FAILED', 'io')) })
    const r1 = await readEnvelope(await h1(makePost({ ids: ['e1'] })))
    assert.equal(r1.value.missing.e1?.retryAfterMs, 400)
    assert.equal(mpWithOpen.stats.openCalls, 0)

    const h2 = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, {
      coldReads: passThroughGate(),
      observe: rejectingObserve(Object.assign(new Error('u'), { code: 'SESSION_QUERY_PERSISTENCE_FAILED', cause: { name: 'SessionFormatUnsupported' } })),
    })
    const r2 = await readEnvelope(await h2(makePost({ ids: ['e2'] })))
    assert.equal(r2.value.missing.e2?.reason, 'unreadable')
    assert.equal(r2.value.missing.e2?.retryAfterMs, 15_000)

    const liveMp = makeMockPersistence({ identity: 'PL2', openRawEvents: () => validEvents(40) })
    const scopeLive = trackScope(makeMockScope({ sessionPersistence: liveMp.persistence, sessions: sessionsWithLive(['lc']) }))
    const h3 = createFleetSeriesHandler(scopeLive.ctx, TEST_BOUNDS, { coldReads: realColdReadGate(), observe: rejectingObserve(codedError('SESSION_QUERY_CORRUPT_SESSION')) })
    const r3 = await readEnvelope(await h3(makePost({ ids: ['lc'] })))
    assert.equal(r3.value.missing.lc?.reason, 'unreadable')
    assert.equal(r3.value.missing.lc?.retryAfterMs, 15_000)
    assert.equal(liveMp.stats.openCalls, 0)

    const noOpenMp = makeMockPersistence({ identity: 'PNO', includeOpen: false })
    const scopeNoOpen = trackScope(makeMockScope({ sessionPersistence: noOpenMp.persistence, sessions: sessionsWithLive([]) }))
    const h4 = createFleetSeriesHandler(scopeNoOpen.ctx, TEST_BOUNDS, { coldReads: realColdReadGate(), observe: rejectingObserve(codedError('SESSION_QUERY_CORRUPT_SESSION')) })
    const r4 = await readEnvelope(await h4(makePost({ ids: ['noopen'] })))
    assert.equal(r4.value.missing.noopen?.reason, 'unreadable')
    assert.equal(r4.value.missing.noopen?.retryAfterMs, 15_000)
    assert.equal(noOpenMp.stats.openCalls, 0)

    const plainErrMp = makeMockPersistence({ identity: 'PPLAIN' })
    const scopePlain = trackScope(makeMockScope({ sessionPersistence: plainErrMp.persistence, sessions: sessionsWithLive([]) }))
    const h5 = createFleetSeriesHandler(scopePlain.ctx, TEST_BOUNDS, { coldReads: passThroughGate(), observe: rejectingObserve(new Error('plain observe rejection')) })
    const r5 = await readEnvelope(await h5(makePost({ ids: ['plain'] })))
    assert.equal(r5.value.missing.plain?.reason, 'busy')
    assert.equal(r5.value.missing.plain?.retryAfterMs, 400)
  })

  test('observe rejection after jobSignal abort does not enter rescue even with CORRUPT code', async () => {
    const mp = makeMockPersistence({ identity: 'POA' })
    const scope = trackScope(makeMockScope({ sessionPersistence: mp.persistence, sessions: sessionsWithLive([]) }))
    const ac = new AbortController()
    const observe: ObserveSession = async () => {
      ac.abort()
      throw codedError('SESSION_QUERY_CORRUPT_SESSION')
    }
    const hOa = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, { coldReads: realColdReadGate(), observe })
    await sleep(5)
    const r = await readEnvelope(await hOa(makePost({ ids: ['oa'] }, ac.signal)))
    assert.equal(r.ok, true)
    assert.equal(r.value.missing.oa?.reason, 'busy')
    assert.equal(mp.stats.openCalls, 0)
  })

  test('rescue without image-offload matches raw plus closers ground truth, caches under pre-open stat key and precheck hits on second call', async () => {
    const rawId = 'session-image-offload-sim'
    const rawEvents = openTailRawEvents()
    const expected = await groundTruthSeries(openTailWithClosers())
    assert.ok(openTailWithClosers().length - rawEvents.length >= 2)
    assert.ok(expected.s.length > 0)
    assert.ok(expected.a.length > 0)

    const mp = makeMockPersistence({ identity: 'P-IMG', revisionFor: fixedRev('RAW-REV'), openRawEvents: () => openTailRawEvents() })
    const scope = trackScope(makeMockScope({ sessionPersistence: mp.persistence, sessions: sessionsWithLive([]) }))
    const obsCalls = makeCounter()
    const observe: ObserveSession = async () => {
      obsCalls.inc()
      throw codedError('SESSION_QUERY_CORRUPT_SESSION')
    }

    watchFleetSeriesChannel(scope.ctx, TEST_BOUNDS, { coldReads: realColdReadGate(), observe, batchBudgetMs: 5_000 })
    const route = scope.routes.get(FLEET_SERIES_ROUTE)
    assert.ok(route !== undefined)

    const r1 = await readEnvelope(await route(makePost({ ids: [rawId] })))
    assert.deepEqual(Object.keys(r1.value.missing), [])
    assert.ok(r1.value.members[rawId] !== undefined)
    assert.deepEqual(r1.value.members[rawId], expected)
    assert.equal(mp.stats.openCalls, 1)
    assert.equal(mp.stats.closeCalls, 1)
    assert.equal(obsCalls.value(), 1)

    const r2 = await readEnvelope(await route(makePost({ ids: [rawId] })))
    assert.deepEqual(r2.value.members[rawId], expected)
    assert.equal(obsCalls.value(), 1)
    assert.equal(mp.stats.openCalls, 1)
    assert.equal(mp.stats.closeCalls, 1)
  })

  test('rescue preStatRevision branch skips inner stat, writes under precheck revision and third call precheck hits', async () => {
    let statRev = 'IGNORED-ON-FIRST'
    let obsCalls = 0
    const mp = makeMockPersistence({ identity: 'PRE-REV', revisionFor: () => ({ revision: statRev }), openRawEvents: () => validEvents(40) })
    const scope = trackScope(makeMockScope({ sessionPersistence: mp.persistence, sessions: sessionsWithLive([]) }))
    const h = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, {
      coldReads: passThroughGate(),
      observe: async () => {
        obsCalls++
        if (obsCalls === 1) return okObservation('OLD-CACHED-REV', 40)
        throw codedError('SESSION_QUERY_CORRUPT_SESSION')
      },
    })

    await h(makePost({ ids: ['pres'] }))
    assert.equal(obsCalls, 1)
    statRev = 'PRE-NEW'
    const statBefore = mp.stats.statCalls
    const r2 = await readEnvelope(await h(makePost({ ids: ['pres'] })))
    assert.ok(r2.value.members.pres !== undefined)
    assert.equal(obsCalls, 2)
    assert.equal(mp.stats.statCalls - statBefore, 1)
    assert.equal(mp.stats.openCalls, 1)

    const r3 = await readEnvelope(await h(makePost({ ids: ['pres'] })))
    assert.deepEqual(r3.value.members.pres, r2.value.members.pres)
    assert.equal(obsCalls, 2)
    assert.equal(mp.stats.openCalls, 1)
  })

  test('persistence registered after handler creation is resolved per read for stat precheck and rescue', async () => {
    const rawId = 'late-persistence-session'
    const expected = await groundTruthSeries(openTailWithClosers())
    const mp = makeMockPersistence({ identity: 'P-LATE', revisionFor: fixedRev('LATE-REV'), openRawEvents: () => openTailRawEvents() })
    const scope = trackScope(makeMockScope({ sessions: sessionsWithLive([]) }))
    const obsCalls = makeCounter()
    const handler = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, {
      coldReads: passThroughGate(),
      batchBudgetMs: 5_000,
      observe: async () => {
        obsCalls.inc()
        throw codedError('SESSION_QUERY_CORRUPT_SESSION')
      },
    })

    const beforeReady = await readEnvelope(await handler(makePost({ ids: [rawId] })))
    assert.equal(beforeReady.value.members[rawId], undefined)
    assert.equal(beforeReady.value.missing[rawId]?.reason, 'unreadable')
    assert.equal(mp.stats.openCalls, 0)

    scope.services.set('sessionPersistence', mp.persistence)
    const r1 = await readEnvelope(await handler(makePost({ ids: [rawId] })))
    assert.deepEqual(Object.keys(r1.value.missing), [])
    assert.deepEqual(r1.value.members[rawId], expected)
    assert.equal(mp.stats.openCalls, 1)

    const r2 = await readEnvelope(await handler(makePost({ ids: [rawId] })))
    assert.deepEqual(r2.value.members[rawId], expected)
    assert.equal(obsCalls.value(), 2, 'the second call hits the precheck stat cache without re-observing')
    assert.equal(mp.stats.openCalls, 1)
  })

  test('rescue stays uncached when inner stat fails or empty, statFn missing, or maxBytes tiny', async () => {
    const behaviors = ['throw', 'undef', 'empty', 'zero-rev', 'no-stat-fn'] as const
    for (const statBehavior of behaviors) {
      const mp = makeMockPersistence({
        identity: `PRU-${statBehavior}`,
        includeStat: statBehavior !== 'no-stat-fn',
        revisionFor: (): unknown => {
          if (statBehavior === 'throw') throw new Error('pre stat fail')
          if (statBehavior === 'undef') return noStatResult()
          if (statBehavior === 'zero-rev') return { revision: 0 }
          return { revision: '' }
        },
      })
      const scope = trackScope(makeMockScope({ sessionPersistence: mp.persistence, sessions: sessionsWithLive([]) }))
      const h = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, { coldReads: passThroughGate(), observe: rejectingObserve(codedError('SESSION_QUERY_CORRUPT_SESSION')) })
      const r1 = await readEnvelope(await h(makePost({ ids: ['ru'] })))
      assert.ok(r1.value.members.ru !== undefined, statBehavior)
      const r2 = await readEnvelope(await h(makePost({ ids: ['ru'] })))
      assert.deepEqual(r2.value.members.ru, r1.value.members.ru, statBehavior)
      assert.equal(mp.stats.openCalls, 2, statBehavior)
      assert.equal(mp.stats.closeCalls, 2, statBehavior)
    }

    const pTiny = makeMockPersistence({ identity: 'PRT', revisionFor: fixedRev('RT') })
    const sTiny = trackScope(makeMockScope({ sessionPersistence: pTiny.persistence, sessions: sessionsWithLive([]) }))
    const hTiny = createFleetSeriesHandler(sTiny.ctx, TEST_BOUNDS, { coldReads: passThroughGate(), observe: rejectingObserve(codedError('SESSION_QUERY_CORRUPT_SESSION')), maxBytes: 10 })
    const rt = await readEnvelope(await hTiny(makePost({ ids: ['rtiny'] })))
    assert.ok(rt.value.members.rtiny !== undefined)
    await hTiny(makePost({ ids: ['rtiny'] }))
    assert.equal(pTiny.stats.openCalls, 2)
  })

  test('rescue open throw, read throw, non-array raw and invalid handle never cache or leak handles and keep original error', async () => {
    const modes = ['open-throw', 'read-throw', 'bad-raw', 'bad-handle'] as const
    for (const openMode of modes) {
      const mp = makeMockPersistence({
        identity: `PRF-${openMode}`,
        revisionFor: fixedRev('X'),
        openError: openMode === 'open-throw' ? new Error('open failed') : undefined,
        readError: openMode === 'read-throw' ? new Error('read failed') : undefined,
        openRawEvents: () => (openMode === 'bad-raw' ? 'not-array' : validEvents(40)),
        invalidHandle: openMode === 'bad-handle',
      })
      const scope = trackScope(makeMockScope({ sessionPersistence: mp.persistence, sessions: sessionsWithLive([]) }))
      const h = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, { coldReads: realColdReadGate(), observe: rejectingObserve(codedError('SESSION_QUERY_CORRUPT_SESSION', 'orig-corrupt')) })
      const r = await readEnvelope(await h(makePost({ ids: ['rf'] })))
      assert.equal(r.value.missing.rf?.reason, 'unreadable', openMode)
      assert.equal(r.value.missing.rf?.retryAfterMs, 15_000, openMode)
      assert.equal(Object.hasOwn(r.value.members, 'rf'), false)
      assert.equal(mp.stats.openCalls, 1, openMode)
      assert.equal(mp.stats.closeCalls, openMode === 'open-throw' || openMode === 'bad-handle' ? 0 : 1, openMode)

      const retry = await readEnvelope(await h(makePost({ ids: ['rf'] })))
      assert.equal(retry.value.missing.rf?.reason, 'unreadable')
      assert.equal(mp.stats.openCalls, 2, openMode)
    }
  })

  test('rescue heap cut returns busy 800 without caching and later low heap rescue succeeds', async () => {
    let heapHigh = true
    const mp = makeMockPersistence({ identity: 'PRH', revisionFor: fixedRev('RH'), openRawEvents: () => validEvents(40) })
    const scope = trackScope(makeMockScope({ sessionPersistence: mp.persistence, sessions: sessionsWithLive([]) }))
    const handler = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, {
      coldReads: realColdReadGate(),
      observe: rejectingObserve(codedError('SESSION_QUERY_CORRUPT_SESSION')),
      heapReading: () => (heapHigh ? HIGH_HEAP : LOW_HEAP),
    })
    const r = await readEnvelope(await handler(makePost({ ids: ['rh'] })))
    assert.equal(r.value.missing.rh?.retryAfterMs, 800)
    assert.equal(mp.stats.openCalls, 1)
    assert.equal(mp.stats.closeCalls, 1)

    heapHigh = false
    const r2 = await readEnvelope(await handler(makePost({ ids: ['rh'] })))
    assert.ok(r2.value.members.rh !== undefined)
    assert.equal(mp.stats.openCalls, 2)
  })

  test('rescue abort during inner stat skips open, abort during raw read still closes handle', async () => {
    const ac = new AbortController()
    const sAbMp = makeMockPersistence({
      identity: 'PRA',
      onStat: () => {
        ac.abort()
      },
      revisionFor: fixedRev('RA'),
    })
    const sAb = trackScope(makeMockScope({ sessionPersistence: sAbMp.persistence, sessions: sessionsWithLive([]) }))
    const hAb = createFleetSeriesHandler(sAb.ctx, TEST_BOUNDS, { coldReads: realColdReadGate(), observe: rejectingObserve(codedError('SESSION_QUERY_CORRUPT_SESSION')) })
    const ra = await readEnvelope(await hAb(makePost({ ids: ['ra'] }, ac.signal)))
    assert.equal(ra.ok, true)
    assert.equal(sAbMp.stats.openCalls, 0)
    assert.equal(ra.value.missing.ra?.reason, 'busy')

    const ac2 = new AbortController()
    const sAb2Mp = makeMockPersistence({
      identity: 'PRA2',
      revisionFor: fixedRev('RB'),
      onRead: () => {
        ac2.abort()
      },
    })
    const sAb2 = trackScope(makeMockScope({ sessionPersistence: sAb2Mp.persistence, sessions: sessionsWithLive([]) }))
    const hAb2 = createFleetSeriesHandler(sAb2.ctx, TEST_BOUNDS, { coldReads: realColdReadGate(), observe: rejectingObserve(codedError('SESSION_QUERY_CORRUPT_SESSION')) })
    const r2 = await readEnvelope(await hAb2(makePost({ ids: ['ra2'] }, ac2.signal)))
    assert.equal(r2.ok, true)
    assert.equal(sAb2Mp.stats.openCalls, 1)
    assert.equal(sAb2Mp.stats.closeCalls, 1)
    assert.equal(r2.value.missing.ra2?.reason, 'busy')
  })

  test('readCut releases lease when jobSignal aborts after observation resolves', async () => {
    const scope = trackScope(makeMockScope({ sessionPersistence: { identity: 'PLZ' }, sessions: sessionsWithLive([]) }))
    const ac = new AbortController()
    const disposed = makeCounter()
    const observe: ObserveSession = async id => {
      await sleep(60)
      return { source: 'prepared', revision: `LA-${id}`, events: lazyEventsBase(), [Symbol.dispose]: counterDisposer(disposed) }
    }
    const h = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, { coldReads: realColdReadGate(), observe })
    const pending = h(makePost({ ids: ['lz'] }, ac.signal))
    await sleep(10)
    ac.abort()
    const r = await readEnvelope(await pending)
    assert.equal(r.ok, true)
    await sleep(100)
    assert.equal(disposed.value(), 1)
  })

  test('loadMember catch handles rejecting gate.run with unreadable and busy errors', async () => {
    const scope = trackScope(makeMockScope({ sessionPersistence: { identity: 'PLM' }, sessions: sessionsWithLive([]) }))
    const hUnreadable = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, {
      coldReads: passThroughGate(rejectingRun(codedError('SESSION_QUERY_SOURCE_CONFLICT', 'gate boom'))),
      observe: constantObserve(okObservation('X')),
    })
    const r = await readEnvelope(await hUnreadable(makePost({ ids: ['gm'] })))
    assert.equal(r.value.missing.gm?.reason, 'unreadable')
    assert.equal(r.value.missing.gm?.retryAfterMs, 15_000)

    const hBusy = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, { coldReads: passThroughGate(rejectingRun(new Error('plain gate failure'))), observe: constantObserve(okObservation('Y')) })
    const r2 = await readEnvelope(await hBusy(makePost({ ids: ['gm2'] })))
    assert.equal(r2.value.missing.gm2?.reason, 'busy')
    assert.equal(r2.value.missing.gm2?.retryAfterMs, 400)
  })
})

function lazyEventsBase(): Record<string, unknown>[] {
  return validEvents(40)
}
