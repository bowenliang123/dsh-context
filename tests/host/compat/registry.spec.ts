import assert from 'node:assert/strict'
import type {ProjectionDefinition} from '@deepseek-ai/dsh-session-projection'
import {describe, test} from 'vitest'
import {createContextActivityDefinition, type ActivityState} from '../../../src/host/activity'
import type {TimelineState} from '../../../src/host/foldState'
import {createContextHeadersDefinition, type HeadersState} from '../../../src/host/headers'
import {createContextTimelineDefinition} from '../../../src/host/timeline'
import {assistantMessage, canonicalLog} from '../helpers/events'
import {assertStatesPlainJson, driveTimeline} from '../helpers/projection'

describe('projection definitions — unit contracts across supported lines', () => {
  test('all three units pin wire.summary false so session/list summary rows exclude them (issue #225)', () => {
    assert.equal(createContextHeadersDefinition().wire.summary, false, 'header-epoch summaries stay out of session/list rows')
    assert.equal(createContextTimelineDefinition({}, () => false).wire.summary, false, 'timeline-head summaries stay out of session/list rows')
    assert.equal(createContextActivityDefinition().wire.summary, false, 'activity-ledger summaries stay out of session/list rows')
  })

  test('the local unit definitions stay assignable to the harness ProjectionDefinition contract and expose valid wire views from init', () => {
    const rawTimeline = createContextTimelineDefinition({}, () => false)
    const rawHeaders = createContextHeadersDefinition()
    const rawActivity = createContextActivityDefinition()
    const timeline: ProjectionDefinition<'contextTimeline', TimelineState> = rawTimeline
    const headers: ProjectionDefinition<'contextHeaders', HeadersState> = rawHeaders
    const activity: ProjectionDefinition<'contextActivity', ActivityState> = rawActivity
    for (const definition of [timeline, headers, activity]) {
      assert.ok(definition.wire !== undefined, 'every unit serves a client view')
      const state = (definition.init as () => unknown)()
      assert.equal(definition.wire.viewSchema.safeParse(definition.wire.view(state as never)).success, true)
      assert.equal(definition.stateSchema.safeParse(state).success, true)
    }
  })

  test('init ignores extra header and inherited-count arguments from any registry call shape', () => {
    const timelineDef = createContextTimelineDefinition({}, () => false)
    const headersDef = createContextHeadersDefinition()
    const activityDef = createContextActivityDefinition()
    const probe = {id: 's-init', cwd: '/tmp'}
    for (const def of [timelineDef, headersDef, activityDef]) {
      const bare = def.init()
      const headed = (def.init as (...args: unknown[]) => unknown)(probe, 7)
      assert.deepEqual(bare, headed, 'init stays independent of registry header/inherited-count arguments')
    }
  })

  test('stateSchema and wire viewSchema round-trip every real folded state', () => {
    const drive = driveTimeline(canonicalLog())
    assertStatesPlainJson(drive)
    const def = createContextTimelineDefinition({}, () => false)
    for (const state of drive.states) {
      const reparsed = def.stateSchema.safeParse(structuredClone(state))
      assert.equal(reparsed.success, true, 'stateSchema accepts every folded state')
      assert.equal(def.wire.viewSchema.safeParse(def.wire.view(state)).success, true, 'wire viewSchema accepts view of folded state')
    }
  })

  test('direct apply ignores uninteresting events by reference and survives hostile and malformed events without throwing', () => {
    const def = createContextTimelineDefinition({}, () => false)
    let state = def.init()
    for (const ev of canonicalLog()) state = def.apply(state, ev as never)
    const lastSeq = (canonicalLog().at(-1)?.seq ?? 0) + 1
    const todo = {type: 'todo/write', seq: lastSeq, time: 50_000, data: {todos: []}} as unknown as Parameters<typeof def.apply>[1]
    const beforeTodo = state
    state = def.apply(state, todo)
    assert.equal(state, beforeTodo, 'todo/write returns the identical state reference')
    const malformed = [
      {type: 'user/message', seq: lastSeq + 1, time: 50_001, data: null},
      {type: 'tool/call', seq: lastSeq + 2, time: 50_002, data: {callId: 42, name: null}},
      {type: 'assistant/message', seq: lastSeq + 3, time: 50_003, data: {message: 'not-a-record'}},
      assistantMessage(lastSeq + 4, {turn: 1, step: 2, usage: {inputTokens: -80, cacheReadTokens: 150.7, outputTokens: 22.4}}),
      assistantMessage(lastSeq + 5, {turn: 1, step: 3, usage: {inputTokens: Number.NaN, outputTokens: null}}),
    ] as unknown as Parameters<typeof def.apply>[1][]
    assert.doesNotThrow(() => {
      for (const ev of malformed) state = def.apply(state, ev)
    }, 'hostile and malformed committed events never throw from apply')
    assert.equal(def.stateSchema.safeParse(structuredClone(state)).success, true, 'post-hostile state still passes stateSchema')
    assert.equal(def.wire.viewSchema.safeParse(def.wire.view(state)).success, true, 'post-hostile wire view still passes viewSchema')
  })
})
