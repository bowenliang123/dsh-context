import { useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactElement } from 'react'
import { useElementSize } from './useElementMetrics'
import { tipShiftStyle, useTipShift } from './tip'

export interface DuneBand {
  key: string
  value: number
  color: string
  tip: string
}

export interface DuneBandModel extends DuneBand {
  leftPct: number
  widthPct: number
  ratio: number
}

export interface DuneColumn {
  key: string
  color: string
  topPct: number
}

export interface DuneStripProps {
  bands: readonly DuneBand[]
  ariaLabel: string
  hoverKey?: string | null
  onHoverKey?: (key: string | null) => void
}

const TAPER_WIDTH_PCT = 1.8
const FALLBACK_WIDTH = 600

export function duneModelOf(bands: readonly DuneBand[]): DuneBandModel[] {
  const valid = bands.filter(band => Number.isFinite(band.value) && band.value > 0)
  if (valid.length === 0) return []
  let total = 0
  let max = 0
  for (const band of valid) {
    total += band.value
    if (band.value > max) max = band.value
  }
  const span = Math.log1p(max / 1000)
  let cursor = 0
  return valid.map((band) => {
    const leftPct = cursor / total * 100
    cursor += band.value
    return {
      ...band,
      leftPct,
      widthPct: band.value / total * 100,
      ratio: Math.min(1, Math.log1p(band.value / 1000) / span),
    }
  })
}

export function duneGradientOf(model: readonly DuneBandModel[], only: string | null): string {
  if (model.length === 0) return 'none'
  const runs: { color: string; start: number; end: number }[] = []
  for (const band of model) {
    const color = only === null || band.key === only ? band.color : 'transparent'
    const start = band.leftPct
    const end = band.leftPct + band.widthPct
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined
    if (last?.color === color) last.end = end
    else runs.push({ color, start, end })
  }
  return `linear-gradient(to right, ${runs.map(run => `${run.color} ${run.start.toFixed(4)}% ${run.end.toFixed(4)}%`).join(', ')})`
}

export function duneBandAt(model: readonly DuneBandModel[], pct: number): number {
  let lo = 0
  let hi = model.length - 1
  let hit = 0
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    if (model[mid].leftPct <= pct) {
      hit = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return hit
}

export function duneColumnsOf(model: readonly DuneBandModel[], count: number): DuneColumn[] {
  if (count <= 0 || model.length === 0) return []
  const step = 100 / count
  const columns: DuneColumn[] = []
  let lo = 0
  for (let c = 0; c < count; c++) {
    const center = (c + 0.5) * step
    const a = center - step / 2
    const b = Math.min(100, center + step / 2)
    while (lo < model.length - 1 && model[lo].leftPct + model[lo].widthPct < a) lo++
    let best = model[lo]
    let bestTaper = 1
    let bestScore = -1
    for (let i = lo; i < model.length; i++) {
      const band = model[i]
      if (band.leftPct > b) break
      let taper = 1
      if (band.widthPct > TAPER_WIDTH_PCT) {
        const t = Math.min(1, Math.max(0, (center - band.leftPct) / band.widthPct))
        taper = 0.58 + 0.42 * Math.sqrt(Math.sin(Math.PI * t))
      }
      const score = band.ratio * taper
      if (score > bestScore) {
        bestScore = score
        best = band
        bestTaper = taper
      }
    }
    columns.push({
      key: best.key,
      color: best.color,
      topPct: (4 + 23 * Math.pow(best.ratio, 1.32)) * bestTaper / 28 * 100,
    })
  }
  return columns
}

export function DuneReserve(): ReactElement {
  return (
    <div className="lc-dune" aria-hidden="true">
      <div className="lc-dune-plot">
        <div className="lc-dune-field" />
        <div className="lc-dune-base">
          <div className="lc-dune-sheen" />
        </div>
      </div>
    </div>
  )
}

export function DuneStrip(props: DuneStripProps): ReactElement | null {
  const model = useMemo(() => duneModelOf(props.bands), [props.bands])
  const plotRef = useRef<HTMLDivElement | null>(null)
  const tipRef = useRef<HTMLDivElement | null>(null)
  const size = useElementSize(plotRef)
  const count = Math.max(32, Math.min(320, Math.round((size.width || FALLBACK_WIDTH) / 2.2)))
  const columns = useMemo(() => duneColumnsOf(model, count), [model, count])
  const hoverKey = props.hoverKey ?? null
  const hovering = hoverKey !== null && model.some(band => band.key === hoverKey)
  const baseGradient = useMemo(() => duneGradientOf(model, null), [model])
  const hotGradient = useMemo(() => (hovering ? duneGradientOf(model, hoverKey) : ''), [hovering, model, hoverKey])
  const [tipIndex, setTipIndex] = useState<number | null>(null)
  const tipBand: DuneBandModel | null = tipIndex === null || model.length === 0 ? null : model[Math.min(tipIndex, model.length - 1)]
  const tipLeft = tipBand === null ? 50 : Math.max(10, Math.min(tipBand.leftPct + tipBand.widthPct / 2, 90))
  const tipShift = useTipShift(plotRef, tipRef, tipBand === null ? null : { unit: 'pct', value: tipLeft })
  if (model.length === 0) return null
  const tipStyle: CSSProperties = { left: `${tipLeft}%`, ...tipShiftStyle(tipShift) }
  const onMove = (event: MouseEvent<HTMLDivElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const pct = Math.max(0, Math.min(100, (event.clientX - rect.left) / rect.width * 100))
    const index = duneBandAt(model, pct)
    setTipIndex(index)
    props.onHoverKey?.(model[index].key)
  }
  const onLeave = (): void => {
    setTipIndex(null)
    props.onHoverKey?.(null)
  }
  return (
    <div className={`lc-dune${hovering ? ' lc-dune-hover' : ''}`} role="img" aria-label={props.ariaLabel}>
      <div className="lc-dune-plot" ref={plotRef} onMouseMove={onMove} onMouseLeave={onLeave}>
        <div className="lc-dune-field" aria-hidden="true">
          {columns.map((column, i) => {
            const grain = 2.75 + (i % 4) * 0.18
            const style: CSSProperties = {
              left: `${i * 100 / columns.length}%`,
              width: `${100 / columns.length * 1.02}%`,
              height: `${column.topPct + (((i * 13) % 5) - 2) * 0.7}%`,
              backgroundImage: `radial-gradient(circle, ${column.color} 0.9px, transparent 1.15px)`,
              backgroundSize: `${grain}px ${grain}px`,
              backgroundPosition: `${((i * 7) % 5) * grain / 5}px ${((i * 11) % 5) * grain / 5}px`,
            }
            const state = hovering ? (column.key === hoverKey ? ' lc-dune-col-on' : ' lc-dune-col-dim') : ''
            return <i key={i} className={`lc-dune-col${state}`} style={style} />
          })}
        </div>
        <div className="lc-dune-base" aria-hidden="true">
          <div className="lc-dune-base-base" style={{ backgroundImage: baseGradient }} />
          {hotGradient !== '' ? <div className="lc-dune-base-hot" style={{ backgroundImage: hotGradient }} /> : null}
          <div className="lc-dune-sheen" />
        </div>
        <div ref={tipRef} className={`lc-tip lc-bar-tip${tipBand === null ? '' : ' lc-bar-tip-on'}`} style={tipStyle}>{tipBand?.tip ?? ''}</div>
      </div>
    </div>
  )
}
