import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {resolveBounds} from '../../src/host/config'
import {applyTimeline, type TimelineEvent} from '../../src/host/fold'
import {createTimelineState, slimSurfaceNode, stateBytesOf, TALLY_NAME_CHARS_MAX, TALLY_NAMES_MAX, type TimelineState} from '../../src/host/foldState'
import {attachSubTalliesForResult, noteSubToolSettle, type PendingSubTally} from '../../src/host/foldSubTools'
import {buildTimelineView} from '../../src/host/foldWire'
import {TIMELINE_STATE_VERSION} from '../../src/host/timeline'
import type {SurfaceNode} from '../../src/shared/types'
import {codeDispatch, codeDispatchStart, stepEnd, stepStart, toolCall, toolResult} from './helpers/events'
import {timelineDef} from './helpers/projection'

const text = (t: string): {type: 'text'; text: string}[] => [{type: 'text', text: t}]
const FULL = resolveBounds({})
const HEAD = {...FULL, headOnly: true}

function drive(events: readonly TimelineEvent[], bounds = FULL): TimelineState {
  let s = createTimelineState()
  for (const e of events) s = applyTimeline(s, e, bounds)
  return s
}

describe('fold subTools summaries for PTC rows', () => {
  test('interleaved roots attach isolated bounded subTools summaries and pass state and view schemas', () => {
    const events: TimelineEvent[] = [stepStart(1, {time: 100})]
    let seq = 2
    events.push(toolCall(seq++, {callId: 'rA', name: 'run_code', arguments: '{"code":"a"}'}))
    events.push(toolCall(seq++, {callId: 'rB', name: 'run_code', arguments: '{"code":"b"}'}))
    const namesA = ['zeta', 'alpha', 'beta', ...Array.from({length: 12}, (_, i) => `tool${String(i).padStart(2, '0')}`)]
    for (const n of namesA) {
      const sub = `rA:${n}`
      events.push(codeDispatchStart(seq++, {rootCallId: 'rA', subCallId: sub, name: n, arguments: {}, time: seq}))
      events.push(codeDispatch(seq++, {rootCallId: 'rA', subCallId: sub, name: n, arguments: {}, content: text('ok'), isError: n === 'alpha'}))
    }
    events.push(codeDispatch(seq++, {rootCallId: 'rA', subCallId: 'rA:extra:1', name: 'read', arguments: {}, content: text('ok')}))
    events.push(codeDispatch(seq++, {rootCallId: 'rA', subCallId: 'rA:extra:2', name: 'read', arguments: {}, content: text('ok')}))
    events.push(codeDispatch(seq++, {rootCallId: 'rA', subCallId: 'rA:extra:3', name: 'read', arguments: {}, content: text('ok')}))
    events.push(codeDispatch(seq++, {rootCallId: 'rB', subCallId: 'rB:1', name: 'pwsh', arguments: {}, content: text('ok')}))
    const mid = drive(events)
    assert.equal(Object.keys(mid.pendingSubTallies ?? {}).length, 2, 'both roots pending before results')
    const def = timelineDef()
    assert.doesNotThrow(() => def.stateSchema.parse(mid), 'mid-run state with pendingSubTallies parses in stateSchema')
    assert.equal(TIMELINE_STATE_VERSION, 57)

    events.push(toolResult(seq++, {callId: 'rA', content: text('outA')}))
    events.push(toolResult(seq++, {callId: 'rB', content: text('outB')}))
    events.push(stepEnd(seq, {time: 900}))
    const full = drive(events)
    assert.equal(full.pendingSubTallies, undefined, 'pendingSubTallies removed once consumed')
    assert.deepEqual(JSON.parse(JSON.stringify(full)), full, 'state JSON roundtrip clean')
    assert.doesNotThrow(() => def.stateSchema.parse(full))
    const view = buildTimelineView(full, FULL)
    assert.doesNotThrow(() => def.wire.viewSchema.parse(view))
    const rowA = full.surface.find(n => n.subTotal !== undefined && n.subTotal > 1)!
    const rowB = full.surface.find(n => n.subTotal === 1)!
    assert.ok(rowA !== undefined && rowB !== undefined)
    assert.equal(rowA.subTotal, namesA.length + 3, 'total counts all inner settles despite 12-item display cap')
    assert.equal(rowA.subTools?.length, 12, 'items capped at 12 distinct names')
    assert.equal(rowA.subNames?.length, 16, 'subNames retains all 16 distinct inner names beyond top 12 display items')
    assert.ok(
      rowA.subNames.some(n => !rowA.subTools!.some(t => t.name === n)),
      'at least one subNames entry is outside subTools',
    )
    assert.equal(rowA.subErr, 1)
    assert.deepEqual(rowA.subTools?.[0], {name: 'read', count: 3}, 'most frequent inner tool first')
    assert.equal(rowB.subTotal, 1)
    assert.deepEqual(rowB.subTools, [{name: 'pwsh', count: 1}])
    assert.deepEqual(rowB.subNames, ['pwsh'])
    assert.equal('subErr' in rowB, false, 'zero inner errors omit subErr')
    assert.equal('subTools' in slimSurfaceNode(rowA), false, 'slimSurfaceNode drops subTools for head state')
  })

  test('ties sort by name ascending and headOnly fold never accumulates subTools or pendingSubTallies', () => {
    const events: TimelineEvent[] = [
      stepStart(1),
      toolCall(2, {callId: 'rc', name: 'run_code'}),
      codeDispatchStart(3, {rootCallId: 'rc', subCallId: 's1', name: 'beta'}),
      codeDispatch(4, {rootCallId: 'rc', subCallId: 's1', name: 'beta', arguments: {}, content: text('b')}),
      codeDispatchStart(5, {rootCallId: 'rc', subCallId: 's2', name: 'alpha'}),
      codeDispatch(6, {rootCallId: 'rc', subCallId: 's2', name: 'alpha', arguments: {}, content: text('a')}),
      toolResult(7, {callId: 'rc', content: text('done')}),
    ]
    const full = drive(events)
    const row = full.surface.find(n => n.cat === 'tool')!
    assert.deepEqual(
      row.subTools,
      [
        {name: 'alpha', count: 1},
        {name: 'beta', count: 1},
      ],
      'equal counts tie-break by name ascending',
    )
    const head = drive(events, HEAD)
    assert.equal(head.pendingSubTallies, undefined, 'headOnly never creates pendingSubTallies')
    assert.ok(head.surface.every(n => n.subTools === undefined && n.subTotal === undefined && n.subErr === undefined))
  })

  test('pruner replace (with and without prune record) and shadow archive preserve subTools summaries', () => {
    const events: TimelineEvent[] = [
      stepStart(1),
      toolCall(2, {callId: 'pr1', name: 'run_code'}),
      codeDispatch(3, {rootCallId: 'pr1', subCallId: 'pr1:1', name: 'edit', arguments: {}, isError: true, content: text('err')}),
      toolResult(4, {callId: 'pr1', content: text('big inner output')}),
      {type: 'compaction/prune', seq: 5, time: 500, data: {shadowedRange: {start: 4, end: 4}, shadowedSeqs: [4], shadowedTokenCount: 20}},
      {...toolResult(6, {callId: 'pr1', content: text('short')}), surfaceOp: {op: 'replace', startSeq: 4, endSeq: 4}, sourceEventSeqs: [4]} as TimelineEvent,
      toolCall(7, {callId: 'pr2', name: 'run_code'}),
      codeDispatch(8, {rootCallId: 'pr2', subCallId: 'pr2:1', name: 'read', arguments: {}, isError: false, content: text('ok')}),
      toolResult(9, {callId: 'pr2', content: text('second')}),
      {...toolResult(10, {callId: 'pr2', content: text('short2')}), surfaceOp: {op: 'replace', startSeq: 9, endSeq: 9}, sourceEventSeqs: [9]} as TimelineEvent,
      toolCall(11, {callId: 'plain', name: 'bash'}),
      toolResult(12, {callId: 'plain', content: text('plain2')}),
      {...toolResult(13, {callId: 'plain', content: text('plain3')}), surfaceOp: {op: 'replace', startSeq: 12, endSeq: 12}, sourceEventSeqs: [12]} as TimelineEvent,
      {type: 'compaction/summary', seq: 20, time: 2000, data: {compactionId: 'cp1', shadowedSeqs: [6, 10, 13], shadowedTokenCount: 10}, surfaceOp: {op: 'replace', startSeq: 6, endSeq: 13}},
      {
        type: 'user/message',
        seq: 21,
        time: 2001,
        data: {id: 'u1', role: 'user', source: {kind: 'plugin', plugin: 'dsh-compaction', form: 'compact-checkpoint', compactionId: 'cp1'}, content: [{type: 'text', text: 'summary'}]},
        surfaceOp: {op: 'replace', startSeq: 6, endSeq: 13},
      },
    ]
    const st = drive(events)
    const a1 = st.archived.find(n => n.seq === 6)
    const a2 = st.archived.find(n => n.seq === 10)
    const aPlain = st.archived.find(n => n.seq === 13)
    assert.ok(a1 !== undefined && a2 !== undefined && aPlain !== undefined, 'replaced nodes archived on compaction summary')
    assert.equal(a1.subTotal, 1)
    assert.equal(a1.subErr, 1)
    assert.deepEqual(a1.subTools, [{name: 'edit', count: 1}])
    assert.deepEqual(a1.subNames, ['edit'])
    assert.equal(a2.subTotal, 1, 'bare op-replace without prune record inherited subTotal')
    assert.deepEqual(a2.subTools, [{name: 'read', count: 1}])
    assert.deepEqual(a2.subNames, ['read'])
    assert.equal('subErr' in a2, false, 'inherited prior without subErr omits subErr')
    assert.equal(aPlain.subTotal, undefined, 'non-PTC replaced node stays plain')
  })

  test('unit guards on noteSubToolSettle and attachSubTalliesForResult cover hostile keys, caps and null paths', () => {
    const st = createTimelineState()
    noteSubToolSettle(st, '__proto__', 'read', false)
    assert.equal(st.pendingSubTallies, undefined)
    noteSubToolSettle(st, 'constructor', 'x'.repeat(TALLY_NAME_CHARS_MAX + 20), true)
    const bag: Record<string, PendingSubTally> = st.pendingSubTallies ?? {}
    const cRec = bag['constructor']
    assert.ok(cRec !== undefined)
    assert.equal(cRec.items[0].name.length, TALLY_NAME_CHARS_MAX)

    for (let i = 0; i < 260; i++) noteSubToolSettle(st, `root${String(i)}`, 'read', i % 2 === 0)
    assert.equal(Object.keys(st.pendingSubTallies ?? {}).length, 256, 'root cap keeps at most 256 pending roots')
    assert.equal(Object.hasOwn(st.pendingSubTallies ?? {}, 'root0'), false, 'oldest root evicted')
    noteSubToolSettle(st, 'root10', 'grep', false)
    assert.equal(Object.keys(st.pendingSubTallies ?? {}).length, 256, 'updating existing root does not grow root map')
    const namesCap = createTimelineState()
    for (let i = 0; i < TALLY_NAMES_MAX + 3; i++) noteSubToolSettle(namesCap, 'nc', `n${String(i)}`, false)
    const nc = Object.values(namesCap.pendingSubTallies ?? {})[0]
    assert.equal(nc.names.length, TALLY_NAMES_MAX, 'distinct names list capped at TALLY_NAMES_MAX')

    const direct = {seq: 100, cat: 'tool', tokens: 5} as SurfaceNode
    attachSubTalliesForResult(st, direct, 'constructor', null, true)
    assert.equal(direct.subTotal, undefined, 'headOnly early return leaves node untouched')
    attachSubTalliesForResult(st, direct, '__proto__', null, false)
    assert.equal(direct.subTotal, undefined, '__proto__ srcId ignored')
    attachSubTalliesForResult(st, direct, undefined, null, false)
    assert.equal(direct.subTotal, undefined, 'undefined srcId ignored with null op')
    attachSubTalliesForResult(st, direct, 'root10', null, false)
    assert.ok(direct.subTotal !== undefined && direct.subTools !== undefined)

    const st2 = createTimelineState()
    st2.surface.push({seq: 5, cat: 'tool', tokens: 10, subTotal: 4})
    st2.surface.push({seq: 6, cat: 'tool', tokens: 10})
    st2.surface.push({seq: 50, cat: 'tool', tokens: 10, subTotal: 99})
    const inherited: SurfaceNode = {seq: 7, cat: 'tool', tokens: 3}
    attachSubTalliesForResult(st2, inherited, undefined, {start: 5, end: 6}, false)
    assert.equal(inherited.subTotal, 4)
    assert.deepEqual(inherited.subTools, [])
    assert.equal(inherited.subNames, undefined, 'prior without subNames leaves subNames unset')
    const st2b = createTimelineState()
    st2b.surface.push({seq: 2, cat: 'tool', tokens: 5, subTotal: 2, subTools: [{name: 'a', count: 2}], subNames: ['a']})
    const inheritedNames: SurfaceNode = {seq: 3, cat: 'tool', tokens: 3}
    attachSubTalliesForResult(st2b, inheritedNames, undefined, {start: 1, end: 3}, false)
    assert.deepEqual(inheritedNames.subNames, ['a'], 'prior with subNames inherits names copy')
    assert.equal('subErr' in inheritedNames, false)
    const noPrior: SurfaceNode = {seq: 8, cat: 'tool', tokens: 3}
    attachSubTalliesForResult(st2, noPrior, undefined, {start: 20, end: 21}, false)
    assert.equal(noPrior.subTotal, undefined)
    const nullOp: SurfaceNode = {seq: 9, cat: 'tool', tokens: 3}
    attachSubTalliesForResult(st2, nullOp, undefined, null, false)
    assert.equal(nullOp.subTotal, undefined, 'op null with no pending leaves node untouched')
  })

  test('stateBytesOf accounts subTools and overlapping roots clean independently to deletion', () => {
    const plain = createTimelineState()
    plain.surface.push({seq: 1, cat: 'tool', tokens: 10})
    const withSub = createTimelineState()
    withSub.surface.push({
      seq: 1,
      cat: 'tool',
      tokens: 10,
      subTools: [
        {name: 'read', count: 2},
        {name: 'pwsh', count: 1},
      ],
      subTotal: 3,
      subNames: ['read', 'pwsh'],
    })
    assert.ok(stateBytesOf(withSub) > stateBytesOf(plain))
    const pendingState = createTimelineState()
    noteSubToolSettle(pendingState, 'pk', 'read', false)
    assert.ok(stateBytesOf(pendingState) > stateBytesOf(createTimelineState()), 'pendingSubTallies bytes included in stateBytesOf')

    const s = createTimelineState()
    noteSubToolSettle(s, 'r1', 'read', false)
    noteSubToolSettle(s, 'r2', 'grep', true)
    const n1: SurfaceNode = {seq: 10, cat: 'tool', tokens: 10}
    attachSubTalliesForResult(s, n1, 'r1', null, false)
    assert.equal(n1.subTotal, 1)
    assert.ok(s.pendingSubTallies !== undefined && Object.hasOwn(s.pendingSubTallies, 'r2'))
    const n2: SurfaceNode = {seq: 11, cat: 'tool', tokens: 10}
    attachSubTalliesForResult(s, n2, 'r2', null, false)
    assert.equal(n2.subErr, 1)
    assert.equal('pendingSubTallies' in s, false, 'last pending tally deletion removes key from draft')
  })
})
