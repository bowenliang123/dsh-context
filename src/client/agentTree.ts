import type { PartsPart } from './categories'
import type {
  ContextBreakdown, ContextPressure, ContextTimeline, SessionCostRead, SessionCostUsage, TokenUsage,
} from '../shared/types'
import { mergeCostUsage } from './cost'
import { headlineOf, occupancyPercent, type Headline } from './headline'
import { asRecord, contextBreakdownOf, contextPressureOf, numOf, timelineOf, tokenUsageOf, activeMsOf } from './services'

export interface SessionsFaceLike {
  list?: {
    getSnapshot(): unknown
    subscribe(fn: () => void): () => void
  }
  refreshSubagents?(parentSessionId: string): Promise<unknown>
}

export interface AgentRow {
  displayTitle?: string
  title?: string
  parentId?: string
  origin?: 'subagent' | 'side'
  running: boolean
  blank: boolean
  updatedAt: number
  projections?: Record<string, unknown>
}

interface AgentIdentity {
  mode: 'one-shot' | 'continuable'
  label?: string
}

interface AgentStats {
  head: Headline | null
  requests: number
  billed: number | null
  costUsage: SessionCostUsage | null
  costRead?: SessionCostRead | null
  detailRev?: number
  durationMs: number | null
  identity: AgentIdentity | null
  model?: string
  reasoningEffort?: string
}

export interface AgentSelfStats {
  head: Headline | null
  billed: number | null
  requests: number
  costUsage?: SessionCostUsage | null
  costRead?: SessionCostRead | null
  detailRev?: number
  durationMs?: number | null
}

export interface AgentNode extends AgentStats {
  id: string
  label: string
  parentId?: string
  depth: number
  family: number
  isCurrent: boolean
  running: boolean
  completed: boolean
  subagent: boolean
  updatedAt: number
}

export interface AgentForest {
  nodes: AgentNode[]
  edges: { from: string; to: string }[]
  solo: boolean
}

export const AGENT_CARD_H = 116
export const AGENT_CARD_COMPACT_H = 92
const SLOT_MAX = 276
const SLOT_MIN = 190
const CARD_GUTTER = 12
const LEVEL_H = AGENT_CARD_H + 64
const PAD_Y = 48

const rowCache = new WeakMap<object, AgentRow>()

export function agentRowOf(value: unknown): AgentRow | null {
  const rec = asRecord(value)
  if (rec === null) return null
  const cached = rowCache.get(rec)
  if (cached !== undefined) return cached
  const projections = asRecord(rec.projectionValues)
  const row: AgentRow = {
    ...(typeof rec.displayTitle === 'string' ? { displayTitle: rec.displayTitle } : {}),
    ...(typeof rec.title === 'string' ? { title: rec.title } : {}),
    ...(typeof rec.parentId === 'string' ? { parentId: rec.parentId } : {}),
    ...(rec.origin === 'subagent' || rec.origin === 'side' ? { origin: rec.origin } : {}),
    running: rec.running === true,
    blank: rec.blank === true,
    updatedAt: numOf(rec.updatedAt),
    ...(projections !== null ? { projections } : {}),
  }
  rowCache.set(rec, row)
  return row
}

export function familyParentOf(row: AgentRow | undefined): string | undefined {
  return row?.origin === 'subagent' ? row.parentId : undefined
}

export function modelLabelOf(model: string | undefined, effort: string | undefined): string | undefined {
  if (model === undefined) return undefined
  return effort === undefined ? model : `${model} (${effort})`
}

export function providerModelLabelOf(
  provider: string | undefined,
  model: string | undefined,
  effort: string | undefined,
): string {
  const label = modelLabelOf(model || undefined, effort ?? 'default')
  if (label === undefined) return provider ?? ''
  return provider ? `${provider} · ${label}` : label
}

export function agentIdentityOf(value: unknown): AgentIdentity | null {
  const rec = asRecord(value)
  if (rec === null) return null
  if (rec.mode !== 'one-shot' && rec.mode !== 'continuable') return null
  return { mode: rec.mode, ...(typeof rec.label === 'string' && rec.label !== '' ? { label: rec.label } : {}) }
}

export function agentDurationOf(value: unknown): number | null {
  const rec = asRecord(value)
  if (rec === null) return null
  const settled = numOf(rec.settledMs)
  const active = asRecord(rec.active)
  const openMs = active !== null ? Math.max(0, numOf(active.through) - numOf(active.since)) : 0
  const total = settled + openMs
  return total > 0 ? total : null
}

export function agentTurnCompletedOf(value: unknown): boolean {
  return asRecord(value)?.lastTurnCompleted === true
}

export function agentStatsOf(values: Record<string, unknown> | undefined): AgentStats {
  const timeline = timelineOf(values?.contextTimeline)
  const pressure = contextPressureOf(values?.contextPressure)
  const breakdown = contextBreakdownOf(values?.contextBreakdown)
  const usage = tokenUsageOf(values?.tokenUsage)
  let head: Headline | null = null
  if (timeline !== null) {
    head = headlineOf(timeline, pressure, breakdown)
  } else if (pressure !== null) {
    const tokens = typeof pressure.projectedTokens === 'number' ? pressure.projectedTokens
      : typeof pressure.pressureTokens === 'number' ? pressure.pressureTokens
        : null
    if (tokens !== null) {
      const window = typeof pressure.contextWindow === 'number' && pressure.contextWindow > 0
        ? pressure.contextWindow
        : undefined
      head = { tokens, window, pct: window !== undefined ? occupancyPercent(tokens, window) : null, parts: [] }
    }
  }
  return {
    head,
    requests: timeline !== null ? (timeline.counts?.steps ?? timeline.requests.length) : 0,
    billed: billedOf(usage),
    costUsage: timeline?.cost ?? null,
    costRead: timeline?.costRead ?? null,
    ...(timeline?.detailRev === undefined ? {} : { detailRev: timeline.detailRev }),
    durationMs: agentDurationOf(values?.subagentTiming),
    identity: agentIdentityOf(values?.subagent),
    ...(timeline !== null && typeof timeline.model === 'string' ? { model: timeline.model } : {}),
    ...(timeline !== null && typeof timeline.reasoningEffort === 'string' ? { reasoningEffort: timeline.reasoningEffort } : {}),
  }
}

function billedOf(usage: TokenUsage | null): number | null {
  return usage !== null
    ? numOf(usage.uncachedInputTokens) + numOf(usage.outputTokens) + numOf(usage.cacheReadTokens) + numOf(usage.cacheWriteTokens)
    : null
}

export function agentSelfOf(
  timeline: ContextTimeline,
  pressure: ContextPressure | null,
  breakdown: ContextBreakdown | null,
  usage: TokenUsage | null,
): AgentSelfStats {
  return {
    head: headlineOf(timeline, pressure, breakdown),
    billed: billedOf(usage),
    requests: timeline.counts?.steps ?? timeline.requests.length,
    costUsage: timeline.cost ?? null,
    costRead: timeline.costRead ?? null,
    ...(timeline.detailRev === undefined ? {} : { detailRev: timeline.detailRev }),
    durationMs: timeline.timing != null && timeline.timing.wallMs > 0 ? activeMsOf(timeline.timing) : null,
  }
}

function catalogOrderOf(values: Record<string, unknown> | undefined): Map<string, number> | null {
  const cat = values?.subagentCatalog
  if (!Array.isArray(cat)) return null
  const order = new Map<string, number>()
  for (const entry of cat) {
    const rec = asRecord(entry)
    if (rec === null || typeof rec.id !== 'string' || rec.id === '') continue
    if (!order.has(rec.id)) order.set(rec.id, order.size)
  }
  return order.size > 0 ? order : null
}

interface AgentChild {
  id: string
  row: AgentRow
}

function byAgentActivity(aId: string, a: AgentRow, bId: string, b: AgentRow): number {
  return Number(b.running) - Number(a.running) || b.updatedAt - a.updatedAt || (aId < bId ? -1 : 1)
}

export function familyChildrenOf(rows: ReadonlyMap<string, AgentRow>): Map<string, AgentChild[]> {
  const childrenOf = new Map<string, AgentChild[]>()
  for (const [id, row] of rows) {
    const parentId = familyParentOf(row)
    if (parentId === undefined) continue
    const list = childrenOf.get(parentId) ?? []
    list.push({ id, row })
    childrenOf.set(parentId, list)
  }
  return childrenOf
}

function familyRowsOf(snapshot: unknown, keepBlank?: string): Map<string, AgentRow> | null {
  const byId = asRecord(asRecord(snapshot)?.byId)
  if (byId === null) return null
  const rows = new Map<string, AgentRow>()
  for (const key of Object.keys(byId)) {
    const row = agentRowOf(byId[key])
    if (row !== null && (!row.blank || key === keepBlank)) rows.set(key, row)
  }
  return rows
}

function familyDescendantsOf(rows: ReadonlyMap<string, AgentRow>, currentId: string): AgentChild[] {
  const childrenOf = familyChildrenOf(rows)
  const seen = new Set<string>([currentId])
  const queue = [currentId]
  const out: AgentChild[] = []
  for (let i = 0; i < queue.length; i++) {
    for (const kid of childrenOf.get(queue[i]) ?? []) {
      if (seen.has(kid.id)) continue
      seen.add(kid.id)
      out.push(kid)
      queue.push(kid.id)
    }
  }
  return out
}

export interface SubagentListRow {
  id: string
  label: string
  running: boolean
  updatedAt: number
}

export function subagentListOf(snapshot: unknown, currentId: string | undefined): SubagentListRow[] | null {
  const rows = familyRowsOf(snapshot, currentId)
  if (rows === null || currentId === undefined || currentId === '' || !rows.has(currentId)) return null
  return familyDescendantsOf(rows, currentId)
    .sort((a, b) => byAgentActivity(a.id, a.row, b.id, b.row))
    .map(({ id, row }) => ({
      id,
      label: agentIdentityOf(row.projections?.subagent)?.label ?? row.title ?? row.displayTitle ?? id,
      running: row.running,
      updatedAt: row.updatedAt,
    }))
}

export function agentForestOf(
  snapshot: unknown,
  currentId: string | undefined,
  self?: AgentSelfStats,
  fetched?: ReadonlyMap<string, unknown>,
): AgentForest | null {
  const rows = familyRowsOf(snapshot, currentId)
  if (rows === null || currentId === undefined || currentId === '') return null

  if (!rows.has(currentId)) {
    rows.set(currentId, { running: false, blank: false, updatedAt: 0 })
  }

  let root = currentId
  const chain = new Set<string>([currentId])
  for (;;) {
    const parent = familyParentOf(rows.get(root))
    if (parent === undefined || !rows.has(parent) || chain.has(parent)) break
    chain.add(parent)
    root = parent
  }
  const rootRow = rows.get(root)
  /* v8 ignore next 2 */
  if (rootRow === undefined) return null

  const childrenOf = familyChildrenOf(rows)
  for (const [pid, kids] of childrenOf) {
    const order = catalogOrderOf(rows.get(pid)?.projections)
    kids.sort((a, b) => {
      const ra = order?.get(a.id)
      const rb = order?.get(b.id)
      if (ra !== undefined || rb !== undefined) {
        if (ra === undefined) return 1
        if (rb === undefined) return -1
        return ra - rb
      }
      return byAgentActivity(a.id, a.row, b.id, b.row)
    })
  }

  const nodes: AgentNode[] = []
  const edges: { from: string; to: string }[] = []
  const visit = (id: string, row: AgentRow, parentId: string | undefined, depth: number, seen: Set<string>, family: number): void => {
    if (seen.has(id)) return
    seen.add(id)
    const values = row.projections
    const fetchedHead = fetched !== undefined ? fetched.get(id) : undefined
    const stats = agentStatsOf(fetchedHead !== undefined && values?.contextTimeline === undefined
      ? { ...values, contextTimeline: fetchedHead }
      : values)
    const identity = stats.identity
    if (id === currentId && self !== undefined) {
      stats.head = self.head ?? stats.head
      stats.billed = self.billed ?? stats.billed
      stats.requests = self.requests > 0 ? self.requests : stats.requests
      stats.costUsage = self.costUsage ?? stats.costUsage
      stats.costRead = self.costRead ?? stats.costRead
      stats.detailRev = self.detailRev ?? stats.detailRev
      stats.durationMs = self.durationMs ?? stats.durationMs
    }
    const subagent = row.origin === 'subagent' || identity !== null
    const node: AgentNode = {
      ...stats,
      id,
      label: identity?.label ?? row.title ?? row.displayTitle ?? id,
      ...(parentId !== undefined ? { parentId } : {}),
      depth,
      family,
      isCurrent: id === currentId,
      running: row.running,
      completed: !row.running
        && (agentTurnCompletedOf(values?.subagentTiming) || (!subagent && stats.requests > 0)),
      subagent,
      updatedAt: row.updatedAt,
    }
    nodes.push(node)
    if (parentId !== undefined) edges.push({ from: parentId, to: id })
    const kids = childrenOf.get(id) ?? []
    kids.forEach((kid, ki) => {
      visit(kid.id, kid.row, id, depth + 1, seen, depth === 0 ? ki : family)
    })
  }
  visit(root, rootRow, undefined, 0, new Set(), -1)

  return { nodes, edges, solo: nodes.length === 1 }
}

const titleCache = new WeakMap<object, string | null>()

function titleOfRow(value: unknown): string | null {
  const rec = asRecord(value)
  if (rec === null) return null
  const cached = titleCache.get(rec)
  if (cached !== undefined) return cached
  const row = agentRowOf(value)
  const clean = (text: string | undefined): string | undefined => {
    if (text === undefined || text.trim() === '') return undefined
    return text.includes('<system-reminder>') ? undefined : text
  }
  const subagent = asRecord(asRecord(rec.projectionValues)?.subagent)
  const label = typeof subagent?.label === 'string' && subagent.label !== '' ? subagent.label : undefined
  const name = clean(row?.displayTitle) ?? clean(row?.title) ?? label ?? null
  titleCache.set(rec, name)
  return name
}

export function sessionTitlesOf(snapshot: unknown): Map<string, string> {
  const byId = asRecord(asRecord(snapshot)?.byId)
  const titles = new Map<string, string>()
  if (byId === null) return titles
  for (const [id, value] of Object.entries(byId)) {
    const name = titleOfRow(value)
    if (name !== null) titles.set(id, name)
  }
  return titles
}

interface SubagentCostFold {
  usage: SessionCostUsage | null
  cold: string[]
  count: number
  costRead: SessionCostRead | null
}

export function subagentCostFoldOf(
  snapshot: unknown,
  currentId: string | undefined,
  landed?: ReadonlyMap<string, ContextTimeline>,
): SubagentCostFold {
  const rows = familyRowsOf(snapshot)
  if (rows === null || currentId === undefined || currentId === '') {
    return { usage: null, cold: [], count: 0, costRead: null }
  }
  const descendants = familyDescendantsOf(rows, currentId)
  const parts: SessionCostUsage[] = []
  const cold: string[] = []
  let usd = 0
  let usdAny = false
  let complete = true
  let sawRead = false
  const reads: SessionCostRead[] = []
  for (const kid of descendants) {
    const head = landed?.get(kid.id)
    const values = kid.row.projections
    let timeline: ContextTimeline | null = null
    if (values?.contextTimeline === undefined) {
      if (head === undefined) cold.push(kid.id)
      else timeline = head
    } else {
      timeline = timelineOf(values.contextTimeline)
    }
    if (timeline?.cost !== undefined) parts.push(timeline.cost)
    const read = timeline?.costRead
    if (read !== undefined) {
      sawRead = true
      reads.push(read)
      if (!read.ready) complete = false
      if (read.usd !== null) {
        usd += read.usd
        usdAny = true
      }
    }
  }
  const costRead: SessionCostRead | null = sawRead || cold.length === 0
    ? {
      usd: usdAny ? usd : null,
      ready: complete && cold.length === 0,
      ...(reads.some(read => read.faces !== undefined) ? { faces: reads.flatMap(read => read.faces ?? []) } : {}),
      ...(reads.some(read => read.misses !== undefined) ? { misses: reads.flatMap(read => read.misses ?? []) } : {}),
    }
    : null
  return { usage: parts.length > 0 ? mergeCostUsage(...parts) : null, cold, count: descendants.length, costRead }
}

interface AgentPoint {
  id: string
  x: number
  y: number
  depth: number
}

interface AgentLink {
  to: string
  running: boolean
  color: string
  x1: number
  y1: number
  x2: number
  y2: number
}

interface AgentLayout {
  width: number
  height: number
  cardW: number
  points: AgentPoint[]
  links: AgentLink[]
}

export function layoutForest(forest: AgentForest, stageWidth = 0, compact = false): AgentLayout {
  const cardH = compact ? AGENT_CARD_COMPACT_H : AGENT_CARD_H
  const slotMax = compact ? 232 : SLOT_MAX
  const slotMin = compact ? 160 : SLOT_MIN
  const gutter = compact ? 10 : CARD_GUTTER
  const levelH = compact ? cardH + 44 : LEVEL_H
  const padY = compact ? 32 : PAD_Y
  const childrenOf = new Map<string, AgentNode[]>()
  for (const n of forest.nodes) {
    if (n.parentId === undefined) continue
    const kids = childrenOf.get(n.parentId) ?? []
    kids.push(n)
    childrenOf.set(n.parentId, kids)
  }

  const slotOf = new Map<string, number>()
  let leafSlots = 0
  const place = (node: AgentNode): number => {
    const kids = childrenOf.get(node.id) ?? []
    if (kids.length === 0) {
      const slot = leafSlots
      leafSlots++
      slotOf.set(node.id, slot)
      return slot
    }
    let first = 0
    let last = 0
    kids.forEach((kid, index) => {
      const slot = place(kid)
      if (index === 0) first = slot
      last = slot
    })
    const slot = (first + last) / 2
    slotOf.set(node.id, slot)
    return slot
  }
  /* v8 ignore next 1 */
  if (forest.nodes.length > 0) place(forest.nodes[0])

  const perLevel = stageWidth > 0 ? Math.max(1, Math.floor(stageWidth / slotMin)) : 0

  if (perLevel > 0 && leafSlots > perLevel) {
    const bandSlot = Math.min(slotMax, stageWidth / perLevel)
    const width = perLevel * bandSlot
    const points: AgentPoint[] = []
    let row = 0
    const emitBand = (nodes: AgentNode[], depth: number): void => {
      const inset = (width - nodes.length * bandSlot) / 2
      nodes.forEach((node, i) => {
        points.push({ id: node.id, x: inset + (i + 0.5) * bandSlot, y: padY + row * levelH, depth })
      })
      row++
      let band: AgentNode[] = []
      const flush = (): void => {
        if (band.length === 0) return
        const packed = band
        band = []
        emitBand(packed, depth + 1)
      }
      for (const node of nodes) {
        const kids = childrenOf.get(node.id) ?? []
        for (let start = 0; start < kids.length; start += perLevel) {
          const group = kids.slice(start, start + perLevel)
          if (band.length + group.length > perLevel) flush()
          band.push(...group)
          if (band.length === perLevel) flush()
        }
      }
      flush()
    }
    /* v8 ignore next 1 */
    if (forest.nodes.length > 0) emitBand([forest.nodes[0]], 0)
    return {
      width,
      height: padY + (row - 1) * levelH + cardH + 24,
      cardW: bandSlot - gutter,
      points,
      links: linksOf(forest, points, cardH),
    }
  }

  const slot = stageWidth > 0 && leafSlots > 1 ? Math.min(slotMax, stageWidth / leafSlots) : slotMax
  const points: AgentPoint[] = forest.nodes.map(node => ({
    id: node.id,
    /* v8 ignore next 1 */
    x: (slotOf.get(node.id) ?? 0) * slot + slot / 2,
    y: padY + node.depth * levelH,
    depth: node.depth,
  }))
  const maxDepth = points.reduce((max, p) => Math.max(max, p.depth), 0)
  return {
    width: leafSlots * slot,
    height: padY + maxDepth * levelH + cardH + 24,
    cardW: slot - gutter,
    points,
    links: linksOf(forest, points, cardH),
  }
}

export function familyHue(index: number): string {
  return `hsl(${Math.round(index * 137.508) % 360} 58% 52%)`
}

export const LEAD_HUE = 'var(--dsw-alias-state-business-primary, rgb(65, 118, 230))'

function linksOf(forest: AgentForest, points: AgentPoint[], cardH: number): AgentLink[] {
  const pointOf = new Map(points.map(p => [p.id, p]))
  const nodeOf = new Map(forest.nodes.map(n => [n.id, n]))
  const runningIds = new Set(forest.nodes.filter(n => n.running).map(n => n.id))
  const links: AgentLink[] = []
  for (const edge of forest.edges) {
    const from = pointOf.get(edge.from)
    const to = pointOf.get(edge.to)
    /* v8 ignore next 2 */
    if (from === undefined || to === undefined) continue
    links.push({
      to: edge.to,
      running: runningIds.has(edge.to),
      /* v8 ignore next 1 */
      color: familyHue(nodeOf.get(edge.to)?.family ?? 0),
      x1: from.x,
      y1: from.y + cardH,
      x2: to.x,
      y2: to.y,
    })
  }
  return links
}

export function neighborhoodOf(forest: AgentForest, id: string | null): Set<string> | null {
  if (id === null) return null
  const related = new Set<string>([id])
  let found = false
  for (const n of forest.nodes) {
    if (n.id === id) {
      found = true
      if (n.parentId !== undefined) related.add(n.parentId)
    } else if (n.parentId === id) {
      related.add(n.id)
    }
  }
  return found ? related : null
}

export function runningOnlyForestOf(forest: AgentForest): AgentForest {
  const parentOf = new Map(forest.nodes.map(node => [node.id, node.parentId]))
  const keep = new Set<string>()
  const keepChainOf = (id: string | undefined): void => {
    for (let cur = id; cur !== undefined && !keep.has(cur); cur = parentOf.get(cur)) keep.add(cur)
  }
  for (const node of forest.nodes) {
    if (node.running) keepChainOf(node.id)
  }
  keepChainOf(forest.nodes.find(node => node.isCurrent)?.id)
  return {
    nodes: forest.nodes.filter(node => keep.has(node.id)),
    edges: forest.edges.filter(edge => keep.has(edge.from) && keep.has(edge.to)),
    solo: forest.solo,
  }
}

export function runningOnlyNodeIdsOf(forest: AgentForest | null): ReadonlySet<string> {
  return new Set(forest === null ? [] : runningOnlyForestOf(forest).nodes.map(node => node.id))
}

interface BarSeg {
  key: string
  color: string
  share: number
  free: boolean
}

export function pressureColorOf(pct: number | null): string {
  if (pct === null) return 'var(--dsw-alias-border-l1)'
  if (pct >= 90) return 'var(--color-red-500)'
  if (pct >= 70) return 'var(--color-amber-500)'
  return 'var(--color-green-500)'
}

export function barSegments(parts: PartsPart[], pct: number | null, fallbackColor: string): BarSeg[] {
  const occ = pct === null ? 1 : Math.min(100, Math.max(0, pct)) / 100
  let total = 0
  for (const p of parts) total += p.value > 0 ? p.value : 0
  const segs: BarSeg[] = []
  let acc = 0
  if (total > 0) {
    for (const p of parts) {
      if (p.value <= 0) continue
      const share = (p.value / total) * occ
      if (share <= 0) continue
      segs.push({ key: p.key, color: p.color, share, free: false })
      acc += share
    }
  } else if (pct !== null && occ > 0) {
    segs.push({ key: 'fill', color: fallbackColor, share: occ, free: false })
    acc = occ
  }
  if (pct !== null && acc < 1) {
    segs.push({ key: 'free', color: '', share: 1 - acc, free: true })
  }
  return segs
}

export function sessionsFaceOf(ctx: { get(name: string): unknown }): SessionsFaceLike | null {
  if (typeof ctx.get !== 'function') return null
  const rec = asRecord(ctx.get('sessions'))
  if (rec === null) return null
  const list = asRecord(rec.list)
  if (list === null || typeof list.getSnapshot !== 'function' || typeof list.subscribe !== 'function') return null
  return rec
}

export function fmtDurationCompact(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}
