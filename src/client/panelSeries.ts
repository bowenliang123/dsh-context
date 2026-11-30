import type { ContextTimeline, RequestRecord } from '../shared/types'
import { CATS, type PartsPart } from '../shared/categories'
import { FACTS_ROUTE } from './apiRoutes'
import { postRoute } from './route'
import { factsOf } from './timelineWire'
import { preprocessTimeline } from './components/timelineModel'

export const PANEL_STEP_COUNT = 20

export const PANEL_SERIES_ROWS = PANEL_STEP_COUNT + 1

export interface PanelStep {
  readonly seq: number
  readonly turn?: number
  readonly step?: number
  readonly up: PartsPart[]
  readonly gross: number
  readonly net: number
}

export interface PanelHeadRows {
  readonly rows: RequestRecord[] | null
  readonly seq: number | null
}

export interface PanelSeriesRead {
  readonly rows: RequestRecord[] | null
}

function stepOf(row: RequestRecord): PanelStep {
  const up: PartsPart[] = []
  let gross = 0
  let net = 0
  for (const cat of CATS) {
    const value = row[cat.key] as number
    net += value
    if (value <= 0) continue
    up.push({ key: cat.key, color: cat.color, value })
    gross += value
  }
  return {
    seq: row.seq,
    ...(row.turn === undefined ? {} : { turn: row.turn }),
    ...(row.step === undefined ? {} : { step: row.step }),
    up,
    gross,
    net,
  }
}

export function panelStepsOf(rows: readonly RequestRecord[]): PanelStep[] {
  if (rows.length < 2) return []
  const recent = rows.slice(-PANEL_SERIES_ROWS)
  return preprocessTimeline([...recent], true, null).requests
    .slice(1)
    .map(stepOf)
    .slice(-PANEL_STEP_COUNT)
}

export function panelHeadRows(head: ContextTimeline | null): PanelHeadRows {
  if (head === null) return { rows: null, seq: null }
  if (head.requests.length > 0) {
    const rows = head.requests.slice(-PANEL_SERIES_ROWS)
    return { rows, seq: head.last?.seq ?? rows[rows.length - 1].seq }
  }
  return { rows: null, seq: head.last?.seq ?? null }
}

export async function readPanelSeries(sessionId: string, signal: AbortSignal): Promise<PanelSeriesRead> {
  const read = await postRoute(FACTS_ROUTE, {
    sessionId,
    parts: ['series'],
    window: { requestsTail: PANEL_SERIES_ROWS },
  }, factsOf, { label: 'panel series', signal })
  if (read === null || read.missing?.includes('series') === true) return { rows: null }
  return { rows: read.parts.series ?? null }
}
