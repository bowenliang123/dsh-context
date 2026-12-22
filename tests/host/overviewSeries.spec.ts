import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { seriesOf } from '../../src/host/overviewAggregate'
import type { SessionCostUsage } from '../../src/shared/types'
import { fakeCost, usageOf } from './helpers/overview'

describe('overview usage series', () => {
  test('a missing window side yields no buckets', () => {
    const cost = fakeCost(true)
    assert.deepEqual(seriesOf(null, '2026-09-16', new Map(), new Map(), cost), [])
    assert.deepEqual(seriesOf('2026-09-16', null, new Map(), new Map(), cost), [])
  })

  test('daily buckets skip malformed or out-of-window days and price each day', () => {
    const tokenByDay = new Map<string, number>([
      ['2026-09-14', 7],
      ['2026-13-99', 4],
      ['2026-09-16', 5],
      ['2026-09-17', 6],
    ])
    const costByDay = new Map<string, SessionCostUsage | null>([
      ['2026-09-14', usageOf(7, 0, 0, 0)],
      ['2026-13-99', usageOf(4, 0, 0, 0)],
      ['2026-09-16', usageOf(5_000_000, 0, 0, 0)],
      ['2026-09-17', usageOf(6, 0, 0, 0)],
    ])
    const buckets = seriesOf('2026-09-15', '2026-09-16', tokenByDay, costByDay, fakeCost(true))
    assert.deepEqual(buckets, [
      { from: '2026-09-15', to: '2026-09-15', tokens: 0, costUsd: null },
      { from: '2026-09-16', to: '2026-09-16', tokens: 5, costUsd: 5 },
    ])
  })

  test('long windows fold into at most eight buckets without losing totals', () => {
    const tokenByDay = new Map<string, number>([['2026-06-01', 10]])
    const costByDay = new Map<string, SessionCostUsage | null>([['2026-06-01', usageOf(10_000_000, 0, 0, 0)]])
    const buckets = seriesOf('2026-01-01', '2026-12-31', tokenByDay, costByDay, fakeCost(true))
    assert.equal(buckets.length, 8)
    assert.equal(
      buckets.reduce((sum, bucket) => sum + bucket.tokens, 0),
      10,
    )
    assert.equal(
      buckets.reduce((sum, bucket) => sum + (bucket.costUsd ?? 0), 0),
      10,
    )
    assert.equal(buckets[0]?.from, '2026-01-01')
    assert.equal(buckets.at(-1)?.to, '2026-12-31')
  })
})
