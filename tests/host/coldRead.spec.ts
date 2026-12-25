import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { describe, test, vi } from 'vitest'
import { type HeapReading, heapHasHeadroom, makeColdReadGate, v8HeapReading } from '../../src/host/coldRead'

const v8Heap = vi.hoisted(() => ({ used: 100, limit: 1000, calls: 0 }))
await vi.mock('node:v8', () => ({
  getHeapStatistics: () => {
    v8Heap.calls++
    return { used_heap_size: v8Heap.used, heap_size_limit: v8Heap.limit }
  },
}))

const LOW: HeapReading = { used: 100, limit: 1000 }
const HIGH: HeapReading = { used: 800, limit: 1000 }

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => {
    resolve = r
  })
  return { promise, resolve }
}

describe('makeColdReadGate', () => {
  test('concurrent reads run one at a time, in queue order', async () => {
    const gate = makeColdReadGate(() => LOW)
    const order: string[] = []
    let active = 0
    let maxActive = 0
    const task =
      (name: string, gate2?: Promise<string>): (() => Promise<string>) =>
      async () => {
        active++
        maxActive = Math.max(maxActive, active)
        order.push(`${name}:start`)
        const value = await (gate2 ?? Promise.resolve(name))
        order.push(`${name}:end`)
        active--
        return value
      }
    const blocker = deferred<string>()
    const first = gate.admit(task('a', blocker.promise))
    const second = gate.admit(task('b'))
    const third = gate.admit(task('c'))
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.deepEqual(order, ['a:start'], 'the queued reads wait for the front')
    blocker.resolve('A')
    assert.deepEqual(await Promise.all([first, second, third]), ['A', 'b', 'c'])
    assert.deepEqual(order, ['a:start', 'a:end', 'b:start', 'b:end', 'c:start', 'c:end'])
    assert.equal(maxActive, 1, 'never two reads in flight')
  })

  test('foreground reads overtake queued background work without overtaking the active read', async () => {
    const gate = makeColdReadGate(() => LOW)
    const order: string[] = []
    const blocker = deferred<string>()
    const task = (name: string, wait?: Promise<string>) => async () => {
      order.push(`${name}:start`)
      const value = await (wait ?? Promise.resolve(name))
      order.push(`${name}:end`)
      return value
    }
    const active = gate.admit(task('background-a', blocker.promise), { priority: 'background' })
    const queued = gate.admit(task('background-b'), { priority: 'background' })
    const foreground = gate.admit(task('foreground'))
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.deepEqual(order, ['background-a:start'])
    blocker.resolve('a')
    assert.deepEqual(await Promise.all([active, queued, foreground]), ['a', 'background-b', 'foreground'])
    assert.deepEqual(order, ['background-a:start', 'background-a:end', 'foreground:start', 'foreground:end', 'background-b:start', 'background-b:end'])
  })

  test('the waiting queue rejects overflow without running the read', async () => {
    const gate = makeColdReadGate(() => LOW)
    const blocker = deferred<string>()
    const active = gate.admit(() => blocker.promise)
    const waiting = Array.from({ length: 64 }, () => gate.admit(async () => 'ok'))
    let overflowRan = false
    const overflow = gate.admit(async () => {
      overflowRan = true
      return 'overflow'
    })
    blocker.resolve('done')
    assert.equal(await active, 'done')
    assert.deepEqual(
      await Promise.all(waiting),
      Array.from({ length: 64 }, () => 'ok'),
    )
    assert.equal(await overflow, undefined)
    assert.equal(overflowRan, false)
  })

  test('the headroom check runs at the front of the queue, and its two-thirds boundary is strict', async () => {
    let reading = LOW
    const gate = makeColdReadGate(() => reading)
    const blocker = deferred<string>()
    let started = false
    const first = gate.admit(async () => {
      started = true
      const value = await blocker.promise
      return value
    })
    let ran = 0
    const second = gate.admit(async () => {
      ran++
      return 'b'
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.ok(started, 'the front read started under the low reading')
    reading = HIGH
    blocker.resolve('a')
    assert.equal(await first, 'a', 'the running read settles normally')
    assert.equal(await second, undefined, 'the queued read meets the hot heap at its turn')
    assert.equal(await gate.admit(async () => 'skipped'), undefined, 'a read requested under pressure never starts')
    assert.equal(ran, 0)
    reading = LOW
    assert.equal(await gate.admit(async () => 'c'), 'c')
    const at = makeColdReadGate(() => ({ used: 200, limit: 300 }))
    assert.equal(await at.admit(async () => 'x'), undefined)
    const below = makeColdReadGate(() => ({ used: 199, limit: 300 }))
    assert.equal(await below.admit(async () => 'x'), 'x')
  })

  test('a hostile or garbage probe fails open', async () => {
    const throwing = makeColdReadGate(() => {
      throw new Error('hostile meter')
    })
    assert.equal(await throwing.admit(async () => 'x'), 'x')
    for (const junk of [
      { used: Number.NaN, limit: 1000 },
      { used: 100, limit: Number.NaN },
      { used: 100, limit: 0 },
      { used: 100, limit: -1 },
    ]) {
      const gate = makeColdReadGate(() => junk)
      assert.equal(await gate.admit(async () => 'x'), 'x', `junk reading ${JSON.stringify(junk)} admits`)
    }
  })

  test('a rejecting read propagates and the queue survives it', async () => {
    const gate = makeColdReadGate(() => LOW)
    const failure = gate.admit(async (): Promise<string> => {
      throw new Error('fold exploded')
    })
    await assert.rejects(failure, /fold exploded/)
    assert.equal(await gate.admit(async () => 'after'), 'after', 'the next read still runs')
  })

  test('the default reading is the process’s own V8 heap', async () => {
    v8Heap.used = 100
    v8Heap.limit = 1000
    assert.equal(await makeColdReadGate().admit(async () => 'x'), 'x')
    assert.ok(v8Heap.calls > 0, 'the default probe reads node:v8 heap statistics')
    v8Heap.used = 800
    assert.equal(await makeColdReadGate().admit(async () => 'x'), undefined, 'the default probe applies the two-thirds ceiling')
  })
})

const lowProbe = (): HeapReading => LOW
const highProbe = (): HeapReading => HIGH
const okText = 'ok'
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const textRead =
  (value: string): (() => Promise<string>) =>
  async () =>
    value

async function measurePeakConcurrency(gate: ReturnType<typeof makeColdReadGate>, count: number): Promise<number> {
  let active = 0
  let peak = 0
  const jobs = Array.from({ length: count }, (_, i) =>
    gate.run(async () => {
      active += 1
      peak = Math.max(peak, active)
      await sleep(8)
      active -= 1
      return i
    }),
  )
  await Promise.all(jobs)
  return peak
}

describe('cold read run lane and admission rules', () => {
  test('run resolves values with a live signal and respects maxConcurrent 1 and 2', async () => {
    const gateOne = makeColdReadGate(lowProbe, { maxConcurrent: 1 })
    let sawAbortedSignal = false
    const r = await gateOne.run(async signal => {
      sawAbortedSignal = signal.aborted
      return 'value-one'
    })
    assert.deepEqual(r, { kind: 'value', value: 'value-one' })
    assert.equal(sawAbortedSignal, false)
    assert.equal(await measurePeakConcurrency(gateOne, 6), 1)
    const gateTwo = makeColdReadGate(lowProbe, { maxConcurrent: 2 })
    assert.equal(await measurePeakConcurrency(gateTwo, 6), 2)
  })

  test('default burst limit four yields to legacy foreground after four run foreground starts', async () => {
    const gate = makeColdReadGate(lowProbe, { maxConcurrent: 1 })
    const order: string[] = []
    const blocker = deferred<string>()
    const active = gate.admit(() => blocker.promise)
    const jobs: Promise<unknown>[] = []
    for (let i = 0; i < 6; i++) {
      jobs.push(
        gate.admit(async () => {
          order.push(`L${i}`)
          return i
        }),
      )
    }
    for (let i = 0; i < 10; i++) {
      jobs.push(
        gate.run(async () => {
          order.push(`R${i}`)
          return i
        }),
      )
    }
    blocker.resolve('release')
    await Promise.all([active, ...jobs])
    assert.deepEqual(order.slice(0, 10), ['R0', 'R1', 'R2', 'R3', 'L0', 'R4', 'R5', 'R6', 'R7', 'L1'])
    assert.equal(order.length, 16)
  })

  test('custom burst limit one and clamped zero alternate strictly while Infinity never yields', async () => {
    const runLane = async (maxConsecutiveRunFg: number): Promise<string[]> => {
      const gate = makeColdReadGate(lowProbe, { maxConcurrent: 1, maxConsecutiveRunFg })
      const order: string[] = []
      const blocker = deferred<string>()
      const b = gate.admit(() => blocker.promise)
      const pL1 = gate.admit(async () => {
        order.push('L0')
        return 'L0'
      })
      const pL2 = gate.admit(async () => {
        order.push('L1')
        return 'L1'
      })
      const pR1 = gate.run(async () => {
        order.push('R0')
        return 'R0'
      })
      const pR2 = gate.run(async () => {
        order.push('R1')
        return 'R1'
      })
      blocker.resolve('go')
      await Promise.all([b, pL1, pL2, pR1, pR2])
      return order
    }
    assert.deepEqual(await runLane(1), ['R0', 'L0', 'R1', 'L1'])
    assert.deepEqual(await runLane(0), ['R0', 'L0', 'R1', 'L1'])
    assert.deepEqual(await runLane(Number.POSITIVE_INFINITY), ['R0', 'R1', 'L0', 'L1'])
  })

  test('runForegroundBoost false uses priority FIFO and pure background queues use insertion FIFO', async () => {
    const gate = makeColdReadGate(lowProbe, { runForegroundBoost: false })
    const order: string[] = []
    const blocker = deferred<string>()
    const b = gate.admit(() => blocker.promise)
    const bg = gate.run(
      async () => {
        order.push('bg')
        return 'bg'
      },
      { priority: 'background' },
    )
    const lg = gate.admit(async () => {
      order.push('legacy')
      return 'legacy'
    })
    const rf = gate.run(async () => {
      order.push('run')
      return 'run'
    })
    blocker.resolve('go')
    await Promise.all([b, bg, lg, rf])
    assert.deepEqual(order, ['legacy', 'run', 'bg'])

    const bgOnly = makeColdReadGate(lowProbe, { maxConcurrent: 1 })
    const bgOrder: string[] = []
    const bgBlock = deferred<string>()
    const bRun = bgOnly.run(
      async () => {
        await bgBlock.promise
        bgOrder.push('active-bg')
        return 'active-bg'
      },
      { priority: 'background' },
    )
    const q1 = bgOnly.run(
      async () => {
        bgOrder.push('bg1')
        return 1
      },
      { priority: 'background' },
    )
    const q2 = bgOnly.admit(
      async () => {
        bgOrder.push('bg2')
        return 2
      },
      { priority: 'background' },
    )
    const q3 = bgOnly.run(
      async () => {
        bgOrder.push('bg3')
        return 3
      },
      { priority: 'background' },
    )
    bgBlock.resolve('go')
    await Promise.all([bRun, q1, q2, q3])
    assert.deepEqual(bgOrder, ['active-bg', 'bg1', 'bg2', 'bg3'])

    const noboostBg = makeColdReadGate(lowProbe, { runForegroundBoost: false, maxConcurrent: 1 })
    const nbOrder: string[] = []
    const nbBlock = deferred<string>()
    const nbB = noboostBg.run(async () => nbBlock.promise, { priority: 'background' })
    const nb1 = noboostBg.run(
      async () => {
        nbOrder.push('n1')
        return 1
      },
      { priority: 'background' },
    )
    const nb2 = noboostBg.run(
      async () => {
        nbOrder.push('n2')
        return 2
      },
      { priority: 'background' },
    )
    nbBlock.resolve('go')
    await Promise.all([nbB, nb1, nb2])
    assert.deepEqual(nbOrder, ['n1', 'n2'])
  })

  test('lane priority places run foreground then legacy foreground then background within burst budget', async () => {
    const gate = makeColdReadGate(lowProbe, { maxConcurrent: 1, maxConsecutiveRunFg: 8 })
    const order: string[] = []
    const blocker = deferred<string>()
    const b = gate.admit(() => blocker.promise)
    const b1 = gate.run(
      async () => {
        order.push('bg-run')
        return 'bg-run'
      },
      { priority: 'background' },
    )
    const l1 = gate.admit(async () => {
      order.push('legacy-fg')
      return 'legacy-fg'
    })
    const b2 = gate.admit(
      async () => {
        order.push('bg-legacy')
        return 'bg-legacy'
      },
      { priority: 'background' },
    )
    const r1 = gate.run(async () => {
      order.push('run-fg')
      return 'run-fg'
    })
    blocker.resolve('go')
    await Promise.all([b, b1, l1, b2, r1])
    assert.deepEqual(order, ['run-fg', 'legacy-fg', 'bg-run', 'bg-legacy'])
  })

  test('run foreground and background and legacy waiting caps stay independent under mixed queue', async () => {
    const gate = makeColdReadGate(lowProbe, { maxConcurrent: 1, maxTotalWaiting: 40, maxForegroundWaiting: 2, maxBackgroundWaiting: 2, legacyMaxWaiting: 5 })
    const blocker = deferred<string>()
    const b = gate.admit(() => blocker.promise)
    const acceptedLegacy: Promise<unknown>[] = []
    for (let i = 0; i < 5; i++) acceptedLegacy.push(gate.admit(textRead(`leg-${i}`)))
    let rejectedLegacyRan = false
    const overflowLegacy = gate.admit(async () => {
      rejectedLegacyRan = true
      return 'overflow-legacy'
    })
    assert.equal(await overflowLegacy, undefined)
    assert.equal(rejectedLegacyRan, false)

    const runFgA = gate.run(textRead('fg-a'))
    const runFgB = gate.run(textRead('fg-b'))
    const overflowFg = await gate.run(textRead('fg-overflow'))
    assert.deepEqual(overflowFg, { kind: 'busy', reason: 'queue' })

    const runBgA = gate.run(textRead('bg-a'), { priority: 'background' })
    const runBgB = gate.run(textRead('bg-b'), { priority: 'background' })
    const overflowBg = await gate.run(textRead('bg-overflow'), { priority: 'background' })
    assert.deepEqual(overflowBg, { kind: 'busy', reason: 'queue' })

    const bgZeroGate = makeColdReadGate(lowProbe, { maxBackgroundWaiting: 0 })
    assert.deepEqual(await bgZeroGate.run(textRead('never'), { priority: 'background' }), { kind: 'busy', reason: 'queue' })
    const legZeroGate = makeColdReadGate(lowProbe, { legacyMaxWaiting: 0 })
    assert.equal(await legZeroGate.admit(textRead('never-leg')), undefined)

    blocker.resolve('go')
    const settled = await Promise.all([b, ...acceptedLegacy, runFgA, runFgB, runBgA, runBgB])
    assert.equal(settled.length, 10)
    assert.deepEqual(await gate.run(textRead('after-drain')), { kind: 'value', value: 'after-drain' })
    assert.equal(rejectedLegacyRan, false)
  })

  test('maxTotalWaiting total queue cap rejects both run and admit and recovers after drain', async () => {
    const gate = makeColdReadGate(lowProbe, { maxConcurrent: 1, maxTotalWaiting: 3, maxForegroundWaiting: 50, legacyMaxWaiting: 50 })
    const blocker = deferred<string>()
    const b = gate.admit(() => blocker.promise)
    const q1 = gate.admit(textRead('l1'))
    const q2 = gate.run(textRead('r1'))
    const q3 = gate.run(textRead('r2'))
    assert.deepEqual(await gate.run(textRead('r-overflow')), { kind: 'busy', reason: 'queue' })
    assert.equal(await gate.admit(textRead('l-overflow')), undefined)
    blocker.resolve('go')
    const values = await Promise.all([b, q1, q2, q3])
    assert.deepEqual(values, ['go', 'l1', { kind: 'value', value: 'r1' }, { kind: 'value', value: 'r2' }])
    assert.deepEqual(await gate.run(textRead('r-after')), { kind: 'value', value: 'r-after' })
    assert.equal(await gate.admit(textRead('l-after')), 'l-after')
  })
})

describe('cold read run timeouts and slot lifetime', () => {
  test('queued run jobs time out with wait stage and free their queue slots for later jobs', async () => {
    const gate = makeColdReadGate(lowProbe, { maxConcurrent: 1, maxForegroundWaiting: 2 })
    const blocker = deferred<string>()
    const b = gate.admit(() => blocker.promise)
    let expiredRan = false
    const expired = await gate.run(
      async () => {
        expiredRan = true
        return 'never'
      },
      { waitTimeoutMs: 15, runTimeoutMs: 500 },
    )
    assert.deepEqual(expired, { kind: 'busy', reason: 'timeout', stage: 'wait' })
    assert.equal(expiredRan, false)
    const next1 = gate.run(textRead('next-1'), { waitTimeoutMs: 500 })
    const next2 = gate.run(textRead('next-2'), { waitTimeoutMs: 500 })
    blocker.resolve('go')
    assert.deepEqual(await b, 'go')
    assert.deepEqual(await Promise.all([next1, next2]), [
      { kind: 'value', value: 'next-1' },
      { kind: 'value', value: 'next-2' },
    ])
    assert.equal(expiredRan, false)
  })

  test('zero wait and run timeouts are honored at the exact zero boundary', async () => {
    const gate = makeColdReadGate(lowProbe, { maxConcurrent: 1 })
    const blocker = deferred<string>()
    const b = gate.admit(() => blocker.promise)
    const waitZero = await gate.run(textRead('wait-zero'), { waitTimeoutMs: 0 })
    assert.deepEqual(waitZero, { kind: 'busy', reason: 'timeout', stage: 'wait' })
    blocker.resolve('go')
    await b
    const runZero = await gate.run(
      async () => {
        await sleep(30)
        return 'too-late'
      },
      { runTimeoutMs: 0 },
    )
    assert.deepEqual(runZero, { kind: 'busy', reason: 'timeout', stage: 'run' })
    await sleep(35)
  })

  test('dequeue from queue clears pending waitTimeout so longer read is not aborted by it', async () => {
    const gate = makeColdReadGate(lowProbe, { maxConcurrent: 1 })
    const blocker = deferred<string>()
    const b = gate.admit(() => blocker.promise)
    let signalAborted = false
    const p = gate.run(
      async sig => {
        sig.addEventListener(
          'abort',
          () => {
            signalAborted = true
          },
          { once: true },
        )
        await sleep(30)
        return 'completed'
      },
      { waitTimeoutMs: 12 },
    )
    await sleep(3)
    blocker.resolve('go')
    assert.deepEqual(await b, 'go')
    assert.deepEqual(await p, { kind: 'value', value: 'completed' })
    await sleep(25)
    assert.equal(signalAborted, false)
  })

  test('running run timeout resolves with run stage and holds slot until physical read ends', async () => {
    const gate = makeColdReadGate(lowProbe, { maxConcurrent: 1 })
    const order: string[] = []
    let sawJobSignalAbort = false
    const first = gate.run(
      async sig => {
        sig.addEventListener(
          'abort',
          () => {
            sawJobSignalAbort = true
          },
          { once: true },
        )
        order.push('r1:start')
        await sleep(60)
        order.push('r1:end')
        return 'late-finish'
      },
      { runTimeoutMs: 10 },
    )
    const second = gate.run(async () => {
      order.push('r2:start')
      return 'r2'
    })
    assert.deepEqual(await first, { kind: 'busy', reason: 'timeout', stage: 'run' })
    assert.equal(sawJobSignalAbort, true)
    await sleep(15)
    assert.deepEqual(order, ['r1:start'])
    assert.deepEqual(await second, { kind: 'value', value: 'r2' })
    assert.deepEqual(order, ['r1:start', 'r1:end', 'r2:start'])
  })

  test('runTimeoutMs is cleared on fast completion and invalid timeout values are ignored', async () => {
    const gate = makeColdReadGate(lowProbe)
    let abortedLater = false
    const fast = await gate.run(
      async sig => {
        sig.addEventListener(
          'abort',
          () => {
            abortedLater = true
          },
          { once: true },
        )
        await sleep(2)
        return 'fast-done'
      },
      { runTimeoutMs: 20 },
    )
    assert.deepEqual(fast, { kind: 'value', value: 'fast-done' })
    await sleep(35)
    assert.equal(abortedLater, false)

    for (const bad of [Number.NaN, -5, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const res = await gate.run(textRead('valid-timeout-ignored'), { runTimeoutMs: bad, waitTimeoutMs: bad })
      assert.deepEqual(res, { kind: 'value', value: 'valid-timeout-ignored' })
    }
  })

  test('maxConcurrent normalizes zero negative NaN Infinity and fractional values', async () => {
    for (const raw of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      const gate = makeColdReadGate(lowProbe, { maxConcurrent: raw })
      assert.equal(await measurePeakConcurrency(gate, 5), 1)
    }
    const fractional = makeColdReadGate(lowProbe, { maxConcurrent: 2.8 })
    assert.equal(await measurePeakConcurrency(fractional, 6), 2)
  })
})

describe('cold read run external signals and settlement races', () => {
  test('pre-aborted external signal resolves aborted immediately without touching queue or read', async () => {
    const gate = makeColdReadGate(lowProbe)
    const ac = new AbortController()
    ac.abort()
    let ran = false
    const res = await gate.run(
      async () => {
        ran = true
        return 'never'
      },
      { signal: ac.signal },
    )
    assert.deepEqual(res, { kind: 'aborted' })
    assert.equal(ran, false)
    assert.deepEqual(await gate.run(textRead('still-works')), { kind: 'value', value: 'still-works' })
  })

  test('queued external abort leaves queue, frees foreground capacity and removes listeners', async () => {
    const gate = makeColdReadGate(lowProbe, { maxConcurrent: 1, maxForegroundWaiting: 1 })
    const blocker = deferred<string>()
    const b = gate.admit(() => blocker.promise)
    const ac = new AbortController()
    let queuedRan = false
    let settles = 0
    const qp = gate
      .run(
        async () => {
          queuedRan = true
          return 'never-queued'
        },
        { signal: ac.signal, waitTimeoutMs: 30 },
      )
      .then(r => {
        settles += 1
        return r
      })
    assert.deepEqual(await gate.run(textRead('rejected-at-cap')), { kind: 'busy', reason: 'queue' })
    ac.abort()
    assert.deepEqual(await qp, { kind: 'aborted' })
    assert.equal(getEventListeners(ac.signal, 'abort').length, 0)
    const acceptedAgain = gate.run(textRead('accepted-after-abort'), { runTimeoutMs: 100 })
    blocker.resolve('go')
    assert.deepEqual(await b, 'go')
    assert.deepEqual(await acceptedAgain, { kind: 'value', value: 'accepted-after-abort' })
    await sleep(40)
    assert.equal(queuedRan, false)
    assert.equal(settles, 1)
  })

  test('running external abort resolves aborted early and ignores late resolve and late reject cleanly', async () => {
    let unhandled = 0
    const onUnhandled = (): void => {
      unhandled += 1
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const gate = makeColdReadGate(lowProbe)
      const ac1 = new AbortController()
      let jobSignalAborted1 = false
      let settles1 = 0
      const p1 = gate
        .run(
          async sig => {
            sig.addEventListener(
              'abort',
              () => {
                jobSignalAborted1 = true
              },
              { once: true },
            )
            await sleep(30)
            return 'late-value'
          },
          { signal: ac1.signal },
        )
        .then(r => {
          settles1 += 1
          return r
        })
      await sleep(3)
      ac1.abort()
      assert.deepEqual(await p1, { kind: 'aborted' })
      assert.equal(jobSignalAborted1, true)
      assert.equal(getEventListeners(ac1.signal, 'abort').length, 0)
      await sleep(35)
      assert.equal(settles1, 1)

      const ac2 = new AbortController()
      const failure = new Error('late failure after external abort')
      let settles2 = 0
      const p2 = gate
        .run(
          async () => {
            await sleep(25)
            throw failure
          },
          { signal: ac2.signal },
        )
        .then(r => {
          settles2 += 1
          return r
        })
      await sleep(3)
      ac2.abort()
      assert.deepEqual(await p2, { kind: 'aborted' })
      await sleep(45)
      assert.equal(settles2, 1)
      assert.equal(unhandled, 0)
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  test('external abort on running job retains concurrency slot until physical read finishes', async () => {
    const gate = makeColdReadGate(lowProbe, { maxConcurrent: 1 })
    const order: string[] = []
    let active = 0
    let maxActive = 0
    const ac = new AbortController()
    const p1 = gate.run(
      async () => {
        active += 1
        maxActive = Math.max(maxActive, active)
        order.push('s1:start')
        await sleep(50)
        order.push('s1:end')
        active -= 1
        return 's1'
      },
      { signal: ac.signal },
    )
    const p2 = gate.run(async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      order.push('s2:start')
      active -= 1
      return 's2'
    })
    await sleep(5)
    ac.abort()
    assert.deepEqual(await p1, { kind: 'aborted' })
    await sleep(10)
    assert.deepEqual(order, ['s1:start'])
    assert.deepEqual(await p2, { kind: 'value', value: 's2' })
    assert.equal(maxActive, 1)
    assert.deepEqual(order, ['s1:start', 's1:end', 's2:start'])
  })

  test('run timeout aborting internal signal with reentrant external abort settles once deterministically', async () => {
    const gate = makeColdReadGate(lowProbe)
    const external = new AbortController()
    const res = await gate.run(
      async jobSig => {
        jobSig.addEventListener(
          'abort',
          () => {
            external.abort()
          },
          { once: true },
        )
        await sleep(35)
        return 'resolved-after-both'
      },
      { signal: external.signal, runTimeoutMs: 8 },
    )
    assert.deepEqual(res, { kind: 'aborted' })
    assert.equal(getEventListeners(external.signal, 'abort').length, 0)
    await sleep(40)
  })

  test('reentrant external abort inside heap probe triggers callerSettled pump guard and continues', async () => {
    const external = new AbortController()
    let armed = false
    const reading = (): HeapReading => {
      if (armed) {
        armed = false
        external.abort()
      }
      return LOW
    }
    const gate = makeColdReadGate(reading, { maxConcurrent: 1 })
    const blocker = deferred<string>()
    const b = gate.admit(() => blocker.promise)
    let targetReadCalls = 0
    const target = gate.run(
      async () => {
        targetReadCalls += 1
        return 'should-not-run'
      },
      { signal: external.signal, runTimeoutMs: 200 },
    )
    const follower = gate.run(textRead('follower-ok'))
    armed = true
    blocker.resolve('go')
    assert.deepEqual(await b, 'go')
    assert.deepEqual(await target, { kind: 'aborted' })
    assert.equal(targetReadCalls, 0)
    assert.deepEqual(await follower, { kind: 'value', value: 'follower-ok' })
    assert.equal(getEventListeners(external.signal, 'abort').length, 0)
  })

  test('shared external signal abort cleans every listener and settles mixed queued and running jobs', async () => {
    const gate = makeColdReadGate(lowProbe, { maxConcurrent: 2, maxForegroundWaiting: 40 })
    const shared = new AbortController()
    let activeReads = 0
    let maxActive = 0
    const jobs = Array.from({ length: 10 }, (_, i) =>
      gate.run(
        async () => {
          activeReads += 1
          maxActive = Math.max(maxActive, activeReads)
          try {
            await sleep(50)
            return `job-${i}`
          } finally {
            activeReads -= 1
          }
        },
        { signal: shared.signal, runTimeoutMs: 500 },
      ),
    )
    await sleep(5)
    assert.ok(getEventListeners(shared.signal, 'abort').length > 0)
    shared.abort()
    const results = await Promise.all(jobs)
    for (const r of results) assert.deepEqual(r, { kind: 'aborted' })
    assert.equal(getEventListeners(shared.signal, 'abort').length, 0)
    await sleep(60)
    assert.equal(activeReads, 0)
    assert.equal(maxActive, 2)
  })

  test('late external abort after normal completion does not change settled result', async () => {
    const gate = makeColdReadGate(lowProbe)
    const ac = new AbortController()
    let settles = 0
    const r = await gate
      .run(async () => 'settled-value', { signal: ac.signal })
      .then(value => {
        settles += 1
        return value
      })
    ac.abort()
    await sleep(10)
    assert.deepEqual(r, { kind: 'value', value: 'settled-value' })
    assert.equal(settles, 1)
  })
})

describe('cold read run errors heap guards and probes', () => {
  test('run preserves thrown error identity for synchronous throw and async rejection and recovers', async () => {
    const gate = makeColdReadGate(lowProbe)
    const syncErr = new Error('sync throw payload')
    const rSync = await gate.run(() => {
      throw syncErr
    })
    if (rSync.kind !== 'error') assert.fail('expected error result from sync throw')
    assert.equal(rSync.error, syncErr)

    const asyncErr = new Error('async reject payload')
    const rAsync = await gate.run(async (): Promise<string> => {
      throw asyncErr
    })
    if (rAsync.kind !== 'error') assert.fail('expected error result from async reject')
    assert.equal(rAsync.error, asyncErr)
    assert.deepEqual(await gate.run(textRead('healthy-again')), { kind: 'value', value: 'healthy-again' })
  })

  test('late rejection after run timeout maps to timeout without unhandled rejection', async () => {
    let unhandled = 0
    const onUnhandled = (): void => {
      unhandled += 1
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const gate = makeColdReadGate(lowProbe)
      const boom = new Error('late reject after timeout')
      const r = await gate.run(
        async () => {
          await sleep(25)
          throw boom
        },
        { runTimeoutMs: 5 },
      )
      assert.deepEqual(r, { kind: 'busy', reason: 'timeout', stage: 'run' })
      await sleep(40)
      assert.equal(unhandled, 0)
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  test('heap pressure at turn sweeps queued run to busy heap and legacy to undefined then recovers', async () => {
    let current = LOW
    const gate = makeColdReadGate(() => current, { maxConcurrent: 1 })
    const blocker = deferred<string>()
    const b = gate.admit(() => blocker.promise)
    let queuedRuns = 0
    const l1 = gate.admit(textRead('leg-h1'))
    const l2 = gate.admit(textRead('leg-h2'))
    const r1 = gate.run(async () => {
      queuedRuns += 1
      return 'run-h1'
    })
    const r2 = gate.run(async () => {
      queuedRuns += 1
      return 'run-h2'
    })
    current = HIGH
    blocker.resolve('go')
    assert.deepEqual(await b, 'go')
    assert.deepEqual(await Promise.all([l1, l2]), [undefined, undefined])
    assert.deepEqual(await Promise.all([r1, r2]), [
      { kind: 'busy', reason: 'heap' },
      { kind: 'busy', reason: 'heap' },
    ])
    assert.equal(queuedRuns, 0)
    assert.deepEqual(await gate.run(textRead('heap-skipped-immediate')), { kind: 'busy', reason: 'heap' })
    current = LOW
    assert.deepEqual(await gate.run(textRead('recovered')), { kind: 'value', value: 'recovered' })
  })

  test('heapHasHeadroom fails open on junk or throwing probes and keeps two-thirds ceiling strict', async () => {
    assert.equal(heapHasHeadroom(lowProbe), true)
    assert.equal(heapHasHeadroom(highProbe), false)
    assert.equal(
      heapHasHeadroom(() => ({ used: 200, limit: 300 })),
      false,
    )
    assert.equal(
      heapHasHeadroom(() => ({ used: 199, limit: 300 })),
      true,
    )
    for (const junk of [
      { used: Number.NaN, limit: 1000 },
      { used: 100, limit: Number.NaN },
      { used: 100, limit: 0 },
      { used: 100, limit: -10 },
      { used: Number.POSITIVE_INFINITY, limit: 100 },
      { used: 10, limit: Number.POSITIVE_INFINITY },
    ]) {
      assert.equal(
        heapHasHeadroom(() => junk),
        true,
      )
      const expected = { kind: 'value', value: `junk-${junk.used}-${junk.limit}` }
      assert.deepEqual(await makeColdReadGate(() => junk).run(textRead(expected.value)), expected)
    }
    const hostile = (): HeapReading => {
      throw new Error('hostile heap meter')
    }
    assert.equal(heapHasHeadroom(hostile), true)
    assert.deepEqual(await makeColdReadGate(hostile).run(textRead('fail-open-run')), { kind: 'value', value: 'fail-open-run' })
  })

  test('v8HeapReading and default gate options read V8 statistics and apply defaults', async () => {
    const savedUsed = v8Heap.used
    const savedLimit = v8Heap.limit
    try {
      v8Heap.used = 120
      v8Heap.limit = 2000
      const callsBefore = v8Heap.calls
      assert.deepEqual(v8HeapReading(), { used: 120, limit: 2000 })
      assert.equal(v8Heap.calls, callsBefore + 1)
      v8Heap.used = 100
      v8Heap.limit = 1000
      assert.deepEqual(await makeColdReadGate().run(textRead('default-gate-run')), { kind: 'value', value: 'default-gate-run' })
      assert.deepEqual(await makeColdReadGate(lowProbe).run(textRead('default-run-options')), { kind: 'value', value: 'default-run-options' })
      assert.equal(await makeColdReadGate(lowProbe).admit(textRead('default-admit-options')), 'default-admit-options')
    } finally {
      v8Heap.used = savedUsed
      v8Heap.limit = savedLimit
    }
  })

  test('idle gate and back-to-back sequential runs leave queue empty and unref timers cleaned', async () => {
    const gate = makeColdReadGate(lowProbe, { maxConcurrent: 1 })
    for (let i = 0; i < 8; i++) {
      const r = await gate.run(async () => `seq-${i}`, { runTimeoutMs: 100, waitTimeoutMs: 100 })
      assert.deepEqual(r, { kind: 'value', value: `seq-${i}` })
    }
    const zeroValues = await Promise.all([gate.run(textRead(okText)), gate.admit(textRead(okText))])
    assert.deepEqual(zeroValues, [{ kind: 'value', value: okText }, okText])
  })
})
