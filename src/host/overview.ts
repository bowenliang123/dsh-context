import type { Context } from '@deepseek-ai/cordis'
import { DAY_KEY_RE, dayKeyOf } from '../shared/days'
import type {
  BackfillCoverage,
  OverviewCoverage,
  OverviewPage,
  OverviewPart,
  OverviewPick,
  OverviewRange,
  OverviewScope,
  OverviewSort,
  OverviewTallyField,
  OverviewValue,
} from '../shared/types'
import type { BackfillHandle } from './backfill'
import { optionalNumOf } from './overviewDecode'
import type { CostSource } from './cost'
import { cachedFaceOf, type SessionQueryFace, type SnapshotProjectionsFace } from './faces'
import { createOverviewCache, identityKey, type CachedSession, type DurableIdentity, type OverviewCache } from './overviewCache'
import {
  buildRows,
  revisionOf,
  scanEntriesOf,
  signaturesOf,
  workspaceOf,
  type HostRow,
  type HostSession,
  type RowFeed,
  type WorkspaceState,
} from './overviewCorpus'
import {
  daysOf,
  groupCountsOf,
  matches,
  pageOf,
  pageRowOf,
  projectStatsOf,
  sortOf,
  summaryOf,
  tallyStatsOf,
  windowOf,
  type Filters,
} from './overviewAggregate'
import { makeScanWindow, type ScanResult } from './overviewScan'
import { asRecord } from './record'
import { failure, mountPostRoute, readBody, reply } from './postRoute'

export const OVERVIEW_ROUTE = '/api/dsh-context/overview'

const MAX_QUERY_CHARS = 500

const MAX_REVISION_CHARS = 200

const SCAN_TTL_MS = 5_000

const IDLE_MS = 20_000

const INLINE_CAPTURE_MAX = 128

const CAPTURE_DELAY_MS = 500

const CAPTURE_BACKFILL_POLL_MS = 1_000

const CAPTURE_MAX_WAIT_MS = 60_000

const SERVED_KEYS_MAX = 128

const PARTS = new Set<OverviewPart>(['summary', 'days', 'page', 'tally', 'projects'])

const COVERAGES = new Set<OverviewCoverage>(['all', 'active', 'archived'])

const SORTS = new Set<OverviewSort>(['recent', 'tokens', 'context'])

const TALLY_FIELDS = new Set<OverviewTallyField>(['skills', 'tools', 'cmds'])

const RANGES = new Set<string>(['today', '7d', '30d'])

interface FeedState extends RowFeed {
  served: Map<string, string>
  rowsRevision: string
}

function rangeOf(value: unknown): OverviewRange {
  if (typeof value === 'string' && RANGES.has(value)) return value as OverviewRange
  const data = asRecord(value)
  if (data !== null) {
    const start = optionalNumOf(data.start)
    const end = optionalNumOf(data.end)
    if (start !== undefined && end !== undefined) return { start, end }
  }
  return '30d'
}

type ParsedScope = OverviewScope & { range: OverviewRange }

function scopeOf(value: unknown): ParsedScope {
  const data = asRecord(value)
  const range = rangeOf(data?.range)
  if (data === null) return { range }
  const coverage = typeof data.coverage === 'string' && COVERAGES.has(data.coverage as OverviewCoverage)
    ? data.coverage as OverviewCoverage
    : undefined
  const day = typeof data.day === 'string' && data.day !== '' ? data.day : undefined
  const group = typeof data.group === 'string' && data.group !== '' ? data.group : undefined
  const query = typeof data.query === 'string' && data.query !== '' ? data.query.slice(0, MAX_QUERY_CHARS) : undefined
  const rawCalendar = asRecord(data.calendar)
  const calendar = rawCalendar !== null && typeof rawCalendar.from === 'string' && DAY_KEY_RE.test(rawCalendar.from)
    && typeof rawCalendar.to === 'string' && DAY_KEY_RE.test(rawCalendar.to)
    ? { from: rawCalendar.from, to: rawCalendar.to }
    : undefined
  return {
    range,
    ...(calendar === undefined ? {} : { calendar }),
    ...(coverage === undefined ? {} : { coverage }),
    ...(day === undefined ? {} : { day }),
    ...(group === undefined ? {} : { group }),
    ...(query === undefined ? {} : { query }),
  }
}

function pickOf(value: unknown): OverviewPick | null {
  const data = asRecord(value)
  if (data === null) return null
  if (typeof data.field !== 'string' || !TALLY_FIELDS.has(data.field as OverviewTallyField)) return null
  if (typeof data.name !== 'string' || data.name === '') return null
  return { field: data.field as OverviewTallyField, name: data.name }
}

interface ParsedRequest {
  part: OverviewPart
  revision?: string
  scope: ParsedScope
  sort: OverviewSort
  page: number
  tally: OverviewTallyField
  pick: OverviewPick | null
}

function requestOf(body: unknown): ParsedRequest | null {
  const data = asRecord(body)
  if (data === null) return null
  if (typeof data.part !== 'string' || !PARTS.has(data.part as OverviewPart)) return null
  const revision = typeof data.revision === 'string' && data.revision !== '' && data.revision.length <= MAX_REVISION_CHARS
    ? data.revision
    : undefined
  const sort = typeof data.sort === 'string' && SORTS.has(data.sort as OverviewSort) ? data.sort as OverviewSort : 'recent'
  const pageValue = optionalNumOf(data.page)
  const tally = typeof data.tally === 'string' && TALLY_FIELDS.has(data.tally as OverviewTallyField)
    ? data.tally as OverviewTallyField
    : 'skills'
  return {
    part: data.part as OverviewPart,
    ...(revision === undefined ? {} : { revision }),
    scope: scopeOf(data.scope),
    sort,
    page: pageValue === undefined ? 0 : Math.max(0, Math.floor(pageValue)),
    tally,
    pick: pickOf(data.pick),
  }
}

function filtersOf(parsed: ParsedRequest, now: number): Filters {
  const scope = parsed.scope
  const day = scope.day ?? null
  return {
    window: windowOf(scope.range, day, now, scope.calendar),
    day,
    coverage: scope.coverage ?? 'all',
    group: scope.group ?? null,
    query: (scope.query ?? '').trim().toLowerCase(),
    pick: parsed.pick,
  }
}

interface FeedView {
  allRows: HostRow[]
  rows: HostRow[]
  scoped: HostRow[]
  workspace: WorkspaceState
  coverage: BackfillCoverage
  filters: Filters
  now: number
}

function redBoxFiltersOf(filters: Filters): Filters {
  return { ...filters, coverage: 'all', group: null, query: '', pick: null }
}

function valueOf(parsed: ParsedRequest, revision: string, cost: CostSource, data: FeedView): OverviewValue {
  const pricingReady = cost.ready()
  if (parsed.part === 'summary') {
    const redFilters = redBoxFiltersOf(data.filters)
    return {
      revision,
      pricingReady,
      summary: summaryOf(data.allRows, data.allRows.filter(row => matches(row, redFilters)), redFilters, cost, data.coverage, data.now),
    }
  }
  if (parsed.part === 'days') {
    return { revision, pricingReady, days: daysOf(data.allRows, cost), today: dayKeyOf(data.now) }
  }
  if (parsed.part === 'tally') {
    return { revision, pricingReady, tally: { field: parsed.tally, stats: tallyStatsOf(data.allRows, parsed.tally) } }
  }
  if (parsed.part === 'projects') {
    return { revision, pricingReady, projects: projectStatsOf(data.allRows) }
  }
  const sorted = sortOf(data.rows, parsed.sort)
  const paged = pageOf(sorted, parsed.page)
  const page: OverviewPage = {
    items: paged.items.map(row => pageRowOf(row, cost)),
    index: paged.index,
    count: paged.count,
    total: sorted.length,
    scopeTotal: data.scoped.length,
    groups: groupCountsOf(data.scoped, data.workspace),
  }
  return { revision, pricingReady, page }
}

export interface OverviewRouteOptions {
  scanTtlMs?: number
  servedKeysMax?: number
  idleMs?: number
  captureDelayMs?: number
  capturePollMs?: number
  yieldEvery?: number
  yieldTo?: () => Promise<void>
  buildRows?: typeof buildRows
  cache?: OverviewCache
  cachePath?: string
}

export interface OverviewHandle {
  (): Promise<void>
  warm(): Promise<void>
}

export function watchOverviewRoute(
  ctx: Context,
  cost: CostSource,
  backfill: BackfillHandle,
  options: OverviewRouteOptions = {},
): OverviewHandle {
  const scanTtlMs = options.scanTtlMs ?? SCAN_TTL_MS
  const servedKeysMax = options.servedKeysMax ?? SERVED_KEYS_MAX
  const idleMs = options.idleMs ?? IDLE_MS
  const captureDelayMs = options.captureDelayMs ?? CAPTURE_DELAY_MS
  const capturePollMs = options.capturePollMs ?? CAPTURE_BACKFILL_POLL_MS
  const feed: FeedState = { revision: '', sessions: new Map(), rows: null, served: new Map(), rowsRevision: '' }
  const scanWindow = makeScanWindow(scanTtlMs)
  ctx.on('session/created', () => { scanWindow.reset() })
  ctx.on('session/disposed', () => { scanWindow.reset() })
  let materializeTail: Promise<void> = Promise.resolve()
  let identities = new Map<string, DurableIdentity | null>()
  let identitiesReady = false
  let sessionsReady = false
  let warm: Map<string, HostSession> | null = null
  let foldEpoch = 0
  let foldMarker = 0
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let activeBuilds = 0
  let disposed = false
  let disposePromise: Promise<void> | null = null
  let cache: OverviewCache | null = options.cache ?? null
  let warmHandler: (() => Promise<void>) | null = null
  const cacheOf = (): OverviewCache => {
    cache ??= createOverviewCache(options.cachePath === undefined ? {} : { path: options.cachePath })
    return cache
  }
  const releaseFeed = (): void => {
    if (cache !== null) void cache.flush()
    feed.sessions = new Map()
    feed.rows = null
    warm = null
    sessionsReady = false
    scanWindow.reset()
  }
  const clearIdle = (): void => {
    if (idleTimer !== null) clearTimeout(idleTimer)
    idleTimer = null
  }
  const resetIdle = (): void => {
    clearIdle()
    if (disposed || idleMs <= 0) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      releaseFeed()
    }, idleMs)
    ;(idleTimer as { unref?: () => void }).unref?.()
  }
  const runMaterialize = async <T>(task: () => Promise<T>): Promise<T> => {
    clearIdle()
    activeBuilds++
    try {
      return await task()
    } finally {
      activeBuilds--
      if (activeBuilds === 0) resetIdle()
    }
  }
  const dispose = (): Promise<void> => {
    if (disposePromise !== null) return disposePromise
    disposed = true
    warmHandler = null
    clearIdle()
    disposePromise = (async () => {
      if (cache !== null) await cache.dispose()
    })()
    return disposePromise
  }
  const withMaterializeLock = <T>(task: () => Promise<T>): Promise<T> => {
    const run = materializeTail.then(task, task)
    materializeTail = run.then(() => {}, () => {})
    return run
  }
  ctx.effect(() => dispose)
  mountPostRoute({
    ctx,
    deps: ['connection', 'sessionQuery', 'sessions', 'sessionProjectionCache', 'sessionProjections'],
    path: OVERVIEW_ROUTE,
    label: 'dsh-context: overview route',
    handler: (c) => {
      const query = c.get('sessionQuery') as SessionQueryFace
      const cacheFace = cachedFaceOf(c.get('sessionProjectionCache'), c.get('sessionProjections'))
      const projections = c.get('sessionProjections') as SnapshotProjectionsFace
      const sessions = c.get('sessions') as { get?(id: string): unknown }
      const listSessions = query.listSessions.bind(query)
      const getSession = typeof sessions.get === 'function' ? sessions.get.bind(sessions) : undefined
      const statOf = (): ((id: string) => Promise<unknown>) | undefined => {
        const persistence = asRecord(c.get('sessionPersistence'))
        if (persistence === null || typeof persistence.stat !== 'function') return undefined
        return (persistence.stat as (id: string) => Promise<unknown>).bind(persistence)
      }
      const awaitScan = (): Promise<ScanResult> => scanWindow.read(async () => {
        const listed: unknown = await listSessions()
        const entries = scanEntriesOf(listed, getSession)
        const coldIds = new Set<string>()
        for (const entry of entries) {
          if (!entry.live) coldIds.add(entry.id)
        }
        return { entries, coldIds, identitiesSynced: false }
      }, () => backfill.version())

      const syncIdentities = async (
        coldIds: ReadonlySet<string>,
        refresh: boolean,
        persistentStat: (id: string) => Promise<unknown>,
      ): Promise<Set<string>> => {
        const dirty = new Set<string>()
        if (!identitiesReady) {
          const loaded = await cacheOf().load(coldIds, undefined, { stat: persistentStat })
          identities = loaded.identities
          identitiesReady = true
          warm = loaded.sessions
          for (const id of loaded.rebuild) dirty.add(id)
        } else if (refresh) {
          const refreshed = await cacheOf().refresh(coldIds, identities, { stat: persistentStat })
          const next = new Map<string, DurableIdentity | null>()
          for (const id of coldIds) {
            const known = refreshed.identities.get(id)
            if (known !== undefined) next.set(id, known)
            else if (identities.has(id)) next.set(id, identities.get(id) ?? null)
          }
          identities = next
          for (const id of refreshed.changed) dirty.add(id)
        }
        const missing: string[] = []
        for (const id of coldIds) {
          if (!identities.has(id)) missing.push(id)
        }
        if (missing.length > 0) {
          if (missing.length <= INLINE_CAPTURE_MAX) {
            const captured = await cacheOf().capture(missing, { stat: persistentStat })
            for (const id of missing) {
              identities.set(id, captured.get(id) ?? null)
              dirty.add(id)
            }
          } else {
            for (const id of missing) {
              identities.set(id, null)
              dirty.add(id)
            }
            captureInBackground(missing, coldIds, persistentStat)
          }
        }
        return dirty
      }

      const loadColdSessions = async (coldIds: ReadonlySet<string>): Promise<Map<string, HostSession>> => {
        if (warm !== null) {
          const pending = warm
          warm = null
          return pending
        }
        if (!identitiesReady) return new Map()
        const loaded = await cacheOf().load(coldIds, identities)
        return loaded.sessions
      }

      const saveCache = async (
        coldIds: ReadonlySet<string>,
        prune = true,
        changedIds: ReadonlySet<string> = coldIds,
      ): Promise<boolean> => {
        const records: CachedSession[] = []
        for (const id of changedIds) {
          const session = feed.sessions.get(id)
          if (session === undefined) continue
          records.push({ session, identity: identities.get(id) ?? null })
        }
        if (records.length === 0 && !prune) return true
        return await cacheOf().save(records, prune ? coldIds : undefined)
      }

      let captureInflight = false
      const captureInBackground = (
        ids: readonly string[],
        coldIds: ReadonlySet<string>,
        persistentStat: (id: string) => Promise<unknown>,
      ): void => {
        /* v8 ignore next 1 */
        if (captureInflight) return
        captureInflight = true
        const runCapture = (): void => {
          void (async () => {
            try {
              const captured = await cacheOf().capture(ids, { stat: persistentStat })
              for (const id of ids) identities.set(id, captured.get(id) ?? null)
              if (!await saveCache(coldIds, false)) backfill.request()
            } catch {
            } finally {
              captureInflight = false
            }
          })()
        }
        const startedAt = Date.now()
        const waitForBackfill = (): void => {
          const coverage = backfill.coverage()
          if (disposed) return
          // oxlint-disable-next-line sonarjs/no-collapsible-if -- v8 ignore directive must stay between the two ifs
          if (coverage.running || !coverage.complete) {
            /* v8 ignore next 1 */
            if (Date.now() - startedAt < CAPTURE_MAX_WAIT_MS) {
              const timer = setTimeout(waitForBackfill, capturePollMs)
              ;(timer as { unref?: () => void }).unref?.()
              return
            }
          }
          runCapture()
        }
        setTimeout(waitForBackfill, captureDelayMs)
      }

      const materialize = async (parsed: ParsedRequest, scanned: ScanResult): Promise<OverviewValue> => {
        const entries = scanned.entries
        const coldIds = scanned.coldIds
        const workspace = workspaceOf(c)
        const persistentStat = statOf()
        const identityMode = persistentStat !== undefined
        const journalMode = identityMode && typeof backfill.foldedSince === 'function'
        const dirty = identityMode
          ? await syncIdentities(coldIds, !scanned.identitiesSynced, persistentStat)
          : new Set<string>()
        if (identityMode) scanned.identitiesSynced = true
        const workerFolded: string[] = []
        if (journalMode) {
          const folded = backfill.foldedSince(foldMarker)
          foldMarker = folded.version
          if (folded.ids === null) {
            for (const id of coldIds) dirty.add(id)
            workerFolded.push(...coldIds)
          } else {
            for (const id of folded.ids) {
              if (coldIds.has(id)) dirty.add(id)
            }
          }
          if (folded.workerIds !== null) workerFolded.push(...folded.workerIds)
        }
        if (dirty.size > 0) foldEpoch++
        const backfillVersion = backfill.version()
        const corpusRevision = signaturesOf(entries, entry => (identityMode
          ? `C${identityKey(identities.get(entry.id))}`
          : `C${backfillVersion}`))
        const coverage = backfill.coverage()
        const issueKey = [...(coverage.failedSessions ?? []), ...(coverage.unreadableSessions ?? [])]
          .map(entry => `${entry.id}\u0000${entry.reason}`).join('\u0001')
        const coverageKey = `${coverage.complete ? 'c' : 'i'}:${coverage.running ? 'r' : 's'}:${coverage.remaining}:${coverage.failed}:${coverage.unsupported}:${coverage.unreadable}:${coverage.total}:${coverage.covered}:${issueKey}`
        const pricingKey = cost.ready() ? `ready${cost.version?.() ?? 0}` : 'cold'
        const revision = revisionOf([corpusRevision, workspace.signature, coverageKey, pricingKey, `f${foldEpoch}`])
        const expectedRowsRevision = journalMode
          ? revisionOf([corpusRevision, workspace.signature, `f${foldEpoch}`])
          : revisionOf([corpusRevision, workspace.signature, coverageKey, `f${foldEpoch}`])
        if (feed.revision !== revision) feed.served.clear()
        const now = Math.floor(Date.now() / 60_000) * 60_000
        const filters = filtersOf(parsed, now)
        const timeKey = parsed.part === 'days' ? dayKeyOf(now) ?? '' : dayKeyOf(filters.window.start) ?? ''
        const requestKey = requestKeyOf(parsed, timeKey)
        if (dirty.size === 0 && feed.rowsRevision === expectedRowsRevision && parsed.revision !== undefined
          && parsed.revision === revision && servedOf(feed, requestKey)) {
          return { revision, unchanged: true }
        }
        let rows: HostRow[]
        if (feed.rows !== null && feed.rowsRevision === expectedRowsRevision && sessionsReady && dirty.size === 0) {
          rows = feed.rows
        } else {
          const coldFeedLoad = !sessionsReady
          if (!sessionsReady) {
            const cachedSessions = await loadColdSessions(coldIds)
            for (const [id, session] of cachedSessions) feed.sessions.set(id, session)
            sessionsReady = true
          }
          for (const id of dirty) feed.sessions.delete(id)
          const missing = workerFolded.filter(id => coldIds.has(id) && !feed.sessions.has(id))
          if (missing.length > 0) {
            const reloaded = await loadColdSessions(new Set(missing))
            for (const [id, session] of reloaded) feed.sessions.set(id, session)
          }
          for (const entry of entries) {
            if (entry.live) continue
            const session = feed.sessions.get(entry.id)
            if (session !== undefined) session.signature = entry.signature
          }
          const buildOptions = options.yieldEvery === undefined && options.yieldTo === undefined
            ? {}
            : {
              ...(options.yieldEvery === undefined ? {} : { yieldEvery: options.yieldEvery }),
              ...(options.yieldTo === undefined ? {} : { yieldTo: options.yieldTo }),
            }
          const previousSessions = feed.sessions
          const build = options.buildRows ?? buildRows
          const built = await build(feed.sessions, { entries }, workspace, cacheFace, projections, c, buildOptions)
          feed.sessions = built.reusableSessions
          rows = built.rows
          feed.rows = rows
          feed.rowsRevision = built.incomplete > 0 ? '' : expectedRowsRevision
          if (identityMode) {
            const fullSave = coldFeedLoad || [...previousSessions.keys()].some(id => !built.reusableSessions.has(id))
            if ((fullSave || dirty.size > 0 || built.rebuilt > 0)
              && !await saveCache(coldIds, fullSave, fullSave ? coldIds : new Set([...dirty, ...built.rebuiltIds]))) {
              backfill.request()
            }
          }
        }
        const value = valueOf(parsed, revision, cost, {
          allRows: rows,
          rows: rows.filter(row => matches(row, filters)),
          scoped: rows.filter(row => matches(row, { ...filters, group: null, pick: null })),
          workspace,
          coverage: backfill.coverage(),
          filters,
          now,
        })
        feed.revision = revision
        rememberServed(feed, requestKey, servedKeysMax)
        return value
      }

      const warmingRequest: ParsedRequest = {
        part: 'summary', scope: { range: '30d' }, sort: 'recent', page: 0, tally: 'skills', pick: null,
      }
      let warmTail: Promise<void> | null = null
      let warmAgain = false
      const warmingAgain = (): boolean => warmAgain && !disposed
      warmHandler = () => {
        if (warmTail !== null) {
          warmAgain = true
          return warmTail
        }
        warmTail = (async () => {
          do {
            warmAgain = false
            await runMaterialize(async () => {
              const scanned = await awaitScan()
              if (disposed) return
              await withMaterializeLock(() => materialize(warmingRequest, scanned))
            })
          } while (warmingAgain())
        })().catch(() => {}).finally(() => { warmTail = null })
        return warmTail
      }

      return async (request: Request): Promise<Response> => {
        const read = await readBody(request)
        if (!read.ok) return read.response
        const parsed = requestOf(read.body)
        if (parsed === null) return failure('dsh-context/bad-request', 'unknown overview part')
        try {
          const value = await runMaterialize(async () => {
            const scanned = await awaitScan()
            return await withMaterializeLock(() => materialize(parsed, scanned))
          })
          return reply({ ok: true, value })
        } catch (err) {
          return failure('gateway/internal', err instanceof Error ? err.message : String(err))
        }
      }
    },
  })
  return Object.assign(dispose, { warm: (): Promise<void> => warmHandler?.() ?? Promise.resolve() })
}

function requestKeyOf(parsed: ParsedRequest, timeKey: string): string {
  return JSON.stringify([
    parsed.part, parsed.scope, parsed.sort, parsed.page, parsed.tally, parsed.pick, timeKey,
  ])
}

function servedOf(feed: FeedState, key: string): boolean {
  return feed.served.get(key) === feed.revision
}

function rememberServed(feed: FeedState, key: string, max: number): void {
  feed.served.delete(key)
  feed.served.set(key, feed.revision)
  if (feed.served.size <= max) return
  for (const key of feed.served.keys()) {
    feed.served.delete(key)
    return
  }
}
