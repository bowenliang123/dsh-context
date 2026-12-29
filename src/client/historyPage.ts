import {useSyncExternalStore} from 'react'
import {canonicalPtcEventType} from '../shared/ptcEvents'
import type {HeaderEpochContent} from '../shared/types'
import {sessionAddressOf} from './dshFaces'
import {attachPageSubCalls, subCallsIndexOf, subCallsWithinCacheSize, type CallSubCalls, type PagePtcEvent} from './ptcSubCalls'
import {makeRetentionCache} from './retention'
import {watchRemoteChild, type ClientCtx, type ContentFetcher, type ConversationNodeLike, type HeaderFetcher, type HistoryEntryLike, type SessionAddressLike, type SessionPageMethod} from './services'

function eventOf(entry: unknown): {type: string; seq: number; time?: number; data: Record<string, unknown>} | null {
  if (entry === null || typeof entry !== 'object') return null
  const inner = (entry as HistoryEntryLike).event ?? entry
  if (typeof inner !== 'object') return null
  const e = inner as {type?: unknown; seq?: unknown; time?: unknown; data?: unknown}
  if (typeof e.type !== 'string' || typeof e.seq !== 'number' || !Number.isFinite(e.seq)) return null
  const data = e.data !== null && typeof e.data === 'object' ? (e.data as Record<string, unknown>) : {}
  return {type: e.type, seq: e.seq, ...(typeof e.time === 'number' && Number.isFinite(e.time) ? {time: e.time} : {}), data}
}

function textOf(blocks: unknown): string | null {
  if (!Array.isArray(blocks)) return null
  let out = ''
  for (const b of blocks) {
    const text = b !== null && typeof b === 'object' ? (b as {type?: unknown; text?: unknown}).text : undefined
    if (typeof text === 'string') out += text
  }
  return out.trim() === '' ? null : out
}

function systemContentOf(blocks: unknown): {system: string; systemBlocks: Array<{text: string}>} | null {
  if (!Array.isArray(blocks)) return null
  let system = ''
  const systemBlocks: Array<{text: string}> = []
  for (const block of blocks) {
    const text = block !== null && typeof block === 'object' ? (block as {type?: unknown; text?: unknown}).text : undefined
    if (typeof text !== 'string') continue
    system += text
    systemBlocks.push({text})
  }
  return systemBlocks.length > 0 ? {system, systemBlocks} : null
}

function assistantBlockOf(block: unknown): Record<string, unknown> {
  const b = block !== null && typeof block === 'object' ? (block as {type?: unknown; text?: unknown; attachment?: unknown; id?: unknown; name?: unknown; arguments?: unknown}) : null
  switch (b?.type) {
    case 'text':
    case 'reasoning':
      return {kind: b.type, ...(typeof b.text === 'string' ? {text: b.text} : {})}
    case 'image':
      return {kind: 'image', ...(b.attachment !== undefined ? {attachment: b.attachment} : {})}
    case 'tool-call':
      return {kind: 'tool-call', ...(typeof b.id === 'string' && b.id !== '' ? {callId: b.id} : {}), name: typeof b.name === 'string' ? b.name : '?', argsRaw: b.arguments}
    default:
      return block !== null && typeof block === 'object' ? (block as Record<string, unknown>) : {value: block}
  }
}

function messageFieldOf(data: Record<string, unknown>): Record<string, unknown> | null {
  return data.message !== null && typeof data.message === 'object' ? (data.message as Record<string, unknown>) : null
}

export function pageNodesOf(entries: readonly unknown[]): Map<number, ConversationNodeLike> {
  const nodes = new Map<number, ConversationNodeLike>()
  const calls = new Map<string, {name: string; argsRaw: string}>()
  const summaries = new Map<string, string>()
  const ptcRows: PagePtcEvent[] = []
  const callByResultSeq = new Map<number, string>()
  for (const entry of entries) {
    const ev = eventOf(entry)
    if (ev === null) continue
    const {type, seq, time, data} = ev
    const ptcType = canonicalPtcEventType(type)
    if (ptcType === 'tool/ptc-dispatch-start' || ptcType === 'tool/ptc-dispatch') {
      ptcRows.push({type: ptcType, seq, ...(time !== undefined ? {time} : {}), data})
      continue
    }
    if (type === 'tool/call') {
      if (typeof data.callId === 'string') {
        calls.set(data.callId, {name: typeof data.name === 'string' ? data.name : '?', argsRaw: typeof data.arguments === 'string' ? data.arguments : ''})
      }
      continue
    }
    if (type === 'compaction/summary') {
      if (typeof data.compactionId === 'string') {
        const summary = textOf(data.summary)
        if (summary !== null) summaries.set(data.compactionId, summary)
      }
      continue
    }
    if (type === 'user/message') {
      const source = data.source !== null && typeof data.source === 'object' ? (data.source as Record<string, unknown>) : null
      const compactionId = (source?.kind === 'compact-checkpoint' || source?.kind === 'plugin') && typeof source.compactionId === 'string' ? source.compactionId : null
      if (compactionId !== null) {
        nodes.set(seq, {kind: 'compaction', seq, summary: summaries.get(compactionId) ?? null})
        continue
      }
      nodes.set(seq, {kind: 'user', seq, content: Array.isArray(data.content) ? (data.content as readonly unknown[]) : []})
      continue
    }
    if (type === 'developer/message') {
      const message = messageFieldOf(data)
      nodes.set(seq, {kind: 'user', seq, content: Array.isArray(message?.content) ? (message.content as readonly unknown[]) : []})
      continue
    }
    if (type === 'assistant/message') {
      const message = messageFieldOf(data)
      const content = message !== null && Array.isArray(message.content) ? message.content : []
      nodes.set(seq, {kind: 'assistant', seq, blocks: (content as unknown[]).map(assistantBlockOf)})
      continue
    }
    if (type === 'tool/result') {
      const message = messageFieldOf(data)
      const source = message?.source !== null && typeof message?.source === 'object' ? (message.source as Record<string, unknown>) : null
      const callId = typeof message?.toolCallId === 'string' ? message.toolCallId : typeof source?.callId === 'string' ? source.callId : null
      const call = callId !== null ? (calls.get(callId) ?? null) : null
      nodes.set(seq, {
        kind: 'tool-result',
        seq,
        ...(callId !== null ? {callId} : {}),
        call,
        content: Array.isArray(message?.content) ? (message.content as readonly unknown[]) : [],
        isError: message?.isError === true,
        ...(data.meta !== undefined ? {meta: data.meta} : {}),
      })
      if (callId !== null) callByResultSeq.set(seq, callId)
    }
  }
  attachPageSubCalls(ptcRows, nodes, callByResultSeq)
  return nodes
}

function readPageOf(face: unknown): SessionPageMethod | undefined {
  if (face === null || typeof face !== 'object') return undefined
  try {
    const fn: unknown = (face as Record<string, unknown>).events
    if (typeof fn === 'function') return (fn as SessionPageMethod).bind(face)
  } catch {}
  try {
    const fn: unknown = (face as Record<string, unknown>).page
    if (typeof fn === 'function') return (fn as SessionPageMethod).bind(face)
  } catch {}
  return undefined
}

let declaredPage: SessionPageMethod | undefined

const faceListeners = new Set<() => void>()

function setPageFace(page: SessionPageMethod | undefined): void {
  declaredPage = page
  for (const listener of [...faceListeners]) listener()
}

export function historyFace(): SessionPageMethod | undefined {
  return declaredPage
}

export function subscribeHistoryFace(listener: () => void): () => void {
  faceListeners.add(listener)
  return () => {
    faceListeners.delete(listener)
  }
}

function faceSnapshot(): SessionPageMethod | undefined {
  return declaredPage
}

export function useHistoryFace(): SessionPageMethod | undefined {
  return useSyncExternalStore(subscribeHistoryFace, faceSnapshot, faceSnapshot)
}

export function watchHistoryFaces(ctx: ClientCtx): void {
  watchRemoteChild(ctx, 'session', face => {
    setPageFace(readPageOf(face))
  })
}

function rowsOf(response: unknown): readonly unknown[] {
  let payload: unknown = response
  if (payload !== null && typeof payload === 'object' && 'ok' in payload) {
    const r = payload as {ok?: unknown; value?: unknown}
    if (r.ok !== true || r.value === null || typeof r.value !== 'object') throw new Error('history rpc failed')
    payload = r.value
  }
  if (payload === null || typeof payload !== 'object') throw new Error('history rpc failed')
  const rows = (payload as {records?: unknown}).records
  if (!Array.isArray(rows)) throw new Error('history rpc failed')
  return rows
}

function pageReaderOf(addressOf: () => SessionAddressLike): ((seq: number) => Promise<unknown>) | undefined {
  const page = declaredPage
  if (page === undefined) return undefined
  return seq => page({address: addressOf(), throughSeq: seq, beforeSeq: seq + 1}, new AbortController().signal)
}

const PRE_CACHE_RESULTS_MAX = 16

export function makeContentFetcher(addressOf: () => SessionAddressLike): ContentFetcher | undefined {
  const read = pageReaderOf(addressOf)
  if (read === undefined) return undefined
  const cache = makeRetentionCache<number, ConversationNodeLike>('historyContent')
  return async seq => {
    const hit = cache.get(seq)
    if (hit !== undefined) return hit
    const mapped = pageNodesOf(rowsOf(await read(seq)))
    let preCached = 0
    for (const candidate of mapped.values()) {
      if (preCached >= PRE_CACHE_RESULTS_MAX) break
      if (candidate.kind !== 'tool-result' || candidate.subCalls === undefined || candidate.subCalls.length === 0 || !subCallsWithinCacheSize(candidate.subCalls)) continue
      cache.set(candidate.seq, candidate)
      preCached += 1
    }
    const node = mapped.get(seq) ?? null
    if (node !== null) cache.set(seq, node)
    return node
  }
}

function headerContentOf(event: {type: string; data: Record<string, unknown>}): HeaderEpochContent | null {
  const {type, data} = event
  if (type === 'system/message') {
    const message = data.message !== null && typeof data.message === 'object' ? (data.message as Record<string, unknown>) : null
    const content = systemContentOf(message?.content)
    if (content !== null) return {...content, tools: []}
    return message !== null && Array.isArray(message.content) && message.content.length === 0 ? {system: '', systemBlocks: [], tools: []} : null
  }
  const rawHeader = data.header !== null && typeof data.header === 'object' ? (data.header as Record<string, unknown>) : null
  if (rawHeader === null) return null
  const toolsRaw = Array.isArray(rawHeader.tools) ? rawHeader.tools : []
  const tools: HeaderEpochContent['tools'] = []
  for (const t of toolsRaw) {
    const tool = t !== null && typeof t === 'object' ? (t as Record<string, unknown>) : null
    tools.push({
      name: tool !== null && typeof tool.name === 'string' ? tool.name : '?',
      ...(tool !== null && typeof tool.description === 'string' && tool.description !== '' ? {description: tool.description} : {}),
      schema: t,
    })
  }
  return {tools}
}

export function makeHeaderFetcher(addressOf: () => SessionAddressLike): HeaderFetcher | undefined {
  const read = pageReaderOf(addressOf)
  if (read === undefined) return undefined
  const cache = makeRetentionCache<number, HeaderEpochContent>('historyHeader')
  return async seq => {
    const hit = cache.get(seq)
    if (hit !== undefined) return hit
    const rows = rowsOf(await read(seq))
    let picked: HeaderEpochContent | null = null
    for (const entry of rows) {
      const ev = eventOf(entry)
      if (ev === null || (ev.type !== 'request/header' && ev.type !== 'system/message')) continue
      const content = headerContentOf(ev)
      if (content === null) continue
      cache.set(ev.seq, content)
      if (ev.seq === seq) picked = content
    }
    return picked
  }
}

export function makeCallSubCallsFetcher(ctx: ClientCtx, sessionId: string, pageFn?: SessionPageMethod): (callId: string, cutSeq: number) => Promise<CallSubCalls | null> {
  const cache = makeRetentionCache<string, CallSubCalls>('historyContent')
  return async (callId, cutSeq) => {
    if (callId === '' || cutSeq <= 0) return null
    const hit = cache.get(callId)
    if (hit !== undefined) return hit
    const page = pageFn ?? declaredPage
    if (page === undefined) return null
    const entries = rowsOf(await page({address: sessionAddressOf(ctx, sessionId), throughSeq: cutSeq - 1, beforeSeq: cutSeq, maxMessages: 120}, new AbortController().signal))
    const byCall = subCallsIndexOf(pageNodesOf(entries).values())
    for (const [id, item] of byCall) if (subCallsWithinCacheSize(item.subCalls)) cache.set(id, item)
    return byCall.get(callId) ?? null
  }
}
