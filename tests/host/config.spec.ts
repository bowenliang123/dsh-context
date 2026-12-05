import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { RECENT_EVENT_ROWS, RECENT_SPAN_ROWS, RECENT_STEP_ROWS, recentBounds, resolveBounds } from '../../src/host/config'

describe('recentBounds', () => {
  test('caps the panel fold to the recent window', () => {
    const configured = resolveBounds({})
    const bounds = recentBounds(configured)
    assert.equal(bounds.maxRequestSteps, RECENT_STEP_ROWS)
    assert.equal(bounds.maxKeptTurns, configured.maxKeptTurns)
    assert.equal(bounds.maxFileOps, 1)
    assert.equal(bounds.maxCommands, 1)
    assert.equal(bounds.maxSpans, RECENT_SPAN_ROWS)
    assert.equal(bounds.maxEvents, RECENT_EVENT_ROWS)
  })

  test('keeps tighter configured bounds and the panel event floor', () => {
    const bounds = recentBounds(resolveBounds({
      maxRequestSteps: 10,
      maxKeptTurns: 5,
      maxFileOps: 7,
      maxCommands: 9,
      maxSpans: 100,
      maxEvents: 12,
    }))
    assert.equal(bounds.maxRequestSteps, 10)
    assert.equal(bounds.maxKeptTurns, 5)
    assert.equal(bounds.maxFileOps, 1)
    assert.equal(bounds.maxCommands, 1)
    assert.equal(bounds.maxSpans, RECENT_SPAN_ROWS)
    assert.equal(bounds.maxEvents, RECENT_EVENT_ROWS)
  })
})
