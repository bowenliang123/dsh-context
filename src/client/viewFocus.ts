import {useEffect, useState} from 'react'
import {CONTEXT_VIEW_ID, openSessionVia, persistedCurrentSessionId, seedConversationViewVia} from './dshFaces'
import {registerRetentionCleanup, trimRetentionMap} from './retention'
import {asRecord, type ClientCtx} from './services'
import {SIDEBAR_CONTEXT_KIND} from './sidebar'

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
  pendingFocus.set(sessionId, {seq, mode, ...options})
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

export type ContextViewTarget = 'current' | 'timeline' | 'tools' | 'commands' | 'skills' | {cat: string}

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
  cancelSessionContextViewSchedule()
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

const VIEW_TAB_POLL_MS = 50
const VIEW_TAB_MAX_TICKS = 40
const VIEW_SIDEBAR_SELECTOR = '[hidden], aside, [data-sidebar-right-session], [data-dockkit-tab], [data-dockkit-float]'

let pendingSessionViewTimer: ReturnType<typeof setTimeout> | undefined

export function cancelSessionContextViewSchedule(): void {
  if (pendingSessionViewTimer !== undefined) {
    clearTimeout(pendingSessionViewTimer)
    pendingSessionViewTimer = undefined
  }
}

function mainSessionTabList(id: string): HTMLDivElement | null {
  for (const body of document.querySelectorAll<HTMLElement>('[data-conversation-content][data-conversation-session]')) {
    if (body.getAttribute('data-conversation-session') !== id || body.getAttribute('data-conversation-variant') === 'embedded' || body.closest(VIEW_SIDEBAR_SELECTOR) !== null) continue
    const panel = body.closest<HTMLElement>('[data-phase]')
    if (panel === null) continue
    for (const list of panel.querySelectorAll<HTMLDivElement>('[data-conversation-tabs]')) {
      if (list.closest(VIEW_SIDEBAR_SELECTOR) === null) return list
    }
  }
  return null
}

function selectedTabText(list: HTMLElement): string | undefined {
  for (const tab of list.querySelectorAll<HTMLButtonElement>('button[role="tab"]')) {
    if (tab.getAttribute('aria-selected') === 'true') return tab.textContent.trim()
  }
  return undefined
}

export function openSessionInContextTab(ctx: ClientCtx, id: string, label: string): void {
  seedConversationViewVia(id, CONTEXT_VIEW_ID)
  openSessionVia(ctx, id)
  cancelSessionContextViewSchedule()
  const initialId = persistedCurrentSessionId()
  let seenTarget = false
  let baselineView: string | undefined
  let ticks = 0
  const attempt = (): void => {
    pendingSessionViewTimer = undefined
    ticks++
    const current = persistedCurrentSessionId()
    const list = current === id || current === undefined ? mainSessionTabList(id) : null
    if (current === id || (current === undefined && list !== null)) {
      seenTarget = true
      if (list !== null) {
        const nowSelected = selectedTabText(list)
        if (baselineView !== undefined && nowSelected !== baselineView) return
        baselineView = nowSelected
        for (const tab of list.querySelectorAll<HTMLButtonElement>('button[role="tab"]')) {
          if (tab.textContent.trim() !== label) continue
          if (tab.getAttribute('aria-selected') !== 'true') tab.click()
          return
        }
      }
    } else if (seenTarget || current !== initialId) {
      return
    }
    if (ticks >= VIEW_TAB_MAX_TICKS) {
      if (persistedCurrentSessionId() === id || list !== null) openContextSidebar(ctx)
      return
    }
    pendingSessionViewTimer = setTimeout(attempt, VIEW_TAB_POLL_MS)
  }
  pendingSessionViewTimer = setTimeout(attempt, 0)
}

export function openFleetView(ctx: ClientCtx, label: string): boolean {
  return activateViewTab(label) || openContextSidebar(ctx)
}
