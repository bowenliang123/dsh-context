import { useMemo, useState, type ReactElement } from 'react'
import type { ViewKit } from '../viewkit'
import type { TurnTick } from './turnTicks'

export interface StripBand {
  key: string
  color: string
  value: number
  tip: string
}

export interface StripBandModel extends StripBand {
  index: number
  leftPct: number
  widthPct: number
}

export interface StripModel {
  bands: StripBandModel[]
  total: number
}

export interface StripTurnTick {
  turn: number
  leftPct: number
  title: string
}

export interface StripProps {
  model: StripModel
  formatAxis: (value: number) => string
  ariaLabel: string
  turnTicks?: readonly StripTurnTick[]
  hoverKey?: string | null
  onHoverKey?: (key: string | null) => void
}

export function turnTitleOf(kit: Pick<ViewKit, 't' | 'fmt'>, turn: number, steps: number): string {
  return steps > 1 ? kit.t('tip.turn', { t: turn, n: kit.fmt(steps) }) : kit.t('tip.turn1', { t: turn })
}

export function stripTurnTicksOf(kit: Pick<ViewKit, 't' | 'fmt'>, ticks: readonly TurnTick[]): StripTurnTick[] {
  return ticks.map(tick => ({ turn: tick.turn, leftPct: tick.leftPct, title: turnTitleOf(kit, tick.turn, tick.steps) }))
}

const TICK_FRACS: readonly number[] = [0, 0.25, 0.5, 0.75, 1]

export const STRIP_DOM_MAX = 600

export function stripModelOf(bands: readonly StripBand[]): StripModel {
  let total = 0
  for (const band of bands) total += band.value
  let cursor = 0
  const modeled = bands.map((band, index) => {
    const leftPct = cursor / total * 100
    cursor += band.value
    return { ...band, index, leftPct, widthPct: band.value / total * 100 }
  })
  return { bands: modeled, total }
}

export function stripBandAt(bands: readonly { leftPct: number; widthPct: number }[], pct: number): number {
  let lo = 0
  let hi = bands.length - 1
  let hit = 0
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    if (bands[mid].leftPct <= pct) {
      hit = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return hit
}

export function stripGradientOf(
  bands: readonly { key: string; color: string; leftPct: number; widthPct: number }[],
  only: string | null,
): string {
  const runs: { color: string; start: number; end: number }[] = []
  for (const band of bands) {
    const color = only === null || band.key === only ? band.color : 'transparent'
    const start = band.leftPct
    const end = band.leftPct + band.widthPct
    const last = runs.length > 0 ? runs[runs.length - 1] : null
    if (last?.color === color) last.end = end
    else runs.push({ color, start, end })
  }
  return `linear-gradient(to right, ${runs
    .map(run => `${run.color} ${run.start.toFixed(4)}% ${run.end.toFixed(4)}%`)
    .join(', ')})`
}

export function StripReserve(): ReactElement {
  return (
    <div className="lc-tstrip" aria-hidden="true">
      <div className="lc-tstrip-axis" />
      <div className="lc-tstrip-wrap"><div className="lc-tstrip-bar" /></div>
    </div>
  )
}

export function StatsStrip(props: StripProps): ReactElement {
  const { model } = props
  const bands = model.bands
  const total = model.total
  const [peekKey, setPeekKey] = useState<number | null>(null)
  const dense = bands.length > STRIP_DOM_MAX
  const hoverKey = props.hoverKey
  const baseGradient = useMemo(
    () => (dense ? stripGradientOf(bands, null) : ''),
    [dense, bands],
  )
  const hotGradient = useMemo(
    () => (dense && hoverKey !== null && hoverKey !== undefined
      ? stripGradientOf(bands, hoverKey)
      : ''),
    [dense, bands, hoverKey],
  )
  const hovering = hoverKey !== null && hoverKey !== undefined && bands.some(band => band.key === hoverKey)
  const onDenseMove = (e: { clientX: number; currentTarget: HTMLDivElement }): void => {
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const pct = Math.min(100, Math.max(0, (e.clientX - rect.left) / rect.width * 100))
    const band = bands[stripBandAt(bands, pct)]
    setPeekKey(band.index)
    props.onHoverKey?.(band.key)
  }
  let tip: { text: string; leftPct: number } | null = null
  for (const band of bands) {
    if (band.index === peekKey) {
      tip = { text: band.tip, leftPct: Math.max(10, Math.min(band.leftPct + band.widthPct / 2, 90)) }
      break
    }
  }
  return (
    <div className="lc-tstrip" role="img" aria-label={props.ariaLabel}>
      <div className="lc-tstrip-axis">
        {TICK_FRACS.map((frac, i) => {
          const value = total * frac
          return (
            <span
              key={frac}
              className={`lc-tstrip-tick${i === 0 ? ' lc-tstrip-tick-first' : i === TICK_FRACS.length - 1 ? ' lc-tstrip-tick-last' : ''}`}
              style={{ left: `${frac * 100}%` }}
            >{value === 0 ? '0' : props.formatAxis(value)}</span>
          )
        })}
        {props.turnTicks?.map(tick => (
          <i
            key={tick.turn}
            className="lc-tstrip-turn"
            style={{ left: `${tick.leftPct}%` }}
            title={tick.title}
          />
        ))}
      </div>
      <div className="lc-tstrip-wrap">
        <div
          className={`lc-tstrip-bar${hovering ? ' lc-tstrip-dim' : ''}`}
          onMouseMove={dense ? onDenseMove : undefined}
          onMouseLeave={() => {
            setPeekKey(null)
            props.onHoverKey?.(null)
          }}
        >
          <div className="lc-tstrip-fill animate-lc-stacked-in motion-reduce:animate-none">
            {dense ? (
              <>
                <div className="lc-tstrip-gradient lc-tstrip-gradient-base" style={{ background: baseGradient }} />
                {hovering && hotGradient !== '' ? (
                  <div className="lc-tstrip-gradient lc-tstrip-gradient-hot" style={{ background: hotGradient }} />
                ) : null}
              </>
            ) : bands.map(band => (
              <div
                key={band.index}
                className={`lc-tstrip-seg${hoverKey === band.key ? ' lc-tstrip-seg-on' : ''}`}
                style={{ left: `${band.leftPct}%`, width: `${band.widthPct}%`, background: band.color }}
                onMouseEnter={() => {
                  setPeekKey(band.index)
                  props.onHoverKey?.(band.key)
                }}
              />
            ))}
          </div>
        </div>
        <div
          className={`lc-tip lc-bar-tip${tip !== null ? ' lc-bar-tip-on' : ''}`}
          style={{ left: `${tip !== null ? tip.leftPct : 50}%` }}
        >{tip !== null ? tip.text : ''}</div>
      </div>
    </div>
  )
}
