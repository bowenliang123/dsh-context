import type { RequestRecord } from '../../shared/types'
import { turnStepsOf } from './timelineModel'

export interface TurnTick {
  turn: number
  steps: number
  leftPct: number
}

export function turnTicksOf(
  ends: ReadonlyMap<number, number>,
  requests: readonly RequestRecord[] | undefined,
  total: number,
): TurnTick[] {
  if (requests === undefined || requests.length < 2 || ends.size < 2 || !(total > 0)) return []
  for (const request of requests) {
    const turn = request.turn
    if (typeof turn !== 'number' || !Number.isFinite(turn)) return []
  }
  const stepsOf = turnStepsOf([...requests])
  const ordered = [...ends].sort((a, b) => a[1] - b[1])
  const ticks: TurnTick[] = []
  let lastPct = 0
  for (let i = 0; i < ordered.length - 1; i++) {
    const [turn, at] = ordered[i]
    const leftPct = at / total * 100
    if (leftPct > lastPct && leftPct < 100) {
      ticks.push({ turn, steps: stepsOf(turn), leftPct })
      lastPct = leftPct
    }
  }
  return ticks
}
