import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { ContextTimelineDetail, FileOpRecord } from '../shared/types'
import { WIRE_BYTES, textBytes } from '../shared/bytes'
import { FACTS_ROUTE } from './apiRoutes'
import { makeFactsFetchers } from './detailFetcher'
import { CANCELLED, loadAllHistory } from './historyPaging'
import { postRoute } from './route'
import { activityOfOps, mergeByDisplay, totalsOf, type FileActivity, type FileOp } from './fileActivity'
import { factsOf, detailOf, type FactsRead, type HistoryFetcher } from './timelineWire'
import { makeRetentionCache, registerRetentionCleanup } from './retention'

export interface FleetFileTarget {
  id: string
  updatedAt: number
}

export interface FleetFileActivityOptions {
  enabled?: boolean
}

export interface FleetFileActivityState {
  activity: FileActivity
  pending: boolean
  failed: number
  loaded: number
  total: number
  retry: () => void
}

export interface FleetFileActivitySource {
  id: string
  ops: readonly FileOpRecord[]
}

interface TaggedOp {
  agent: string
  op: FileOpRecord
  time: number
  index: number
}

function compareTagged(a: TaggedOp, b: TaggedOp): number {
  if (a.time !== b.time) return a.time - b.time
  if (a.agent !== b.agent) return a.agent < b.agent ? -1 : 1
  if (a.op.seq !== b.op.seq) return a.op.seq - b.op.seq
  if (a.op.path !== b.op.path) return a.op.path < b.op.path ? -1 : 1
  return a.index - b.index
}

export function aggregateFleetFileActivity(
  sources: readonly FleetFileActivitySource[],
  workspace?: string,
): FileActivity {
  const tagged: TaggedOp[] = []
  for (const source of sources) {
    if (source.ops.length === 0) continue
    for (const op of source.ops) {
      tagged.push({
        agent: source.id,
        op,
        time: op.time ?? Number.NEGATIVE_INFINITY,
        index: tagged.length,
      })
    }
  }
  tagged.sort(compareTagged)
  const ops: FileOp[] = tagged.map((taggedOp, index) => {
    const next: FileOp = { ...taggedOp.op, seq: index + 1, agent: taggedOp.agent }
    delete next.parent
    return next
  })
  const activity = activityOfOps(ops, [], null)
  if (workspace === undefined) return activity
  const merged = mergeByDisplay(activity.entries, workspace)
  return { entries: merged, totals: totalsOf(merged) }
}

type Phase = 'idle' | 'loading' | 'ready' | 'failed'

interface AgentEntry {
  id: string
  stamp: number
  phase: Phase
  ops: FileOpRecord[]
  abort?: AbortController
  generation: number
  version: number
  refs: number
}

interface ReadState {
  ops: FileOpRecord[]
  filesComplete: boolean
  rev: number
}

function entryBytesOf(entry: AgentEntry): number {
  let bytes = WIRE_BYTES.base + textBytes(entry.id)
  for (const op of entry.ops) {
    bytes += WIRE_BYTES.fileOp + textBytes(op.path) + textBytes(op.tool) + textBytes(op.detail) + textBytes(op.program)
  }
  return bytes
}

const entries = makeRetentionCache<string, AgentEntry>('fleetPreview', {
  sizeOf: entryBytesOf,
  evictable: entry => entry.refs === 0,
  onEvict: (entry) => {
    entry.generation += 1
    entry.abort?.abort()
    entry.abort = undefined
  },
})

const listeners = new Set<() => void>()

let version = 0

export function resetFleetFileActivityCache(): void {
  entries.clear()
  version += 1
}

registerRetentionCleanup(() => {
  resetFleetFileActivityCache()
})

function emit(): void {
  version += 1
  for (const listener of [...listeners]) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function getVersion(): number {
  return version
}

function stateOfRead(read: FactsRead | ContextTimelineDetail): ReadState | null {
  if ('parts' in read) {
    const files = read.parts.files
    if (files === undefined) return null
    return {
      ops: files.fileOps,
      filesComplete: files.fileOpsFloor === undefined,
      rev: read.rev,
    }
  }
  if (read.fileOps === undefined) return null
  return {
    ops: read.fileOps,
    filesComplete: read.fileOpsFloor === undefined,
    rev: read.rev,
  }
}

function entryOf(id: string): AgentEntry {
  const known = entries.get(id)
  if (known !== undefined) return known
  const entry: AgentEntry = {
    id,
    stamp: Number.NaN,
    phase: 'idle',
    ops: [],
    generation: 0,
    version: 0,
    refs: 0,
  }
  entries.set(id, entry)
  return entry
}

function cancelled(entry: AgentEntry, generation: number): boolean {
  return entry.generation !== generation
}

function fail(entry: AgentEntry, generation: number): void {
  if (cancelled(entry, generation)) return
  entry.phase = 'failed'
  entry.abort = undefined
  entry.version += 1
  emit()
}

function start(entry: AgentEntry, stamp: number, attempt: number): void {
  entry.abort?.abort()
  const controller = new AbortController()
  entry.abort = controller
  entry.generation += 1
  entry.stamp = stamp
  entry.phase = 'loading'
  entry.version += 1
  emit()
  void load(entry, stamp, entry.generation, attempt, controller)
}

function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
  })
}

async function load(
  entry: AgentEntry,
  stamp: number,
  generation: number,
  attempt: number,
  controller: AbortController,
): Promise<void> {
  const facts = makeFactsFetchers(entry.id, controller.signal)
  if (facts === undefined) {
    fail(entry, generation)
    return
  }
  let read: FactsRead | ContextTimelineDetail | null
  try {
    read = await postRoute(
      FACTS_ROUTE,
      { sessionId: entry.id, parts: ['files'] },
      value => factsOf(value) ?? detailOf(value),
      { label: 'fleet-files', signal: controller.signal },
    )
  } catch {
    fail(entry, generation)
    return
  }
  if (cancelled(entry, generation)) return
  const state = read === null ? null : stateOfRead(read)
  if (state === null) {
    fail(entry, generation)
    return
  }
  const hadOps = entry.ops.length > 0
  const complete = state.filesComplete
  if (complete || !hadOps) {
    entry.ops = state.ops
    entries.reweight(entry.id)
  }
  entry.phase = complete ? 'ready' : 'loading'
  entry.version += 1
  emit()
  if (complete) {
    entry.abort = undefined
    return
  }
  const history = facts.history as HistoryFetcher
  const options = { rev: state.rev, cancelled: () => cancelled(entry, generation) }
  let files: FileOpRecord[] | typeof CANCELLED | null
  try {
    files = await loadAllHistory<FileOpRecord>(history, 'files', options)
  } catch {
    fail(entry, generation)
    return
  }
  if (files === CANCELLED) return
  if (files === null) {
    if (attempt < 2) {
      await waitForRetry(80 * (attempt + 1), controller.signal)
      if (controller.signal.aborted || cancelled(entry, generation)) return
      start(entry, stamp, attempt + 1)
      return
    }
    fail(entry, generation)
    return
  }
  /* v8 ignore next 1 */
  if (cancelled(entry, generation)) return
  entry.ops = files
  entries.reweight(entry.id)
  entry.phase = 'ready'
  entry.version += 1
  entry.abort = undefined
  emit()
}

function ensure(entry: AgentEntry, stamp: number): void {
  if (entry.stamp !== stamp) {
    start(entry, stamp, 0)
    return
  }
  if (entry.phase === 'idle') start(entry, stamp, 0)
}

function retain(id: string, stamp: number): () => void {
  const entry = entryOf(id)
  entry.refs += 1
  ensure(entry, stamp)
  return () => {
    entry.refs -= 1
    if (entry.refs > 0) return
    entry.generation += 1
    entry.abort?.abort()
    entry.abort = undefined
    if (entry.phase === 'loading') entry.phase = 'idle'
    entries.trim()
  }
}

export function useFleetFileActivity(
  targets: readonly FleetFileTarget[],
  options: FleetFileActivityOptions = {},
): FleetFileActivityState {
  useSyncExternalStore(subscribe, getVersion)
  const enabled = options.enabled !== false
  const held = useRef(new Map<string, { stamp: number; release: () => void }>())
  const targetsRef = useRef(targets)
  targetsRef.current = targets
  const key = targets.map(target => `${target.id}@${target.updatedAt}`).join('\n')
  useEffect(() => {
    if (!enabled) {
      for (const active of held.current.values()) active.release()
      held.current.clear()
      return
    }
    const wanted = new Map<string, number>()
    for (const target of targets) wanted.set(target.id, target.updatedAt)
    for (const [id, active] of held.current) {
      if (wanted.get(id) === active.stamp) continue
      active.release()
      held.current.delete(id)
    }
    for (const target of targets) {
      if (held.current.has(target.id)) continue
      held.current.set(target.id, { stamp: target.updatedAt, release: retain(target.id, target.updatedAt) })
    }
  }, [key, enabled])
  useEffect(() => () => {
    for (const active of held.current.values()) active.release()
    held.current.clear()
  }, [])
  const retry = useCallback(() => {
    for (const target of targetsRef.current) {
      const entry = entries.get(target.id)
      if (entry?.phase !== 'failed' || entry.refs === 0) continue
      start(entry, entry.stamp, 0)
    }
  }, [])
  const rows = enabled ? targets.map(target => entries.get(target.id)) : []
  let pending = false
  let failed = 0
  let loaded = 0
  let signature = ''
  for (let index = 0; index < rows.length; index++) {
    const target = targets[index]
    const entry = rows[index]
    if (entry === undefined || entry.phase === 'idle' || entry.phase === 'loading') pending = true
    if (entry?.phase === 'failed') failed += 1
    if (entry?.phase === 'ready') loaded += 1
    signature += `${target.id}@${target.updatedAt}:${entry === undefined ? '-' : `${entry.stamp}:${entry.version}`}|`
  }
  const activity = useMemo(() => {
    const sources: FleetFileActivitySource[] = []
    for (let index = 0; index < rows.length; index++) {
      const entry = rows[index]
      if (entry === undefined || entry.ops.length === 0) continue
      sources.push({ id: entry.id, ops: entry.ops })
    }
    return aggregateFleetFileActivity(sources)
  }, [signature])
  return { activity, pending, failed, loaded, total: enabled ? targets.length : 0, retry }
}
