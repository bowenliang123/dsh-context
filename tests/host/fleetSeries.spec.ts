import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'vitest'
import type { ColdRunResult } from '../../src/host/coldRead'
import {
  BUSY_RETRY_AFTER_MS,
  COMPACT_MAX_AGE_MS,
  FLEET_SERIES_ROUTE,
  HEAP_RETRY_AFTER_MS,
  IDS_MAX,
  MAX_BYTES,
  MAX_ENTRIES,
  RUN_TIMEOUT_MS,
  RUN_WAIT_TIMEOUT_MS,
  UNREADABLE_RETRY_AFTER_MS,
  acceptCold,
  acceptLive,
  abortedOf,
  buildBatchValue,
  busyMissing,
  bytesOfCompact,
  canCacheCompact,
  createFleetSeriesHandler,
  hasUnsupportedCause,
  isLiveSession,
  isUnreadableError,
  memberOutcome,
  mergeIntervals,
  missingForError,
  missingOutcome,
  outcomeFromRun,
  parseIdsOf,
  projectSeriesAndSpans,
  unreadableMissing,
  watchFleetSeriesChannel,
  type CompactEntry,
  type ReadCutResult,
} from '../../src/host/fleetSeries'
import {
  TEST_BOUNDS,
  constantObserve,
  counterDisposer,
  groundTruthSeries,
  fixedNow,
  lazyEventsObservation,
  makeCounter,
  makeMockPersistence,
  makeMockScope,
  makePost,
  makeRawPost,
  okObservation,
  noopDispose,
  noStatResult,
  passThroughGate,
  readEnvelope,
  realColdReadGate,
  sessionsWithLive,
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

function entryCold(revision = 'R1', expiresAt = 1000): CompactEntry {
  return { kind: 'cold', persistence: 'P', revision, expiresAt, s: [[1, 2]], a: [[0, 1]] }
}

function entryLive(cursor = 5, expiresAt = 1000): CompactEntry {
  return { kind: 'live', persistence: 'P', cursor, expiresAt, s: [[1, 2]], a: [[0, 1]] }
}

describe('fleetSeries pure helpers', () => {
  test('exports stable constants matching contract', () => {
    assert.equal(IDS_MAX, 64)
    assert.equal(MAX_ENTRIES, 256)
    assert.equal(MAX_BYTES, 32 * 1024 * 1024)
    assert.equal(COMPACT_MAX_AGE_MS, 300_000)
    assert.equal(BUSY_RETRY_AFTER_MS, 400)
    assert.equal(HEAP_RETRY_AFTER_MS, 800)
    assert.equal(UNREADABLE_RETRY_AFTER_MS, 15_000)
    assert.equal(RUN_WAIT_TIMEOUT_MS, 20_000)
    assert.equal(RUN_TIMEOUT_MS, 25_000)
    assert.equal(FLEET_SERIES_ROUTE, '/api/dsh-context/fleet-series')
  })

  test('bytes, bounds and interval merging', () => {
    assert.equal(bytesOfCompact({ s: [], a: [] }), 512)
    assert.equal(bytesOfCompact({ s: [1, 2], a: [3] }), Math.ceil((2 * 64 + 80) * 1.25) + 512)
    assert.equal(canCacheCompact(100, 100), true)
    assert.equal(canCacheCompact(101, 100), false)
    assert.equal(canCacheCompact(99, 100), true)
    assert.deepEqual(mergeIntervals([]), [])
    assert.deepEqual(
      mergeIntervals([
        { start: NaN, end: 5 },
        { start: 1, end: Infinity },
        { start: 4, end: 4 },
        { start: 8, end: 2 },
      ]),
      [],
    )
    const merged = mergeIntervals([
      { start: 20, end: 25 },
      { start: 0, end: 10 },
      { start: 5, end: 15 },
      { start: 15, end: 18 },
      { start: 24, end: 28 },
      { start: 2, end: 8 },
      { start: 6, end: 7 },
    ])
    assert.deepEqual(merged, [
      [0, 18],
      [20, 28],
    ])

    const proj = projectSeriesAndSpans({
      requests: [
        { time: 10, total: 5 },
        { time: NaN, total: 5 },
        { time: 20, total: Infinity },
        { time: 30, total: 8 },
      ],
      spans: [
        { start: 1, end: 4 },
        { start: 2, end: 6 },
      ],
    })
    assert.deepEqual(proj.s, [
      [10, 5],
      [30, 8],
    ])
    assert.deepEqual(proj.a, [[1, 6]])
  })

  test('acceptCold and acceptLive cover all four subconditions', () => {
    const cold = entryCold('R1', 2000)
    const live = entryLive(5, 2000)
    assert.equal(acceptCold(cold, 'P', 'R1', 100), true)
    assert.equal(acceptCold(live, 'P', 'R1', 100), false)
    assert.equal(acceptCold(entryCold('R1', 50), 'P', 'R1', 100), false)
    assert.equal(acceptCold(cold, 'OTHER', 'R1', 100), false)
    assert.equal(acceptCold(cold, 'P', 'R2', 100), false)

    assert.equal(acceptLive(live, 'P', 5, 100), true)
    assert.equal(acceptLive(cold, 'P', 5, 100), false)
    assert.equal(acceptLive(entryLive(5, 50), 'P', 5, 100), false)
    assert.equal(acceptLive(live, 'OTHER', 5, 100), false)
    assert.equal(acceptLive(live, 'P', 6, 100), false)
  })

  test('parseIdsOf filters and slices cleanly', () => {
    assert.equal(parseIdsOf(null), null)
    assert.equal(parseIdsOf('str'), null)
    assert.equal(parseIdsOf({ ids: 'not-array' }), null)
    assert.deepEqual(parseIdsOf({ ids: [] }), [])
    assert.deepEqual(parseIdsOf({ ids: ['a', '', 42, null, 'a', '__proto__', 'constructor', 'b', 'a'] }), ['a', '__proto__', 'constructor', 'b'])
    const many = Array.from({ length: IDS_MAX + 5 }, (_, i) => `id-${i}`)
    const out = parseIdsOf({ ids: many })
    assert.equal(out?.length, IDS_MAX)
  })

  test('isLiveSession and abortedOf cover branches', () => {
    assert.equal(isLiveSession(undefined, 'a'), false)
    assert.equal(isLiveSession({}, 'a'), false)
    assert.equal(isLiveSession(sessionsWithLive([]), 'a'), false)
    assert.equal(isLiveSession(sessionsWithLive(['b']), 'b'), true)
    assert.equal(
      isLiveSession(
        {
          get: () => {
            throw new Error('store down')
          },
        },
        'a',
      ),
      true,
    )
    const ac = new AbortController()
    assert.equal(abortedOf(ac.signal), false)
    ac.abort()
    assert.equal(abortedOf(ac.signal), true)
  })

  test('error classification helpers cover code set, cause chain depth, cycles and evil getters', () => {
    for (const code of ['SESSION_QUERY_SESSION_NOT_FOUND', 'SESSION_QUERY_CORRUPT_SESSION', 'SESSION_QUERY_SOURCE_CONFLICT']) {
      assert.equal(isUnreadableError({ code }), true)
      assert.equal(missingForError({ code }).reason, 'unreadable')
    }
    assert.equal(isUnreadableError(new Error('plain')), false)
    assert.equal(missingForError(new Error('plain')).retryAfterMs, 400)
    assert.equal(isUnreadableError(null), false)
    assert.equal(isUnreadableError({ code: 'OTHER' }), false)
    assert.equal(isUnreadableError({ code: 123 }), false)

    assert.equal(hasUnsupportedCause(null), false)
    assert.equal(hasUnsupportedCause('not-object'), false)
    assert.equal(isUnreadableError(Object.assign(new Error('u'), { name: 'SessionFormatUnsupportedError' })), true)

    let n4: unknown = { name: 'SessionFormatUnsupportedAt4' }
    for (let i = 0; i < 4; i++) n4 = { name: 'Outer', cause: n4 }
    assert.equal(hasUnsupportedCause(n4), true)
    let n6: unknown = { name: 'SessionFormatUnsupportedAt6' }
    for (let i = 0; i < 6; i++) n6 = { name: 'Outer', cause: n6 }
    assert.equal(hasUnsupportedCause(n6), false)

    const cyclic: { name: string; cause?: unknown } = { name: 'Loop' }
    cyclic.cause = cyclic
    assert.equal(hasUnsupportedCause(cyclic), false)

    const evilName = {
      get name(): unknown {
        throw new Error('name getter exploded')
      },
    }
    assert.equal(hasUnsupportedCause(evilName), false)
    const evilCause = {
      get cause(): unknown {
        throw new Error('cause getter exploded')
      },
    }
    assert.equal(hasUnsupportedCause(evilCause), false)
  })

  test('outcomeFromRun and builders cover all mapping branches', () => {
    const e = entryCold()
    assert.deepEqual(memberOutcome('x', e), { id: 'x', kind: 'member', member: { s: e.s, a: e.a } })
    assert.deepEqual(missingOutcome('x', busyMissing(800)), { id: 'x', kind: 'missing', missing: { reason: 'busy', retryAfterMs: 800 } })

    const vOk: ColdRunResult<ReadCutResult> = { kind: 'value', value: { ok: true, entry: e } }
    assert.equal(outcomeFromRun('a', vOk).kind, 'member')
    const vHeap: ColdRunResult<ReadCutResult> = { kind: 'value', value: { ok: false } }
    const oHeap = outcomeFromRun('a', vHeap)
    assert.equal(oHeap.kind === 'missing' ? oHeap.missing.retryAfterMs : 0, 800)
    for (const reason of ['heap', 'queue', 'timeout'] as const) {
      const o = outcomeFromRun('a', { kind: 'busy', reason })
      assert.equal(o.kind, 'missing')
      if (o.kind === 'missing') assert.equal(o.missing.retryAfterMs, reason === 'heap' ? 800 : 400)
    }
    const oAb = outcomeFromRun('a', { kind: 'aborted' })
    assert.equal(oAb.kind === 'missing' ? oAb.missing.reason : '', 'busy')
    const oErrU = outcomeFromRun('a', { kind: 'error', error: { code: 'SESSION_QUERY_CORRUPT_SESSION' } })
    assert.equal(oErrU.kind === 'missing' ? oErrU.missing.reason : '', 'unreadable')
    const oErrB = outcomeFromRun('a', { kind: 'error', error: new Error('plain') })
    assert.equal(oErrB.kind === 'missing' ? oErrB.missing.retryAfterMs : 0, 400)
    assert.equal(unreadableMissing().reason, 'unreadable')

    const ready = new Map([
      ['m', missingOutcome('m', unreadableMissing())],
      ['k', memberOutcome('k', e)],
    ])
    const bv = buildBatchValue(['k', 'm', 'absent'], ready)
    assert.deepEqual(Object.keys(bv.members), ['k'])
    assert.deepEqual(Object.keys(bv.missing).sort(), ['absent', 'm'])
    assert.deepEqual(bv.missing.absent, busyMissing(400))
  })
})

describe('fleetSeries route cache and readCut', () => {
  test('watchFleetSeriesChannel mounts route and serves JSON envelopes matching fold ground truth', async () => {
    const mp = makeMockPersistence({ identity: 'P-WIRE' })
    const scope = trackScope(makeMockScope({ sessionPersistence: mp.persistence, sessions: sessionsWithLive([]) }))
    watchFleetSeriesChannel(scope.ctx, TEST_BOUNDS, { coldReads: realColdReadGate({ maxConcurrent: 1 }), observe: async (id: string) => okObservation(`REV-${id}`), idleSweepMs: 10_000 })
    const handler = scope.routes.get(FLEET_SERIES_ROUTE)
    assert.ok(handler !== undefined)
    assert.equal(scope.routes.size, 1)

    const first = await readEnvelope(await handler(makePost({ ids: ['root', '__proto__', 'constructor'] })))
    assert.equal(first.ok, true)
    assert.equal(Object.keys(first.value.members).length, 3)
    assert.equal(Object.keys(first.value.missing).length, 0)
    assert.ok(Object.hasOwn(first.value.members, '__proto__'))
    assert.ok(Object.hasOwn(first.value.members, 'constructor'))

    const rootFirst = first.value.members.root
    assert.ok(rootFirst !== undefined)
    const second = await readEnvelope(await handler(makePost({ ids: ['root'] })))
    assert.deepEqual(second.value.members.root, rootFirst)
    assert.deepEqual(rootFirst, await groundTruthSeries(validEvents(40)))

    scope.disposeAll()
    assert.equal(scope.routes.size, 0)
  })

  test('bad body non-array ids empty ids and undefined observe produce proper envelopes without gate run', async () => {
    const runs = makeCounter()
    const gate = passThroughGate(async read => {
      runs.inc()
      return { kind: 'value', value: await read(new AbortController().signal) }
    })
    const scope = trackScope(makeMockScope({ sessionPersistence: { identity: 'P1' } }))
    const handler = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, { coldReads: gate })

    const badJson = await readEnvelope(await handler(makeRawPost('{{bad')))
    assert.equal(badJson.ok, false)
    assert.equal(badJson.error?.code, 'dsh-context/bad-request')

    const badIds = await readEnvelope(await handler(makePost({ ids: 'abc' })))
    assert.equal(badIds.ok, false)
    assert.equal(badIds.error?.code, 'dsh-context/bad-request')

    const emptyIds = await readEnvelope(await handler(makePost({ ids: [] })))
    assert.equal(emptyIds.ok, true)
    assert.deepEqual(emptyIds.value, { members: {}, missing: {} })

    const noObs = await readEnvelope(await handler(makePost({ ids: ['a', 'b'] })))
    assert.equal(noObs.ok, true)
    assert.equal(noObs.value.missing.a?.reason, 'unreadable')
    assert.equal(noObs.value.missing.b?.retryAfterMs, 15_000)
    assert.equal(runs.value(), 0)

    const fallbackScope = trackScope(makeMockScope({ sessionPersistence: { identity: 'P2' } }))
    const h2 = createFleetSeriesHandler(fallbackScope.ctx, TEST_BOUNDS, { observe: constantObserve(okObservation('R-z')) })
    const r = await readEnvelope(await h2(makePost({ ids: ['z'] })))
    assert.ok(r.value.members.z !== undefined)
    assert.ok(r.value.members.z.s.length > 0)
  })

  test('default observeFn resolves sessionQuery.observeSession from context services', async () => {
    const calls: string[] = []
    const sessionQuery = {
      async observeSession(id: string, options: unknown): Promise<unknown> {
        calls.push(id)
        const rec = options !== null && typeof options === 'object' ? (options as Record<string, unknown>) : {}
        assert.equal(rec.projectionMode, 'none')
        return okObservation(`SQ-${id}`)
      },
    }
    const mpSq = makeMockPersistence({ identity: 'SQ-P', revisionFor: (id: string) => ({ revision: `SQ-${id}` }) })
    const scope = trackScope(makeMockScope({ sessionPersistence: mpSq.persistence, sessionQuery, sessions: sessionsWithLive([]) }))
    const handler = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, { coldReads: realColdReadGate() })
    const r1 = await readEnvelope(await handler(makePost({ ids: ['q1', 'q2'] })))
    assert.equal(Object.keys(r1.value.members).length, 2)
    assert.equal(calls.length, 2)
    const r2 = await readEnvelope(await handler(makePost({ ids: ['q1'] })))
    assert.ok(r2.value.members.q1 !== undefined)
    assert.equal(calls.length, 2)
    assert.equal(mpSq.stats.statCalls, 1)
  })

  test('cold precheck skips stat on no entry, hits precheck, handles stat failures, mismatch and double-check hit', async () => {
    let mode = 'normal'
    const obsCalls = makeCounter()
    const mp = makeMockPersistence({
      identity: 'P-COLD',
      revisionFor: (id: string) => {
        if (mode === 'stat-throw') throw new Error('stat io fail')
        if (mode === 'stat-undef') return noStatResult()
        if (mode === 'stat-empty-rev') return { revision: '' }
        if (mode === 'stat-nonstring-rev') return { revision: 123 }
        return { revision: mode === 'mismatch' ? 'NEW-REV' : `R-${id}` }
      },
    })
    const scope = trackScope(makeMockScope({ sessionPersistence: mp.persistence, sessions: sessionsWithLive([]) }))
    const observe = async (id: string) => {
      obsCalls.inc()
      const rev = mode === 'mismatch' ? 'NEW-REV' : `R-${id}`
      return okObservation(rev)
    }
    const handler = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, { coldReads: passThroughGate(), observe, now: fixedNow(500_000) })
    const s = mp.stats

    await handler(makePost({ ids: ['c1'] }))
    assert.equal(s.statCalls, 0)
    assert.equal(obsCalls.value(), 1)

    const c2 = await readEnvelope(await handler(makePost({ ids: ['c1'] })))
    assert.ok(c2.value.members.c1 !== undefined)
    assert.equal(s.statCalls, 1)
    assert.equal(obsCalls.value(), 1)

    const failureModes = ['stat-throw', 'stat-undef', 'stat-empty-rev', 'stat-nonstring-rev']
    for (const m of failureModes) {
      mode = m
      const before = obsCalls.value()
      const res = await readEnvelope(await handler(makePost({ ids: ['c1'] })))
      assert.ok(res.value.members.c1 !== undefined)
      assert.equal(obsCalls.value(), before + 1, m)
    }

    mode = 'mismatch'
    const mismatchBefore = obsCalls.value()
    await handler(makePost({ ids: ['c1'] }))
    assert.equal(obsCalls.value(), mismatchBefore + 1)
    const afterMismatchHit = obsCalls.value()
    await handler(makePost({ ids: ['c1'] }))
    assert.equal(obsCalls.value(), afterMismatchHit)

    const p2 = makeMockPersistence({ identity: 'P-DC', revisionFor: () => noStatResult() })
    const scope2 = trackScope(makeMockScope({ sessionPersistence: p2.persistence, sessions: sessionsWithLive([]) }))
    const obs2 = makeCounter()
    const evReads = makeCounter()
    const disposed2 = makeCounter()
    const h2 = createFleetSeriesHandler(scope2.ctx, TEST_BOUNDS, {
      coldReads: passThroughGate(),
      observe: async () => {
        obs2.inc()
        const onDispose = counterDisposer(disposed2)
        if (obs2.value() === 1) return withDispose(okObservation('SAME-R'), onDispose)
        return withDispose(
          lazyEventsObservation('SAME-R', () => evReads.inc()),
          onDispose,
        )
      },
      now: fixedNow(700_000),
    })
    await h2(makePost({ ids: ['dc'] }))
    const dc2 = await readEnvelope(await h2(makePost({ ids: ['dc'] })))
    assert.ok(dc2.value.members.dc !== undefined)
    assert.equal(obs2.value(), 2)
    assert.equal(p2.stats.statCalls, 1)
    assert.equal(evReads.value(), 0)
    assert.equal(disposed2.value(), 2)
  })

  test('maxAge expiry misses despite revision match and tiny maxBytes skips caching', async () => {
    let nowVal = 1_000_000
    const mp = makeMockPersistence({ identity: 'P-TTL', revisionFor: () => ({ revision: 'REV-x' }) })
    const scope = trackScope(makeMockScope({ sessionPersistence: mp.persistence, sessions: sessionsWithLive([]) }))
    const obs = makeCounter()
    const h = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, {
      coldReads: passThroughGate(),
      observe: async () => {
        obs.inc()
        return okObservation('REV-x')
      },
      now: () => nowVal,
      maxAgeMs: 100,
    })
    await h(makePost({ ids: ['ttl'] }))
    assert.equal(obs.value(), 1)
    await h(makePost({ ids: ['ttl'] }))
    assert.equal(obs.value(), 1)
    nowVal += 101
    const afterExpiry = await readEnvelope(await h(makePost({ ids: ['ttl'] })))
    assert.ok(afterExpiry.value.members.ttl !== undefined)
    assert.equal(obs.value(), 2)

    const tinyObs = makeCounter()
    const scopeTiny = trackScope(makeMockScope({ sessionPersistence: { identity: 'PX' }, sessions: sessionsWithLive([]) }))
    const hTiny = createFleetSeriesHandler(scopeTiny.ctx, TEST_BOUNDS, {
      coldReads: passThroughGate(),
      observe: async () => {
        tinyObs.inc()
        return okObservation('TINY')
      },
      maxBytes: 10,
    })
    const rt = await readEnvelope(await hTiny(makePost({ ids: ['tiny'] })))
    assert.ok(rt.value.members.tiny !== undefined)
    const rt2 = await readEnvelope(await hTiny(makePost({ ids: ['tiny'] })))
    assert.ok(rt2.value.members.tiny !== undefined)
    assert.equal(tinyObs.value(), 2)
  })

  test('TOCTOU live check on precheck hit skips cold hit and precheck stat abort throws cleanly', async () => {
    let sessionLiveCalls = 0
    const sessions = {
      get: () => {
        sessionLiveCalls++
        return sessionLiveCalls >= 3 ? { id: 'live' } : undefined
      },
    }
    const mp = makeMockPersistence({ revisionFor: () => ({ revision: 'R-toctou' }) })
    const scope = trackScope(makeMockScope({ sessionPersistence: mp.persistence, sessions }))
    const obs = makeCounter()
    const h = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, {
      coldReads: passThroughGate(),
      observe: async () => {
        obs.inc()
        return okObservation('R-toctou')
      },
    })
    await h(makePost({ ids: ['toctou'] }))
    const baseObs = obs.value()
    const r = await readEnvelope(await h(makePost({ ids: ['toctou'] })))
    assert.ok(obs.value() > baseObs)
    assert.ok(r.value.members.toctou !== undefined)

    const ac = new AbortController()
    let abortOnStat = false
    const p2 = makeMockPersistence({
      revisionFor: id => {
        if (abortOnStat) ac.abort()
        return { revision: `R-${id}` }
      },
    })
    const scope2 = trackScope(makeMockScope({ sessionPersistence: p2.persistence, sessions: sessionsWithLive([]) }))
    const h2 = createFleetSeriesHandler(scope2.ctx, TEST_BOUNDS, { coldReads: realColdReadGate(), observe: constantObserve(okObservation('R-ab')) })
    await h2(makePost({ ids: ['ab'] }))
    assert.equal(p2.stats.statCalls, 0)
    abortOnStat = true
    const r2 = await readEnvelope(await h2(makePost({ ids: ['ab'] }, ac.signal)))
    assert.equal(r2.ok, true)
    assert.equal(p2.stats.statCalls, 1)
    assert.equal(ac.signal.aborted, true)
    assert.equal(r2.value.missing.ab?.reason, 'busy')
  })

  test('live observation cursor cache hit skips events getter, cursor change refolds and odd cursors stay uncached', async () => {
    const scope = trackScope(makeMockScope({ sessionPersistence: { identity: 'PL' }, sessions: sessionsWithLive(['lv', 'ln']) }))
    let cursorVal = 7
    const eventsReads = makeCounter()
    const disposed = makeCounter()
    const observe = async () => ({
      source: 'live',
      cursor: cursorVal,
      get events() {
        eventsReads.inc()
        return validEvents(40)
      },
      [Symbol.dispose]: counterDisposer(disposed),
    })
    const h = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, { coldReads: passThroughGate(), observe })
    const first = await readEnvelope(await h(makePost({ ids: ['lv'] })))
    assert.ok(first.value.members.lv !== undefined)
    assert.equal(eventsReads.value(), 1)
    await h(makePost({ ids: ['lv'] }))
    assert.equal(eventsReads.value(), 1)
    cursorVal = 8
    const third = await readEnvelope(await h(makePost({ ids: ['lv'] })))
    assert.ok(third.value.members.lv !== undefined)
    assert.equal(eventsReads.value(), 2)
    assert.equal(disposed.value(), 3)

    const oddObs = makeCounter()
    const scopeNaN = trackScope(makeMockScope({ sessionPersistence: { identity: 'PL2' }, sessions: sessionsWithLive(['ln', 'str']) }))
    const hOdd = createFleetSeriesHandler(scopeNaN.ctx, TEST_BOUNDS, {
      coldReads: passThroughGate(),
      observe: async (id: string) => {
        oddObs.inc()
        if (id === 'ln') return { source: 'live', cursor: Number.NaN, events: validEvents(40), [Symbol.dispose]: noopDispose }
        return { source: 'live', cursor: 'not-a-number', events: validEvents(40), [Symbol.dispose]: noopDispose }
      },
    })
    const ln1 = await readEnvelope(await hOdd(makePost({ ids: ['ln'] })))
    const ln2 = await readEnvelope(await hOdd(makePost({ ids: ['ln'] })))
    assert.ok(ln1.value.members.ln !== undefined && ln2.value.members.ln !== undefined)
    assert.ok(ln1.value.members.ln.s.length > 0)
    const s1 = await readEnvelope(await hOdd(makePost({ ids: ['str'] })))
    assert.ok(s1.value.members.str !== undefined)
    assert.equal(oddObs.value(), 3)
  })

  test('non-array events and missing cold revision fall back safely without caching', async () => {
    const scope = trackScope(makeMockScope({ sessionPersistence: { identity: 'PE' }, sessions: sessionsWithLive([]) }))
    const badObs = makeCounter()
    const disposedBad = makeCounter()
    const h = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, {
      coldReads: passThroughGate(),
      observe: async () => {
        badObs.inc()
        return { source: 'prepared', revision: 'EV1', events: 'bad', [Symbol.dispose]: counterDisposer(disposedBad) }
      },
    })
    const r = await readEnvelope(await h(makePost({ ids: ['bad'] })))
    assert.equal(r.value.missing.bad?.reason, 'busy')
    assert.equal(r.value.missing.bad?.retryAfterMs, 400)
    assert.equal(disposedBad.value(), 1)
    await h(makePost({ ids: ['bad'] }))
    assert.equal(badObs.value(), 2)
    assert.equal(disposedBad.value(), 2)

    const noRevObs = makeCounter()
    const h2 = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, {
      coldReads: passThroughGate(),
      observe: async () => {
        noRevObs.inc()
        return { source: 'prepared', events: validEvents(40), [Symbol.dispose]: noopDispose }
      },
    })
    const r2 = await readEnvelope(await h2(makePost({ ids: ['norev'] })))
    assert.ok(r2.value.members.norev !== undefined)
    const r3 = await readEnvelope(await h2(makePost({ ids: ['norev'] })))
    assert.ok(r3.value.members.norev !== undefined)
    assert.equal(noRevObs.value(), 2)
    assert.deepEqual(r2.value.members.norev, r3.value.members.norev)
  })

  test('sessions without get or undefined sessions skip cold precheck and fold normally', async () => {
    const mp = makeMockPersistence()
    const scope = trackScope(makeMockScope({ sessionPersistence: mp.persistence, sessions: {} }))
    const handler = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, { coldReads: passThroughGate(), observe: constantObserve(okObservation('NOGET')) })
    const r = await readEnvelope(await handler(makePost({ ids: ['sg'] })))
    assert.ok(r.value.members.sg !== undefined)
    assert.equal(mp.stats.statCalls, 0)

    const noSessionsScope = trackScope(makeMockScope({ sessionPersistence: mp.persistence }))
    const h2 = createFleetSeriesHandler(noSessionsScope.ctx, TEST_BOUNDS, { coldReads: passThroughGate(), observe: constantObserve(okObservation('NOS')) })
    const r2 = await readEnvelope(await h2(makePost({ ids: ['ns'] })))
    assert.ok(r2.value.members.ns !== undefined)
  })
})

describe('rc.5 non-deprecated readEvents cut and independent literals', () => {
  test('prefers data.readEvents over deprecated events getter and falls back when readEvents missing', async () => {
    const events = validEvents(5)
    const dataObj = {
      seq: events.length,
      async readEvents(this: unknown) {
        assert.equal(this, dataObj)
        return events
      },
    }
    let legacyReads = 0
    let releaseA = 0
    const obs = withDispose(
      {
        source: 'prepared',
        revision: 'r5-rev-a',
        header: { createdAt: 1700000000000 },
        data: dataObj,
        get events() {
          legacyReads += 1
          return []
        },
      },
      () => {
        releaseA += 1
      },
    )
    const fallbackObs = withDispose({ source: 'prepared', revision: 'r5-rev-b', header: { createdAt: 1700000000000 }, data: { readEvents: 'not-a-fn' }, events }, noopDispose)
    const scope = makeMockScope({})
    cleanups.push(() => {
      scope.disposeAll()
      scope.services.clear()
    })
    const handler = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, { coldReads: passThroughGate(), observe: async (obsId: string) => (obsId === 'r5-cut' ? obs : fallbackObs) })
    const env = await readEnvelope(await handler(makePost({ ids: ['r5-cut', 'r5-fallback'] })))
    assert.equal(env.ok, true)
    assert.ok(env.value.members['r5-cut'] !== undefined)
    assert.ok(env.value.members['r5-fallback'] !== undefined)
    assert.deepEqual(Object.keys(env.value.missing), [])
    assert.equal(legacyReads, 0)
    assert.equal(releaseA, 1)
  })

  test('re-checks cancellation after data.readEvents resolves and releases lease without folding', async () => {
    const events = validEvents(4)
    const started = Promise.withResolvers<Record<string, unknown>[]>()
    const finishRead = Promise.withResolvers<Record<string, unknown>[]>()
    let releaseB = 0
    const obs = withDispose(
      {
        source: 'prepared',
        revision: 'r5-rev-c',
        header: { createdAt: 1700000000000 },
        data: {
          readEvents: () => {
            started.resolve(events)
            return finishRead.promise
          },
        },
      },
      () => {
        releaseB += 2
      },
    )
    const scope = makeMockScope({})
    cleanups.push(() => {
      scope.disposeAll()
      scope.routes.clear()
    })
    const handler = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, { coldReads: realColdReadGate(), observe: constantObserve(obs) })
    const ctrl = new AbortController()
    const pending = handler(makePost({ ids: ['r5-abort-mid-read'] }, ctrl.signal))
    await started.promise
    ctrl.abort()
    finishRead.resolve(events)
    const env = await readEnvelope(await pending)
    assert.equal(env.ok, true)
    assert.equal(env.value.members['r5-abort-mid-read'], undefined)
    assert.equal(releaseB, 2)
  })

  test('serves a two-step cut against explicit literal ground-truth tuples and spans', async () => {
    const scope = makeMockScope({})
    cleanups.push(() => {
      scope.disposeAll()
    })
    const handler = createFleetSeriesHandler(scope.ctx, TEST_BOUNDS, { coldReads: passThroughGate(), observe: constantObserve(okObservation('lit-rev-unique-2', 2)) })
    const env = await readEnvelope(await handler(makePost({ ids: ['lit-member'] })))
    assert.equal(env.ok, true)
    assert.deepEqual(env.value.missing, {})
    assert.deepEqual(env.value.members['lit-member']?.s, [
      [1700000000120, 0],
      [1700000000220, 9],
    ])
    assert.deepEqual(env.value.members['lit-member']?.a, [
      [1700000000100, 1700000000130],
      [1700000000200, 1700000000230],
    ])
  })
})
