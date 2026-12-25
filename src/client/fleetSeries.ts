import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { asPlainObject } from '../shared/decode'
import { FLEET_SERIES_ROUTE } from './apiRoutes'
import {
  FleetTimelineController,
  INITIAL_EMPTY_SNAPSHOT,
  sortedRefreshKeyOf,
  targetKeyOf,
  type Clock,
  type FleetTimelineControllerOptions,
  type FleetTimelineTimings,
  type FleetSeriesBatch,
  type MemberPair,
  type MissingInfo,
  type FleetSnapshotState,
  type IncrementRequest,
  type FleetActiveSpan,
} from './fleetTimelineController'
import { postRoute } from './route'

export type { IncrementRequest, FleetActiveSpan, MemberPair, MissingInfo, FleetSeriesBatch, Clock }

const BUSY_RETRY_AFTER_MS = 400
const UNREADABLE_RETRY_AFTER_MS = 15_000

export interface FleetSeriesTarget {
  id: string
  updatedAt: number
  detailRev?: number
}

export interface FleetSeriesState {
  series: ReadonlyMap<string, readonly IncrementRequest[]>
  spans?: ReadonlyMap<string, readonly FleetActiveSpan[]>
  partial?: { loaded: number; total: number }
  pending: boolean
  failed: boolean
  retry: () => void
}

export interface FleetIncrementState extends FleetSeriesState {
  spans: ReadonlyMap<string, readonly FleetActiveSpan[]>
}

export interface FleetControllerHandle {
  update(targets: readonly FleetSeriesTarget[], enabled: boolean, currentId: string): void
  retry: () => void
  dispose(): void
}

export interface FleetIncrementHookDeps {
  fetchBatch?: (ids: readonly string[], signal: AbortSignal) => Promise<FleetSeriesBatch>
  timings?: Partial<FleetTimelineTimings>
  random?: () => number
  clock?: Clock
  roundWatchdogMs?: number
  createController?: (options: FleetTimelineControllerOptions) => FleetControllerHandle
}

function finitePairOf(value: unknown): [number, number] | null {
  if (!Array.isArray(value) || value.length !== 2) return null
  const a: unknown = value[0]
  const b: unknown = value[1]
  if (typeof a !== 'number' || !Number.isFinite(a) || typeof b !== 'number' || !Number.isFinite(b)) return null
  return [a, b]
}

export function memberPairOf(value: unknown): MemberPair | null {
  const entry = asPlainObject(value)
  if (entry === null || !Array.isArray(entry.s) || !Array.isArray(entry.a)) return null
  const series: IncrementRequest[] = []
  for (const row of entry.s) {
    const pair = finitePairOf(row)
    if (pair === null) return null
    series.push({ time: pair[0], total: pair[1] })
  }
  const spans: FleetActiveSpan[] = []
  for (const row of entry.a) {
    const pair = finitePairOf(row)
    if (pair === null) return null
    if (pair[1] > pair[0]) spans.push({ start: pair[0], end: pair[1] })
  }
  return { series, spans }
}

function retryAfterOf(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(60_000, Math.max(100, Math.floor(value)))
}

export function fleetSeriesBatchOf(value: unknown, wantedIds: ReadonlySet<string>): FleetSeriesBatch | null {
  const rec = asPlainObject(value)
  if (rec === null) return null
  const rawMembers = asPlainObject(rec.members)
  const rawMissing = asPlainObject(rec.missing)
  if (rawMembers === null || rawMissing === null) return null
  const members = new Map<string, MemberPair>()
  const missing = new Map<string, MissingInfo>()
  for (const [id, item] of Object.entries(rawMembers)) {
    if (!wantedIds.has(id)) continue
    const pair = memberPairOf(item)
    if (pair === null) {
      missing.set(id, { reason: 'unreadable', retryAfterMs: UNREADABLE_RETRY_AFTER_MS })
      continue
    }
    members.set(id, pair)
  }
  for (const [id, item] of Object.entries(rawMissing)) {
    if (!wantedIds.has(id) || members.has(id) || missing.has(id)) continue
    const info = asPlainObject(item)
    const reason: 'busy' | 'unreadable' = info?.reason === 'unreadable' ? 'unreadable' : 'busy'
    const retryAfterMs = retryAfterOf(info?.retryAfterMs, reason === 'unreadable' ? UNREADABLE_RETRY_AFTER_MS : BUSY_RETRY_AFTER_MS)
    missing.set(id, { reason, retryAfterMs })
  }
  return { members, missing }
}

export async function fetchFleetSeriesBatch(ids: readonly string[], signal?: AbortSignal): Promise<FleetSeriesBatch> {
  const wanted = new Set(ids)
  const batch = await postRoute(FLEET_SERIES_ROUTE, { ids: [...ids] }, value => fleetSeriesBatchOf(value, wanted), { label: 'fleet-series', ...(signal === undefined ? {} : { signal }) })
  if (batch === null) throw new Error('fleet-series batch missing')
  return batch
}

const EMPTY_SERIES = new Map<string, readonly IncrementRequest[]>()
const EMPTY_SPANS = new Map<string, readonly FleetActiveSpan[]>()

interface SnapshotScopeRecord {
  value: FleetSnapshotState
  scopeKey: string
}

export function createFleetIncrementHook(deps: FleetIncrementHookDeps = {}): (targets: readonly FleetSeriesTarget[], enabled: boolean, currentId: string) => FleetIncrementState {
  const fetchBatch = deps.fetchBatch ?? fetchFleetSeriesBatch
  const makeController = deps.createController ?? ((options: FleetTimelineControllerOptions) => new FleetTimelineController(options))

  return function useFleetIncrement(targets: readonly FleetSeriesTarget[], enabled: boolean, currentId: string): FleetIncrementState {
    const targetKey = targetKeyOf(targets)
    const refreshKey = sortedRefreshKeyOf(targets)
    const scopeKeyRef = useRef(targetKey)
    const [record, setRecord] = useState<SnapshotScopeRecord>(() => ({ value: { ...INITIAL_EMPTY_SNAPSHOT, pending: enabled && targetKey !== '' }, scopeKey: targetKey }))
    const ctrlRef = useRef<FleetControllerHandle | null>(null)
    const inputRef = useRef({ targets, enabled, currentId })
    inputRef.current = { targets, enabled, currentId }

    useEffect(() => {
      const ctrl = makeController({
        fetchBatch,
        onChange: value => {
          setRecord({ value, scopeKey: scopeKeyRef.current })
        },
        ...(deps.timings === undefined ? {} : { timings: deps.timings }),
        ...(deps.random === undefined ? {} : { random: deps.random }),
        ...(deps.clock === undefined ? {} : { clock: deps.clock }),
        ...(deps.roundWatchdogMs === undefined ? {} : { roundWatchdogMs: deps.roundWatchdogMs }),
      })
      ctrlRef.current = ctrl
      const cur = inputRef.current
      ctrl.update(cur.targets, cur.enabled, cur.currentId)
      return () => {
        ctrl.dispose()
        if (ctrlRef.current === ctrl) ctrlRef.current = null
      }
    }, [])

    useEffect(() => {
      scopeKeyRef.current = targetKey
      ctrlRef.current?.update(inputRef.current.targets, enabled, currentId)
    }, [enabled, targetKey, refreshKey, currentId])

    const retry = useCallback(() => {
      ctrlRef.current?.retry()
    }, [])

    const current = enabled && record.scopeKey === targetKey
    const fallbackPending = enabled && targetKey !== ''
    return useMemo<FleetIncrementState>(() => {
      if (!current) return { series: EMPTY_SERIES, spans: EMPTY_SPANS, pending: fallbackPending, failed: false, retry }
      return { series: record.value.series, spans: record.value.spans, pending: record.value.pending, failed: record.value.failed, partial: record.value.partial, retry }
    }, [current, fallbackPending, record, retry])
  }
}

export const useFleetIncrement = createFleetIncrementHook()
