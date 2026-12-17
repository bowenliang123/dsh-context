import { useMemo, useRef, type ReactElement } from 'react'
import type { ContextBreakdown, ContextTimeline, RequestRecord, Snapshot, SurfaceNode, TokenUsage } from '../../shared/types'
import { RING_COLOR } from '../categories'
import type { DetailState } from '../detailStore'
import type { ViewKit } from '../viewkit'
import { tokenSequenceOf, tokenWindowCompleteOf, type TokenSequenceInput, type TokenSequenceSlice } from '../tokenSequence'
import { StatsStrip, StripReserve, stripModelOf, type StripBand } from './statsStrip'
import { tokenLabelOf } from './tokenRows'

export interface TokenStatsInput {
  usage: TokenUsage | null
  current: Snapshot['current']
  breakdown: ContextBreakdown | null
  generatedReasoning?: number
  generatedAnswerTokens?: number
  generatedCallTokens?: number
}

export interface TokenStripProps extends TokenStatsInput {
  locale?: string
  nodes?: readonly SurfaceNode[]
  requests?: readonly RequestRecord[]
  reserve?: boolean
  hoverKey?: string | null
  onHoverKey?: (key: string | null) => void
}

export function tokenStripReservedOf(detailState: DetailState, hasSequence: boolean, steps: number): boolean {
  return detailState !== 'legacy' && detailState !== 'failed' && !hasSequence && steps > 0
}

export interface TokenWindowState {
  stats: TokenStatsInput
  nodes?: readonly SurfaceNode[]
  requests?: readonly RequestRecord[]
  reserve: boolean
}

interface TokenCacheEntry {
  sessionId: string | undefined
  stats: TokenStatsInput
  nodes: SurfaceNode[]
  requests: RequestRecord[]
}

export function useTokenWindow(
  sessionId: string | undefined,
  data: ContextTimeline,
  detailState: DetailState,
  steps: number,
  usage: TokenUsage | null,
  breakdown: ContextBreakdown | null,
): TokenWindowState {
  const cache = useRef<TokenCacheEntry | null>(null)
  if (cache.current?.sessionId !== sessionId) cache.current = null
  const live: TokenStatsInput = {
    usage,
    current: data.current,
    breakdown,
    generatedReasoning: data.generatedReasoning,
    generatedAnswerTokens: data.generatedAnswerTokens,
    generatedCallTokens: data.generatedCallTokens,
  }
  if (tokenWindowCompleteOf(data)) cache.current = { sessionId, stats: live, nodes: data.nodes, requests: data.requests }
  const cached = cache.current
  if (cached === null) return { stats: live, reserve: tokenStripReservedOf(detailState, false, steps) }
  return { stats: cached.stats, nodes: cached.nodes, requests: cached.requests, reserve: false }
}

export function tokenSliceTipOf(kit: ViewKit, slice: TokenSequenceSlice): string {
  const { t, fmt } = kit
  const meta: string[] = []
  if (slice.generated === true) meta.push(t('tokens.generated'))
  if (slice.hint !== undefined) meta.push(slice.hint)
  if (slice.turn !== undefined && slice.step !== undefined) meta.push(t('tip.stepAt', { t: slice.turn, s: slice.step }))
  const label = tokenLabelOf(kit, slice.key)
  return `${label}${meta.length > 0 ? ` · ${meta.join(' · ')}` : ''} ≈${fmt(slice.value)}`
}

export function tokenBandsOf(kit: ViewKit, input: TokenSequenceInput): StripBand[] {
  return tokenSequenceOf(input).map(slice => ({
    key: slice.key,
    color: RING_COLOR[slice.key],
    value: slice.value,
    tip: tokenSliceTipOf(kit, slice),
  }))
}

export function makeTokenStrip(kit: ViewKit): (props: TokenStripProps) => ReactElement | null {
  const { t, fmt } = kit
  return function TokenStrip(props: TokenStripProps): ReactElement | null {
    const model = useMemo(() => {
      const bands = tokenBandsOf(kit, {
        usage: props.usage,
        current: props.current,
        breakdown: props.breakdown,
        generated: {
          reasoning: props.generatedReasoning,
          answers: props.generatedAnswerTokens,
          calls: props.generatedCallTokens,
        },
        nodes: props.nodes,
        requests: props.requests,
      })
      return bands.length === 0 ? null : stripModelOf(bands)
    }, [
      kit, props.usage, props.current, props.breakdown, props.generatedReasoning,
      props.generatedAnswerTokens, props.generatedCallTokens, props.locale, props.nodes, props.requests,
    ])
    if (model === null) return props.reserve === true ? <StripReserve /> : null
    return (
      <StatsStrip
        model={model}
        formatAxis={fmt}
        ariaLabel={t('tokens.strip')}
        hoverKey={props.hoverKey}
        onHoverKey={props.onHoverKey}
      />
    )
  }
}
