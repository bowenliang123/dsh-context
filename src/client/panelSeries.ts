import type { ContextEventRecord, ContextTimeline, RequestRecord } from '../shared/types'
import { CATS, type PartsPart } from '../shared/categories'
import type { BriefRowFacts } from '../shared/brief'
import { PANEL_SERIES_ROWS, PANEL_STEP_COUNT } from '../shared/panel'
import { FACTS_ROUTE } from './apiRoutes'
import { postRoute } from './route'
import { factsOf } from './timelineWire'
import { milestonesOf, type MilestoneGroup } from './components/timelineMilestones'
import { preprocessTimeline } from './components/timelineModel'

export { PANEL_SERIES_ROWS, PANEL_STEP_COUNT }

export interface PanelStep {
  readonly seq: number
  readonly turn?: number
  readonly step?: number
  readonly activeMs?: number
  readonly up: PartsPart[]
  readonly changes: PartsPart[]
  readonly gross: number
  readonly net: number
}

export interface PanelHeadRows {
  readonly rows: RequestRecord[] | null
  readonly events: ContextEventRecord[]
  readonly seq: number | null
}

export interface PanelRecentRead {
  readonly requests: RequestRecord[] | null
  readonly events: ContextEventRecord[]
}

interface PanelWindow {
  readonly baseline: RequestRecord
  readonly shown: RequestRecord[]
}

function stepOf(row: RequestRecord): PanelStep {
  const up: PartsPart[] = []
  const changes: PartsPart[] = []
  let gross = 0
  let net = 0
  for (const cat of CATS) {
    const value = row[cat.key] as number
    net += value
    if (value === 0) continue
    const part = { key: cat.key, color: cat.color, value }
    changes.push(part)
    if (value > 0) {
      up.push(part)
      gross += value
    }
  }
  return {
    seq: row.seq,
    ...row.turn === undefined ? {} : { turn: row.turn },
    ...row.step === undefined ? {} : { step: row.step },
    ...row.activeMs === undefined ? {} : { activeMs: row.activeMs },
    up,
    changes,
    gross,
    net,
  }
}

function panelWindowOf(rows: readonly RequestRecord[]): PanelWindow | null {
  if (rows.length < 2) return null
  const start = Math.max(1, rows.length - PANEL_STEP_COUNT)
  return { baseline: rows[start - 1], shown: rows.slice(start) }
}

export function panelShownRowsOf(rows: readonly RequestRecord[]): RequestRecord[] {
  return panelWindowOf(rows)?.shown ?? []
}

export function panelStepsOf(rows: readonly RequestRecord[]): PanelStep[] {
  const window = panelWindowOf(rows)
  if (window === null) return []
  return preprocessTimeline([window.baseline, ...window.shown], true, null).requests
    .slice(1)
    .map(stepOf)
}

export function panelFlagsOf(
  rows: readonly RequestRecord[],
  events: readonly ContextEventRecord[],
): MilestoneGroup[] {
  const window = panelWindowOf(rows)
  if (window === null) return []
  const from = window.baseline.seq
  return milestonesOf(window.shown, events.filter(event => event.seq > from), 'step')
    .filter(group => group.anchor === 'boundary')
}

export function panelHeadRows(head: ContextTimeline | null): PanelHeadRows {
  if (head === null) return { rows: null, events: [], seq: null }
  if (head.requests.length > 0) {
    const rows = head.requests.slice(-PANEL_SERIES_ROWS)
    return { rows, events: head.events, seq: head.last?.seq ?? rows[rows.length - 1].seq }
  }
  return { rows: null, events: [], seq: head.last?.seq ?? null }
}

export async function readPanelRecent(sessionId: string, signal: AbortSignal): Promise<PanelRecentRead> {
  const read = await postRoute(FACTS_ROUTE, {
    sessionId,
    parts: ['recent'],
    window: { requestsTail: PANEL_SERIES_ROWS },
  }, factsOf, { label: 'panel recent', signal })
  const recent = read === null || read.missing?.includes('recent') === true ? undefined : read.parts.recent
  if (recent === undefined) return { requests: null, events: [] }
  return { requests: recent.requests, events: recent.events }
}

export async function readPanelBriefs(sessionId: string, signal: AbortSignal): Promise<BriefRowFacts[] | null> {
  const read = await postRoute(FACTS_ROUTE, {
    sessionId,
    parts: ['brief'],
    window: { requestsTail: PANEL_SERIES_ROWS },
  }, factsOf, { label: 'panel brief', signal })
  if (read === null || read.missing?.includes('brief') === true || read.parts.brief === undefined) return null
  return read.parts.brief
}
