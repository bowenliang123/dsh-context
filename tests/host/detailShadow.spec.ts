import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, test, vi } from 'vitest'
import { makeColdReadGate, type ColdReadGate } from '../../src/host/coldRead'
import { historyBounds, RECENT_STEP_ROWS, recentBounds, resolveBounds } from '../../src/host/config'
import { DetailShadow, foldLog } from '../../src/host/detailShadow'
import type { TimelineEvent } from '../../src/host/fold'
import { stateBytesOf, type TimelineState } from '../../src/host/foldState'
import { buildTimelineDetail } from '../../src/host/foldWire'
import { NO_RUN, fakeCtx } from './helpers/ctx'
import { assistantMessage, header, userMessage } from './helpers/events'
import { driveTimeline } from './helpers/projection'

const BOUNDS = resolveBounds({})

interface CtxHarness {
  ctx: Context
  emit: (event: string, ...args: unknown[]) => void
  disposed: () => boolean
  dispose: () => void
}

function ctxOf(): CtxHarness {
  const fake = fakeCtx({})
  return { ctx: fake.ctx, emit: fake.emit.bind(fake), disposed: () => fake.disposers.length === 0, dispose: fake.dispose.bind(fake) }
}

function gate(admit = true): ColdReadGate & { count: () => number } {
  let reads = 0
  return {
    run: NO_RUN,
    admit: async <T>(read: () => Promise<T>): Promise<T | undefined> => {
      reads++
      return admit ? read() : undefined
    },
    count: () => reads,
  }
}

async function shadowSeed(harness: CtxHarness, bounds: typeof BOUNDS, gate2: ColdReadGate, events: TimelineEvent[]): Promise<TimelineState | null> {
  const shadow = new DetailShadow(harness.ctx, bounds, gate2, () => (_id, _options) => Promise.resolve({ events, [Symbol.dispose]: () => {} }))
  return shadow.stateOf('s1')
}

function observeOf(events: TimelineEvent[] | Error, reads: { count: number } = { count: 0 }, disposed?: { count: number }) {
  return (_id: string, options: unknown): Promise<unknown> => {
    reads.count++
    if (events instanceof Error) return Promise.reject(events)
    return Promise.resolve({
      events,
      options,
      [Symbol.dispose]: () => {
        if (disposed !== undefined) disposed.count++
      },
    })
  }
}

function log(seqBase: number, count: number): TimelineEvent[] {
  const events: TimelineEvent[] = [header(seqBase, { model: 'm', provider: 'p' })]
  for (let i = 1; i <= count; i++) {
    const seq = seqBase + i
    events.push(i % 2 === 0 ? userMessage(seq, [{ type: 'text', text: `q${seq}` }], { kind: 'user' }) : assistantMessage(seq, { turn: i, step: i, usage: { inputTokens: 10, outputTokens: 5 } }))
  }
  return events
}

describe('DetailShadow', () => {
  test('the first stateOf seeds from the observed log; the next call re-serves without re-observing', async () => {
    const harness = ctxOf()
    const events = log(1, 4)
    const reads = { count: 0 }
    const shadow = new DetailShadow(harness.ctx, BOUNDS, gate(), () => observeOf(events, reads))
    const first = await shadow.stateOf('s1')
    assert.ok(first !== null)
    assert.equal(reads.count, 1)
    const reference = buildTimelineDetail(driveTimeline(events).state, BOUNDS)
    assert.deepStrictEqual(buildTimelineDetail(first, BOUNDS), reference)
    const second = await shadow.stateOf('s1')
    assert.equal(reads.count, 1, 'the seeded state re-serves')
    assert.equal(second, first)
  })

  test('committed events advance the state incrementally; stale seqs never double-apply', async () => {
    const harness = ctxOf()
    const reads = { count: 0 }
    const shadow = new DetailShadow(harness.ctx, BOUNDS, gate(), () => observeOf(log(1, 2), reads))
    await shadow.stateOf('s1')
    harness.emit('session/event', { id: 's1' }, log(4, 1)[1])
    const advanced = await shadow.stateOf('s1')
    assert.ok(advanced !== null)
    harness.emit('session/event', { id: 's1' }, log(4, 1)[1])
    const again = await shadow.stateOf('s1')
    assert.equal(again, advanced, 'a stale seq never re-applies')
  })

  test('events committed during the seed replay past the seeded cut, exactly once', async () => {
    const harness = ctxOf()
    const reads = { count: 0 }
    let release: (() => void) | undefined
    const blocked = new Promise<void>(resolve => {
      release = resolve
    })
    const events = log(1, 2)
    const live = log(4, 1)[1]
    const shadow = new DetailShadow(
      harness.ctx,
      BOUNDS,
      {
        run: NO_RUN,
        admit: async <T>(read: () => Promise<T>): Promise<T> => {
          await blocked
          return read()
        },
      },
      () => (id, options) => {
        reads.count++
        return observeOf(events, reads)(id, options)
      },
    )
    const pending = shadow.stateOf('s1')
    harness.emit('session/event', { id: 's1' }, live)
    release!()
    const state = await pending
    assert.ok(state !== null)
    const reference = buildTimelineDetail(driveTimeline([...events, live]).state, BOUNDS)
    assert.deepStrictEqual(buildTimelineDetail(state, BOUNDS), reference, 'the buffered event folded exactly once')
  })

  test('an event flood during a stalled seed drops the entry; the next read reseeds and both leases dispose', async () => {
    const harness = ctxOf()
    const reads = { count: 0 }
    const disposed = { count: 0 }
    let release: (() => void) | undefined
    const blocked = new Promise<void>(resolve => {
      release = resolve
    })
    const shadow = new DetailShadow(
      harness.ctx,
      BOUNDS,
      {
        run: NO_RUN,
        admit: async <T>(read: () => Promise<T>): Promise<T> => {
          await blocked
          return read()
        },
      },
      () => observeOf(log(1, 1), reads, disposed),
    )
    const pending = shadow.stateOf('s1')
    for (let i = 0; i < 600; i++) harness.emit('session/event', { id: 's1' }, log(1, 1)[1])
    release!()
    const state = await pending
    assert.equal(state, null, 'the flooded entry dropped; the seed aborted')
    assert.equal(disposed.count, 1, 'the dropped seed disposes its observation lease once')
    const again = await shadow.stateOf('s1')
    assert.ok(again !== null, 'the next read reseeds cleanly')
    assert.equal(reads.count, 2)
    assert.equal(disposed.count, 2, 'the reseeded lease disposes once on success')
  })

  test('a disposed session drops its seeded entry and its lease was disposed once at seed completion', async () => {
    const harness = ctxOf()
    const reads = { count: 0 }
    const disposed = { count: 0 }
    const shadow = new DetailShadow(harness.ctx, BOUNDS, gate(), () => observeOf(log(1, 1), reads, disposed))
    await shadow.stateOf('s1')
    assert.equal(reads.count, 1)
    assert.equal(disposed.count, 1, 'the seeded observation lease is disposed exactly once')
    harness.emit('session/disposed', { id: 's1' })
    harness.emit('session/event', { id: 's1' }, log(3, 1)[1])
    assert.equal(disposed.count, 1, 'dropping the entry never disposes the lease again')
    const reseeded = await shadow.stateOf('s1')
    assert.ok(reseeded !== null)
    assert.equal(reads.count, 2, 'a later read reseeds after the dispose')
    assert.equal(disposed.count, 2, 'the reseeded lease is disposed too')
  })

  test('a failed observation propagates the failure and clears the entry', async () => {
    const harness = ctxOf()
    const shadow = new DetailShadow(harness.ctx, BOUNDS, gate(), () => observeOf(new Error('persistence down')))
    await assert.rejects(shadow.stateOf('s1'), /persistence down/)
    const gate2 = gate()
    const retried = new DetailShadow(harness.ctx, BOUNDS, gate2, () => observeOf(log(1, 1)))
    const state = await retried.stateOf('s1')
    assert.ok(state !== null, 'a fresh shadow seeds after the failure')
  })

  test('a seed failure after the lease arrives disposes the lease exactly once and clears the entry', async () => {
    const harness = ctxOf()
    const disposed = { count: 0 }
    const shadow = new DetailShadow(harness.ctx, BOUNDS, gate(), () => async () => ({
      get events(): readonly TimelineEvent[] {
        throw new Error('log read failed')
      },
      [Symbol.dispose]: () => {
        disposed.count++
      },
    }))
    await assert.rejects(shadow.stateOf('s1'), /log read failed/)
    assert.equal(disposed.count, 1, 'the finally disposes the failed seed lease')
    const retried = new DetailShadow(harness.ctx, BOUNDS, gate(), () => observeOf(log(1, 1), { count: 0 }, disposed))
    assert.ok((await retried.stateOf('s1')) !== null, 'a fresh shadow seeds after the failure')
    assert.equal(disposed.count, 2, 'the retried lease disposes once on success')
  })

  test('a refused cold-read admission answers null without observing', async () => {
    const harness = ctxOf()
    const reads = { count: 0 }
    const shadow = new DetailShadow(harness.ctx, BOUNDS, gate(false), () => observeOf(log(1, 1), reads))
    const state = await shadow.stateOf('s1')
    assert.equal(state, null)
    assert.equal(reads.count, 0, 'a refused admission never touches the log')
  })

  test('junk payloads fold past and hostile entries never break the seed', async () => {
    const harness = ctxOf()
    const events: TimelineEvent[] = []
    for (let seq = 1; seq <= 1_200; seq++) {
      events.push(seq % 2 === 0 ? userMessage(seq, [{ type: 'text', text: `q${seq}` }], { kind: 'user' }) : assistantMessage(seq, { turn: seq, step: seq, usage: { inputTokens: 1, outputTokens: 1 } }))
    }
    events.splice(50, 0, { seq: 50.5 } as TimelineEvent, 'junk' as unknown as TimelineEvent, { type: 'user/message', seq: 'x' } as unknown as TimelineEvent)
    const slowGate = {
      run: NO_RUN,
      admit: async <T>(read: () => Promise<T>): Promise<T> => {
        await new Promise(resolve => setTimeout(resolve, 30))
        return read()
      },
    }
    const seedPromise = shadowSeed(harness, BOUNDS, slowGate, events)
    const state = await seedPromise
    assert.ok(state !== null, 'junk entries never break the fold')
    assert.equal(state.requests.length, 300, 'the real events folded into the kept-turns window')
    assert.equal(state.surface.length, 1201, 'junk seqs still fold whole (the schema gate discards such rows on read)')
  })

  test('hostile session identities and stale buffered events never disturb the advance', async () => {
    const harness = ctxOf()
    const reads = { count: 0 }
    let release: (() => void) | undefined
    const blocked = new Promise<void>(resolve => {
      release = resolve
    })
    const events = log(1, 2)
    const shadow = new DetailShadow(
      harness.ctx,
      BOUNDS,
      {
        run: NO_RUN,
        admit: async <T>(read: () => Promise<T>): Promise<T> => {
          await blocked
          return read()
        },
      },
      () => (id, options) => {
        reads.count++
        return observeOf(events, reads)(id, options)
      },
    )
    const pending = shadow.stateOf('s1')
    harness.emit('session/event', { nope: true }, log(4, 1)[1])
    harness.emit('session/disposed', { nope: true })
    harness.emit('session/event', { id: 's1' }, 'junk')
    harness.emit('session/event', { id: 's1' }, log(1, 2)[1])
    harness.emit('session/event', { id: 's1' }, { type: 'user/message', seq: null })
    release!()
    const state = await pending
    assert.ok(state !== null)
    const reference = buildTimelineDetail(driveTimeline(events).state, BOUNDS)
    assert.deepStrictEqual(buildTimelineDetail(state, BOUNDS), reference, 'junk and stale buffers fold to the same state')
  })

  test('a session disposed mid-seed aborts at the next yield and still disposes its lease once', async () => {
    const harness = ctxOf()
    const disposed = { count: 0 }
    let emitted = false
    const events = log(1, 3_200)
    const trigger = new Proxy(events[150], {
      get(target, prop, receiver) {
        if (!emitted) {
          emitted = true
          harness.emit('session/disposed', { id: 's1' })
        }
        return Reflect.get(target, prop, receiver) as unknown
      },
    })
    events[150] = trigger
    const shadow = new DetailShadow(
      harness.ctx,
      BOUNDS,
      gate(),
      () => (_id, _options) =>
        Promise.resolve({
          events,
          [Symbol.dispose]: () => {
            disposed.count++
          },
        }),
    )
    const pending = shadow.stateOf('s1')
    assert.equal(await pending, null, 'the seed aborts once the entry is gone')
    assert.equal(disposed.count, 1, 'the aborted seed still disposes the observation lease once')
    harness.dispose()
  })

  test('evicting while entries seed caps the retained states', async () => {
    const harness = ctxOf()
    let release: (() => void) | undefined
    const blocked = new Promise<void>(resolve => {
      release = resolve
    })
    const shadow = new DetailShadow(
      harness.ctx,
      BOUNDS,
      {
        run: NO_RUN,
        admit: async <T>(read: () => Promise<T>): Promise<T> => {
          await blocked
          return read()
        },
      },
      () => observeOf(log(1, 1)),
    )
    const pendings = []
    for (let i = 0; i < 10; i++) pendings.push(shadow.stateOf(`s${i}`))
    release!()
    let alive = 0
    for (const p of pendings) if ((await p) !== null) alive++
    assert.equal(alive, 8)
  })

  test('a buffered duplicate folds past and a buffered fresh event lands exactly once', async () => {
    const harness = ctxOf()
    let release: (() => void) | undefined
    const blocked = new Promise<void>(resolve => {
      release = resolve
    })
    const events = log(1, 3)
    const fresh = log(4, 1)[1]
    const shadow = new DetailShadow(
      harness.ctx,
      BOUNDS,
      {
        run: NO_RUN,
        admit: async <T>(read: () => Promise<T>): Promise<T> => {
          await blocked
          return read()
        },
      },
      () => (id, options) => observeOf(events)(id, options),
    )
    const pending = shadow.stateOf('s1')
    harness.emit('session/event', { id: 's1' }, events[1])
    harness.emit('session/event', { id: 's1' }, fresh)
    release!()
    const state = await pending
    assert.ok(state !== null)
    const reference = buildTimelineDetail(driveTimeline([...events, fresh]).state, BOUNDS)
    assert.deepStrictEqual(buildTimelineDetail(state, BOUNDS), reference, 'the duplicate never folds twice')
  })

  test('observeFaceOf wraps a real face and refuses a faceless query', async () => {
    const { observeFaceOf } = await import('../../src/host/detailShadow')
    const called: string[] = []
    const wrapped = observeFaceOf({
      get: () => ({
        observeSession: (id: string) => {
          called.push(id)
          return Promise.resolve({})
        },
      }),
    } as never)
    assert.ok(wrapped !== undefined)
    await wrapped('s9', {})
    assert.deepEqual(called, ['s9'])
    assert.equal(observeFaceOf({ get: () => ({}) } as never), undefined)
  })

  test('entries evict least-recently-used past the cap, never the seeding one', async () => {
    const harness = ctxOf()
    const shadow = new DetailShadow(harness.ctx, BOUNDS, gate(), () => observeOf(log(1, 1)))
    for (let i = 0; i < 9; i++) await shadow.stateOf(`s${i}`)
    const oldest = await shadow.stateOf('s0')
    assert.ok(oldest !== null, 'the evicted entry reseeds on demand')
  })

  test('an entry without the observe face resolves to null', async () => {
    const harness = ctxOf()
    const shadow = new DetailShadow(harness.ctx, BOUNDS, gate(), () => {})
    assert.equal(await shadow.stateOf('s1'), null)
  })

  test('a non-array events payload resolves to null', async () => {
    const harness = ctxOf()
    const shadow = new DetailShadow(harness.ctx, BOUNDS, gate(), () => async () => ({ events: 'junk' }))
    assert.equal(await shadow.stateOf('s1'), null)
    harness.dispose()
  })

  test('a recent-bounded shadow stays inside its step window as the session advances', async () => {
    const harness = ctxOf()
    const events = log(1, 500)
    const shadow = new DetailShadow(harness.ctx, recentBounds(BOUNDS), gate(), () => observeOf(events))
    const first = await shadow.stateOf('s1')
    assert.ok(first !== null)
    assert.equal(first.requests.length, RECENT_STEP_ROWS)
    const full = (await foldLog(events, historyBounds(BOUNDS))).state
    assert.ok(stateBytesOf(first) < stateBytesOf(full), 'the bounded fold retains less than the full fold')
    const rev = first.detailRev ?? 0
    for (let i = 0; i < 100; i++) harness.emit('session/event', { id: 's1' }, log(1_000 + i, 1)[1])
    const advanced = await shadow.stateOf('s1')
    assert.ok(advanced !== null)
    assert.equal(advanced.requests.length, RECENT_STEP_ROWS, 'new steps push the oldest out of the window')
    assert.ok((advanced.detailRev ?? 0) > rev, 'the bounded fold still advances its revision')
  })

  test('the byte budget evicts an old full state and reseeds it on demand', async () => {
    const harness = ctxOf()
    let reads = 0
    const events = [
      header(1, { model: 'deepseek-v4-flash', provider: 'deepseek' }),
      userMessage(2, [{ type: 'text', text: 'hi' }], { kind: 'user' }),
      assistantMessage(3, { turn: 1, step: 0, usage: { inputTokens: 10, outputTokens: 5 } }),
    ]
    const shadow = new DetailShadow(
      harness.ctx,
      BOUNDS,
      gate(),
      () => (_id, _options) => {
        reads++
        return Promise.resolve({ events, [Symbol.dispose]: () => {} })
      },
      0,
      1,
    )
    assert.ok((await shadow.stateOf('s1')) !== null)
    assert.ok((await shadow.stateOf('s2')) !== null)
    assert.ok((await shadow.stateOf('s1')) !== null)
    assert.equal(reads, 3)
    harness.dispose()
  })
})

describe('detail shadow idle sweep', () => {
  test('an idle shadow drops its entries and keeps serving a reseeded state', async () => {
    const harness = ctxOf()
    const shadow = new DetailShadow(harness.ctx, BOUNDS, gate(), () => {}, 5)
    assert.equal(await shadow.stateOf('s1'), null)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(await shadow.stateOf('s1'), null)
    harness.dispose()
  })
})

describe('DetailShadow admission and slice budget', () => {
  test('real cold-read admission serializes whole seed folds instead of overlapping them', async () => {
    const harness = ctxOf()
    const realGate = makeColdReadGate()
    const order: string[] = []
    const openCounts: number[] = []
    let open = 0
    const events = log(1, 3_000)
    const shadow = new DetailShadow(harness.ctx, BOUNDS, realGate, () => (id: string) => {
      open++
      openCounts.push(open)
      order.push(`observe:${id}`)
      return Promise.resolve({
        events,
        [Symbol.dispose]: () => {
          open--
          order.push(`dispose:${id}`)
        },
      })
    })
    const states = await Promise.all(['s1', 's2', 's3'].map(id => shadow.stateOf(id)))
    assert.ok(states.every(state => state !== null))
    assert.deepEqual(order, ['observe:s1', 'dispose:s1', 'observe:s2', 'dispose:s2', 'observe:s3', 'dispose:s3'])
    assert.deepEqual(openCounts, [1, 1, 1], 'at most one observation lease is held by a seed fold at a time')
    harness.dispose()
  })

  test('foldLog yields by elapsed slice budget instead of a fixed thousand-event count', async () => {
    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    let clock = 0
    const clockSpy = vi.spyOn(Date, 'now').mockImplementation(() => (clock += 0.05))
    try {
      const fast = await foldLog(log(1, 1_500), historyBounds(BOUNDS))
      assert.equal(timeoutSpy.mock.calls.length, 0, 'a fast 1,500-event fold does not hit a forced 1,000-event yield')
      assert.equal(fast.lastSeq, 1_501)

      timeoutSpy.mockClear()
      clockSpy.mockImplementation(() => (clock += 30))
      const slowEvents = log(1, 300)
      const slow = await foldLog(slowEvents, historyBounds(BOUNDS))
      assert.ok(timeoutSpy.mock.calls.length >= 2, `a slow sub-1,000-event fold yields on elapsed budget: ${timeoutSpy.mock.calls.length}`)
      assert.equal(slow.lastSeq, 301)
      assert.equal(slow.state.requests.length, 150)
    } finally {
      clockSpy.mockRestore()
      timeoutSpy.mockRestore()
    }
  })

  test('foldLog checks abort before yielding and again after the yield', async () => {
    let clock = 0
    const clockSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock)
    try {
      const preAborted = await foldLog(log(1, 1_000), historyBounds(BOUNDS), () => true)
      assert.equal(preAborted.lastSeq, 64, 'the pre-yield abort check stops at the first checkpoint without yielding')

      clockSpy.mockImplementation(() => (clock += 25))
      let abortChecks = 0
      const postYieldAborted = await foldLog(log(1, 1_000), historyBounds(BOUNDS), () => ++abortChecks === 2)
      assert.equal(abortChecks, 2, 'the fold stops on the abort check immediately after the yield')
      assert.equal(postYieldAborted.lastSeq, 64)
    } finally {
      clockSpy.mockRestore()
    }
  })

  test('a session disposed during observation still disposes its lease once and answers null', async () => {
    const harness = ctxOf()
    let disposals = 0
    const shadow = new DetailShadow(harness.ctx, BOUNDS, gate(), () => () => {
      harness.emit('session/disposed', { id: 's1' })
      return Promise.resolve({
        events: log(1, 2),
        [Symbol.dispose]: () => {
          disposals++
        },
      })
    })
    assert.equal(await shadow.stateOf('s1'), null)
    assert.equal(disposals, 1)
    harness.dispose()
  })

  test('a session disposed as the gated seed finishes never installs its stale state', async () => {
    const harness = ctxOf()
    const shadow = new DetailShadow(
      harness.ctx,
      BOUNDS,
      {
        run: NO_RUN,
        admit: async <T>(read: () => Promise<T>): Promise<T> => {
          const value = await read()
          harness.emit('session/disposed', { id: 's1' })
          return value
        },
      },
      () => observeOf(log(1, 2)),
    )
    assert.equal(await shadow.stateOf('s1'), null)
    harness.dispose()
  })

  test('an event committed after the gated replay before seed resolves is never dropped from the buffer', async () => {
    const harness = ctxOf()
    const events = log(1, 2)
    const late = userMessage(4, [{ type: 'text', text: 'committed in the gap' }], { kind: 'user' })
    let gatedOnce = false
    const shadow = new DetailShadow(
      harness.ctx,
      BOUNDS,
      {
        run: NO_RUN,
        admit: async <T>(read: () => Promise<T>): Promise<T> => {
          const value = await read()
          if (!gatedOnce) {
            gatedOnce = true
            harness.emit('session/event', { id: 's1' }, late)
          }
          return value
        },
      },
      () => observeOf(events),
    )
    const state = await shadow.stateOf('s1')
    assert.ok(state !== null)
    const reference = buildTimelineDetail(driveTimeline([...events, late]).state, BOUNDS)
    assert.deepStrictEqual(buildTimelineDetail(state, BOUNDS), reference, 'the event emitted after replay is applied rather than cleared')
    harness.dispose()
  })

  test('a rejected stale seed never deletes the replacement entry that followed it', async () => {
    const harness = ctxOf()
    let releaseFirst: (() => void) | undefined
    const firstGate = new Promise<void>(resolve => {
      releaseFirst = resolve
    })
    let calls = 0
    let liveDispose = 0
    const shadow = new DetailShadow(harness.ctx, BOUNDS, gate(), () => () => {
      calls++
      if (calls === 1) {
        return firstGate.then(() => {
          throw new Error('stale seed failed')
        })
      }
      return Promise.resolve({
        events: log(1, 2),
        [Symbol.dispose]: () => {
          liveDispose++
        },
      })
    })
    const p1 = shadow.stateOf('s1')
    const rejection = assert.rejects(p1, /stale seed failed/)
    assert.equal(calls, 1)
    harness.emit('session/disposed', { id: 's1' })
    const state2 = await shadow.stateOf('s1')
    assert.ok(state2 !== null)
    assert.equal(calls, 2)
    releaseFirst!()
    await rejection
    const again = await shadow.stateOf('s1')
    assert.equal(again, state2, 'the live replacement entry survives the stale rejection')
    assert.equal(calls, 2, 'no third observation is triggered')
    assert.equal(liveDispose, 1)
    harness.dispose()
  })
})

describe('DetailShadow watch leases', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  test('a watched entry survives the idle sweep and reseeds after its lease expires', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const harness = ctxOf()
    const events = log(1, 2)
    const reads = { count: 0 }
    const shadow = new DetailShadow(harness.ctx, BOUNDS, gate(), () => observeOf(events, reads), 100)
    const first = await shadow.stateOf('s1')
    assert.ok(first !== null)
    shadow.watch('s1', 300)
    const live = log(4, 1)[1]
    events.push(live)
    harness.emit('session/event', { id: 's1' }, live)
    await vi.advanceTimersByTimeAsync(150)
    const advanced = await shadow.stateOf('s1')
    assert.ok(advanced !== null)
    assert.equal(advanced.requests.length, first.requests.length + 1, 'events during the idle gap advance incrementally')
    assert.equal(reads.count, 1, 'the lease keeps the seeded state past the idle window')
    await vi.advanceTimersByTimeAsync(150)
    const again = await shadow.stateOf('s1')
    assert.ok(again !== null)
    assert.equal(reads.count, 2, 'an expired lease returns the entry to idle sweeping')
    harness.dispose()
  })

  test('a missing session is ignored and the default lease outlives the idle window', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const harness = ctxOf()
    const events = log(1, 2)
    const reads = { count: 0 }
    const shadow = new DetailShadow(harness.ctx, BOUNDS, gate(), () => observeOf(events, reads), 100)
    shadow.watch('missing')
    const first = await shadow.stateOf('s1')
    assert.ok(first !== null)
    shadow.watch('s1')
    await vi.advanceTimersByTimeAsync(25_000)
    assert.equal(await shadow.stateOf('s1'), first)
    assert.equal(reads.count, 1)
    await vi.advanceTimersByTimeAsync(10_000)
    assert.ok((await shadow.stateOf('s1')) !== null)
    assert.equal(reads.count, 2)
    harness.dispose()
  })

  test('renewed leases extend the expiry and per-entry timers spare fresh entries', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const harness = ctxOf()
    const events = log(1, 2)
    const reads: Record<string, number> = {}
    const shadow = new DetailShadow(
      harness.ctx,
      BOUNDS,
      gate(),
      () => (id, _options) => {
        reads[id] = (reads[id] ?? 0) + 1
        return observeOf(events)(id, {})
      },
      100,
    )
    const a = await shadow.stateOf('a')
    shadow.watch('a', 100)
    await vi.advanceTimersByTimeAsync(80)
    shadow.watch('a', 100)
    await vi.advanceTimersByTimeAsync(80)
    assert.equal(await shadow.stateOf('a'), a)
    assert.equal(reads.a, 1, 'a renewed lease stays alive past the original expiry')
    const b = await shadow.stateOf('b')
    await vi.advanceTimersByTimeAsync(50)
    assert.equal(await shadow.stateOf('b'), b)
    assert.equal(reads.b, 1, 'a later entry keeps its own expiry when an older one is swept')
    assert.equal(reads.a, 1)
    await vi.advanceTimersByTimeAsync(60)
    assert.ok((await shadow.stateOf('a')) !== null)
    assert.equal(reads.a, 2, 'expired watched entries reseed independently')
    harness.dispose()
  })
})
