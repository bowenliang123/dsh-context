import type { Context } from '@deepseek-ai/cordis'
import { type ColdReadGate } from './coldRead'
import type { FoldBounds } from './config'
import { applyTimeline } from './fold'
import { createTimelineState, stateBytesOf, type TimelineEvent, type TimelineState } from './foldState'
import { asRecord } from './record'

const FOLD_SLICE_CHECK_EVENTS = 64

const FOLD_SLICE_BUDGET_MS = 20

const SHADOW_ENTRIES_MAX = 8

const SHADOW_BYTES_MAX = 64 * 1024 * 1024

const SHADOW_BUFFER_MAX = 512

const SHADOW_WATCH_MS = 30_000

interface SessionLike {
  id: unknown
}

interface ObserveFace {
  observeSession?(id: string, options: unknown): Promise<unknown>
}

interface ShadowEntry {
  state: TimelineState | null
  stateSeq: number
  buffer: TimelineEvent[]
  seed: Promise<void> | null
  touched: number
  lastReadAt: number
  watchedUntil: number
}

function seqOf(event: unknown): number {
  return typeof (event as { seq?: unknown } | null)?.seq === 'number' ? (event as { seq: number }).seq : -1
}

function isEvent(event: unknown): event is TimelineEvent {
  return event !== null && typeof event === 'object' && typeof (event as { type?: unknown }).type === 'string'
}

export async function foldLog(events: readonly unknown[], bounds: FoldBounds, aborted?: () => boolean): Promise<{ state: TimelineState; lastSeq: number }> {
  let state = createTimelineState()
  let lastSeq = -1
  let folded = 0
  let sliceStart = Date.now()
  for (const raw of events) {
    if (isEvent(raw)) {
      state = applyTimeline(state, raw, bounds)
      lastSeq = Math.max(lastSeq, seqOf(raw))
    }
    if (++folded % FOLD_SLICE_CHECK_EVENTS !== 0) continue
    if (aborted?.() === true) break
    if (Date.now() - sliceStart >= FOLD_SLICE_BUDGET_MS) {
      await new Promise(resolve => setTimeout(resolve, 0))
      if (aborted?.() === true) break
      sliceStart = Date.now()
    }
  }
  return { state, lastSeq }
}

const IDLE_SWEEP_MS = 20_000

export class DetailShadow {
  private readonly entries = new Map<string, ShadowEntry>()
  private ticks = 0
  private sweepTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    ctx: Context,
    private readonly bounds: FoldBounds,
    private readonly coldReads: ColdReadGate,
    private readonly observeOf: () => ((id: string, options: unknown) => Promise<unknown>) | undefined,
    private readonly sweepMs: number = IDLE_SWEEP_MS,
    private readonly bytesMax: number = SHADOW_BYTES_MAX,
  ) {
    ctx.effect(
      () => () => {
        this.entries.clear()
        if (this.sweepTimer !== null) clearTimeout(this.sweepTimer)
        this.sweepTimer = null
      },
      'dsh-context.detailShadow',
    )
    ctx.on('session/event', (session: SessionLike, event: unknown) => {
      if (typeof session.id !== 'string') return
      this.advance(session.id, event)
    })
    ctx.on('session/disposed', (session: SessionLike) => {
      if (typeof session.id === 'string') this.entries.delete(session.id)
    })
  }

  private expiryOf(entry: ShadowEntry): number {
    return Math.max(entry.lastReadAt + this.sweepMs, entry.watchedUntil)
  }

  private scheduleSweep(): void {
    if (this.sweepTimer !== null) clearTimeout(this.sweepTimer)
    this.sweepTimer = null
    let next = Number.POSITIVE_INFINITY
    for (const entry of this.entries.values()) {
      const expiry = this.expiryOf(entry)
      if (expiry < next) next = expiry
    }
    if (!Number.isFinite(next)) return
    this.sweepTimer = setTimeout(
      () => {
        this.sweepTimer = null
        this.sweep()
      },
      Math.max(0, next - Date.now()),
    )
    ;(this.sweepTimer as { unref?: () => void }).unref?.()
  }

  private sweep(): void {
    const now = Date.now()
    for (const [id, entry] of this.entries) if (this.expiryOf(entry) <= now) this.entries.delete(id)
    this.scheduleSweep()
  }

  watch(id: string, leaseMs: number = SHADOW_WATCH_MS): void {
    const entry = this.entries.get(id)
    if (entry === undefined) return
    entry.watchedUntil = Date.now() + leaseMs
    this.scheduleSweep()
  }

  private advance(id: string, event: unknown): void {
    const entry = this.entries.get(id)
    if (entry === undefined || !isEvent(event)) return
    if (entry.state !== null) {
      const seq = seqOf(event)
      if (seq <= entry.stateSeq) return
      entry.state = applyTimeline(entry.state, event, this.bounds)
      entry.stateSeq = seq
      return
    }
    if (entry.buffer.length >= SHADOW_BUFFER_MAX) {
      this.entries.delete(id)
      return
    }
    entry.buffer.push(event)
  }

  async stateOf(id: string): Promise<TimelineState | null> {
    let entry = this.entries.get(id)
    const now = Date.now()
    if (entry === undefined) {
      entry = { state: null, buffer: [], seed: null, touched: this.ticks, stateSeq: -1, lastReadAt: now, watchedUntil: 0 }
      this.entries.set(id, entry)
      entry.seed = this.seed(id, entry)
      this.evict(id)
    }
    entry.touched = ++this.ticks
    entry.lastReadAt = now
    this.scheduleSweep()
    await entry.seed
    if (entry.state !== null) this.evict(id)
    return this.entries.get(id) === entry ? entry.state : null
  }

  private evict(keep: string): void {
    for (;;) {
      let total = 0
      let oldest: string | undefined
      let oldestTick = Number.POSITIVE_INFINITY
      for (const [id, entry] of this.entries) {
        if (entry.state !== null) {
          total += stateBytesOf(entry.state)
          if (id !== keep && entry.touched < oldestTick) {
            oldest = id
            oldestTick = entry.touched
          }
        }
      }
      if (this.entries.size <= SHADOW_ENTRIES_MAX && total <= this.bytesMax) return
      if (oldest === undefined) return
      this.entries.delete(oldest)
    }
  }

  private async seed(id: string, entry: ShadowEntry): Promise<void> {
    const observe = this.observeOf()
    if (observe === undefined) {
      this.entries.delete(id)
      return
    }
    const alive = (): boolean => this.entries.get(id) === entry
    try {
      const admitted = await this.coldReads.admit(async () => {
        const observation = await observe(id, { projectionMode: 'none' })
        try {
          if (!alive()) return false
          const events = asRecord(observation)?.events
          if (!Array.isArray(events)) {
            this.entries.delete(id)
            return false
          }
          const folded = await foldLog(events, this.bounds, () => !alive())
          if (!alive()) return false
          let { state, lastSeq } = folded
          for (const raw of entry.buffer) {
            const seq = seqOf(raw)
            if (seq <= lastSeq) continue
            state = applyTimeline(state, raw, this.bounds)
            lastSeq = seq
          }
          entry.state = state
          entry.stateSeq = lastSeq
          entry.buffer = []
          return true
        } finally {
          const dispose = (observation as { [Symbol.dispose]?: unknown } | null | undefined)?.[Symbol.dispose]
          if (typeof dispose === 'function') dispose.call(observation)
        }
      })
      if (admitted === undefined && alive()) this.entries.delete(id)
    } catch (error: unknown) {
      if (alive()) this.entries.delete(id)
      throw error
    }
  }
}

export function observeFaceOf(ctx: Context): ((id: string, options: unknown) => Promise<unknown>) | undefined {
  const query = ctx.get('sessionQuery') as ObserveFace | undefined
  const observe = typeof query?.observeSession === 'function' ? query.observeSession.bind(query) : undefined
  return observe !== undefined ? (id, options) => observe(id, options) : undefined
}
