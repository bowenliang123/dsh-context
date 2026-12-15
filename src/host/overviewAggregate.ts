import { CATS, RING_ORDER } from '../shared/categories'
import { dayKeyOf, endOfDayKey, shiftDayKey, startOfDayKey, startOfRecentRange } from '../shared/days'
import { mergeCostUsage } from '../shared/pricing'
import type {
  ActivityDay,
  BackfillCoverage,
  OverviewCoverage,
  OverviewDay,
  OverviewGroupCount,
  OverviewPageRow,
  OverviewPartTotal,
  OverviewPick,
  OverviewProjectStat,
  OverviewRange,
  OverviewSeriesBucket,
  OverviewSort,
  OverviewSummary,
  OverviewTallyField,
  OverviewTallyStat,
  SessionCostUsage,
  TokenPartTotals,
  TimingTotals,
} from '../shared/types'
import type { CostSource } from './cost'
import { optionalNumOf } from './overviewDecode'
import { activityTotalsOf, type HostRow, type HostTimeline, type WorkspaceState } from './overviewCorpus'
import { addTimingTotals, addTokenDays, balanceTokenTotals, timingTotalsOf } from './requestLedger'

const PAGE_SIZE = 12

const UNGROUPED_KEY = '__ungrouped__'

export interface Window {
  start: number
  end: number | null
}

interface UsageTotals {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  total: number
}

export interface Filters {
  window: Window
  day: string | null
  coverage: OverviewCoverage
  group: string | null
  query: string
  pick: OverviewPick | null
}

export function windowOf(
  range: OverviewRange,
  day: string | null,
  now: number,
  calendar?: { from: string; to: string },
): Window {
  if (day !== null) {
    const start = startOfDayKey(day)
    const end = endOfDayKey(day)
    if (start !== null && end !== null) return { start, end }
  }
  if (calendar !== undefined) {
    const [from, to] = calendar.from <= calendar.to
      ? [calendar.from, calendar.to]
      : [calendar.to, calendar.from]
    const start = startOfDayKey(from)
    const end = endOfDayKey(to)
    if (start !== null && end !== null) return { start, end }
  }
  if (typeof range === 'object') {
    return range.start > range.end
      ? { start: range.end, end: range.start }
      : { start: range.start, end: range.end }
  }
  return { start: startOfRecentRange(range, now), end: null }
}

function dayInScope(key: string, scope: Window): boolean {
  const floor = dayKeyOf(scope.start)
  const ceiling = scope.end === null ? null : dayKeyOf(scope.end)
  return (floor === null || key >= floor) && (ceiling === null || key <= ceiling)
}

function hasActivity(entry: ActivityDay): boolean {
  return entry.tokens > 0 || entry.requests > 0 || (entry.turns ?? 0) > 0
    || (entry.toolCalls ?? 0) > 0 || (entry.wallMs ?? 0) > 0 || entry.skills !== undefined
}

function dayPredicate(filters: Filters): (key: string) => boolean {
  if (filters.day !== null) return key => key === filters.day
  return key => dayInScope(key, filters.window)
}

function inGroup(row: HostRow, group: string | null): boolean {
  if (group === null) return true
  return group === UNGROUPED_KEY ? row.group === undefined : row.group === group
}

function hasTally(row: HostRow, pick: OverviewPick, admit: (key: string) => boolean): boolean {
  const days = row.activity?.days
  if (days === undefined) return false
  for (const key of Object.keys(days)) {
    if (admit(key) && days[key][pick.field]?.[pick.name] !== undefined) return true
  }
  return false
}

export function matches(row: HostRow, filters: Filters): boolean {
  if (filters.coverage !== 'all' && row.archived !== (filters.coverage === 'archived')) return false
  if (!inGroup(row, filters.group)) return false
  let inScope = row.session.updatedAt >= filters.window.start
    && (filters.window.end === null || row.session.updatedAt <= filters.window.end)
  if (!inScope) {
    const days = row.activity?.days
    if (days !== undefined) {
      for (const key of Object.keys(days)) {
        if (dayInScope(key, filters.window) && hasActivity(days[key])) {
          inScope = true
          break
        }
      }
    }
  }
  if (!inScope) return false
  if (filters.day !== null) {
    const entry = row.activity?.days[filters.day]
    if (entry === undefined || (entry.tokens <= 0 && entry.requests <= 0)) return false
  }
  if (filters.query !== '') {
    const inTitle = row.session.title.toLowerCase().includes(filters.query)
    const inCwd = row.session.cwd?.toLowerCase().includes(filters.query)
    const lastUser = row.session.timeline?.lastUser
    const inLastUser = typeof lastUser === 'string' && lastUser.toLowerCase().includes(filters.query)
    if (!inTitle && !inCwd && !inLastUser) return false
  }
  if (filters.pick !== null && !hasTally(row, filters.pick, dayPredicate(filters))) return false
  return true
}

function usageTotalsOf(usage: SessionCostUsage): UsageTotals {
  const totals: UsageTotals = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 }
  for (const models of Object.values(usage)) {
    for (const periods of Object.values(models)) {
      for (const period of ['peak', 'off'] as const) {
        const bucket = periods[period]
        if (bucket === undefined) continue
        totals.input += bucket.uncached
        totals.cacheRead += bucket.cacheRead
        totals.cacheWrite += bucket.cacheWrite
        totals.output += bucket.output
      }
    }
  }
  totals.total = totals.input + totals.cacheRead + totals.cacheWrite + totals.output
  return totals
}

function cacheHitOf(totals: UsageTotals | null): string | null {
  if (totals === null) return null
  const billed = totals.input + totals.cacheRead + totals.cacheWrite
  if (!(billed > 0)) return null
  const scaled = Math.trunc((totals.cacheRead / billed) * 100 * 100 + 1e-9)
  return `${Math.floor(scaled / 100)}.${String(scaled % 100).padStart(2, '0')}`
}

function activeMsOf(timing: TimingTotals | null): number {
  if (timing === null) return 0
  const wall = timing.wallMs > 0 ? timing.wallMs : 0
  const idle = timing.idleMs !== undefined && timing.idleMs > 0 ? Math.min(timing.idleMs, wall) : 0
  return wall - idle
}

function toolMsOf(timing: TimingTotals | null): number {
  if (timing === null) return 0
  return timing.toolBusyMs as number
}

function tokenPartsOf(totals: TokenPartTotals): OverviewPartTotal[] | null {
  const parts: OverviewPartTotal[] = []
  for (const key of RING_ORDER) {
    const value = totals[key] ?? 0
    if (value > 0) parts.push({ key, value })
  }
  return parts.length > 0 ? parts : null
}

function utcDayOf(key: string): number | null {
  const time = Date.parse(`${key}T00:00:00Z`)
  return Number.isFinite(time) ? Math.round(time / 86_400_000) : null
}

export function seriesOf(
  from: string | null,
  to: string | null,
  tokenByDay: ReadonlyMap<string, number>,
  costByDay: ReadonlyMap<string, SessionCostUsage | null>,
  cost: CostSource,
): OverviewSeriesBucket[] {
  if (from === null || to === null) return []
  const firstDay = utcDayOf(from) as number
  const lastDay = utcDayOf(to) as number
  const totalDays = lastDay - firstDay + 1
  const bucketDays = totalDays <= 31 ? 1 : Math.ceil(totalDays / 8)
  const count = Math.ceil(totalDays / bucketDays)
  const tokensByBucket = new Array<number>(count).fill(0)
  const costsByBucket = new Array<SessionCostUsage | null>(count).fill(null)
  for (const [key, value] of tokenByDay) {
    const offset = utcDayOf(key)
    if (offset === null) continue
    const relative = offset - firstDay
    if (relative < 0 || relative >= totalDays) continue
    const index = Math.floor(relative / bucketDays)
    tokensByBucket[index] += value
  }
  for (const [key, value] of costByDay) {
    const offset = utcDayOf(key)
    if (offset === null) continue
    const relative = offset - firstDay
    if (relative < 0 || relative >= totalDays) continue
    const index = Math.floor(relative / bucketDays)
    costsByBucket[index] = mergeCostUsage(costsByBucket[index], value)
  }
  const buckets: OverviewSeriesBucket[] = []
  for (let index = 0; index < count; index++) {
    const start = shiftDayKey(from, index * bucketDays) as string
    const end = shiftDayKey(from, Math.min(totalDays - 1, (index + 1) * bucketDays - 1)) as string
    buckets.push({ from: start, to: end, tokens: tokensByBucket[index], costUsd: cost.usd(costsByBucket[index]) })
  }
  return buckets
}

export function summaryOf(
  allRows: readonly HostRow[],
  rows: readonly HostRow[],
  filters: Filters,
  cost: CostSource,
  coverage: BackfillCoverage,
  now: number,
): OverviewSummary {
  const admit = dayPredicate(filters)
  let usage: SessionCostUsage | null = null
  let tokens = 0
  let turns = 0
  let timing: TimingTotals | null = null
  const tokenTotals: TokenPartTotals = {}
  const tokenByDay = new Map<string, number>()
  const costByDay = new Map<string, SessionCostUsage | null>()
  let costSessions = 0
  let usageSessions = 0
  let sessionsArchived = 0
  for (const row of rows) {
    const totals = activityTotalsOf(row.activity, admit)
    usage = mergeCostUsage(usage, totals.usage)
    tokens += totals.tokens
    turns += totals.turns
    if (cost.complete(totals.usage)) costSessions++
    if (totals.usage !== null) usageSessions++
    if (row.archived) sessionsArchived++
    for (const member of row.family) {
      timing = addTimingTotals(timing, timingTotalsOf(member.timeline?.timingDays, admit))
      addTokenDays(tokenTotals, member.timeline?.tokenDays, admit)
    }
    const days = row.activity?.days
    if (days !== undefined) {
      for (const key of Object.keys(days)) {
        if (!admit(key)) continue
        const entry = days[key]
        tokenByDay.set(key, (tokenByDay.get(key) ?? 0) + entry.tokens)
        if (entry.cost !== undefined) costByDay.set(key, mergeCostUsage(costByDay.get(key), entry.cost))
      }
    }
  }
  const usageTotals = usage === null ? null : usageTotalsOf(usage)
  const tokenParts = tokenPartsOf(balanceTokenTotals(tokenTotals, tokens))
  const windowTiming = {
    calls: timing?.calls ?? 0,
    toolCalls: timing?.toolCalls ?? 0,
    toolsMs: toolMsOf(timing),
    activeMs: activeMsOf(timing),
  }
  const end = filters.window.end ?? now
  return {
    sessions: rows.length,
    sessionsTotal: allRows.length,
    sessionsArchived,
    archivedScoped: sessionsArchived,
    tokens,
    turns,
    costUsd: cost.usd(usage),
    costSessions,
    usageSessions,
    cacheHit: cacheHitOf(usageTotals),
    tokenParts,
    timing,
    windowTiming,
    series: seriesOf(dayKeyOf(filters.window.start), dayKeyOf(end), tokenByDay, costByDay, cost),
    window: {
      start: filters.window.start,
      end: filters.window.end,
      from: dayKeyOf(filters.window.start),
      to: dayKeyOf(end),
    },
    coverage,
  }
}

export function daysOf(allRows: readonly HostRow[], cost: CostSource): OverviewDay[] {
  const totals = new Map<string, { tokens: number; sessions: number; requests: number; cost: SessionCostUsage | null }>()
  for (const row of allRows) {
    const days = row.activity?.days
    if (days === undefined) continue
    for (const key of Object.keys(days)) {
      const entry = days[key]
      if (entry.tokens <= 0 && entry.requests <= 0) continue
      const day = totals.get(key) ?? { tokens: 0, sessions: 0, requests: 0, cost: null }
      day.tokens += entry.tokens
      day.requests += entry.requests
      day.sessions += 1
      day.cost = mergeCostUsage(day.cost, entry.cost)
      totals.set(key, day)
    }
  }
  return [...totals]
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([key, day]) => ({ key, tokens: day.tokens, sessions: day.sessions, costUsd: cost.usd(day.cost) }))
}

export function sortOf(rows: readonly HostRow[], sort: OverviewSort): HostRow[] {
  const copy = [...rows]
  if (sort === 'tokens') copy.sort((left, right) => right.totals.tokens - left.totals.tokens)
  else if (sort === 'context') {
    copy.sort((left, right) => (right.session.timeline?.total ?? -1) - (left.session.timeline?.total ?? -1))
  } else {
    copy.sort((left, right) => right.session.updatedAt - left.session.updatedAt)
  }
  return copy
}

export function pageOf<T>(items: readonly T[], page: number): { items: T[]; index: number; count: number } {
  const count = Math.max(1, Math.ceil(items.length / PAGE_SIZE))
  const index = Math.min(Math.max(0, page), count - 1)
  return { items: items.slice(index * PAGE_SIZE, (index + 1) * PAGE_SIZE), index, count }
}

function compositionPartsOf(timeline: HostTimeline | null): OverviewPartTotal[] {
  const current = timeline?.current
  if (current === null || current === undefined) return []
  const parts: OverviewPartTotal[] = []
  for (const category of CATS) {
    const value = optionalNumOf(current[category.key])
    if (value !== undefined && value > 0) parts.push({ key: category.key, value })
  }
  return parts
}

export function pageRowOf(row: HostRow, cost: CostSource): OverviewPageRow {
  const session = row.session
  const timeline = session.timeline
  const pageRow: OverviewPageRow = {
    id: session.id,
    title: session.title,
    updatedAt: session.updatedAt,
    running: row.running,
    archived: row.archived,
    tokens: row.totals.tokens,
    turns: timeline?.turns ?? 0,
    parts: compositionPartsOf(timeline),
    total: timeline?.total ?? 0,
    costUsd: cost.usd(row.totals.usage),
  }
  if (session.cwd !== undefined) pageRow.cwd = session.cwd
  if (row.group !== undefined) pageRow.group = row.group
  if (timeline?.steps !== undefined) pageRow.steps = timeline.steps
  if (timeline?.contextWindow !== undefined) pageRow.contextWindow = timeline.contextWindow
  if (timeline?.maxOutputTokens !== undefined) pageRow.maxOutputTokens = timeline.maxOutputTokens
  if (timeline?.model !== undefined) pageRow.model = timeline.model
  if (timeline?.lastUser !== undefined) pageRow.lastUser = timeline.lastUser
  if (row.createdDay !== undefined) pageRow.createdDay = row.createdDay
  return pageRow
}

export function groupCountsOf(rows: readonly HostRow[], workspace: WorkspaceState): OverviewGroupCount[] {
  const counts = new Map<string, number>()
  let ungrouped = 0
  for (const row of rows) {
    if (row.group === undefined) ungrouped++
    else counts.set(row.group, (counts.get(row.group) ?? 0) + 1)
  }
  const groups: OverviewGroupCount[] = []
  for (const title of workspace.titles) {
    const count = counts.get(title) ?? 0
    if (count > 0) groups.push({ key: title, count })
  }
  if (ungrouped > 0) groups.push({ key: UNGROUPED_KEY, count: ungrouped })
  return groups
}

export function projectStatsOf(rows: readonly HostRow[]): OverviewProjectStat[] {
  const stats = new Map<string, OverviewProjectStat>()
  for (const row of rows) {
    const key = row.group ?? UNGROUPED_KEY
    const days = row.activity?.days
    let tokens = 0
    if (days !== undefined) {
      for (const day of Object.keys(days)) {
        tokens += days[day].tokens
      }
    }
    const prev = stats.get(key)
    if (prev === undefined) stats.set(key, { key, tokens, sessions: 1 })
    else {
      prev.tokens += tokens
      prev.sessions += 1
    }
  }
  return [...stats.values()].filter(stat => stat.tokens > 0).sort((left, right) => (right.tokens - left.tokens)
    || left.key.localeCompare(right.key))
}

export function tallyStatsOf(rows: readonly HostRow[], field: OverviewTallyField): OverviewTallyStat[] {
  const stats = new Map<string, OverviewTallyStat>()
  for (const row of rows) {
    const days = row.activity?.days
    if (days === undefined) continue
    const rowHas = new Set<string>()
    for (const key of Object.keys(days)) {
      const table = days[key][field]
      if (table === undefined) continue
      for (const name of Object.keys(table)) {
        const tally = table[name]
        const prev = stats.get(name)
        if (prev === undefined) stats.set(name, { name, n: tally.n, sessions: 1, last: tally.last })
        else {
          prev.n += tally.n
          prev.last = Math.max(prev.last, tally.last)
          if (!rowHas.has(name)) prev.sessions += 1
        }
        rowHas.add(name)
      }
    }
  }
  return [...stats.values()].sort((left, right) => (right.n - left.n)
    || (right.last - left.last)
    || (left.name < right.name ? -1 : 1))
}
