export interface Clock {
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
}

export interface IncrementRequest {
  time: number
  total: number
}

export interface FleetActiveSpan {
  start: number
  end: number
}

export interface FleetSeriesTarget {
  id: string
  updatedAt: number
  detailRev?: number
}

export interface MemberPair {
  series: IncrementRequest[]
  spans: FleetActiveSpan[]
}

export interface MissingInfo {
  reason: 'busy' | 'unreadable'
  retryAfterMs: number
}

export interface FleetSeriesBatch {
  members: Map<string, MemberPair>
  missing: Map<string, MissingInfo>
}

const IDS_MAX = 64
const BUSY_RETRY_AFTER_MS = 400

export interface FleetTimelineTimings {
  graceMs: number
  baseRetryMs: number
  maxBusyRetryMs: number
  unreadableRetryMs: number
  maxRetryMs: number
  refreshMinIntervalMs: number
}

export const DEFAULT_TIMINGS: FleetTimelineTimings = { graceMs: 8_000, baseRetryMs: 300, maxBusyRetryMs: 4_000, unreadableRetryMs: 15_000, maxRetryMs: 30_000, refreshMinIntervalMs: 1_500 }

export interface FleetSnapshotState {
  series: ReadonlyMap<string, readonly IncrementRequest[]>
  spans: ReadonlyMap<string, readonly FleetActiveSpan[]>
  pending: boolean
  failed: boolean
  partial?: { loaded: number; total: number }
}

export interface FleetTimelineControllerOptions {
  fetchBatch: (ids: readonly string[], signal: AbortSignal) => Promise<FleetSeriesBatch>
  onChange: (snapshot: FleetSnapshotState) => void
  timings?: Partial<FleetTimelineTimings>
  random?: () => number
  clock?: Clock
  roundWatchdogMs?: number
}

export interface SnapshotView {
  series: ReadonlyMap<string, readonly IncrementRequest[]>
  spans: ReadonlyMap<string, readonly FleetActiveSpan[]>
  ids: string[]
}

export const EMPTY_SERIES: ReadonlyMap<string, readonly IncrementRequest[]> = new Map()
export const EMPTY_SPANS: ReadonlyMap<string, readonly FleetActiveSpan[]> = new Map()
export const INITIAL_EMPTY_SNAPSHOT: FleetSnapshotState = { series: EMPTY_SERIES, spans: EMPTY_SPANS, pending: false, failed: false, partial: undefined }

const defaultClock: Clock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: handle => {
    clearTimeout(handle as number)
  },
}

export function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value))
}

export function retryDelayMs(round: number, retryAfterMsGroup: number, timings: FleetTimelineTimings, random: () => number): number {
  const exp = Math.min(timings.maxBusyRetryMs, timings.baseRetryMs * 2 ** Math.min(Math.max(0, round), 30))
  const jitter = 0.8 + 0.4 * clampUnit(random())
  return Math.min(timings.maxRetryMs, Math.max(retryAfterMsGroup, exp * jitter))
}

export function unreadableDelayMs(maxRetryAfter: number, timings: FleetTimelineTimings, random: () => number): number {
  const jitter = 0.8 + 0.4 * clampUnit(random())
  return Math.min(timings.maxRetryMs, Math.max(timings.unreadableRetryMs, maxRetryAfter) * jitter)
}

export function canBuildChartFor(currentId: string, map: ReadonlyMap<string, readonly IncrementRequest[]>): boolean {
  const cur = map.get(currentId)
  return currentId !== '' && cur !== undefined && cur.length > 0
}

export function hasUnreadableMissing(missing: ReadonlyMap<string, MissingInfo>): boolean {
  for (const m of missing.values()) {
    if (m.reason === 'unreadable') return true
  }
  return false
}

export function snapshotFromEntries(entries: ReadonlyMap<string, MemberPair>, ids: readonly string[]): SnapshotView {
  const series = new Map<string, readonly IncrementRequest[]>()
  const spans = new Map<string, readonly FleetActiveSpan[]>()
  const keptIds: string[] = []
  for (const id of ids) {
    const pair = entries.get(id)
    if (pair === undefined) continue
    series.set(id, pair.series)
    spans.set(id, pair.spans)
    keptIds.push(id)
  }
  return { series, spans, ids: keptIds }
}

export function targetKeyOf(targets: readonly FleetSeriesTarget[]): string {
  return [...new Set(targets.map(t => t.id))].sort().join('\u0001')
}

export function sortedRefreshKeyOf(targets: readonly FleetSeriesTarget[]): string {
  const byId = new Map<string, FleetSeriesTarget>()
  for (const t of targets) {
    if (!byId.has(t.id)) byId.set(t.id, t)
  }
  const keys = [...byId.keys()].sort()
  const parts: string[] = []
  for (const id of keys) {
    const t = byId.get(id)
    if (t !== undefined) parts.push(`${t.id}@${t.updatedAt}@${t.detailRev ?? ''}`)
  }
  return parts.join('\u0001')
}

export function requestIdsOf(targets: readonly FleetSeriesTarget[], currentId: string): string[] {
  const targetIds: string[] = []
  const seen = new Set<string>()
  for (const t of targets) {
    if (seen.has(t.id)) continue
    seen.add(t.id)
    targetIds.push(t.id)
  }
  targetIds.sort()
  if (targetIds.length === 0) return []
  if (currentId === '') return targetIds
  return [currentId, ...targetIds.filter(id => id !== currentId)]
}

export function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

interface Cycle {
  ids: readonly string[]
  assembly: Map<string, MemberPair>
  missing: Map<string, MissingInfo>
  busyRound: number
  unreadableRound: number
  nextBusyAt: number
  nextUnreadableAt: number
  graceDeadlineAt: number
  partialEmitted: boolean
  version: number
}

interface Committed {
  series: ReadonlyMap<string, readonly IncrementRequest[]>
  spans: ReadonlyMap<string, readonly FleetActiveSpan[]>
  ids: readonly string[]
}

interface Round {
  controller: AbortController
  ids: readonly string[]
  chunkCount: number
  watchdogAt: number
}

interface TrackedTimer {
  raw: unknown
}

interface MergeCache {
  cycle: Cycle | null
  assemblyVersion: number
  baselineVersion: number
  committed: Committed | null
  requestIds: readonly string[]
  series: ReadonlyMap<string, readonly IncrementRequest[]>
  spans: ReadonlyMap<string, readonly FleetActiveSpan[]>
  keptIds: string[]
}

export class FleetTimelineController {
  private readonly fetchBatch: (ids: readonly string[], signal: AbortSignal) => Promise<FleetSeriesBatch>
  private readonly onChange: (snapshot: FleetSnapshotState) => void
  readonly timings: FleetTimelineTimings
  private readonly random: () => number
  private readonly clock: Clock
  private readonly roundWatchdogMs: number

  targets: readonly FleetSeriesTarget[] = []
  targetKey = ''
  requestIds: string[] = []
  refreshKey = ''
  currentId = ''
  enabled = false
  scopeStarted = false
  disposed = false
  generation = 0
  committed: Committed | null = null
  cycle: Cycle | null = null
  activeRound: Round | null = null
  retryTimer: TrackedTimer | null = null
  lastFullStartAt = Number.NEGATIVE_INFINITY
  pendingFullRefresh = false
  lastSnapshot: FleetSnapshotState | null = null
  private mergeCache: MergeCache | null = null
  private baselinePairs = new Map<string, MemberPair>()
  private baselineVersion = 0

  constructor(options: FleetTimelineControllerOptions) {
    this.fetchBatch = options.fetchBatch
    this.onChange = options.onChange
    const t = options.timings
    this.timings = {
      graceMs: t?.graceMs ?? DEFAULT_TIMINGS.graceMs,
      baseRetryMs: t?.baseRetryMs ?? DEFAULT_TIMINGS.baseRetryMs,
      maxBusyRetryMs: t?.maxBusyRetryMs ?? DEFAULT_TIMINGS.maxBusyRetryMs,
      unreadableRetryMs: t?.unreadableRetryMs ?? DEFAULT_TIMINGS.unreadableRetryMs,
      maxRetryMs: t?.maxRetryMs ?? DEFAULT_TIMINGS.maxRetryMs,
      refreshMinIntervalMs: t?.refreshMinIntervalMs ?? DEFAULT_TIMINGS.refreshMinIntervalMs,
    }
    this.random = options.random ?? Math.random
    this.clock = options.clock ?? defaultClock
    this.roundWatchdogMs = options.roundWatchdogMs ?? 15_000
  }

  debugCycle(): Cycle | null {
    return this.cycle
  }

  debugCommitted(): Committed | null {
    return this.committed
  }

  debugActiveRound(): Round | null {
    return this.activeRound
  }

  debugRetryTimer(): unknown {
    return this.retryTimer?.raw ?? null
  }

  canBuildChart(map: ReadonlyMap<string, readonly IncrementRequest[]>): boolean {
    return canBuildChartFor(this.currentId, map)
  }

  update(targets: readonly FleetSeriesTarget[], enabled: boolean, currentId: string): void {
    if (this.disposed) return
    const prevCurrentId = this.currentId
    const prevRequestIds = this.requestIds
    const prevTargetKey = this.targetKey
    const prevRefreshKey = this.refreshKey
    const nextTargetKey = targetKeyOf(targets)
    const nextRefreshKey = sortedRefreshKeyOf(targets)
    const nextRequestIds = requestIdsOf(targets, currentId)
    this.targets = targets
    if (this.scopeStarted && enabled === this.enabled && nextTargetKey === prevTargetKey && nextRefreshKey === prevRefreshKey && currentId === prevCurrentId) {
      return
    }
    this.currentId = currentId
    this.enabled = enabled
    this.targetKey = nextTargetKey
    this.refreshKey = nextRefreshKey
    if (!enabled || nextRequestIds.length === 0) {
      this.resetToIdle()
      return
    }
    if (!this.scopeStarted || nextTargetKey !== prevTargetKey) {
      this.requestIds = nextRequestIds
      this.generation += 1
      this.clearRetryTimer()
      this.abortActiveRound()
      this.pendingFullRefresh = false
      this.committed = null
      this.baselinePairs = new Map()
      this.baselineVersion += 1
      this.scopeStarted = true
      this.startCycle(nextRequestIds, true)
      return
    }
    this.requestIds = nextRequestIds
    if (!sameStringList(prevRequestIds, nextRequestIds)) {
      this.generation += 1
      this.clearRetryTimer()
      this.abortActiveRound()
      this.pendingFullRefresh = false
      this.startCycle(nextRequestIds, true)
      return
    }
    if (currentId !== prevCurrentId) this.emit()
    if (nextRefreshKey !== prevRefreshKey) this.requestRefresh()
  }

  private resetToIdle(): void {
    this.scopeStarted = false
    this.requestIds = []
    this.generation += 1
    this.clearRetryTimer()
    this.abortActiveRound()
    this.cycle = null
    this.committed = null
    this.baselinePairs = new Map()
    this.baselineVersion += 1
    this.pendingFullRefresh = false
    this.lastFullStartAt = Number.NEGATIVE_INFINITY
    this.emit()
  }

  retry = (): void => {
    if (this.disposed || !this.enabled || this.requestIds.length === 0) return
    this.generation += 1
    this.clearRetryTimer()
    this.abortActiveRound()
    this.pendingFullRefresh = false
    this.startCycle(this.requestIds, true)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.generation += 1
    this.clearRetryTimer()
    this.abortActiveRound()
    this.cycle = null
    this.committed = null
    this.baselinePairs = new Map()
    this.mergeCache = null
    this.lastSnapshot = null
    this.targets = []
    this.requestIds = []
    this.pendingFullRefresh = false
    this.scopeStarted = false
  }

  protected requestRefresh(): void {
    if (this.disposed || !this.enabled) return
    this.pendingFullRefresh = true
    if (this.activeRound !== null) return
    this.startThrottledFullRefresh()
  }

  protected startThrottledFullRefresh(): void {
    if (this.activeRound !== null) {
      this.pendingFullRefresh = true
      return
    }
    const since = this.clock.now() - this.lastFullStartAt
    if (since < this.timings.refreshMinIntervalMs) {
      this.scheduleNext()
      return
    }
    this.pendingFullRefresh = false
    this.startCycle(this.requestIds, true)
  }

  protected startCycle(ids: readonly string[], full: boolean): void {
    const now = this.clock.now()
    const prevCycle = this.cycle
    const sameScopeCycle = prevCycle !== null && sameStringList(prevCycle.ids, ids)
    const prevSame: Cycle | null = sameScopeCycle ? prevCycle : null
    this.clearRetryTimer()
    const missing = new Map<string, MissingInfo>()
    for (const id of ids) missing.set(id, prevSame?.missing.get(id) ?? { reason: 'busy', retryAfterMs: BUSY_RETRY_AFTER_MS })
    this.cycle = {
      ids: [...ids],
      assembly: new Map(),
      missing,
      busyRound: prevSame !== null ? prevSame.busyRound : 0,
      unreadableRound: prevSame !== null ? prevSame.unreadableRound : 0,
      nextBusyAt: 0,
      nextUnreadableAt: 0,
      graceDeadlineAt: prevSame !== null ? prevSame.graceDeadlineAt : now + this.timings.graceMs,
      partialEmitted: prevSame !== null ? prevSame.partialEmitted : false,
      version: 0,
    }
    this.pendingFullRefresh = false
    if (full) this.lastFullStartAt = now
    this.emit()
    this.startRound(ids)
  }

  protected startRound(roundIds: readonly string[]): void {
    if (roundIds.length === 0 || this.activeRound !== null || this.disposed) return
    const chunks: string[][] = []
    for (let i = 0; i < roundIds.length; i += IDS_MAX) chunks.push(roundIds.slice(i, i + IDS_MAX))
    const round: Round = { controller: new AbortController(), ids: [...roundIds], chunkCount: chunks.length, watchdogAt: this.clock.now() + this.roundWatchdogMs }
    const gen = this.generation
    this.activeRound = round
    this.scheduleNext()
    const workers: Promise<void>[] = []
    const count = Math.min(2, chunks.length)
    for (let w = 0; w < count; w++) workers.push(this.runWorker(w, count, chunks, round, gen))
    void this.finishRound(workers, round, gen)
  }

  private isStaleRound(round: Round, gen: number): boolean {
    return this.disposed || gen !== this.generation || this.activeRound !== round
  }

  private isDisposedOrStale(gen: number): boolean {
    return this.disposed || gen !== this.generation
  }

  private roundSignalAborted(round: Round): boolean {
    return round.controller.signal.aborted
  }

  private async runWorker(w: number, workersCount: number, chunks: readonly string[][], round: Round, gen: number): Promise<void> {
    for (let i = w; i < chunks.length; i += workersCount) {
      if (this.disposed || gen !== this.generation || this.activeRound !== round || round.controller.signal.aborted) return
      const chunkIds = chunks[i]
      try {
        const batch = await this.fetchBatch(chunkIds, round.controller.signal)
        if (this.isStaleRound(round, gen)) continue
        this.mergeChunk(chunkIds, batch)
      } catch {
        if (this.isStaleRound(round, gen)) continue
        if (this.roundSignalAborted(round)) continue
        this.mergeChunkFailure(chunkIds)
      }
    }
  }

  private async finishRound(workers: Promise<void>[], round: Round, gen: number): Promise<void> {
    try {
      await Promise.all(workers)
    } finally {
      if (!this.disposed && gen === this.generation && this.activeRound === round) {
        this.activeRound = null
        this.afterRoundSettled(round.ids, gen)
      }
    }
  }

  private mergeChunk(chunkIds: readonly string[], batch: FleetSeriesBatch): void {
    const cycle = this.cycle
    if (cycle === null) return
    const chunkSet = new Set(chunkIds)
    for (const [id, info] of batch.missing) {
      if (!chunkSet.has(id) || cycle.assembly.has(id)) continue
      cycle.missing.set(id, { reason: info.reason, retryAfterMs: info.retryAfterMs })
    }
    for (const [id, pair] of batch.members) {
      if (!chunkSet.has(id)) continue
      if (cycle.assembly.get(id) !== pair) {
        cycle.assembly.set(id, pair)
        cycle.version += 1
      }
      if (this.baselinePairs.get(id) !== pair) {
        this.baselinePairs.set(id, pair)
        this.baselineVersion += 1
      }
      cycle.missing.delete(id)
    }
  }

  private mergeChunkFailure(chunkIds: readonly string[]): void {
    const cycle = this.cycle
    if (cycle === null) return
    for (const id of chunkIds) {
      if (cycle.assembly.has(id) || cycle.missing.get(id)?.reason === 'unreadable') continue
      cycle.missing.set(id, { reason: 'busy', retryAfterMs: BUSY_RETRY_AFTER_MS })
    }
  }

  protected afterRoundSettled(roundIds: readonly string[], gen: number): void {
    const cycle = this.cycle
    if (cycle === null || this.disposed || gen !== this.generation) return
    const now = this.clock.now()
    const roundSet = new Set(roundIds)
    let busyTouched = false
    let unreadableTouched = false
    let maxBusyRetryAfter = 0
    let maxUnreadableRetryAfter = 0
    for (const [id, m] of cycle.missing) {
      if (m.reason === 'busy') {
        maxBusyRetryAfter = Math.max(maxBusyRetryAfter, m.retryAfterMs)
        if (roundSet.has(id)) busyTouched = true
      } else {
        maxUnreadableRetryAfter = Math.max(maxUnreadableRetryAfter, m.retryAfterMs)
        if (roundSet.has(id)) unreadableTouched = true
      }
    }
    if (busyTouched) {
      cycle.nextBusyAt = now + retryDelayMs(cycle.busyRound, maxBusyRetryAfter, this.timings, this.random)
      cycle.busyRound += 1
    }
    if (unreadableTouched) {
      cycle.nextUnreadableAt = now + unreadableDelayMs(maxUnreadableRetryAfter, this.timings, this.random)
      cycle.unreadableRound += 1
    }
    this.emit()
    if (this.isDisposedOrStale(gen)) return
    if (this.pendingFullRefresh && this.activeRound === null) this.startThrottledFullRefresh()
    else this.scheduleNext()
  }

  protected onTimerWake(): void {
    if (this.disposed || !this.enabled) return
    if (this.activeRound !== null) {
      const round = this.activeRound
      if (this.clock.now() >= round.watchdogAt) {
        this.activeRound = null
        round.controller.abort()
        this.mergeChunkFailure(round.ids)
        this.afterRoundSettled(round.ids, this.generation)
        return
      }
      this.emit()
      this.scheduleNext()
      return
    }
    const now = this.clock.now()
    if (this.pendingFullRefresh && now - this.lastFullStartAt >= this.timings.refreshMinIntervalMs) {
      this.startThrottledFullRefresh()
      return
    }
    const cycle = this.cycle
    if (cycle !== null) {
      const busyDue = cycle.nextBusyAt <= now
      const unreadableDue = cycle.nextUnreadableAt <= now
      if (busyDue || unreadableDue) {
        const ids: string[] = []
        for (const [id, m] of cycle.missing) {
          if ((m.reason === 'busy' && busyDue) || (m.reason === 'unreadable' && unreadableDue)) ids.push(id)
        }
        if (ids.length > 0) {
          this.startRound(ids)
          return
        }
      }
    }
    this.emit()
    this.scheduleNext()
  }

  protected scheduleNext(): void {
    this.clearRetryTimer()
    if (this.disposed || !this.enabled) return
    const now = this.clock.now()
    const cycle = this.cycle
    const candidates: number[] = []
    if (cycle !== null && !cycle.partialEmitted && now < cycle.graceDeadlineAt) candidates.push(cycle.graceDeadlineAt)
    if (this.activeRound !== null) {
      candidates.push(this.activeRound.watchdogAt)
    }
    if (this.activeRound === null) {
      if (cycle !== null) {
        let hasBusy = false
        let hasUnreadable = false
        for (const m of cycle.missing.values()) {
          if (m.reason === 'busy') hasBusy = true
          else hasUnreadable = true
        }
        if (hasBusy) candidates.push(cycle.nextBusyAt)
        if (hasUnreadable) candidates.push(cycle.nextUnreadableAt)
      }
      if (this.pendingFullRefresh) candidates.push(this.lastFullStartAt + this.timings.refreshMinIntervalMs)
    }
    if (candidates.length === 0) return
    const delay = Math.max(0, Math.min(...candidates) - now)
    const tracked: TrackedTimer = { raw: null }
    tracked.raw = this.clock.setTimer(() => {
      if (this.disposed || this.retryTimer !== tracked) {
        return
      }
      this.retryTimer = null
      this.onTimerWake()
    }, delay)
    this.retryTimer = tracked
  }

  clearRetryTimer(): void {
    const t = this.retryTimer
    this.retryTimer = null
    if (t !== null) this.clock.clearTimer(t.raw)
  }

  protected abortActiveRound(): void {
    const r = this.activeRound
    this.activeRound = null
    if (r !== null) r.controller.abort()
  }

  private mergedView(): MergeCache {
    const cycle = this.cycle
    const version = cycle === null ? 0 : cycle.version
    const committed = this.committed
    const reqIds = this.requestIds
    const cached = this.mergeCache
    if (
      cached !== null &&
      cached.cycle === cycle &&
      cached.assemblyVersion === version &&
      cached.baselineVersion === this.baselineVersion &&
      cached.committed === committed &&
      cached.requestIds === reqIds
    ) {
      return cached
    }
    const series = new Map<string, readonly IncrementRequest[]>()
    const spans = new Map<string, readonly FleetActiveSpan[]>()
    const keptIds: string[] = []
    for (const id of reqIds) {
      const pair: MemberPair | undefined = (cycle === null ? undefined : cycle.assembly.get(id)) ?? this.baselinePairs.get(id)
      if (pair === undefined) continue
      series.set(id, pair.series)
      spans.set(id, pair.spans)
      keptIds.push(id)
    }
    const next: MergeCache = { cycle, assemblyVersion: version, baselineVersion: this.baselineVersion, committed, requestIds: reqIds, series, spans, keptIds }
    this.mergeCache = next
    return next
  }

  emit(): void {
    const now = this.clock.now()
    const reqIds = this.requestIds
    const cycle = this.cycle
    let next: FleetSnapshotState

    if (!this.enabled || reqIds.length === 0) {
      next = { series: EMPTY_SERIES, spans: EMPTY_SPANS, pending: false, failed: false, partial: undefined }
    } else if (cycle !== null && cycle.missing.size === 0) {
      const view = snapshotFromEntries(cycle.assembly, reqIds)
      this.committed = this.canBuildChart(view.series) ? { series: view.series, spans: view.spans, ids: view.ids } : null
      this.cycle = null
      this.clearRetryTimer()
      this.mergeCache = {
        cycle: null,
        assemblyVersion: 0,
        baselineVersion: this.baselineVersion,
        committed: this.committed,
        requestIds: reqIds,
        series: view.series,
        spans: view.spans,
        keptIds: view.ids,
      }
      next = { series: view.series, spans: view.spans, pending: false, failed: false, partial: undefined }
    } else {
      const merged = this.mergedView()
      const buildable = this.canBuildChart(merged.series)
      const hasUnreadableNow = cycle !== null && hasUnreadableMissing(cycle.missing)
      const graceActive = cycle !== null && now < cycle.graceDeadlineAt && !cycle.partialEmitted && !hasUnreadableNow
      const committedBuildable = this.committed !== null && this.canBuildChart(this.committed.series)
      if (buildable && (!graceActive || committedBuildable)) {
        if (cycle !== null) {
          cycle.partialEmitted = true
        }
        const loaded = merged.keptIds.length
        const total = reqIds.length
        const partial = loaded < total ? { loaded, total } : undefined
        next = { series: merged.series, spans: merged.spans, pending: false, failed: false, partial }
      } else {
        const curPair = cycle?.assembly.get(this.currentId) ?? this.baselinePairs.get(this.currentId)
        const currentConfirmedEmpty = curPair?.series.length === 0
        if (this.currentId === '' || currentConfirmedEmpty) {
          next = { series: EMPTY_SERIES, spans: EMPTY_SPANS, pending: false, failed: false, partial: undefined }
        } else if (graceActive) {
          next = { series: EMPTY_SERIES, spans: EMPTY_SPANS, pending: true, failed: false, partial: undefined }
        } else {
          next = { series: EMPTY_SERIES, spans: EMPTY_SPANS, pending: false, failed: true, partial: undefined }
        }
      }
    }

    const last = this.lastSnapshot
    if (
      last !== null &&
      last.pending === next.pending &&
      last.failed === next.failed &&
      last.partial?.loaded === next.partial?.loaded &&
      last.partial?.total === next.partial?.total &&
      last.series === next.series &&
      last.spans === next.spans
    ) {
      return
    }
    this.lastSnapshot = next
    this.onChange(next)
  }
}
