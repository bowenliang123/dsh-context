import { useMemo, type ReactElement } from 'react'
import type { RequestRecord, TimingSpan } from '../../shared/types'
import type { ViewKit } from '../viewkit'
import { timingTurnTicksOf } from './timingTurns'
import { StatsStrip, stripGradientOf, stripModelOf, stripTurnTicksOf, type StripBand } from './statsStrip'

export const TIMING_COLOR: Record<TimingSpan['kind'], string> = {
  ttft: 'var(--color-blue-500)',
  reasoning: 'var(--color-violet-500)',
  text: 'var(--color-pink-500)',
  toolarg: 'var(--color-amber-500)',
  tools: 'var(--color-teal-500)',
  other: 'var(--color-slate-400)',
}

const KIND_LABEL: Record<TimingSpan['kind'], string> = {
  ttft: 'timing.ttft',
  reasoning: 'timing.reasoning',
  text: 'timing.text',
  toolarg: 'timing.toolArgs',
  tools: 'timing.tools',
  other: 'timing.other',
}

export function timingGradientOf(
  bands: readonly { kind: TimingSpan['kind']; leftPct: number; widthPct: number }[],
  only: TimingSpan['kind'] | null,
): string {
  return stripGradientOf(
    bands.map(band => ({ key: band.kind, color: TIMING_COLOR[band.kind], leftPct: band.leftPct, widthPct: band.widthPct })),
    only,
  )
}

export function makeTimingStrip(kit: ViewKit): (props: {
  spans: TimingSpan[]
  requests?: RequestRecord[]
  hoverKey?: string | null
  onHoverKey?: (key: string | null) => void
  locale?: string
}) => ReactElement | null {
  const { t, fmtDuration, fmtTime } = kit
  return function TimingStrip(props: {
    spans: TimingSpan[]
    requests?: RequestRecord[]
    hoverKey?: string | null
    onHoverKey?: (key: string | null) => void
    locale?: string
  }): ReactElement | null {
    const model = useMemo(() => {
      const valid = props.spans.filter(s =>
        Object.hasOwn(TIMING_COLOR, s.kind)
        && Number.isFinite(s.start)
        && Number.isFinite(s.end)
        && s.end > s.start)
      if (valid.length === 0) return null
      let total = 0
      for (const s of valid) total += s.end - s.start
      const bands: StripBand[] = valid.map(s => ({
        key: s.kind,
        color: TIMING_COLOR[s.kind],
        value: s.end - s.start,
        tip: `${t(KIND_LABEL[s.kind])} ${fmtDuration(s.end - s.start)} · ${fmtTime(s.start)}`,
      }))
      const turnTicks = stripTurnTicksOf(kit, timingTurnTicksOf(valid, props.requests, total))
      return { model: stripModelOf(bands), turnTicks }
    }, [props.spans, props.requests, kit, t, fmtDuration, fmtTime, props.locale])
    if (model === null) return null
    return (
      <StatsStrip
        model={model.model}
        formatAxis={fmtDuration}
        ariaLabel={t('timing.strip')}
        turnTicks={model.turnTicks}
        hoverKey={props.hoverKey}
        onHoverKey={props.onHoverKey}
      />
    )
  }
}
