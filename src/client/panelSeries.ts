import type {BriefRowFacts} from '../shared/brief'
import {CATS, type PartsPart} from '../shared/categories'
import {PANEL_BAR_EXPONENT, PANEL_PLOT_HEIGHT, PANEL_SERIES_ROWS, PANEL_STEP_COUNT, capPanelBlocks, maxPanelBlocksOf, panelBlocksOf, panelWindowOf} from '../shared/panel'
import type {ContextEventRecord, ContextTimeline, PanelBlock, RequestRecord} from '../shared/types'
import {FACTS_ROUTE} from './apiRoutes'
import {milestonesOf, type MilestoneGroup} from './components/timelineMilestones'
import {preprocessTimeline} from './components/timelineModel'
import {postRoute} from './route'
import {factsOf} from './timelineWire'

export {PANEL_SERIES_ROWS, PANEL_STEP_COUNT}

export interface PanelStep {
  readonly seq: number
  readonly turn?: number
  readonly step?: number
  readonly activeMs?: number
  readonly up: PartsPart[]
  readonly blocks: readonly PartsPart[]
  readonly changes: PartsPart[]
  readonly gross: number
  readonly net: number
}

export interface PanelHeadRows {
  readonly rows: RequestRecord[] | null
  readonly events: ContextEventRecord[]
  readonly seq: number | null
  readonly blocks?: Record<number, PanelBlock[]>
}

export interface PanelRecentRead {
  readonly requests: RequestRecord[] | null
  readonly events: ContextEventRecord[]
  readonly blocks?: Record<number, PanelBlock[]>
}

function stepOf(row: RequestRecord, blocks?: PanelBlock[]): PanelStep {
  const up: PartsPart[] = []
  const changes: PartsPart[] = []
  let gross = 0
  let net = 0
  for (const cat of CATS) {
    const value = row[cat.key] as number
    net += value
    if (value === 0) continue
    const part = {key: cat.key, color: cat.color, value}
    changes.push(part)
    if (value > 0) {
      up.push(part)
      gross += value
    }
  }
  return {
    seq: row.seq,
    ...(row.turn === undefined ? {} : {turn: row.turn}),
    ...(row.step === undefined ? {} : {step: row.step}),
    ...(row.activeMs === undefined ? {} : {activeMs: row.activeMs}),
    up,
    blocks: blocks?.length ? blocks : up,
    changes,
    gross,
    net,
  }
}

export function panelShownRowsOf(rows: readonly RequestRecord[]): RequestRecord[] {
  return panelWindowOf(rows)?.shown ?? []
}

export function panelStepsOf(rows: readonly RequestRecord[], blocks?: Record<number, PanelBlock[]>): PanelStep[] {
  const window = panelWindowOf(rows)
  if (window === null) return []
  const steps = preprocessTimeline([window.baseline, ...window.shown], true, null)
    .requests.slice(1)
    .map(row => stepOf(row, blocks?.[row.seq]))
  let max = 1
  for (const step of steps) if (step.gross > max) max = step.gross
  return steps.map(step => ({...step, blocks: capPanelBlocks(step.blocks, maxPanelBlocksOf(Math.pow(step.gross / max, PANEL_BAR_EXPONENT) * PANEL_PLOT_HEIGHT))}))
}

export function panelFlagsOf(rows: readonly RequestRecord[], events: readonly ContextEventRecord[]): MilestoneGroup[] {
  const window = panelWindowOf(rows)
  if (window === null) return []
  const from = window.baseline.seq
  return milestonesOf(
    window.shown,
    events.filter(event => event.seq > from),
    'step',
  ).filter(group => group.anchor === 'boundary')
}

export function panelHeadRows(head: ContextTimeline | null, headerSeqs?: readonly number[]): PanelHeadRows {
  if (head === null) return {rows: null, events: [], seq: null}
  if (head.requests.length > 0) {
    const rows = head.requests.slice(-PANEL_SERIES_ROWS)
    return {
      rows,
      events: head.events,
      seq: head.last?.seq ?? rows[rows.length - 1].seq,
      blocks: panelBlocksOf(rows, {nodes: head.nodes, archive: head.archive, systems: head.systems, systemArchive: head.systemArchive, headerSeqs}),
    }
  }
  return {rows: null, events: [], seq: head.last?.seq ?? null}
}

export async function readPanelRecent(sessionId: string, signal: AbortSignal): Promise<PanelRecentRead> {
  const read = await postRoute(FACTS_ROUTE, {sessionId, parts: ['recent'], window: {requestsTail: PANEL_SERIES_ROWS}}, factsOf, {label: 'panel recent', signal})
  const recent = read === null || read.missing?.includes('recent') === true ? undefined : read.parts.recent
  if (recent === undefined) return {requests: null, events: []}
  return {requests: recent.requests, events: recent.events, ...(recent.blocks === undefined ? {} : {blocks: recent.blocks})}
}

export async function readPanelBriefs(sessionId: string, signal: AbortSignal): Promise<BriefRowFacts[] | null> {
  const read = await postRoute(FACTS_ROUTE, {sessionId, parts: ['brief'], window: {requestsTail: PANEL_SERIES_ROWS}}, factsOf, {label: 'panel brief', signal})
  if (read === null || read.missing?.includes('brief') === true || read.parts.brief === undefined) return null
  return read.parts.brief
}
