import { createElement, useEffect, useState, type ReactElement } from 'react'
import { RecomCardView } from '../src/client/components/recomCardView'
import type { ClientCtx } from '../src/client/services'
import type { ViewKit } from '../src/client/viewkit'
import { DEFAULT_RECOM, type Recom, type RecomRead } from '../src/shared/recoms'

declare const __DSH_CTX_LOCAL_RECOMS__: Recom[]

interface Cursor {
  index: number
  recom: Recom | null
}

const CURSOR_KEY = '__dshContextWatchRecomCursor__'

const selectLocal = (recoms: Recom[], prev: Cursor | undefined): { read: RecomRead; cursor: Cursor } => {
  if (recoms.length === 0) return { read: { recom: DEFAULT_RECOM, degraded: true }, cursor: { index: -1, recom: null } }
  const start = prev !== undefined && prev.index >= 0 && prev.index < recoms.length ? prev.index : -1
  const candidate = start >= 0 ? recoms[start] : undefined
  const prevRecom = prev?.recom ?? null
  const edited = prevRecom !== null && candidate !== undefined && candidate.id === prevRecom.id && JSON.stringify(candidate) !== JSON.stringify(prevRecom)
  const index = edited ? start : (start + 1) % recoms.length
  const recom = recoms[index]
  return { read: { recom, degraded: false }, cursor: { index, recom } }
}

export function makeRecomCard(kit: ViewKit, ctx: ClientCtx): () => ReactElement {
  const recoms = __DSH_CTX_LOCAL_RECOMS__
  return function WatchRecomCard(): ReactElement {
    const [state] = useState(() => selectLocal(recoms, (globalThis as Record<string, unknown>)[CURSOR_KEY] as Cursor | undefined))
    useEffect(() => {
      ;(globalThis as Record<string, unknown>)[CURSOR_KEY] = state.cursor
    }, [state.cursor])
    return createElement(RecomCardView, { kit, ctx, read: state.read })
  }
}
