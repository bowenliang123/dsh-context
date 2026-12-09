import type { TimingSpan } from '../../../src/shared/types'
import { queryAll } from '../helpers/kit'

export const timeOf = (ms: number): string => new Date(ms).toLocaleTimeString('en-GB', { hour12: false })

export const SPANS: TimingSpan[] = [
  { kind: 'ttft', start: 1_000, end: 6_000 },
  { kind: 'reasoning', start: 6_000, end: 16_000 },
  { kind: 'text', start: 16_000, end: 21_000 },
  { kind: 'tools', start: 26_000, end: 41_000 },
  { kind: 'other', start: 46_000, end: 51_000 },
]

export function rowOf(container: HTMLElement, i: number): { pct: string; label: string; count: string } {
  const row = queryAll(container, '.lc-sl-row')[i]
  return {
    pct: row.querySelector('.lc-sl-pct')?.textContent ?? '',
    label: row.querySelector('.lc-sl-label')?.textContent ?? '',
    count: row.querySelector('.lc-sl-sub')?.textContent ?? '',
  }
}
