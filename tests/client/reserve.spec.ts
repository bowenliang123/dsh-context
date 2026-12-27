import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {headlineOf} from '../../src/client/headline'
import {policyReserveGeometry, reserveGeometry} from '../../src/client/reserve'
import type {ContextTimeline} from '../../src/shared/types'
import {RESERVE_POLICY_CURRENT, RESERVE_POLICY_LEGACY} from '../reservePolicyFixtures'

const currentDefaults = RESERVE_POLICY_CURRENT
const legacyDefaults = RESERVE_POLICY_LEGACY

describe('policyReserveGeometry', () => {
  test('honours autoEnabled false by painting no masks', () => {
    assert.equal(policyReserveGeometry(128_000, 8_192, {...currentDefaults, autoEnabled: false}), undefined)
    assert.equal(policyReserveGeometry(128_000, 8_192, currentDefaults)?.threshold, 95_232)
  })

  test('matches the non-deducting pressure formula and ignores output differences', () => {
    assert.deepEqual(policyReserveGeometry(1_048_576, 256_000, currentDefaults), {threshold: 943_718, headroom: 104_858, output: 0, aboveTrigger: true})
    assert.deepEqual(policyReserveGeometry(1_048_576, 8_192, currentDefaults), policyReserveGeometry(1_048_576, undefined, currentDefaults))
    assert.deepEqual(policyReserveGeometry(128_000, 256_000, currentDefaults), {threshold: 95_232, headroom: 32_768, output: 0, aboveTrigger: true})
    assert.deepEqual(policyReserveGeometry(65_536, 0, currentDefaults), {threshold: 32_768, headroom: 32_768, output: 0, aboveTrigger: true})
  })

  test('matches the legacy formula and its unconditional retention guard when policy is supplied', () => {
    assert.deepEqual(policyReserveGeometry(128_000, 8_192, legacyDefaults), {threshold: 54_272, headroom: 65_536, output: 8_192})
    assert.deepEqual(policyReserveGeometry(128_000, 8_192, {...legacyDefaults, thresholdRatio: 0.5}), {threshold: 54_272, headroom: 65_536, output: 8_192})
    assert.equal(policyReserveGeometry(128_000, 65_536, legacyDefaults), undefined)
    assert.equal(policyReserveGeometry(68_000, 0, legacyDefaults), undefined, 'retainTokens 10880 >= threshold 2464 is refused by real dsh')
    assert.equal(policyReserveGeometry(64_000, 0, legacyDefaults), undefined)
    assert.equal(policyReserveGeometry(100_000, 20_000, {...legacyDefaults, headroomTokens: 70_000}), undefined)
  })

  test('hides masks when minSummaryTokens cannot fit unless a summary model target or larger cap applies', () => {
    const tightHeadroom = {...currentDefaults, headroomTokens: 10_000}
    assert.equal(policyReserveGeometry(50_000, 0, tightHeadroom), undefined, 'threshold 40000 leaves room 10000 with fitted summary cap 7500')
    assert.deepEqual(policyReserveGeometry(50_000, 0, {...tightHeadroom, summaryProviderSet: true}), {threshold: 40_000, headroom: 10_000, output: 0, aboveTrigger: true})
    assert.equal(policyReserveGeometry(50_000, 0, {...currentDefaults, headroomTokens: 20_000}), undefined, 'threshold 30000 leaves room 20000 with fitted cap 15000')
    assert.notEqual(policyReserveGeometry(50_000, 0, {...tightHeadroom, minSummaryTokens: 6_000}), undefined)
    assert.notEqual(policyReserveGeometry(50_000, 0, {...tightHeadroom, minSummaryTokens: 7_500}), undefined)
    assert.equal(policyReserveGeometry(50_000, 0, {...tightHeadroom, minSummaryTokens: 7_501}), undefined)
  })

  test('models retainTail retention budget and retainTokens >= threshold checks in both generations', () => {
    const tailNew = {...currentDefaults, retainTail: true, retainRatio: 0.8}
    assert.equal(policyReserveGeometry(100_000, 0, tailNew), undefined, 'retainTokens 80000 >= threshold 67232 refused')
    assert.ok(policyReserveGeometry(100_000, 0, {...tailNew, retainRatio: 0.2}) !== undefined)
    assert.equal(policyReserveGeometry(100_000, 120_000, {...tailNew, retainRatio: 0.05}), undefined, 'window minus output <= 0 refused when retainTokens absent')
    assert.ok(policyReserveGeometry(100_000, 120_000, {...tailNew, retainRatio: 0.05, retainTokens: 100}) !== undefined, 'explicit retainTokens skips message budget check')
    assert.equal(policyReserveGeometry(100_000, 0, {...tailNew, retainRatio: 0.05, retainTokens: 70_000}), undefined, 'explicit retainTokens >= threshold still refused')

    const tailGuardSkipped = {...legacyDefaults, retainGuardTailOnly: true, retainTail: false, retainRatio: 0.5}
    assert.ok(policyReserveGeometry(100_000, 10_000, tailGuardSkipped) !== undefined)
    const oldUnconditional = {...legacyDefaults, retainGuardTailOnly: false, retainTail: false, retainRatio: 0.6}
    assert.equal(policyReserveGeometry(100_000, 0, oldUnconditional), undefined)
  })

  test('defaults retainRatio to 0.16 when omitted and rejects invalid windows and non-integer positive output', () => {
    const noRatio = {...currentDefaults, retainTail: true, retainRatio: undefined}
    assert.deepEqual(policyReserveGeometry(200_000, 0, noRatio), {threshold: 167_232, headroom: 32_768, output: 0, aboveTrigger: true})
    for (const w of [undefined, 0, -5, 100.5, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(policyReserveGeometry(w, 8_192, currentDefaults), undefined, String(w))
    for (const o of [undefined, Number.POSITIVE_INFINITY, Number.NaN, 0, -100]) {
      assert.equal(policyReserveGeometry(128_000, o, currentDefaults)?.threshold, 95_232, String(o))
    }
    assert.equal(policyReserveGeometry(128_000, 8192.5, currentDefaults), undefined)
  })

  test('reserveGeometry dispatches on policy presence and keeps legacy no-policy fallback intact', () => {
    assert.deepEqual(reserveGeometry(128_000, 8_192, currentDefaults), {threshold: 95_232, headroom: 32_768, output: 0, aboveTrigger: true})
    assert.deepEqual(reserveGeometry(128_000, 8_192), {threshold: 54_272, headroom: 65_536, output: 8_192})
    assert.equal(reserveGeometry(undefined, 8_192), undefined)
  })
})

describe('headlineOf reservePolicy input', () => {
  test('uses data.reservePolicy when present and falls back without it', () => {
    const data: ContextTimeline = {
      ok: true,
      contextWindow: 1_048_576,
      maxOutputTokens: 256_000,
      current: {system: 1, tools: 1, user: 1, inject: 0, skill: 0, assistant: 1, tool: 1, total: 5},
      requests: [],
      events: [],
      nodes: [],
      droppedNodes: 0,
      archive: [],
    }
    const legacy = headlineOf(data).reserve
    assert.equal(legacy?.threshold, 727_040)
    const next = headlineOf({...data, reservePolicy: currentDefaults}).reserve
    assert.deepEqual(next, {threshold: 943_718, headroom: 104_858, output: 0, aboveTrigger: true})
  })
})
