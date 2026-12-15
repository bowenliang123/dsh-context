import type { ReactElement } from 'react'
import { formatCost, toCurrency, type CostCurrency } from '../cost'
import type { OverviewSeriesBucket } from '../../shared/types'
import type { ViewKit } from '../viewkit'
import { IconData } from '../primitives'
import { SkeletonPlot } from './skeleton'

export interface OverviewUsageProps {
  series: readonly OverviewSeriesBucket[] | null
  currency: CostCurrency
  pending?: boolean
}

const TICKS: readonly number[] = [0, 25, 50, 75, 100]

export function makeOverviewUsage(kit: ViewKit): (props: OverviewUsageProps) => ReactElement {
  const { t, fmt } = kit
  return function OverviewUsage(props: OverviewUsageProps): ReactElement {
    const items = (props.series ?? []).map(bucket => ({
      ...bucket,
      cost: bucket.costUsd === null ? null : toCurrency(bucket.costUsd, props.currency),
    }))
    const empty = items.length === 0 || items.every(item => item.tokens <= 0 && item.cost === null)
    let maxTokens = 0
    let maxCost = 0
    for (const item of items) {
      if (item.tokens > maxTokens) maxTokens = item.tokens
      if (item.cost !== null && item.cost > maxCost) maxCost = item.cost
    }
    const heightOf = (value: number, max: number): string => (max <= 0 || value <= 0 ? '0%' : `${Math.max(4, Math.round((value / max) * 100))}%`)
    const tickOf = (percent: number): string => fmt(Math.round((maxTokens * percent) / 100))
    const costTickOf = (percent: number): string => {
      if (maxCost <= 0) return '—'
      return percent === 0 ? '0' : formatCost((maxCost * percent) / 100, props.currency)
    }
    const labelEvery = Math.max(1, Math.ceil(items.length / 7))
    const title = t('ov.usage.title')
    return (
      <div className="lc-card lc-ov-usage">
        <div className="lc-card-title">
          <span className="lc-card-title-text">
            <IconData size={14} />
            {title}
          </span>
        </div>
        {empty || items.length === 0
          ? (props.pending === true
            ? (
              <div className="lc-ov-usage-plot lc-ov-usage-plot-skel" aria-hidden="true">
                <div className="lc-ov-usage-grid"><SkeletonPlot /></div>
              </div>
            )
            : <div className="lc-empty">{t('ov.usage.empty')}</div>)
          : (
            <>
              <div className="lc-ov-usage-plot" role="group" aria-label={title}>
                <div className="lc-ov-usage-rail lc-ov-usage-rail-l" aria-hidden="true">
                  {TICKS.map(p => <span key={p} className="lc-ov-usage-tick" style={{ top: `${100 - p}%` }}>{tickOf(p)}</span>)}
                </div>
                <div className="lc-ov-usage-grid">
                  <div className="lc-ov-usage-cols">
                    {TICKS.map(p => (
                      <span
                        key={p}
                        className={`lc-ov-usage-line${p === 0 ? ' lc-ov-usage-line-0' : ''}`}
                        style={{ bottom: `${p}%` }}
                        aria-hidden="true"
                      />
                    ))}
                    {items.map((item) => {
                      const span = item.from === item.to ? item.from : `${item.from} – ${item.to}`
                      const cost = item.cost
                      const label = `${span}\n${t('ov.usage.tokens')} ${fmt(item.tokens)}\n${t('ov.usage.costTip')} ${cost === null ? '—' : formatCost(cost, props.currency)}`
                      return (
                        <div key={item.from} className="lc-ov-usage-col" data-lc-tip={label}>
                          <div className="lc-ov-usage-bars">
                            <span
                              className="lc-ov-usage-bar lc-ov-usage-tokens"
                              style={{ height: heightOf(item.tokens, maxTokens) }}
                            >
                              {item.tokens > 0 && items.length <= 7 && <span className="lc-ov-usage-value">{fmt(item.tokens)}</span>}
                            </span>
                            <span
                              className="lc-ov-usage-bar lc-ov-usage-cost"
                              style={{ height: cost === null ? '0%' : heightOf(cost, maxCost) }}
                            />
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
                <div className="lc-ov-usage-rail lc-ov-usage-rail-r" aria-hidden="true">
                  {TICKS.map(p => <span key={p} className="lc-ov-usage-tick" style={{ top: `${100 - p}%` }}>{costTickOf(p)}</span>)}
                </div>
                <div className="lc-ov-usage-days" aria-hidden="true">
                  {items.map((item, index) => (
                    <span key={item.from} className="lc-ov-usage-day">{index % labelEvery === 0 ? item.from.slice(5) : ''}</span>
                  ))}
                </div>
              </div>
            </>
          )}
        <div className="lc-ov-usage-key" aria-hidden="true">
          <span className="lc-ov-usage-swatch lc-ov-usage-tokens" />
          <span className="lc-ov-usage-key-label">{t('ov.usage.tokens')}</span>
          <span className="lc-ov-usage-swatch lc-ov-usage-cost" />
          <span className="lc-ov-usage-key-label">{t('ov.usage.cost')}</span>
        </div>
      </div>
    )
  }
}
