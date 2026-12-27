import type {Context} from '@deepseek-ai/cordis'
import {BRIEF_TEXT_MAX, briefInputsOf, briefNodesOf, briefOf, turnStartOf, type BriefNodeFacts, type BriefRowFacts} from '../shared/brief'
import {panelBlocksOf} from '../shared/panel'
import type {RecentFacts, SurfaceNode, SurfaceNodeWindow} from '../shared/types'
import {type ColdReadGate} from './coldRead'
import {createColdTimelineStates, type ColdTimelineStates} from './coldTimeline'
import type {FoldBounds} from './config'
import {withCost, type CostSource} from './cost'
import type {DetailChannelGate} from './detail'
import {cachedFaceOf, type CachedSnapshotFace, type SessionsFace, type StateProjectionsFace} from './faces'
import {surfaceWindowOf, type TimelineState} from './foldState'
import {buildTimelineHead, eventsOf, requestRowsOf, serveCommand, tailOf} from './foldWire'
import {failure, mountPostRoute, readBody, reply} from './postRoute'
import {asRecord} from './record'
import {withReservePolicy, type ReserveSource} from './reservePolicy'

export const FACTS_ROUTE = '/api/dsh-context/facts'

const KERNEL_KEYS = ['sessionStats', 'tokenUsage', 'contextBreakdown'] as const

const DETAIL_PARTS = ['requests', 'nodes', 'events', 'files', 'commands', 'spans'] as const

const DERIVED_PARTS = ['series', 'recent', 'brief'] as const

const FACT_PARTS = new Set<string>(['head', 'stats', 'systemArchive', ...DERIVED_PARTS, ...DETAIL_PARTS])

const WINDOW_FIELDS = ['requestsTail', 'nodesTail', 'eventsTail', 'filesTail', 'commandsTail', 'spansTail'] as const

type FactWindow = Record<(typeof WINDOW_FIELDS)[number], number>

function windowCapsOf(bounds: FoldBounds): FactWindow {
  return {requestsTail: bounds.maxRequestSteps, nodesTail: bounds.maxNodes, eventsTail: bounds.maxEvents, filesTail: bounds.maxFileOps, commandsTail: bounds.maxCommands, spansTail: bounds.maxSpans}
}

interface FactPartRequest {
  parts: ReadonlySet<string>
  sessionId: string
  window: FactWindow
}

interface FactStates {
  readonly detail: TimelineState | null
  readonly recent: TimelineState | null
}

interface KernelFacts {
  asOfSeq?: number
  values?: Record<string, unknown>
}

function lastRequestSeq(state: TimelineState): number | undefined {
  return state.requests.at(-1)?.seq
}

function alignedRecent(state: TimelineState, recent: TimelineState | null): TimelineState | null {
  return recent !== null && lastRequestSeq(recent) === lastRequestSeq(state) ? recent : null
}

function tailNumber(value: unknown, fallback: number, limit: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(limit, Math.max(1, Math.floor(value)))
}

function windowOf(body: Record<string, unknown>, caps: FactWindow): FactWindow {
  const raw = asRecord(body.window)
  if (raw === null) return caps
  const window = {...caps}
  for (const field of WINDOW_FIELDS) window[field] = tailNumber(raw[field], caps[field], caps[field])
  return window
}

function partsOf(body: unknown, caps: FactWindow): FactPartRequest | null {
  const data = asRecord(body)
  if (data === null) return null
  const sessionId = data.sessionId
  if (typeof sessionId !== 'string' || sessionId === '') return null
  const window = windowOf(data, caps)
  const requested = data.parts
  if (!Array.isArray(requested)) return {sessionId, parts: FACT_PARTS, window}
  const parts = new Set<string>()
  for (const entry of requested) if (typeof entry === 'string' && FACT_PARTS.has(entry)) parts.add(entry)
  return {sessionId, parts: parts.size > 0 ? parts : FACT_PARTS, window}
}

function asOfSeqOf(value: unknown): number | undefined {
  const seq = asRecord(value)?.asOfSeq
  return typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0 ? seq : undefined
}

function pickedValuesOf(block: unknown): Record<string, unknown> | undefined {
  const values = asRecord(asRecord(block)?.values)
  if (values === null) return undefined
  const picked: Record<string, unknown> = {}
  for (const key of KERNEL_KEYS) if (values[key] !== undefined) picked[key] = values[key]
  return Object.keys(picked).length > 0 ? picked : undefined
}

function kernelOf(block: unknown): KernelFacts {
  const asOfSeq = asOfSeqOf(block)
  const values = pickedValuesOf(block)
  return {...(asOfSeq === undefined ? {} : {asOfSeq}), ...(values === undefined ? {} : {values})}
}

function kernelOfLive(projections: StateProjectionsFace | undefined, session: unknown): KernelFacts {
  if (projections?.snapshot === undefined) return {}
  try {
    return kernelOf(projections.snapshot.call(projections, session, KERNEL_KEYS))
  } catch {
    return {}
  }
}

function kernelOfCold(cache: CachedSnapshotFace | undefined, header: unknown): KernelFacts {
  if (cache?.cachedSnapshot === undefined || header === undefined) return {}
  try {
    return kernelOf(cache.cachedSnapshot.call(cache, header, KERNEL_KEYS))
  } catch {
    return {}
  }
}

function windowFloorOf(items: readonly {seq: number}[], tail: number, floor: number | undefined): number | undefined {
  if (items.length <= tail) return floor
  return Math.max(floor ?? 0, items[items.length - tail - 1].seq)
}

function surfacePartOf(state: TimelineState, tail: number, archiveTail: number): SurfaceNodeWindow {
  const window = surfaceWindowOf(state, tail, archiveTail)
  return {...window, nodes: window.nodes.map(node => ({...node})), archive: window.archive.map(node => ({...node}))}
}

function headerSeqsOf(value: unknown): number[] {
  const list = asRecord(value)?.headers
  if (!Array.isArray(list)) return []
  const out: number[] = []
  for (const entry of list) {
    const seq = asRecord(entry)?.seq
    if (typeof seq === 'number' && Number.isSafeInteger(seq)) out.push(seq)
  }
  return out
}

function recentPartOf(state: TimelineState, tail: number, headerSeqs: readonly number[] = []): RecentFacts {
  const requests = requestRowsOf(state, tail)
  const from = requests.length > 0 ? requests[0].seq : Number.POSITIVE_INFINITY
  const blocks = panelBlocksOf(requests, {nodes: state.surface, archive: state.archived, systems: state.systems, systemArchive: state.systemArchive, headerSeqs})
  return {requests, events: state.events.filter(event => event.seq > from).map(event => ({...event})), ...(Object.keys(blocks).length > 0 ? {blocks} : {})}
}

function briefNodeFactsOf(node: SurfaceNode): BriefNodeFacts {
  const skill = node.cat === 'skill' ? node.skill : undefined
  const tag = skill !== undefined ? (node.tool ?? 'skill') : (node.tool ?? node.skill ?? node.name ?? (node.calls !== undefined && node.calls.length > 0 ? node.calls.join(' › ') : undefined))
  const preview = skill ?? node.text
  const text = preview === undefined || preview === '' ? undefined : preview.slice(0, BRIEF_TEXT_MAX)
  return {
    seq: node.seq,
    cat: node.cat,
    ...(tag === undefined || tag === '' ? {} : {tag}),
    ...(text === undefined ? {} : {text}),
    ...(node.form === undefined ? {} : {form: node.form}),
    ...(node.err === true ? {err: true} : {}),
  }
}

const briefNodesCache = new WeakMap<TimelineState, {rev: number; nodes: SurfaceNode[]}>()

function briefNodesFor(state: TimelineState): SurfaceNode[] {
  const rev = state.detailRev ?? 0
  const cached = briefNodesCache.get(state)
  if (cached?.rev === rev) return cached.nodes
  const nodes = briefNodesOf(state.surface, state.archived)
  briefNodesCache.set(state, {rev, nodes})
  return nodes
}

function briefPartOf(state: TimelineState, tail: number): BriefRowFacts[] {
  const nodes = briefNodesFor(state)
  const start = Math.max(0, state.requests.length - tail)
  const rows: BriefRowFacts[] = []
  for (let idx = start; idx < state.requests.length; idx++) {
    const brief = briefOf(nodes, state.requests, idx)
    if (brief === null) continue
    const turnStart = turnStartOf(state.requests, idx)
    const inputs = briefInputsOf(brief.inputs)
    rows.push({
      seq: state.requests[idx].seq,
      ...(brief.opener === undefined || !turnStart ? {} : {opener: briefNodeFactsOf(brief.opener)}),
      inputs: inputs.map(briefNodeFactsOf),
      ...(brief.inputs.length > inputs.length ? {hiddenInputs: brief.inputs.length - inputs.length} : {}),
      ...(brief.response === undefined ? {} : {response: briefNodeFactsOf(brief.response)}),
    })
  }
  return rows
}

function detailPartsOf(state: TimelineState, parts: ReadonlySet<string>, window: FactWindow, archiveTail: number): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (parts.has('requests')) out.requests = requestRowsOf(state, window.requestsTail)
  if (parts.has('nodes')) out.nodes = surfacePartOf(state, window.nodesTail, archiveTail)
  if (parts.has('events')) out.events = eventsOf(state, state.requests, window.eventsTail)
  if (parts.has('files')) {
    const fileOpsFloor = windowFloorOf(state.fileOps, window.filesTail, state.fileOpsFloor)
    out.files = {fileOps: tailOf(state.fileOps, window.filesTail).map(op => ({...op})), ...(fileOpsFloor === undefined ? {} : {fileOpsFloor})}
  }
  if (parts.has('commands')) {
    const commandsFloor = windowFloorOf(state.commands, window.commandsTail, state.commandsFloor)
    out.commands = {
      commands: tailOf(state.commands, window.commandsTail).map(serveCommand),
      ...(commandsFloor === undefined ? {} : {commandsFloor}),
      ...(state.commandStats === undefined ? {} : {commandStats: {...state.commandStats}}),
    }
  }
  if (parts.has('spans')) out.spans = tailOf(state.spans, window.spansTail).map(span => ({...span}))
  return out
}

function detailPartsRequested(parts: ReadonlySet<string>): string[] {
  return DETAIL_PARTS.filter(part => parts.has(part))
}

function needsDetailState(parts: ReadonlySet<string>): boolean {
  return parts.has('series') || DETAIL_PARTS.some(part => parts.has(part))
}

function valueOf(
  state: TimelineState,
  live: boolean,
  request: FactPartRequest,
  kernel: KernelFacts,
  states: FactStates,
  archiveTail: number,
  cost?: CostSource,
  reserve?: ReserveSource,
  headerSeqs: readonly number[] = [],
): Record<string, unknown> {
  const {parts, window} = request
  const seriesRequested = parts.has('series')
  const detailRequested = detailPartsRequested(parts)
  const detailCut = needsDetailState(parts) ? states.detail : null
  const sourceState = detailCut ?? state
  const rev = sourceState.detailRev ?? 0
  const recentAligned = alignedRecent(state, states.recent)
  const missing: string[] = []
  if (detailCut === null) missing.push(...detailRequested)
  if (recentAligned === null) {
    if (parts.has('recent')) missing.push('recent')
    if (parts.has('brief')) missing.push('brief')
  }
  const partsValue: Record<string, unknown> = {
    ...(parts.has('head') ? {head: withReservePolicy(reserve, withCost(cost, buildTimelineHead(sourceState)))} : {}),
    ...(detailCut === null ? {} : {...(seriesRequested ? {series: requestRowsOf(detailCut, window.requestsTail)} : {}), ...detailPartsOf(detailCut, parts, window, archiveTail)}),
    ...(parts.has('recent') ? {recent: recentPartOf(recentAligned ?? state, window.requestsTail, headerSeqs)} : {}),
    ...(parts.has('brief') && recentAligned !== null ? {brief: briefPartOf(recentAligned, window.requestsTail)} : {}),
    ...(parts.has('stats') && kernel.values !== undefined ? {stats: kernel.values} : {}),
    ...(parts.has('systemArchive') ? {systemArchive: (sourceState.systemArchive ?? []).map(node => ({...node}))} : {}),
  }
  return {rev, live, ...(kernel.asOfSeq === undefined ? {} : {asOfSeq: kernel.asOfSeq}), parts: partsValue, ...(missing.length > 0 ? {missing} : {})}
}

export interface FactsChannelDeps {
  gates?: DetailChannelGate
  coldStates?: ColdTimelineStates
  coldReads?: ColdReadGate
  detailState?: (id: string) => Promise<TimelineState | null>
  recentState?: (id: string) => Promise<TimelineState | null>
  idleSweepMs?: number
  cost?: CostSource
  reserve?: ReserveSource
}

export function watchFactsChannel(ctx: Context, bounds: FoldBounds, deps: FactsChannelDeps = {}): void {
  const coldStates = deps.coldStates ?? createColdTimelineStates(ctx, bounds, {coldReads: deps.coldReads, idleSweepMs: deps.idleSweepMs})
  const caps = windowCapsOf(bounds)
  mountPostRoute({
    ctx,
    deps: ['connection'],
    path: FACTS_ROUTE,
    label: 'dsh-context: facts route',
    handler: c => {
      const gates = deps.gates

      const stateOfLive = (session: unknown, key: string): unknown => {
        if (gates !== undefined) return gates.stateOf(session, key)
        const projections = c.get('sessionProjections') as StateProjectionsFace | undefined
        if (projections?.stateOf === undefined) return undefined
        return projections.stateOf.call(projections, session, key)
      }

      const readState = async (read: ((id: string) => Promise<TimelineState | null>) | undefined, sessionId: string): Promise<TimelineState | null> => {
        if (read === undefined) return null
        try {
          return await read(sessionId)
        } catch {
          return null
        }
      }

      return async (request: Request): Promise<Response> => {
        coldStates.touch()
        const getSession = ((): ((id: string) => unknown) | undefined => {
          const sessions = c.get('sessions') as SessionsFace | undefined
          return typeof sessions?.get === 'function' ? sessions.get.bind(sessions) : undefined
        })()
        const read = await readBody(request)
        if (!read.ok) return read.response
        const wanted = partsOf(read.body, caps)
        if (wanted === null) return failure('dsh-context/bad-request', 'missing sessionId')
        try {
          const session = getSession?.(wanted.sessionId)
          if (session !== undefined && session !== null) {
            const state = stateOfLive(session, 'contextTimeline')
            if (state === null || state === undefined) return reply({ok: true, value: null})
            const projections = c.get('sessionProjections') as StateProjectionsFace | undefined
            const kernel = kernelOfLive(projections, session)
            const needsDetail = needsDetailState(wanted.parts)
            const needsRecent = wanted.parts.has('recent') || wanted.parts.has('brief')
            const [detailState, recentState] = await Promise.all([
              needsDetail ? readState(deps.detailState, wanted.sessionId) : Promise.resolve(null),
              needsRecent ? readState(deps.recentState, wanted.sessionId) : Promise.resolve(null),
            ])
            if (wanted.parts.has('series') && detailState === null) return reply({ok: true, value: null})
            const headerSeqs = wanted.parts.has('recent') ? headerSeqsOf(stateOfLive(session, 'contextHeaders')) : []
            return reply({
              ok: true,
              value: valueOf(state as TimelineState, true, wanted, kernel, {detail: detailState, recent: recentState}, bounds.maxArchiveNodes, deps.cost, deps.reserve, headerSeqs),
            })
          }
          const entry = await coldStates.stateOf(wanted.sessionId)
          if (entry === null) return reply({ok: true, value: null})
          const kernel = kernelOfCold(cachedFaceOf(c.get('sessionProjectionCache'), c.get('sessionProjections')), entry.header)
          const headerSeqs = wanted.parts.has('recent') ? entry.headers.map(h => h.seq) : []
          return reply({ok: true, value: valueOf(entry.state, false, wanted, kernel, {detail: entry.state, recent: entry.state}, bounds.maxArchiveNodes, deps.cost, deps.reserve, headerSeqs)})
        } catch (err) {
          return failure('gateway/internal', err instanceof Error ? err.message : String(err))
        }
      }
    },
  })
}
