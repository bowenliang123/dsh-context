import { useEffect, useRef } from 'react'
import { subscribeContextView, takeContextViewRequest, type ContextViewTarget } from '../viewFocus'

export function useContextViewRelay(
  sessionId: string | undefined,
  onTarget: (target: ContextViewTarget) => void,
): void {
  const latest = useRef(onTarget)
  latest.current = onTarget
  useEffect(() => {
    if (typeof sessionId !== 'string' || sessionId === '') return undefined
    const take = (): void => {
      const target = takeContextViewRequest(sessionId)
      if (target !== null) latest.current(target)
    }
    take()
    return subscribeContextView(take)
  }, [sessionId])
}
