import type { RequestRecord, TimingSpan } from '../../../src/shared/types'
import { queryAll } from '../helpers/kit'

export const timeOf = (ms: number): string => new Date(ms).toLocaleTimeString('en-GB', { hour12: false })

export const SPANS: TimingSpan[] = [
  { kind: 'ttft', start: 1_000, end: 6_000 },
  { kind: 'reasoning', start: 6_000, end: 16_000 },
  { kind: 'text', start: 16_000, end: 21_000 },
  { kind: 'tools', start: 26_000, end: 41_000 },
  { kind: 'other', start: 46_000, end: 51_000 },
]

export const TURN_REQUESTS: RequestRecord[] = [
  { seq: 1, time: 6_000, turn: 1, total: 0, system: 0, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0 },
  { seq: 2, time: 16_000, turn: 1, total: 0, system: 0, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0 },
  { seq: 3, time: 21_000, turn: 2, total: 0, system: 0, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0 },
  { seq: 4, time: 51_000, turn: 3, total: 0, system: 0, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0 },
]

export function rowOf(container: HTMLElement, i: number): { pct: string; label: string; count: string } {
  const row = queryAll(container, '.lc-sl-row')[i]
  return {
    pct: row.querySelector('.lc-sl-pct')?.textContent ?? '',
    label: row.querySelector('.lc-sl-label')?.textContent ?? '',
    count: row.querySelector('.lc-sl-sub')?.textContent ?? '',
  }
}
