import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { addTokenDays, addTokenParts, addTokenTotals, addTimingTotals, balanceTokenTotals, emptyTimingDay, timingTotalsOf, tokenTotalsOf, updateTimingDay } from '../../src/host/requestLedger'
import type { TimingDay, TimingTotals, TokenPartTotals } from '../../src/shared/types'

describe('requestLedger timing days', () => {
  test('updates clone and accumulate a day, and keep the latest 400 days', () => {
    let days: Record<string, TimingDay> | undefined
    days = updateTimingDay(days, '2026-01-01', day => {
      day.wallMs = 10
      day.calls = 1
      day.idleMs = 2
      day.reasoningMs = 3
    })
    days = updateTimingDay(days, '2026-01-01', day => {
      day.wallMs += 5
      day.calls += 1
      day.toolBusyMs += 4
    })
    assert.deepEqual(days['2026-01-01'], { wallMs: 15, ttftMs: 0, genMs: 0, calls: 2, toolsMs: 0, toolBusyMs: 4, toolCalls: 0, idleMs: 2, reasoningMs: 3 })
    for (let index = 0; index < 401; index++)
      days = updateTimingDay(days, `day-${String(index).padStart(3, '0')}`, day => {
        day.calls = 1
      })
    assert.equal(Object.keys(days).length, 400)
    assert.equal(Object.hasOwn(days, 'day-000'), false)
    assert.equal(Object.hasOwn(days, 'day-400'), true)
  })

  test('timing totals sum only admitted days and merge optional figures', () => {
    assert.equal(timingTotalsOf(undefined), null)
    assert.equal(timingTotalsOf({}), null)
    const base = emptyTimingDay()
    const days: Record<string, TimingDay> = {
      a: { ...base, wallMs: 10, ttftMs: 1, genMs: 2, calls: 1, toolsMs: 3, toolBusyMs: 4, toolCalls: 5, reasoningMs: 6, speedTokens: 7 },
      b: { ...base, wallMs: 20, calls: 2, toolBusyMs: 8, reasoningMs: 9 },
    }
    assert.equal(
      timingTotalsOf(days, () => false),
      null,
    )
    const first = timingTotalsOf(days, key => key === 'a')
    assert.deepEqual(first, { wallMs: 10, ttftMs: 1, genMs: 2, calls: 1, toolsMs: 3, toolBusyMs: 4, toolCalls: 5, reasoningMs: 6, speedTokens: 7, tools: {} })
    const both = timingTotalsOf(days)
    assert.equal(both?.wallMs, 30)
    assert.equal(both?.calls, 3)
    assert.equal(both?.reasoningMs, 15)
    assert.equal(both?.speedTokens, 7)
    assert.equal(both?.toolBusyMs, 12)
  })

  test('merging totals handles absent sides and missing optional figures', () => {
    const bare: TimingTotals = { wallMs: 1, ttftMs: 1, genMs: 1, calls: 1, toolsMs: 1, toolCalls: 1, tools: {} }
    const rich: TimingTotals = { wallMs: 2, ttftMs: 2, genMs: 2, calls: 2, toolsMs: 2, toolCalls: 2, toolBusyMs: 4, reasoningMs: 5, speedTokens: 6, tools: {} }
    assert.equal(addTimingTotals(null, null), null)
    const source = { ...bare }
    assert.equal(addTimingTotals(source, null), source)
    const target = { ...bare }
    assert.equal(addTimingTotals(null, target), target)
    const merged = addTimingTotals({ ...bare }, rich)
    assert.equal(merged?.wallMs, 3)
    assert.equal(merged?.toolBusyMs, 4)
    assert.equal(merged?.reasoningMs, 5)
    assert.equal(merged?.speedTokens, 6)
    const mixed = addTimingTotals(merged, { ...bare, reasoningMs: 1 })
    assert.equal(mixed?.toolBusyMs, 4)
    assert.equal(mixed?.reasoningMs, 6)
  })
})

describe('requestLedger token days', () => {
  test('token parts skip non-positive values and accumulate existing days', () => {
    assert.deepEqual(addTokenParts(undefined, 'd', { system: 0 }), {})
    const existing: Record<string, TokenPartTotals> = { d: { tools: 1 } }
    assert.equal(addTokenParts(existing, 'd', {}), existing)
    const fresh = addTokenParts(undefined, 'd', { system: 2, tools: 0 })
    assert.deepEqual(fresh, { d: { system: 2 } })
    const accumulated = addTokenParts(fresh, 'd', { system: 3, tools: 1 })
    assert.deepEqual(accumulated, { d: { system: 5, tools: 1 } })
  })

  test('raw parts drop unknown keys and non-positive values, then balance to the target', () => {
    assert.deepEqual(
      tokenTotalsOf([
        { key: 'system', value: 2 },
        { key: 'system', value: 3 },
        { key: 'tools', value: 0 },
        { key: 'bogus', value: 7 },
        { key: 'user', value: -1 },
      ]),
      { system: 5 },
    )
    assert.deepEqual(balanceTokenTotals({ system: 2 }, 5), { system: 2, unattributed: 3 })
    assert.deepEqual(balanceTokenTotals({ unattributed: 1 }, 3), { unattributed: 3 })
    assert.deepEqual(balanceTokenTotals({ system: 2 }, 2), { system: 2 })
    assert.deepEqual(balanceTokenTotals({ system: 2, tools: 2 }, 1), { system: 1 })
    assert.deepEqual(balanceTokenTotals({ system: 1 }, 0), {})
  })

  test('token totals and day sums skip non-positive and unadmitted entries', () => {
    const target: TokenPartTotals = {}
    assert.equal(addTokenTotals(target, { system: 2, tools: 0, user: 3 }), target)
    assert.deepEqual(target, { system: 2, user: 3 })
    assert.equal(addTokenDays(target, undefined), target)
    const days: Record<string, TokenPartTotals> = { a: { system: 5 }, b: { tools: 7 } }
    assert.deepEqual(addTokenDays({}, days), { system: 5, tools: 7 })
    assert.deepEqual(
      addTokenDays({}, days, key => key === 'b'),
      { tools: 7 },
    )
  })
})
