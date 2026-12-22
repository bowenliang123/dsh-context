import { plausibleTpsOf } from '../shared/tps'
import type { RequestRecord } from '../shared/types'
import { cacheHitRate, isBilledInput } from './format'

export type TimelineMetric = 'duration' | 'tps' | 'cache'

export const TIMELINE_METRICS: readonly TimelineMetric[] = ['duration', 'tps', 'cache']

export function metricOfChoice(choice: string): TimelineMetric | null {
  return TIMELINE_METRICS.find(metric => metric === choice) ?? null
}

export const METRIC_TEXT: Record<TimelineMetric, { label: string; tip: string; axis: string }> = {
  duration: { label: 'timeline.duration', tip: 'timeline.durationTip', axis: 'timeline.duration' },
  tps: { label: 'timeline.tps', tip: 'timeline.tpsTip', axis: 'timeline.tps' },
  cache: { label: 'timeline.cacheAxis', tip: 'timeline.cacheTip', axis: 'timeline.cacheAxis' },
}

export function metricValueOf(req: RequestRecord | undefined, metric: TimelineMetric | null): number | null {
  if (req === undefined || metric === null) return null
  if (metric === 'duration') return req.activeMs ?? null
  if (metric === 'tps') return plausibleTpsOf(req.tps)
  if (req.cacheRead === undefined) return null
  return cacheHitRate(req.cacheRead, req.prompt ?? 0)
}

export function metricCeilingOf(values: readonly number[], metric: TimelineMetric | null): number | null {
  if (values.length === 0 || metric === null) return null
  if (metric === 'cache') return 100
  let max = 0
  for (const value of values) if (value > max) max = value
  return max
}

export function metricMaxOf(requests: readonly RequestRecord[], metric: TimelineMetric | null): number | null {
  if (metric === null) return null
  if (metric === 'cache') {
    for (const req of requests) if (metricValueOf(req, 'cache') !== null) return 100
    return null
  }
  let max: number | null = null
  for (const req of requests) {
    const value = metric === 'duration' ? (req.activeMs ?? null) : metricValueOf(req, 'tps')
    if (value === null) continue
    if (max === null || value > max) max = value
  }
  return max
}

export function metricPercentLabel(value: number): string {
  return `${Math.round(value)}%`
}

export function zeroUnreportedCacheReads(requests: RequestRecord[]): RequestRecord[] {
  let reportsReads = false
  for (const req of requests) {
    if ((req.cacheRead ?? 0) > 0) {
      reportsReads = true
      break
    }
  }
  if (!reportsReads) return requests
  let zeroed: RequestRecord[] | null = null
  for (let i = 0; i < requests.length; i++) {
    const req = requests[i]
    if (req.cacheRead !== undefined || !isBilledInput(req.prompt ?? 0)) continue
    zeroed ??= [...requests]
    zeroed[i] = { ...req, cacheRead: 0 }
  }
  return zeroed ?? requests
}
