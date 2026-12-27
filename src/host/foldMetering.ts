import {addSafeCount, ownGet} from '../shared/decode'
import {isDeepSeekFamilyModel, isDeepSeekProvider} from '../shared/providers'
import {plausibleTpsOf} from '../shared/tps'
import type {CostBucketTotals, CostModelUsage, RequestRecord, SessionCostUsage, TimingSpan, TimingTotals, ToolTimingTotals} from '../shared/types'
import type {TimelineState} from './foldState'
import type {DecodeKind} from './logShapes'

export interface UsageLike {
  inputTokens?: unknown
  cacheReadTokens?: unknown
  cacheWriteTokens?: unknown
  outputTokens?: unknown
  reasoningTokens?: unknown
}

export type BilledUsage = CostBucketTotals

export function tokenCountOf(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.round(value))) : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.round(parsed))) : null
  }
  return null
}

const BEIJING_OFFSET_MS = 8 * 3_600_000

export function isBeijingPeak(time: number): boolean {
  const at = new Date(time + BEIJING_OFFSET_MS)
  const day = at.getUTCDay()
  if (day === 0 || day === 6) return false
  const h = at.getUTCHours()
  return (h >= 9 && h < 12) || (h >= 14 && h < 18)
}

export function addBilledUsage(prev: SessionCostUsage | undefined, provider: string, model: string, time: number, usage: BilledUsage): SessionCostUsage {
  if (provider === '__proto__' || model === '__proto__') return prev ?? {}
  const period = (isDeepSeekProvider(provider) || isDeepSeekFamilyModel(model)) && !isBeijingPeak(time) ? 'off' : 'peak'
  const models = ownGet(prev, provider)
  const periods = ownGet(models, model)
  const base = ownGet(periods, period) ?? {uncached: 0, cacheRead: 0, cacheWrite: 0, output: 0}
  const nextPeriods: CostModelUsage = {
    ...periods,
    [period]: {
      uncached: addSafeCount(base.uncached, usage.uncached),
      cacheRead: addSafeCount(base.cacheRead, usage.cacheRead),
      cacheWrite: addSafeCount(base.cacheWrite, usage.cacheWrite),
      output: addSafeCount(base.output, usage.output),
    },
  }
  return {...prev, [provider]: {...models, [model]: nextPeriods}}
}

export function copyCostUsage(cost: SessionCostUsage): SessionCostUsage {
  return Object.fromEntries(
    Object.entries(cost).map(([provider, costModels]) => [
      provider,
      Object.fromEntries(
        Object.entries(costModels).map(([model, periods]) => {
          const modelCopy: CostModelUsage = {}
          if (periods.peak !== undefined) modelCopy.peak = {...periods.peak}
          if (periods.off !== undefined) modelCopy.off = {...periods.off}
          return [model, modelCopy]
        }),
      ),
    ]),
  )
}

export function accumulateCost(st: TimelineState, time: number, usage: BilledUsage): void {
  const model = st.model
  if (model === undefined) return
  st.cost = addBilledUsage(st.cost, st.provider ?? '', model, time, usage)
}

const TOOL_TIMING_CAP = 16

export function durOf(from: number, to: number): number {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0
  const ms = to - from
  return Number.isFinite(ms) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, ms)) : 0
}

export function ensureTiming(st: TimelineState): TimingTotals {
  st.timing ??= {wallMs: 0, ttftMs: 0, genMs: 0, calls: 0, toolsMs: 0, toolBusyMs: 0, toolCalls: 0, tools: {}}
  return st.timing
}

export function addOutputSpeed(timing: Pick<TimingTotals, 'speedMs' | 'speedTokens'>, record: RequestRecord | null, tokens: number, ms: number): void {
  timing.speedMs = (timing.speedMs ?? 0) + ms
  timing.speedTokens = (timing.speedTokens ?? 0) + tokens
  if (record === null || ms <= 0) return
  const tps = plausibleTpsOf(tokens / (ms / 1_000))
  if (tps !== null) record.tps = tps
}

const DECODE_FIELDS: Record<DecodeKind, {ms: 'reasoningMs' | 'textMs' | 'toolArgMs'; n: 'reasoningBlocks' | 'textBlocks' | 'toolArgBlocks'}> = {
  reasoning: {ms: 'reasoningMs', n: 'reasoningBlocks'},
  text: {ms: 'textMs', n: 'textBlocks'},
  toolarg: {ms: 'toolArgMs', n: 'toolArgBlocks'},
}

export function addDecodeSpan(timing: Pick<TimingTotals, 'reasoningMs' | 'reasoningBlocks' | 'textMs' | 'textBlocks' | 'toolArgMs' | 'toolArgBlocks'>, kind: DecodeKind, ms: number): void {
  const field = DECODE_FIELDS[kind]
  timing[field.ms] = (timing[field.ms] ?? 0) + ms
  timing[field.n] = (timing[field.n] ?? 0) + 1
}

export function bumpToolTotals(timing: TimingTotals, name: string, ms: number): void {
  if (name === '__proto__') return
  if (!Object.hasOwn(timing.tools, name)) {
    if (Object.keys(timing.tools).length >= TOOL_TIMING_CAP) {
      let minKey = ''
      let minMs = Infinity
      for (const k in timing.tools) {
        if (timing.tools[k].ms < minMs) {
          minMs = timing.tools[k].ms
          minKey = k
        }
      }
      const kept: Record<string, ToolTimingTotals> = {}
      for (const k in timing.tools) if (k !== minKey) kept[k] = timing.tools[k]
      timing.tools = kept
    }
    timing.tools[name] = {calls: 1, ms}
    return
  }
  const cur = timing.tools[name]
  timing.tools[name] = {calls: cur.calls + 1, ms: cur.ms + ms}
}

const IDLE_MIN_MS = 120_000

interface IdleWindow {
  start: number
  end: number
}

export function idleGapWindows(beats: readonly number[], from: number, to: number, zoneStart: number): IdleWindow[] {
  const windows: IdleWindow[] = []
  let prev = from
  for (const t of beats) {
    if (!(t > prev) || !Number.isFinite(t)) continue
    if (t >= to) break
    pushIdleGap(windows, prev, t, zoneStart)
    prev = t
  }
  pushIdleGap(windows, prev, to, zoneStart)
  return windows
}

function pushIdleGap(windows: IdleWindow[], from: number, to: number, zoneStart: number): void {
  const idleFrom = Math.max(from, zoneStart)
  if (Number.isFinite(idleFrom) && to - idleFrom >= IDLE_MIN_MS) windows.push({start: idleFrom, end: to})
}

export function mergeWindows(list: readonly IdleWindow[]): IdleWindow[] {
  const sorted = list.filter(w => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start).sort((a, b) => a.start - b.start || a.end - b.end)
  const out: IdleWindow[] = []
  for (const window of sorted) {
    const last = out.at(-1)
    if (last !== undefined && window.start <= last.end) {
      if (window.end > last.end) last.end = window.end
      continue
    }
    out.push({...window})
  }
  return out
}

export function carveWindows(out: TimingSpan[], kind: TimingSpan['kind'], from: number, to: number, idle: readonly IdleWindow[]): number {
  if (!(to > from)) return 0
  let cursor = from
  let carved = 0
  for (const window of idle) {
    if (window.end <= cursor) continue
    if (window.start >= to) break
    const a = Math.max(cursor, window.start)
    if (a > cursor) out.push({kind, start: cursor, end: a})
    const b = Math.min(to, window.end)
    carved += b - a
    cursor = Math.max(cursor, b)
    if (cursor >= to) break
  }
  if (to > cursor) out.push({kind, start: cursor, end: to})
  return carved
}
