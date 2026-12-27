import {performance} from 'node:perf_hooks'
import type {Context} from '@deepseek-ai/cordis'
import type {SessionEvent, SessionHeader} from '@deepseek-ai/dsh-session'
import type {BackfillCoverage, BackfillSessionIssue} from '../shared/types'
import {type ColdReadGate, makeColdReadGate} from './coldRead'
import type {Config} from './config'
import {cachedFaceOf, type CachedSnapshotFace} from './faces'
import {makeFoldJournal} from './foldJournal'
import {createFoldPool, foldOverview, type FoldPool, type FoldedOverview} from './foldWorker'
import {identityKey, statHostOf, type OverviewCache, type StatSource} from './overviewCache'
import {headerFactsOf, materializedSessionOf, revisionOf} from './overviewCorpus'
import {mountPostRoute, reply} from './postRoute'
import {asRecord} from './record'

export const BACKFILL_ROUTE = '/api/dsh-context/backfill'

export interface FoldedSessions {
  version: number
  ids: string[] | null
  workerIds: string[] | null
}

export interface BackfillHandle {
  (): void
  request(): void
  coverage(): BackfillCoverage
  version(): number
  foldedSince(marker: number): FoldedSessions
}

interface SessionQueryLike {
  listSessions(signal?: AbortSignal): Promise<unknown>
}

interface ProjectionCacheLike {
  coldSnapshot(header: SessionHeader, inheritedEventCount: unknown, events: readonly SessionEvent[]): unknown
}

interface SlicedFoldBase {
  restore(checkpoint: unknown, events: readonly SessionEvent[], baseSeq: number, header: SessionHeader, inheritedEventCount: unknown): unknown
  viewCheckpoint(checkpoint: unknown): unknown
}

type SlicedFoldFaces = SlicedFoldBase

interface ReadHandleLike {
  header: SessionHeader
  inheritedEventCount: unknown
  read(offset: number, limit?: undefined, options?: {signal?: AbortSignal}): Promise<{events: readonly SessionEvent[]}>
  close(): Promise<void>
}

interface PersistenceLike {
  open(id: string, access: 'read', options?: {signal?: AbortSignal}): Promise<ReadHandleLike>
  stat?(id: string): Promise<unknown>
}

const MIN_REST_MS = 25

const SLICE_EVENTS = 2_000

const MIN_SLICE_EVENTS = 128

const BLOCK_BUDGET_MS = 150

const WORKER_FOLD_MIN_EVENTS = 8_000

const ROUND_WORK_BUDGET_MS = 8_000
const ROUND_PAUSE_MS = 2_000

const RETRY_BASE_MS = 1_000

const RETRY_MAX_MS = 15_000

const RETRY_ATTEMPTS_MAX = 10

export interface BackfillPacing {
  now: () => number
  sleep: (ms: number) => Promise<void>
  minRestMs: number
  workBudgetMs: number
  roundPauseMs: number
  sliceBudgetMs?: number
}

export interface BackfillOptions {
  ownCache?: OverviewCache
  config?: Config
  pool?: FoldPool
  autoStart?: boolean
  retryBaseMs?: number
  onStart?: () => void
  onChange?: () => void
}

export type {FoldPool}

const DEFAULT_PACING: BackfillPacing = {
  now: () => performance.now(),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  minRestMs: MIN_REST_MS,
  workBudgetMs: ROUND_WORK_BUDGET_MS,
  roundPauseMs: ROUND_PAUSE_MS,
}

const UNSUPPORTED_FORMAT = 'SessionFormatUnsupported'

const UNREADABLE_HOST_LOG = 'SessionPersistenceCorruption'

const UNREADABLE_STORAGE_CODES = new Set(['SESSION_STORAGE_CORRUPT', 'SESSION_STORAGE_MISSING', 'SESSION_STORAGE_IDENTITY', 'SESSION_STORAGE_FORMAT', 'SESSION_STORAGE_UPGRADE'])

const ISSUE_REASON_MAX = 180

const ISSUE_DETAIL_MAX = 16

function headerOf(record: unknown): SessionHeader | null {
  const header = asRecord(asRecord(record)?.header)
  if (header === null) return null
  if (typeof header.id !== 'string' || header.id === '') return null
  return header as unknown as SessionHeader
}

const PROBE_KEYS = ['contextActivity', 'contextTimeline']

interface StatCapability {
  reportsEventCount?: boolean
}

async function durableEventCount(persistence: PersistenceLike, id: string, capability: StatCapability): Promise<number | undefined> {
  if (capability.reportsEventCount === false) return undefined
  if (typeof persistence.stat !== 'function') return undefined
  try {
    const snapshot = asRecord(await persistence.stat(id))
    const eventCount = snapshot?.eventCount
    if (typeof eventCount === 'number' && Number.isSafeInteger(eventCount) && eventCount >= 0) {
      capability.reportsEventCount = true
      return eventCount
    }
    if (snapshot !== null && !('eventCount' in snapshot)) capability.reportsEventCount = false
    return undefined
  } catch {
    return undefined
  }
}

async function servesRows(persistence: PersistenceLike, cache: CachedSnapshotFace, header: SessionHeader, capability: StatCapability, presenceIsFresh: boolean): Promise<boolean> {
  if (capability.reportsEventCount === false && !presenceIsFresh) return false
  let block: Record<string, unknown> | null
  try {
    block = asRecord(cache.cachedSnapshot(header, PROBE_KEYS))
  } catch {
    return false
  }
  const values = asRecord(block?.values)
  if (values?.contextActivity === undefined || values.contextTimeline === undefined) return false
  const asOfSeq = block?.asOfSeq
  if (typeof asOfSeq !== 'number' || !Number.isSafeInteger(asOfSeq)) return false
  const eventCount = await durableEventCount(persistence, header.id, capability)
  if (eventCount === undefined) return presenceIsFresh
  return asOfSeq + 1 === eventCount || asOfSeq === eventCount
}

async function readColdLog(persistence: PersistenceLike, id: string, signal: AbortSignal): Promise<{header: SessionHeader; inheritedEventCount: unknown; events: SessionEvent[]}> {
  const handle = await persistence.open(id, 'read', {signal})
  let events: readonly SessionEvent[]
  try {
    const raw: unknown = await handle.read(0, undefined, {signal})
    const result = asRecord(raw)?.events
    events = Array.isArray(result) ? result : []
  } catch (error: unknown) {
    try {
      await handle.close()
    } catch {}
    throw error
  }
  await handle.close()
  return {header: handle.header, inheritedEventCount: handle.inheritedEventCount, events: [...events]}
}

function isLive(sessions: Record<string, unknown> | null, id: string): boolean {
  if (sessions === null || typeof sessions.get !== 'function') return false
  try {
    return (sessions.get as (id: string) => unknown)(id) !== undefined
  } catch {
    return true
  }
}

interface SliceOutcome {
  outcome: 'done' | 'aborted'
  workMs: number
  snapshot?: unknown
}

export function nextSliceSize(size: number, costMs: number, budgetMs: number): number {
  if (costMs <= 0) return Math.min(SLICE_EVENTS, size * 2)
  if (costMs > budgetMs) return Math.max(MIN_SLICE_EVENTS, Math.floor((size * budgetMs) / costMs))
  if (costMs * 4 < budgetMs) return Math.min(SLICE_EVENTS, size * 2)
  return size
}

function overviewSnapshotOf(folded: FoldedOverview, events: readonly SessionEvent[]): {asOfSeq: number; values: Record<string, unknown>} {
  return {
    asOfSeq: events.at(-1)?.seq ?? -1,
    values: {
      contextTimeline: folded.timeline,
      contextActivity: folded.activity,
      ...(folded.title === undefined ? {} : {title: folded.title}),
      sessionListMetadata: {blank: folded.blank, ...(folded.lastPromptAt > 0 ? {lastPromptAt: folded.lastPromptAt} : {})},
    },
  }
}

async function coldSnapshotSliced(
  faces: SlicedFoldFaces,
  log: {header: SessionHeader; inheritedEventCount: unknown; events: readonly SessionEvent[]},
  signal: AbortSignal,
  rest: (costMs: number) => Promise<void>,
  now: () => number,
  budgetMs: number,
): Promise<SliceOutcome> {
  const {header, inheritedEventCount, events} = log
  let rows: unknown = {}
  let workMs = 0
  let end = 0
  let size = SLICE_EVENTS
  for (;;) {
    end = Math.min(events.length, end + size)
    const last = end >= events.length
    const started = now()
    const restored = asRecord(faces.restore(rows, last ? events : events.slice(0, end), 0, header, inheritedEventCount))
    rows = restored?.checkpoint ?? {}
    const sliceCost = now() - started
    workMs += sliceCost
    size = nextSliceSize(size, sliceCost, budgetMs)
    if (last) break
    await rest(sliceCost)
    if (signal.aborted) return {outcome: 'aborted', workMs}
  }
  const values = faces.viewCheckpoint(rows) as Record<string, unknown>
  const lastEvent = events.at(-1) as SessionEvent
  return {outcome: 'done', workMs, snapshot: {asOfSeq: lastEvent.seq, values}}
}

function isUnsupportedFormat(error: unknown): boolean {
  try {
    return String(asRecord(error)?.name).startsWith(UNSUPPORTED_FORMAT)
  } catch {
    return false
  }
}

function isUnreadableHostLog(error: unknown): boolean {
  try {
    const data = asRecord(error)
    if (String(data?.name).startsWith(UNREADABLE_HOST_LOG)) return true
    return typeof data?.code === 'string' && UNREADABLE_STORAGE_CODES.has(data.code)
  } catch {
    return false
  }
}

function reasonOf(error: unknown): string {
  const reason = messageOf(error)
  return reason.length > ISSUE_REASON_MAX ? `${reason.slice(0, ISSUE_REASON_MAX)}…` : reason
}

function messageOf(error: unknown): string {
  try {
    return String(error)
  } catch {
    return 'unprintable error'
  }
}

export function watchActivityBackfill(ctx: Context, coldReads: ColdReadGate = makeColdReadGate(), pacing: BackfillPacing = DEFAULT_PACING, options: BackfillOptions = {}): BackfillHandle {
  let requested = false
  let running = false
  let disposed = false
  let launch: (() => void) | null = null
  let version = 0
  let foldedVersion = 0
  const journal = makeFoldJournal()
  let lastSignature: string | null = null
  let pool: FoldPool | null = null
  let cancelStartup: (() => void) | null = null
  let cancelDisposed: (() => void) | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryAttempt = 0
  let overviewFlushFailed = false
  const workerFor = (): FoldPool => {
    pool ??= options.pool ?? createFoldPool()
    return pool
  }
  ctx.effect(
    () => () => {
      pool?.dispose()
      pool = null
    },
    'dsh-context: fold worker pool',
  )
  const coverage: BackfillCoverage = {complete: false, remaining: 0, failed: 0, running: false, total: 0, covered: 0, unsupported: 0, unreadable: 0}
  const startIfIdle = (): void => {
    if (disposed || running || !requested || launch === null) return
    requested = false
    running = true
    coverage.running = true
    launch()
  }
  const clearRetry = (): void => {
    if (retryTimer !== null) clearTimeout(retryTimer)
    retryTimer = null
  }
  const requestPass = (): void => {
    clearRetry()
    try {
      options.onStart?.()
    } catch {}
    requested = true
    startIfIdle()
  }
  const requestFreshPass = (): void => {
    retryAttempt = 0
    requestPass()
  }
  const queueRetry = (): void => {
    if (options.autoStart !== true || disposed || retryTimer !== null || retryAttempt >= RETRY_ATTEMPTS_MAX) return
    const base = options.retryBaseMs ?? RETRY_BASE_MS
    const delay = Math.min(RETRY_MAX_MS, base * 2 ** Math.min(retryAttempt, 10))
    retryAttempt++
    retryTimer = setTimeout(() => {
      retryTimer = null
      requestPass()
    }, delay)
    ;(retryTimer as {unref?: () => void}).unref?.()
  }
  const noteFolded = (id: string, ownCacheOnly = false): void => {
    retryAttempt = 0
    foldedVersion++
    journal.note(id, ownCacheOnly)
    try {
      options.onChange?.()
    } catch {}
  }
  const routeFiber = mountPostRoute({
    ctx,
    deps: ['connection'],
    path: BACKFILL_ROUTE,
    label: 'dsh-context: backfill route',
    handler: () => () => {
      requestFreshPass()
      return reply({ok: true, coverage: {...coverage}})
    },
  })

  const runnerFiber = ctx.inject(['sessionQuery', 'sessionProjectionCache', 'sessionPersistence', 'sessions'], raw => {
    const injected = raw as unknown as {sessionQuery?: unknown; sessionProjectionCache?: unknown; sessionPersistence?: unknown; sessions?: unknown}
    const query = asRecord(injected.sessionQuery)
    const cache = asRecord(injected.sessionProjectionCache)
    const persistence = asRecord(injected.sessionPersistence)
    if (query === null || typeof query.listSessions !== 'function') return
    const registry = asRecord((ctx as unknown as Record<string, unknown>).sessionProjections)
    const cacheFace = cachedFaceOf(cache, registry)
    if (cacheFace === undefined) return
    const coldSnapshot = cache !== null && typeof (cache as unknown as ProjectionCacheLike).coldSnapshot === 'function' ? (cache as unknown as ProjectionCacheLike).coldSnapshot.bind(cache) : undefined
    if (coldSnapshot === undefined && options.config === undefined) return
    if (persistence === null || typeof persistence.open !== 'function') return
    const sessions = asRecord(injected.sessions)
    const signatureOf = (records: readonly unknown[]): string => {
      const parts: string[] = []
      for (const record of records) {
        const header = headerOf(record)
        if (header === null) continue
        const live = isLive(sessions, header.id) ? 'L' : 'C'
        parts.push(`${header.id}\u0000${String(header.createdAt)}\u0000${header.cwd ?? ''}\u0000${live}`)
      }
      parts.sort()
      return revisionOf(parts)
    }

    const viewCheckpoint = registry !== null && typeof registry.viewCheckpoint === 'function' ? (registry.viewCheckpoint as (checkpoint: unknown) => unknown).bind(registry) : undefined
    let sliceFaces: SlicedFoldFaces | null = null
    if (registry !== null && typeof registry.restore === 'function' && viewCheckpoint !== undefined) {
      sliceFaces = {restore: (registry.restore as SlicedFoldFaces['restore']).bind(registry), viewCheckpoint}
    }

    const abort = new AbortController()
    const cancelled = (): boolean => abort.signal.aborted
    const run = async (): Promise<void> => {
      const retryAtPassStart = retryAttempt
      const pass: BackfillCoverage = {complete: false, remaining: 0, failed: 0, running: false, total: 0, covered: 0, unsupported: 0, unreadable: 0}
      const unreadableSessions: BackfillSessionIssue[] = []
      const failedSessions: BackfillSessionIssue[] = []
      const noteIssue = (list: BackfillSessionIssue[], id: string, error: unknown): void => {
        if (list.length < ISSUE_DETAIL_MAX) list.push({id, reason: reasonOf(error)})
      }
      let listed = false
      let folded = 0
      let savedToCache = 0
      let paused = false
      let sourceChanged = false
      let cacheLimited = false
      let roundWork = 0
      let pendingWorkCostMs: number | null = null
      const sleep = async (ms: number): Promise<void> => {
        if (abort.signal.aborted) return
        let onAbort!: () => void
        try {
          await Promise.race([
            pacing.sleep(ms),
            new Promise<void>(resolve => {
              onAbort = () => {
                resolve()
              }
              abort.signal.addEventListener('abort', onAbort, {once: true})
            }),
          ])
        } finally {
          abort.signal.removeEventListener('abort', onAbort)
        }
      }
      const rest = async (costMs: number): Promise<void> => {
        roundWork += costMs
        if (roundWork >= pacing.workBudgetMs) {
          roundWork = 0
          ctx.logger.info(`dsh-context: projection backfill pausing after ${Math.round(pacing.workBudgetMs / 1000)}s of fold work; resuming in ${Math.round(pacing.roundPauseMs / 1000)}s`)
          await sleep(pacing.roundPauseMs)
          return
        }
        await sleep(Math.max(pacing.minRestMs, costMs))
      }
      const remainingOf = (): number => Math.max(0, pass.total - pass.covered - pass.failed - pass.unsupported - pass.unreadable)
      const publishCoverage = (complete: boolean): boolean => {
        const remaining = remainingOf()
        const changed =
          complete !== coverage.complete ||
          remaining !== coverage.remaining ||
          pass.failed !== coverage.failed ||
          pass.total !== coverage.total ||
          pass.covered !== coverage.covered ||
          pass.unsupported !== coverage.unsupported ||
          pass.unreadable !== coverage.unreadable
        coverage.complete = complete
        coverage.remaining = remaining
        coverage.failed = pass.failed
        coverage.total = pass.total
        coverage.covered = pass.covered
        coverage.unsupported = pass.unsupported
        coverage.unreadable = pass.unreadable
        if (unreadableSessions.length > 0) coverage.unreadableSessions = [...unreadableSessions]
        else delete coverage.unreadableSessions
        if (failedSessions.length > 0) coverage.failedSessions = [...failedSessions]
        else delete coverage.failedSessions
        return changed
      }
      const statCapability: StatCapability = {}
      try {
        const listedRecords = await (query as unknown as SessionQueryLike).listSessions(abort.signal)
        if (!Array.isArray(listedRecords)) return
        listed = true
        for (const record of listedRecords) {
          const header = headerOf(record)
          if (header !== null && typeof header.cwd === 'string') pass.total++
        }
        if (!coverage.complete) publishCoverage(false)
        const ownCache = options.ownCache
        const workerConfig = options.config
        const statHost = statHostOf(persistence)
        const foldResources = (): {pool: FoldPool; cache: OverviewCache; config: Config; host: StatSource} | null =>
          ownCache !== undefined && workerConfig !== undefined && statHost !== undefined ? {pool: workerFor(), cache: ownCache, config: workerConfig, host: statHost} : null
        const warmIds = new Set<string>()
        const rebuildIds = new Set<string>()
        let signature = signatureOf(listedRecords)
        if (ownCache !== undefined && pass.total > 0) {
          const candidates = new Set<string>()
          for (const record of listedRecords) {
            const header = headerOf(record)
            if (header !== null && typeof header.cwd === 'string' && !isLive(sessions, header.id)) candidates.add(header.id)
          }
          const ownWarm = await ownCache.probe(candidates, statHost)
          for (const id of ownWarm.warm) warmIds.add(id)
          for (const id of ownWarm.rebuild) rebuildIds.add(id)
          const sources = [...candidates].map(id => `${id}\u0000${identityKey(ownWarm.identities.get(id))}`)
          sources.sort()
          signature = revisionOf([signature, ...sources])
        }
        if (coverage.complete && coverage.unreadable === 0 && rebuildIds.size === 0 && signature === lastSignature) {
          pass.covered = pass.total
          lastSignature = signature
          return
        }
        lastSignature = signature
        for (const record of listedRecords) {
          if (abort.signal.aborted) return
          publishCoverage(false)
          const header = headerOf(record)
          if (header === null || typeof header.cwd !== 'string') continue
          if (isLive(sessions, header.id)) {
            pass.covered++
            continue
          }
          if (warmIds.has(header.id)) {
            pass.covered++
            continue
          }
          const warm = rebuildIds.has(header.id) ? false : await servesRows(persistence as unknown as PersistenceLike, cacheFace, header, statCapability, ownCache === undefined)
          if (warm) {
            pass.covered++
            continue
          }
          let started = 0
          let slicedWorkMs = 0
          let workerWallMs = 0
          let ownCacheOnly = false
          try {
            if (pendingWorkCostMs !== null) {
              await rest(pendingWorkCostMs)
              pendingWorkCostMs = null
              if (cancelled()) return
            }
            started = pacing.now()
            const admitted = await coldReads.admit(
              async () => {
                const resources = foldResources()
                const captured = resources === null ? null : await resources.cache.capture([header.id], resources.host)
                const identity = captured?.get(header.id) ?? null
                const log = await readColdLog(persistence as unknown as PersistenceLike, header.id, abort.signal)
                const sourceIsCurrent = async (): Promise<boolean> => {
                  if (resources === null) return true
                  const validated = await resources.cache.capture([header.id], resources.host)
                  return identityKey(identity) === identityKey(validated.get(header.id) ?? null) && !isLive(sessions, header.id)
                }
                const persist = async (snapshot: unknown): Promise<'done' | 'stale' | 'unaccepted'> => {
                  if (resources === null) return 'done'
                  if (!(await sourceIsCurrent())) return 'stale'
                  const facts = headerFactsOf(log.header as unknown as Record<string, unknown>)
                  if (facts === null) {
                    ctx.logger.warn(`dsh-context: projection backfill skipped caching "${header.id}" (read header has no valid id)`)
                    return 'done'
                  }
                  const session = materializedSessionOf(facts.id, facts, `C${identityKey(identity)}`, snapshot as {values?: unknown; asOfSeq?: unknown})
                  if (session.materialization === undefined) {
                    ctx.logger.warn(`dsh-context: projection backfill skipped caching "${header.id}" (snapshot does not match the cache schema)`)
                    return 'done'
                  }
                  if (!(await resources.cache.save([{session, identity}]))) return 'unaccepted'
                  ownCacheOnly = true
                  savedToCache++
                  return 'done'
                }
                if (log.events.length > WORKER_FOLD_MIN_EVENTS && !cancelled() && resources !== null) {
                  const facts = headerFactsOf(header as unknown as Record<string, unknown>)
                  if (facts !== null) {
                    try {
                      const folded1 = await resources.pool.fold(resources.config, log.events)
                      if (cancelled()) return 'aborted' as const
                      const persisted = await persist(overviewSnapshotOf(folded1, log.events))
                      if (persisted === 'done') {
                        workerWallMs = pacing.now() - started
                        ownCacheOnly = true
                        return persisted
                      }
                      if (persisted === 'stale') return persisted
                    } catch (error) {
                      if (cancelled()) return 'aborted' as const
                      ctx.logger.warn(`dsh-context: worker fold for "${header.id}" failed; folding on the host thread instead (${messageOf(error)})`)
                    }
                  }
                }
                if (sliceFaces !== null && log.events.length > SLICE_EVENTS) {
                  const budgetMs = pacing.sliceBudgetMs ?? BLOCK_BUDGET_MS
                  const sliced = await coldSnapshotSliced(sliceFaces, log, abort.signal, rest, pacing.now, budgetMs)
                  slicedWorkMs = sliced.workMs
                  if (sliced.outcome === 'done') ownCacheOnly = true
                  return sliced.outcome === 'done' ? await persist(sliced.snapshot) : sliced.outcome
                }
                if (!(await sourceIsCurrent())) return 'stale' as const
                if (coldSnapshot !== undefined) return await persist(coldSnapshot(log.header, log.inheritedEventCount, log.events))
                ownCacheOnly = true
                return await persist(overviewSnapshotOf(foldOverview(options.config as Config, log.events), log.events))
              },
              {priority: 'background'},
            )
            if (admitted === undefined) {
              paused = true
              break
            }
            if (admitted === 'aborted') return
            if (admitted === 'stale') {
              paused = true
              sourceChanged = true
              break
            }
            if (admitted === 'unaccepted') {
              paused = true
              cacheLimited = true
              break
            }
            folded++
            noteFolded(header.id, ownCacheOnly)
            if (workerWallMs > 0) slicedWorkMs = workerWallMs
            pass.covered++
          } catch (error: unknown) {
            if (isUnsupportedFormat(error)) {
              pass.unsupported++
              ctx.logger.debug(`dsh-context: projection backfill skipped "${header.id}" (${messageOf(error)})`)
            } else if (isUnreadableHostLog(error)) {
              pass.unreadable++
              const reason = reasonOf(error)
              noteIssue(unreadableSessions, header.id, error)
              ctx.logger.warn(`dsh-context: projection backfill cannot read "${header.id}" (host refused the log: ${reason})`)
            } else {
              pass.failed++
              noteIssue(failedSessions, header.id, error)
              ctx.logger.warn(`dsh-context: projection backfill skipped "${header.id}" (${messageOf(error)})`)
            }
          }
          pendingWorkCostMs = Math.max(0, pacing.now() - started - slicedWorkMs)
        }
      } finally {
        const hadFlushFailure = overviewFlushFailed
        if (listed && !disposed && options.ownCache !== undefined && (savedToCache > 0 || overviewFlushFailed)) {
          try {
            await options.ownCache.flush()
            overviewFlushFailed = options.ownCache.writeFailed?.() ?? false
          } catch {
            overviewFlushFailed = true
          }
        }
        if (listed && !disposed) {
          if (overviewFlushFailed) retryAttempt = retryAtPassStart
          const complete = !paused && !overviewFlushFailed && remainingOf() === 0 && pass.failed === 0
          const changed = publishCoverage(complete)
          if (folded > 0 || changed) version++
          if (complete) {
            retryAttempt = 0
            clearRetry()
          } else queueRetry()
          if (changed)
            try {
              options.onChange?.()
            } catch {}
          if (savedToCache > 0 && overviewFlushFailed)
            ctx.logger.warn(`dsh-context: projection backfill could not persist ${savedToCache} overview cache rows to disk; completion stays pending until a later flush`)
          if (folded > 0 && !overviewFlushFailed) ctx.logger.info(`dsh-context: projection rows backfilled for ${folded} session(s)`)
          if (folded === 0 && hadFlushFailure && !overviewFlushFailed) ctx.logger.info('dsh-context: projection backfill flushed previously unpersisted overview cache rows')
        }
      }
      if (cacheLimited) ctx.logger.info('dsh-context: projection backfill paused because the overview cache could not accept a record; another pass is required')
      else if (paused && !sourceChanged)
        ctx.logger.info(
          `dsh-context: projection backfill stopped early under heap pressure (${options.autoStart === true ? 'remaining sessions retry in the background' : 'remaining sessions refold on their next live activity'})`,
        )
      if (sourceChanged) ctx.logger.info('dsh-context: projection backfill stopped after a durable source changed during a fold')
      if (pass.unsupported > 0) ctx.logger.info(`dsh-context: projection backfill skipped ${pass.unsupported} session(s) (legacy log format is not migratable; sources left unchanged)`)
      if (pass.unreadable > 0) ctx.logger.info(`dsh-context: projection backfill left ${pass.unreadable} session(s) unreadable by the host; the next pass retries them`)
    }
    launch = () => {
      void run()
        .catch((error: unknown) => {
          if (!abort.signal.aborted) ctx.logger.warn(`dsh-context: projection backfill stopped early (${messageOf(error)})`)
          queueRetry()
        })
        .finally(() => {
          running = false
          coverage.running = false
          startIfIdle()
        })
    }
    startIfIdle()
    return () => {
      disposed = true
      abort.abort()
    }
  })

  if (options.autoStart === true) {
    ctx.effect(() => {
      cancelDisposed = ctx.on('session/disposed', requestFreshPass)
      const ready = asRecord(ctx.get('appReady'))
      if (ready !== null && typeof ready.onReady === 'function') {
        try {
          const disposer = (ready.onReady as (listener: () => void) => unknown)(requestFreshPass)
          if (typeof disposer === 'function') cancelStartup = disposer as () => void
        } catch {
          requestFreshPass()
        }
      } else requestFreshPass()
      return () => {
        cancelDisposed?.()
        cancelDisposed = null
        cancelStartup?.()
        cancelStartup = null
      }
    }, 'dsh-context: startup backfill')
  }

  function disposeAll(): void {
    disposed = true
    clearRetry()
    cancelDisposed?.()
    cancelDisposed = null
    cancelStartup?.()
    cancelStartup = null
    for (const fiber of [routeFiber, runnerFiber]) {
      const target = fiber as {dispose?: () => unknown} | undefined
      void target?.dispose?.()
    }
  }
  return Object.assign(disposeAll, {
    request: requestFreshPass,
    coverage: (): BackfillCoverage => ({...coverage}),
    version: (): number => version,
    foldedSince: (marker: number): FoldedSessions => {
      if (marker === foldedVersion) return {version: foldedVersion, ids: [], workerIds: []}
      const drained = journal.drain()
      return {version: foldedVersion, ids: drained.ids, workerIds: drained.workerIds}
    },
  })
}
