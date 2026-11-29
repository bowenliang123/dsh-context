import { endOfDayKey, startOfDayKey, startOfRecentRange } from '../shared/days'
import type { DefaultOverviewRange } from '../shared/types'

export type OverviewCoverage = 'all' | 'active' | 'archived'

export type OverviewRange = DefaultOverviewRange

export interface RangeWindow {
  start: number
  end: number | null
}

export interface DayRange {
  from: string
  to: string
}

export function orderedDayRange(a: string, b: string): DayRange {
  return a <= b ? { from: a, to: b } : { from: b, to: a }
}

export function rangeWindowOf(range: OverviewRange, now: number): RangeWindow {
  return { start: startOfRecentRange(range, now), end: null }
}

export function dayRangeWindow(range: DayRange): { start: number; end: number } | null {
  const ordered = orderedDayRange(range.from, range.to)
  const start = startOfDayKey(ordered.from)
  const end = endOfDayKey(ordered.to)
  if (start === null || end === null) return null
  return { start, end }
}

export type OverviewSort = 'recent' | 'tokens' | 'context'

export type TallyField = 'skills' | 'tools' | 'cmds'

export interface TallyStat {
  name: string
  n: number
  sessions: number
  last: number
}
