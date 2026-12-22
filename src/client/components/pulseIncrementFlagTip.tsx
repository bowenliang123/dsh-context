import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { previewOf, settledToneOf, type CommsAgent } from '../commsModel'
import { settledVariantOf, type CommsRow, type SettledVariant } from '../fleetDetail'
import { fmtTime } from '../format'
import type { Translate } from '../i18n'
import type { PulseIncrementFlag, PulseIncrementFlagEvent } from '../pulseIncrementModel'
import { AgentAvatar } from './commsAgent'
import type { TipBox, TipRect } from './tip'

export const MAX_FLAG_TIP_EVENTS = 3

export const FLAG_TIP_KIND_LABELS = { delegation: 'fleet.pulse.delegationShort', report: 'fleet.increment.reportKind' } as const

export type FlagReportTone = ReturnType<typeof settledToneOf>

export interface FlagTipKindView {
  kind: 'delegation' | 'report'
  count: number
  tone: FlagReportTone | null
  color: string
}

export interface PulseIncrementFlagTipProps {
  id: string
  anchor: HTMLButtonElement
  flag: PulseIncrementFlag
  range: string
  agentOf: (id: string) => CommsAgent
  selectedEventKey: string | null
  selectedDelegationKey: string | null
  t: Translate
}

const REPORT_TONE_COLORS: Record<FlagReportTone, string> = {
  done: 'var(--dsw-alias-state-success-primary, #22c55e)',
  warning: 'var(--color-amber-500, #f59e0b)',
  error: 'var(--dsw-alias-state-error-primary, #ef4444)',
  idle: 'var(--dsw-alias-state-idle-primary, var(--dsw-alias-label-tertiary, #8b8b8b))',
}

const TONE_RANK: Record<FlagReportTone, number> = { done: 0, idle: 1, warning: 2, error: 3 }

const TEAL_COLOR = 'var(--color-teal-500, var(--dsw-alias-brand-primary))'

const TIP_GAP = 6
const TIP_MARGIN = 8

export function reportVariantOf(row: CommsRow): SettledVariant | null {
  return settledVariantOf(row.summary ?? row.text)
}

export function reportToneColorOf(tone: FlagReportTone): string {
  return REPORT_TONE_COLORS[tone]
}

export function flagReportToneOf(events: readonly PulseIncrementFlagEvent[]): FlagReportTone {
  let best: FlagReportTone = 'done'
  for (const event of events) {
    if (event.kind !== 'report') continue
    const tone = settledToneOf(reportVariantOf(event.row))
    if (TONE_RANK[tone] > TONE_RANK[best]) best = tone
  }
  return best
}

export function summaryExcerptOf(text: string, max = 120): string {
  const lines = text.split(/\r?\n/)
  const firstLine = lines.find(line => line.trim() !== '') ?? ''
  const plain = previewOf(firstLine === '' ? text : firstLine)
  const chars = Array.from(plain)
  return chars.length <= max ? plain : `${chars.slice(0, max).join('').trimEnd()}…`
}

export function flagEventSelectedOf(event: PulseIncrementFlagEvent, selectedEventKey: string | null, selectedDelegationKey: string | null): boolean {
  return event.kind === 'delegation' ? event.key === selectedDelegationKey : event.key === selectedEventKey
}

export function flagEventShortLabel(event: PulseIncrementFlagEvent, t: Translate): string {
  if (event.kind === 'delegation') return t(FLAG_TIP_KIND_LABELS.delegation)
  const variant = reportVariantOf(event.row)
  return variant !== null ? `${t(FLAG_TIP_KIND_LABELS.report)} · ${t(`fleet.settledShort.${variant}`)}` : t(FLAG_TIP_KIND_LABELS.report)
}

export function flagTipPlacement(anchor: TipRect, box: TipBox, viewport: TipBox): { left: number; top: number } {
  const maxLeft = Math.max(TIP_MARGIN, viewport.width - box.width - TIP_MARGIN)
  const left = Math.round(Math.min(Math.max(anchor.left + anchor.width / 2 - box.width / 2, TIP_MARGIN), maxLeft))
  const below = anchor.bottom + TIP_GAP
  const above = anchor.top - TIP_GAP - box.height
  let top = Math.round(below)
  if (below + box.height > viewport.height - TIP_MARGIN) {
    const maxTop = Math.max(TIP_MARGIN, viewport.height - box.height - TIP_MARGIN)
    top = above >= TIP_MARGIN ? above : Math.round(Math.min(Math.max(below, TIP_MARGIN), maxTop))
  }
  return { left, top }
}

function FlagTipEventRow(props: { event: PulseIncrementFlagEvent; agentOf: (id: string) => CommsAgent; t: Translate; selected: boolean }): ReactElement {
  const { event, t } = props
  let fromId: string
  let toId: string
  let arrow: string
  let mark: ReactElement
  let outcome: { text: string; color: string } | null = null
  let summary: string

  if (event.kind === 'delegation') {
    fromId = event.delegation.from
    toId = event.delegation.to
    arrow = '→'
    mark = (
      <span className="lc-flagtip-mark" style={{ color: TEAL_COLOR }} aria-hidden="true">
        +
      </span>
    )
    const brief = summaryExcerptOf(event.delegation.label ?? '')
    summary = brief === '' ? t(`fleet.pulse.mode.${event.delegation.mode}`) : brief
  } else {
    fromId = event.agentId
    toId = event.row.to
    arrow = '⇢'
    const variant = reportVariantOf(event.row)
    if (variant !== null) {
      const tone = settledToneOf(variant)
      mark = (
        <span className="lc-flagtip-mark" aria-hidden="true">
          <StateDot state={tone} size={8} />
        </span>
      )
      outcome = { text: `· ${t(`fleet.settledShort.${variant}`)}`, color: reportToneColorOf(tone) }
      const reportText = summaryExcerptOf(event.row.report ?? '')
      const structuredText = summaryExcerptOf(event.row.structured ?? '')
      summary = reportText !== '' ? reportText : structuredText !== '' ? structuredText : t('fleet.comms.detail.noReport')
    } else {
      mark = (
        <span className="lc-flagtip-mark" style={{ color: 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))' }} aria-hidden="true">
          •
        </span>
      )
      summary = summaryExcerptOf(event.row.summary ?? event.row.text)
    }
  }

  const from = props.agentOf(fromId)
  const to = props.agentOf(toId)

  return (
    <div className={`lc-flagtip-item${props.selected ? ' is-selected' : ''}`}>
      <div className="lc-flagtip-top">
        {mark}
        <b className="lc-flagtip-kind">{t(FLAG_TIP_KIND_LABELS[event.kind])}</b>
        {outcome !== null ? (
          <span className="lc-flagtip-outcome" style={{ color: outcome.color }}>
            {outcome.text}
          </span>
        ) : null}
        <time className="lc-flagtip-clock">{fmtTime(event.time)}</time>
      </div>
      <div className="lc-flagtip-parties">
        <span className="lc-flagtip-party">
          <AgentAvatar agent={from} t={t} />
          <span className="lc-flagtip-pname">{from.name}</span>
        </span>
        <span className="lc-flagtip-arrow" aria-hidden="true">
          {arrow}
        </span>
        <span className="lc-flagtip-party">
          <AgentAvatar agent={to} t={t} />
          <span className="lc-flagtip-pname">{to.name}</span>
        </span>
      </div>
      <div className="lc-flagtip-summary">{summary}</div>
    </div>
  )
}

export function PulseIncrementFlagTip(props: PulseIncrementFlagTipProps): ReactElement {
  const { flag } = props
  const tipRef = useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const update = (): void => {
      const el = tipRef.current
      if (el !== null) {
        const r = props.anchor.getBoundingClientRect()
        const next = flagTipPlacement(
          { left: r.left, top: r.top, width: r.width, height: r.height, bottom: r.bottom },
          { width: el.offsetWidth, height: el.offsetHeight },
          { width: window.innerWidth, height: window.innerHeight },
        )
        setPos(current => (current !== null && current.left === next.left && current.top === next.top ? current : next))
      }
    }
    update()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null
    const el = tipRef.current
    if (el !== null) observer?.observe(el)
    observer?.observe(props.anchor)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [props.anchor])

  const shownEvents = flag.events.slice(0, MAX_FLAG_TIP_EVENTS)
  const hiddenCount = flag.events.length - shownEvents.length
  const style: CSSProperties = pos === null ? { left: 0, top: 0, visibility: 'hidden' } : { left: pos.left, top: pos.top, visibility: 'visible' }

  return createPortal(
    <div ref={tipRef} id={props.id} role="tooltip" className="lc-flagtip" style={style}>
      <div className="lc-flagtip-head">
        <b>{props.range}</b>
        {flag.events.length > 1 ? <span className="lc-flagtip-count">×{flag.events.length}</span> : null}
      </div>
      <div className="lc-flagtip-list">
        {shownEvents.map(event => (
          <FlagTipEventRow key={event.key} event={event} agentOf={props.agentOf} t={props.t} selected={flagEventSelectedOf(event, props.selectedEventKey, props.selectedDelegationKey)} />
        ))}
      </div>
      {hiddenCount > 0 ? <div className="lc-flagtip-more">+{hiddenCount}</div> : null}
    </div>,
    document.body,
  )
}
