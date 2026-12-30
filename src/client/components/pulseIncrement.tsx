import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from 'react'
import {LEAD_HUE} from '../agentTree'
import type {CommsAgent} from '../commsModel'
import type {CommsRow, FleetDelegationRow} from '../fleetDetail'
import type {FleetActiveSpan, IncrementRequest} from '../fleetSeries'
import {fmt} from '../format'
import type {Translate} from '../i18n'
import {buildPulseIncrement, compactSpanOf, flagEventPartiesOf, type PulseIncrementAgent, type PulseIncrementFlagEvent, type PulseIncrementModel} from '../pulseIncrementModel'
import {channelStyle} from './commsAgent'
import {useEscapeClose} from './escapeClose'
import {PulseIncrementFlagTip, FLAG_TIP_KIND_LABELS, flagEventSelectedOf, flagEventShortLabel, flagReportToneOf, type FlagReportTone} from './pulseIncrementFlagTip'
import {SkeletonBar, SkeletonPlot, SkeletonRows} from './skeleton'

const VIEW_WIDTH = 1000
const TOP = 6
const FLAG_KINDS = ['delegation', 'report'] as const

export function incrementRangeKeysOf(bucketSize: number) {
  return bucketSize > 1
    ? {
        hint: 'fleet.increment.hintRange' as const,
        ledger: 'fleet.increment.ledgerMinuteRange' as const,
        tag: 'fleet.increment.tagMinuteRange' as const,
        caption: 'fleet.increment.captionMinuteRange' as const,
      }
    : {hint: 'fleet.increment.hint' as const, ledger: 'fleet.increment.ledgerMinute' as const, tag: 'fleet.increment.tagMinute' as const, caption: 'fleet.increment.captionMinute' as const}
}

export interface PulseIncrementProps {
  partial?: {loaded: number; total: number}
  currentId: string
  series: ReadonlyMap<string, readonly IncrementRequest[]>
  spans?: ReadonlyMap<string, readonly FleetActiveSpan[]>
  pending: boolean
  failed: boolean
  onRetry: () => void
  agents: ReadonlyMap<string, CommsAgent>
  agentOf: (id: string) => CommsAgent
  usage: ReadonlyMap<string, number>
  delegations: readonly FleetDelegationRow[]
  comms: readonly CommsRow[]
  selectedAgent: string | null
  hoveredAgent: string | null
  selectedEventKey: string | null
  selectedDelegationKey: string | null
  hoveredRecordKey?: string | null
  t: Translate
  onSelectAgent: (id: string) => void
  onHoverAgent: (id: string | null) => void
  onHoverFlagEvents?: (keys: readonly string[] | null) => void
  onPickTeamEvent: (event: PulseIncrementFlagEvent) => void
  onClearTeamEvent: () => void
  clearPinVersion?: number
}

interface AgentView extends PulseIncrementAgent {
  name: string
  hue: string
  usage: number | null
}

type FlagEventView = PulseIncrementFlagEvent & {name: string; fromId: string; toId: string}

interface FlagKindView {
  kind: 'delegation' | 'report'
  count: number
  tone: FlagReportTone | null
  fromHue: string
  toHue: string
}

interface FlagView {
  bucket: number
  events: FlagEventView[]
  kinds: FlagKindView[]
}

function yOf(value: number, max: number): number {
  return 100 - (value / max) * (100 - TOP)
}

function linePathOf(values: readonly number[], max: number): string {
  const baseY = yOf(0, max)
  let path = `M 0 ${baseY} V ${yOf(values[0], max)}`
  for (let index = 0; index < values.length; index++) {
    path += ` H ${((index + 1) / values.length) * VIEW_WIDTH}`
    if (index < values.length - 1) path += ` V ${yOf(values[index + 1], max)}`
  }
  return `${path} V ${baseY}`
}

function areaPathOf(top: readonly number[], base: readonly number[], max: number): string {
  let path = `M 0 ${yOf(top[0], max)}`
  for (let index = 0; index < top.length; index++) {
    path += ` H ${((index + 1) / top.length) * VIEW_WIDTH}`
    if (index < top.length - 1) path += ` V ${yOf(top[index + 1], max)}`
  }
  path += ` V ${yOf(base[base.length - 1], max)}`
  for (let index = top.length - 1; index >= 0; index--) {
    path += ` H ${(index / top.length) * VIEW_WIDTH}`
    if (index > 0) path += ` V ${yOf(base[index - 1], max)}`
  }
  return `${path} Z`
}

function markOf(): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
      <path d="M3 13V9M8 13V4M13 13V7" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  )
}

function EmptyIncrement(props: {failed: boolean; onRetry: () => void; t: Translate}): ReactElement {
  return (
    <section className="lc-inc lc-inc-empty" aria-label={props.t('fleet.increment.aria')}>
      <div className="lc-card lc-inc-empty-card">
        <div className="lc-card-title">
          <span className="lc-card-title-text">
            {markOf()}
            {props.t('fleet.increment.title')}
          </span>
        </div>
        <div className="lc-inc-empty-note">{props.failed ? props.t('fleet.increment.loadFailed') : props.t('fleet.increment.empty')}</div>
        {props.failed ? (
          <button type="button" className="lc-gran-btn lc-inc-retry" onClick={props.onRetry}>
            {props.t('error.retry')}
          </button>
        ) : null}
      </div>
    </section>
  )
}

function PendingIncrement(props: {t: Translate}): ReactElement {
  return (
    <section className="lc-inc lc-inc-loading" aria-label={props.t('fleet.increment.aria')} aria-busy="true">
      <section className="lc-card lc-inc-main lc-inc-loading-main">
        <div className="lc-inc-head">
          <div className="lc-inc-heading">
            <span className="lc-inc-mark">{markOf()}</span>
            <h3>{props.t('fleet.increment.title')}</h3>
          </div>
          <div className="lc-inc-head-side">
            <span className="lc-inc-window">{props.t('fleet.increment.loading')}</span>
          </div>
        </div>
        <div className="lc-inc-loading-plot">
          <SkeletonPlot />
        </div>
      </section>
      <aside className="lc-card lc-inc-side lc-inc-loading-side" aria-hidden="true">
        <div className="lc-inc-loading-head">
          <SkeletonBar />
        </div>
        <SkeletonRows rows={6} />
      </aside>
    </section>
  )
}

export function isPartialActive(partial: {loaded: number; total: number} | undefined): partial is {loaded: number; total: number} {
  return partial !== undefined && partial.loaded < partial.total
}

export function PulseIncrement(props: PulseIncrementProps): ReactElement {
  const model = useMemo(
    () =>
      buildPulseIncrement({currentId: props.currentId, series: props.series, spans: props.spans ?? new Map<string, readonly FleetActiveSpan[]>(), delegations: props.delegations, comms: props.comms}),
    [props.comms, props.currentId, props.delegations, props.series, props.spans],
  )
  if (props.pending) return <PendingIncrement t={props.t} />
  if (model === null) return <EmptyIncrement failed={props.failed} onRetry={props.onRetry} t={props.t} />
  return <IncrementBody model={model} {...props} />
}

function IncrementBody(props: PulseIncrementProps & {model: PulseIncrementModel}): ReactElement {
  const {model, t, partial} = props
  const partialActive = isPartialActive(partial)
  const partialTitle = isPartialActive(partial) ? t('fleet.increment.partial', partial) : t('fleet.increment.loadFailed')
  const headRetryTitle = props.failed ? t('fleet.increment.loadFailed') : partialTitle
  const showHeadRetry = props.failed || partialActive
  const {currentId, agents, usage, selectedAgent, hoveredAgent, agentOf} = props
  const plotRef = useRef<HTMLDivElement | null>(null)
  const [hoverMinute, setHoverMinute] = useState<number | null>(null)
  const [pinnedMinute, setPinnedMinute] = useState<number | null>(null)
  const [hoverFlag, setHoverFlag] = useState<{bucket: number; el: HTMLButtonElement} | null>(null)
  const [focusFlag, setFocusFlag] = useState<{bucket: number; el: HTMLButtonElement} | null>(null)
  const [hoverWave, setHoverWave] = useState<string | null>(null)
  const [focusWave, setFocusWave] = useState<string | null>(null)
  const shownFlagState = hoverFlag ?? focusFlag
  const shownFlagBucket = shownFlagState?.bucket ?? null
  const n = model.bucketCount
  const currentGradientId = `lc-inc-current-${useId().replaceAll(':', '')}`
  const flagTipId = `lc-flagtip-${useId().replaceAll(':', '')}`
  const waveKey = model.waves.map(wave => wave.id).join('\u0001')
  useEffect(() => {
    setHoverMinute(null)
    setPinnedMinute(null)
    setHoverFlag(null)
    setFocusFlag(null)
  }, [model.bucketSize, n])
  useEffect(() => {
    setPinnedMinute(null)
  }, [props.clearPinVersion])
  useEffect(() => {
    setHoverWave(null)
    setFocusWave(null)
  }, [waveKey])
  useEffect(() => {
    if (hoverFlag !== null && (!hoverFlag.el.isConnected || !model.flags.some(flag => flag.bucket === hoverFlag.bucket))) setHoverFlag(null)
    if (focusFlag !== null && (!focusFlag.el.isConnected || !model.flags.some(flag => flag.bucket === focusFlag.bucket))) setFocusFlag(null)
  }, [model.flags, hoverFlag, focusFlag])
  useLayoutEffect(() => {
    const onHover = props.onHoverFlagEvents
    if (onHover !== undefined) {
      onHover(shownFlagBucket === null ? null : (model.flags.find(flag => flag.bucket === shownFlagBucket)?.events.map(event => event.key) ?? null))
      return () => {
        onHover(null)
      }
    }
  }, [model.flags, props.onHoverFlagEvents, shownFlagBucket])
  const views = useMemo(() => {
    const infoOf = (id: string): CommsAgent | undefined => agents.get(id)
    const currentInfo = infoOf(currentId)
    const current: AgentView = {...model.current, name: t('stats.currentAgent'), hue: currentInfo?.hue ?? LEAD_HUE, usage: usage.get(currentId) ?? null}
    const others: AgentView[] = model.others.map(agent => {
      const info = infoOf(agent.id)
      return {...agent, name: info?.name ?? agent.id, hue: info?.hue ?? LEAD_HUE, usage: usage.get(agent.id) ?? null}
    })
    const byId = new Map<string, AgentView>([[current.id, current], ...others.map(agent => [agent.id, agent] as const)])
    return {current, others, byId}
  }, [agents, currentId, model, t, usage])
  const viewOf = (id: string): AgentView => {
    const found = views.byId.get(id)
    if (found === undefined) return views.current
    return found
  }
  const waveViews = useMemo(() => model.waves.map(wave => ({...wave, hue: viewOf(wave.agentIds[0]).hue})), [model.waves, views])
  const flagViews = useMemo<FlagView[]>(
    () =>
      model.flags.map(flag => {
        const events: FlagEventView[] = FLAG_KINDS.flatMap(kind =>
          flag.events
            .filter(event => event.kind === kind)
            .map(event => {
              const {fromId, toId} = flagEventPartiesOf(event)
              return {...event, name: viewOf(event.agentId).name, fromId, toId}
            }),
        )
        const kinds: FlagKindView[] = FLAG_KINDS.map(kind => {
          const matching = events.filter(event => event.kind === kind)
          if (matching.length === 0) return null
          const chosen = matching.find(event => flagEventSelectedOf(event, props.selectedEventKey, props.selectedDelegationKey)) ?? matching[0]
          return {kind, count: matching.length, tone: kind === 'report' ? flagReportToneOf(matching) : null, fromHue: agentOf(chosen.fromId).hue, toHue: agentOf(chosen.toId).hue}
        }).filter((item): item is FlagKindView => item !== null)
        return {bucket: flag.bucket, events, kinds}
      }),
    [agentOf, model.flags, props.selectedDelegationKey, props.selectedEventKey, views],
  )
  const chart = useMemo(() => {
    const zero = new Array<number>(n).fill(0)
    let below = zero
    const layers = views.others.map(agent => {
      const base = below.slice()
      const top = below.map((value, index) => value + agent.values[index])
      below = top
      return {id: agent.id, hue: agent.hue, base, top, path: areaPathOf(top, base, model.otherMax)}
    })
    return {
      currentArea: areaPathOf(views.current.values, zero, model.currentMax),
      currentLine: linePathOf(views.current.values, model.currentMax),
      layers,
      stackLine: linePathOf(model.minuteTotals, model.otherMax),
    }
  }, [model, n, views])
  const active = hoveredAgent ?? selectedAgent
  const focusedWave = waveViews.find(wave => wave.id === focusWave) ?? null
  const focusedWaveId = focusedWave?.id ?? null
  const focusedAgentIds = new Set(focusedWave?.agentIds ?? [])
  const rangeKeys = incrementRangeKeysOf(model.bucketSize)
  const validMinute = (minute: number | null): number | null => (minute !== null && minute < n ? minute : null)
  const hover = validMinute(hoverMinute)
  const pinned = validMinute(pinnedMinute)
  const effectiveMinute = hover ?? pinned
  const usageMode = effectiveMinute === null
  const minuteOnly = hover !== null && shownFlagState === null && (active === null || active === currentId)
  const bandMinute = minuteOnly ? hover : null
  const pinnedOnly = hover === null && pinned !== null
  const minuteTotal = effectiveMinute === null ? 0 : views.current.values[effectiveMinute] + model.minuteTotals[effectiveMinute]
  const otherSteps = model.totalSteps - views.current.stepsCount
  const otherPeak = Math.max(0, ...model.minuteTotals)
  const currentMeta = `${t('agents.steps', {n: views.current.stepsCount})} · ${t('fleet.increment.peak', {value: fmt(views.current.peak)})}`
  const otherMeta = `${t('agents.chip.count', {n: views.others.length})} · ${t('agents.steps', {n: otherSteps})} · ${t('fleet.increment.peak', {value: fmt(otherPeak)})}`
  const others = usageMode ? views.others : [...views.others].sort((a, b) => Number(b.values[effectiveMinute] > 0) - Number(a.values[effectiveMinute] > 0))
  const rows = [views.current, ...others]
  const rowValues = usageMode ? rows.map(agent => agent.usage ?? 0) : rows.map(agent => agent.values[effectiveMinute])
  const maxValue = Math.max(0, ...rowValues)
  const topIndex = maxValue > 0 ? rowValues.indexOf(maxValue) : -1
  const usageTotal = rows.reduce((sum, agent) => sum + (agent.usage ?? 0), 0)
  const solo = views.others.length === 0
  const activeInfo = useMemo(() => {
    for (const flag of flagViews) {
      for (let index = 0; index < flag.events.length; index++) {
        const event = flag.events[index]
        const matched = flagEventSelectedOf(event, props.selectedEventKey, props.selectedDelegationKey)
        if (matched) return {flag, index, event}
      }
    }
    return null
  }, [flagViews, props.selectedDelegationKey, props.selectedEventKey])
  useEscapeClose(
    activeInfo !== null || pinned !== null || hoverFlag !== null || focusFlag !== null,
    () => {
      setHoverMinute(null)
      setPinnedMinute(null)
      setHoverFlag(null)
      setFocusFlag(null)
      props.onClearTeamEvent()
    },
    false,
  )
  const activeEvent = activeInfo !== null && effectiveMinute === activeInfo.flag.bucket ? activeInfo.event : null
  const activeLabel = activeEvent === null ? '' : `${activeEvent.name} · ${flagEventShortLabel(activeEvent, t)}`
  const linkedFlagInfo = useMemo(() => {
    const key = props.hoveredRecordKey
    if (key === null || key === undefined) return null
    for (const flag of flagViews) {
      const matched = flag.events.find(event => event.key === key)
      if (matched !== undefined) return {bucket: flag.bucket, kind: matched.kind}
    }
    return null
  }, [flagViews, props.hoveredRecordKey])
  const flagTitleOf = (flag: FlagView): string =>
    `${model.bucketLabels[flag.bucket]} · ${flag.kinds.map(item => `${t(FLAG_TIP_KIND_LABELS[item.kind])}${item.count > 1 ? ` ×${item.count}` : ''}`).join(' · ')}`

  const shownFlagView = shownFlagState === null ? null : (flagViews.find(item => item.bucket === shownFlagState.bucket) ?? null)
  const flagTipTarget = shownFlagState !== null && shownFlagView !== null ? {anchor: shownFlagState.el, flag: shownFlagView} : null
  const selectedIndexOf = (flag: FlagView): number => flag.events.findIndex(event => flagEventSelectedOf(event, props.selectedEventKey, props.selectedDelegationKey))
  const pickFlag = (flag: FlagView): void => {
    setHoverMinute(null)
    const next = selectedIndexOf(flag) + 1
    if (next >= flag.events.length) {
      setPinnedMinute(null)
      props.onClearTeamEvent()
      return
    }
    setPinnedMinute(flag.bucket)
    props.onPickTeamEvent(flag.events[next])
  }
  const minuteAt = (clientX: number): number => {
    const rect = (plotRef.current as HTMLDivElement).getBoundingClientRect()
    const ratio = Math.min(0.999999, Math.max(0, (clientX - rect.left) / rect.width))
    return Math.floor(ratio * n)
  }
  const pageAt = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const current = pinned ?? 0
    const next = event.key === 'ArrowLeft' ? Math.max(0, current - 1) : event.key === 'ArrowRight' ? Math.min(n - 1, current + 1) : event.key === 'Home' ? 0 : n - 1
    setPinnedMinute(next)
  }
  const topMove = (event: ReactPointerEvent<SVGSVGElement>): void => {
    setHoverMinute(minuteAt(event.clientX))
    props.onHoverAgent(currentId)
  }
  const bottomMove = (event: ReactPointerEvent<SVGSVGElement>): void => {
    const minute = minuteAt(event.clientX)
    const rect = event.currentTarget.getBoundingClientRect()
    const fraction = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
    const value = Math.min(model.otherMax, Math.max(0, (((1 - fraction) * 100) / (100 - TOP)) * model.otherMax))
    let layer: string | null = null
    for (const item of chart.layers) {
      if (item.top[minute] > item.base[minute] && value > item.base[minute] && value <= item.top[minute]) {
        layer = item.id
        break
      }
    }
    setHoverMinute(minute)
    props.onHoverAgent(layer)
  }
  const selectMinute = (event: ReactPointerEvent<SVGSVGElement>): void => {
    const minute = minuteAt(event.clientX)
    setPinnedMinute(current => (current === minute ? null : minute))
  }
  const currentOpacity = active !== null && active !== currentId ? 0.32 : 1
  const layerOpacity = (id: string): number => {
    if (active !== null && !minuteOnly) return active === currentId ? 0.28 : id === active ? 1 : 0.16
    if (focusedWaveId !== null) return focusedAgentIds.has(id) ? 0.86 : 0.16
    return 0.86
  }
  const rowDim = (id: string): boolean => (active !== null ? active !== id : focusedWaveId !== null && id !== currentId && !focusedAgentIds.has(id))
  const flagDim = (flag: FlagView): boolean => {
    if (active !== null) return !flag.events.some(event => event.fromId === active || event.toId === active)
    return focusedWaveId !== null && !flag.events.some(event => focusedAgentIds.has(event.agentId))
  }
  const highlightedBucket = flagTipTarget?.flag.bucket ?? hover
  const flagClassOf = (flag: FlagView, activeFlag: boolean): string => {
    const linked = linkedFlagInfo?.bucket === flag.bucket
    const isHover = highlightedBucket === flag.bucket
    const isDim = linkedFlagInfo !== null ? !linked : !isHover && !activeFlag && flagDim(flag)
    return `lc-inc-flag${isHover ? ' is-hover' : ''}${activeFlag ? ' is-active' : ''}${linked ? ' is-linked' : ''}${isDim ? ' is-dim' : ''}`
  }
  const gridOf = (max: number): ReactElement => (
    <>
      <line className="lc-inc-grid" x1="0" y1={yOf(max / 2, max)} x2={VIEW_WIDTH} y2={yOf(max / 2, max)} />
      <line className="lc-inc-grid" x1="0" y1={yOf(max * 0.25, max)} x2={VIEW_WIDTH} y2={yOf(max * 0.25, max)} />
      <line className="lc-inc-grid-base" x1="0" y1="100" x2={VIEW_WIDTH} y2="100" />
    </>
  )
  const minuteBandOf = (): ReactElement | null => (bandMinute === null ? null : <rect className="lc-inc-minute-band" x={(bandMinute / n) * VIEW_WIDTH} y="0" width={VIEW_WIDTH / n} height="100" />)
  const bandsOf = (): ReactElement => (
    <>
      {waveViews.map(wave => {
        const on = focusedWaveId === wave.id
        const hovered = hoverWave === wave.id
        const dim = focusedWaveId !== null && !on
        const opacity = on ? 0.12 : hovered ? 0.09 : dim ? 0.02 : 0.05
        return (
          <rect
            key={wave.id}
            x={(wave.startIdx / n) * VIEW_WIDTH}
            y="0"
            width={((wave.endIdx - wave.startIdx + 1) / n) * VIEW_WIDTH}
            height="100"
            fill={wave.hue}
            fillOpacity={opacity}
            stroke={wave.hue}
            strokeOpacity={on || hovered ? 0.5 : 0.22}
            strokeWidth="0.7"
            vectorEffect="non-scaling-stroke"
          />
        )
      })}
    </>
  )
  const tickNodes = model.tickOffsets.map(offset => (
    <span key={offset} className={`lc-inc-tick${offset === 0 ? ' start' : ''}${offset >= n ? ' end' : ''}`} style={{left: `${(offset / n) * 100}%`}}>
      {offset >= n ? model.windowEndLabel : model.bucketLabels[offset]}
    </span>
  ))
  return (
    <section className={`lc-inc${solo ? ' is-solo' : ''}`} aria-label={t('fleet.increment.aria')}>
      <section className="lc-card lc-inc-main">
        <div className="lc-inc-head">
          <div className="lc-inc-heading">
            <span className="lc-inc-mark">{markOf()}</span>
            <h3>{t('fleet.increment.title')}</h3>
          </div>
          <div className="lc-inc-head-side">
            <span className="lc-inc-hint">{t(rangeKeys.hint)}</span>
            <button type="button" className="lc-inc-info" aria-label={t('fleet.increment.definition')} data-tip={t('fleet.increment.definition')}>
              i
            </button>
            <span className="lc-inc-window">{t(model.activeAxis ? 'fleet.increment.activeWindow' : 'tip.duration', {n: compactSpanOf(n * model.bucketSize)})}</span>
            {isPartialActive(partial) ? (
              <span className="lc-inc-window" data-partial="true">
                {t('fleet.increment.partial', partial)}
              </span>
            ) : null}
            {showHeadRetry ? (
              <button type="button" className="lc-gran-btn lc-inc-head-retry" title={headRetryTitle} onClick={props.onRetry}>
                {t('error.retry')}
              </button>
            ) : null}
          </div>
        </div>
        <div className="lc-inc-chart">
          <div className="lc-inc-labels">
            <div className="lc-inc-label lc-inc-label-top">
              <span className="lc-inc-label-k">{t('fleet.increment.currentAdded')}</span>
              <b>+{fmt(model.currentTotal)}</b>
              <small title={currentMeta}>{currentMeta}</small>
            </div>
            {solo ? null : (
              <div className="lc-inc-label lc-inc-label-bottom">
                <span className="lc-inc-label-k">{t('fleet.increment.others')}</span>
                <b>+{fmt(model.otherTotal)}</b>
                <small title={otherMeta}>{otherMeta}</small>
              </div>
            )}
          </div>
          <div
            className="lc-inc-plot-wrap"
            ref={plotRef}
            tabIndex={0}
            role="group"
            aria-label={t('fleet.increment.aria')}
            onPointerLeave={() => {
              setHoverMinute(null)
              props.onHoverAgent(null)
            }}
            onKeyDown={pageAt}
          >
            <div className="lc-inc-plot-top">
              <svg viewBox={`0 0 ${VIEW_WIDTH} 100`} preserveAspectRatio="none" aria-hidden="true" onPointerMove={topMove} onClick={selectMinute}>
                <defs>
                  <linearGradient id={currentGradientId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor={views.current.hue} stopOpacity="0.58" />
                    <stop offset="0.66" stopColor={views.current.hue} stopOpacity="0.17" />
                    <stop offset="1" stopColor={views.current.hue} stopOpacity="0.04" />
                  </linearGradient>
                </defs>
                {minuteBandOf()}
                {gridOf(model.currentMax)}
                {bandsOf()}
                <path className="lc-inc-area-current" d={chart.currentArea} style={{fill: `url(#${currentGradientId})`, opacity: currentOpacity}} />
                <path className="lc-inc-step-current" d={chart.currentLine} style={{stroke: views.current.hue, opacity: currentOpacity}} />
              </svg>
            </div>
            {solo ? null : (
              <div className="lc-inc-plot-bottom">
                <svg viewBox={`0 0 ${VIEW_WIDTH} 100`} preserveAspectRatio="none" aria-hidden="true" onPointerMove={bottomMove} onClick={selectMinute}>
                  {minuteBandOf()}
                  {gridOf(model.otherMax)}
                  {bandsOf()}
                  {chart.layers.map(layer => (
                    <path
                      key={layer.id}
                      className="lc-inc-layer"
                      data-agent={layer.id}
                      d={layer.path}
                      fill={layer.hue}
                      fillOpacity={Number((layerOpacity(layer.id) * 0.72).toFixed(3))}
                      onClick={event => {
                        event.stopPropagation()
                        props.onSelectAgent(layer.id)
                      }}
                    />
                  ))}
                  <path className="lc-inc-stack-line" d={chart.stackLine} />
                </svg>
              </div>
            )}
            <div className="lc-inc-xaxis">{tickNodes}</div>
            {waveViews.length > 0 ? (
              <div className="lc-inc-waves">
                {waveViews.map(wave => {
                  const left = (wave.startIdx / n) * 100
                  const style = left > 88 ? ({right: '2px', ['--lc-wave' as string]: wave.hue} as CSSProperties) : ({left: `${left}%`, ['--lc-wave' as string]: wave.hue} as CSSProperties)
                  return (
                    <button
                      key={wave.id}
                      type="button"
                      className={`lc-inc-wave${focusedWaveId === wave.id ? ' is-on' : ''}${hoverWave === wave.id ? ' is-hover' : ''}${focusedWaveId !== null && focusedWaveId !== wave.id ? ' is-dim' : ''}`}
                      style={style}
                      aria-pressed={focusedWaveId === wave.id}
                      aria-label={`${t('fleet.increment.wave', {n: String(wave.index).padStart(2, '0')})} · ${wave.startLabel}–${wave.endLabel} · ${t('agents.chip.count', {n: wave.agentIds.length})}`}
                      title={`${t('fleet.increment.wave', {n: String(wave.index).padStart(2, '0')})} · ${wave.startLabel}–${wave.endLabel} · ${t('agents.chip.count', {n: wave.agentIds.length})}`}
                      onPointerEnter={() => {
                        setHoverWave(wave.id)
                      }}
                      onPointerLeave={() => {
                        setHoverWave(null)
                      }}
                      onClick={() => {
                        setFocusWave(current => (current === wave.id ? null : wave.id))
                      }}
                    >
                      {String(wave.index).padStart(2, '0')}
                    </button>
                  )
                })}
              </div>
            ) : null}
            <div className="lc-inc-flags">
              {flagViews.map(flag => {
                const activeFlag = activeInfo?.flag.bucket === flag.bucket
                const poleHue = activeFlag ? agentOf(activeInfo.event.fromId).hue : flag.kinds[0].fromHue
                const linkedKind = linkedFlagInfo?.bucket === flag.bucket ? linkedFlagInfo.kind : null
                return (
                  <div key={flag.bucket} className={flagClassOf(flag, activeFlag)} style={{left: `${((flag.bucket + 0.5) / n) * 100}%`, ['--lc-inc-flag' as string]: poleHue}}>
                    <button
                      type="button"
                      className="lc-inc-flag-head"
                      aria-label={flagTitleOf(flag)}
                      aria-pressed={activeFlag}
                      aria-describedby={flagTipTarget?.flag.bucket === flag.bucket ? flagTipId : undefined}
                      onPointerEnter={event => {
                        props.onHoverAgent(null)
                        setHoverFlag({bucket: flag.bucket, el: event.currentTarget})
                      }}
                      onPointerLeave={() => {
                        setHoverFlag(null)
                      }}
                      onFocus={event => {
                        setFocusFlag({bucket: flag.bucket, el: event.currentTarget})
                      }}
                      onBlur={() => {
                        setFocusFlag(null)
                      }}
                      onClick={() => {
                        setFocusFlag(null)
                        pickFlag(flag)
                      }}
                    >
                      <span className="lc-inc-flag-glyphs">
                        {flag.kinds.map(item => (
                          <span
                            key={item.kind}
                            className={`lc-inc-flag-glyph is-${item.kind}${item.tone !== null ? ` is-tone-${item.tone}` : ''}${linkedKind === item.kind ? ' is-linked' : ''}`}
                            style={channelStyle(item.fromHue, item.toHue)}
                            aria-hidden="true"
                          >
                            <span className={`lc-inc-flag-dot is-${item.kind}${item.tone !== null ? ` is-tone-${item.tone}` : ''}`} />
                            {item.count > 1 ? <span className="lc-inc-flag-count">{item.count}</span> : null}
                          </span>
                        ))}
                      </span>
                    </button>
                    <span className="lc-inc-flag-pole" aria-hidden="true" />
                    <span className="lc-inc-flag-foot" aria-hidden="true" />
                  </div>
                )
              })}
            </div>
            {effectiveMinute !== null ? (
              <>
                <div className="lc-inc-cursor" style={{left: `${((effectiveMinute + 0.5) / n) * 100}%`}} />
                {flagTipTarget === null ? (
                  <div className="lc-inc-tip" style={{left: `clamp(78px, ${((effectiveMinute + 0.5) / n) * 100}%, calc(100% - 78px))`}} role="status">
                    <b>
                      {model.bucketLabels[effectiveMinute]}–{model.bucketEndLabels[effectiveMinute]}
                    </b>
                    <span>+{fmt(minuteTotal)}</span>
                    {pinnedOnly ? <em>{t('fleet.increment.pinned')}</em> : null}
                    {activeLabel === '' ? null : <span className="lc-inc-tip-event">{activeLabel}</span>}
                  </div>
                ) : null}
              </>
            ) : null}
            {flagTipTarget !== null ? (
              <PulseIncrementFlagTip
                id={flagTipId}
                anchor={flagTipTarget.anchor}
                flag={flagTipTarget.flag}
                range={`${model.bucketLabels[flagTipTarget.flag.bucket]}–${model.bucketEndLabels[flagTipTarget.flag.bucket]}`}
                agentOf={props.agentOf}
                selectedEventKey={props.selectedEventKey}
                selectedDelegationKey={props.selectedDelegationKey}
                t={t}
              />
            ) : null}
          </div>
        </div>
      </section>
      <aside className={`lc-card lc-inc-side${effectiveMinute !== null ? ' is-minute' : ''}`} role="group" aria-label={t('fleet.increment.ledgerAria')}>
        <div className={`lc-inc-side-head${effectiveMinute !== null ? ' is-minute' : ''}`}>
          <div className="lc-inc-side-title">
            <div className="lc-inc-mode-line">
              <i className="lc-inc-mode-dot" />
              <h3>{effectiveMinute === null ? t('fleet.increment.ledgerFull') : t(rangeKeys.ledger)}</h3>
              <span className="lc-inc-mode-tag">{effectiveMinute === null ? t('fleet.increment.tagTotal') : t(rangeKeys.tag)}</span>
            </div>
            <span className="lc-inc-mode-sub">
              {effectiveMinute === null
                ? `${t('agents.chip.count', {n: rows.length})} · ${t('agents.steps', {n: model.totalSteps})}`
                : `${model.bucketLabels[effectiveMinute]}–${model.bucketEndLabels[effectiveMinute]}${pinnedOnly ? ` · ${t('fleet.increment.pinned')}` : ''}`}
            </span>
          </div>
          <div className="lc-inc-side-total">
            <b>{usageMode ? (usageTotal > 0 ? fmt(usageTotal) : '—') : `+${fmt(minuteTotal)}`}</b>
            <small>{effectiveMinute === null ? t('fleet.increment.captionFull') : t(rangeKeys.caption)}</small>
          </div>
        </div>
        <div className="lc-inc-ledger">
          {rows.map((agent, index) => {
            const value = rowValues[index]
            const selected = selectedAgent === agent.id
            const hovered = hoveredAgent === agent.id
            const dim = rowDim(agent.id)
            const top = index === topIndex
            const display = value > 0 ? (usageMode ? fmt(value) : `+${fmt(value)}`) : '—'
            const style = {['--lc-inc-hue' as string]: agent.hue} as CSSProperties
            return (
              <button
                key={agent.id}
                type="button"
                className={`lc-inc-row${selected ? ' is-selected' : ''}${hovered ? ' is-hover' : ''}${dim ? ' is-dim' : ''}${value === 0 ? ' is-zero' : ''}${top ? ' is-top' : ''}`}
                style={style}
                aria-pressed={selected}
                onClick={() => {
                  props.onSelectAgent(agent.id)
                }}
                onPointerEnter={() => {
                  props.onHoverAgent(agent.id)
                }}
                onPointerLeave={() => {
                  props.onHoverAgent(null)
                }}
              >
                <i className="lc-inc-dot" />
                <span className="lc-inc-row-name" title={agent.name}>
                  {agent.name}
                </span>
                <span className="lc-inc-track">
                  <i className="lc-inc-fill" style={{width: `${value > 0 ? Math.max(3, (value / maxValue) * 100) : 0}%`}} />
                </span>
                <b className="lc-inc-value">{display}</b>
              </button>
            )
          })}
        </div>
      </aside>
    </section>
  )
}
