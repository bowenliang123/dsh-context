import {billedParts} from '../shared/categories'
import {addSafeCount} from '../shared/decode'
import {TIMING_OPTIONAL_KEYS, TOKEN_PART_KEYS, type Snapshot, type TimingDay, type TimingTotals, type TokenPartKey, type TokenPartTotals} from '../shared/types'
import {addDecodeSpan, addOutputSpeed} from './foldMetering'
import type {DecodeKind} from './logShapes'

export const LEDGER_DAYS_MAX = 400

export interface KeyedTokenValue {
  key: string
  value: number
}

export interface RequestTokenUsage {
  uncached: number
  cacheRead: number
  cacheWrite: number
  output: number
}

export interface RequestGeneratedTokens {
  reasoning: number
  answers: number
  calls: number
}

export function emptyTimingDay(): TimingDay {
  return {wallMs: 0, ttftMs: 0, genMs: 0, calls: 0, toolsMs: 0, toolBusyMs: 0, toolCalls: 0}
}

function putDay<T>(days: Record<string, T> | undefined, key: string, value: T): Record<string, T> {
  const next: Record<string, T> = {...days, [key]: value}
  const keys = Object.keys(next)
  if (keys.length <= LEDGER_DAYS_MAX) return next
  keys.sort()
  const trimmed: Record<string, T> = {}
  for (const kept of keys.slice(keys.length - LEDGER_DAYS_MAX)) trimmed[kept] = next[kept]
  return trimmed
}

export function updateTimingDay(days: Record<string, TimingDay> | undefined, key: string, update: (day: TimingDay) => void): Record<string, TimingDay> {
  const next: TimingDay = {...emptyTimingDay(), ...days?.[key]}
  update(next)
  return putDay(days, key, next)
}

export function addTokenParts(days: Record<string, TokenPartTotals> | undefined, key: string, parts: TokenPartTotals): Record<string, TokenPartTotals> {
  const next: TokenPartTotals = {...days?.[key]}
  let any = false
  for (const part of TOKEN_PART_KEYS) {
    const value = parts[part]
    if (value === undefined || value <= 0) continue
    next[part] = addSafeCount(next[part] ?? 0, value)
    any = true
  }
  return any ? putDay(days, key, next) : (days ?? {})
}

export function isTokenPartKey(value: string): value is TokenPartKey {
  return (TOKEN_PART_KEYS as readonly string[]).includes(value)
}

export function tokenTotalsOf(parts: readonly KeyedTokenValue[]): TokenPartTotals {
  const totals: TokenPartTotals = {}
  for (const part of parts) {
    if (!isTokenPartKey(part.key) || !(part.value > 0)) continue
    totals[part.key] = addSafeCount(totals[part.key] ?? 0, part.value)
  }
  return totals
}

export function balanceTokenTotals(totals: TokenPartTotals, target: number): TokenPartTotals {
  let current = 0
  for (const key of TOKEN_PART_KEYS) current += totals[key] ?? 0
  let delta = target - current
  if (delta > 0) {
    totals.unattributed = addSafeCount(totals.unattributed ?? 0, delta)
    return totals
  }
  if (delta === 0) return totals
  const next: TokenPartTotals = {}
  for (const key of TOKEN_PART_KEYS) {
    const value = totals[key] ?? 0
    if (value > 0) next[key] = value
  }
  for (let index = TOKEN_PART_KEYS.length - 1; index >= 0 && delta < 0; index--) {
    const key = TOKEN_PART_KEYS[index]
    const value = next[key] ?? 0
    if (value <= 0) continue
    const take = Math.min(value, -delta)
    next[key] = value - take
    delta += take
  }
  const balanced: TokenPartTotals = {}
  for (const key of TOKEN_PART_KEYS) {
    const value = next[key] ?? 0
    if (value > 0) balanced[key] = addSafeCount(value, 0)
  }
  return balanced
}

export function addTokenTotals(target: TokenPartTotals, source: TokenPartTotals): TokenPartTotals {
  for (const key of TOKEN_PART_KEYS) {
    const value = source[key]
    if (value === undefined || value <= 0) continue
    target[key] = addSafeCount(target[key] ?? 0, value)
  }
  return target
}

export function timingTotalsOf(days: Record<string, TimingDay> | undefined, admit?: (key: string) => boolean): TimingTotals | null {
  if (days === undefined) return null
  const total: TimingTotals = {...emptyTimingDay(), tools: {}}
  let any = false
  for (const key of Object.keys(days)) {
    if (admit !== undefined && !admit(key)) continue
    const day = days[key]
    any = true
    addTimingFigures(total, day)
  }
  return any ? total : null
}

function addTimingFigures(target: TimingTotals, source: TimingDay | TimingTotals): void {
  target.wallMs += source.wallMs
  target.ttftMs += source.ttftMs
  target.genMs += source.genMs
  target.calls += source.calls
  target.toolsMs += source.toolsMs
  target.toolCalls += source.toolCalls
  target.toolBusyMs = (target.toolBusyMs ?? 0) + (source.toolBusyMs ?? 0)
  for (const field of TIMING_OPTIONAL_KEYS) {
    const value = source[field]
    if (value !== undefined) target[field] = (target[field] ?? 0) + value
  }
}

export function addTimingTotals(target: TimingTotals | null, source: TimingTotals | null): TimingTotals | null {
  if (source === null) return target
  if (target === null) return source
  addTimingFigures(target, source)
  return target
}

export function addTokenDays(target: TokenPartTotals, days: Record<string, TokenPartTotals> | undefined, admit?: (key: string) => boolean): TokenPartTotals {
  if (days === undefined) return target
  for (const key of Object.keys(days)) {
    if (admit !== undefined && !admit(key)) continue
    addTokenTotals(target, days[key])
  }
  return target
}

export function addToolRunTimingDay(days: Record<string, TimingDay> | undefined, day: string, ms: number): Record<string, TimingDay> {
  return updateTimingDay(days, day, daily => {
    daily.toolsMs += ms
    daily.toolCalls += 1
  })
}

export function addStepTimingDay(days: Record<string, TimingDay> | undefined, day: string, values: {wallMs: number; toolBusyMs: number; idleMs: number}): Record<string, TimingDay> {
  return updateTimingDay(days, day, daily => {
    daily.wallMs += values.wallMs
    daily.toolBusyMs += values.toolBusyMs
    if (values.idleMs > 0) daily.idleMs = (daily.idleMs ?? 0) + values.idleMs
  })
}

export function addCallTimingDay(days: Record<string, TimingDay> | undefined, day: string): Record<string, TimingDay> {
  return updateTimingDay(days, day, daily => {
    daily.calls += 1
  })
}

export function addDecodeTimingDay(
  days: Record<string, TimingDay> | undefined,
  day: string,
  values: {ttftMs: number; genMs: number; outputTokens: number | null; spans: readonly {kind: DecodeKind; ms: number}[]},
): Record<string, TimingDay> {
  return updateTimingDay(days, day, daily => {
    daily.ttftMs += values.ttftMs
    daily.genMs += values.genMs
    if (values.outputTokens !== null) addOutputSpeed(daily, null, values.outputTokens, values.genMs)
    for (const span of values.spans) addDecodeSpan(daily, span.kind, span.ms)
  })
}

export function addRequestTokens(
  days: Record<string, TokenPartTotals> | undefined,
  day: string,
  current: Snapshot['current'],
  usage: RequestTokenUsage,
  generated: RequestGeneratedTokens,
): Record<string, TokenPartTotals> {
  const parts = billedParts(
    current,
    null,
    {uncachedInputTokens: usage.uncached, cacheReadTokens: usage.cacheRead, cacheWriteTokens: usage.cacheWrite, outputTokens: usage.output},
    {reasoning: generated.reasoning, answers: generated.answers, calls: generated.calls},
  )
  const total = addSafeCount(addSafeCount(usage.uncached, usage.cacheRead), addSafeCount(usage.cacheWrite, usage.output))
  return addTokenParts(days, day, balanceTokenTotals(tokenTotalsOf(parts), total))
}
