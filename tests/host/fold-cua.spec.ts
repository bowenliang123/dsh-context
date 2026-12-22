import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { assistantMessage, codeDispatch, toolCall } from './helpers/events'
import { driveTimeline } from './helpers/projection'

describe('cua context milestones', () => {
  test('a top-level cua tool call marks its boundary once across both CUA tool names', () => {
    const drive = driveTimeline([
      assistantMessage(1, { turn: 1, step: 0 }),
      toolCall(2, { callId: 'c1', name: 'cua' }),
      toolCall(3, { callId: 'c2', name: 'cua_run_code' }),
      toolCall(4, { callId: 'c3', name: 'bash' }),
    ])
    assert.deepEqual(
      drive.state.events.map(e => [e.seq, e.kind]),
      [[2, 'cua']],
    )
    assert.equal(drive.state.cuaMarkedReqSeq, 1)
    assert.equal(drive.state.totals?.events, 1)
    assert.equal(drive.def.stateSchema.safeParse(structuredClone(drive.state)).success, true)
  })

  test('a new request opens a new cua boundary', () => {
    const state = driveTimeline([
      assistantMessage(1, { turn: 1, step: 0 }),
      toolCall(2, { callId: 'c1', name: 'cua' }),
      assistantMessage(3, { turn: 1, step: 1 }),
      toolCall(4, { callId: 'c2', name: 'cua' }),
      toolCall(5, { callId: 'c3', name: 'cua' }),
    ]).state
    assert.deepEqual(
      state.events.filter(e => e.kind === 'cua').map(e => e.seq),
      [2, 4],
    )
    assert.equal(state.cuaMarkedReqSeq, 3)
  })

  test('a PTC dispatch marks the boundary for both CUA tool names and ignores other tools', () => {
    const state = driveTimeline([
      assistantMessage(1, { turn: 1, step: 0 }),
      codeDispatch(2, { rootCallId: 'rc1', name: 'bash' }),
      codeDispatch(3, { rootCallId: 'rc1', name: 'cua' }),
      codeDispatch(4, { rootCallId: 'rc1', name: 'cua_run_code' }),
      assistantMessage(5, { turn: 1, step: 1 }),
      codeDispatch(6, { rootCallId: 'rc2', name: 'cua' }),
    ]).state
    assert.deepEqual(
      state.events.filter(e => e.kind === 'cua').map(e => e.seq),
      [3, 6],
    )
  })

  test('a cua call before any request still marks one boundary', () => {
    const state = driveTimeline([toolCall(1, { callId: 'c1', name: 'cua' }), toolCall(2, { callId: 'c2', name: 'cua' })]).state
    assert.deepEqual(
      state.events.filter(e => e.kind === 'cua').map(e => e.seq),
      [1],
    )
    assert.equal(state.cuaMarkedReqSeq, -1)
  })

  test('other tool calls record no cua marker', () => {
    const state = driveTimeline([assistantMessage(1, { turn: 1, step: 0 }), toolCall(2, { callId: 'c1', name: 'bash' }), codeDispatch(3, { rootCallId: 'rc1', name: 'bash' })]).state
    assert.deepEqual(
      state.events.filter(e => e.kind === 'cua'),
      [],
    )
    assert.equal(state.cuaMarkedReqSeq, undefined)
  })

  test('a head-only fold still counts one cua event per boundary', () => {
    const state = driveTimeline(
      [
        assistantMessage(1, { turn: 1, step: 0 }),
        toolCall(2, { callId: 'c1', name: 'cua' }),
        toolCall(3, { callId: 'c2', name: 'cua' }),
        assistantMessage(4, { turn: 1, step: 1 }),
        toolCall(5, { callId: 'c3', name: 'cua' }),
      ],
      {},
      true,
    ).state
    assert.equal(state.totals?.events, 2)
    assert.equal(state.cuaMarkedReqSeq, 4)
  })
})
