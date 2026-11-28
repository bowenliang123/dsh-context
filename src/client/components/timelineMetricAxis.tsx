import type { ReactElement } from 'react'
import { METRIC_TEXT, metricPercentLabel, type TimelineMetric } from '../timelineMetric'
import type { ViewKit } from '../viewkit'

interface MetricAxisProps {
  metric: TimelineMetric
  max: number | null
  kit: ViewKit
  clipped?: boolean
}

export function MetricAxis({ metric, max, kit, clipped = false }: MetricAxisProps): ReactElement {
  const label = (value: number): string =>
    metric === 'duration' ? kit.fmtDuration(value) : metric === 'cache' ? metricPercentLabel(value) : kit.fmt(value)
  const at = (value: number, top = false): string => {
    if (max === null) return '—'
    return top && clipped ? `≥${label(value)}` : label(value)
  }
  const top = max ?? 0
  return (
    <div className="lc-axis lc-axis-r lc-axis-milestones" title={kit.t(METRIC_TEXT[metric].axis)}>
      <span className="lc-axis-top">{at(top, true)}</span>
      <span className="lc-axis-q3">{at(Math.round(top * 3 / 4))}</span>
      <span className="lc-axis-mid">{at(Math.round(top / 2))}</span>
      <span className="lc-axis-q1">{at(Math.round(top / 4))}</span>
      <span className="lc-axis-bot">{'0'}</span>
    </div>
  )
}
