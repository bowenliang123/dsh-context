import type { RequestRecord } from '../shared/types'
import { cacheHitRate } from './format'

export type TimelineMetric = 'duration' | 'tps' | 'cache'

export const TIMELINE_METRICS: readonly TimelineMetric[] = ['duration', 'tps', 'cache']

export const METRIC_TEXT: Record<TimelineMetric, { label: string; tip: string; axis: string }> = {
  duration: { label: 'timeline.duration', tip: 'timeline.durationTip', axis: 'timeline.duration' },
  tps: { label: 'timeline.tps', tip: 'timeline.tpsTip', axis: 'timeline.tpsAxis' },
  cache: { label: 'timeline.cache', tip: 'timeline.cacheTip', axis: 'timeline.cacheAxis' },
}

export function metricValueOf(req: RequestRecord | undefined, metric: TimelineMetric): number | null {
  if (req === undefined) return null
  if (metric === 'duration') return req.activeMs ?? null
  if (metric === 'tps') return typeof req.tps === 'number' && Number.isFinite(req.tps) ? req.tps : null
  if (req.cacheRead === undefined) return null
  return cacheHitRate(req.cacheRead, req.prompt ?? 0)
}

export function metricCeilingOf(values: readonly number[], metric: TimelineMetric): number | null {
  if (values.length === 0) return null
  if (metric === 'cache') return 100
  if (metric === 'duration') {
    let max = 0
    for (const value of values) if (value > max) max = value
    return max
  }
  const sorted = [...values].sort((left, right) => left - right)
  const count = Math.ceil(sorted.length * 0.95)
  let max = 0
  for (let i = 0; i < count; i++) if (sorted[i] > max) max = sorted[i]
  return max
}

export function metricMaxOf(requests: readonly RequestRecord[], metric: TimelineMetric): number | null {
  if (metric === 'cache') {
    for (const req of requests) if (metricValueOf(req, 'cache') !== null) return 100
    return null
  }
  if (metric === 'duration') {
    let max: number | null = null
    for (const req of requests) {
      const value = req.activeMs
      if (value === undefined) continue
      if (max === null || value > max) max = value
    }
    return max
  }
  const values: number[] = []
  for (const req of requests) {
    const value = metricValueOf(req, 'tps')
    if (value !== null) values.push(value)
  }
  return metricCeilingOf(values, 'tps')
}

export function metricPercentLabel(value: number): string {
  return `${Math.round(value)}%`
}
