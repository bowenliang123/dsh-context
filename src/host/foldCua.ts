import { pushEvent, type TimelineState } from './foldState'

const CUA_TOOLS = new Set(['cua', 'cua_run_code'])

export function cuaBoundaryToMark(state: TimelineState, name: string): number | null {
  if (!CUA_TOOLS.has(name)) return null
  const boundary = state.requests.at(-1)?.seq ?? -1
  return state.cuaMarkedReqSeq === boundary ? null : boundary
}

export function markCuaBoundary(state: TimelineState, boundary: number, seq: number, time: number): void {
  state.cuaMarkedReqSeq = boundary
  pushEvent(state, { seq, time, kind: 'cua' })
  state.detailRev = (state.detailRev ?? 0) + 1
}
