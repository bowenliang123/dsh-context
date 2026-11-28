import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement, type UIEvent } from 'react'
import type { Category, ContextEventRecord, RequestRecord } from '../../shared/types'
import { CATS } from '../categories'
import { bandsMaximaOf, deltaBandsOf, deltaTotalsOf, dnaBaseLabel } from '../dna'
import { lruTouch, lruTrim } from '../boundedCache'
import type { DeltaMaxima, DnaDelta, TimelineBand } from '../dna'
import { clampSpacerScroll, containHorizontalOverscroll, wheelScrollHorizontally } from '../overscroll'
import { scrollToPos } from '../revealScroll'
import type { ViewKit } from '../viewkit'
import { DnaBar, DnaDeltaBar, DnaHighlights, RISE_CLASS, STAGGER_CAP } from './timelineDnaBars'
import { MetricCurve } from './timelineMetricCurve'
import { MetricAxis } from './timelineMetricAxis'
import { metricCeilingOf, metricMaxOf, metricValueOf, type TimelineMetric } from '../timelineMetric'
import { TimelineMilestoneBand } from './timelineMilestoneBand'
import { bandItemsOf, milestonesOf, type MilestoneBandItem } from './timelineMilestones'
import { milestoneLabel, milestoneTipRows } from './timelineMilestoneText'
import { BAR_GAP, BAR_W, TIMELINE_WINDOW_MIN, WINDOW_HYSTERESIS_BARS, WINDOW_OVERSCAN_BARS, initialBarWindow, nextBarWindow, windowPads, windowRangeFor } from './timelineWindow'
import type { BarWindow } from './timelineWindow'
import { preprocessTimeline, riseKeyOf, TURN_FILLS, timelineMaxima, timelineTipRows, turnStepsOf } from './timelineModel'
import { placeTip } from './tip'
import { useElementSize } from './useElementMetrics'

export const RISE_CAP = 200

const DNA_WINDOW_OVERSCAN = 8
const DNA_WINDOW_HYSTERESIS = 2

const BAND_STORE_MAX = 512

export interface TimelineChartProps {
  requests: RequestRecord[]
  events: ContextEventRecord[]
  selectedSeq: number | null
  hoveredSeq: number | null
  activeTurn: number | null
  granularity: 'step' | 'turn'
  mode: 'total' | 'delta'
  focusTurn: number | null
  focusSeq: number | null
  hoverCat: string | null
  focusCat?: string | null
  adaptive?: boolean
  metric: TimelineMetric
  dna?: TimelineBand[][] | null
  dnaAt?: ((seq: number) => TimelineBand[]) | null
  deltaMaxima?: DeltaMaxima | null
  onPickBand?: (seq: number, band: { key: string; cat: Category | 'system' | 'tools' }) => void
  onSelect: (seq: number | null) => void
  onHover: (seq: number | null) => void
  onHoverTurn: (turn: number | null) => void
  hoverLock?: { current: number }
  onPickTurn: (turn: number) => void
  onFocusTurnHandled: () => void
  onFocusSeqHandled: () => void
}

export function makeTimelineChart(kit: ViewKit): (props: TimelineChartProps) => ReactElement {
  const { t, fmt, catLabel } = kit

  const centerBar = (el: HTMLDivElement, idx: number): void => {
    scrollToPos(el, { left: Math.max(0, idx * (BAR_W + BAR_GAP) + BAR_W / 2 - el.clientWidth / 2) })
  }

  const CHART_H = 112
  const fmtSigned = (v: number): string => (v > 0 ? '+' : '') + fmt(v)
  const STEP_FLAG_EVERY = 5
  const LABEL_OVERHANG = 48
  const LABEL_GAP = 2
  const LABEL_FONT = 10
  const LABEL_FONT_MIN = 6
  const estTurnLabel = (turn: number): number => 6.5 * String(turn).length

  interface VisibleMax {
    total: number
    up: number
    metricMax: number | null
    metricClipped: boolean
  }

  interface ChartBarProps {
    req: RequestRecord
    selected: boolean
    hovered: boolean
    inTurn: boolean
    maxTotal: number
    deltaScale?: number
    enterIndex: number
    rise: boolean
    flag: number | null
    dna: TimelineBand[] | null
    dnaDelta: DnaDelta | null
    dnaScale: number | undefined
    onDnaHit: (key: string | null) => void
    onPickBand?: (seq: number, band: { key: string; cat: Category | 'system' | 'tools' }) => void
    onSelect: (seq: number | null) => void
    onHover: (seq: number | null) => void
  }

  const ChartBar = memo(function ChartBar(props: ChartBarProps): ReactElement {
    kit.useLocaleTick()
    const { req } = props
    const deltaBar = props.deltaScale !== undefined
    const enterStyle = { '--lc-i': Math.min(props.enterIndex, STAGGER_CAP) } as CSSProperties
    const riseCls = props.rise ? RISE_CLASS : ''
    const label = req.stepCount !== undefined && req.stepCount > 1
      ? t('tip.turn', { t: req.turn ?? 0, n: req.stepCount })
      : t('browser.stepAt', { t: req.turn ?? 0, s: req.step ?? 0 })
    return (
      <div
        className={'lc-bar hover:bg-(--dsw-alias-interactive-bg-hover)'
          + (props.selected ? ' lc-bar-selected' : '')
          + (props.hovered ? ' lc-bar-hovered' : '')
          + (props.inTurn ? ' lc-bar-in-turn' : '')}
        data-seq={req.seq}
        style={{ width: `${BAR_W}px` }}
        role="button"
        tabIndex={0}
        aria-label={label + ' · ' + t('tip.total', { n: fmt(req.total) })}
        aria-pressed={props.selected}
        onClick={() => { props.onSelect(props.selected ? null : req.seq) }}
        onKeyDown={(ev) => {
          if (ev.key !== 'Enter' && ev.key !== ' ') return
          ev.preventDefault()
          props.onSelect(props.selected ? null : req.seq)
        }}
        onMouseEnter={() => { props.onHover(req.seq) }}
      >
        {props.flag !== null ? (
          <span className="lc-timeline-flag" aria-hidden="true"><span className="lc-timeline-flag-label">{props.flag}</span></span>
        ) : null}
        {props.dna !== null ? (
          props.dnaDelta !== null && props.dnaScale !== undefined ? (
            <DnaDeltaBar
              bands={props.dnaDelta.up}
              scale={props.dnaScale}
              enterIndex={props.enterIndex}
              rise={props.rise}
              seq={req.seq}
              onHit={props.onDnaHit}
              onPick={props.onPickBand}
            />
          ) : (
            <DnaBar
              chartHeight={CHART_H}
              bands={props.dna}
              total={req.total}
              maxTotal={props.maxTotal}
              enterIndex={props.enterIndex}
              rise={props.rise}
              seq={req.seq}
              onHit={props.onDnaHit}
              onPick={props.onPickBand}
            />
          )
        ) : deltaBar ? (
          <div className={'lc-bar-up' + riseCls} style={{ bottom: 0, ...enterStyle }}>
            {CATS.map((c) => {
              const d = req[c.key] || 0
              if (d <= 0) return null
              return <div key={c.key} data-cat={c.key} className="lc-cat-seg" style={{ height: `${Math.max(1, Math.round(d * (props.deltaScale as number)))}px`, background: c.color }} />
            })}
          </div>
        ) : (
          <div className={'lc-bar-stack' + riseCls} style={enterStyle}>
            {CATS.map((c) => {
              const v = req[c.key] || 0
              if (!v) return null
              return <div key={c.key} data-cat={c.key} className="lc-cat-seg" style={{ height: `${Math.max(1, Math.round(v / props.maxTotal * CHART_H))}px`, background: c.color }} />
            })}
          </div>
        )}
      </div>
    )
  })

  return function TimelineChart(props: TimelineChartProps): ReactElement {
    const dnaArray = props.dna ?? null
    const dnaAt = props.dnaAt ?? null
    const dnaOn = dnaArray !== null || dnaAt !== null
    const delta = props.mode === 'delta'
    const dnaDeltaOn = dnaOn && delta
    const metric = props.metric
    const [dnaHit, setDnaHit] = useState<string | null>(null)
    const [localHover, setLocalHover] = useState<number | null>(null)
    const [msHoverKey, setMsHoverKey] = useState<string | null>(null)
    const hoverSeq = localHover ?? props.hoveredSeq
    const rawBarHover = useCallback((seq: number | null): void => {
      if (seq !== null && props.hoverLock !== undefined && performance.now() < props.hoverLock.current) return
      setLocalHover(seq)
      props.onHover(seq)
    }, [props.onHover, props.hoverLock])
    const handleBarHover = useCallback((seq: number | null): void => {
      setMsHoverKey(null)
      rawBarHover(seq)
    }, [rawBarHover])
    const handleMilestoneHover = useCallback((item: MilestoneBandItem): void => {
      setMsHoverKey(item.key)
      rawBarHover(item.group.targetSeq)
    }, [rawBarHover])
    const handleMilestoneLeave = useCallback((): void => {
      setMsHoverKey(null)
      rawBarHover(null)
    }, [rawBarHover])
    const handleMilestonePick = useCallback((item: MilestoneBandItem): void => {
      props.onSelect(item.group.targetSeq)
    }, [props.onSelect])
    useEffect(() => {
      setLocalHover(prev => (prev === null || props.hoveredSeq === prev ? prev : null))
    }, [props.hoveredSeq])
    const { requests, focus } = useMemo(
      () => preprocessTimeline(props.requests, delta, dnaOn ? null : props.focusCat),
      [props.requests, delta, props.focusCat, dnaOn],
    )
    const metricRows = useMemo(
      () => (delta ? preprocessTimeline(props.requests, false, dnaOn ? null : props.focusCat).requests : requests),
      [props.requests, delta, props.focusCat, dnaOn, requests],
    )
    const bandStore = useMemo(() => ({
      bands: new Map<number, TimelineBand[]>(),
      deltas: new Map<number, DnaDelta>(),
    }), [dnaAt, dnaArray])
    const bandAt = useCallback((idx: number): TimelineBand[] => {
      const seq = requests[idx].seq
      const hit = bandStore.bands.get(seq)
      if (hit !== undefined) {
        lruTouch(bandStore.bands, seq)
        return hit
      }
      const bands = dnaAt !== null ? dnaAt(seq) : (dnaArray as TimelineBand[][])[idx]
      bandStore.bands.set(seq, bands)
      lruTrim(bandStore.bands, BAND_STORE_MAX)
      return bands
    }, [bandStore, requests, dnaAt, dnaArray])
    const deltaAt = useCallback((idx: number): DnaDelta => {
      const hit = bandStore.deltas.get(idx)
      if (hit !== undefined) {
        lruTouch(bandStore.deltas, idx)
        return hit
      }
      const d = deltaBandsOf(bandAt(idx), idx > 0 ? bandAt(idx - 1) : null)
      bandStore.deltas.set(idx, d)
      lruTrim(bandStore.deltas, BAND_STORE_MAX)
      return d
    }, [bandStore, bandAt])
    const adaptive = props.adaptive === true
    const [visMax, setVisMax] = useState<VisibleMax | null>(null)
    const measureVisible = (el: HTMLDivElement): void => {
      if (!adaptive) return
      const n = requests.length
      if (n === 0 || el.clientWidth <= 0) return
      const pitch = BAR_W + BAR_GAP
      const sl = el.scrollLeft
      const vr = sl + el.clientWidth
      let total = 0
      let up = 0
      const metricValues: number[] = []
      const from = Math.max(0, Math.floor(sl / pitch))
      const to = Math.min(n - 1, Math.max(from, Math.floor((vr - 1) / pitch)))
      for (let i = from; i <= to; i++) {
        const col = i * pitch
        if (col >= vr || col + BAR_W <= sl) continue
        const req = requests[i]
        const m = metricValueOf(metricRows[i], metric)
        if (m !== null) metricValues.push(m)
        if (delta) {
          let bu = 0
          if (dnaDeltaOn) {
            for (const b of deltaAt(i).up) bu += b.tokens
          } else {
            for (const c of CATS) {
              const d = req[c.key] || 0
              if (d > 0) bu += d
            }
          }
          if (bu > up) up = bu
        } else if (req.total > total) {
          total = req.total
        }
      }
      const metricMax = metricCeilingOf(metricValues, metric)
      const metricClipped = metricMax !== null && metricValues.some(value => value > metricMax)
      setVisMax(prev => prev !== null && prev.total === total && prev.up === up
        && prev.metricMax === metricMax && prev.metricClipped === metricClipped
        ? prev
        : { total, up, metricMax, metricClipped })
    }
    const dnaMaxUp = useMemo(() => {
      if (dnaArray !== null) return dnaDeltaOn ? bandsMaximaOf(dnaArray).up : 0
      if (props.deltaMaxima !== undefined && props.deltaMaxima !== null) return props.deltaMaxima.up
      let up = 0
      if (dnaDeltaOn && dnaAt !== null && (!adaptive || visMax === null)) {
        let prev: TimelineBand[] | null = null
        for (let i = 0; i < requests.length; i++) {
          const bands = dnaAt(requests[i].seq)
          const totals = deltaTotalsOf(bands, prev)
          if (totals.up > up) up = totals.up
          prev = bands
        }
      }
      return up
    }, [requests, dnaDeltaOn, dnaAt, dnaArray, adaptive, visMax, props.deltaMaxima])
    let maxTotal = 1
    let maxUp = 0
    if (dnaDeltaOn) {
      maxUp = dnaMaxUp
    } else {
      const maxima = timelineMaxima(requests, delta)
      maxTotal = maxima.maxTotal
      maxUp = maxima.maxUp
    }
    if (adaptive && visMax !== null) {
      if (delta && visMax.up > 0) maxUp = visMax.up
      else if (!delta) maxTotal = Math.max(1, visMax.total)
    }
    const maxMetric = useMemo(
      () => (adaptive && visMax !== null && metric !== 'cache' ? visMax.metricMax : metricMaxOf(metricRows, metric)),
      [metricRows, metric, adaptive, visMax],
    )
    const metricClipped = useMemo(() => {
      if (adaptive && visMax !== null && metric !== 'cache') return visMax.metricClipped
      if (maxMetric === null) return false
      for (const row of metricRows) {
        const value = metricValueOf(row, metric)
        if (value !== null && value > maxMetric) return true
      }
      return false
    }, [metricRows, metric, maxMetric, adaptive, visMax])
    const metricGeometry = useMemo(() => {
      const runs: string[] = []
      const dots: [number, number][] = []
      const ceiling = maxMetric ?? 0
      const scale = CHART_H / Math.max(1, ceiling)
      let run: [number, number][] = []
      const flushRun = (): void => {
        if (run.length >= 2) runs.push(run.map(p => `${p[0]},${p[1]}`).join(' '))
        else if (run.length === 1) dots.push(run[0])
        run = []
      }
      for (let i = 0; i < requests.length; i++) {
        const value = metricValueOf(metricRows[i], metric)
        if (value === null) {
          flushRun()
          continue
        }
        run.push([i * (BAR_W + BAR_GAP) + BAR_W / 2, Math.round((CHART_H - Math.min(value, ceiling) * scale) * 100) / 100])
      }
      flushRun()
      return { runs, dots }
    }, [requests, metricRows, metric, maxMetric])
    const span = Math.max(1, maxUp)
    const deltaScale = CHART_H / span
    const q3Value = Math.round(maxUp * 3 / 4)
    const q1Value = Math.round(maxUp / 4)
    const midValue = Math.round(maxUp / 2)

    const groups: { turn: number; count: number; span: number; agg: boolean }[] = []
    for (const req of requests) {
      let grp = groups.length > 0 ? groups[groups.length - 1] : null
      if (grp === null || grp.turn !== (req.turn ?? 0)) {
        grp = { turn: req.turn ?? 0, count: 0, span: 0, agg: req.stepCount !== undefined }
        groups.push(grp)
      }
      grp.count++
      grp.span += req.stepCount ?? 1
    }

    const turnOffsets: number[] = []
    const turnWidths: number[] = []
    {
      let x = 0
      for (const grp of groups) {
        const w = grp.agg ? BAR_W : grp.span * (BAR_W + BAR_GAP) - BAR_GAP
        turnOffsets.push(x)
        turnWidths.push(w)
        x += w + BAR_GAP
      }
    }

    const riseFrom = Math.max(0, requests.length - RISE_CAP)

    let labelFont = ''
    {
      let scale = 1
      for (let i = 0; i + 1 < groups.length; i++) {
        const avail = (turnWidths[i] + turnWidths[i + 1]) / 2 + BAR_GAP
        const need = (estTurnLabel(groups[i].turn) + estTurnLabel(groups[i + 1].turn)) / 2 + LABEL_GAP
        if (need > avail) scale = Math.min(scale, avail / need)
      }
      if (scale < 1) labelFont = `${Math.max(LABEL_FONT_MIN, Math.floor(LABEL_FONT * scale))}px`
    }

    const scrollRef = useRef<HTMLDivElement | null>(null)
    const rowRef = useRef<HTMLDivElement | null>(null)
    const chartWidth = useElementSize(scrollRef).width
    const scrolledOnce = useRef(false)
    const lastGranRef = useRef(props.granularity)
    const lastSeqRef = useRef(0)
    const prevScrollWidthRef = useRef(0)
    const cwRef = useRef(0)
    const slRef = useRef(0)
    const windowed = requests.length > TIMELINE_WINDOW_MIN
    const windowOverscan = dnaOn ? DNA_WINDOW_OVERSCAN : WINDOW_OVERSCAN_BARS
    const windowHysteresis = dnaOn ? DNA_WINDOW_HYSTERESIS : WINDOW_HYSTERESIS_BARS
    const [barWindow, setBarWindow] = useState<BarWindow>(() => initialBarWindow(requests.length, windowOverscan))
    const barWindowRef = useRef(barWindow)
    useLayoutEffect(() => { barWindowRef.current = barWindow }, [barWindow])
    const winRafRef = useRef<number | null>(null)
    const syncWindow = (el: HTMLDivElement): void => {
      if (requests.length <= TIMELINE_WINDOW_MIN) return
      const desired = windowRangeFor(el.scrollLeft, el.clientWidth, requests.length, windowOverscan)
      const prev = barWindowRef.current
      const next = nextBarWindow(prev, desired, requests.length, windowHysteresis)
      if (next === prev) return
      barWindowRef.current = next
      setBarWindow(next)
    }
    const syncWindowRef = useRef(syncWindow)
    useLayoutEffect(() => { syncWindowRef.current = syncWindow })
    const scheduleWindow = (el: HTMLDivElement): void => {
      if (winRafRef.current !== null) return
      winRafRef.current = requestAnimationFrame(() => {
        winRafRef.current = null
        syncWindowRef.current(el)
      })
    }
    useEffect(() => () => {
      if (winRafRef.current !== null) cancelAnimationFrame(winRafRef.current)
    }, [])
    const prevDnaOn = useRef<boolean | null>(null)
    useLayoutEffect(() => {
      const first = prevDnaOn.current === null
      const changed = prevDnaOn.current !== dnaOn
      prevDnaOn.current = dnaOn
      const el = scrollRef.current
      if (el === null || requests.length <= TIMELINE_WINDOW_MIN || (first && !dnaOn) || (!first && !changed)) return
      const overscan = dnaOn ? DNA_WINDOW_OVERSCAN : WINDOW_OVERSCAN_BARS
      const hysteresis = dnaOn ? DNA_WINDOW_HYSTERESIS : WINDOW_HYSTERESIS_BARS
      const desired = windowRangeFor(el.scrollLeft, el.clientWidth, requests.length, overscan)
      const next = {
        from: Math.max(0, desired.from - hysteresis),
        to: Math.min(requests.length - 1, desired.to + hysteresis),
      }
      if (next.from !== barWindowRef.current.from || next.to !== barWindowRef.current.to) {
        barWindowRef.current = next
        setBarWindow(next)
      }
    }, [dnaOn])
    const updateTurnLabels = (el: HTMLDivElement): void => {
      const labels = el.querySelectorAll<HTMLElement>('.lc-turn-label')
      const n = Math.min(labels.length, turnOffsets.length)
      const sl = el.scrollLeft
      const vr = sl + el.clientWidth
      const writes: [HTMLElement, string, string][] = []
      let chainR = -Infinity
      for (let i = 0; i < n; i++) {
        const off = turnOffsets[i]
        const w = turnWidths[i]
        let dx = 0
        let vis = ''
        if (off + w + LABEL_OVERHANG > sl && off - LABEL_OVERHANG < vr) {
          const lw = labels[i].offsetWidth
          const visL = Math.max(off, sl)
          const visR = Math.min(off + w, vr)
          if (visR > visL && lw < w) {
            const center = (visL + visR) / 2 - off
            dx = Math.min(Math.max(center, lw / 2), w - lw / 2) - w / 2
          }
          const left = off + w / 2 + dx - lw / 2
          if (left < chainR) vis = 'hidden'
          else chainR = left + lw + LABEL_GAP
        }
        const next = dx !== 0 ? `translateX(${dx}px)` : ''
        if (labels[i].style.transform !== next || labels[i].style.visibility !== vis) writes.push([labels[i], next, vis])
      }
      for (const [label, next, vis] of writes) {
        label.style.transform = next
        label.style.visibility = vis
      }
    }
    useLayoutEffect(() => {
      const el = scrollRef.current
      /* v8 ignore next 1 */
      if (el === null) return
      const newestSeq = requests.length === 0 ? 0 : requests[requests.length - 1].seq
      const grew = newestSeq !== lastSeqRef.current
      const widthBeforeAppend = prevScrollWidthRef.current
      if (props.granularity !== lastGranRef.current) {
        lastGranRef.current = props.granularity
        scrolledOnce.current = false
      }
      if (props.focusSeq !== null) {
        const idx = requests.findIndex(r => r.seq === props.focusSeq)
        if (idx >= 0) {
          scrolledOnce.current = true
          centerBar(el, idx)
        }
        props.onFocusSeqHandled()
      } else if (props.focusTurn !== null) {
        const gi = groups.findIndex(g => g.turn === props.focusTurn)
        if (gi >= 0) {
          scrolledOnce.current = true
          centerBar(el, gi)
        }
        props.onFocusTurnHandled()
      } else if (!scrolledOnce.current) {
        scrolledOnce.current = true
        el.scrollLeft = el.scrollWidth
      } else if (grew && el.scrollLeft + el.clientWidth >= widthBeforeAppend - 24) {
        el.scrollLeft = el.scrollWidth
      }
      clampSpacerScroll(el)
      lastSeqRef.current = newestSeq
      prevScrollWidthRef.current = el.scrollWidth
      slRef.current = el.scrollLeft
      cwRef.current = el.clientWidth
      updateTurnLabels(el)
      syncTip(el)
      measureVisible(el)
      syncWindowRef.current(el)
    }, [props.granularity, props.focusTurn, props.focusSeq, requests, adaptive, dnaDeltaOn, metric])

    const measureRef = useRef(measureVisible)
    useLayoutEffect(() => { measureRef.current = measureVisible })
    useLayoutEffect(() => {
      const el = scrollRef.current
      /* v8 ignore next 1 */
      if (el === null) return
      cwRef.current = chartWidth
      measureRef.current(el)
      syncWindowRef.current(el)
    }, [chartWidth])
    useLayoutEffect(() => {
      const el = scrollRef.current
      const row = rowRef.current
      /* v8 ignore next 1 */
      if (el === null || row === null) return
      const releaseOverscroll = containHorizontalOverscroll(el)
      const releaseWheel = wheelScrollHorizontally(el, row)
      return () => {
        releaseOverscroll()
        releaseWheel()
      }
    }, [])

    const shownFrom = windowed ? Math.min(Math.max(barWindow.from, 0), Math.max(0, requests.length - 1)) : 0
    const shownTo = windowed
      ? Math.max(shownFrom, Math.min(barWindow.to, requests.length - 1))
      : Math.max(0, requests.length - 1)
    const pads = windowPads(shownFrom, shownTo, requests.length)
    const shownBars = requests.slice(shownFrom, shownTo + 1)
    const milestoneGroups = useMemo(
      () => milestonesOf(props.requests, props.events, props.granularity),
      [props.requests, props.events, props.granularity],
    )
    const bandItems = useMemo(
      () => bandItemsOf(milestoneGroups, { shownFrom, shownTo, leftPad: pads.left }),
      [milestoneGroups, shownFrom, shownTo, pads.left],
    )
    const msItem = msHoverKey !== null ? bandItems.find(item => item.key === msHoverKey) ?? null : null

    const stepsOf = useMemo(() => turnStepsOf(props.requests), [props.requests])
    const hoveredIdx = hoverSeq !== null ? requests.findIndex(r => r.seq === hoverSeq) : -1
    const hoveredReq = hoveredIdx >= 0 ? requests[hoveredIdx] : null
    const hoveredBands = dnaOn && !dnaDeltaOn && hoveredIdx >= 0 ? bandAt(hoveredIdx) : null
    const hitBand = hoveredBands !== null && dnaHit !== null
      ? hoveredBands.find(b => b.key === dnaHit && b.tokens > 0) ?? null
      : null
    const hoveredDelta = dnaDeltaOn && hoveredIdx >= 0
      ? (() => {
        const d = deltaAt(hoveredIdx)
        return d.up.find(b => b.key === dnaHit) ?? null
      })()
      : null
    type Slice = { bottom: number; height: number }
    const dnaSliceIndex = useMemo(() => {
      if (!dnaOn) return null
      const index = new Map<number, Map<string, Slice>>()
      for (let i = shownFrom; i <= shownTo; i++) {
        const byKey = new Map<string, Slice>()
        if (dnaDeltaOn) {
          const d = deltaAt(i)
          for (const b of d.up) {
            byKey.set(b.key, {
              bottom: Math.round(b.off * deltaScale),
              height: Math.max(1, Math.round(b.tokens * deltaScale)),
            })
          }
        } else {
          for (const b of bandAt(i)) {
            if (b.tokens <= 0) continue
            byKey.set(b.key, {
              bottom: Math.round(b.off / maxTotal * CHART_H),
              height: Math.max(1, Math.round(b.tokens / maxTotal * CHART_H)),
            })
          }
        }
        index.set(i, byKey)
      }
      return index
    }, [dnaOn, dnaDeltaOn, deltaScale, maxTotal, shownFrom, shownTo, bandAt, deltaAt])
    const dnaSlices = useMemo(() => {
      if (dnaSliceIndex === null || dnaHit === null) return null
      const slices: (Slice | null)[] = Array.from({ length: requests.length }, () => null)
      for (let i = shownFrom; i <= shownTo; i++) slices[i] = dnaSliceIndex.get(i)?.get(dnaHit) ?? null
      return slices
    }, [dnaSliceIndex, dnaHit, shownFrom, shownTo, requests.length])
    const msTextOptions = { granularity: props.granularity, stepsOf }
    const milestoneRowsOf = (group: MilestoneBandItem['group'], req: RequestRecord): string[] =>
      milestoneTipRows(kit, msTextOptions, group, req)
    const milestoneLabelOf = (item: MilestoneBandItem): string =>
      milestoneLabel(kit, msTextOptions, item.group, requests[item.group.targetIdx])
    const tipRowsOf = (req: RequestRecord): string[] => {
      const band = hitBand ?? hoveredDelta
      return timelineTipRows(kit, {
        granularity: props.granularity,
        stepsOf,
        delta,
        focus,
        curve: metric,
        curveValue: metricValueOf(metricRows[hoveredIdx], metric),
        mainRow: band !== null
          ? t('timeline.dnaItem', { label: dnaBaseLabel(band, t, catLabel), n: dnaDeltaOn ? fmtSigned(band.tokens) : fmt(band.tokens) })
          : undefined,
      }, req)
    }
    const tipRows = msHoverKey === null
      ? (hoveredReq !== null ? tipRowsOf(hoveredReq) : null)
      : (msItem !== null ? milestoneRowsOf(msItem.group, requests[msItem.group.targetIdx]) : null)

    const tipColRef = useRef(0)

    const syncTip = (el: HTMLDivElement): void => {
      const wrap = el.parentElement
      /* v8 ignore next 1 */
      if (wrap === null) return
      placeTip(wrap, tipColRef.current, slRef.current, cwRef.current)
    }

    useLayoutEffect(() => {
      /* v8 ignore next 1 */
      if (scrollRef.current === null) return
      tipColRef.current = msItem !== null
        ? msItem.x
        : hoveredIdx >= 0 ? hoveredIdx * (BAR_W + BAR_GAP) + BAR_W / 2 : 0
      syncTip(scrollRef.current)
    }, [hoveredIdx, dnaHit, msItem])

    return (
      <div className="lc-chartrow" ref={rowRef}>
        <div className="lc-axis lc-axis-milestones">
          {delta ? (
            <>
              <span className="lc-axis-top">{fmtSigned(maxUp)}</span>
              <span className="lc-axis-q3">{fmtSigned(q3Value)}</span>
              <span className="lc-axis-mid">{fmtSigned(midValue)}</span>
              <span className="lc-axis-q1">{fmtSigned(q1Value)}</span>
              <span className="lc-axis-bot">{'0'}</span>
            </>
          ) : (
            <>
              <span className="lc-axis-top">{fmt(maxTotal)}</span>
              <span className="lc-axis-q3">{fmt(Math.round(maxTotal * 3 / 4))}</span>
              <span className="lc-axis-mid">{fmt(Math.round(maxTotal / 2))}</span>
              <span className="lc-axis-q1">{fmt(Math.round(maxTotal / 4))}</span>
              <span className="lc-axis-bot">{'0'}</span>
            </>
          )}
        </div>
        <div className="lc-chart-wrap">
          <div
            className={'lc-chart-scroll' + (props.activeTurn !== null ? ' lc-chart-dim' : '')}
            ref={scrollRef}
            onScroll={(e: UIEvent<HTMLDivElement>) => {
              clampSpacerScroll(e.currentTarget)
              slRef.current = e.currentTarget.scrollLeft
              cwRef.current = e.currentTarget.clientWidth
              updateTurnLabels(e.currentTarget)
              syncTip(e.currentTarget)
              measureVisible(e.currentTarget)
              scheduleWindow(e.currentTarget)
            }}
          >
            <div
              className="lc-chart lc-chart-milestones"
              data-lc-bars={requests.length}
              data-catdim={props.hoverCat ?? undefined}
              onMouseLeave={() => { props.onHover(null); setLocalHover(null); setDnaHit(null); setMsHoverKey(null) }}
            >
              <div className="lc-grid lc-grid-top" />
              <div className="lc-grid lc-grid-q3" />
              <div className="lc-grid lc-grid-q1" />
              <div className="lc-grid lc-grid-mid" />
              <div className="lc-grid lc-grid-zero" />
              {pads.left > 0 ? <div className="lc-bar-pad" style={{ width: `${pads.left}px`, flex: 'none' }} aria-hidden="true" /> : null}
              {shownBars.map((req, k) => {
                const i = shownFrom + k
                return (
                  <ChartBar
                    key={`${req.seq}:${riseKeyOf(props.granularity, props.mode, focus)}`}
                    req={req}
                    selected={props.selectedSeq === req.seq}
                    hovered={hoverSeq === req.seq}
                    inTurn={props.activeTurn !== null && (req.turn ?? 0) === props.activeTurn}
                    flag={props.granularity === 'step' && (i + 1) % STEP_FLAG_EVERY === 0 ? i + 1 : null}
                    maxTotal={maxTotal}
                    deltaScale={delta ? deltaScale : undefined}
                    enterIndex={Math.max(0, i - riseFrom)}
                    rise={i >= riseFrom}
                    dna={dnaOn ? bandAt(i) : null}
                    dnaDelta={dnaDeltaOn ? deltaAt(i) : null}
                    dnaScale={dnaDeltaOn ? deltaScale : undefined}
                    onDnaHit={setDnaHit}
                    onPickBand={props.onPickBand}
                    onSelect={props.onSelect}
                    onHover={handleBarHover}
                  />
                )
              })}
              {pads.right > 0 ? <div className="lc-bar-pad" style={{ width: `${pads.right}px`, flex: 'none' }} aria-hidden="true" /> : null}
              {dnaOn ? <DnaHighlights slices={dnaSlices} from={shownFrom} to={shownTo} pads={pads} /> : null}
              {metricGeometry.runs.length > 0 || metricGeometry.dots.length > 0 ? (
                <MetricCurve
                  width={requests.length * (BAR_W + BAR_GAP) - BAR_GAP}
                  height={CHART_H}
                  runs={metricGeometry.runs}
                  dots={metricGeometry.dots}
                />
              ) : null}
              <TimelineMilestoneBand
                items={bandItems}
                activeKey={msItem !== null ? msItem.key : null}
                selectedSeq={props.selectedSeq}
                activeTurn={props.activeTurn}
                bandLabel={t('timeline.ms.band')}
                labelOf={milestoneLabelOf}
                onHoverItem={handleMilestoneHover}
                onLeaveItem={handleMilestoneLeave}
                onPickItem={handleMilestonePick}
              />
            </div>
            <div className="lc-turns" style={labelFont !== '' ? { fontSize: labelFont } : undefined} onMouseLeave={() => { props.onHoverTurn(null) }}>
              {groups.map((grp, gi) => {
                const on = props.activeTurn === grp.turn
                return (
                  <span
                    key={`turn-${gi}`}
                    className={'lc-turn' + (on ? ' lc-turn-on' : '')}
                    style={{
                      width: `${turnWidths[gi]}px`,
                      background: TURN_FILLS[gi % TURN_FILLS.length],
                    }}
                    title={`T${grp.turn}`}
                    role="button"
                    tabIndex={0}
                    aria-label={t('tip.turn1', { t: grp.turn })}
                    aria-pressed={on}
                    onKeyDown={(ev) => {
                      if (ev.key !== 'Enter' && ev.key !== ' ') return
                      ev.preventDefault()
                      props.onPickTurn(grp.turn)
                    }}
                    onMouseEnter={() => { props.onHoverTurn(grp.turn) }}
                    onClick={() => { props.onPickTurn(grp.turn) }}
                  ><span className="lc-turn-label">{`${grp.turn}`}</span></span>
                )
              })}
            </div>
          </div>
          {tipRows !== null ? (
            <div className="lc-chart-tip">{tipRows.map((row, i) => <span key={i}>{row}</span>)}</div>
          ) : null}
        </div>
        <MetricAxis metric={metric} max={maxMetric} kit={kit} clipped={metricClipped} />
      </div>
    )
  }
}
