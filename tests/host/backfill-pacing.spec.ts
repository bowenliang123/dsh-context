import assert from 'node:assert/strict'
import {Context} from '@deepseek-ai/cordis'
import type {SessionEvent} from '@deepseek-ai/dsh-session'
import {describe, test} from 'vitest'
import {watchActivityBackfill} from '../../src/host/backfill'
import {makeColdReadGate} from '../../src/host/coldRead'
import {foldOverview, type FoldPool} from '../../src/host/foldWorker'
import {createOverviewCache, type CacheFs, type CachedSession, type OverviewCache} from '../../src/host/overviewCache'
import {materializedSessionOf} from '../../src/host/overviewCorpus'
import {arm, captureLogs, fakeState, trigger, until, type RouteBox} from './helpers/backfill'
import {userMessage} from './helpers/events'
import {inProcessPool} from './helpers/foldWorker'

const VALID_VALUES = {
  contextTimeline: {ok: true, current: {system: 1, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 1}, counts: {turns: 1, steps: 1, injects: 0, compactions: 0, prunes: 0}},
  contextActivity: {days: {}},
  title: 'Named session',
  sessionListMetadata: {blank: false, lastPromptAt: 50},
}

function cacheDouble(overrides: Partial<OverviewCache> = {}): OverviewCache & {saved: CachedSession[]} {
  const saved: CachedSession[] = []
  return {
    load: async () => ({sessions: new Map(), identities: new Map(), rebuild: new Set()}),
    probe: async () => ({warm: new Set(), identities: new Map(), rebuild: new Set()}),
    refresh: async () => ({identities: new Map(), changed: new Set()}),
    capture: async ids => new Map(ids.map(id => [id, {path: `/repo/${id}.jsonl`, sizeBytes: 10, mtimeMs: 1}])),
    save: async records => {
      saved.push(...records)
      return true
    },
    flush: async () => {},
    dispose: async () => {},
    ...overrides,
    saved,
  }
}

const warmSavedProbe =
  (ownCache: OverviewCache & {saved: CachedSession[]}): OverviewCache['probe'] =>
  async () => ({warm: new Set(ownCache.saved.map(r => r.session.id)), identities: new Map(), rebuild: new Set()})

function richEvents(count: number): SessionEvent[] {
  const out: SessionEvent[] = []
  for (let seq = 0; seq < count; seq++) {
    if (seq % 4 === 0) out.push({type: 'turn/start', seq, time: seq + 1, data: {turn: seq + 1}} as unknown as SessionEvent)
    else if (seq % 4 === 1) out.push(userMessage(seq, [{type: 'text', text: `prompt ${seq}`}], {kind: 'user'}, {time: seq + 1}) as SessionEvent)
    else if (seq % 4 === 2) {
      out.push({
        type: 'assistant/message',
        seq,
        time: seq + 1,
        surfaceOp: 'append',
        data: {
          turn: seq,
          step: 1,
          message: {id: `a-${seq}`, role: 'assistant', content: [{type: 'text', text: `reply ${seq}`}], source: {kind: 'model', provider: 'p', model: 'm'}},
          usage: {inputTokens: 4, outputTokens: 3},
          stream: [],
        },
      } as unknown as SessionEvent)
    } else out.push({type: 'todo/write', seq, time: seq + 1, data: {}} as unknown as SessionEvent)
  }
  return out
}

function armWithColdSnapshot(ctx: Context, ids: string[], coldSnapshot: (header: {id: string}) => unknown): RouteBox {
  const state = fakeState(ids.map(id => ({header: {id, cwd: `/repo/${id}`}})))
  return arm(ctx, state, {
    sessionProjectionCache: {cachedSnapshot: () => {}, coldSnapshot},
    sessionPersistence: {
      stat: async () => ({}),
      open: async (id: string) => ({header: {id, version: 1, createdAt: 1, cwd: `/repo/${id}`, isSeeded: false}, inheritedEventCount: 0, read: async () => ({events: []}), close: async () => {}}),
    },
  })
}

function armRc3(ctx: Context, id: string, events: SessionEvent[]): RouteBox {
  ctx.provide('sessionProjections', {getProjectionsFromCache: () => {}})
  return arm(ctx, fakeState([{header: {id, cwd: `/repo/${id}`}}]), {
    sessionProjectionCache: {cachedSnapshot: () => {}},
    sessionPersistence: {
      stat: async () => ({}),
      open: async (openedId: string) => ({
        header: {id: openedId, version: 1, createdAt: 1, cwd: `/repo/${openedId}`, isSeeded: false},
        inheritedEventCount: 0,
        read: async () => ({events}),
        close: async () => {},
      }),
    },
  })
}

describe('backfill pacing, freshness probe and durability (issue #339)', () => {
  test('rests run between folds only and never after the last fold before the completion log', async () => {
    const ctx = new Context()
    const order: string[] = []
    const route = armWithColdSnapshot(ctx, ['s1', 's2', 's3'], header => {
      order.push(`fold:${header.id}`)
      return {asOfSeq: 0, values: {}}
    })
    const lines = captureLogs(ctx)
    const handle = watchActivityBackfill(ctx, makeColdReadGate(), {
      now: () => 0,
      sleep: async ms => {
        order.push(`sleep:${ms}`)
      },
      minRestMs: 25,
      workBudgetMs: 60_000,
      roundPauseMs: 2_000,
    })
    await trigger(route)
    await until(() => (lines.some(l => l.text.includes('backfilled for 3 session(s)')) ? true : undefined), 'all three sessions folded')
    handle()
    assert.deepEqual(order, ['fold:s1', 'sleep:25', 'fold:s2', 'sleep:25', 'fold:s3'], 'no rest is paid after the final fold')
  })

  test('deferred rests measure work after the previous rest so sleeps never compound or feed roundWork', async () => {
    const ctx = new Context()
    const state = fakeState(['s1', 's2', 's3', 's4', 's5'].map(id => ({header: {id, cwd: `/repo/${id}`}})))
    state.served.add('s3')
    let clock = 0
    const sleeps: number[] = []
    const folds: string[] = []
    const route = arm(ctx, state, {
      sessionProjectionCache: {
        cachedSnapshot: (header: {id: string}) => (state.served.has(header.id) ? {asOfSeq: 0, values: {contextActivity: {days: {}}, contextTimeline: {ok: true}}} : undefined),
        coldSnapshot: (header: {id: string}) => {
          folds.push(header.id)
          clock += 100
          return {asOfSeq: 0, values: {}}
        },
      },
    })
    const dispose = watchActivityBackfill(ctx, undefined, {
      now: () => clock,
      sleep: async ms => {
        sleeps.push(ms)
        clock += ms
      },
      minRestMs: 25,
      workBudgetMs: 60_000,
      roundPauseMs: 2_000,
    })
    await trigger(route)
    await until(() => (folds.length === 4 ? true : undefined), 'all four uncached sessions folded')
    dispose()
    assert.deepEqual(folds, ['s1', 's2', 's4', 's5'])
    assert.deepEqual(sleeps, [100, 100, 100], 'proportional rest stays at one fold cost across a warm skip and never trails the last fold')

    const budgetCtx = new Context()
    let budgetClock = 0
    const budgetSleeps: number[] = []
    const budgetLines = captureLogs(budgetCtx)
    const budgetRoute = armWithColdSnapshot(budgetCtx, ['a', 'b', 'c', 'd'], () => {
      budgetClock += 100
      return {asOfSeq: 0, values: {}}
    })
    const disposeBudget = watchActivityBackfill(budgetCtx, undefined, {
      now: () => budgetClock,
      sleep: async ms => {
        budgetSleeps.push(ms)
        budgetClock += ms
      },
      minRestMs: 25,
      workBudgetMs: 250,
      roundPauseMs: 2_000,
    })
    await trigger(budgetRoute)
    await until(() => (budgetLines.some(l => l.text.includes('backfilled for 4 session(s)')) ? true : undefined), 'four budgeted sessions folded')
    disposeBudget()
    assert.deepEqual(budgetSleeps, [100, 100, 2_000], 'one budget pause runs between folds with no echo pause from the pause duration itself')
    assert.equal(budgetLines.filter(l => l.text.includes('pausing after')).length, 1)
  })

  test('servesRows skips the synchronous projection-cache view once JSONL stat proves eventCount unsupported', async () => {
    const ctx = new Context()
    const state = fakeState([{header: {id: 'c1', cwd: '/repo/c1'}}, {header: {id: 'c2', cwd: '/repo/c2'}}])
    let cacheReads = 0
    let statCalls = 0
    const route = arm(ctx, state, {
      sessionProjectionCache: {
        cachedSnapshot: () => {
          cacheReads++
          return {asOfSeq: 0, values: {contextActivity: {days: {}}, contextTimeline: {}}}
        },
        coldSnapshot: (header: {id: string}) => {
          state.coldSnapshots.push(header.id)
          return {asOfSeq: 0, values: VALID_VALUES}
        },
      },
      sessionPersistence: {
        stat: async () => {
          statCalls++
          return {}
        },
        open: async (id: string) => ({header: {id, version: 1, createdAt: 1, cwd: `/repo/${id}`, isSeeded: false}, inheritedEventCount: 0, read: async () => ({events: []}), close: async () => {}}),
      },
    })
    const ownCache = cacheDouble()
    const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache})
    await trigger(route)
    await until(() => (handle.coverage().complete ? true : undefined), 'both sessions folded')
    handle()
    assert.deepEqual(state.coldSnapshots.sort(), ['c1', 'c2'])
    assert.equal(cacheReads, 1)
    assert.equal(statCalls, 1)
  })

  test('flush gates completion and completion onChange, and is skipped for zero saves or dispose', async () => {
    const ctx = new Context()
    const lines = captureLogs(ctx)
    let flushStarted = false
    let releaseFlush!: () => void
    const gate = new Promise<void>(resolve => {
      releaseFlush = resolve
    })
    let onChangeCalls = 0
    let onChangeAtFlushStart = 0
    const ownCache = cacheDouble({
      flush: async () => {
        onChangeAtFlushStart = onChangeCalls
        flushStarted = true
        await gate
      },
    })
    const route = armWithColdSnapshot(ctx, ['durable'], () => ({asOfSeq: 0, values: VALID_VALUES}))
    const handle = watchActivityBackfill(ctx, undefined, undefined, {
      ownCache,
      config: {},
      onChange: () => {
        onChangeCalls++
      },
    })
    await trigger(route)
    await until(() => (flushStarted ? true : undefined), 'backfill flushed the cache before reporting')
    assert.equal(ownCache.saved.length, 1)
    assert.equal(handle.coverage().complete, false)
    assert.deepEqual(
      lines.filter(l => l.text.includes('backfilled')),
      [],
    )
    assert.equal(onChangeCalls, onChangeAtFlushStart, 'completion onChange has not fired before flush resolves')
    releaseFlush()
    await until(() => (handle.coverage().complete && lines.some(l => l.text.includes('backfilled for 1 session(s)')) ? true : undefined), 'completion follows the flush')
    assert.equal(onChangeCalls, onChangeAtFlushStart + 1)
    handle()

    const warmCtx = new Context()
    let warmFlushes = 0
    const warmCache = cacheDouble({
      probe: async () => ({warm: new Set(['warm']), identities: new Map(), rebuild: new Set()}),
      flush: async () => {
        warmFlushes++
      },
    })
    const warmRoute = armWithColdSnapshot(warmCtx, ['warm'], () => ({asOfSeq: 0, values: VALID_VALUES}))
    const warmHandle = watchActivityBackfill(warmCtx, undefined, undefined, {ownCache: warmCache, config: {}})
    await trigger(warmRoute)
    await until(() => (warmHandle.coverage().complete ? true : undefined), 'warm pass completed without folds')
    warmHandle()
    assert.equal(warmFlushes, 0)

    const disposeCtx = new Context()
    const disposeLines = captureLogs(disposeCtx)
    let disposeFlushStarted = false
    let releaseDisposeFlush!: () => void
    const disposeGate = new Promise<void>(resolve => {
      releaseDisposeFlush = resolve
    })
    const disposeCache = cacheDouble({
      flush: async () => {
        disposeFlushStarted = true
        await disposeGate
      },
    })
    const disposeRoute = armWithColdSnapshot(disposeCtx, ['slow'], () => ({asOfSeq: 0, values: VALID_VALUES}))
    const disposeHandle = watchActivityBackfill(disposeCtx, undefined, undefined, {ownCache: disposeCache, config: {}})
    await trigger(disposeRoute)
    await until(() => (disposeFlushStarted ? true : undefined), 'dispose test reached pending flush')
    disposeHandle()
    releaseDisposeFlush()
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(disposeHandle.coverage().complete, false)
    assert.deepEqual(
      disposeLines.filter(l => l.text.includes('backfilled for')),
      [],
      'no completion line logged after dispose during flush',
    )
  })

  test('a rejecting flush keeps completion pending without throwing out of the runner', async () => {
    const ctx = new Context()
    const lines = captureLogs(ctx)
    const route = armWithColdSnapshot(ctx, ['flush-reject'], () => ({asOfSeq: 0, values: VALID_VALUES}))
    const ownCache = cacheDouble({
      flush: async () => {
        throw new Error('flush transport failure')
      },
    })
    const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}})
    await trigger(route)
    await until(() => (lines.some(l => l.level === 'warn' && l.text.includes('could not persist')) ? true : undefined), 'flush rejection warned')
    assert.equal(handle.coverage().complete, false)
    assert.deepEqual(
      lines.filter(l => l.text.includes('backfilled for')),
      [],
    )
    handle()
  })

  test('uncacheable snapshots warn once without retry storms and keep complete semantics', async () => {
    const cases = [
      {expected: 'no valid id', readHeader: {id: '', version: 1, createdAt: 1, cwd: '/repo/bad', isSeeded: false}, values: VALID_VALUES as Record<string, unknown>},
      {expected: 'cache schema', readHeader: {id: 'bad', version: 1, createdAt: 1, cwd: '/repo/bad', isSeeded: false}, values: {} as Record<string, unknown>},
    ]
    for (const item of cases) {
      const ctx = new Context()
      const lines = captureLogs(ctx)
      const route = arm(ctx, fakeState([{header: {id: 'bad', cwd: '/repo/bad'}}]), {
        sessionProjectionCache: {cachedSnapshot: () => {}, coldSnapshot: () => ({asOfSeq: 0, values: item.values})},
        sessionPersistence: {stat: async () => ({}), open: async () => ({header: item.readHeader, inheritedEventCount: 0, read: async () => ({events: []}), close: async () => {}})},
      })
      const ownCache = cacheDouble()
      const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}})
      await trigger(route)
      await until(() => (handle.coverage().complete ? true : undefined), 'pass completed after warning')
      await new Promise(resolve => setTimeout(resolve, 25))
      handle()
      assert.equal(ownCache.saved.length, 0)
      assert.equal(lines.filter(l => l.text.includes('skipped caching')).length, 1)
    }
  })

  test('overviewCache writeFailed tracks failed drains, recovers on a later flush, and reports reasons', async () => {
    const files = new Map<string, string>()
    let healthy = false
    const memFs: CacheFs = {
      stat: async () => ({size: 0, mtimeMs: 0}),
      readFile: async p => {
        const value = files.get(p)
        if (value === undefined) throw new Error('missing shard')
        return value
      },
      writeFile: async (p, data) => {
        if (!healthy) throw new Error('ENOSPC disk full')
        files.set(p, data)
      },
      rename: async (from, to) => {
        const value = files.get(from)
        if (value !== undefined) files.set(to, value)
        files.delete(from)
      },
      mkdir: async () => {},
      rm: async p => {
        files.delete(p)
      },
    }
    const reasons: unknown[] = []
    const cache = createOverviewCache({
      path: '/virtual/overview-cache.v3',
      fs: memFs,
      debounceMs: 60_000,
      onWriteError: (_shard, error) => {
        reasons.push(error)
      },
    })
    const session = materializedSessionOf('s1', {id: 's1', createdAt: 1}, 'sig', {asOfSeq: 0, values: VALID_VALUES})
    assert.equal(await cache.save([{session, identity: null}]), true)
    await cache.flush()
    assert.equal(cache.writeFailed?.(), true)
    assert.equal(reasons.length, 1)
    assert.ok(String(reasons[0]).includes('ENOSPC'))
    healthy = true
    await cache.flush()
    assert.equal(cache.writeFailed?.(), false, 'a clean later drain clears writeFailed')
    assert.ok(files.size > 0)
    await cache.dispose()

    let throwingCalls = 0
    healthy = false
    const guarded = createOverviewCache({
      path: '/virtual/overview-cache.v3',
      fs: memFs,
      debounceMs: 60_000,
      onWriteError: () => {
        throwingCalls++
        throw new Error('callback failed')
      },
    })
    assert.equal(await guarded.save([{session, identity: null}]), true)
    await guarded.flush()
    assert.equal(throwingCalls, 1)
    await guarded.dispose()
  })

  test('persistent flush failures retry a bounded 10 times on overlay-warm rows without refolding, and recover cleanly', async () => {
    const makeAutoCtx = () => {
      const ctx = new Context()
      let ready: (() => void) | null = null
      ctx.provide('appReady', {
        onReady: (fn: () => void) => {
          ready = fn
          return () => {}
        },
      })
      return {ctx, fire: () => ready?.()}
    }

    const persistent = makeAutoCtx()
    const persistLines = captureLogs(persistent.ctx)
    let flushCalls = 0
    const failingCache = cacheDouble({
      flush: async () => {
        flushCalls++
      },
      writeFailed: () => true,
    })
    failingCache.probe = warmSavedProbe(failingCache)
    const coldSnapshots: string[] = []
    armWithColdSnapshot(persistent.ctx, ['stuck'], () => {
      coldSnapshots.push('stuck')
      return {asOfSeq: 0, values: VALID_VALUES}
    })
    const handle = watchActivityBackfill(persistent.ctx, undefined, undefined, {ownCache: failingCache, config: {}, autoStart: true, retryBaseMs: 0})
    persistent.fire()
    await until(() => (flushCalls >= 11 && !handle.coverage().running ? true : undefined), 'bounded retries stopped after persistent flush failures')
    handle()
    assert.equal(flushCalls, 11, 'one initial flush plus ten bounded retries, then stops')
    assert.deepEqual(coldSnapshots, ['stuck'], 'later passes hit the in-memory overlay and never refold the session')
    assert.equal(handle.coverage().complete, false)
    assert.equal(persistLines.filter(l => l.text.includes('backfilled for')).length, 0)
    assert.equal(persistLines.filter(l => l.text.includes('could not persist')).length, 1, 'one summary warn for the folded pass; warm-overlay flush retries do not spam')

    const recovering = makeAutoCtx()
    const recLines = captureLogs(recovering.ctx)
    let recFlushes = 0
    let healthy = false
    const recCache = cacheDouble({
      flush: async () => {
        recFlushes++
        if (recFlushes >= 3) healthy = true
      },
      writeFailed: () => !healthy,
    })
    recCache.probe = warmSavedProbe(recCache)
    const recCold: string[] = []
    armWithColdSnapshot(recovering.ctx, ['recover'], () => {
      recCold.push('recover')
      return {asOfSeq: 0, values: VALID_VALUES}
    })
    const recHandle = watchActivityBackfill(recovering.ctx, undefined, undefined, {ownCache: recCache, config: {}, autoStart: true, retryBaseMs: 1})
    recovering.fire()
    await until(() => (recHandle.coverage().complete ? true : undefined), 'recovery pass completed after a clean flush')
    recHandle()
    assert.equal(recFlushes, 3)
    assert.deepEqual(recCold, ['recover'])
    assert.ok(recLines.some(l => l.level === 'info' && l.text.includes('flushed previously unpersisted overview cache rows')))
  })

  test('rebuild-classified rows with persistent flush failures still stop at 10 retries without infinite refolding', async () => {
    const ctx = new Context()
    const readyBox: {fn?: () => void} = {}
    ctx.provide('appReady', {
      onReady: (fn: () => void) => {
        readyBox.fn = fn
        return () => {}
      },
    })
    const lines = captureLogs(ctx)
    const folds: string[] = []
    armWithColdSnapshot(ctx, ['rebuild-row'], header => {
      folds.push(header.id)
      return {asOfSeq: 0, values: VALID_VALUES}
    })
    let flushCalls = 0
    const ownCache = cacheDouble({
      flush: async () => {
        flushCalls++
      },
      writeFailed: () => true,
    })
    ownCache.probe = async () => ({warm: new Set(), identities: new Map(), rebuild: new Set(ownCache.saved.map(r => r.session.id))})
    const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}, autoStart: true, retryBaseMs: 0})
    readyBox.fn?.()
    await until(() => (flushCalls >= 11 && !handle.coverage().running ? true : undefined), 'bounded retries stopped after rebuild flush failures')
    handle()
    assert.equal(handle.coverage().running, false, 'pass settled after bounded retries instead of looping forever')
    assert.equal(flushCalls, 11)
    assert.deepEqual(
      folds,
      Array.from({length: 11}, () => 'rebuild-row'),
    )
    assert.equal(lines.filter(l => l.text.includes('could not persist')).length, 11)
  })

  test('at or below 8,000 events fold inline and above 8,000 fold in the worker pool with identical materialization', async () => {
    for (const count of [8_000, 8_001, 16_000]) {
      const ctx = new Context()
      const events = richEvents(count)
      const route = armRc3(ctx, `s-${count}`, events)
      const pool = inProcessPool()
      const poolCalls: number[] = []
      const wrappedPool: FoldPool = {
        fold: (config, ev) => {
          poolCalls.push(ev.length)
          return pool.fold(config, ev)
        },
        dispose: () => {
          pool.dispose()
        },
      }
      const ownCache = cacheDouble()
      const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}, pool: wrappedPool})
      await trigger(route)
      await until(() => (ownCache.saved.length === 1 ? true : undefined), `session of ${count} events landed`)
      handle()
      assert.deepEqual(poolCalls, count > 8_000 ? [count] : [], `pool usage for ${count} events`)
      const expected = foldOverview({}, events)
      const materialization = ownCache.saved[0].session.materialization
      assert.deepEqual(materialization?.values.contextTimeline, expected.timeline)
      assert.deepEqual(materialization?.values.contextActivity, expected.activity)
      if (count > 8_000) assert.deepEqual(handle.foldedSince(0).workerIds, [`s-${count}`])
      pool.dispose()
    }
  })
})
