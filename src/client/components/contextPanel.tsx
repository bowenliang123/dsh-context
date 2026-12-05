import { createElement as h, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement, type TransitionEvent } from 'react'
import { headlineOf } from '../headline'
import {
  panelFlagsOf,
  panelHeadRows,
  panelShownRowsOf,
  panelStepsOf,
  PANEL_STEP_COUNT,
  readPanelRecent,
  type PanelHeadRows,
} from '../panelSeries'
import { activateViewTab, openContextSidebar, openFleetView, requestContextFocus, requestContextView, type ContextViewTarget } from '../viewFocus'
import {
  contextBreakdownOf, contextPressureOf, conversationBySeqOf, conversationNodesOf, projectionOf, timelineOf, type ClientCtx,
  type SessionStandardProps,
} from '../services'
import { sessionsFaceOf, subagentCountOf } from '../agentTree'
import { useSessionsSnapshot } from '../agentHeads'
import type { ViewKit } from '../viewkit'
import { QuietBoundary } from './quietBoundary'
import { makeStackedBar } from './stackedBar'
import { PanelTip, type TipContent } from './tip'
import { briefTipRowsOf, usePanelBrief } from './panelBrief'
import { IconChevronUp } from '../primitives'
import { reducedMotion } from '../revealScroll'
import { MILESTONE_COLOR, MilestoneIcon } from './milestoneIcons'
import type { MilestoneGroup } from './timelineMilestones'
import { milestoneEntryRows } from './timelineMilestoneText'
import type { RecentFacts } from '../../shared/types'

const RETRIES = 2

const RETRY_MS = 300

const SNAPSHOT_COALESCE_MS = 250

const FOLD_SETTLE_MS = 600

const EMPTY_RECENT: RecentFacts = { requests: [], events: [] }

const FOLD_KEY = 'dsh-context:section-folded'

const LANE_STYLE: CSSProperties = {
  gridRow: 1,
  background: 'color-mix(in srgb, var(--dsw-alias-label-secondary) 8%, transparent)',
  borderRadius: '3px 3px 1px 1px',
  pointerEvents: 'none',
}

function readFolded(): boolean {
  try {
    return globalThis.localStorage.getItem(FOLD_KEY) === '1'
  } catch {
    return false
  }
}

function writeFolded(folded: boolean): void {
  try {
    globalThis.localStorage.setItem(FOLD_KEY, folded ? '1' : '0')
  } catch {}
}

function aborted(controller: AbortController): boolean {
  return controller.signal.aborted
}

export interface ContextSectionProps extends SessionStandardProps {
  readonly dismissOverlay?: () => void
}

function Arrow(): ReactElement {
  return (
    <svg className="lc-psec-arrow" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6.2 3.5 10.7 8l-4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function usePanelRecent(sessionId: string, series: PanelHeadRows): RecentFacts | null {
  const [state, setState] = useState<{ sessionId: string; seq: number; recent: RecentFacts } | null>(null)
  const seq = series.seq
  const needs = series.rows === null && sessionId !== '' && seq !== null
  useEffect(() => {
    if (!needs) return undefined
    const controller = new AbortController()
    const load = async (): Promise<void> => {
      for (let attempt = 0; attempt <= RETRIES; attempt += 1) {
        if (aborted(controller)) return
        const read = await readPanelRecent(sessionId, controller.signal).catch(() => null)
        if (aborted(controller)) return
        if (read !== null && read.requests !== null && read.requests.at(-1)?.seq === seq) {
          setState({ sessionId, seq, recent: { requests: read.requests, events: read.events } })
          return
        }
        if (attempt < RETRIES) await new Promise<void>((resolve) => { setTimeout(resolve, RETRY_MS) })
      }
      setState(current => ({
        sessionId,
        seq,
        recent: current !== null && current.sessionId === sessionId && current.seq < seq ? current.recent : EMPTY_RECENT,
      }))
    }
    void load()
    return () => {
      controller.abort()
    }
  }, [needs, sessionId, seq])
  if (series.rows !== null) return { requests: series.rows, events: series.events }
  if (!needs) return EMPTY_RECENT
  if (state === null || state.sessionId !== sessionId) return null
  return state.seq <= seq ? state.recent : null
}

function useSubagentCount(ctx: ClientCtx, sessionId: string): number | null {
  const face = useMemo(() => sessionsFaceOf(ctx), [ctx])
  const snapshot = useSessionsSnapshot(face, SNAPSHOT_COALESCE_MS)
  return useMemo(
    () => (face === null ? null : subagentCountOf(snapshot, sessionId)),
    [face, sessionId, snapshot],
  )
}

export function makeContextSection(ctx: ClientCtx, kit: ViewKit): (props: ContextSectionProps) => ReactElement | null {
  const { t, fmt, catLabel } = kit
  const signed = (value: number): string => value > 0 ? '+' + fmt(value) : fmt(value)
  const stepHead = (turn?: number, step?: number): string => t('tip.stepAt', { t: turn ?? 0, s: step ?? 0 })
  const StackedBar = makeStackedBar(kit)
  function ContextSectionBody(props: ContextSectionProps): ReactElement | null {
    kit.useLocaleTick()
    const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
    const data = projectionOf(props, 'contextTimeline', timelineOf)
    const pressure = projectionOf(props, 'contextPressure', contextPressureOf)
    const breakdown = projectionOf(props, 'contextBreakdown', contextBreakdownOf)
    const [hoverKey, setHoverKey] = useState<string | null>(null)
    const [hoverStep, setHoverStep] = useState<number | null>(null)
    const [hoverFlag, setHoverFlag] = useState<string | null>(null)
    const [folded, setFolded] = useState(readFolded)
    const [settling, setSettling] = useState(false)
    const convNodes = conversationNodesOf(props)
    useEffect(() => {
      if (!settling) return undefined
      const timer = setTimeout(() => { setSettling(false) }, FOLD_SETTLE_MS)
      return () => { clearTimeout(timer) }
    }, [settling, folded])
    const wrapRef = useRef<HTMLDivElement | null>(null)
    const tipRef = useRef<HTMLDivElement | null>(null)
    const series = useMemo(() => panelHeadRows(data), [data])
    const recent = usePanelRecent(sessionId, series)
    const rows = recent === null ? null : recent.requests
    const events = recent === null ? EMPTY_RECENT.events : recent.events
    const subagents = useSubagentCount(ctx, sessionId)
    const steps = useMemo(() => (rows === null ? [] : panelStepsOf(rows)), [rows])
    const flags = useMemo(() => (rows === null ? [] : panelFlagsOf(rows, events)), [rows, events])
    const shownRows = useMemo(() => (rows === null ? [] : panelShownRowsOf(rows)), [rows])
    let max = 1
    for (const step of steps) if (step.gross > max) max = step.gross
    const flagHit = hoverFlag === null ? null : flags.find(flag => flag.key === hoverFlag) ?? null
    const hoverIndex = hoverStep !== null && hoverStep < steps.length ? hoverStep : null
    const hovered = flagHit === null && hoverIndex !== null ? steps[hoverIndex] : undefined
    const anchorIndex = flagHit === null ? hoverIndex : flagHit.targetIdx
    const panelBrief = usePanelBrief(sessionId, series.seq, hovered?.seq ?? null)
    const convBySeq = useMemo(
      () => (panelBrief.row === null || convNodes === undefined ? null : conversationBySeqOf(convNodes)),
      [convNodes, panelBrief.row],
    )
    if (data === null || data.unsupported !== undefined) return null
    const line = headlineOf(data, pressure, breakdown)
    if (line.tokens <= 0 && data.last === undefined) return null
    const dismiss = (): void => {
      if (props.dismissOverlay !== undefined) props.dismissOverlay()
    }
    const openTab = (focus?: () => void): void => {
      focus?.()
      if (!activateViewTab(t('tab.context'))) openContextSidebar(ctx)
      dismiss()
    }
    const openStep = (seq: number): (() => void) => () => {
      openTab(() => {
        if (sessionId !== '') {
          requestContextFocus(sessionId, seq, 'step', { timelineMode: 'delta', overview: false })
        }
      })
    }
    const openView = (target: ContextViewTarget): (() => void) => () => {
      openTab(() => {
        if (sessionId !== '') requestContextView(sessionId, target)
      })
    }
    const openFleet = (): void => {
      if (openFleetView(ctx, t('tab.fleet'))) dismiss()
      else openTab()
    }
    const toggleFold = (): void => {
      const next = !folded
      setFolded(next)
      writeFolded(next)
      setSettling(!reducedMotion())
    }
    const settleFold = (event: TransitionEvent<HTMLDivElement>): void => {
      if (event.target === event.currentTarget) setSettling(false)
    }
    const foldLabel = t(folded ? 'fleet.expand' : 'fleet.collapse')
    const flagRowsOf = (group: MilestoneGroup): { head: string; rows: string[] } => {
      const target = shownRows[group.targetIdx]
      return {
        head: t('browser.stepAt', { t: target.turn ?? 0, s: target.step ?? 0 }),
        rows: group.entries.flatMap(entry => milestoneEntryRows(kit, 'step', entry)),
      }
    }
    const flagTip: TipContent | null = flagHit === null
      ? null
      : (() => {
        const { rows: entryRows } = flagRowsOf(flagHit)
        const target = shownRows[flagHit.targetIdx]
        return {
          head: stepHead(target.turn, target.step),
          headColor: MILESTONE_COLOR[flagHit.entries[0].kind],
          figure: entryRows[0],
          note: [...entryRows.slice(1), t('timeline.ms.open')].join('\n'),
        }
      })()
    const briefTips = panelBrief.row === null ? undefined : briefTipRowsOf(panelBrief.row, seq => convBySeq?.get(seq), t)
    const tip: TipContent | null = flagTip ?? (hovered === undefined
      ? null
      : {
        head: stepHead(hovered.turn, hovered.step),
        figure: t('tip.delta', { n: signed(hovered.net) }),
        layout: 'delta',
        tone: hovered.net === 0 ? undefined : hovered.net < 0 ? 'down' : 'up',
        rows: hovered.up.map(part => ({ color: part.color, label: catLabel(part.key), value: `+${fmt(part.value)}` })),
        ...(briefTips === undefined ? {} : { brief: briefTips }),
        ...(panelBrief.loading ? { briefLoading: true } : {}),
      })
    const tipLeftPct = anchorIndex === null ? 0 : (anchorIndex + 0.5) / PANEL_STEP_COUNT * 100
    const flagLabel = (group: MilestoneGroup): string => {
      const { head, rows: entryRows } = flagRowsOf(group)
      return [head, ...entryRows, t('timeline.ms.open')].join('. ')
    }
    return (
      <div className={'lc-psec' + (folded ? ' lc-psec-folded' : '')} data-lc-panel-context="">
        <button type="button" className="lc-psec-current" onClick={openView('current')} aria-label={t('overview.title')}>
          <span className="lc-psec-figure">
            <b>{fmt(line.tokens)}</b>
            {line.window === undefined ? ` ${t('overview.estimate')}` : ` / ${fmt(line.window)} tokens`}
          </span>
          {line.pct !== null
            ? (
              <span className="lc-psec-pct" style={{ color: 'var(--dsw-alias-label-primary)', fontSize: 13, fontWeight: 600 }}>
                {line.pct.toFixed(1)}%
              </span>
            )
            : null}
          <Arrow />
        </button>
        <div
          className={'lc-psec-collapsible' + (folded || settling ? ' lc-psec-collapsible-clip' : '')}
          onTransitionEnd={settleFold}
        >
          <div className="lc-psec-collapsible-body">
            <StackedBar
              parts={line.parts}
              height={10}
              max={line.window}
              hoverKey={hoverKey}
              onHoverKey={setHoverKey}
              reserve={line.reserve}
              floatTip
            />
            <button type="button" className="lc-psec-steps" title={t('timeline.title')} onClick={openView('timeline')}>
              <span className="lc-psec-steps-label">{t('gran.delta')}</span>
              <span className="lc-psec-view">
                {t('panel.timeline')}
                <Arrow />
              </span>
            </button>
            {rows === null
              ? (
                <div className="lc-psec-chart" aria-hidden="true">
                  <div className="lc-skel-plot lc-psec-skel">
                    {Array.from({ length: PANEL_STEP_COUNT }, (_, index) => <span key={index} className="lc-skel-bar" />)}
                  </div>
                </div>
              )
              : steps.length > 0
                ? (
                  <div className="lc-psec-chart" ref={wrapRef} onMouseLeave={() => { setHoverStep(null); setHoverFlag(null) }}>
                    {flags.length > 0
                      ? (
                        <div className="lc-psec-flags" role="group" aria-label={t('timeline.ms.band')}>
                          {flags.map((group) => {
                            const lead = group.entries[0]
                            const linked = hoverFlag === group.key || hoverIndex === group.targetIdx
                            return (
                              <button
                                key={group.key}
                                type="button"
                                className={'lc-psec-flag' + (linked ? ' lc-psec-flag-on' : '')}
                                style={{ '--lc-flag-x': `${(group.targetIdx + 0.5) / PANEL_STEP_COUNT * 100}%` } as CSSProperties}
                                data-kind={lead.kind}
                                data-target-idx={group.targetIdx}
                                data-target-seq={group.targetSeq}
                                aria-label={flagLabel(group)}
                                onMouseEnter={() => { setHoverFlag(group.key); setHoverStep(null) }}
                                onMouseLeave={() => { setHoverFlag(null) }}
                                onFocus={() => { setHoverFlag(group.key); setHoverStep(null) }}
                                onBlur={() => { setHoverFlag(null) }}
                                onClick={openStep(group.targetSeq)}
                              >
                                <span className="lc-ms-flag" style={{ '--lc-ms-c': MILESTONE_COLOR[lead.kind] } as CSSProperties}>
                                  <MilestoneIcon kind={lead.kind} />
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      )
                      : null}
                    <div className="lc-psec-plot" style={{ display: 'grid', gridTemplateColumns: `repeat(${PANEL_STEP_COUNT}, minmax(0, 1fr))` }}>
                      {Array.from({ length: PANEL_STEP_COUNT }, (_, index) => (
                        <span
                          key={index}
                          className="lc-psec-lane"
                          aria-hidden="true"
                          style={{ ...LANE_STYLE, gridColumn: index + 1 }}
                        />
                      ))}
                      {steps.map((step, index) => (
                        <button
                          key={step.seq}
                          type="button"
                          className={'lc-psec-col' + (flagHit !== null && flagHit.targetIdx === index ? ' lc-psec-col-on' : '')}
                          style={{ gridColumn: index + 1, gridRow: 1 }}
                          data-seq={step.seq}
                          aria-label={`${t('browser.stepAt', { t: step.turn ?? 0, s: step.step ?? 0 })} · ${t('tip.delta', { n: signed(step.net) })}`}
                          onMouseEnter={() => { setHoverStep(index); setHoverFlag(null) }}
                          onFocus={() => { setHoverStep(index); setHoverFlag(null) }}
                          onBlur={() => { setHoverStep(null) }}
                          onClick={openStep(step.seq)}
                        >
                          {step.gross > 0
                            ? (
                              <span
                                className="lc-psec-stack animate-lc-bar-in motion-reduce:animate-none"
                                style={{ height: `${step.gross / max * 100}%`, transformOrigin: '50% 100%' }}
                              >
                                {step.up.map(part => (
                                  <span key={part.key} className="lc-psec-seg" style={{ flexGrow: part.value, background: part.color }} />
                                ))}
                              </span>
                            )
                            : null}
                          {step.gross === 0 && step.net < 0 ? <span className="lc-psec-down" aria-hidden="true" /> : null}
                        </button>
                      ))}
                    </div>
                    <PanelTip
                      content={tip ?? {}}
                      wrapRef={wrapRef}
                      tipRef={tipRef}
                      className="lc-tip lc-bar-tip lc-psec-tip"
                      shown={tip !== null}
                      leftPct={tipLeftPct}
                      align={tip?.layout === 'delta' ? 'start' : 'center'}
                    />
                  </div>
                )
                : null}
          </div>
        </div>
        <div className="lc-psec-foot">
          <span className="lc-psec-unit">
            <button type="button" className="lc-psec-stat lc-psec-link" title={t('stats.toolsMoreTip')} onClick={openView('tools')}>
              <b>{fmt(data.toolCalls ?? 0)}</b> {t('panel.tools')}
            </button>
            <span className="lc-psec-sep" aria-hidden="true">·</span>
          </span>
          <span className="lc-psec-unit">
            <button type="button" className="lc-psec-stat lc-psec-link" title={t('stats.commandsMoreTip')} onClick={openView('commands')}>
              <b>{fmt(data.commandStats?.runs ?? 0)}</b> {t('panel.commands')}
            </button>
            <span className="lc-psec-sep" aria-hidden="true">·</span>
          </span>
          <span className="lc-psec-unit">
            <button type="button" className="lc-psec-stat lc-psec-link" title={t('stats.skillsJump')} onClick={openView('skills')}>
              <b>{fmt(data.counts?.skills ?? 0)}</b> {t('panel.skills')}
            </button>
            <span className="lc-psec-sep" aria-hidden="true">·</span>
          </span>
          <span className="lc-psec-unit">
            <button type="button" className="lc-psec-stat lc-psec-link" title={t('stats.subagentsJump')} onClick={openFleet}>
              <b>{subagents === null ? '—' : fmt(subagents)}</b> {t('panel.subagents')}
            </button>
          </span>
          <button
            type="button"
            className="lc-psec-fold"
            aria-expanded={!folded}
            aria-label={foldLabel}
            title={foldLabel}
            onClick={toggleFold}
          >
            <IconChevronUp size={12} />
          </button>
        </div>
      </div>
    )
  }
  return function ContextSection(props: ContextSectionProps): ReactElement {
    return h(
      QuietBoundary,
      { key: typeof props.sessionId === 'string' ? props.sessionId : '' },
      h(ContextSectionBody, props),
    )
  }
}
