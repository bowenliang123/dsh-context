import { useEffect, useState } from 'react'
import { registerRetentionCleanup, trimRetentionMap } from './retention'
import { asRecord, type ClientCtx } from './services'
import { SIDEBAR_CONTEXT_KIND } from './sidebar'

export type ContextFocusMode = 'step' | 'turn'

export interface ContextFocusOptions {
  readonly timelineMode?: 'total' | 'delta'
  readonly overview?: boolean
}

export interface ContextFocusRequest {
  readonly seq: number
  readonly mode: ContextFocusMode
  readonly timelineMode?: 'total' | 'delta'
  readonly overview?: boolean
}

const pendingFocus = new Map<string, ContextFocusRequest>()

const focusListeners = new Set<() => void>()

export function requestContextFocus(sessionId: string, seq: number, mode: ContextFocusMode = 'turn', options: ContextFocusOptions = {}): void {
  pendingFocus.set(sessionId, { seq, mode, ...options })
  trimRetentionMap(pendingFocus, 'pendingFocus')
  for (const listener of focusListeners) listener()
}

export function subscribeContextFocus(listener: () => void): () => void {
  focusListeners.add(listener)
  return () => {
    focusListeners.delete(listener)
  }
}

export function takeContextFocusRequest(sessionId: string): ContextFocusRequest | null {
  const request = pendingFocus.get(sessionId)
  if (request === undefined) return null
  pendingFocus.delete(sessionId)
  return request
}

export function takeContextFocus(sessionId: string): number | null {
  return takeContextFocusRequest(sessionId)?.seq ?? null
}

export type ContextViewTarget = 'current' | 'timeline' | 'tools' | 'commands' | 'skills' | { cat: string }

const pendingView = new Map<string, ContextViewTarget>()

const viewListeners = new Set<() => void>()

export function requestContextView(sessionId: string, target: ContextViewTarget): void {
  pendingView.set(sessionId, target)
  trimRetentionMap(pendingView, 'pendingView')
  for (const listener of viewListeners) listener()
}

export function subscribeContextView(listener: () => void): () => void {
  viewListeners.add(listener)
  return () => {
    viewListeners.delete(listener)
  }
}

export function takeContextViewRequest(sessionId: string): ContextViewTarget | null {
  const target = pendingView.get(sessionId)
  if (target === undefined) return null
  pendingView.delete(sessionId)
  return target
}

const memberFocus = new Map<string, string>()

const memberListeners = new Set<() => void>()

export function requestFleetMemberFocus(sessionId: string, memberId: string): void {
  memberFocus.set(sessionId, memberId)
  trimRetentionMap(memberFocus, 'memberFocus')
  for (const listener of memberListeners) listener()
}

export function currentFleetMemberFocus(sessionId: string): string | null {
  return memberFocus.get(sessionId) ?? null
}

function subscribeFleetMemberFocus(listener: () => void): () => void {
  memberListeners.add(listener)
  return () => {
    memberListeners.delete(listener)
  }
}

export function useFleetMemberFocus(sessionId: string | undefined): string | null {
  const [id, setId] = useState<string | null>(null)
  useEffect(() => {
    if (sessionId === undefined || sessionId === '') return
    const sync = (): void => {
      setId(currentFleetMemberFocus(sessionId))
    }
    sync()
    return subscribeFleetMemberFocus(sync)
  }, [sessionId])
  return id
}

registerRetentionCleanup(() => {
  pendingFocus.clear()
  pendingView.clear()
  memberFocus.clear()
  focusListeners.clear()
  viewListeners.clear()
  memberListeners.clear()
})

export function openContextSidebar(ctx: ClientCtx): boolean {
  try {
    const face = asRecord(ctx.get('sidebarRight'))
    if (face === null || typeof face.openTab !== 'function') return false
    ;(face.openTab as (kind: string) => void).call(face, SIDEBAR_CONTEXT_KIND)
    return true
  } catch {
    return false
  }
}

export function activateViewTab(label: string): boolean {
  const tabs = document.querySelectorAll<HTMLButtonElement>('button[role="tab"]')
  for (const tab of tabs) {
    if (tab.textContent.trim() !== label) continue
    if (tab.getAttribute('aria-selected') !== 'true') tab.click()
    return true
  }
  return false
}

export function openFleetView(ctx: ClientCtx, label: string): boolean {
  return activateViewTab(label) || openContextSidebar(ctx)
}
