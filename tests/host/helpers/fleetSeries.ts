import type { Context } from '@deepseek-ai/cordis'
import { interruptedTurnClosers, type SessionEvent } from '@deepseek-ai/dsh-session'
import { makeColdReadGate, type ColdReadGate, type ColdReadGateOptions, type ColdRunResult, type HeapReading } from '../../../src/host/coldRead'
import { historyBounds, resolveBounds, type FoldBounds } from '../../../src/host/config'
import { foldLog } from '../../../src/host/detailShadow'
import { mergeIntervals } from '../../../src/host/fleetSeries'
import type { ObserveSession } from '../../../src/host/postRoute'

const nativeSetTimeout = globalThis.setTimeout.bind(globalThis)
const EMPTY_MAP = new Map<string, unknown>()

export const TEST_BOUNDS: FoldBounds = resolveBounds({})
export const LOW_HEAP: HeapReading = { used: 10, limit: 1000 }
export const HIGH_HEAP: HeapReading = { used: 90, limit: 100 }

export type RouteHandler = (request: Request) => Response | Promise<Response>

export interface MockScopeBundle {
  ctx: Context
  routes: Map<string, RouteHandler>
  services: Map<string, unknown>
  disposeAll(): void
}

export interface WireMember {
  s: [number, number][]
  a: [number, number][]
}

export interface WireMissing {
  reason: string
  retryAfterMs: number
}

export interface EnvelopeWire {
  ok: boolean
  value: { members: Record<string, WireMember>; missing: Record<string, WireMissing> }
  error: { code: string } | undefined
}

export function noopDispose(): void {}

export function withDispose(obs: Record<string, unknown>, dispose: () => void): Record<string, unknown> {
  Object.defineProperty(obs, Symbol.dispose, { value: dispose, enumerable: false, configurable: true, writable: true })
  return obs
}

export function counterDisposer(counter: { inc(): number }): () => void {
  return () => {
    counter.inc()
  }
}

export function lowHeapReading(): HeapReading {
  return { ...LOW_HEAP }
}

export function highHeapReading(): HeapReading {
  return { ...HIGH_HEAP }
}

export function makeMockScope(initialServices: Record<string, unknown> = {}): MockScopeBundle {
  const routes = new Map<string, RouteHandler>()
  const services = new Map<string, unknown>(Object.entries(initialServices))
  const disposers: (() => void)[] = []
  let disposed = false
  const connection = {
    fetch: {
      register(route: { path: string; fetch: RouteHandler }): () => void {
        routes.set(route.path, route.fetch)
        return () => {
          routes.delete(route.path)
        }
      },
    },
  }
  const scope = {
    get(name: string): unknown {
      if (name === 'connection') return connection
      return services.get(name)
    },
    inject(_deps: readonly string[], fn: (c: unknown) => unknown): unknown {
      const result = fn(scope)
      if (typeof result === 'function') disposers.push(result as () => void)
      return noopDispose
    },
    effect(fn: () => (() => void) | void, _label?: string): unknown {
      const result = fn()
      if (typeof result === 'function') disposers.push(result)
      return noopDispose
    },
  }
  return {
    ctx: scope as unknown as Context,
    routes,
    services,
    disposeAll(): void {
      if (disposed) return
      disposed = true
      for (let i = disposers.length - 1; i >= 0; i--) {
        const dispose = disposers[i]
        if (dispose !== undefined) dispose()
      }
      disposers.length = 0
    },
  }
}

export function validEvents(steps = 40): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = []
  const t0 = 1700000000000
  for (let i = 1; i <= steps; i++) {
    events.push({ type: 'step/start', seq: events.length + 1, time: t0 + i * 100, data: { turn: i, step: 1 } })
    events.push({
      type: 'assistant/message',
      seq: events.length + 1,
      time: t0 + i * 100 + 20,
      data: { turn: i, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: `ok ${i}` }] }, usage: { inputTokens: 20, outputTokens: 5 } },
    })
    events.push({ type: 'step/end', seq: events.length + 1, time: t0 + i * 100 + 30, data: { turn: i, step: 1 } })
  }
  return events
}

export function openTailRawEvents(): Record<string, unknown>[] {
  const base = validEvents(40)
  const t = 1700000100000
  return [
    ...base,
    { type: 'turn/start', seq: base.length + 1, time: t, data: { turn: 50 } },
    { type: 'step/start', seq: base.length + 2, time: t + 10, data: { turn: 50, step: 1 } },
    {
      type: 'assistant/message',
      seq: base.length + 3,
      time: t + 20,
      data: { turn: 50, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'unfinished' }] }, usage: { inputTokens: 12, outputTokens: 3 } },
    },
  ]
}

export function openTailWithClosers(): SessionEvent[] {
  const raw = openTailRawEvents() as unknown as SessionEvent[]
  return [...raw, ...interruptedTurnClosers(raw)]
}

export async function groundTruthSeries(events: readonly unknown[]): Promise<{ s: [number, number][]; a: [number, number][] }> {
  const folded = await foldLog(events, historyBounds(TEST_BOUNDS))
  const s: [number, number][] = []
  for (const r of folded.state.requests) s.push([r.time, r.total])
  return { s, a: mergeIntervals(folded.state.spans) }
}

export function okObservation(revision = 'R1', steps = 40): Record<string, unknown> {
  return { source: 'prepared', revision, header: { createdAt: 1700000000000 }, events: validEvents(steps), [Symbol.dispose]: noopDispose }
}

export function liveObservation(cursor: number, steps = 40, onDispose?: () => void): Record<string, unknown> {
  return { source: 'live', cursor, events: validEvents(steps), [Symbol.dispose]: onDispose ?? noopDispose }
}

export function lazyEventsObservation(revision: string, onEventsRead: () => void, steps = 40): Record<string, unknown> {
  return {
    source: 'prepared',
    revision,
    header: { createdAt: 1700000000000 },
    get events(): Record<string, unknown>[] {
      onEventsRead()
      return validEvents(steps)
    },
    [Symbol.dispose]: noopDispose,
  }
}

async function defaultAdmit<T>(read: () => Promise<T>): Promise<T> {
  return read()
}

async function defaultPassRun<T>(read: (signal: AbortSignal) => Promise<T>): Promise<ColdRunResult<T>> {
  return { kind: 'value', value: await read(new AbortController().signal) }
}

export function passThroughGate(run?: ColdReadGate['run']): ColdReadGate {
  return { admit: defaultAdmit, run: run ?? defaultPassRun }
}

export function realColdReadGate(options?: ColdReadGateOptions): ColdReadGate {
  return makeColdReadGate(lowHeapReading, { maxConcurrent: 1, ...options })
}

export function constantObserve(value: unknown): ObserveSession {
  return async () => value
}

export function rejectingObserve(error: unknown): ObserveSession {
  return async () => {
    throw error
  }
}

export function codedError(code: string, message = 'simulated failure'): Error {
  return Object.assign(new Error(message), { code })
}

export function fixedNow(value: number): () => number {
  return () => value
}

export function fixedHeap(used: number, limit: number): () => HeapReading {
  return () => ({ used, limit })
}

export function makeCounter(): { inc(): number; value(): number } {
  let count = 0
  return {
    inc(): number {
      count++
      return count
    },
    value(): number {
      return count
    },
  }
}

export function noStatResult(): unknown {
  return EMPTY_MAP.get('no-stat')
}

export function sessionsWithLive(ids: readonly string[]): { get(id: string): unknown } {
  const live = new Set(ids)
  return {
    get(id: string): unknown {
      return live.has(id) ? { id } : EMPTY_MAP.get(id)
    },
  }
}

export interface MockPersistenceOptions {
  identity?: string
  revisionFor?: (id: string, statCall: number) => unknown
  openRawEvents?: (id: string) => unknown
  openError?: unknown
  readError?: unknown
  invalidHandle?: boolean
  includeStat?: boolean
  includeOpen?: boolean
  onStat?: () => void
  onOpen?: () => void
  onClose?: () => void
  onRead?: () => void
}

export function makeMockPersistence(options: MockPersistenceOptions = {}): { persistence: Record<string, unknown>; stats: { statCalls: number; openCalls: number; closeCalls: number } } {
  const stats = { statCalls: 0, openCalls: 0, closeCalls: 0 }
  const revisionFor = options.revisionFor ?? ((id: string) => ({ revision: `REV-${id}` }))
  const openRawEvents = options.openRawEvents ?? (() => validEvents(40))
  const onStat = options.onStat
  const onOpen = options.onOpen
  const onClose = options.onClose
  const onRead = options.onRead
  const persistence: Record<string, unknown> = { identity: options.identity ?? 'PERSIST-1' }
  if (options.includeStat !== false) {
    persistence.stat = async (id: string, _opts?: { signal?: AbortSignal }): Promise<unknown> => {
      stats.statCalls++
      if (onStat !== undefined) onStat()
      return revisionFor(id, stats.statCalls)
    }
  }
  if (options.includeOpen !== false) {
    persistence.open = async (id: string, _access: string, _opts?: { signal?: AbortSignal }): Promise<unknown> => {
      stats.openCalls++
      if (onOpen !== undefined) onOpen()
      if (options.openError !== undefined) throw options.openError
      if (options.invalidHandle === true) return { notAHandle: true }
      return {
        async read(_offset: number, _limit?: number, _opts?: { signal?: AbortSignal }): Promise<unknown> {
          if (onRead !== undefined) onRead()
          if (options.readError !== undefined) throw options.readError
          return { events: openRawEvents(id) }
        },
        async close(): Promise<void> {
          stats.closeCalls++
          if (onClose !== undefined) onClose()
        },
      }
    }
  }
  return { persistence, stats }
}

export function makePost(body: unknown, signal?: AbortSignal): Request {
  const init: RequestInit = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
  if (signal !== undefined) init.signal = signal
  return new Request('http:localhost/api/dsh-context/fleet-series', init)
}

export function makeRawPost(raw: string, signal?: AbortSignal): Request {
  const init: RequestInit = { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw }
  if (signal !== undefined) init.signal = signal
  return new Request('http:localhost/api/dsh-context/fleet-series', init)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseMember(value: unknown): WireMember | undefined {
  if (!isRecord(value) || !Array.isArray(value.s) || !Array.isArray(value.a)) return undefined
  const s: [number, number][] = []
  for (const point of value.s) {
    if (Array.isArray(point) && point.length === 2) s.push([Number(point[0]), Number(point[1])])
  }
  const a: [number, number][] = []
  for (const span of value.a) {
    if (Array.isArray(span) && span.length === 2) a.push([Number(span[0]), Number(span[1])])
  }
  return { s, a }
}

export async function readEnvelope(response: Response): Promise<EnvelopeWire> {
  const raw: unknown = await response.json()
  const root = isRecord(raw) ? raw : {}
  const valueRec = isRecord(root.value) ? root.value : {}
  const members: Record<string, WireMember> = {}
  const missing: Record<string, WireMissing> = {}
  if (isRecord(valueRec.members)) {
    for (const [key, entry] of Object.entries(valueRec.members)) {
      const parsed = parseMember(entry)
      if (parsed !== undefined) Object.defineProperty(members, key, { value: parsed, enumerable: true, writable: true, configurable: true })
    }
  }
  if (isRecord(valueRec.missing)) {
    for (const [key, entry] of Object.entries(valueRec.missing)) {
      if (isRecord(entry))
        Object.defineProperty(missing, key, { value: { reason: String(entry.reason), retryAfterMs: Number(entry.retryAfterMs) }, enumerable: true, writable: true, configurable: true })
    }
  }
  const errorRec = isRecord(root.error) ? root.error : undefined
  return { ok: root.ok === true, value: { members, missing }, error: errorRec === undefined ? undefined : { code: String(errorRec.code) } }
}

export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    nativeSetTimeout(resolve, ms)
  })
}

export function installTimerTracker(): { pending(): number; restore(): void } {
  const origSet = globalThis.setTimeout
  const origClear = globalThis.clearTimeout
  const active = new Set<ReturnType<typeof setTimeout>>()
  const wrappedSet = function (callback: (...args: never[]) => void, ms?: number, ...rest: never[]): ReturnType<typeof setTimeout> {
    const ref: { handle?: ReturnType<typeof setTimeout> } = {}
    const wrapped = (...args: never[]): void => {
      if (ref.handle !== undefined) active.delete(ref.handle)
      callback(...args)
    }
    const handle = origSet(wrapped, ms, ...rest)
    ref.handle = handle
    active.add(handle)
    return handle
  }
  const wrappedClear = function (handle?: ReturnType<typeof setTimeout>): void {
    if (handle !== undefined) active.delete(handle)
    origClear(handle)
  }
  globalThis.setTimeout = wrappedSet as unknown as typeof globalThis.setTimeout
  globalThis.clearTimeout = wrappedClear as unknown as typeof globalThis.clearTimeout
  let restored = false
  return {
    pending(): number {
      return active.size
    },
    restore(): void {
      if (restored) return
      restored = true
      globalThis.setTimeout = origSet
      globalThis.clearTimeout = origClear
    },
  }
}
