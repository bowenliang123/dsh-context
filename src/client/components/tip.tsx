import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MutableRefObject, type PointerEvent, type ReactElement, type ReactNode } from 'react'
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

export interface TipRow {
  color: string
  label: string
  value: string
}

export type TipLayout = 'plain' | 'delta' | 'stat'

export interface TipBriefLine {
  color: string
  tag?: string
  text: string
  more?: string
  wrap?: boolean
}

export interface TipContent {
  head?: string
  headAside?: string
  figure?: string
  headColor?: string
  metric?: string
  meta?: string
  note?: string
  rows?: readonly TipRow[]
  layout?: TipLayout
  tone?: 'up' | 'down'
  brief?: readonly TipBriefLine[]
  briefLoading?: boolean
}

const TIP_GAP = 8

const TIP_MARGIN = 8

function clampPlacement(value: number, min: number, max: number): number {
  return Math.round(Math.min(Math.max(value, min), Math.max(min, max)))
}

export function placePanelTip(
  panel: TipRect, anchor: TipRect, box: TipBox, viewport: TipBox,
  align: 'center' | 'start' = 'center',
): { left: number; top: number } {
  const maxTop = viewport.height - box.height - TIP_MARGIN
  const centredLeft = clampPlacement(anchor.left + anchor.width / 2 - box.width / 2, TIP_MARGIN, viewport.width - box.width - TIP_MARGIN)
  const alignedTop = align === 'start' ? anchor.top : anchor.top + anchor.height / 2 - box.height / 2
  if (panel.left - TIP_GAP - box.width >= TIP_MARGIN)
    return { left: Math.round(panel.left - TIP_GAP - box.width), top: clampPlacement(alignedTop, TIP_MARGIN, maxTop) }
  const above = anchor.top - TIP_GAP - box.height
  if (above >= TIP_MARGIN && above <= maxTop) return { left: centredLeft, top: Math.round(above) }
  const below = anchor.bottom + TIP_GAP
  if (below >= TIP_MARGIN && below <= maxTop) return { left: centredLeft, top: Math.round(below) }
  return { left: centredLeft, top: clampPlacement(above, TIP_MARGIN, maxTop) }
}

export interface PanelTipProps {
  content: TipContent
  wrapRef: MutableRefObject<HTMLElement | null>
  topRef?: MutableRefObject<HTMLElement | null>
  tipRef: MutableRefObject<HTMLDivElement | null>
  className: string
  shown: boolean
  leftPct: number
  align?: 'center' | 'start'
  id?: string
  children?: ReactNode
  onMouseEnter?: () => void
  onMouseLeave?: () => void
  onPointerDown?: (event: PointerEvent<HTMLDivElement>) => void
}

export function PanelTip(props: PanelTipProps): ReactElement {
  const [placed, setPlaced] = useState<{ left: number; top: number } | null>(null)
  const leftRef = useRef(props.leftPct)
  leftRef.current = props.leftPct
  const shownRef = useRef(props.shown)
  shownRef.current = props.shown
  const alignRef = useRef(props.align)
  alignRef.current = props.align
  const place = useCallback((): void => {
    const wrapEl = props.wrapRef.current
    const tipEl = props.tipRef.current
    /* v8 ignore next 1 */
    if (wrapEl === null || tipEl === null) return
    const wrap = wrapEl.getBoundingClientRect()
    const panelEl = wrapEl.closest('[data-session-panel]')
    const anchor = {
      left: wrap.left + leftRef.current / 100 * wrap.width,
      top: props.topRef?.current?.getBoundingClientRect().top ?? wrap.top,
      width: 0,
      height: wrap.height,
      bottom: wrap.bottom,
    }
    const next = placePanelTip(
      (panelEl ?? wrapEl).getBoundingClientRect(),
      anchor,
      { width: tipEl.offsetWidth, height: tipEl.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
      alignRef.current,
    )
    setPlaced(current => current !== null && current.left === next.left && current.top === next.top ? current : next)
  }, [props.wrapRef, props.topRef, props.tipRef])
  useLayoutEffect(() => {
    if (!props.shown) {
      setPlaced(null)
      return
    }
    place()
  }, [place, props.shown, props.leftPct, props.align])
  useEffect(() => {
    const wrap = props.wrapRef.current
    const tip = props.tipRef.current
    /* v8 ignore next 1 */
    if (wrap === null || tip === null || typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(() => {
      if (shownRef.current) place()
    })
    observer.observe(wrap)
    observer.observe(tip)
    const panel = wrap.closest('[data-session-panel]')
    if (panel !== null) observer.observe(panel)
    return () => { observer.disconnect() }
  }, [place, props.wrapRef, props.tipRef])
  useEffect(() => {
    if (!props.shown) return
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [props.shown, place])
  return createPortal(
    <TipBubble
      content={props.content}
      tipRef={props.tipRef}
      className={`${props.className} lc-tip-fixed`}
      onClass="lc-bar-tip-on"
      shown={props.shown}
      id={props.id}
      onMouseEnter={props.onMouseEnter}
      onMouseLeave={props.onMouseLeave}
      onPointerDown={props.onPointerDown}
      style={placed === null ? { visibility: 'hidden' } : { left: placed.left, top: placed.top }}
    >{props.children}</TipBubble>,
    document.body,
  )
}

export function useTipShift(
  wrapRef: MutableRefObject<HTMLElement | null>,
  tipRef: MutableRefObject<HTMLElement | null>,
  anchor: TipAnchor | null,
): number {
  const [shift, setShift] = useState(0)
  const anchorRef = useRef(anchor)
  anchorRef.current = anchor
  const measure = useCallback((): void => {
    const wrapW = wrapRef.current?.getBoundingClientRect().width ?? 0
    const tipW = tipRef.current?.getBoundingClientRect().width ?? 0
    const current = anchorRef.current
    setShift(prev => {
      if (current === null || wrapW <= 0 || tipW <= 0) return prev === 0 ? prev : 0
      const next = tipShiftOf(current.unit === 'pct' ? current.value / 100 * wrapW : current.value, tipW, wrapW)
      return next === prev ? prev : next
    })
  }, [wrapRef, tipRef])
  const anchorKey = anchor === null ? null : `${anchor.unit}:${anchor.value}`
  const hovering = anchor !== null
  useLayoutEffect(() => {
    measure()
  }, [measure, anchorKey])
  useLayoutEffect(() => {
    const wrap = wrapRef.current
    const tip = tipRef.current
    /* v8 ignore next 1 */
    if (wrap === null || tip === null || typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(measure)
    observer.observe(wrap)
    observer.observe(tip)
    return () => { observer.disconnect() }
  }, [measure, wrapRef, tipRef, hovering])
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

export interface TipBubbleProps {
  content: TipContent
  tipRef: MutableRefObject<HTMLDivElement | null>
  className: string
  onClass: string
  shown: boolean
  style: CSSProperties
  id?: string
  children?: ReactNode
  onMouseEnter?: () => void
  onMouseLeave?: () => void
  onPointerDown?: (event: PointerEvent<HTMLDivElement>) => void
}

function TipHead(props: { head?: string; color?: string; aside?: string }): ReactElement {
  return (
    <b className="lc-bar-tip-head">
      {props.color !== undefined ? <i className="lc-bar-tip-dot" style={{ background: props.color }} /> : null}
      {props.head}{props.aside === undefined ? null : ' '}
      {props.aside !== undefined ? <span className="lc-bar-tip-head-aside">{props.aside}</span> : null}
    </b>
  )
}

function toneClass(tone: TipContent['tone']): string {
  if (tone === 'up') return ' lc-bar-tip-fig-up'
  if (tone === 'down') return ' lc-bar-tip-fig-down'
  return ''
}

export function TipBubble(props: TipBubbleProps): ReactElement {
  const content = props.content
  const layout = content.layout ?? 'plain'
  return (
    <div
      ref={props.tipRef}
      id={props.id}
      className={props.className + (props.shown ? ` ${props.onClass}` : '')}
      role={props.shown ? 'tooltip' : undefined}
      onMouseEnter={props.onMouseEnter}
      onMouseLeave={props.onMouseLeave}
      onPointerDown={props.onPointerDown}
      style={props.style}
    >
      {props.shown
        ? props.children !== undefined
          ? props.children
          : layout === 'delta'
            ? (
              <>
                <span className="lc-bar-tip-delta-head">
                  <TipHead head={content.head} color={content.headColor} aside={content.headAside} />{' '}
                  <span className={`lc-bar-tip-fig${toneClass(content.tone)}`}>{content.figure}</span>
                </span>
                {content.rows !== undefined && content.rows.length > 0
                  ? (
                    <>
                      <span className="lc-bar-tip-divider" aria-hidden="true" />
                      <span className="lc-bar-tip-rows">
                        {content.rows.map((row, index) => (
                          <span key={index} className="lc-bar-tip-row">
                            <i className="lc-bar-tip-dot" style={{ background: row.color }} />
                            <span className="lc-bar-tip-row-label">{row.label}</span>{' '}
                            <span className="lc-bar-tip-row-value">{row.value}</span>
                          </span>
                        ))}
                      </span>
                    </>
                  )
                  : null}
                {content.briefLoading === true && (content.brief === undefined || content.brief.length === 0)
                  ? (
                    <>
                      <span className="lc-bar-tip-divider" aria-hidden="true" />
                      <span className="lc-bar-tip-brief-skeleton animate-pulse" aria-hidden="true" />
                    </>
                  )
                  : content.brief !== undefined && content.brief.length > 0
                    ? (
                      <>
                        <span className="lc-bar-tip-divider" aria-hidden="true" />
                        <span className="lc-bar-tip-brief">
                          {content.brief.map((line, index) => (
                            <span key={index} className={`lc-bar-tip-brief-line${line.wrap === true ? ' lc-bar-tip-brief-line-wrap' : ''}`}>
                              <i className="lc-bar-tip-dot" style={{ background: line.color }} />
                              {line.tag !== undefined ? <b className="lc-bar-tip-brief-tag">{line.tag}</b> : null}
                              <span className="lc-bar-tip-brief-text">{line.text}</span>
                              {line.more !== undefined ? <span className="lc-bar-tip-brief-more">{line.more}</span> : null}
                            </span>
                          ))}
                        </span>
                      </>
                    )
                    : null}
              </>
            )
            : layout === 'stat'
              ? (
                <span className="lc-bar-tip-stat">
                  <span className="lc-bar-tip-stat-head">
                    <TipHead head={content.head} color={content.headColor} aside={content.headAside} />
                    {content.metric !== undefined ? <span className="lc-bar-tip-stat-fig">{content.metric}</span> : null}
                  </span>
                  {content.meta !== undefined ? <span className="lc-bar-tip-stat-sub">{content.meta}</span> : null}
                </span>
              )
              : (
                <>
                  <TipHead head={content.head} color={content.headColor} aside={content.headAside} />{' '}
                  <span className="lc-bar-tip-fig">{content.figure}</span>{' '}
                  {content.note !== undefined ? <span className="lc-bar-tip-note">{content.note}</span> : null}
                </>
              )
        : null}
    </div>
  )
}
