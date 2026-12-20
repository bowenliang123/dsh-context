import type { Context } from '@deepseek-ai/cordis'
import type { BackfillHandle } from './backfill'
import { cachedFaceOf, type ListRecordLike, type SessionQueryFace, type SnapshotProjectionsFace } from './faces'
import { corpusRevisionOf, revisionOf, type HostSession } from './overviewCorpus'
import { identityKey, type OverviewCache } from './overviewCache'
import { withCost, type CostSource } from './cost'
import { asRecord } from './record'
import { failure, mountPostRoute, readBody, reply } from './postRoute'

export const SNAPSHOT_ROUTE = '/api/dsh-context/snapshot'

export const SNAPSHOT_IDS_MAX = 256

const SNAPSHOT_KEYS = new Set<string>(['contextTimeline', 'contextActivity'])

function compactCountsOf(value: unknown): Record<string, number> | undefined {
  const counts = asRecord(value)
  if (counts === null) return undefined
  const compact: Record<string, number> = {}
  for (const field of ['turns', 'steps'] as const) {
    const count = counts[field]
    if (typeof count === 'number' && Number.isFinite(count) && count >= 0) compact[field] = count
  }
  return Object.keys(compact).length > 0 ? compact : undefined
}

const COMPACT_TIMING_FIELDS = [
  'wallMs', 'ttftMs', 'genMs', 'calls', 'toolsMs', 'toolCalls',
  'reasoningMs', 'reasoningBlocks', 'textMs', 'textBlocks', 'toolArgMs', 'toolArgBlocks',
  'toolBusyMs', 'idleMs', 'speedTokens', 'speedMs',
] as const

function compactTimingOf(value: unknown): Record<string, unknown> | undefined {
  const timing = asRecord(value)
  if (timing === null) return undefined
  const compact: Record<string, unknown> = {}
  for (const field of COMPACT_TIMING_FIELDS) {
    const figure = timing[field]
    if (typeof figure === 'number' && Number.isFinite(figure)) compact[field] = figure
  }
  if (Object.keys(compact).length === 0) return undefined
  compact.tools = {}
  return compact
}

function compactTimelineOf(value: unknown): Record<string, unknown> | undefined {
  const view = asRecord(value)
  if (view === null) return undefined
  const compact: Record<string, unknown> = { ok: view.ok === undefined ? true : view.ok }
  const current = asRecord(view.current)
  if (current !== null) compact.current = current
  if (typeof view.contextWindow === 'number' && Number.isFinite(view.contextWindow)) compact.contextWindow = view.contextWindow
  const counts = compactCountsOf(view.counts)
  if (counts !== undefined) compact.counts = counts
  const cost = asRecord(view.cost)
  if (cost !== null) compact.cost = cost
  const timing = compactTimingOf(view.timing)
  if (timing !== undefined) compact.timing = timing
  if (typeof view.lastUser === 'string' && view.lastUser !== '') compact.lastUser = view.lastUser
  for (const field of ['generatedReasoning', 'generatedAnswerTokens', 'generatedCallTokens'] as const) {
    const figure = view[field]
    if (typeof figure === 'number' && Number.isFinite(figure)) compact[field] = figure
  }
  const costRead = asRecord(view.costRead)
  if (costRead !== null) {
    const usd = typeof costRead.usd === 'number' && Number.isFinite(costRead.usd) ? costRead.usd : null
    compact.costRead = { usd, ready: costRead.ready === true }
  }
  return compact
}

function wantedIdsOf(body: Record<string, unknown>): Set<string> | null | undefined {
  const ids = body.ids
  if (!Array.isArray(ids)) return undefined
  const wanted = new Set<string>()
  for (const id of ids) {
    if (typeof id === 'string' && id !== '') wanted.add(id)
    if (wanted.size > SNAPSHOT_IDS_MAX) return null
  }
  return wanted.size > 0 ? wanted : undefined
}

export function watchSnapshotRoute(
  ctx: Context,
  backfill?: BackfillHandle,
  ownCache?: OverviewCache,
  cost?: CostSource,
): void {
  let servedRequests: { revision: string; keys: Set<string> } | null = null
  mountPostRoute({
    ctx,
    deps: ['connection', 'sessionQuery', 'sessions', 'sessionProjectionCache', 'sessionProjections'],
    path: SNAPSHOT_ROUTE,
    label: 'dsh-context: snapshot route',
    handler: (c) => {
      const query = c.get('sessionQuery') as SessionQueryFace
      const cache = cachedFaceOf(c.get('sessionProjectionCache'), c.get('sessionProjections'))
      const projections = c.get('sessionProjections') as SnapshotProjectionsFace
      const sessions = c.get('sessions') as { get(id: string): unknown }
      const listSessions = query.listSessions.bind(query)
      const snapshotOf = projections.snapshot.bind(projections)
      const cachedOf = cache === undefined ? undefined : cache.cachedSnapshot.bind(cache)
      const getSession = sessions.get.bind(sessions)
      const persistence = asRecord(c.get('sessionPersistence'))
      const statOf = persistence !== null && typeof persistence.stat === 'function'
        ? (persistence.stat as (id: string) => Promise<unknown>).bind(persistence)
        : undefined

      return async (request: Request): Promise<Response> => {
        const read = await readBody(request)
        if (!read.ok) return read.response
        const body = read.body !== null && typeof read.body === 'object' && !Array.isArray(read.body)
          ? read.body as Record<string, unknown>
          : undefined
        const wanted = body === undefined ? undefined : wantedIdsOf(body)
        if (wanted === null) {
          return failure('dsh-context/bad-request', `at most ${String(SNAPSHOT_IDS_MAX)} ids per request`)
        }
        const requestedRevision = typeof body?.revision === 'string' && body.revision !== '' ? body.revision : undefined
        const servedKey = wanted === undefined ? 'all' : [...wanted].sort().join('\u0000')
        try {
          const records = await listSessions()
          if (!Array.isArray(records)) return reply({ ok: true, value: {} })
          const candidates = new Set<string>()
          for (const record of records as (ListRecordLike | null)[]) {
            const id = asRecord(record?.header)?.id
            if (typeof id === 'string' && id !== '' && (wanted === undefined || wanted.has(id))) candidates.add(id)
          }
          let materialized = new Map<string, HostSession>()
          let stale = new Set<string>()
          let sourceKey = ''
          if (ownCache !== undefined && candidates.size > 0) {
            try {
              const loaded = await ownCache.load(candidates, undefined, statOf === undefined ? undefined : { stat: statOf })
              materialized = loaded.sessions
              stale = loaded.rebuild
              const sources = [...loaded.identities].map(([id, identity]) => `${id}\u0000${identityKey(identity)}`)
              sources.sort()
              sourceKey = revisionOf([...sources, ...[...stale].sort().map(id => `R${id}`)])
            } catch {}
          }
          const baseRevision = corpusRevisionOf(records, getSession, backfill?.version() ?? 0)
          const pricingKey = cost === undefined ? '' : cost.ready() ? `ready${cost.version?.() ?? 0}` : 'cold'
          const revision = revisionOf([baseRevision, sourceKey, pricingKey])
          if (requestedRevision !== undefined && requestedRevision === revision
            && servedRequests?.revision === revision && servedRequests.keys.has(servedKey)) {
            return reply({ ok: true, value: {}, revision, unchanged: true })
          }
          const values: Record<string, Record<string, unknown>> = {}
          for (const record of records as (ListRecordLike | null)[]) {
            const header = asRecord(record?.header)
            const id = typeof header?.id === 'string' ? header.id : undefined
            if (id === undefined || (wanted !== undefined && !wanted.has(id))) continue
            let served: Record<string, unknown> | null = null
            try {
              const session = getSession(id)
              if (session !== undefined) {
                served = asRecord(snapshotOf(session, SNAPSHOT_KEYS)?.values)
              } else {
                const materialization = materialized.get(id)?.materialization
                if (materialization !== undefined) {
                  const timeline = asRecord(materialization.values.contextTimeline)
                  served = { ...materialization.values, ...(timeline === null ? {} : { contextTimeline: withCost(cost, timeline) }) }
                } else if (!stale.has(id) && cachedOf !== undefined) {
                  served = asRecord(cachedOf(header, SNAPSHOT_KEYS)?.values)
                }
              }
            } catch {
              continue
            }
            if (served === null) continue
            const picked: Record<string, unknown> = {}
            const compact = compactTimelineOf(served.contextTimeline)
            if (compact !== undefined) picked.contextTimeline = compact
            if (served.contextActivity !== undefined) picked.contextActivity = served.contextActivity
            if (Object.keys(picked).length > 0) values[id] = picked
          }
          servedRequests = { revision, keys: new Set([servedKey]) }
          return reply({ ok: true, value: values, revision })
        } catch (err) {
          return failure('gateway/internal', err instanceof Error ? err.message : String(err))
        }
      }
    },
  })
}
