import { useEffect, useState, type ReactElement } from 'react'
import { DEFAULT_RECOM, recomsOfPayload, type Recom, type RecomRead, type RecomsRead, type RecomText } from '../../shared/recoms'
import { RECOM_ROUTE } from '../apiRoutes'
import type { ClientCtx } from '../services'
import type { ViewKit } from '../viewkit'
import { RecomCardView } from './recomCardView'

const UNCACHED_STATE: RecomRead = { recom: DEFAULT_RECOM, degraded: false }

const textKeyOf = (value: RecomText): string => `${value.en}\u0000${value.zh}`

const shapeOf = (value: RecomRead): string =>
  [
    value.degraded ? '1' : '0',
    value.recom.id,
    value.recom.name,
    value.recom.url,
    value.recom.icon,
    textKeyOf(value.recom.slogan),
    textKeyOf(value.recom.promotion),
    textKeyOf(value.recom.tooltip),
  ].join('\u0001')

const RECOM_TTL_MS = 5 * 60_000

let latest: RecomRead | null = null
let latestAt = 0
let pool: Recom[] | null = null
let inFlight: Promise<RecomRead> | null = null

export function resetRecomCache(): void {
  latest = null
  latestAt = 0
  pool = null
  inFlight = null
}

function nextCachedState(): RecomRead | null {
  if (pool === null) return null
  const index = pool.findIndex(item => item.id === latest?.recom.id)
  return { recom: pool[(index + 1) % pool.length], degraded: false }
}

async function requestRecoms(): Promise<RecomsRead | null> {
  try {
    const response = await fetch(RECOM_ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    if (!response.ok) return null
    const payload = (await response.json()) as { value?: unknown; degraded?: unknown } | null
    const recoms = recomsOfPayload(payload?.value)
    return recoms.length === 0 ? null : { recoms, degraded: payload?.degraded === true }
  } catch {
    return null
  }
}

function loadRecom(): Promise<RecomRead> {
  if (inFlight !== null) return inFlight
  const request = requestRecoms().then(next => {
    const read: RecomsRead = next ?? { recoms: [DEFAULT_RECOM], degraded: true }
    pool = read.degraded ? null : read.recoms
    const recom = read.recoms[Math.floor(Math.random() * read.recoms.length)]
    latest = { recom, degraded: read.degraded }
    latestAt = Date.now()
    return latest
  })
  const tracked = request.finally(() => {
    if (inFlight === tracked) inFlight = null
  })
  inFlight = tracked
  return tracked
}

function initialState(): RecomRead {
  return nextCachedState() ?? latest ?? UNCACHED_STATE
}

export function makeRecomCard(kit: ViewKit, ctx: ClientCtx): () => ReactElement {
  return function RecomCard(): ReactElement {
    const [state, setState] = useState<RecomRead>(initialState)
    useEffect(() => {
      const cached = latest
      latest = state
      if (pool !== null && !state.degraded && Date.now() - latestAt < RECOM_TTL_MS) return
      let active = true
      void loadRecom().then(next => {
        if (!active) return
        if (shapeOf(cached ?? UNCACHED_STATE) !== shapeOf(next)) setState(next)
      })
      return () => {
        active = false
      }
    }, [])
    return <RecomCardView kit={kit} ctx={ctx} read={state} />
  }
}
