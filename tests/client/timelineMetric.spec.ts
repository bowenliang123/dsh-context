// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { metricCeilingOf, metricMaxOf, metricOfChoice, metricPercentLabel, metricValueOf, zeroUnreportedCacheReads } from '../../src/client/timelineMetric'
import type { RequestRecord } from '../../src/shared/types'

function req(over: Partial<RequestRecord> = {}): RequestRecord {
  return { time: 1, seq: 1, total: 10, system: 0, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0, ...over }
}

describe('timelineMetric', () => {
  test('duration reads activeMs, tps only a finite number, cache only a reported read over billed input', () => {
    assert.equal(metricValueOf(req({ activeMs: 1200 }), 'duration'), 1200)
    assert.equal(metricValueOf(req(), 'duration'), null)
    assert.equal(metricValueOf(undefined, 'duration'), null)
    assert.equal(metricValueOf(req({ tps: 60.5 }), 'tps'), 60.5)
    assert.equal(metricValueOf(req({ tps: 1_000 }), 'tps'), 1_000)
    assert.equal(metricValueOf(req({ tps: 1_000.5 }), 'tps'), null, 'implausible rates are not measurable')
    assert.equal(metricValueOf(req({ tps: 0 }), 'tps'), null)
    assert.equal(metricValueOf(req({ tps: Number.NaN }), 'tps'), null)
    assert.equal(metricValueOf(req({ tps: '60' as unknown as number }), 'tps'), null)
    assert.equal(metricValueOf(req(), 'tps'), null)
    assert.equal(metricValueOf(req({ prompt: 100, cacheRead: 50 }), 'cache'), 50)
    assert.equal(metricValueOf(req({ prompt: 100, cacheRead: 0 }), 'cache'), 0)
    assert.equal(metricValueOf(req({ prompt: 100 }), 'cache'), null, 'an unreported cache read is a gap, not 0%')
    assert.equal(metricValueOf(req({ cacheRead: 10 }), 'cache'), null)
    assert.equal(metricValueOf(req({ activeMs: 1200 }), null), null, 'no metric means no value')
  })

  test('ceilings: the largest stamped value for duration and tps, full scale for cache, nothing without rows', () => {
    assert.equal(metricMaxOf([req({ activeMs: 100 }), req({ activeMs: 400 })], 'duration'), 400)
    assert.equal(metricMaxOf([req(), req()], 'duration'), null)
    assert.equal(metricMaxOf([req({ tps: 10 }), req({ tps: 30 })], 'tps'), 30)
    assert.equal(metricMaxOf([req()], 'tps'), null)
    assert.equal(metricMaxOf([req({ prompt: 100, cacheRead: 25 })], 'cache'), 100)
    assert.equal(metricMaxOf([req({ cacheRead: 25 })], 'cache'), null)
    assert.equal(metricCeilingOf([], 'duration'), null)
    assert.equal(metricCeilingOf([1, 2], 'cache'), 100)
    assert.equal(metricMaxOf([req({ activeMs: 100 })], null), null)
    assert.equal(metricCeilingOf([1], null), null)
  })

  test('choice values map known metrics and treat the opt-out or anything unknown as no metric', () => {
    assert.equal(metricOfChoice('duration'), 'duration')
    assert.equal(metricOfChoice('tps'), 'tps')
    assert.equal(metricOfChoice('none'), null)
    assert.equal(metricOfChoice('nope'), null)
  })

  test('the tps ceiling is the largest plausible rate', () => {
    const calm = Array.from({ length: 20 }, (_, i) => req({ tps: 100 + i }))
    assert.equal(metricMaxOf(calm, 'tps'), 119)
    assert.equal(metricMaxOf([...calm, req({ tps: 100_000 })], 'tps'), 119, 'an implausible rate does not move the axis')
    assert.equal(metricMaxOf([req({ tps: 5 })], 'tps'), 5)
  })

  test('metricPercentLabel rounds to a whole percent', () => {
    assert.equal(metricPercentLabel(99.6), '100%')
    assert.equal(metricPercentLabel(0), '0%')
  })

  test('an omitted cache read reads as zero once the same series reports reads', () => {
    const reported = [req({ seq: 1, prompt: 100 }), req({ seq: 2, prompt: 100, cacheRead: 40 }), req({ seq: 3, prompt: 20 })]
    const zeroed = zeroUnreportedCacheReads(reported)
    assert.equal(zeroed[0]?.cacheRead, 0)
    assert.equal(zeroed[0]?.prompt, 100)
    assert.equal(zeroed[2]?.cacheRead, 0, 'every omitted read in the series fills')
    assert.equal(reported[0]?.cacheRead, undefined, 'the served record is never mutated')
    assert.notEqual(zeroed, reported)
    assert.equal(zeroed[1], reported[1], 'a reported step keeps its identity')
    assert.equal(zeroUnreportedCacheReads([]).length, 0)

    const silent = [req({ seq: 1, prompt: 100 }), req({ seq: 2 })]
    assert.equal(zeroUnreportedCacheReads(silent), silent, 'a route that reports nothing keeps its gaps')

    const idle = [req({ seq: 1, prompt: 100, cacheRead: 10 }), req({ seq: 2 }), req({ seq: 3, prompt: 0 })]
    const untouched = zeroUnreportedCacheReads(idle)
    assert.equal(untouched, idle, 'no billed prompt leaves nothing to divide')
    assert.equal(untouched[1]?.cacheRead, undefined)
  })
})
