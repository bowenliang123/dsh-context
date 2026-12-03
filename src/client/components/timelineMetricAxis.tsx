import type { ReactElement } from 'react'
import { METRIC_TEXT, metricPercentLabel, type TimelineMetric } from '../timelineMetric'
import type { ViewKit } from '../viewkit'

interface MetricAxisProps {
  metric: TimelineMetric | null
  max: number | null
  kit: ViewKit
}

export function MetricAxis({ metric, max, kit }: MetricAxisProps): ReactElement {
  if (metric === null) return <div className="lc-axis lc-axis-r lc-axis-milestones" aria-hidden="true" />
  const label = (value: number): string =>
    metric === 'duration' ? kit.fmtDuration(value) : metric === 'cache' ? metricPercentLabel(value) : kit.fmt(value)
  const at = (value: number): string => (max === null ? '—' : label(value))
  const top = max ?? 0
  return (
    <div className="lc-axis lc-axis-r lc-axis-milestones" title={kit.t(METRIC_TEXT[metric].axis)}>
      <span className="lc-axis-top">{at(top)}</span>
      <span className="lc-axis-q3">{at(Math.round(top * 3 / 4))}</span>
      <span className="lc-axis-mid">{at(Math.round(top / 2))}</span>
      <span className="lc-axis-q1">{at(Math.round(top / 4))}</span>
      <span className="lc-axis-bot">{'0'}</span>
    </div>
  )
}
