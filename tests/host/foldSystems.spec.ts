import assert from 'node:assert/strict'
import { test } from 'vitest'
import { createTimelineState } from '../../src/host/foldState'
import { dropSystems, pushSystem, systemMetadataOf, systemPositionOf, trimSystemArchive } from '../../src/host/foldSystems'

function event(source: unknown, surfaceOp: unknown = 'append'): Parameters<typeof systemMetadataOf>[0] {
  return { seq: 10, time: 100, data: { turn: 1, step: 1, message: { content: [], source } }, surfaceOp } as never
}

test('systemMetadataOf validates section records and preserves reset lifecycle flags', () => {
  const metadata = systemMetadataOf(
    event(
      {
        reset: true,
        complete: true,
        sections: [
          null,
          7,
          { name: '', state: 'active', order: 1 },
          { name: 'bad-state', state: 'other', order: 1 },
          { name: 'missing-order', state: 'active' },
          { name: 'nan-order', state: 'active', order: Number.NaN },
          { name: 'bad-retired-order', state: 'retired', order: 'old' },
          { name: 'nan-retired-order', state: 'retired', order: Number.NaN },
          { name: 'active', state: 'active', order: 1, contentIndex: 1, noticeIndex: [0, 'x', 2, -1] },
          { name: 'retired', state: 'retired', noticeIndex: [0] },
          { name: 'bad-index', state: 'active', order: 2, contentIndex: -1, noticeIndex: 'none' },
        ],
      },
      { op: 'replace', startSeq: 1, endSeq: 1 },
    ),
    7,
  )
  assert.deepEqual(metadata, {
    position: 7,
    reset: true,
    complete: true,
    rebuilt: true,
    sections: [
      { name: 'active', order: 1, state: 'active', contentIndex: 1, noticeIndex: [0, 2] },
      { name: 'retired', state: 'retired', noticeIndex: [0] },
      { name: 'bad-index', order: 2, state: 'active' },
    ],
  })
})

test('systemMetadataOf marks unsectioned input legacy and distinguishes reset from rebuild', () => {
  assert.deepEqual(systemMetadataOf(event({}), 4), { position: 4 })
  assert.deepEqual(systemMetadataOf(event({ reset: true, sections: [] }), 4), { position: 4, sections: [], reset: true })
})

test('system positions survive replacement archives and current nodes stay ordered', () => {
  const state = createTimelineState()
  state.systems = [{ seq: 2, time: 2, tokens: 4, position: 1 }]
  state.systemTokens = 4
  state.systemArchive = [{ seq: 1, time: 1, tokens: 2, position: 0, gone: 2 }]
  assert.equal(systemPositionOf(state, 2), 1)
  assert.equal(systemPositionOf(state, 1), 0)
  assert.equal(systemPositionOf(state, 9), 9)
  pushSystem(state, { seq: 5, time: 5, tokens: 3, position: 0 })
  pushSystem(state, { seq: 4, time: 4, tokens: 1, position: 3 })
  assert.deepEqual(
    state.systems.map(node => node.seq),
    [5, 2, 4],
  )
  assert.equal(state.systemTokens, 8)
  const fallback = createTimelineState()
  pushSystem(fallback, { seq: 2, time: 2, tokens: 1 })
  pushSystem(fallback, { seq: 1, time: 1, tokens: 1 })
  assert.deepEqual(
    fallback.systems?.map(node => node.seq),
    [1, 2],
  )
  const tied = createTimelineState()
  pushSystem(tied, { seq: 2, time: 2, tokens: 1, position: 0 })
  pushSystem(tied, { seq: 1, time: 1, tokens: 1, position: 0 })
  assert.deepEqual(
    tied.systems?.map(node => node.seq),
    [1, 2],
  )
})

test('dropSystems archives only removed nodes and reprices current nodes', () => {
  const empty = createTimelineState()
  assert.equal(
    dropSystems(empty, () => false, 9),
    0,
  )
  empty.systems = []
  assert.equal(
    dropSystems(empty, () => false, 9),
    0,
  )
  const state = createTimelineState()
  state.systems = [
    { seq: 1, time: 1, tokens: 4, position: 1 },
    { seq: 2, time: 2, tokens: 6, position: 2 },
  ]
  assert.equal(
    dropSystems(state, () => true, 9),
    0,
  )
  assert.equal(state.systemArchive, undefined)
  assert.equal(
    dropSystems(state, node => node.seq === 2, 9),
    4,
  )
  assert.deepEqual(
    state.systems.map(node => node.seq),
    [2],
  )
  assert.equal(state.systemTokens, 6)
  assert.deepEqual(state.systemArchive, [{ seq: 1, time: 1, tokens: 4, position: 1, gone: 9 }])
})

test('dropSystems sorts replacement archives by position and seq fallback', () => {
  const positioned = createTimelineState()
  positioned.systems = [
    { seq: 2, time: 2, tokens: 1, position: 2 },
    { seq: 1, time: 1, tokens: 1, position: 1 },
  ]
  dropSystems(positioned, () => false, 9)
  assert.deepEqual(
    positioned.systemArchive?.map(node => node.seq),
    [1, 2],
  )
  const fallback = createTimelineState()
  fallback.systems = [
    { seq: 2, time: 2, tokens: 1 },
    { seq: 1, time: 1, tokens: 1 },
  ]
  dropSystems(fallback, () => false, 9)
  assert.deepEqual(
    fallback.systemArchive?.map(node => node.seq),
    [1, 2],
  )
})

test('trimSystemArchive keeps only removals visible to retained requests', () => {
  const state = createTimelineState()
  trimSystemArchive(state)
  state.systemArchive = []
  trimSystemArchive(state)
  state.systemArchive = [
    { seq: 1, time: 1, tokens: 1, gone: 5 },
    { seq: 2, time: 2, tokens: 1, gone: 10 },
    { seq: 3, time: 3, tokens: 1, gone: 11 },
    { seq: 4, time: 4, tokens: 1 },
  ]
  trimSystemArchive(state)
  assert.equal(state.systemArchive.length, 4)
  state.requests.push({ seq: 10, time: 10, total: 1 })
  trimSystemArchive(state)
  assert.deepEqual(
    state.systemArchive.map(node => node.seq),
    [3, 4],
  )
})
