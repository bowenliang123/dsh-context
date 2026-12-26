import {useEffect, useMemo, useSyncExternalStore} from 'react'
import type {ContextTimeline, RequestRecord} from '../shared/types'
import {noteCostPending} from './costRefresh'
import {detailStoreOf, EMPTY_SNAP, type DetailState, type FactPart, type FactWindow} from './detailStore'
import {projectionOf, timelineOf, type SessionStandardProps} from './services'
import {useShadowWatch} from './shadowWatch'
import {zeroUnreportedCacheReads} from './timelineMetric'

export {DetailStore, detailBytesOf, detailStoreOf, resetTimelineDetailStores, EMPTY_SNAP} from './detailStore'
export type {DetailState, FactPart, FactWindow} from './detailStore'
export {makeFactsFetchers, makeDetailFetcher, makeDeltaFetcher} from './detailFetcher'
export {deltaOf, detailOf, factsOf, historyOf} from './detailStore'
export type {DeltaFetcher, FactsRead, HistoryCursor, HistoryFetcher} from './detailStore'

export interface TimelineSource {
  data: ContextTimeline | null
  detailState: DetailState
  retryDetail: () => void
  ensurePart: (part: FactPart, window?: FactWindow) => void
  ensureHistory: () => void
}

const noopSubscribe = (): (() => void) => () => {}
const noopRetry = (): void => {}
const noopEnsurePart = (): void => {}
const noopEnsureHistory = noopEnsurePart

const zeroedRequests = new WeakMap<RequestRecord[], RequestRecord[]>()

function withZeroedCacheReads(data: ContextTimeline): ContextTimeline {
  const cached = zeroedRequests.get(data.requests)
  if (cached !== undefined) return cached === data.requests ? data : {...data, requests: cached}
  const zeroed = zeroUnreportedCacheReads(data.requests)
  zeroedRequests.set(data.requests, zeroed)
  return zeroed === data.requests ? data : {...data, requests: zeroed}
}

export function useTimelineSource(props: SessionStandardProps): TimelineSource {
  const head = projectionOf(props, 'contextTimeline', timelineOf)
  const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
  useShadowWatch(sessionId, 'detail')
  const headRev = head !== null && typeof head.detailRev === 'number' ? head.detailRev : null
  const slim = headRev !== null
  const cold = head === null
  const store = useMemo(() => (sessionId !== '' && (slim || cold) ? detailStoreOf(sessionId) : null), [sessionId, slim, cold])
  const snap = useSyncExternalStore(store !== null ? store.subscribe : noopSubscribe, store !== null ? store.getSnapshot : () => EMPTY_SNAP)
  useEffect(() => {
    if (store !== null) store.request(headRev ?? 0)
  }, [store, headRev])

  const detailRev = snap.detail?.rev
  useEffect(() => {
    if (store !== null && detailRev !== undefined) store.ensureHistory()
  }, [store, detailRev])

  return useMemo<TimelineSource>(() => {
    const detail = snap.detail
    const retry = store !== null ? store.retry : noopRetry
    const ensurePart = store !== null ? store.ensurePart : noopEnsurePart
    const ensureHistory = store !== null ? store.ensureHistory : noopEnsureHistory
    if (head !== null && !slim) {
      noteCostPending(head.costRead)
      return {data: withZeroedCacheReads(head), detailState: 'legacy', retryDetail: noopRetry, ensurePart: noopEnsurePart, ensureHistory: noopEnsureHistory}
    }
    const base = head ?? detail?.head ?? null
    if (base === null) {
      const failed = store !== null && (snap.failed || detail !== null)
      return {data: null, detailState: failed ? 'failed' : 'loading', retryDetail: retry, ensurePart, ensureHistory}
    }
    if (detail === null) {
      noteCostPending(base.costRead)
      return {data: base, detailState: snap.failed ? 'failed' : 'loading', retryDetail: retry, ensurePart, ensureHistory}
    }
    noteCostPending(detail.head?.costRead ?? base.costRead)
    const data: ContextTimeline = {
      ...base,
      ...(detail.head?.costRead === undefined ? {} : {costRead: detail.head.costRead}),
      ...(detail.head?.reservePolicy === undefined ? {} : {reservePolicy: detail.head.reservePolicy}),
      requests: detail.requests,
      events: detail.events,
      nodes: detail.nodes,
      droppedNodes: detail.droppedNodes,
      archive: detail.archive,
      ...(detail.systemArchive !== undefined ? {systemArchive: detail.systemArchive} : {}),
      ...(detail.surfaceFloor !== undefined ? {surfaceFloor: detail.surfaceFloor} : {}),
      ...(detail.archiveFloor !== undefined ? {archiveFloor: detail.archiveFloor} : {}),
      ...(detail.fileOps !== undefined ? {fileOps: detail.fileOps} : {}),
      ...(detail.fileOpsFloor !== undefined ? {fileOpsFloor: detail.fileOpsFloor} : {}),
      ...(detail.commands !== undefined ? {commands: detail.commands} : {}),
      ...(detail.commandsFloor !== undefined ? {commandsFloor: detail.commandsFloor} : {}),
      ...(detail.commandStats !== undefined ? {commandStats: detail.commandStats} : {}),
      ...(detail.spans !== undefined ? {spans: detail.spans} : {}),
    }
    return {data: withZeroedCacheReads(data), detailState: 'ready', retryDetail: retry, ensurePart, ensureHistory}
  }, [head, slim, store, snap.detail, snap.failed])
}
