import type { RequestRecord, TimingSpan } from '../../shared/types'
import { turnTicksOf, type TurnTick } from './turnTicks'

export function timingTurnTicksOf(
  spans: readonly TimingSpan[],
  requests: readonly RequestRecord[] | undefined,
  total: number,
): TurnTick[] {
  if (requests === undefined || requests.length < 2 || spans.length === 0) return []
  const lastTimes = new Map<number, number>()
  for (const req of requests) {
    const turn = req.turn
    if (typeof turn !== 'number' || !Number.isFinite(turn) || !Number.isFinite(req.time)) return []
    const seen = lastTimes.get(turn)
    lastTimes.set(turn, seen === undefined ? req.time : Math.max(seen, req.time))
  }
  const ordered = [...lastTimes].sort((a, b) => a[1] - b[1])
  const ends = new Map<number, number>()
  let cursor = 0
  let before = 0
  for (let i = 0; i < ordered.length; i++) {
    const [turn, time] = ordered[i]
    while (cursor < spans.length && spans[cursor].end <= time) {
      before += spans[cursor].end - spans[cursor].start
      cursor++
    }
    let at = before
    const span = spans.at(cursor)
    if (span !== undefined && span.start < time) at += time - span.start
    ends.set(turn, at)
  }
  return turnTicksOf(ends, requests, total)
}
