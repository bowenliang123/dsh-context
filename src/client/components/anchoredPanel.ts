import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MutableRefObject } from 'react'
import { useDismissOnOutsidePointer } from '@deepseek-ai/dsh-client-ui-primitives'
import { clampPopoverLeft } from './tip'

const GAP = 6
const MARGIN = 8

export const HIDDEN_PANEL: CSSProperties = { left: 0, top: 0, visibility: 'hidden' }

export function useAnchoredPanel(
  open: boolean,
  anchorRef: MutableRefObject<HTMLElement | null>,
  panelRef: MutableRefObject<HTMLElement | null>,
  onClose: () => void,
): CSSProperties | null {
  const [spot, setSpot] = useState<CSSProperties | null>(null)
  const close = useRef(onClose)
  close.current = onClose
  const dismiss = useCallback((): void => { close.current() }, [])
  useDismissOnOutsidePointer(anchorRef, open, dismiss, panelRef)
  useEffect(() => {
    if (!open) return undefined
    const onScroll = (ev: Event): void => {
      const target = ev.target
      if (target instanceof Node && panelRef.current?.contains(target) === true) return
      dismiss()
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', dismiss)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', dismiss)
    }
  }, [open, panelRef, dismiss])
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    const panel = panelRef.current
    if (!open || anchor === null || panel === null) return
    const rect = anchor.getBoundingClientRect()
    const left = clampPopoverLeft(rect.right, panel.offsetWidth, window.innerWidth, MARGIN)
    const below = rect.bottom + GAP
    const top = below + panel.offsetHeight > window.innerHeight - MARGIN
      ? Math.max(MARGIN, rect.top - panel.offsetHeight - GAP)
      : below
    setSpot(current => current !== null && current.left === left && current.top === top ? current : { left, top })
  })
  return open ? spot : null
}
