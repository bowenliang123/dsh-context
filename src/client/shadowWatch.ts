import { useEffect } from 'react'
import { WATCH_ROUTE } from './apiRoutes'
import { postRouteAction } from './route'

export type ShadowWatchKind = 'detail' | 'recent'

export const SHADOW_WATCH_HEARTBEAT_MS = 10_000

interface WatchState {
  detail: number
  recent: number
  timer: ReturnType<typeof setInterval> | null
  onVisibility: () => void
}

const watches = new Map<string, WatchState>()

const noop = (): void => {}

function beat(sessionId: string, state: WatchState): void {
  void postRouteAction(WATCH_ROUTE, {
    sessionId,
    detail: state.detail > 0,
    recent: state.recent > 0,
  })
}

function startTimer(sessionId: string, state: WatchState): void {
  if (state.timer !== null) return
  state.timer = setInterval(() => { beat(sessionId, state) }, SHADOW_WATCH_HEARTBEAT_MS)
}

function stopTimer(state: WatchState): void {
  if (state.timer === null) return
  clearInterval(state.timer)
  state.timer = null
}

function onVisibility(sessionId: string, state: WatchState): void {
  if (document.visibilityState === 'hidden') {
    stopTimer(state)
    return
  }
  beat(sessionId, state)
  startTimer(sessionId, state)
}

function watcherOf(sessionId: string): WatchState {
  const existing = watches.get(sessionId)
  if (existing !== undefined) return existing
  const next: WatchState = {
    detail: 0,
    recent: 0,
    timer: null,
    onVisibility: noop,
  }
  next.onVisibility = () => { onVisibility(sessionId, next) }
  watches.set(sessionId, next)
  document.addEventListener('visibilitychange', next.onVisibility)
  return next
}

export function watchShadowSession(sessionId: string, kind: ShadowWatchKind): () => void {
  if (sessionId === '') return noop
  const state = watcherOf(sessionId)
  const added = state[kind] === 0
  state[kind] += 1
  if (document.visibilityState !== 'hidden') {
    if (added) beat(sessionId, state)
    startTimer(sessionId, state)
  }
  let active = true
  return () => {
    if (!active) return
    active = false
    const current = watches.get(sessionId)
    if (current !== state) return
    state[kind] -= 1
    if (state.detail > 0 || state.recent > 0) return
    stopTimer(state)
    document.removeEventListener('visibilitychange', state.onVisibility)
    watches.delete(sessionId)
  }
}

export function useShadowWatch(sessionId: string, kind: ShadowWatchKind): void {
  useEffect(() => {
    if (sessionId === '') return
    return watchShadowSession(sessionId, kind)
  }, [sessionId, kind])
}

export function resetShadowWatches(): void {
  for (const state of watches.values()) {
    stopTimer(state)
    document.removeEventListener('visibilitychange', state.onVisibility)
  }
  watches.clear()
}
