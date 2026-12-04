import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MutableRefObject, type ReactElement } from 'react'
import { createPortal } from 'react-dom'

export function tipShiftOf(anchor: number, tipWidth: number, frameWidth: number): number {
  const leftOver = tipWidth / 2 - anchor
  if (leftOver > 0) return Math.ceil(leftOver)
  const rightOver = anchor + tipWidth / 2 - frameWidth
  return rightOver > 0 ? Math.ceil(-rightOver) : 0
}

export function clampTipLeft(anchor: number, tipWidth: number, frameWidth: number): number {
  const half = Math.min(tipWidth / 2, frameWidth / 2)
  return Math.round(Math.min(Math.max(anchor, half), frameWidth - half) - tipWidth / 2)
}

export function placeTip(wrap: Element, anchor: number, scrollLeft: number, frameWidth: number): void {
  const tip = wrap.querySelector<HTMLElement>('.lc-chart-tip')
  if (tip === null) return
  const next = `translate(${clampTipLeft(anchor - scrollLeft, tip.offsetWidth, frameWidth)}px, 0)`
  if (tip.style.transform !== next) tip.style.transform = next
}

export function clampPopoverLeft(anchorRight: number, width: number, frameWidth: number, margin: number): number {
  return Math.max(margin, Math.min(anchorRight - width, frameWidth - width - margin))
}

export interface TipAnchor {
  unit: 'px' | 'pct'
  value: number
}

export interface TipRect {
  left: number
  top: number
  width: number
  height: number
  bottom: number
}

export interface TipBox {
  width: number
  height: number
}

const TIP_GAP = 8

const TIP_MARGIN = 8

function clampPlacement(value: number, min: number, max: number): number {
  return Math.round(Math.min(Math.max(value, min), Math.max(min, max)))
}

export function placePanelTip(
  panel: TipRect, anchor: TipRect, box: TipBox, viewport: TipBox,
): { left: number; top: number } {
  const maxTop = viewport.height - box.height - TIP_MARGIN
  const centred = {
    left: clampPlacement(anchor.left + anchor.width / 2 - box.width / 2, TIP_MARGIN, viewport.width - box.width - TIP_MARGIN),
    top: clampPlacement(anchor.top + anchor.height / 2 - box.height / 2, TIP_MARGIN, maxTop),
  }
  if (panel.left - TIP_GAP - box.width >= TIP_MARGIN) return { left: Math.round(panel.left - TIP_GAP - box.width), top: centred.top }
  const above = anchor.top - TIP_GAP - box.height
  if (above >= TIP_MARGIN && above <= maxTop) return { left: centred.left, top: Math.round(above) }
  const below = anchor.bottom + TIP_GAP
  if (below >= TIP_MARGIN && below <= maxTop) return { left: centred.left, top: Math.round(below) }
  return { left: centred.left, top: clampPlacement(above, TIP_MARGIN, maxTop) }
}

export interface PanelTipProps {
  wrapRef: MutableRefObject<HTMLElement | null>
  tipRef: MutableRefObject<HTMLDivElement | null>
  className: string
  shown: boolean
  leftPct: number
  head?: string
  figure?: string
  note?: string
}

export function PanelTip(props: PanelTipProps): ReactElement {
  const [placed, setPlaced] = useState<{ left: number; top: number } | null>(null)
  const leftRef = useRef(props.leftPct)
  leftRef.current = props.leftPct
  const place = useCallback((): void => {
    const wrapEl = props.wrapRef.current
    const tipEl = props.tipRef.current
    /* v8 ignore next 1 */
    if (wrapEl === null || tipEl === null) return
    const wrap = wrapEl.getBoundingClientRect()
    const panelEl = wrapEl.closest('[data-session-panel]')
    const anchor = {
      left: wrap.left + leftRef.current / 100 * wrap.width,
      top: wrap.top,
      width: 0,
      height: wrap.height,
      bottom: wrap.bottom,
    }
    const next = placePanelTip(
      (panelEl ?? wrapEl).getBoundingClientRect(),
      anchor,
      { width: tipEl.offsetWidth, height: tipEl.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    )
    setPlaced(current => current !== null && current.left === next.left && current.top === next.top ? current : next)
  }, [props.wrapRef, props.tipRef])
  useLayoutEffect(() => {
    if (!props.shown) {
      setPlaced(null)
      return
    }
    place()
  })
  useEffect(() => {
    if (!props.shown) return undefined
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [props.shown, place])
  return createPortal(
    <TipBubble
      tipRef={props.tipRef}
      className={props.className + ' lc-tip-fixed'}
      onClass="lc-bar-tip-on"
      shown={props.shown}
      style={placed === null ? { visibility: 'hidden' } : { left: placed.left, top: placed.top }}
      head={props.head}
      figure={props.figure}
      note={props.note}
    />,
    document.body,
  )
}

export function useTipShift(
  wrapRef: MutableRefObject<HTMLElement | null>,
  tipRef: MutableRefObject<HTMLElement | null>,
  anchor: TipAnchor | null,
): number {
  const [shift, setShift] = useState(0)
  useLayoutEffect(() => {
    const wrapW = wrapRef.current?.getBoundingClientRect().width ?? 0
    const tipW = tipRef.current?.getBoundingClientRect().width ?? 0
    setShift((prev) => {
      if (anchor === null || wrapW <= 0 || tipW <= 0) return prev === 0 ? prev : 0
      const next = tipShiftOf(anchor.unit === 'pct' ? anchor.value / 100 * wrapW : anchor.value, tipW, wrapW)
      return next === prev ? prev : next
    })
  })
  return shift
}

export function tipShiftTransform(shift: number): string {
  return shift === 0
    ? 'translateX(-50%)'
    : `translateX(calc(-50% ${shift > 0 ? '+' : '-'} ${Math.abs(shift)}px))`
}

export function tipShiftStyle(shift: number): CSSProperties | undefined {
  return shift === 0 ? undefined : { transform: tipShiftTransform(shift) }
}

export function TipBubble(props: {
  tipRef: MutableRefObject<HTMLDivElement | null>
  className: string
  onClass: string
  shown: boolean
  style: CSSProperties
  head?: string
  figure?: string
  note?: string
}): ReactElement {
  return (
    <div
      ref={props.tipRef}
      className={props.className + (props.shown ? ' ' + props.onClass : '')}
      role={props.shown ? 'tooltip' : undefined}
      style={props.style}
    >
      {props.shown
        ? (
          <>
            <b className="lc-bar-tip-head">{props.head}</b>
            <span className="lc-bar-tip-fig">{props.figure}</span>
            {props.note !== undefined ? <span className="lc-bar-tip-note">{props.note}</span> : null}
          </>
        )
        : null}
    </div>
  )
}
