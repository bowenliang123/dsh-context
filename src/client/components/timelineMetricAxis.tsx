import type { ReactElement } from 'react'
import { METRIC_TEXT, metricPercentLabel, type TimelineMetric } from '../timelineMetric'
import type { ViewKit } from '../viewkit'

interface MetricAxisProps {
  metric: TimelineMetric | null
  max: number | null
  kit: ViewKit
}

export function MetricAxis({ metric, max, kit }: MetricAxisProps): ReactElement | null {
  if (metric === null) return null
  const label = (value: number): string => (metric === 'duration' ? kit.fmtDuration(value) : metric === 'cache' ? metricPercentLabel(value) : kit.fmt(value))
  const at = (value: number): string => (max === null ? '—' : label(value))
  const top = max ?? 0
  const rows = [
    ['top', at(top)],
    ['q3', at(Math.round((top * 3) / 4))],
    ['mid', at(Math.round(top / 2))],
    ['q1', at(Math.round(top / 4))],
    ['bot', '0'],
  ] as const
  return (
    <div className="lc-axis lc-axis-r lc-axis-milestones" title={kit.t(METRIC_TEXT[metric].axis)}>
      <span className="lc-axis-sizer" aria-hidden="true">
        {rows.map(([row, text]) => (
          <span key={row}>{text}</span>
        ))}
      </span>
      {rows.map(([row, text]) => (
        <span key={row} className={`lc-axis-${row}`}>
          {text}
        </span>
      ))}
    </div>
  )
}
