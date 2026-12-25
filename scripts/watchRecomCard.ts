import { createElement, type ReactElement } from 'react'
import { RecomCardView } from '../src/client/components/recomCardView'
import type { ClientCtx } from '../src/client/services'
import type { ViewKit } from '../src/client/viewkit'
import { DEFAULT_RECOM, type Recom, type RecomRead } from '../src/shared/recoms'

declare const __DSH_CTX_LOCAL_RECOMS__: Recom[]

export function makeRecomCard(kit: ViewKit, ctx: ClientCtx): () => ReactElement {
  const recoms = __DSH_CTX_LOCAL_RECOMS__
  const read: RecomRead = { recom: recoms.at(0) ?? DEFAULT_RECOM, degraded: recoms.length === 0 }
  return function WatchRecomCard(): ReactElement {
    return createElement(RecomCardView, { kit, ctx, read })
  }
}
