import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { billedLedger } from '../../src/client/categories'
import { allocateTokenTotal, tokenSequenceModelOf, tokenWindowCompleteOf, type TokenSequenceInput } from '../../src/client/tokenSequence'
import type { SurfaceNode } from '../../src/shared/types'
import { TOKEN_CURRENT as CURRENT, TOKEN_GENERATED as GENERATED, TOKEN_NODES as NODES, TOKEN_TURN_NODES, TOKEN_TURN_REQUESTS, TOKEN_USAGE as USAGE, tokenRequest as request } from './helpers/tokenFixtures'

function totalsOf(input: TokenSequenceInput): Record<string, number> {
  const totals: Record<string, number> = {}
  for (const slice of tokenSequenceModelOf(input).slices) {
    totals[slice.key] = (totals[slice.key] ?? 0) + slice.value
  }
  return totals
}

describe('allocateTokenTotal', () => {
  test('keeps the exact total, puts zero-weight buckets at zero, and returns leftovers without weights', () => {
    assert.deepEqual(allocateTokenTotal(0, [1, 2]), { values: [0, 0], rest: 0 })
    assert.deepEqual(allocateTokenTotal(10, []), { values: [], rest: 10 })
    assert.deepEqual(allocateTokenTotal(10, [0, 0]), { values: [0, 0], rest: 10 })
    assert.deepEqual(allocateTokenTotal(10, [0, 1, 3]), { values: [0, 3, 7], rest: 0 })
    assert.deepEqual(allocateTokenTotal(2, [1, 1, 1]), { values: [2, 0, 0], rest: 0 })
  })
})

describe('tokenWindowCompleteOf', () => {
  test('requires a loaded, unbounded node window and every recorded step request', () => {
    const requests = [request(1), request(2)]
    assert.equal(tokenWindowCompleteOf({ droppedNodes: 0, nodes: NODES, requests, counts: { steps: 2 } }), true)
    assert.equal(tokenWindowCompleteOf({ droppedNodes: 1, nodes: NODES, requests, counts: { steps: 2 } }), false)
    assert.equal(tokenWindowCompleteOf({ droppedNodes: 0, nodes: [], requests, counts: { steps: 2 } }), false)
    assert.equal(tokenWindowCompleteOf({ droppedNodes: 0, nodes: NODES, requests: [request(1)], counts: { steps: 2 } }), false)
    assert.equal(tokenWindowCompleteOf({ droppedNodes: 0, nodes: NODES, requests, counts: {} }), true)
    assert.equal(tokenWindowCompleteOf({ droppedNodes: 0, nodes: NODES, requests: [] }), true)
    assert.equal(tokenWindowCompleteOf({ droppedNodes: 0, nodes: [], requests: [] }), false)
  })
})

describe('tokenSequenceModelOf', () => {
  test('returns nothing without usage, nodes, or with no nodes', () => {
    assert.deepEqual(tokenSequenceModelOf({ usage: null, current: CURRENT, breakdown: null, nodes: NODES }).slices, [])
    assert.deepEqual(tokenSequenceModelOf({ usage: USAGE, current: CURRENT, breakdown: null }).slices, [])
    assert.deepEqual(tokenSequenceModelOf({ usage: USAGE, current: CURRENT, breakdown: null, nodes: [] }).slices, [])
  })

  test('packs system, node categories, assistant output, tool results, and output gaps into one ordered accounting', () => {
    const requests = [request(4, { turn: 1, step: 4, output: 100 })]
    const slices = tokenSequenceModelOf({
      usage: USAGE, current: CURRENT, breakdown: null, generated: GENERATED, nodes: NODES, requests,
    }).slices
    const ledger = billedLedger(CURRENT, null, USAGE, GENERATED)
    const totals = totalsOf({ usage: USAGE, current: CURRENT, breakdown: null, generated: GENERATED, nodes: NODES, requests })
    for (const part of ledger.parts) assert.equal(totals[part.key] ?? 0, part.value, part.key)

    assert.deepEqual(slices.slice(0, 2).map(slice => slice.key), ['system', 'tools'])
    const inject = slices.find(slice => slice.key === 'inject')
    assert.equal(inject?.hint, 'AGENTS.md')
    const skill = slices.find(slice => slice.key === 'skill')
    assert.equal(skill?.hint, 'dsh-doc')
    const tool = slices.find(slice => slice.key === 'toolCalls' && slice.hint === 'pwsh')
    assert.ok(tool !== undefined)
    const assistant = slices.filter(slice => slice.turn === 1 && slice.step === 4)
    assert.ok(assistant.length >= 3)
    const generated = slices.filter(slice => slice.generated === true)
    assert.equal(generated.length, 3)
    assert.ok(generated.every(slice => slice.turn === 1 && slice.step === 4))
    assert.ok(slices.every(slice => slice.value > 0))
  })

  test('falls back to aggregate output slices when requests are missing, and marks unmatched request output', () => {
    const aggreg = tokenSequenceModelOf({ usage: USAGE, current: CURRENT, breakdown: null, nodes: NODES }).slices
    const ledger = billedLedger(CURRENT, null, USAGE, {})
    const totals = totalsOf({ usage: USAGE, current: CURRENT, breakdown: null, nodes: NODES })
    for (const part of ledger.parts) assert.equal(totals[part.key] ?? 0, part.value, part.key)
    assert.ok(aggreg.filter(slice => slice.generated === true).every(slice => slice.turn === undefined))

    const requests = [request(4, { output: 40, turn: 2, step: 7 }), request(99, { output: 60, turn: 3 })]
    const withOutput = tokenSequenceModelOf({
      usage: USAGE, current: CURRENT, breakdown: null, generated: GENERATED, nodes: NODES, requests,
    }).slices
    const generated = withOutput.filter(slice => slice.generated === true)
    assert.equal(generated.length, 6)
    const unmatched = generated.filter(slice => slice.step === undefined)
    assert.equal(unmatched.length, 3, 'output beyond the last node lands at the tail')
  })

  test('places output whose assistant node is gone at its occurrence position, not at the tail', () => {
    const nodes: SurfaceNode[] = [
      { seq: 10, cat: 'user', tokens: 100 },
      { seq: 30, cat: 'assistant', tokens: 100, reasoning: 50, answerTokens: 30, callTokens: 20 },
      { seq: 40, cat: 'tool', tokens: 200, tool: 'pwsh' },
    ]
    const requests = [request(20, { output: 40, turn: 1, step: 1 }), request(30, { output: 60, turn: 1, step: 2 })]
    const input: TokenSequenceInput = {
      usage: USAGE, current: CURRENT, breakdown: null, generated: GENERATED, nodes, requests,
    }
    const slices = tokenSequenceModelOf(input).slices
    const totals = totalsOf(input)
    const ledger = billedLedger(CURRENT, null, USAGE, GENERATED)
    for (const part of ledger.parts) assert.equal(totals[part.key] ?? 0, part.value, part.key)
    const userAt = slices.findIndex(slice => slice.key === 'user')
    const goneAt = slices.findIndex(slice => slice.generated === true && slice.step === 1)
    const liveAt = slices.findIndex(slice => slice.generated === true && slice.step === 2)
    const toolAt = slices.findIndex(slice => slice.key === 'toolCalls' && slice.hint === 'pwsh')
    assert.ok(userAt >= 0 && goneAt > userAt, JSON.stringify(slices))
    assert.ok(liveAt > goneAt && toolAt > liveAt, JSON.stringify(slices))
  })

  test('uses node fallbacks and skips empty hints and missing request fields', () => {
    const nodes: SurfaceNode[] = [
      { seq: 1, cat: 'inject', tokens: 50, form: 'snapshot' },
      { seq: 2, cat: 'skill', tokens: 30, name: 'skill-name' },
      { seq: 3, cat: 'inject', tokens: 1, form: '' },
      { seq: 4, cat: 'tool', tokens: 200 },
      { seq: 5, cat: 'assistant', tokens: 100 },
      { seq: 6, cat: 'assistant', tokens: 100, reasoning: 50 },
    ]
    const requests = [request(7), request(6, { output: 100 })]
    const slices = tokenSequenceModelOf({
      usage: USAGE, current: CURRENT, breakdown: null, generated: GENERATED, nodes, requests,
    }).slices
    assert.ok(slices.length > 0)
    assert.ok(!slices.some(slice => slice.hint === ''), 'empty hints are not emitted')
    const fallbackInject = slices.find(slice => slice.key === 'inject' && slice.hint === 'snapshot')
    assert.ok(fallbackInject !== undefined)
    const namedSkill = slices.find(slice => slice.key === 'skill' && slice.hint === 'skill-name')
    assert.ok(namedSkill !== undefined)
    assert.ok(slices.every(slice => slice.turn === undefined))
    assert.ok(slices.some(slice => slice.generated === true && slice.hint === undefined))
  })

  test('records each turn end at the cumulative token position of its last emitted output', () => {
    const model = tokenSequenceModelOf({
      usage: USAGE, current: CURRENT, breakdown: null, generated: GENERATED, nodes: TOKEN_TURN_NODES, requests: TOKEN_TURN_REQUESTS,
    })
    const total = model.slices.reduce((sum, slice) => sum + slice.value, 0)
    const first = model.turnEnds.get(1)
    const second = model.turnEnds.get(2)
    assert.ok(first !== undefined && second !== undefined)
    assert.ok(first > 0 && first < second && second <= total)
    assert.equal(model.turnEnds.size, 2)
    const fallback = tokenSequenceModelOf({
      usage: USAGE, current: CURRENT, breakdown: null, nodes: TOKEN_TURN_NODES,
      requests: [request(2), request(4, { output: 100 })],
    })
    assert.equal(fallback.turnEnds.size, 0)
  })
})
