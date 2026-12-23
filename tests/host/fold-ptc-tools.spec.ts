import assert from 'node:assert/strict'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { describe, test } from 'vitest'
import { applyActivity, type ActivityState } from '../../src/host/activity'
import { resolveBounds } from '../../src/host/config'
import type { CostSource } from '../../src/host/cost'
import { applyTimeline, type TimelineEvent, type TimelineState } from '../../src/host/fold'
import { createTimelineState } from '../../src/host/foldState'
import { buildTimelineHead } from '../../src/host/foldWire'
import { summaryOf, tallyStatsOf } from '../../src/host/overviewAggregate'
import type { HostRow } from '../../src/host/overviewCorpus'
import type { ContextActivity } from '../../src/shared/types'
import { assistantMessage, codeDispatch, codeDispatchStart, stepEnd, stepStart, toolCall, toolResult, userMessage } from './helpers/events'
import { driveTimeline } from './helpers/projection'

const text = (t: string): { type: 'text'; text: string }[] => [{ type: 'text', text: t }]

function sumValues(map: Record<string, number> | undefined): number {
  return Object.values(map ?? {}).reduce((sum, n) => sum + n, 0)
}

function assertCleanState(state: TimelineState): void {
  assert.deepEqual(JSON.parse(JSON.stringify(state)), state)
}

function pair(events: TimelineEvent[], seqBox: { seq: number }, root: string, subCallId: string, name: string, startMs: number | undefined, settleMs: number): void {
  if (startMs !== undefined) events.push(codeDispatchStart(seqBox.seq++, { rootCallId: root, parentCallId: root, subCallId, name, arguments: {}, time: startMs }))
  events.push(codeDispatch(seqBox.seq++, { rootCallId: root, parentCallId: root, subCallId, name, arguments: {}, content: text('ok'), time: settleMs }))
}

function activityOf(events: readonly TimelineEvent[]): ContextActivity {
  let state: ActivityState = { days: {} }
  for (const ev of events) state = applyActivity(state, ev as unknown as SessionEvent)
  return { days: state.days }
}

describe('PTC tool-call accounting (issue 335)', () => {
  test('32 program runs and 98 inner dispatches share one tool total across head, tally, timing and ledgers', () => {
    const names = [...Array<string>(9).fill('glob'), ...Array<string>(51).fill('read'), ...Array<string>(36).fill('grep'), ...Array<string>(2).fill('fl_bash')]
    const events: TimelineEvent[] = [stepStart(1, { time: 10_000 })]
    const seqBox = { seq: 2 }
    let cursor = 0
    let firstOuterResultSeq = -1
    let lastOuterResultSeq = -1
    for (let run = 0; run < 32; run++) {
      const root = `rc${run}`
      const baseTime = 11_000 + run * 2_000
      events.push(toolCall(seqBox.seq++, { callId: root, name: 'run_code', arguments: '{"code":"1"}', time: baseTime }))
      const count = run < 30 ? 3 : 4
      for (let j = 0; j < count; j++) {
        pair(events, seqBox, root, `${root}:ptc:${j + 1}`, names[cursor++], baseTime + 100 + j * 100, baseTime + 150 + j * 100)
      }
      if (firstOuterResultSeq < 0) firstOuterResultSeq = seqBox.seq
      lastOuterResultSeq = seqBox.seq
      events.push(toolResult(seqBox.seq++, { callId: root, content: text('done'), time: baseTime + 1_500 }))
    }
    events.push(stepEnd(seqBox.seq++, { time: 90_000 }), assistantMessage(seqBox.seq++, { turn: 1, step: 0, time: 91_000 }))

    const activity = activityOf(events)
    const dayEntry = activity.days[Object.keys(activity.days)[0]]
    assert.equal(dayEntry?.toolCalls, 98)
    assert.equal(sumValues(Object.fromEntries(Object.entries(dayEntry?.tools ?? {}).map(([k, v]) => [k, v.n]))), 98)

    for (const headOnly of [false, true]) {
      const drive = driveTimeline(events, {}, headOnly)
      const { view } = drive
      const head = buildTimelineHead(drive.state)
      const expectedTally = { glob: 9, read: 51, grep: 36, fl_bash: 2 }
      assert.equal(view.toolCalls, 98)
      assert.equal(head.toolCalls, 98)
      assert.deepEqual(view.toolTally, expectedTally)
      assert.equal(sumValues(view.toolTally), view.toolCalls)
      assert.ok(!Object.hasOwn(view.toolTally ?? {}, 'run_code'))
      assert.equal(head.ptcRuns, 32)
      assert.equal(head.ptcInnerCalls, 98)
      assert.equal(head.ptcIncomplete, undefined)
      assert.equal(view.timing?.toolCalls, 98)
      assert.equal(sumValues(Object.fromEntries(Object.entries(view.timingDays ?? {}).map(([k, d]) => [k, d.toolCalls]))), 98)
      assertCleanState(drive.state)
      assert.equal(drive.def.stateSchema.safeParse(structuredClone(drive.state)).success, true)
      assert.equal(drive.def.wire.viewSchema.safeParse(view).success, true)
      assert.equal(drive.def.wire.viewSchema.safeParse(head).success, true)

      if (!headOnly) {
        const replaced = drive.def.apply(
          drive.state,
          userMessage(seqBox.seq, text('checkpoint'), { kind: 'compact-checkpoint' }, { surfaceOp: { op: 'replace', startSeq: firstOuterResultSeq, endSeq: lastOuterResultSeq } }),
        )
        assert.equal(replaced.surface.filter(n => n.cat === 'tool').length, 0)
        assert.equal(buildTimelineHead(replaced).toolCalls, 98)
        assert.deepEqual(buildTimelineHead(replaced).toolTally, expectedTally)
      }
    }
  })

  test('mixed native, standalone programs and transport programs count each real tool once and program carriers apart', () => {
    const seqBox = { seq: 1 }
    const next = (): number => seqBox.seq++
    const events: TimelineEvent[] = [stepStart(next(), { time: 50_000 })]
    events.push(toolCall(next(), { callId: 'c1', name: 'bash', time: 51_000 }), toolResult(next(), { callId: 'c1', content: text('ok'), time: 51_500 }))
    events.push(toolCall(next(), { callId: 'rc0', name: 'run_code', time: 52_000 }), toolResult(next(), { callId: 'rc0', content: text('2'), time: 53_000 }))
    events.push(toolCall(next(), { callId: 'cu0', name: 'cua_run_code', time: 53_100 }), toolResult(next(), { callId: 'cu0', content: text('x'), time: 54_100 }))

    const program = (root: string, toolName: string, inner: string[], startMs: number): void => {
      events.push(toolCall(next(), { callId: root, name: toolName, time: startMs }))
      inner.forEach((name, index) => {
        pair(events, seqBox, root, `${root}:ptc:${index + 1}`, name, startMs + 100 + index * 100, startMs + 150 + index * 100)
      })
      events.push(toolResult(next(), { callId: root, content: text('done'), time: startMs + 900 }))
    }
    program('rc1', 'run_code', ['read', 'read'], 55_000)
    program('cu1', 'cua_run_code', ['glob'], 56_000)
    events.push(toolCall(next(), { callId: 's1', name: 'skill', time: 57_000 }), toolResult(next(), { callId: 's1', content: text('<skill_content name="tdd">x</skill_content>'), time: 57_500 }))
    events.push(stepEnd(next(), { time: 58_000 }))

    for (const headOnly of [false, true]) {
      const drive = driveTimeline(events, {}, headOnly)
      const expected = { bash: 1, run_code: 1, cua_run_code: 1, read: 2, glob: 1, skill: 1 }
      assert.equal(drive.view.toolCalls, 7)
      assert.deepEqual(drive.view.toolTally, expected)
      assert.equal(sumValues(drive.view.toolTally), drive.view.toolCalls)
      assert.equal(drive.view.ptcRuns, 2)
      assert.equal(drive.view.ptcInnerCalls, 3)
      assert.equal(drive.view.ptcIncomplete, undefined)
      assert.equal(drive.state.timing?.toolCalls, 7)
      assert.equal(sumValues(Object.fromEntries(Object.entries(drive.view.timingDays ?? {}).map(([k, d]) => [k, d.toolCalls]))), 7)
      assertCleanState(drive.state)
      assert.equal(drive.def.stateSchema.safeParse(structuredClone(drive.state)).success, true)
    }
  })

  test('unclosed inner starts at outer program results mark inner calls unrecoverable and clean pending maps', () => {
    const events: TimelineEvent[] = [
      toolCall(1, { callId: 'rcA', name: 'run_code', time: 1_000 }),
      toolCall(2, { callId: 'rcB', name: 'run_code', time: 2_000 }),
      toolCall(3, { callId: 'rcC', name: 'run_code', time: 3_000 }),
      codeDispatchStart(4, { rootCallId: 'rcA', subCallId: 'sA1', name: 'read', arguments: {}, time: 4_000 }),
      codeDispatch(5, { rootCallId: 'rcA', subCallId: 'sA1', name: 'read', content: text('a'), time: 4_500 }),
      codeDispatchStart(6, { rootCallId: 'rcA', subCallId: 'sA2', name: 'grep', arguments: {}, time: 5_000 }),
      codeDispatchStart(7, { rootCallId: 'rcB', subCallId: 'sB1', name: 'glob', arguments: {}, time: 6_000 }),
      codeDispatchStart(8, { rootCallId: 'rcB', subCallId: 'sB2', name: 'glob', arguments: {}, time: 6_500 }),
      codeDispatch(9, { rootCallId: 'rcB', subCallId: 'sB2', name: 'glob', content: text('b'), time: 7_000 }),
      codeDispatchStart(10, { rootCallId: 'rcC', subCallId: 'sC1', name: 'bash', arguments: { command: 'ls' }, time: 7_500 }),
      codeDispatch(11, { rootCallId: 'rcC', subCallId: 'sC1', name: 'bash', content: text('c'), time: 8_000 }),
      toolResult(12, { callId: 'rcA', content: text('fa'), time: 9_000 }),
      toolResult(13, { callId: 'rcC', content: text('fc'), time: 10_000 }),
      toolResult(14, { callId: 'rcB', content: text('fb'), time: 11_000 }),
    ]
    for (const headOnly of [false, true]) {
      const drive = driveTimeline(events, {}, headOnly)
      const state = drive.state
      assert.equal(state.ptcIncomplete, true)
      assert.equal(drive.view.ptcIncomplete, true)
      assert.equal(buildTimelineHead(state).ptcIncomplete, true)
      assert.equal(state.pendingCodeStarts, undefined)
      assert.equal(state.pendingCodeRoots, undefined)
      assert.equal(state.ptcRuns, 3)
      assert.equal(state.ptcInnerCalls, 3)
      assert.equal(state.toolCalls, 3)
      assert.deepEqual(state.toolTally, { read: 1, glob: 1, bash: 1 })
      assertCleanState(state)
      assert.equal(drive.def.stateSchema.safeParse(structuredClone(state)).success, true)

      const split = 8
      let replayed = drive.def.init()
      for (const ev of events.slice(0, split)) replayed = drive.def.apply(replayed, ev)
      replayed = drive.def.stateSchema.parse(structuredClone(replayed)) as TimelineState
      for (const ev of events.slice(split)) replayed = drive.def.apply(replayed, ev)
      assert.deepEqual(replayed, state, 'checkpoint restore then suffix replay matches full replay')
    }

    const partial = driveTimeline(events.slice(0, 12), {}, true)
    assert.deepEqual(Object.keys(partial.state.pendingCodeStarts ?? {}), ['sB1'])
    assert.deepEqual(partial.state.pendingCodeRoots, { sB1: 'rcB' })

    const afterC = driveTimeline(events.slice(0, 13), {}, true)
    assert.deepEqual(Object.keys(afterC.state.pendingCodeStarts ?? {}), ['sB1'])
  })

  test('standalone zero-dispatch run_code sessions and prefixes count as real tool calls without false incomplete flags', () => {
    const outerOnly: TimelineEvent[] = [stepStart(1, { time: 1_000 })]
    for (let i = 0; i < 32; i++) {
      const id = `solo${i}`
      outerOnly.push(toolCall(2 + i * 2, { callId: id, name: 'run_code', time: 2_000 + i * 200 }), toolResult(3 + i * 2, { callId: id, content: text('out'), time: 2_100 + i * 200 }))
    }
    for (const headOnly of [false, true]) {
      const drive = driveTimeline(outerOnly, {}, headOnly)
      assert.equal(drive.view.toolCalls, 32)
      assert.deepEqual(drive.view.toolTally, { run_code: 32 })
      assert.equal(sumValues(drive.view.toolTally), drive.view.toolCalls)
      assert.equal(drive.view.ptcRuns, undefined)
      assert.equal(drive.view.ptcInnerCalls, undefined)
      assert.equal(drive.view.ptcIncomplete, undefined)
      assert.equal(buildTimelineHead(drive.state).ptcIncomplete, undefined)
      assert.equal(drive.state.ptcIncomplete, undefined)
      assertCleanState(drive.state)
      assert.equal(drive.def.stateSchema.safeParse(structuredClone(drive.state)).success, true)
      assert.equal(drive.def.wire.viewSchema.safeParse(drive.view).success, true)
    }
    const activity = activityOf(outerOnly)
    const actToolCalls = Object.values(activity.days).reduce((sum, d) => sum + (d.toolCalls ?? 0), 0)
    const actNames = Object.values(activity.days).reduce((sum, d) => sum + sumValues(Object.fromEntries(Object.entries(d.tools ?? {}).map(([k, v]) => [k, v.n]))), 0)
    assert.equal(actToolCalls, 32)
    assert.equal(actNames, 32)

    const solo = driveTimeline([outerOnly[0], outerOnly[1], outerOnly[2]], {}, true)
    assert.equal(solo.view.toolCalls, 1)
    assert.deepEqual(solo.view.toolTally, { run_code: 1 })
    assert.equal(solo.view.ptcIncomplete, undefined)

    const mixedPrefix = driveTimeline([outerOnly[0], outerOnly[1], outerOnly[2]], {}, true)
    assert.equal(mixedPrefix.view.ptcIncomplete, undefined, 'standalone zero-dispatch run_code prefix never flashes a warning')
  })

  test('unpaired inner settles agree across toolCalls, tally, timing and daily activity', () => {
    const events: TimelineEvent[] = [
      stepStart(1, { time: 1_000 }),
      toolCall(2, { callId: 'rc1', name: 'run_code', time: 1_100 }),
      codeDispatchStart(3, { rootCallId: 'rc1', subCallId: 'paired', name: 'glob', arguments: {}, time: 1_200 }),
      codeDispatch(4, { rootCallId: 'rc1', subCallId: 'paired', name: 'glob', content: text('g'), time: 1_400 }),
      codeDispatch(5, { rootCallId: 'rc1', subCallId: 'unpaired', name: 'read', content: text('r'), time: 1_500 }),
      toolResult(6, { callId: 'rc1', content: text('done'), time: 1_600 }),
    ]
    const drive = driveTimeline(events, {}, true)
    assert.equal(drive.view.toolCalls, 2)
    assert.deepEqual(drive.view.toolTally, { glob: 1, read: 1 })
    assert.equal(drive.view.ptcInnerCalls, 2)
    assert.equal(drive.view.ptcRuns, 1)
    assert.equal(drive.state.timing?.toolCalls, 2)
    assert.equal(drive.state.timing?.toolsMs, 200)
    assert.equal(sumValues(Object.fromEntries(Object.entries(drive.view.timingDays ?? {}).map(([k, d]) => [k, d.toolCalls]))), 2)
    assert.equal(drive.view.ptcIncomplete, undefined)

    const activity = activityOf(events)
    const day = activity.days[Object.keys(activity.days)[0]]
    assert.equal(day?.toolCalls, 2)
    assert.equal(day?.toolsMs, 200)
    assert.deepEqual(Object.keys(day?.tools ?? {}).sort(), ['glob', 'read'])
    assert.equal(sumValues(Object.fromEntries(Object.entries(day?.tools ?? {}).map(([k, v]) => [k, v.n]))), day?.toolCalls)

    const malformedSub = driveTimeline(
      [
        toolCall(1, { callId: 'rcM', name: 'run_code', time: 100 }),
        { type: 'tool/ptc-dispatch', seq: 2, time: 200, data: { rootCallId: 'rcM', subCallId: 7, name: 'read', content: [] } },
        toolResult(3, { callId: 'rcM', content: text('x'), time: 300 }),
      ],
      {},
      true,
    )
    assert.equal(malformedSub.view.toolCalls, 1)
    assert.deepEqual(malformedSub.view.toolTally, { run_code: 1 })
    assert.equal(malformedSub.view.ptcRuns, undefined)
    const malformedActivity = activityOf([
      toolCall(1, { callId: 'rcM', name: 'run_code', time: 100 }),
      { type: 'tool/ptc-dispatch', seq: 2, time: 200, data: { rootCallId: 'rcM', subCallId: 7, name: 'read', content: [] } },
      toolResult(3, { callId: 'rcM', content: text('x'), time: 300 }),
    ])

    assert.equal(Object.values(malformedActivity.days)[0]?.toolCalls, 1)
    assert.equal(Object.values(malformedActivity.days)[0]?.tools?.run_code?.n, 1)

    const negativeStart = [
      toolCall(1, { callId: 'neg', name: 'run_code', time: 100 }),
      codeDispatchStart(2, { rootCallId: 'neg', subCallId: 'ns', name: 'read', arguments: {}, time: -86_400_000 }),
      codeDispatch(3, { rootCallId: 'neg', subCallId: 'ns', name: 'read', content: text('r'), time: 200 }),
      toolResult(4, { callId: 'neg', content: text('x'), time: 300 }),
    ]
    const negDrive = driveTimeline(negativeStart, {}, true)
    assert.deepEqual(negDrive.view.toolTally, { read: 1 })
    assert.equal(negDrive.view.toolCalls, 1)
    assert.equal(negDrive.view.ptcRuns, 1)
    const negDay = Object.values(activityOf(negativeStart).days)[0]
    assert.equal(negDay?.toolCalls, 1)
    assert.deepEqual(negDay?.tools?.read?.n, 1)
    assert.equal(negDay?.tools?.run_code, undefined)

    const negNoSettle = [
      toolCall(1, { callId: 'neg2', name: 'run_code', time: 100 }),
      codeDispatchStart(2, { rootCallId: 'neg2', subCallId: 'ns2', name: 'read', arguments: {}, time: -5_000 }),
      toolResult(3, { callId: 'neg2', content: text('x'), time: 300 }),
    ]
    const negNoSettleDrive = driveTimeline(negNoSettle, {}, true)
    assert.deepEqual(negNoSettleDrive.view.toolTally, { run_code: 1 })
    assert.equal(negNoSettleDrive.view.toolCalls, 1)
    assert.equal(negNoSettleDrive.view.ptcRuns, undefined)
    const negNoSettleDay = Object.values(activityOf(negNoSettle).days)[0]
    assert.equal(negNoSettleDay?.toolCalls, 1)
    assert.equal(negNoSettleDay?.tools?.run_code?.n, 1)
  })

  test('legacy plugin-namespaced code-dispatch rows fold as inner tool runs', () => {
    const drive = driveTimeline(
      [
        toolCall(1, { callId: 'rc1', name: 'run_code', time: 1_000 }),
        { type: 'plugin:tool/code-dispatch-start', seq: 2, time: 2_000, data: { rootCallId: 'rc1', parentCallId: 'rc1', subCallId: 'sub1', name: 'glob', arguments: {} } },
        {
          type: 'plugin:tool/code-dispatch',
          seq: 3,
          time: 2_400,
          data: { rootCallId: 'rc1', parentCallId: 'rc1', subCallId: 'sub1', name: 'glob', arguments: {}, isError: false, content: text('g') },
        },
        {
          type: 'plugin:tool/code-dispatch',
          seq: 4,
          time: 2_600,
          data: { rootCallId: 'rc1', parentCallId: 'rc1', subCallId: 'sub2', name: 'read', arguments: {}, isError: false, content: text('r') },
        },
        toolResult(5, { callId: 'rc1', content: text('done'), time: 3_000 }),
      ],
      {},
      true,
    )
    assert.deepEqual(drive.view.toolTally, { glob: 1, read: 1 })
    assert.equal(drive.view.toolCalls, 2)
    assert.equal(drive.view.ptcRuns, 1)
    assert.equal(drive.view.ptcInnerCalls, 2)
    assert.equal(drive.view.ptcIncomplete, undefined)
    assert.equal(drive.state.timing?.toolCalls, 2)
    assert.equal(drive.state.timing?.toolsMs, 400)
    assertCleanState(drive.state)
    assert.equal(drive.def.stateSchema.safeParse(structuredClone(drive.state)).success, true)
    assert.equal(drive.def.wire.viewSchema.safeParse(drive.view).success, true)
  })

  test('nested dispatches, fallback parents, missing outer calls and hostile inner names stay exact and schema-valid', () => {
    const nested = driveTimeline(
      [
        toolCall(1, { callId: 'rcN', name: 'run_code', time: 100 }),
        codeDispatchStart(2, { rootCallId: 'rcN', parentCallId: 'rcN', subCallId: 'subA', name: 'composite_tool', arguments: {}, time: 120 }),
        codeDispatch(3, { rootCallId: 'rcN', parentCallId: 'rcN', subCallId: 'subA', name: 'composite_tool', content: text('x'), time: 150 }),
        codeDispatchStart(4, { rootCallId: 'rcN', parentCallId: 'subA', subCallId: 'subB', name: 'read', arguments: {}, time: 160 }),
        codeDispatch(5, { rootCallId: 'rcN', parentCallId: 'subA', subCallId: 'subB', name: 'read', content: text('y'), time: 180 }),
        toolResult(6, { callId: 'rcN', content: text('z'), time: 200 }),
      ],
      {},
      true,
    )
    assert.deepEqual(nested.view.toolTally, { composite_tool: 1, read: 1 })
    assert.equal(nested.view.toolCalls, 2)
    assert.equal(nested.view.ptcRuns, 1)
    assert.equal(nested.view.ptcInnerCalls, 2)

    const fallback = driveTimeline(
      [
        toolCall(1, { callId: 'outer1', name: 'run_code', time: 100 }),
        codeDispatchStart(2, { rootCallId: '', parentCallId: 'outer1', subCallId: 'subF', name: 'read', arguments: {}, time: 150 }),
        toolResult(3, { callId: 'outer1', content: text('x'), time: 200 }),
      ],
      {},
      true,
    )
    assert.equal(fallback.state.ptcRuns, 1)
    assert.equal(fallback.view.ptcIncomplete, true)
    assert.equal(fallback.view.toolCalls, 0)
    assert.equal(fallback.state.pendingCodeStarts, undefined)
    assert.equal(fallback.state.pendingCodeRoots, undefined)
    assert.equal(fallback.view.toolTally, undefined)
    const fallbackActivity = activityOf([
      toolCall(1, { callId: 'outer1', name: 'run_code', time: 100 }),
      codeDispatchStart(2, { rootCallId: '', parentCallId: 'outer1', subCallId: 'subF', name: 'read', arguments: {}, time: 150 }),
      toolResult(3, { callId: 'outer1', content: text('x'), time: 200 }),
    ])
    assert.equal(
      Object.values(fallbackActivity.days).reduce((sum, d) => sum + (d.toolCalls ?? 0), 0),
      fallback.view.toolCalls,
    )

    const orphan = driveTimeline(
      [
        codeDispatchStart(1, { rootCallId: 'ghostRoot', parentCallId: 'ghostParent', subCallId: 'subG', name: 'read', arguments: {}, time: 150 }),
        codeDispatch(2, { rootCallId: 'ghostRoot', parentCallId: 'ghostParent', subCallId: 'subG', name: 'read', content: text('r'), time: 200 }),
      ],
      {},
      true,
    )
    assert.equal(orphan.state.ptcRuns, undefined)
    assert.equal(orphan.state.pendingCodeStarts, undefined)
    assert.equal(orphan.state.pendingCodeRoots, undefined)
    assert.equal(orphan.view.toolCalls, 1)
    assert.deepEqual(orphan.view.toolTally, { read: 1 })

    const hostile = driveTimeline(
      [
        toolCall(1, { callId: 'rcH', name: 'run_code', time: 100 }),
        codeDispatch(2, { rootCallId: 'rcH', subCallId: 'h1', name: '', content: [], time: 150 }),
        codeDispatch(3, { rootCallId: 'rcH', subCallId: 'h2', name: '__proto__', content: [], time: 160 }),
        toolResult(4, { callId: 'rcH', content: text('done'), time: 200 }),
      ],
      {},
      true,
    )
    assert.equal(hostile.view.toolCalls, 0)
    assert.equal(hostile.state.toolTally, undefined)
    assert.equal(hostile.state.ptcInnerCalls, undefined)
    assert.equal(hostile.state.ptcRuns, 1)
    assert.equal(hostile.state.timing, undefined)
    assertCleanState(hostile.state)
    assert.equal(hostile.def.stateSchema.safeParse(structuredClone(hostile.state)).success, true)
    assert.equal(hostile.def.wire.viewSchema.safeParse(hostile.view).success, true)

    const orphanSkillResult = driveTimeline([toolResult(1, { callId: 'unknown', content: text('<skill_content name="tdd">x</skill_content>'), time: 100 })], {}, true)
    assert.equal(orphanSkillResult.view.toolCalls, 0)
    assert.equal(orphanSkillResult.state.timing, undefined)
  })

  test('malformed and hostile inner/native shapes agree across toolCalls, tally, timing, timingDays and activity', () => {
    const parentOnly: TimelineEvent[] = [
      stepStart(1, { time: 1_000 }),
      toolCall(2, { callId: 'rc', name: 'run_code', time: 1_050 }),
      { type: 'tool/ptc-dispatch-start', seq: 3, time: 1_100, data: { parentCallId: 'rc', subCallId: 's1', name: 'read', arguments: {} } },
      { type: 'tool/ptc-dispatch', seq: 4, time: 1_200, data: { parentCallId: 'rc', subCallId: 's1', name: 'read', isError: false, content: text('r') } },
      toolResult(6, { callId: 'rc', content: text('done'), time: 1_300 }),
    ]
    const pDrive = driveTimeline(parentOnly, {}, true)
    assert.equal(pDrive.view.toolCalls, 1)
    assert.deepEqual(pDrive.view.toolTally, { read: 1 })
    assert.equal(pDrive.view.ptcRuns, 1)
    const pDay = Object.values(activityOf(parentOnly).days)[0]
    assert.equal(pDay?.toolCalls, 1)
    assert.equal(pDay?.tools?.read?.n, 1)

    const emptySub = [
      stepStart(1, { time: 1_000 }),
      toolCall(2, { callId: 'rc', name: 'run_code', time: 1_050 }),
      codeDispatchStart(3, { rootCallId: 'rc', subCallId: '', name: 'read', arguments: {}, time: 1_100 }),
      codeDispatch(4, { rootCallId: 'rc', subCallId: '', name: 'read', content: text('r'), time: 1_200 }),
      toolResult(5, { callId: 'rc', content: text('done'), time: 1_300 }),
    ]

    const protoInner = [
      stepStart(1, { time: 1_000 }),
      toolCall(2, { callId: 'rc', name: 'run_code', time: 1_050 }),
      codeDispatchStart(3, { rootCallId: 'rc', subCallId: 's1', name: '__proto__', arguments: {}, time: 1_100 }),
      codeDispatch(4, { rootCallId: 'rc', subCallId: 's1', name: '__proto__', content: text('r'), time: 1_200 }),
      toolResult(5, { callId: 'rc', content: text('done'), time: 1_300 }),
    ]

    const namelessInner = [
      stepStart(1, { time: 1_000 }),
      toolCall(2, { callId: 'rc', name: 'run_code', time: 1_050 }),
      codeDispatchStart(3, { rootCallId: 'rc', subCallId: 's1', name: 'read', arguments: {}, time: 1_100 }),
      { type: 'tool/ptc-dispatch', seq: 4, time: 1_200, data: { rootCallId: 'rc', subCallId: 's1', isError: false, content: [] } },
      toolResult(5, { callId: 'rc', content: text('done'), time: 1_300 }),
    ]

    const orphanUnstarted = [codeDispatch(1, { rootCallId: 'ghost', subCallId: 's1', name: 'read', content: text('r'), time: 5_000 })]
    const nativeBadNames = [
      stepStart(1, { time: 1_000 }),
      toolCall(2, { callId: 'p1', name: '__proto__', time: 1_050 }),
      toolResult(3, { callId: 'p1', content: text('x'), time: 1_100 }),
      toolCall(4, { callId: 'e1', name: '', time: 1_150 }),
      toolResult(5, { callId: 'e1', content: text('y'), time: 1_200 }),
    ]

    for (const [label, events] of [
      ['parentOnly', parentOnly],
      ['emptySub', emptySub],
      ['protoInner', protoInner],
      ['namelessInner', namelessInner],
      ['orphanUnstarted', orphanUnstarted],
      ['nativeBadNames', nativeBadNames],
    ] as const) {
      const drive = driveTimeline(events, {}, true)
      const act = activityOf(events)
      const actToolCalls = Object.values(act.days).reduce((sum, d) => sum + (d.toolCalls ?? 0), 0)
      const actNameSum = Object.values(act.days).reduce((sum, d) => sum + sumValues(Object.fromEntries(Object.entries(d.tools ?? {}).map(([k, v]) => [k, v.n]))), 0)
      const timingDaysCount = sumValues(Object.fromEntries(Object.entries(drive.view.timingDays ?? {}).map(([k, d]) => [k, d.toolCalls])))
      assert.equal(drive.view.toolCalls, sumValues(drive.view.toolTally), `${label} tally sum`)
      assert.equal(drive.view.toolCalls, drive.state.timing?.toolCalls ?? 0, `${label} timing.toolCalls`)
      assert.equal(drive.view.toolCalls, timingDaysCount, `${label} timingDays sum`)
      assert.equal(drive.view.toolCalls, actToolCalls, `${label} activity day.toolCalls`)
      assert.equal(drive.view.toolCalls, actNameSum, `${label} activity tools sum`)
      assert.equal(drive.view.ptcIncomplete, undefined, `${label} not incomplete`)
      assert.equal(drive.state.pendingCodeStarts, undefined, `${label} no stranded starts`)
      assert.equal(drive.state.pendingCodeRoots, undefined, `${label} no stranded roots`)
      assertCleanState(drive.state)
      assert.equal(drive.def.stateSchema.safeParse(structuredClone(drive.state)).success, true)
      assert.equal(drive.def.wire.viewSchema.safeParse(drive.view).success, true)
    }
  })

  test('a start present without its root map still books timing and consumes cleanly', () => {
    const seeded: TimelineState = { ...createTimelineState(), callNames: { rc1: { name: 'run_code', start: 100 } }, pendingCodeStarts: { s1: 100 } }
    const next = applyTimeline(seeded, codeDispatch(2, { rootCallId: 'rc1', subCallId: 's1', name: 'read', content: text('r'), time: 250 }), resolveBounds({ headOnly: true }))
    assert.equal(next.timing?.toolsMs, 150)
    assert.equal(next.timing?.toolCalls, 1)
    assert.equal(next.pendingCodeStarts, undefined)
    assert.equal(Object.hasOwn(next, 'pendingCodeRoots'), false)
    assertCleanState(next)
  })

  test('overview window KPI and lifetime tool tally agree with session tool total and per-name sum', () => {
    const base = new Date(2026, 11, 20, 10, 0, 0).getTime()
    const events: TimelineEvent[] = [stepStart(1, { time: base })]
    events.push(toolCall(2, { callId: 'n1', name: 'bash', arguments: '{"command":"ls"}', time: base + 100 }))
    events.push(toolResult(3, { callId: 'n1', content: text('ok'), time: base + 200 }))
    events.push(toolCall(4, { callId: 'rc1', name: 'run_code', arguments: '{"code":"x"}', time: base + 300 }))
    const inner: [string, number][] = [
      ['glob', 9],
      ['read', 51],
      ['grep', 36],
      ['fl_bash', 2],
    ]
    const seqBox = { seq: 5 }
    let sub = 0
    for (const [name, n] of inner) {
      for (let i = 0; i < n; i++) {
        sub++
        pair(events, seqBox, 'rc1', `rc1:ptc:${sub}`, name, base + 1_000 + sub * 100, base + 1_020 + sub * 100)
      }
    }
    events.push(toolResult(seqBox.seq++, { callId: 'rc1', content: text('done'), time: base + 20_000 }), stepEnd(seqBox.seq++, { time: base + 21_000 }))

    const drive = driveTimeline(events, {}, true)
    const activity = activityOf(events)
    const row = { activity, family: [{ timeline: drive.view }], archived: false } as unknown as HostRow
    const cost = { complete: () => true, usd: () => null } as unknown as CostSource
    const summary = summaryOf([row], [row], { window: { start: 0, end: null }, day: null, coverage: 'all', group: null, query: '', pick: null }, cost, {} as never, base + 30_000)
    const tally = tallyStatsOf([row], 'tools')

    assert.equal(drive.view.toolCalls, 99)
    assert.equal(sumValues(drive.view.toolTally), 99)
    assert.deepEqual(drive.view.toolTally, { bash: 1, glob: 9, read: 51, grep: 36, fl_bash: 2 })
    assert.equal(summary.windowTiming.toolCalls, 99)
    assert.equal(
      tally.reduce((sum, s) => sum + s.n, 0),
      99,
    )
    assert.equal(
      tally.find(s => s.name === 'run_code'),
      undefined,
    )
    assert.equal(activity.days[Object.keys(activity.days)[0]]?.toolCalls, 99)
  })
})
