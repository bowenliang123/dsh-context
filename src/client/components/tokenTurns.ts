import type { RequestRecord } from '../../shared/types'
import type { TokenSequenceModel } from '../tokenSequence'
import { turnTicksOf, type TurnTick } from './turnTicks'

export function tokenTurnTicksOf(
  model: TokenSequenceModel,
  requests: readonly RequestRecord[] | undefined,
  total: number,
): TurnTick[] {
  if (model.slices.length === 0) return []
  return turnTicksOf(model.turnEnds, requests, total)
}
