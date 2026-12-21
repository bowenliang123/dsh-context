import { useCallback, useEffect, useState } from 'react'
import type { HistoryPage, RequestRecord } from '../shared/types'
import { FACTS_ROUTE, HISTORY_ROUTE } from './apiRoutes'
import { loadAllHistory } from './historyPaging'
import { postRoute } from './route'
import { factsOf, historyOf, type HistoryCursor, type HistoryFetcher } from './timelineWire'

export interface IncrementRequest {
  time: number
  total: number
}

export interface FleetSeriesTarget {
  id: string
  updatedAt: number
  requests?: number
}

export interface FleetSeriesState {
  series: ReadonlyMap<string, readonly IncrementRequest[]>
  pending: boolean
  failed: boolean
  retry: () => void
}

interface SeriesLoadState {
  series: ReadonlyMap<string, readonly IncrementRequest[]>
  pending: boolean
  failed: boolean
  idle: boolean
}

const EMPTY: SeriesLoadState = { series: new Map(), pending: false, failed: false, idle: true }

const HISTORY_PAGE = 1_000

async function fullHistorySeries(id: string, signal?: AbortSignal): Promise<IncrementRequest[]> {
  const options = { label: 'fleet-series', ...signal === undefined ? {} : { signal } }
  const readPage = (cursor: HistoryCursor | undefined, limit: number): Promise<HistoryPage | null> => postRoute(
    HISTORY_ROUTE,
    {
      sessionId: id,
      part: 'requests',
      limit,
      ...cursor?.beforeSeq === undefined ? {} : { beforeSeq: cursor.beforeSeq },
    },
    historyOf,
    options,
  )
  const first = await readPage(undefined, HISTORY_PAGE)
  if (first === null) throw new Error('fleet-series history read failed')
  let cached: HistoryPage | null = first
  const history: HistoryFetcher = (_part, cursor) => {
    if (cursor === undefined && cached !== null) {
      const page = cached
      cached = null
      return Promise.resolve(page)
    }
    return readPage(cursor, HISTORY_PAGE)
  }
  const rows = await loadAllHistory<RequestRecord>(history, 'requests', {
    rev: first.rev,
    cancelled: () => false,
  })
  if (!Array.isArray(rows)) throw new Error('fleet-series history read failed')
  return rows.map(request => ({ time: request.time, total: request.total }))
}

export async function fetchFleetSeries(
  targets: readonly FleetSeriesTarget[],
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, readonly IncrementRequest[]>> {
  if (targets.length === 0) return new Map()
  const reads = await Promise.all(targets.map(async target => {
    const read = await postRoute(FACTS_ROUTE, { sessionId: target.id, parts: ['series'] }, value => factsOf(value), {
      label: 'fleet-series',
      ...signal === undefined ? {} : { signal },
    })
    const raw = read?.parts.series
    if (raw === undefined) {
      if (target.requests === undefined) throw new Error(`fleet-series missing for ${target.id}`)
      return [target.id, await fullHistorySeries(target.id, signal)] as const
    }
    if (target.requests !== undefined && raw.length < target.requests)
      return [target.id, await fullHistorySeries(target.id, signal)] as const
    return [target.id, raw.map(request => ({ time: request.time, total: request.total }))] as const
  }))
  const series = new Map<string, readonly IncrementRequest[]>()
  for (const [id, requests] of reads) series.set(id, requests)
  return series
}

export function useFleetSeries(targets: readonly FleetSeriesTarget[], enabled: boolean): FleetSeriesState {
  const [state, setState] = useState<SeriesLoadState>(EMPTY)
  const [retryVersion, setRetryVersion] = useState(0)
  const retry = useCallback(() => { setRetryVersion(value => value + 1) }, [])
  const signature = targets.map(target => `${target.id}@${String(target.updatedAt)}@${String(target.requests ?? '')}`).join('\u0001')
  useEffect(() => {
    if (!enabled || targets.length === 0) {
      setState(EMPTY)
      return
    }
    const controller = new AbortController()
    let active = true
    setState({ series: new Map(), pending: true, failed: false, idle: false })
    void fetchFleetSeries(targets, controller.signal).then(series => {
      if (!active) return
      setState({ series, pending: false, failed: false, idle: false })
    }, () => {
      if (!active) return
      setState({ series: new Map(), pending: false, failed: true, idle: false })
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [enabled, retryVersion, signature])
  return {
    series: state.series,
    pending: state.pending || enabled && targets.length > 0 && state.idle,
    failed: state.failed,
    retry,
  }
}
