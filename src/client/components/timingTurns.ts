import type { RequestRecord, TimingSpan } from '../../shared/types'
import { turnStepsOf } from './timelineModel'

export interface TimingTurnTick {
  turn: number
  steps: number
  leftPct: number
}

export function timingTurnTicksOf(
  spans: readonly TimingSpan[],
  requests: readonly RequestRecord[] | undefined,
  total: number,
): TimingTurnTick[] {
  if (requests === undefined || requests.length < 2 || spans.length === 0 || !(total > 0)) return []
  const lastTimes = new Map<number, number>()
  for (const req of requests) {
    const turn = req.turn
    if (typeof turn !== 'number' || !Number.isFinite(turn) || !Number.isFinite(req.time)) return []
    const seen = lastTimes.get(turn)
    lastTimes.set(turn, seen === undefined ? req.time : Math.max(seen, req.time))
  }
  if (lastTimes.size < 2) return []
  const stepsOf = turnStepsOf([...requests])
  const ordered = [...lastTimes].sort((a, b) => a[1] - b[1])
  const ticks: TimingTurnTick[] = []
  let cursor = 0
  let before = 0
  let lastPct = 0
  for (let i = 0; i < ordered.length - 1; i++) {
    const [turn, time] = ordered[i]
    while (cursor < spans.length && spans[cursor].end <= time) {
      before += spans[cursor].end - spans[cursor].start
      cursor++
    }
    let at = before
    const span = spans.at(cursor)
    if (span !== undefined && span.start < time) at += time - span.start
    const leftPct = at / total * 100
    if (leftPct > lastPct && leftPct < 100) {
      ticks.push({ turn, steps: stepsOf(turn), leftPct })
      lastPct = leftPct
    }
  }
  return ticks
}
