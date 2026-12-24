import { type ReactElement } from 'react'
import type { TokenUsage } from '../../shared/types'
import { billedParts } from '../categories'
import { cacheHitPercent } from '../format'
import { IconDatabase } from '../primitives'
import { numOf } from '../services'
import type { ViewKit } from '../viewkit'
import type { DonutProps } from './donut'
import { SliceList } from './sliceList'
import { useStatsCardHover } from './statsLink'
import { tokenRowsOf } from './tokenRows'
import { makeTokenStrip, type TokenStripProps } from './tokenStrip'

const NO_USAGE: TokenUsage = { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }

export interface StatsTokensProps extends Omit<TokenStripProps, 'hoverKey' | 'onHoverKey'> {
  linkKey?: string | null
  onLink?: (key: string | null) => void
}

export function makeStatsTokens(kit: ViewKit, Donut: (props: DonutProps) => ReactElement): (props: StatsTokensProps) => ReactElement {
  const { t, fmt } = kit
  const TokenStrip = makeTokenStrip(kit)
  return function StatsTokens(props: StatsTokensProps): ReactElement {
    const { linkKey, onLink, ...stripProps } = props
    const linked = linkKey !== null && linkKey !== undefined
    const { activeKey, onHoverKey, onPointerHover } = useStatsCardHover(linkKey, onLink)
    const input = props.usage !== null ? numOf(props.usage.uncachedInputTokens) + numOf(props.usage.cacheReadTokens) + numOf(props.usage.cacheWriteTokens) : 0
    const output = props.usage !== null ? numOf(props.usage.outputTokens) : 0
    const total = input + output
    const hit = props.usage === null ? null : cacheHitPercent(numOf(props.usage.cacheReadTokens), input)
    const parts = billedParts(props.current, props.breakdown, props.usage ?? NO_USAGE, { reasoning: props.generatedReasoning, answers: props.generatedAnswerTokens, calls: props.generatedCallTokens })
    const shown = parts.some(p => p.value > 0) ? parts.filter(p => p.value > 0) : parts
    const rows = tokenRowsOf(kit, shown, total)
    return (
      <div className="lc-card lc-col-donut lc-stat-pop flex-1 min-w-[min(360px,100%)]" data-link={linked ? '1' : undefined}>
        <div className="lc-card-title">
          <span className="lc-card-title-text">
            <IconDatabase size={14} />
            {t('tokens.title')}
          </span>
          {hit !== null && (
            <span className="lc-card-rate" title={t('stats.cacheHitTip')}>
              {t('stats.cacheHit')} {hit}%
            </span>
          )}
        </div>
        <div className="lc-donut-row flex items-center justify-start gap-3 min-w-0 @max-[320px]/lc-card:gap-2 @max-[240px]/lc-card:flex-wrap">
          <Donut segments={shown} size={96} centerTop={props.usage === null ? '—' : fmt(total)} centerSub={t('tokens.total')} hoverKey={activeKey} onHoverKey={onPointerHover} />
          <SliceList rows={rows} hoverKey={activeKey} onHoverKey={onHoverKey} onPointerHover={onPointerHover} />
        </div>
        <TokenStrip {...stripProps} hoverKey={activeKey} onHoverKey={onPointerHover} />
      </div>
    )
  }
}
