import type { SessionCostUsage } from '../shared/types'
import { billedTokensOf } from './cost'
import type { CommsRow, FleetDelegationRow } from './fleetDetail'
import type { FleetActiveSpan, IncrementRequest } from './fleetSeries'

export interface PulseIncrementAgent {
  id: string
  values: number[]
  total: number
  stepsCount: number
  peak: number
  firstIdx: number
  lastIdx: number
}

export interface PulseIncrementWave {
  id: string
  index: number
  startIdx: number
  endIdx: number
  startLabel: string
  endLabel: string
  agentIds: string[]
}

export type PulseIncrementFlagEvent =
  | { key: string; kind: 'delegation'; time: number; agentId: string; delegation: FleetDelegationRow }
  | { key: string; kind: 'report'; time: number; agentId: string; row: CommsRow }

export function flagEventPartiesOf(event: PulseIncrementFlagEvent): { fromId: string; toId: string } {
  return event.kind === 'delegation' ? { fromId: event.delegation.from, toId: event.delegation.to } : { fromId: event.agentId, toId: event.row.to }
}

export interface PulseIncrementFlag {
  bucket: number
  events: PulseIncrementFlagEvent[]
}

export interface PulseIncrementModel {
  current: PulseIncrementAgent
  others: PulseIncrementAgent[]
  activeAxis: boolean
  bucketCount: number
  bucketSize: number
  bucketLabels: string[]
  bucketEndLabels: string[]
  tickOffsets: number[]
  windowEndLabel: string
  currentMax: number
  otherMax: number
  minuteTotals: number[]
  totalSteps: number
  currentTotal: number
  otherTotal: number
  waves: PulseIncrementWave[]
  flags: PulseIncrementFlag[]
}

export interface PulseIncrementInput {
  currentId: string
  series: ReadonlyMap<string, readonly IncrementRequest[]>
  spans?: ReadonlyMap<string, readonly FleetActiveSpan[]>
  delegations: readonly FleetDelegationRow[]
  comms: readonly CommsRow[]
}

export interface AgentUsageNode {
  id: string
  billed: number | null
  costUsage: SessionCostUsage | null
}

export function agentUsageOf(nodes: readonly AgentUsageNode[] | null | undefined): ReadonlyMap<string, number> {
  const usage = new Map<string, number>()
  for (const node of nodes ?? []) {
    const tokens = node.billed !== null && node.billed > 0 ? node.billed : billedTokensOf(node.costUsage)
    if (tokens > 0) usage.set(node.id, tokens)
  }
  return usage
}

const MINUTE_MS = 60_000

const TICK_END_GAP = 3

const MAX_TICKS = 8

const MAX_BUCKETS = 20_000

const TICK_STEPS = [5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 4320, 7200, 14400, 43200] as const

export function elapsedLabel(minute: number): string {
  return `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, '0')}`
}

export function compactSpanOf(minutes: number): string {
  if (minutes >= 1440) {
    const days = Math.floor(minutes / 1440)
    const hours = Math.floor((minutes % 1440) / 60)
    return hours === 0 ? `${days}d` : `${days}d ${hours}h`
  }
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60)
    const rest = minutes % 60
    return rest === 0 ? `${hours}h` : `${hours}h${rest}m`
  }
  return `${minutes}m`
}

export function incrementTicksOf(bucketCount: number): number[] {
  if (bucketCount <= 0) return []
  const ticks: number[] = []
  const step = TICK_STEPS.find(candidate => bucketCount / candidate <= MAX_TICKS) ?? Math.ceil(bucketCount / MAX_TICKS)
  for (let offset = 0; offset < bucketCount; offset += step) {
    if (offset > 0 && bucketCount - offset < TICK_END_GAP) break
    ticks.push(offset)
  }
  ticks.push(bucketCount)
  return ticks
}

interface ActiveSegment extends FleetActiveSpan {
  activeStart: number
}

function activeSegmentsOf(spans: ReadonlyMap<string, readonly FleetActiveSpan[]>): ActiveSegment[] {
  const intervals: FleetActiveSpan[] = []
  for (const values of spans.values()) {
    for (const span of values) if (span.end > span.start) intervals.push({ start: span.start, end: span.end })
  }
  intervals.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: FleetActiveSpan[] = []
  for (const interval of intervals) {
    const last = merged.at(-1)
    if (last !== undefined && interval.start <= last.end) last.end = Math.max(last.end, interval.end)
    else merged.push({ start: interval.start, end: interval.end })
  }
  let activeStart = 0
  return merged.map(interval => {
    const segment = { ...interval, activeStart }
    activeStart += interval.end - interval.start
    return segment
  })
}

function activeClockOf(segments: readonly ActiveSegment[]): (time: number) => number {
  return time => {
    let low = 0
    let high = segments.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (segments[mid].start <= time) low = mid + 1
      else high = mid
    }
    if (low === 0) return 0
    const segment = segments[low - 1]
    return segment.activeStart + Math.min(segment.end, Math.max(segment.start, time)) - segment.start
  }
}

function agentOf(id: string, requests: readonly IncrementRequest[], bucketOf: (time: number) => number, bucketCount: number): PulseIncrementAgent {
  const values = new Array<number>(bucketCount).fill(0)
  let previous: number | null = null
  let total = 0
  let stepsCount = 0
  let firstIdx = -1
  let lastIdx = -1
  for (const request of [...requests].sort((a, b) => a.time - b.time)) {
    const bucket = bucketOf(request.time)
    const delta = previous === null ? request.total : Math.max(0, request.total - previous)
    previous = request.total
    values[bucket] += delta
    total += delta
    stepsCount += 1
    if (firstIdx < 0) firstIdx = bucket
    lastIdx = bucket
  }
  const peak = Math.max(...values, 0)
  return { id, values, total, stepsCount, peak, firstIdx, lastIdx }
}

function wavesOf(
  others: readonly PulseIncrementAgent[],
  delegations: readonly FleetDelegationRow[],
  bucketOf: (time: number) => number | null,
  labels: readonly string[],
  endLabels: readonly string[],
): PulseIncrementWave[] {
  const delegatedAt = new Map<string, number>()
  const memberIds = new Set(others.map(agent => agent.id))
  for (const delegation of delegations) {
    if (!memberIds.has(delegation.to)) continue
    const bucket = bucketOf(delegation.time)
    if (bucket === null) continue
    const known = delegatedAt.get(delegation.to)
    if (known === undefined || bucket < known) delegatedAt.set(delegation.to, bucket)
  }
  const groups = new Map<string, PulseIncrementAgent[]>()
  for (const agent of others) {
    const delegated = delegatedAt.get(agent.id)
    const key = delegated === undefined ? `a:${agent.firstIdx}` : `d:${delegated}`
    const group = groups.get(key)
    if (group === undefined) groups.set(key, [agent])
    else group.push(agent)
  }
  if (groups.size < 2) return []
  const waves = [...groups.entries()]
    .map(([key, agents]) => {
      const delegationBucket = key.startsWith('d:') ? Number(key.slice(2)) : null
      const startIdx = Math.min(...agents.map(agent => agent.firstIdx), delegationBucket ?? Number.POSITIVE_INFINITY)
      const endIdx = Math.max(...agents.map(agent => agent.lastIdx))
      return { startIdx, endIdx, agentIds: agents.map(agent => agent.id) }
    })
    .sort((a, b) => a.startIdx - b.startIdx)
  return waves.map((wave, index) => ({
    id: `w${index + 1}`,
    index: index + 1,
    startIdx: wave.startIdx,
    endIdx: wave.endIdx,
    startLabel: labels[wave.startIdx],
    endLabel: endLabels[wave.endIdx],
    agentIds: wave.agentIds,
  }))
}

function flagsOf(ids: ReadonlySet<string>, delegations: readonly FleetDelegationRow[], comms: readonly CommsRow[], bucketOf: (time: number) => number | null): PulseIncrementFlag[] {
  const byBucket = new Map<number, PulseIncrementFlagEvent[]>()
  const add = (event: PulseIncrementFlagEvent): void => {
    const bucket = bucketOf(event.time)
    if (bucket === null) return
    const events = byBucket.get(bucket)
    if (events === undefined) byBucket.set(bucket, [event])
    else events.push(event)
  }
  for (const delegation of delegations) {
    if (!ids.has(delegation.to)) continue
    add({ key: delegation.key, kind: 'delegation', time: delegation.time, agentId: delegation.to, delegation })
  }
  for (const row of comms) {
    if (row.kind !== 'settled' || row.from === undefined || !ids.has(row.from)) continue
    add({ key: row.key, kind: 'report', time: row.time, agentId: row.from, row })
  }
  return [...byBucket.entries()].sort(([a], [b]) => a - b).map(([bucket, events]) => ({ bucket, events: events.sort((a, b) => a.time - b.time || a.key.localeCompare(b.key)) }))
}

export function buildPulseIncrement(input: PulseIncrementInput): PulseIncrementModel | null {
  const entries = [...input.series.entries()].filter(([, requests]) => requests.length > 0)
  const currentRequests = input.series.get(input.currentId)
  if (currentRequests === undefined || currentRequests.length === 0 || entries.length === 0) return null
  const segments = activeSegmentsOf(input.spans ?? new Map())
  const activeAxis = segments.length > 0
  let originMs = Number.POSITIVE_INFINITY
  let lastMs = Number.NEGATIVE_INFINITY
  for (const [, requests] of entries) {
    for (const request of requests) {
      if (request.time < originMs) originMs = request.time
      if (request.time > lastMs) lastMs = request.time
    }
  }
  let bucketSize: number
  let bucketCount: number
  let requestBucketOf: (time: number) => number
  let eventBucketOf: (time: number) => number | null
  if (activeAxis) {
    let totalMs = 0
    for (const segment of segments) totalMs += segment.end - segment.start
    const spanMinutes = totalMs / MINUTE_MS
    bucketSize = Math.max(1, Math.ceil(spanMinutes / MAX_BUCKETS))
    const bucketMs = MINUTE_MS * bucketSize
    bucketCount = Math.max(1, Math.floor(totalMs / bucketMs))
    const clock = activeClockOf(segments)
    const bucketOfTime = (time: number): number => Math.min(bucketCount - 1, Math.max(0, Math.floor(clock(time) / bucketMs)))
    requestBucketOf = bucketOfTime
    eventBucketOf = bucketOfTime
  } else {
    const spanMinutes = Math.floor((lastMs - originMs) / MINUTE_MS) + 1
    bucketSize = Math.ceil(spanMinutes / MAX_BUCKETS)
    bucketCount = Math.ceil(spanMinutes / bucketSize)
    const rawBucketOf = (time: number): number => Math.floor((time - originMs) / MINUTE_MS / bucketSize)
    requestBucketOf = time => Math.min(bucketCount - 1, Math.max(0, rawBucketOf(time)))
    eventBucketOf = time => {
      const bucket = rawBucketOf(time)
      return bucket < 0 || bucket >= bucketCount ? null : bucket
    }
  }
  const bucketLabels = Array.from({ length: bucketCount }, (_, index) => elapsedLabel(index * bucketSize))
  const bucketEndLabels = Array.from({ length: bucketCount }, (_, index) => elapsedLabel((index + 1) * bucketSize))
  const current = agentOf(input.currentId, currentRequests, requestBucketOf, bucketCount)
  const others = entries.filter(([id]) => id !== input.currentId).map(([id, requests]) => agentOf(id, requests, requestBucketOf, bucketCount))
  const minuteTotals = Array.from({ length: bucketCount }, (_, index) => others.reduce((sum, agent) => sum + agent.values[index], 0))
  const totalSteps = current.stepsCount + others.reduce((sum, agent) => sum + agent.stepsCount, 0)
  const otherTotal = others.reduce((sum, agent) => sum + agent.total, 0)
  return {
    current,
    others,
    activeAxis,
    bucketCount,
    bucketSize,
    bucketLabels,
    bucketEndLabels,
    tickOffsets: incrementTicksOf(bucketCount),
    windowEndLabel: elapsedLabel(bucketCount * bucketSize),
    currentMax: Math.max(1, current.peak),
    otherMax: Math.max(1, ...minuteTotals),
    minuteTotals,
    totalSteps,
    currentTotal: current.total,
    otherTotal,
    waves: wavesOf(others, input.delegations, eventBucketOf, bucketLabels, bucketEndLabels),
    flags: flagsOf(new Set([input.currentId, ...others.map(agent => agent.id)]), input.delegations, input.comms, eventBucketOf),
  }
}
