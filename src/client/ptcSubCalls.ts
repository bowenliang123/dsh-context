import {countableToolName, nonEmptyStringOf, ptcRootCallIdOf, ptcSubCallIdOf} from '../shared/ptcEvents'
import type {ConversationNodeLike} from './seats'

export interface PtcSubError {
  name?: string
  code?: string
  reason?: string
}

export interface SubCallNode {
  key: string
  name: string
  argsRaw: unknown
  interrupted: boolean
  isError: boolean
  content: readonly unknown[]
  error?: PtcSubError
  startTime?: number
  endTime?: number
  children: SubCallNode[]
}

export interface PagePtcEvent {
  type: 'tool/ptc-dispatch-start' | 'tool/ptc-dispatch'
  seq: number
  time?: number
  data: Record<string, unknown>
}

const PAGE_SUB_CALLS_MAX = 2000
const PAGE_SUB_DEPTH_MAX = 32
const UI_SUB_DEPTH_MAX = 8
const UI_SUB_CALLS_MAX = 2000
const SUB_CACHE_CHARS_MAX = 500_000

interface PageSubRecord {
  callId: string
  parentCallId: string
  name: string
  argsRaw: string
  startSeq?: number
  startTime?: number
  settleSeq?: number
  endTime?: number
  content: readonly unknown[]
  isError: boolean
  meta?: unknown
  error?: PtcSubError
}

function jsonArgsOf(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value ?? null)
  } catch {
    return ''
  }
}

function finiteNumberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function ptcErrorOf(value: unknown): PtcSubError | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const name = nonEmptyStringOf(raw.name)
  const code = nonEmptyStringOf(raw.code)
  const reason = nonEmptyStringOf(raw.reason)
  if (name === undefined && code === undefined && reason === undefined) return undefined
  return {...(name !== undefined ? {name} : {}), ...(code !== undefined ? {code} : {}), ...(reason !== undefined ? {reason} : {})}
}

function baseSubFields(subCallId: string, data: Record<string, unknown>, rootCallId: string): Pick<PageSubRecord, 'callId' | 'parentCallId' | 'name' | 'argsRaw'> {
  return {callId: subCallId, parentCallId: nonEmptyStringOf(data.parentCallId) ?? rootCallId, name: nonEmptyStringOf(data.name) ?? '?', argsRaw: jsonArgsOf(data.arguments)}
}

function recSortKey(rec: PageSubRecord): number {
  return rec.startSeq ?? rec.settleSeq ?? 0
}

function wouldCycle(parent: string, child: string, parentByChild: ReadonlyMap<string, string>): boolean {
  let cursor: string | undefined = parent
  const seen = new Set<string>()
  for (let steps = 0; cursor !== undefined && steps <= PAGE_SUB_DEPTH_MAX; steps++) {
    if (cursor === child || seen.has(cursor)) return true
    seen.add(cursor)
    cursor = parentByChild.get(cursor)
  }
  return cursor !== undefined
}

function pageRecordBlock(rec: PageSubRecord, kids: readonly ConversationNodeLike[]): ConversationNodeLike {
  const withKids = kids.length > 0 ? {subCalls: kids} : {}
  if (rec.settleSeq !== undefined) {
    return {
      kind: 'tool-result',
      seq: rec.settleSeq,
      time: rec.endTime ?? rec.settleSeq,
      callId: rec.callId,
      call: {name: rec.name, argsRaw: rec.argsRaw},
      callTime: rec.startTime ?? null,
      content: rec.content,
      isError: rec.isError,
      ...(rec.meta !== undefined ? {meta: rec.meta} : {}),
      ...(rec.error !== undefined ? {error: rec.error} : {}),
      ...withKids,
    }
  }
  return {
    kind: 'tool-result',
    seq: rec.startSeq ?? 0,
    callId: rec.callId,
    call: {name: rec.name, argsRaw: rec.argsRaw},
    callTime: rec.startTime ?? null,
    content: [],
    isError: true,
    error: {name: 'Interrupted', code: 'interrupted'},
    ...withKids,
  }
}

function buildRootSubCalls(records: readonly PageSubRecord[], rootCallId: string): {nodes: ConversationNodeLike[]; truncated: boolean} {
  const sorted = [...records].sort((a, b) => recSortKey(a) - recSortKey(b) || (a.callId < b.callId ? -1 : a.callId > b.callId ? 1 : 0))
  const byId = new Map<string, PageSubRecord>()
  const parentByChild = new Map<string, string>()
  const kidsByParent = new Map<string, PageSubRecord[]>()
  for (const rec of sorted) {
    if (byId.has(rec.callId) || !countableToolName(rec.callId)) continue
    let parent = rec.parentCallId
    if (parent === rec.callId || wouldCycle(parent, rec.callId, parentByChild) || (!byId.has(parent) && parent !== rootCallId)) parent = rootCallId
    byId.set(rec.callId, rec)
    parentByChild.set(rec.callId, parent)
    const list = kidsByParent.get(parent) ?? []
    list.push(rec)
    kidsByParent.set(parent, list)
  }
  const stats = {truncated: false}
  const emit = (parentId: string, depth: number): ConversationNodeLike[] => {
    if (depth > PAGE_SUB_DEPTH_MAX) {
      stats.truncated = true
      return []
    }
    const out: ConversationNodeLike[] = []
    for (const rec of kidsByParent.get(parentId) ?? []) {
      out.push(pageRecordBlock(rec, emit(rec.callId, depth + 1)))
    }
    return out
  }
  return {nodes: emit(rootCallId, 0), truncated: stats.truncated}
}

function recordsOfRoot(events: readonly PagePtcEvent[], rootCallId: string): {records: PageSubRecord[]; capped: boolean} {
  const byId = new Map<string, PageSubRecord>()
  let capped = false
  const sorted = [...events].sort((a, b) => a.seq - b.seq)
  for (const ev of sorted) {
    const data = ev.data
    const subCallId = ptcSubCallIdOf(data)
    if (subCallId === undefined || subCallId === rootCallId) continue
    const existing = byId.get(subCallId)
    if (ev.type === 'tool/ptc-dispatch-start') {
      if (existing !== undefined) continue
      if (byId.size >= PAGE_SUB_CALLS_MAX) {
        capped = true
        continue
      }
      byId.set(subCallId, {...baseSubFields(subCallId, data, rootCallId), startSeq: ev.seq, ...(finiteNumberOf(ev.time) !== undefined ? {startTime: ev.time} : {}), content: [], isError: false})
      continue
    }
    const content = Array.isArray(data.content) ? (data.content as readonly unknown[]) : []
    const meta = data.meta
    const error = ptcErrorOf(data.error)
    if (existing !== undefined) {
      existing.settleSeq = ev.seq
      const endTime = finiteNumberOf(ev.time)
      if (endTime !== undefined) existing.endTime = endTime
      existing.content = content
      existing.isError = data.isError === true
      if (meta !== undefined) existing.meta = meta
      if (error !== undefined) existing.error = error
      continue
    }
    if (byId.size >= PAGE_SUB_CALLS_MAX) {
      capped = true
      continue
    }
    byId.set(subCallId, {
      ...baseSubFields(subCallId, data, rootCallId),
      settleSeq: ev.seq,
      ...(finiteNumberOf(ev.time) !== undefined ? {endTime: ev.time} : {}),
      content,
      isError: data.isError === true,
      ...(meta !== undefined ? {meta} : {}),
      ...(error !== undefined ? {error} : {}),
    })
  }
  return {records: [...byId.values()], capped}
}

export function attachPageSubCalls(events: readonly PagePtcEvent[], nodes: Map<number, ConversationNodeLike>, callByResultSeq: ReadonlyMap<number, string>): void {
  if (events.length === 0 || callByResultSeq.size === 0) return
  const seqsByRoot = new Map<string, number[]>()
  for (const [seq, callId] of callByResultSeq) {
    if (callId === '__proto__' || !nodes.has(seq)) continue
    const list = seqsByRoot.get(callId) ?? []
    list.push(seq)
    seqsByRoot.set(callId, list)
  }
  const eventsByRoot = new Map<string, PagePtcEvent[]>()
  for (const ev of events) {
    const rootCallId = ptcRootCallIdOf(ev.data)
    if (rootCallId === undefined || !seqsByRoot.has(rootCallId)) continue
    const list = eventsByRoot.get(rootCallId) ?? []
    list.push(ev)
    eventsByRoot.set(rootCallId, list)
  }
  for (const [rootCallId, list] of eventsByRoot) {
    const {records, capped} = recordsOfRoot(list, rootCallId)
    if (records.length === 0) continue
    const built = buildRootSubCalls(records, rootCallId)
    if (built.nodes.length === 0) continue
    for (const seq of seqsByRoot.get(rootCallId) ?? []) {
      const node = nodes.get(seq)
      if (node !== undefined) nodes.set(seq, {...node, subCalls: built.nodes, ...(capped || built.truncated ? {subCallsTruncated: true} : {})})
    }
  }
}

interface NodeBase {
  node: Omit<SubCallNode, 'children'>
  rawChildren: readonly unknown[]
}

function subNodeBaseOf(raw: unknown): NodeBase | null {
  if (raw === null || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const rawChildren = Array.isArray(r.subCalls) ? (r.subCalls as readonly unknown[]) : []
  const callId = nonEmptyStringOf(r.callId)
  const key = callId ?? (finiteNumberOf(r.seq) !== undefined ? String(r.seq) : '?')
  if (r.kind !== 'tool-result') {
    const name = nonEmptyStringOf(r.name)
    if (name === undefined) return null
    return {
      rawChildren,
      node: {
        key,
        name,
        argsRaw: r.argsRaw,
        interrupted: true,
        isError: true,
        content: [],
        error: ptcErrorOf(r.error) ?? {name: 'Interrupted', code: 'interrupted'},
        ...(finiteNumberOf(r.time) !== undefined ? {startTime: r.time as number} : {}),
      },
    }
  }
  const call = r.call !== null && typeof r.call === 'object' ? (r.call as Record<string, unknown>) : null
  const name = nonEmptyStringOf(call?.name) ?? nonEmptyStringOf(r.name) ?? '?'
  const error = ptcErrorOf(r.error)
  const interrupted = error?.code === 'interrupted' || error?.name === 'Interrupted'
  const startTime = finiteNumberOf(r.callTime)
  const endTime = finiteNumberOf(r.time)
  return {
    rawChildren,
    node: {
      key,
      name,
      argsRaw: call?.argsRaw ?? r.argsRaw,
      interrupted,
      isError: r.isError === true || interrupted,
      content: Array.isArray(r.content) ? (r.content as readonly unknown[]) : [],
      ...(error !== undefined ? {error} : {}),
      ...(startTime !== undefined ? {startTime} : {}),
      ...(endTime !== undefined ? {endTime} : {}),
    },
  }
}

export function normalizeSubCalls(blocks: readonly unknown[], convTruncated = false): {nodes: SubCallNode[]; total: number; truncated: boolean} {
  const seen = new Set<object>()
  const state = {count: 0, truncated: convTruncated}
  const walk = (list: readonly unknown[], depth: number): SubCallNode[] => {
    const out: SubCallNode[] = []
    for (const raw of list) {
      if (state.count >= UI_SUB_CALLS_MAX) {
        state.truncated = true
        break
      }
      if (raw === null || typeof raw !== 'object') continue
      if (seen.has(raw)) {
        state.truncated = true
        continue
      }
      seen.add(raw)
      const base = subNodeBaseOf(raw)
      if (base === null) continue
      let children: SubCallNode[] = []
      if (base.rawChildren.length > 0) {
        if (depth < UI_SUB_DEPTH_MAX) children = walk(base.rawChildren, depth + 1)
        else state.truncated = true
      }
      state.count += 1
      out.push({...base.node, children})
    }
    return out
  }
  return {nodes: walk(blocks, 0), total: state.count, truncated: state.truncated}
}

export function isProgramToolName(name: string | undefined): boolean {
  return name === 'run_code' || name === 'cua_run_code'
}

export function subCallsWithinCacheSize(subCalls: readonly unknown[]): boolean {
  try {
    return JSON.stringify(subCalls).length <= SUB_CACHE_CHARS_MAX
  } catch {
    return false
  }
}

export interface CallSubCalls {
  subCalls: readonly unknown[]
  truncated: boolean
}

export function subCallsIndexOf(nodes: Iterable<ConversationNodeLike>): Map<string, CallSubCalls> {
  const out = new Map<string, CallSubCalls>()
  for (const node of nodes) {
    if (node.kind !== 'tool-result' || typeof node.callId !== 'string' || node.callId === '') continue
    out.set(node.callId, {subCalls: Array.isArray(node.subCalls) ? node.subCalls : [], truncated: node.subCallsTruncated === true})
  }
  return out
}
