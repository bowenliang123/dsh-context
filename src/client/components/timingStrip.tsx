import { useMemo, type ReactElement } from 'react'
import type { TimingSpan } from '../../shared/types'
import type { ViewKit } from '../viewkit'
import { DuneStrip, type DuneBand } from './duneStrip'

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

export function makeTimingStrip(kit: ViewKit): (props: {
  spans: TimingSpan[]
  hoverKey?: string | null
  onHoverKey?: (key: string | null) => void
  locale?: string
}) => ReactElement | null {
  const { t, fmtDuration, fmtTime } = kit
  return function TimingStrip(props: {
    spans: TimingSpan[]
    hoverKey?: string | null
    onHoverKey?: (key: string | null) => void
    locale?: string
  }): ReactElement | null {
    const bands = useMemo<DuneBand[]>(() => props.spans
      .filter(span => Object.hasOwn(TIMING_COLOR, span.kind)
        && Number.isFinite(span.start)
        && Number.isFinite(span.end)
        && span.end > span.start)
      .map((span) => {
        const ms = span.end - span.start
        return {
          key: span.kind,
          value: ms,
          color: TIMING_COLOR[span.kind],
          tip: `${t(KIND_LABEL[span.kind])} ${fmtDuration(ms)} · ${fmtTime(span.start)}`,
        }
      }), [props.spans, t, fmtDuration, fmtTime, props.locale])
    if (bands.length === 0) return null
    return (
      <DuneStrip
        bands={bands}
        ariaLabel={t('timing.strip')}
        hoverKey={props.hoverKey}
        onHoverKey={props.onHoverKey}
      />
    )
  }
}
