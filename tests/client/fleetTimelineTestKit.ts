import assert from 'node:assert/strict'
import type { Clock, FleetSeriesTarget, FleetSnapshotState, MemberPair } from '../../src/client/fleetTimelineController'

export interface VirtualTimer {
  id: number
  dueAt: number
  seq: number
  delay: number
  createdAt: number
  fn: () => void
}

class VirtualLoopError extends Error {
  readonly at: number
  readonly iterations: number
  readonly kind: string

  constructor(kind: string, at: number, iterations: number) {
    super(`virtual loop detected: ${kind} at t=${at} after ${iterations} consecutive callbacks without time advancing`)
    this.name = 'VirtualLoopError'
    this.kind = kind
    this.at = at
    this.iterations = iterations
  }
}

export class FakeClock implements Clock {
  private current = 0
  private seq = 0
  private nextId = 1
  private timers = new Map<number, VirtualTimer>()
  readonly created: VirtualTimer[] = []
  firedCount = 0
  clearedCount = 0
  maxSameInstantCallbacks = 0
  sameInstantLimit = 200

  now(): number {
    return this.current
  }

  setTimer(fn: () => void, ms: number): unknown {
    const delay = Number.isFinite(ms) ? Math.max(0, ms) : 0
    const t: VirtualTimer = { id: this.nextId++, dueAt: this.current + delay, seq: this.seq++, delay, createdAt: this.current, fn }
    this.timers.set(t.id, t)
    this.created.push(t)
    return t.id
  }

  clearTimer(handle: unknown): void {
    if (typeof handle !== 'number') return
    if (this.timers.delete(handle)) this.clearedCount += 1
  }

  pendingCount(): number {
    return this.timers.size
  }

  nextDueAt(): number | null {
    let min: number | null = null
    for (const t of this.timers.values()) {
      if (min === null || t.dueAt < min) min = t.dueAt
    }
    return min
  }

  moveTo(timeMs: number): void {
    if (timeMs > this.current) this.current = timeMs
  }

  popEarliest(upToMs: number): VirtualTimer | null {
    let chosen: VirtualTimer | null = null
    for (const t of this.timers.values()) {
      if (t.dueAt > upToMs) continue
      if (chosen === null || t.dueAt < chosen.dueAt || (t.dueAt === chosen.dueAt && t.seq < chosen.seq)) chosen = t
    }
    if (chosen !== null) this.timers.delete(chosen.id)
    return chosen
  }

  fireOne(t: VirtualTimer): void {
    this.firedCount += 1
    t.fn()
  }
}

export async function drainMicrotasks(turns = 1): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await new Promise<void>(resolve => {
      setImmediate(resolve)
    })
  }
}

export async function advanceAsync(clock: FakeClock, ms: number, opts: { maxSteps?: number } = {}): Promise<number> {
  await drainMicrotasks()
  const target = clock.now() + ms
  const maxSteps = opts.maxSteps ?? 50_000
  let steps = 0
  let sameInstant = 0
  for (;;) {
    const nextAt = clock.nextDueAt()
    if (nextAt === null || nextAt > target) break
    const prevNow = clock.now()
    clock.moveTo(nextAt)
    const t = clock.popEarliest(nextAt)
    if (t === null) break
    if (clock.now() === prevNow) sameInstant += 1
    else sameInstant = 1
    if (sameInstant > clock.sameInstantLimit) throw new VirtualLoopError('timer storm (macrotask per step)', clock.now(), sameInstant)
    clock.maxSameInstantCallbacks = Math.max(clock.maxSameInstantCallbacks, sameInstant)
    clock.fireOne(t)
    await drainMicrotasks()
    steps += 1
    if (steps > maxSteps) throw new VirtualLoopError('advanceAsync step cap', clock.now(), steps)
  }
  clock.moveTo(target)
  await drainMicrotasks()
  return steps
}

export function assertSnapshotInvariants(snap: FleetSnapshotState, label: string): void {
  const sKeys = [...snap.series.keys()].sort()
  const spKeys = [...snap.spans.keys()].sort()
  assert.deepEqual(sKeys, spKeys, `${label}: series keys must equal spans keys (incl. empty spans)`)
  if (snap.partial !== undefined) {
    assert.equal(snap.pending, false, `${label}: partial present while pending`)
    assert.equal(snap.failed, false, `${label}: partial present while failed`)
    assert.ok(Number.isInteger(snap.partial.loaded) && Number.isInteger(snap.partial.total), `${label}: partial counts must be integers`)
    assert.ok(snap.partial.loaded >= 0 && snap.partial.loaded < snap.partial.total, `${label}: need 0 <= loaded < total, got ${snap.partial.loaded}/${snap.partial.total}`)
    assert.equal(snap.partial.loaded, snap.series.size, `${label}: partial.loaded must match rendered series key count`)
  }
  if (snap.pending) {
    assert.equal(snap.partial, undefined, `${label}: pending true while partial defined`)
  }
}

export interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (err: unknown) => void
}

export function deferred<T>(): Deferred<T> {
  const box: { resolve?: (value: T) => void; reject?: (err: unknown) => void } = {}
  const promise = new Promise<T>((res, rej) => {
    box.resolve = res
    box.reject = rej
  })
  const resolve = box.resolve
  const reject = box.reject
  if (resolve === undefined || reject === undefined) throw new Error('deferred resolver was not initialized')
  return { promise, resolve, reject }
}

export function pairOf(id: string, cut: number, count = 2, empty = false): MemberPair {
  if (empty) return { series: [], spans: [] }
  const base = id.split('').reduce((a, c) => a + c.charCodeAt(0), 0)
  const series = []
  const spans = []
  for (let i = 0; i < count; i++) {
    series.push({ time: 1_000_000 + base * 100 + i * 1000 + cut, total: ((base % 97) + 10) * (i + 1) * 100 + cut })
    spans.push({ start: 1_000_000 + base * 100 + i * 1000, end: 1_000_000 + base * 100 + i * 1000 + 400 })
  }
  return { series, spans }
}

export function tags(ids: readonly string[], updatedAt = 0): FleetSeriesTarget[] {
  return ids.map(id => ({ id, updatedAt }))
}
