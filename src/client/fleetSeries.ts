import { useCallback, useEffect, useState } from 'react'
import type { HistoryPage, HistoryRow, RequestRecord, TimingSpan } from '../shared/types'
import { FACTS_ROUTE } from './apiRoutes'
import { makeFactsFetchers } from './detailFetcher'
import { loadAllHistory } from './historyPaging'
import { postRoute } from './route'
import { factsOf, type HistoryFetcher } from './timelineWire'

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
  requests?: number
  detailRev?: number
}

export interface FleetSeriesState {
  series: ReadonlyMap<string, readonly IncrementRequest[]>
  spans?: ReadonlyMap<string, readonly FleetActiveSpan[]>
  pending: boolean
  failed: boolean
  retry: () => void
}

export interface FleetActivityState {
  spans: ReadonlyMap<string, readonly FleetActiveSpan[]>
  pending: boolean
  failed: boolean
  retry: () => void
}

export interface FleetIncrementState extends FleetSeriesState {
  spans: ReadonlyMap<string, readonly FleetActiveSpan[]>
}

interface FleetReadState<T> {
  rows: ReadonlyMap<string, readonly T[]>
  pending: boolean
  failed: boolean
  idle: boolean
}

const HISTORY_PAGE = 1_000

async function loadHistoryRows<T extends HistoryRow>(
  id: string,
  part: 'requests' | 'spans',
  signal?: AbortSignal,
): Promise<T[]> {
  const readPage = makeFactsFetchers(id, signal)?.history
  if (readPage === undefined) throw new Error('fleet-series history read failed')
  const first = await readPage(part, undefined, HISTORY_PAGE)
  if (first === null) throw new Error('fleet-series history read failed')
  let cached: HistoryPage | null = first
  const history: HistoryFetcher = (requestedPart, cursor, limit) => {
    if (cursor === undefined && cached !== null) {
      const page = cached
      cached = null
      return Promise.resolve(page)
    }
    return readPage(requestedPart, cursor, limit)
  }
  const rows = await loadAllHistory<T>(history, part, {
    rev: first.rev,
    cancelled: () => false,
  })
  if (!Array.isArray(rows)) throw new Error('fleet-series history read failed')
  return rows
}

async function fullHistorySeries(id: string, signal?: AbortSignal): Promise<IncrementRequest[]> {
  const rows = await loadHistoryRows<RequestRecord>(id, 'requests', signal)
  return rows.map(request => ({ time: request.time, total: request.total }))
}

async function fullHistoryActivity(id: string, signal?: AbortSignal): Promise<FleetActiveSpan[]> {
  const rows = await loadHistoryRows<TimingSpan>(id, 'spans', signal)
  return rows.map(span => ({ start: span.start, end: span.end }))
}

async function readByTarget<T>(
  targets: readonly FleetSeriesTarget[],
  read: (target: FleetSeriesTarget) => Promise<readonly T[]>,
): Promise<ReadonlyMap<string, readonly T[]>> {
  if (targets.length === 0) return new Map()
  const reads = await Promise.all(targets.map(async target => [target.id, await read(target)] as const))
  const values = new Map<string, readonly T[]>()
  for (const [id, rows] of reads) values.set(id, rows)
  return values
}

export async function fetchFleetSeries(
  targets: readonly FleetSeriesTarget[],
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, readonly IncrementRequest[]>> {
  return readByTarget(targets, async target => {
    const read = await postRoute(FACTS_ROUTE, { sessionId: target.id, parts: ['series'] }, value => factsOf(value), {
      label: 'fleet-series',
      ...signal === undefined ? {} : { signal },
    })
    const raw = read?.parts.series
    if (raw === undefined) {
      if (target.requests === undefined) throw new Error(`fleet-series missing for ${target.id}`)
      return fullHistorySeries(target.id, signal)
    }
    if (target.requests !== undefined && raw.length < target.requests)
      return fullHistorySeries(target.id, signal)
    return raw.map(request => ({ time: request.time, total: request.total }))
  })
}

export async function fetchFleetActivity(
  targets: readonly FleetSeriesTarget[],
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, readonly FleetActiveSpan[]>> {
  return readByTarget(targets, target => fullHistoryActivity(target.id, signal))
}

function fleetTargetSignature(targets: readonly FleetSeriesTarget[]): string {
  return targets.map(target =>
    `${target.id}@${String(target.updatedAt)}@${String(target.requests ?? '')}@${String(target.detailRev ?? '')}`).join('\u0001')
}

function useFleetRead<T>(
  targets: readonly FleetSeriesTarget[],
  enabled: boolean,
  load: (targets: readonly FleetSeriesTarget[], signal?: AbortSignal) => Promise<ReadonlyMap<string, readonly T[]>>,
): { rows: ReadonlyMap<string, readonly T[]>; pending: boolean; failed: boolean; retry: () => void } {
  const [state, setState] = useState<FleetReadState<T>>({ rows: new Map(), pending: false, failed: false, idle: true })
  const [retryVersion, setRetryVersion] = useState(0)
  const retry = useCallback(() => { setRetryVersion(value => value + 1) }, [])
  const signature = fleetTargetSignature(targets)
  useEffect(() => {
    if (!enabled || targets.length === 0) {
      setState({ rows: new Map(), pending: false, failed: false, idle: true })
      return
    }
    const controller = new AbortController()
    let active = true
    setState({ rows: new Map(), pending: true, failed: false, idle: false })
    void load(targets, controller.signal).then(rows => {
      if (!active) return
      setState({ rows, pending: false, failed: false, idle: false })
    }, () => {
      if (!active) return
      setState({ rows: new Map(), pending: false, failed: true, idle: false })
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [enabled, load, retryVersion, signature])
  return {
    rows: state.rows,
    pending: state.pending || enabled && targets.length > 0 && state.idle,
    failed: state.failed,
    retry,
  }
}

export function useFleetActivity(targets: readonly FleetSeriesTarget[], enabled: boolean): FleetActivityState {
  const read = useFleetRead(targets, enabled, fetchFleetActivity)
  return { spans: read.rows, pending: read.pending, failed: read.failed, retry: read.retry }
}

export function useFleetSeries(targets: readonly FleetSeriesTarget[], enabled: boolean): FleetSeriesState {
  const read = useFleetRead(targets, enabled, fetchFleetSeries)
  return { series: read.rows, pending: read.pending, failed: read.failed, retry: read.retry }
}

export function useFleetIncrement(targets: readonly FleetSeriesTarget[], enabled: boolean): FleetIncrementState {
  const series = useFleetSeries(targets, enabled)
  const activity = useFleetActivity(targets, enabled)
  return {
    series: series.series,
    spans: activity.spans,
    pending: series.pending || activity.pending,
    failed: series.failed || activity.failed,
    retry: () => {
      series.retry()
      activity.retry()
    },
  }
}
