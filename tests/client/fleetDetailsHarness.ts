import { act } from 'react'
import { afterEach, vi } from 'vitest'
import { FleetDetailCache } from '../../src/client/fleetDetail'
import { useFleetDetails, type FleetDetailState } from '../../src/client/fleetModel'
import { resetInvalidations } from '../../src/client/invalidation'
import type { FleetDetail, FleetSummary } from '../../src/shared/types'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetInvalidations()
})

export function rootSummary(over: Partial<FleetSummary> = {}): FleetSummary {
  return { rootId: 'root', detail: { messages: [], truncated: false }, members: [], familySize: 1, counts: {}, ...over }
}

export function batchOf(rows: Record<string, FleetDetail>, missing: readonly string[] = []): { rows: ReadonlyMap<string, FleetDetail>; missing: readonly string[]; total: number } {
  return { rows: new Map(Object.entries(rows)), missing, total: Object.keys(rows).length + missing.length }
}

export function detailWith(over: Partial<FleetDetail> = {}): FleetDetail {
  return { messages: [], truncated: false, ...over }
}

export function probeDetails(cache: FleetDetailCache, options: { scopeKey?: string } = {}): { box: { current: FleetDetailState | null }; Probe: () => null } {
  const box: { current: FleetDetailState | null } = { current: null }
  function Probe(): null {
    box.current = useFleetDetails(cache, options)
    return null
  }
  return { box, Probe }
}

export function familyRequest(
  entries: readonly { id: string; updatedAt: number }[],
  over: Partial<Parameters<FleetDetailState['requestFamily']>[0]> = {},
): Parameters<FleetDetailState['requestFamily']>[0] {
  return { rootId: 'root', rootStamp: 1, entries, ...over }
}

export async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

export async function eventually(fn: () => boolean, message: string): Promise<void> {
  for (let i = 0; i < 800; i++) {
    if (fn()) return
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
    })
  }
  if (fn()) return
  throw new Error(message)
}

function entriesOf(count: number, stampOf: (index: number) => number = index => 100 - index): { id: string; updatedAt: number }[] {
  return Array.from({ length: count }, (_, index) => ({ id: `n${index}`, updatedAt: stampOf(index) }))
}

export function familyOf(count: number): { id: string; updatedAt: number }[] {
  return [{ id: 'root', updatedAt: 1 }, ...entriesOf(count)]
}
