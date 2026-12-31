import {type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactElement, type ReactNode} from 'react'

const SEG_GAP = 0.5
const POP_DISTANCE = 2
const RADIUS = 15.9155
const STROKE_WIDTH = 4

export interface DonutSegment {
  key: string
  color: string
  value: number
}

export interface DonutProps {
  segments: DonutSegment[]
  centerTop: ReactNode
  centerSub?: ReactNode
  size?: number
  hoverKey?: string | null
  onHoverKey?: (key: string | null) => void
}

export function donutKeyAt(arcs: readonly {key: string; end: number}[], clientX: number, clientY: number, rect: {left: number; top: number; width: number; height: number}): string | null {
  if (rect.width <= 0) return null
  const unit = rect.width / 42
  const dx = clientX - (rect.left + rect.width / 2)
  const dy = clientY - (rect.top + rect.height / 2)
  const dist = Math.hypot(dx, dy)
  if (dist < (RADIUS - STROKE_WIDTH / 2) * unit || dist > (RADIUS + STROKE_WIDTH / 2) * unit) return null
  const pos = (((((Math.atan2(dy, dx) + Math.PI / 2) / (Math.PI * 2)) % 1) + 1) % 1) * 100
  for (const a of arcs) if (pos < a.end) return a.key
  return null
}

export function Donut(props: DonutProps): ReactElement {
  const size = props.size ?? 118
  let total = 0
  for (const s of props.segments) if (Number.isFinite(s.value) && s.value > 0) total += s.value
  const arcs: {key: string; color: string; len: number; offset: number; popX: number; popY: number; end: number}[] = []
  let acc = 0
  if (total > 0) {
    for (const s of props.segments) {
      const v = Number.isFinite(s.value) && s.value > 0 ? s.value : 0
      if (v === 0) continue
      const pct = (v / total) * 100
      const angle = ((acc + pct / 2) / 100) * Math.PI * 2 - Math.PI / 2
      arcs.push({key: s.key, color: s.color, len: pct, offset: 100 - acc + 25, popX: Math.cos(angle) * POP_DISTANCE, popY: Math.sin(angle) * POP_DISTANCE, end: acc + pct})
      acc += pct
    }
  }
  if (arcs.length > 0) arcs[arcs.length - 1].end = 100
  if (arcs.length > 1) {
    for (const a of arcs) {
      const cut = Math.min(SEG_GAP / 2, a.len / 4)
      a.len -= cut * 2
      a.offset -= cut
    }
  }
  const hovering = props.hoverKey !== null && props.hoverKey !== undefined && arcs.some(a => a.key === props.hoverKey)
  const emitHover = (key: string | null): void => {
    if (props.hoverKey === key) return
    props.onHoverKey?.(key)
  }
  const trackPointer = (ev: ReactMouseEvent<HTMLDivElement>): void => {
    emitHover(donutKeyAt(arcs, ev.clientX, ev.clientY, ev.currentTarget.getBoundingClientRect()))
  }
  const clearHover = (): void => {
    emitHover(null)
  }
  return (
    <div
      className={`lc-donut @max-[240px]/lc-card:mx-auto${hovering ? ' lc-donut-dim' : ''}`}
      style={{width: size, height: size}}
      onMouseLeave={props.onHoverKey === undefined ? undefined : clearHover}
      onMouseOver={props.onHoverKey === undefined ? undefined : trackPointer}
      onMouseMove={props.onHoverKey === undefined ? undefined : trackPointer}
    >
      <svg viewBox="0 0 42 42" width={size} height={size} aria-hidden="true">
        {arcs.length === 0 ? (
          <circle className="lc-donut-track fill-none stroke-4" cx="21" cy="21" r={RADIUS} />
        ) : (
          arcs.map((a, i) => (
            <circle
              key={a.key}
              className={`lc-donut-seg fill-none stroke-4 animate-lc-donut-in motion-reduce:animate-none${props.hoverKey === a.key ? ' lc-donut-seg-on' : ''}`}
              cx="21"
              cy="21"
              r={RADIUS}
              strokeDasharray={`${a.len} ${100 - a.len}`}
              strokeDashoffset={a.offset}
              style={{'--lc-i': i, '--pop-x': `${a.popX.toFixed(3)}px`, '--pop-y': `${a.popY.toFixed(3)}px`, stroke: a.color} as CSSProperties}
            />
          ))
        )}
      </svg>
      <div className="lc-donut-center">
        <b style={{fontSize: Math.max(11, Math.round(size * 0.13))}}>{props.centerTop}</b>
        {props.centerSub !== undefined ? <span style={{fontSize: Math.max(10, Math.round(size * 0.105))}}>{props.centerSub}</span> : null}
      </div>
    </div>
  )
}
