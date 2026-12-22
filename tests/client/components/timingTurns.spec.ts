// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { timingTurnTicksOf } from '../../../src/client/components/timingTurns'
import type { RequestRecord, TimingSpan } from '../../../src/shared/types'

const span = (start: number, end: number): TimingSpan => ({ kind: 'tools', start, end })
const req = (turn: number | undefined, time: number, seq = 0): RequestRecord => ({ seq, time, turn, total: 0, system: 0, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0 })
const near = (actual: number, expected: number): void => {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`)
}

describe('timingTurnTicksOf', () => {
  test('maps turn ends to the cumulative active-time share, handles gaps and counts steps', () => {
    const spans = [span(0, 1_000), span(1_000, 4_000), span(10_000, 12_000)]
    const ticks = timingTurnTicksOf(spans, [req(1, 500), req(1, 2_000), req(2, 7_000), req(3, 11_000), req(4, 12_000)], 6_000)
    assert.deepEqual(
      ticks.map(t => [t.turn, t.steps]),
      [
        [1, 2],
        [2, 1],
        [3, 1],
      ],
    )
    near(ticks[0].leftPct, (2_000 / 6_000) * 100)
    near(ticks[1].leftPct, (4_000 / 6_000) * 100)
    near(ticks[2].leftPct, (5_000 / 6_000) * 100)
  })

  test('sorts turn ends by time when requests arrive out of order', () => {
    const spans = [span(0, 1_000), span(1_000, 2_000), span(2_000, 3_000)]
    const ticks = timingTurnTicksOf(spans, [req(2, 2_000), req(1, 1_000), req(3, 4_000)], 3_000)
    assert.deepEqual(
      ticks.map(t => t.turn),
      [1, 2],
    )
    near(ticks[0].leftPct, 100 / 3)
    near(ticks[1].leftPct, 200 / 3)
  })

  test('drops unusable turn metadata instead of inventing boundaries', () => {
    const spans = [span(0, 1_000), span(2_000, 3_000)]
    for (const requests of [
      undefined,
      [],
      [req(1, 1_000)],
      [req(1, 1_000), req(1, 2_000)],
      [req(1, 1_000), req(undefined, 2_000)],
      [req(1, 1_000), req(Number.NaN, 2_000)],
      [req(1, 1_000), { ...req(2, 2_000), time: Number.NaN }],
    ] as (RequestRecord[] | undefined)[])
      assert.deepEqual(timingTurnTicksOf(spans, requests, 2_000), [])
    assert.deepEqual(timingTurnTicksOf([], [req(1, 1_000), req(2, 2_000)], 2_000), [])
    assert.deepEqual(timingTurnTicksOf(spans, [req(1, 1_000), req(2, 2_000)], 0), [])
  })

  test('skips boundaries before the strip, past its end, and duplicates in a gap', () => {
    const spans = [span(0, 1_000), span(5_000, 6_000)]
    assert.deepEqual(timingTurnTicksOf(spans, [req(1, -1), req(2, 0), req(3, 6_000)], 2_000), [])
    assert.deepEqual(
      timingTurnTicksOf(spans, [req(1, 2_000), req(2, 3_000), req(3, 6_000)], 2_000).map(t => [t.turn, t.leftPct]),
      [[1, 50]],
    )
    assert.deepEqual(timingTurnTicksOf(spans, [req(1, 9_000), req(2, 12_000)], 2_000), [])
    assert.deepEqual(
      timingTurnTicksOf(spans, [req(1, 5_000), req(2, 6_000)], 2_000).map(t => t.leftPct),
      [50],
    )
  })
})
