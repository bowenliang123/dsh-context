import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { ContextTimelineDetail, FileOpRecord, SurfaceNode } from '../shared/types'
import { WIRE_BYTES } from '../shared/bytes'
import { FACTS_ROUTE } from './apiRoutes'
import { makeFactsFetchers } from './detailFetcher'
import { CANCELLED, loadAllHistory } from './historyPaging'
import { postRoute } from './route'
import { activityOfOps, mergeByDisplay, totalsOf, type FileActivity } from './fileActivity'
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
  archive: readonly SurfaceNode[]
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
    const activity = activityOfOps(source.ops, source.archive, null)
    for (const entry of activity.entries) {
      for (const op of entry.ops) {
        tagged.push({
          agent: source.id,
          op,
          time: op.time ?? Number.NEGATIVE_INFINITY,
          index: tagged.length,
        })
      }
    }
  }
  tagged.sort(compareTagged)
  const ops: FileOpRecord[] = tagged.map((taggedOp, index) => {
    const next: FileOpRecord = { ...taggedOp.op, seq: index + 1 }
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
  archive: SurfaceNode[]
  generation: number
  version: number
  refs: number
}

interface ReadState {
  ops: FileOpRecord[]
  archive: SurfaceNode[]
  filesComplete: boolean
  archiveComplete: boolean
  rev: number
}

const entries = makeRetentionCache<string, AgentEntry>('fleetPreview', {
  sizeOf: entry => WIRE_BYTES.base + entry.ops.length * WIRE_BYTES.fileOp + entry.archive.length * WIRE_BYTES.node,
  evictable: entry => entry.refs === 0,
  onEvict: (entry) => { entry.generation += 1 },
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
    const nodes = read.parts.nodes
    return {
      ops: files.fileOps,
      archive: nodes?.archive ?? [],
      filesComplete: files.fileOpsFloor === undefined,
      archiveComplete: nodes !== undefined && nodes.archiveFloor === undefined,
      rev: read.rev,
    }
  }
  if (read.fileOps === undefined) return null
  return {
    ops: read.fileOps,
    archive: read.archive,
    filesComplete: read.fileOpsFloor === undefined,
    archiveComplete: read.archiveFloor === undefined,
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
    archive: [],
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
  entry.version += 1
  emit()
}

function start(entry: AgentEntry, stamp: number, attempt: number): void {
  entry.generation += 1
  entry.stamp = stamp
  entry.phase = 'loading'
  entry.version += 1
  emit()
  void load(entry, stamp, entry.generation, attempt)
}

async function load(entry: AgentEntry, stamp: number, generation: number, attempt: number): Promise<void> {
  const facts = makeFactsFetchers(entry.id)
  if (facts === undefined) {
    fail(entry, generation)
    return
  }
  let read: FactsRead | ContextTimelineDetail | null
  try {
    read = await postRoute(
      FACTS_ROUTE,
      { sessionId: entry.id, parts: ['files', 'nodes'], window: { nodesTail: 1 } },
      value => factsOf(value) ?? detailOf(value),
      { label: 'fleet-files' },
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
  entry.ops = state.ops
  entry.archive = state.archive
  entries.reweight(entry.id)
  const complete = state.filesComplete && state.archiveComplete
  entry.phase = complete ? 'ready' : 'loading'
  entry.version += 1
  emit()
  if (complete) return
  const history = facts.history as HistoryFetcher
  const options = { rev: state.rev, cancelled: () => cancelled(entry, generation) }
  let files: FileOpRecord[] | typeof CANCELLED | null = state.filesComplete ? state.ops : null
  let archive: SurfaceNode[] | typeof CANCELLED | null = state.archiveComplete ? state.archive : null
  try {
    files ??= await loadAllHistory<FileOpRecord>(history, 'files', options)
    archive ??= await loadAllHistory<SurfaceNode>(history, 'archive', options)
  } catch {
    fail(entry, generation)
    return
  }
  if (files === CANCELLED || archive === CANCELLED) return
  if (files === null || archive === null) {
    if (attempt < 2) {
      await new Promise(resolve => setTimeout(resolve, 80 * (attempt + 1)))
      if (cancelled(entry, generation)) return
      start(entry, stamp, attempt + 1)
      return
    }
    fail(entry, generation)
    return
  }
  /* v8 ignore next 1 */
  if (cancelled(entry, generation)) return
  entry.ops = files
  entry.archive = archive
  entries.reweight(entry.id)
  entry.phase = 'ready'
  entry.version += 1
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
      sources.push({ id: entry.id, ops: entry.ops, archive: entry.archive })
    }
    return aggregateFleetFileActivity(sources)
  }, [signature])
  return { activity, pending, failed, loaded, total: enabled ? targets.length : 0, retry }
}
