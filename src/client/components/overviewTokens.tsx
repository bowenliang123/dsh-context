import {type ReactElement} from 'react'
import type {TokenPartTotal} from '../overview'
import {IconDatabase} from '../primitives'
import type {ViewKit} from '../viewkit'
import type {DonutProps} from './donut'
import {SkeletonRows} from './skeleton'
import {SliceList} from './sliceList'
import {useStatsCardHover} from './statsLink'
import {tokenRowsOf} from './tokenRows'

export interface OverviewTokensProps {
  tokens: {parts: TokenPartTotal[]; total: number} | null
  pending?: boolean
  linkKey?: string | null
  onLink?: (key: string | null) => void
}

export function makeOverviewTokens(kit: ViewKit, Donut: (props: DonutProps) => ReactElement): (props: OverviewTokensProps) => ReactElement {
  const {t, fmt} = kit
  return function OverviewTokens(props: OverviewTokensProps): ReactElement {
    const {linkKey, onLink} = props
    const linked = linkKey !== null && linkKey !== undefined
    const {activeKey, onHoverKey, onPointerHover} = useStatsCardHover(linkKey, onLink)
    const tokens = props.tokens
    const total = tokens?.total ?? 0
    const shown = tokens !== null && total > 0 ? tokens.parts.filter(p => p.value > 0) : []
    const rows = tokenRowsOf(kit, shown, total)
    return (
      <div className="lc-card lc-col-donut lc-stat-pop flex-1 min-w-[min(360px,100%)]" data-link={linked ? '1' : undefined}>
        <div className="lc-card-title">
          <span className="lc-card-title-text">
            <IconDatabase size={14} />
            {t('tokens.title')}
          </span>
        </div>
        {shown.length === 0 ? (
          props.pending === true ? (
            <div className="lc-donut-row flex items-center justify-start gap-3 min-w-0 @max-[320px]/lc-card:gap-2 @max-[240px]/lc-card:flex-wrap">
              <span className="lc-skel-donut" aria-hidden="true" />
              <SkeletonRows rows={6} />
            </div>
          ) : (
            <div className="lc-empty">{t('ov.stats.empty')}</div>
          )
        ) : (
          <div className="lc-donut-row flex items-center justify-start gap-3 min-w-0 @max-[320px]/lc-card:gap-2 @max-[240px]/lc-card:flex-wrap">
            <Donut
              segments={shown.map(p => ({key: p.key, color: p.color, value: p.value}))}
              size={96}
              centerTop={fmt(total)}
              centerSub={t('tokens.total')}
              hoverKey={activeKey}
              onHoverKey={onPointerHover}
            />
            <SliceList rows={rows} hoverKey={activeKey} onHoverKey={onHoverKey} onPointerHover={onPointerHover} />
          </div>
        )}
      </div>
    )
  }
}
