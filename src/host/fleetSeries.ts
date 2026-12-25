import type { Context } from '@deepseek-ai/cordis'
import { interruptedTurnClosers, type SessionEvent } from '@deepseek-ai/dsh-session'
import { makeColdReadGate, heapHasHeadroom, v8HeapReading, type ColdReadGate, type ColdRunResult, type HeapReading } from './coldRead'
import { historyBounds, type FoldBounds } from './config'
import { foldLog } from './detailShadow'
import type { SessionsFace } from './faces'
import { makeFoldCache, type FoldCache } from './foldCache'
import { failure, leaseOf, mountPostRoute, observeOf, readBody, reply, revisionOf, type ObserveSession } from './postRoute'
import { asRecord } from './record'
import { serviceIdentityOf } from './serviceIdentity'

export const FLEET_SERIES_ROUTE = '/api/dsh-context/fleet-series'
export const IDS_MAX = 64
export const MAX_ENTRIES = 256
export const MAX_BYTES = 32 * 1024 * 1024
export const COMPACT_MAX_AGE_MS = 5 * 60_000
export const BUSY_RETRY_AFTER_MS = 400
export const HEAP_RETRY_AFTER_MS = 800
export const UNREADABLE_RETRY_AFTER_MS = 15_000
export const BATCH_BUDGET_MS = 3_000
export const RUN_WAIT_TIMEOUT_MS = 20_000
export const RUN_TIMEOUT_MS = 25_000

export const UNREADABLE_CODES = new Set(['SESSION_QUERY_SESSION_NOT_FOUND', 'SESSION_QUERY_CORRUPT_SESSION', 'SESSION_QUERY_SOURCE_CONFLICT'])

export type CompactEntry =
  | { kind: 'cold'; persistence: unknown; revision: string; expiresAt: number; s: [number, number][]; a: [number, number][] }
  | { kind: 'live'; persistence: unknown; cursor: number; expiresAt: number; s: [number, number][]; a: [number, number][] }

export type ReadCutResult = { ok: true; entry: CompactEntry } | { ok: false }

export interface MemberWire {
  s: [number, number][]
  a: [number, number][]
}

export interface MissingWire {
  reason: 'busy' | 'unreadable'
  retryAfterMs: number
}

export type MemberOutcome = { id: string; kind: 'member'; member: MemberWire } | { id: string; kind: 'missing'; missing: MissingWire }

export interface FleetSeriesBatchValue {
  members: Record<string, MemberWire>
  missing: Record<string, MissingWire>
}

interface HandleLike {
  read(offset: number, limit?: number, options?: { signal?: AbortSignal }): Promise<unknown>
  close(): Promise<void>
}

interface PersistenceFace {
  stat?(id: string, options?: { signal?: AbortSignal }): Promise<unknown>
  open?(id: string, access: string, options?: { signal?: AbortSignal }): Promise<unknown>
}

export interface FleetSeriesChannelDeps {
  coldReads?: ColdReadGate
  observe?: ObserveSession
  heapReading?: () => HeapReading
  maxEntries?: number
  maxBytes?: number
  maxAgeMs?: number
  idleSweepMs?: number
  batchBudgetMs?: number
  now?: () => number
}

type FoldProjection = { ok: true; s: [number, number][]; a: [number, number][] } | { ok: false }

export function bytesOfCompact(entry: { s: readonly unknown[]; a: readonly unknown[] }): number {
  return Math.ceil((entry.s.length * 64 + entry.a.length * 80) * 1.25) + 512
}

export function canCacheCompact(bytes: number, maxBytes: number): boolean {
  return bytes <= maxBytes
}

function compareSpan(a: { start: number; end: number }, b: { start: number; end: number }): number {
  return a.start - b.start || a.end - b.end
}

export function mergeIntervals(spans: readonly { start: number; end: number }[]): [number, number][] {
  const valid = spans.filter(s => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
  valid.sort(compareSpan)
  const out: [number, number][] = []
  for (const span of valid) {
    const last = out.at(-1)
    if (last !== undefined && span.start <= last[1]) last[1] = Math.max(last[1], span.end)
    else out.push([span.start, span.end])
  }
  return out
}

export function projectSeriesAndSpans(state: { requests: readonly { time: number; total: number }[]; spans: readonly { start: number; end: number }[] }): {
  s: [number, number][]
  a: [number, number][]
} {
  const s: [number, number][] = []
  for (const r of state.requests) {
    if (Number.isFinite(r.time) && Number.isFinite(r.total)) s.push([r.time, r.total])
  }
  return { s, a: mergeIntervals(state.spans) }
}

export function acceptCold(e: CompactEntry, persistence: unknown, revision: string, now: number): boolean {
  return e.kind === 'cold' && e.expiresAt > now && e.persistence === persistence && e.revision === revision
}

export function acceptLive(e: CompactEntry, persistence: unknown, cursor: number, now: number): boolean {
  return e.kind === 'live' && e.expiresAt > now && e.persistence === persistence && e.cursor === cursor
}

export function parseIdsOf(value: unknown): string[] | null {
  const rec = asRecord(value)
  if (rec === null || !Array.isArray(rec.ids)) return null
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of rec.ids) {
    if (typeof item !== 'string' || item === '' || seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return out.slice(0, IDS_MAX)
}

export function isLiveSession(sessions: SessionsFace | undefined, id: string): boolean {
  if (sessions === undefined || typeof sessions.get !== 'function') return false
  try {
    return sessions.get(id) !== undefined
  } catch {
    return true
  }
}

export function hasUnsupportedCause(error: unknown): boolean {
  try {
    let cur: unknown = error
    for (let depth = 0; depth < 5; depth++) {
      const rec = asRecord(cur)
      if (rec === null) return false
      if (String(rec.name).startsWith('SessionFormatUnsupported')) return true
      cur = rec.cause
    }
    return false
  } catch {
    return false
  }
}

export function isUnreadableError(error: unknown): boolean {
  const code = asRecord(error)?.code
  if (typeof code === 'string' && UNREADABLE_CODES.has(code)) return true
  return hasUnsupportedCause(error)
}

export function busyMissing(retryAfterMs: number): MissingWire {
  return { reason: 'busy', retryAfterMs }
}

export function unreadableMissing(): MissingWire {
  return { reason: 'unreadable', retryAfterMs: UNREADABLE_RETRY_AFTER_MS }
}

export function missingForError(error: unknown): MissingWire {
  return isUnreadableError(error) ? unreadableMissing() : busyMissing(BUSY_RETRY_AFTER_MS)
}

export function memberOutcome(id: string, entry: CompactEntry): MemberOutcome {
  return { id, kind: 'member', member: { s: entry.s, a: entry.a } }
}

export function missingOutcome(id: string, missing: MissingWire): MemberOutcome {
  return { id, kind: 'missing', missing }
}

export function outcomeFromRun(id: string, res: ColdRunResult<ReadCutResult>): MemberOutcome {
  if (res.kind === 'value') {
    if (res.value.ok) return memberOutcome(id, res.value.entry)
    return missingOutcome(id, busyMissing(HEAP_RETRY_AFTER_MS))
  }
  if (res.kind === 'busy') {
    return missingOutcome(id, busyMissing(res.reason === 'heap' ? HEAP_RETRY_AFTER_MS : BUSY_RETRY_AFTER_MS))
  }
  if (res.kind === 'aborted') return missingOutcome(id, busyMissing(BUSY_RETRY_AFTER_MS))
  return missingOutcome(id, missingForError(res.error))
}

export function buildBatchValue(ids: readonly string[], ready: ReadonlyMap<string, MemberOutcome>): FleetSeriesBatchValue {
  const memberPairs: [string, MemberWire][] = []
  const missingPairs: [string, MissingWire][] = []
  for (const id of ids) {
    const r = ready.get(id)
    if (r === undefined) missingPairs.push([id, busyMissing(BUSY_RETRY_AFTER_MS)])
    else if (r.kind === 'member') memberPairs.push([id, r.member])
    else missingPairs.push([id, r.missing])
  }
  return { members: Object.fromEntries(memberPairs), missing: Object.fromEntries(missingPairs) }
}

function isHandleLike(value: unknown): value is HandleLike {
  const rec = asRecord(value)
  return rec !== null && typeof rec.read === 'function' && typeof rec.close === 'function'
}

export function abortedOf(signal: AbortSignal): boolean {
  return signal.aborted
}

async function readCutEventsOf(observation: unknown): Promise<unknown> {
  const data = asRecord(asRecord(observation)?.data)
  if (data !== null && typeof data.readEvents === 'function') {
    const fn = data.readEvents as () => Promise<unknown>
    return fn.call(data)
  }
  return asRecord(observation)?.events
}

function probeHasEntry(cache: FoldCache<CompactEntry>, id: string): boolean {
  let hasEntry = false
  cache.get(id, () => {
    hasEntry = true
    return false
  })
  return hasEntry
}

export function createFleetSeriesHandler(c: Context, bounds: FoldBounds, deps: FleetSeriesChannelDeps = {}): (request: Request) => Promise<Response> {
  const coldReads = deps.coldReads ?? makeColdReadGate(v8HeapReading)
  const heapReading = deps.heapReading ?? v8HeapReading
  const maxEntries = deps.maxEntries ?? MAX_ENTRIES
  const maxBytes = deps.maxBytes ?? MAX_BYTES
  const maxAgeMs = deps.maxAgeMs ?? COMPACT_MAX_AGE_MS
  const idleMs = deps.idleSweepMs ?? 60_000
  const batchBudgetMs = deps.batchBudgetMs ?? BATCH_BUDGET_MS
  const nowMs = deps.now ?? Date.now
  const historyB = historyBounds(bounds)
  const cache = makeFoldCache<CompactEntry>(c, { maxEntries, maxBytes, bytesOf: bytesOfCompact, idleMs })

  const sessions = c.get('sessions') as SessionsFace | undefined
  const runFoldAndProject = async (jobSignal: AbortSignal, events: readonly unknown[]): Promise<FoldProjection> => {
    const heapCutFlags: boolean[] = []
    const shouldAbortFold = (): boolean => {
      if (abortedOf(jobSignal)) return true
      if (!heapHasHeadroom(heapReading)) {
        heapCutFlags.push(true)
        return true
      }
      return false
    }
    const folded = await foldLog(events, historyB, shouldAbortFold)
    if (abortedOf(jobSignal)) throw new Error('aborted')
    if (heapCutFlags.length > 0) return { ok: false }
    const projected = projectSeriesAndSpans(folded.state)
    return { ok: true, s: projected.s, a: projected.a }
  }

  const readCut = async (jobSignal: AbortSignal, id: string, observeFn: ObserveSession): Promise<ReadCutResult> => {
    const persistence = c.get('sessionPersistence') as PersistenceFace | undefined
    const identity = serviceIdentityOf(persistence)
    const statFn = persistence !== undefined && typeof persistence.stat === 'function' ? persistence.stat.bind(persistence) : undefined
    const openFn = persistence !== undefined && typeof persistence.open === 'function' ? persistence.open.bind(persistence) : undefined
    let preStatRevision: string | undefined
    if (!isLiveSession(sessions, id) && statFn !== undefined) {
      const hasEntry = probeHasEntry(cache, id)
      if (hasEntry) {
        let rev: string | undefined
        try {
          const st = await statFn(id, { signal: jobSignal })
          const r = asRecord(st)?.revision
          if (typeof r === 'string' && r !== '') rev = r
        } catch {
          rev = undefined
        }
        if (abortedOf(jobSignal)) throw new Error('aborted')
        if (rev !== undefined) {
          const revFound = rev
          preStatRevision = revFound
          const nowPre = nowMs()
          const hit = cache.get(id, e => acceptCold(e, identity, revFound, nowPre))
          if (hit !== undefined && !isLiveSession(sessions, id)) return { ok: true, entry: hit }
        }
      }
    }

    let observation: unknown
    try {
      observation = await observeFn(id, { projectionMode: 'none', signal: jobSignal })
    } catch (err) {
      if (abortedOf(jobSignal)) throw new Error('aborted')
      const code = asRecord(err)?.code
      if (code !== 'SESSION_QUERY_CORRUPT_SESSION' || isLiveSession(sessions, id) || openFn === undefined) throw err
      return await rescueReadCut(jobSignal, id, err, preStatRevision, openFn, statFn, identity)
    }

    const release = leaseOf(observation)
    try {
      if (abortedOf(jobSignal)) throw new Error('aborted')
      const obs = asRecord(observation)
      const isLiveObs = obs?.source === 'live'
      const cursor = obs?.cursor
      const revision = revisionOf(observation)
      if (isLiveObs && typeof cursor === 'number' && Number.isFinite(cursor)) {
        const curNum = cursor
        const nowLive = nowMs()
        const hitLive = cache.get(id, e => acceptLive(e, identity, curNum, nowLive))
        if (hitLive !== undefined) return { ok: true, entry: hitLive }
      }
      if (!isLiveObs && revision !== undefined) {
        const nowDouble = nowMs()
        const hitCold = cache.get(id, e => acceptCold(e, identity, revision, nowDouble))
        if (hitCold !== undefined) return { ok: true, entry: hitCold }
      }
      const events = await readCutEventsOf(observation)
      if (abortedOf(jobSignal)) throw new Error('aborted')
      if (!Array.isArray(events)) throw new Error('observation events not array')
      const fp = await runFoldAndProject(jobSignal, events)
      if (!fp.ok) return { ok: false }
      if (!isLiveObs && revision !== undefined) {
        const entry: CompactEntry = { kind: 'cold', persistence: identity, revision, expiresAt: nowMs() + maxAgeMs, s: fp.s, a: fp.a }
        if (canCacheCompact(bytesOfCompact(entry), maxBytes)) cache.set(id, entry)
        return { ok: true, entry }
      }
      if (isLiveObs && typeof cursor === 'number' && Number.isFinite(cursor)) {
        const entry: CompactEntry = { kind: 'live', persistence: identity, cursor, expiresAt: nowMs() + maxAgeMs, s: fp.s, a: fp.a }
        if (canCacheCompact(bytesOfCompact(entry), maxBytes)) cache.set(id, entry)
        return { ok: true, entry }
      }
      return { ok: true, entry: { kind: 'cold', persistence: identity, revision: '', expiresAt: nowMs() + maxAgeMs, s: fp.s, a: fp.a } }
    } finally {
      release()
    }
  }

  const rescueReadCut = async (
    jobSignal: AbortSignal,
    id: string,
    originalError: unknown,
    preStatRevision: string | undefined,
    openBound: (id: string, access: string, options?: { signal?: AbortSignal }) => Promise<unknown>,
    statFn: ((id: string, options?: { signal?: AbortSignal }) => Promise<unknown>) | undefined,
    identity: unknown,
  ): Promise<ReadCutResult> => {
    try {
      let keyRevision = preStatRevision
      if (keyRevision === undefined && statFn !== undefined) {
        try {
          const st = await statFn(id, { signal: jobSignal })
          const r = asRecord(st)?.revision
          if (typeof r === 'string' && r !== '') keyRevision = r
        } catch {
          keyRevision = undefined
        }
      }
      if (abortedOf(jobSignal)) throw new Error('aborted')
      const rawHandle = await openBound(id, 'read', { signal: jobSignal })
      if (!isHandleLike(rawHandle)) throw new Error('rescue handle invalid')
      const handle = rawHandle
      let stored: unknown
      try {
        const raw = await handle.read(0, undefined, { signal: jobSignal })
        stored = asRecord(raw)?.events
      } finally {
        await handle.close()
      }
      if (abortedOf(jobSignal)) throw new Error('aborted')
      if (!Array.isArray(stored)) throw new Error('rescue raw events invalid')
      const rawEvents = stored as SessionEvent[]
      const closers = interruptedTurnClosers(rawEvents)
      const events: SessionEvent[] = [...rawEvents, ...closers]
      if (abortedOf(jobSignal)) throw new Error('aborted')
      const fp = await runFoldAndProject(jobSignal, events)
      if (!fp.ok) return { ok: false }
      const entry: CompactEntry = {
        kind: 'cold',
        persistence: identity,
        revision: typeof keyRevision === 'string' && keyRevision !== '' ? keyRevision : '',
        expiresAt: nowMs() + maxAgeMs,
        s: fp.s,
        a: fp.a,
      }
      if (typeof keyRevision === 'string' && keyRevision !== '' && canCacheCompact(bytesOfCompact(entry), maxBytes)) cache.set(id, entry)
      return { ok: true, entry }
    } catch {
      if (abortedOf(jobSignal)) throw new Error('aborted')
      throw originalError
    }
  }

  const loadMember = async (id: string, workSignal: AbortSignal, roundBudget: { expired: boolean }, observeFn: ObserveSession): Promise<MemberOutcome> => {
    try {
      const res = await coldReads.run(
        (jobSignal: AbortSignal): Promise<ReadCutResult> => {
          if (roundBudget.expired) throw new Error('fleet-series batch budget expired')
          return readCut(jobSignal, id, observeFn)
        },
        { priority: 'foreground', signal: workSignal, waitTimeoutMs: RUN_WAIT_TIMEOUT_MS, runTimeoutMs: RUN_TIMEOUT_MS },
      )
      return outcomeFromRun(id, res)
    } catch (err) {
      return missingOutcome(id, missingForError(err))
    }
  }

  return async (request: Request): Promise<Response> => {
    cache.touch()
    const body = await readBody(request)
    if (!body.ok) return body.response
    const ids = parseIdsOf(body.body)
    if (ids === null) return failure('dsh-context/bad-request', 'ids must be an array')
    if (ids.length === 0) return reply({ ok: true, value: { members: {}, missing: {} }, unchanged: false })
    const observeFn = deps.observe ?? observeOf(c)
    if (observeFn === undefined) {
      const missingValue = buildBatchValue(ids, new Map(ids.map(id => [id, missingOutcome(id, unreadableMissing())])))
      return reply({ ok: true, value: missingValue, unchanged: false })
    }

    const workController = new AbortController()
    const onRequestAbort = (): void => {
      workController.abort()
    }
    if (request.signal.aborted) workController.abort()
    else request.signal.addEventListener('abort', onRequestAbort, { once: true })

    const roundBudget = { expired: false }
    const ready = new Map<string, MemberOutcome>()
    const budgetTimers: ReturnType<typeof setTimeout>[] = []
    const budgetPromise = new Promise<null>(resolve => {
      const t = setTimeout(() => {
        roundBudget.expired = true
        resolve(null)
      }, batchBudgetMs)
      ;(t as { unref?: () => void }).unref?.()
      budgetTimers.push(t)
    })
    const allDone = Promise.all(
      ids.map(async id => {
        const outcome = await loadMember(id, workController.signal, roundBudget, observeFn)
        ready.set(id, outcome)
        return outcome
      }),
    )
    try {
      await Promise.race([allDone, budgetPromise])
      return reply({ ok: true, value: buildBatchValue(ids, ready), unchanged: false })
    } finally {
      clearTimeout(budgetTimers[0])
      request.signal.removeEventListener('abort', onRequestAbort)
    }
  }
}

export function watchFleetSeriesChannel(ctx: Context, bounds: FoldBounds, deps: FleetSeriesChannelDeps = {}): void {
  mountPostRoute({ ctx, deps: ['connection'], path: FLEET_SERIES_ROUTE, label: 'dsh-context: fleet series route', handler: c => createFleetSeriesHandler(c, bounds, deps) })
}
