import type {BriefNodeFacts, BriefRowFacts} from '../shared/brief'
import {CATS} from '../shared/categories'
import {asPlainObject} from '../shared/decode'
import type {ContextDelta} from '../shared/delta'
import type {IncrementCat} from '../shared/increment'
import {
  HISTORY_PARTS,
  type ContextTimeline,
  type ContextTimelineDetail,
  type HeaderRecord,
  type HeaderTool,
  type HistoryPage,
  type HistoryPart,
  type HistoryRow,
  type PanelBlock,
  type RecentFacts,
  type RequestRecord,
  type SurfaceNode,
  type SurfaceNodeWindow,
  type SystemPromptNode,
} from '../shared/types'
import {asRecord, collectionsOf, timelineOf} from './services'
import {systemsOf} from './wire'

export interface FactParts {
  head?: ContextTimeline
  systemArchive?: SystemPromptNode[]
  series?: RequestRecord[]
  recent?: RecentFacts
  brief?: BriefRowFacts[]
  requests?: RequestRecord[]
  nodes?: SurfaceNodeWindow
  events?: ContextTimeline['events']
  files?: {fileOps: NonNullable<ContextTimeline['fileOps']>; fileOpsFloor?: number}
  commands?: {commands: NonNullable<ContextTimeline['commands']>; commandsFloor?: number; commandStats?: ContextTimeline['commandStats']}
  spans?: NonNullable<ContextTimeline['spans']>
}

export interface FactsRead {
  rev: number
  live: boolean
  asOfSeq?: number
  parts: FactParts
  missing?: readonly string[]
}

export interface HistoryCursor {
  beforeSeq?: number
  beforeIndex?: number
}

function systemsArrayOf(value: unknown): SystemPromptNode[] | undefined {
  return Array.isArray(value) ? systemsOf(value) : undefined
}

function panelBlocksMapOf(value: unknown): Record<number, PanelBlock[]> | undefined {
  const data = asPlainObject(value)
  if (data === null) return undefined
  const out: Record<number, PanelBlock[]> = {}
  for (const [key, entry] of Object.entries(data)) {
    const seq = Number(key)
    if (!Number.isSafeInteger(seq) || seq < 0 || String(seq) !== key || !Array.isArray(entry)) continue
    const blocks: PanelBlock[] = []
    for (const raw of entry) {
      const item = asPlainObject(raw)
      const valueOfItem = item === null ? undefined : numOf(item.value)
      if (item === null || typeof item.key !== 'string' || typeof item.color !== 'string' || valueOfItem === undefined || valueOfItem <= 0) continue
      blocks.push({key: item.key, color: item.color, value: valueOfItem})
    }
    out[seq] = blocks
  }
  return out
}

export type HistoryFetcher = (part: HistoryPart, cursor?: HistoryCursor, limit?: number, knownTotal?: number) => Promise<HistoryPage | null>

export type DeltaFetcher = (seq: number | null, baseSeq: number | null, signal?: AbortSignal) => Promise<ContextDelta | null>

function numOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function rowsOf(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter((entry): entry is Record<string, unknown> => entry !== null && typeof entry === 'object')
}

function nodesPartOf(value: unknown): SurfaceNodeWindow | undefined {
  const data = asRecord(value)
  if (data === null) return undefined
  const nodes = rowsOf(data.nodes) as SurfaceNode[] | undefined
  const archive = rowsOf(data.archive) as SurfaceNode[] | undefined
  if (nodes === undefined || archive === undefined) return undefined
  return {
    nodes,
    archive,
    droppedNodes: numOf(data.droppedNodes) ?? 0,
    ...(numOf(data.surfaceFloor) === undefined ? {} : {surfaceFloor: numOf(data.surfaceFloor)}),
    ...(numOf(data.archiveFloor) === undefined ? {} : {archiveFloor: numOf(data.archiveFloor)}),
  }
}

function briefNodeFactsOf(value: unknown): BriefNodeFacts | undefined {
  const data = asRecord(value)
  if (data === null) return undefined
  const seq = numOf(data.seq)
  const cat = typeof data.cat === 'string' ? (data.cat as BriefNodeFacts['cat']) : undefined
  if (seq === undefined || cat === undefined) return undefined
  return {
    seq,
    cat,
    ...(typeof data.tag === 'string' && data.tag !== '' ? {tag: data.tag} : {}),
    ...(typeof data.text === 'string' && data.text !== '' ? {text: data.text} : {}),
    ...(typeof data.form === 'string' ? {form: data.form} : {}),
    ...(data.err === true ? {err: true} : {}),
  }
}

function briefRowsOf(value: unknown): BriefRowFacts[] | undefined {
  const rows = rowsOf(value)
  if (rows === undefined) return undefined
  const out: BriefRowFacts[] = []
  for (const row of rows) {
    const seq = numOf(row.seq)
    if (seq === undefined) continue
    const opener = briefNodeFactsOf(row.opener)
    const response = briefNodeFactsOf(row.response)
    const inputs = (rowsOf(row.inputs) ?? []).map(briefNodeFactsOf).filter((node): node is BriefNodeFacts => node !== undefined)
    const hiddenInputs = numOf(row.hiddenInputs)
    out.push({seq, ...(opener === undefined ? {} : {opener}), inputs, ...(hiddenInputs === undefined ? {} : {hiddenInputs}), ...(response === undefined ? {} : {response})})
  }
  return out
}

export function factsOf(value: unknown): FactsRead | null {
  const data = asRecord(value)
  if (data === null) return null
  const rev = numOf(data.rev)
  if (rev === undefined) return null
  const parts = asRecord(data.parts)
  if (parts === null) return null
  const head = parts.head === undefined ? undefined : timelineOf(parts.head)
  const systemArchive = systemsArrayOf(parts.systemArchive)
  const series = rowsOf(parts.series) as RequestRecord[] | undefined
  const recentBlock = asRecord(parts.recent)
  const recentRows = recentBlock === null ? undefined : (rowsOf(recentBlock.requests) as RequestRecord[] | undefined)
  const recentEvents = recentBlock === null ? undefined : (rowsOf(recentBlock.events) as ContextTimeline['events'] | undefined)
  const recentBlocks = recentBlock === null ? undefined : panelBlocksMapOf(recentBlock.blocks)
  const requests = rowsOf(parts.requests) as RequestRecord[] | undefined
  const events = rowsOf(parts.events) as ContextTimeline['events'] | undefined
  const spans = rowsOf(parts.spans) as NonNullable<ContextTimeline['spans']> | undefined
  const files = asRecord(parts.files)
  const fileOps = files === null ? undefined : (rowsOf(files.fileOps) as NonNullable<ContextTimeline['fileOps']> | undefined)
  const commands = asRecord(parts.commands)
  const commandRows = commands === null ? undefined : (rowsOf(commands.commands) as NonNullable<ContextTimeline['commands']> | undefined)
  const stats = asRecord(commands?.commandStats)
  const nodes = nodesPartOf(parts.nodes)
  const brief = briefRowsOf(parts.brief)
  const fileOpsFloor = files === null ? undefined : numOf(files.fileOpsFloor)
  const commandsFloor = commands === null ? undefined : numOf(commands.commandsFloor)
  const missing = Array.isArray(data.missing) ? data.missing.filter((entry): entry is string => typeof entry === 'string') : undefined
  return {
    rev,
    live: data.live === true,
    ...(numOf(data.asOfSeq) === undefined ? {} : {asOfSeq: numOf(data.asOfSeq)}),
    parts: {
      ...(head === null || head === undefined ? {} : {head}),
      ...(systemArchive === undefined ? {} : {systemArchive}),
      ...(series === undefined ? {} : {series}),
      ...(recentRows === undefined || recentEvents === undefined ? {} : {recent: {requests: recentRows, events: recentEvents, ...(recentBlocks === undefined ? {} : {blocks: recentBlocks})}}),
      ...(brief === undefined ? {} : {brief}),
      ...(requests === undefined ? {} : {requests}),
      ...(nodes === undefined ? {} : {nodes}),
      ...(events === undefined ? {} : {events}),
      ...(fileOps === undefined ? {} : {files: {fileOps, ...(fileOpsFloor === undefined ? {} : {fileOpsFloor})}}),
      ...(commandRows === undefined
        ? {}
        : {
            commands: {
              commands: commandRows,
              ...(commandsFloor === undefined ? {} : {commandsFloor}),
              ...(stats === null ? {} : {commandStats: {runs: numOf(stats.runs) ?? 0, failed: numOf(stats.failed) ?? 0, ms: numOf(stats.ms) ?? 0, bg: numOf(stats.bg) ?? 0}}),
            },
          }),
      ...(spans === undefined ? {} : {spans}),
    },
    ...(missing === undefined || missing.length === 0 ? {} : {missing}),
  }
}

export function detailOf(value: unknown): ContextTimelineDetail | null {
  const data = asRecord(value)
  if (data === null) return null
  if (typeof data.rev !== 'number' || !Number.isFinite(data.rev) || data.rev < 0) return null
  const head = timelineOf(data.head)
  return {rev: data.rev, ...(head !== null ? {head} : {}), ...collectionsOf(data)}
}

const HISTORY_PART_SET = new Set<HistoryPart>(HISTORY_PARTS)

export function historyOf(value: unknown): HistoryPage | null {
  const data = asRecord(value)
  if (data === null) return null
  const rev = numOf(data.rev)
  const part = data.part
  const rows = rowsOf(data.rows)
  const first = numOf(data.first)
  const last = typeof data.last === 'number' && Number.isSafeInteger(data.last) && data.last >= -1 ? data.last : undefined
  const total = numOf(data.total)
  if (
    rev === undefined ||
    typeof part !== 'string' ||
    !HISTORY_PART_SET.has(part as HistoryPart) ||
    rows === undefined ||
    first === undefined ||
    last === undefined ||
    total === undefined ||
    typeof data.atStart !== 'boolean' ||
    typeof data.atEnd !== 'boolean'
  )
    return null
  const beforeSeq = numOf(data.beforeSeq)
  const beforeIndex = numOf(data.beforeIndex)
  return {
    rev,
    live: data.live === true,
    part: part as HistoryPart,
    rows: rows as unknown as HistoryRow[],
    first,
    last,
    total,
    atStart: data.atStart,
    atEnd: data.atEnd,
    ...(beforeSeq === undefined ? {} : {beforeSeq}),
    ...(beforeIndex === undefined ? {} : {beforeIndex}),
  }
}

function countRecordOf(value: unknown): Record<IncrementCat, number> | null {
  const record = asRecord(value)
  if (record === null) return null
  const out = {} as Record<IncrementCat, number>
  for (const cat of CATS) {
    const n = numOf(record[cat.key])
    if (n === undefined) return null
    out[cat.key] = n
  }
  return out
}

function nullableOf(value: unknown): Record<string, unknown> | null | undefined {
  if (value === null) return null
  return asRecord(value) ?? undefined
}

export function deltaOf(value: unknown): ContextDelta | null {
  const data = asRecord(value)
  if (data === null) return null
  const added = rowsOf(data.added) as SurfaceNode[] | undefined
  const viewNodes = rowsOf(data.viewNodes) as SurfaceNode[] | undefined
  const viewHeader = nullableOf(data.viewHeader)
  const viewSystem = nullableOf(data.viewSystem)
  const viewSystems = systemsArrayOf(data.viewSystems)
  const system = nullableOf(data.system)
  const systems = systemsArrayOf(data.systems)
  const removedSystems = systemsArrayOf(data.removedSystems)
  const tools = rowsOf(data.tools) as HeaderTool[] | undefined
  const header = nullableOf(data.header)
  const counts = countRecordOf(data.counts)
  const tokens = countRecordOf(data.tokens)
  const removedCounts = countRecordOf(data.removedCounts)
  const tokenUp = countRecordOf(data.tokenUp)
  const tokenDown = countRecordOf(data.tokenDown)
  const items = numOf(data.items)
  const total = numOf(data.total)
  if (
    added === undefined ||
    viewNodes === undefined ||
    viewHeader === undefined ||
    viewSystem === undefined ||
    viewSystems === undefined ||
    system === undefined ||
    systems === undefined ||
    tools === undefined ||
    header === undefined ||
    counts === null ||
    tokens === null ||
    removedCounts === null ||
    tokenUp === null ||
    tokenDown === null ||
    items === undefined ||
    total === undefined
  )
    return null
  return {
    added,
    viewNodes,
    viewHeader: viewHeader as HeaderRecord | null,
    viewSystem: viewSystem as SystemPromptNode | null,
    viewSystems,
    system: system as SystemPromptNode | null,
    systems,
    removedSystems: removedSystems ?? [],
    tools,
    header: header as HeaderRecord | null,
    counts,
    tokens,
    removedCounts,
    tokenUp,
    tokenDown,
    items,
    total,
  }
}
