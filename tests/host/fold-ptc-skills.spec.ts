import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {resolveBounds} from '../../src/host/config'
import {applyTimeline, type TimelineEvent} from '../../src/host/fold'
import {
  attachPtcSkillsForResult,
  MIN_INST_MATCH_CHARS,
  notePtcSkillDispatch,
  PENDING_INST_CHARS_MAX,
  PENDING_PTC_SKILL_ROOTS_MAX,
  PENDING_PTC_SKILLS_PER_ROOT_MAX,
  PTC_SKILL_TEXT_CHARS_MAX,
} from '../../src/host/foldPtcSkills'
import {createTimelineState, slimSurfaceNode, stateBytesOf, surfaceWindowOf, TALLY_NAME_CHARS_MAX, type PendingPtcSkill, type TimelineState} from '../../src/host/foldState'
import {buildTimelineView} from '../../src/host/foldWire'
import {estimateTextTokens} from '../../src/shared/estimate'
import type {SurfaceNode} from '../../src/shared/types'
import {skillContentBlock} from '../skillFixtures'
import {codeDispatch, stepEnd, stepStart, toolCall, toolResult} from './helpers/events'
import {timelineDef} from './helpers/projection'

const text = (t: string): {type: 'text'; text: string}[] => [{type: 'text', text: t}]
const FULL = resolveBounds({})
const HEAD = {...FULL, headOnly: true}

function drive(events: readonly TimelineEvent[], bounds = FULL): TimelineState {
  let s = createTimelineState()
  for (const e of events) s = applyTimeline(s, e, bounds)
  return s
}

function pendingListOf(st: TimelineState, root: string): PendingPtcSkill[] {
  const map: Record<string, PendingPtcSkill[]> = st.pendingPtcSkills ?? {}
  const entry = Object.entries(map).find(([key]) => key === root)
  if (entry === undefined) throw new Error(`missing pending root ${root}`)
  return entry[1]
}

function firstItemOf(list: PendingPtcSkill[]): PendingPtcSkill {
  const first = list[0]
  if (first === undefined) throw new Error('expected non-empty pending list')
  return first
}

describe('fold PTC-loaded skills on outer tool results', () => {
  test('inspect(s) full envelope attaches exact text and block tokens without altering surface cat or sums', () => {
    const body = '# Code Review\n\nStandards and spec instructions body.'
    const block = skillContentBlock('code-review', body)
    const events: TimelineEvent[] = [
      stepStart(1),
      toolCall(2, {callId: 'rc1', name: 'run_code', arguments: '{"code":"skill"}'}),
      codeDispatch(3, {rootCallId: 'rc1', subCallId: 'rc1:ptc:1', name: 'skill', arguments: {name: 'code-review'}, content: text(block), time: 1003}),
      codeDispatch(4, {rootCallId: 'rc1', subCallId: 'rc1:ptc:2', name: 'bash', arguments: {command: 'git diff'}, content: text('diff'), time: 1004}),
      toolResult(5, {callId: 'rc1', content: text(`prefix\n${block}\ntrailer`), time: 1010}),
      stepEnd(6),
    ]
    const mid = drive(events.slice(0, 4))
    assert.ok(mid.pendingPtcSkills !== undefined && Object.hasOwn(mid.pendingPtcSkills, 'rc1'))
    const def = timelineDef()
    assert.doesNotThrow(() => def.stateSchema.parse(mid))

    const full = drive(events)
    assert.equal(full.pendingPtcSkills, undefined)
    const node = full.surface.find(n => n.seq === 5)!
    assert.equal(node.cat, 'tool')
    assert.equal(node.tool, 'run_code')
    assert.equal(node.skill, undefined)
    assert.deepEqual(node.ptcSkills, [{name: 'code-review', seq: 3, tokens: estimateTextTokens(block), text: block}])
    assert.equal(full.sums.skill, 0)
    assert.equal(full.sums.tool, node.tokens)
    assert.deepEqual(JSON.parse(JSON.stringify(full)), full)
    assert.doesNotThrow(() => def.stateSchema.parse(full))
    assert.doesNotThrow(() => def.wire.viewSchema.parse(buildTimelineView(full, FULL)))
  })

  test('inspect(s.content) full bare instructions attaches instructions text with partial omitted', () => {
    const body =
      'Full bare instructions body emitted via inspect(s.content). Follow the standards and spec review process carefully, run both review axes in parallel, and report findings with file and line evidence plus concrete reproduction steps for every finding.'
    const block = skillContentBlock('tdd', body)
    const node = drive([
      toolCall(1, {callId: 'rc', name: 'run_code'}),
      codeDispatch(2, {rootCallId: 'rc', subCallId: 's', name: 'skill', arguments: {name: 'tdd'}, content: text(block)}),
      toolResult(3, {callId: 'rc', content: text(`${body}\nextra bash output`)}),
    ]).surface[0]
    assert.deepEqual(node.ptcSkills, [{name: 'tdd', seq: 2, tokens: estimateTextTokens(body), text: body}])
    const tddRef = node.ptcSkills?.[0]
    assert.ok(tddRef !== undefined)
    assert.equal(Object.hasOwn(tddRef, 'partial'), false)
  })

  test('partial prefix and mid slices record exact matched span text, tokens and partial flag rather than full skill', () => {
    const body = Array.from({length: 400}, (_, i) => `Line ${String(i)} of skill instructions with distinct content ${String(i * 7)}.`).join('\n')
    const prefixSlice = body.slice(0, 6000)
    const midSlice = body.slice(9000, 15000)
    assert.ok(prefixSlice.length === 6000 && midSlice.length === 6000 && body.length > 20000)
    const p1 = drive([
      toolCall(1, {callId: 'r1', name: 'run_code'}),
      codeDispatch(2, {rootCallId: 'r1', subCallId: 's1', name: 'skill', arguments: {name: 'ui-ux-pro-max'}, content: text(skillContentBlock('ui-ux-pro-max', body))}),
      toolResult(3, {callId: 'r1', content: text(`=== UI UX ===\n${prefixSlice}\n`)}),
    ]).surface[0]
    assert.deepEqual(p1.ptcSkills, [{name: 'ui-ux-pro-max', seq: 2, tokens: estimateTextTokens(prefixSlice), text: prefixSlice, partial: true}])

    const p2 = drive([
      toolCall(1, {callId: 'r2', name: 'run_code'}),
      codeDispatch(2, {rootCallId: 'r2', subCallId: 's1', name: 'skill', arguments: {name: 'design'}, content: text(skillContentBlock('design', body))}),
      toolResult(3, {callId: 'r2', content: text(`intro\n${midSlice}\noutro`)}),
    ]).surface[0]
    assert.deepEqual(p2.ptcSkills, [{name: 'design', seq: 2, tokens: estimateTextTokens(midSlice), text: midSlice, partial: true}])
  })

  test('skills omitted from model output, failed calls, non-envelope content and short unanchored text are excluded while tiny envelopes match', () => {
    const aBlock = skillContentBlock('alpha-skill', 'ALPHA-INSTRUCTIONS-CONTENT-SPAN-UNIQUE')
    const tinyBlock = skillContentBlock('tiny-skill', 'OK')
    const shortInst = 'UNIQUE-BODY'
    const events: TimelineEvent[] = [
      toolCall(1, {callId: 'rA', name: 'run_code'}),
      toolCall(2, {callId: 'rB', name: 'run_code'}),
      codeDispatch(3, {rootCallId: 'rA', subCallId: 'a1', name: 'skill', arguments: {name: 'alpha-skill'}, content: text(aBlock)}),
      codeDispatch(4, {rootCallId: 'rA', subCallId: 'a2', name: 'skill', arguments: {name: 'err-skill'}, isError: true, content: text(skillContentBlock('err-skill', 'ERR-BODY'))}),
      codeDispatch(5, {rootCallId: 'rA', subCallId: 'a3', name: 'skill', arguments: {name: 'fake-skill'}, content: text('plain non-envelope output OK')}),
      codeDispatch(6, {rootCallId: 'rA', subCallId: 'a4', name: 'skill', arguments: {name: 'tiny-skill'}, content: text(tinyBlock)}),
      codeDispatch(7, {rootCallId: 'rA', subCallId: 'a5', name: 'skill', arguments: {name: 'short-skill'}, content: text(skillContentBlock('short-skill', shortInst))}),
      codeDispatch(8, {rootCallId: 'rB', subCallId: 'b1', name: 'skill', arguments: {name: 'beta-skill'}, content: text(skillContentBlock('beta-skill', 'BETA-INSTRUCTIONS'))}),
      toolResult(9, {callId: 'rA', content: text(`HTTP 200 OK\nUNIQUE-BODY mentioned briefly, and here is the tiny skill:\n${tinyBlock}`)}),
    ]
    const mid = drive(events.slice(0, events.length - 1))
    const pendingA = mid.pendingPtcSkills?.rA ?? []
    assert.deepEqual(
      pendingA.map(e => e.name),
      ['alpha-skill', 'tiny-skill', 'short-skill'],
      'non-envelope and failed dispatches excluded at buffer stage',
    )

    const withAResult = drive(events)
    const a = withAResult.surface.find(n => n.seq === 9)!
    assert.deepEqual(
      a.ptcSkills,
      [{name: 'tiny-skill', seq: 6, tokens: estimateTextTokens(tinyBlock), text: tinyBlock}],
      'short instructions never match bare text even if substring appears, tiny skill matches via full envelope',
    )
    assert.deepEqual(Object.keys(withAResult.pendingPtcSkills ?? {}), ['rB'], 'consuming rA keeps unrelated pending root rB intact')

    const unused = drive([
      toolCall(1, {callId: 'u1', name: 'run_code'}),
      codeDispatch(2, {rootCallId: 'u1', subCallId: 'u1:1', name: 'skill', arguments: {name: 'alpha-skill'}, content: text(aBlock)}),
      toolResult(3, {callId: 'u1', content: text('used internally without printing skill body')}),
    ])
    assert.equal(unused.surface[0].ptcSkills, undefined)
  })

  test('legacy plugin:tool/code-dispatch canonical event also attaches ptcSkills on full fold', () => {
    const body =
      'Legacy instructions body for legacy review across files. Inspect every diff hunk against documented standards, cite exact file paths and line numbers, and avoid speculative findings without concrete evidence from the codebase or tests.'
    const node = drive([
      toolCall(1, {callId: 'old1', name: 'run_code'}),
      {
        type: 'plugin:tool/code-dispatch',
        seq: 2,
        time: 500,
        data: {
          rootCallId: 'old1',
          parentCallId: 'old1',
          subCallId: 'old1:code:0',
          name: 'skill',
          arguments: {name: 'legacy-skill'},
          isError: false,
          content: text(skillContentBlock('legacy-skill', body)),
        },
      },
      toolResult(3, {callId: 'old1', content: text(`header ${body} footer`)}),
    ]).surface[0]
    assert.deepEqual(node.ptcSkills, [{name: 'legacy-skill', seq: 2, tokens: estimateTextTokens(body), text: body}])
  })

  test('headOnly fold and slimSurfaceNode never carry ptcSkills or pendingPtcSkills', () => {
    const block = skillContentBlock('head-skill', 'HEAD-INSTRUCTIONS')
    const head = drive(
      [
        toolCall(1, {callId: 'h1', name: 'run_code'}),
        codeDispatch(2, {rootCallId: 'h1', subCallId: 'h1:1', name: 'skill', arguments: {name: 'head-skill'}, content: text(block)}),
        toolResult(3, {callId: 'h1', content: text('HEAD-INSTRUCTIONS')}),
      ],
      HEAD,
    )
    assert.equal(head.pendingPtcSkills, undefined)
    assert.equal(head.surface[0].ptcSkills, undefined)
    assert.equal('ptcSkills' in slimSurfaceNode({seq: 1, cat: 'tool', tokens: 5, ptcSkills: [{name: 'x', seq: 2, tokens: 3, text: 'x'}]}), false)
  })

  test('pruner replace drops pruned ptcSkills from current surface and compaction archives retain ptcSkills snapshot', () => {
    const block = skillContentBlock('keep-skill', 'KEEP-BODY-CONTENT')
    const events: TimelineEvent[] = [
      toolCall(1, {callId: 'p1', name: 'run_code'}),
      codeDispatch(2, {rootCallId: 'p1', subCallId: 'p1:1', name: 'skill', arguments: {name: 'keep-skill'}, content: text(block)}),
      toolResult(3, {callId: 'p1', content: text(block)}),
      {type: 'compaction/prune', seq: 4, time: 600, data: {shadowedRange: {start: 3, end: 3}, shadowedSeqs: [3], shadowedTokenCount: 10}},
      {...toolResult(5, {callId: 'p1', content: text('pruned summary')}), surfaceOp: {op: 'replace', startSeq: 3, endSeq: 3}, sourceEventSeqs: [3]} as TimelineEvent,
      toolCall(6, {callId: 'p2', name: 'run_code'}),
      codeDispatch(7, {rootCallId: 'p2', subCallId: 'p2:1', name: 'skill', arguments: {name: 'keep-skill'}, content: text(block)}),
      toolResult(8, {callId: 'p2', content: text(block)}),
      {type: 'compaction/summary', seq: 20, time: 2000, data: {compactionId: 'cp1', shadowedSeqs: [8], shadowedTokenCount: 10}},
      {
        type: 'user/message',
        seq: 21,
        time: 2001,
        data: {id: 'u1', role: 'user', source: {kind: 'plugin', plugin: 'dsh-compaction', form: 'compact-checkpoint', compactionId: 'cp1'}, content: [{type: 'text', text: 'summary'}]},
        surfaceOp: {op: 'replace', startSeq: 8, endSeq: 8},
      },
    ]
    const st = drive(events)
    assert.equal(st.surface.find(n => n.seq === 5)?.ptcSkills, undefined)
    const archived = st.archived.find(n => n.seq === 8)
    assert.deepEqual(
      archived?.ptcSkills?.map(s => s.name),
      ['keep-skill'],
    )
    assert.equal(
      st.surface.some(n => n.seq === 8),
      false,
    )
  })

  test('surfaceWindowOf pins PTC skill carriers like native skill/inject nodes with consistent floor and droppedNodes', () => {
    const st = createTimelineState()
    st.surface = [
      {seq: 1, cat: 'tool', tokens: 10},
      {seq: 2, cat: 'tool', tokens: 10, ptcSkills: [{name: 's', seq: 1, tokens: 5, text: 'body'}]},
      {seq: 3, cat: 'tool', tokens: 10},
      {seq: 4, cat: 'tool', tokens: 10},
      {seq: 5, cat: 'skill', skill: 'native', tokens: 10},
      {seq: 6, cat: 'user', tokens: 10},
    ]
    const win = surfaceWindowOf(st, 2, 10)
    assert.deepEqual(
      win.nodes.map(n => n.seq),
      [2, 5, 6],
    )
    assert.equal(win.droppedNodes, 3)
    assert.equal(win.surfaceFloor, 4)
  })

  test('unit guards, caps, clamps and byte accounting cover boundary branches deterministically', () => {
    assert.ok(MIN_INST_MATCH_CHARS >= 100)
    const st = createTimelineState()
    notePtcSkillDispatch(st, '__proto__', 's', 1, 'a', text(skillContentBlock('a', 'body')))
    notePtcSkillDispatch(st, 'r', '__proto__', 1, 'a', text(skillContentBlock('a', 'body')))
    notePtcSkillDispatch(st, 'r', 's', 1, '', text(skillContentBlock('a', 'body')))
    notePtcSkillDispatch(st, 'r', 's', 1, 'a', [])
    notePtcSkillDispatch(st, 'r', 's', 1, 'a', 'not-array')
    notePtcSkillDispatch(st, 'r', 's', 1, 'a', text('<skill_content name="x">no instructions tags'))
    notePtcSkillDispatch(st, 'huge-block', 's', 1, 'huge', text(skillContentBlock('huge', 'B'.repeat(PTC_SKILL_TEXT_CHARS_MAX + 100))))
    assert.deepEqual(Object.keys(st.pendingPtcSkills ?? {}), ['huge-block'])
    assert.equal(firstItemOf(pendingListOf(st, 'huge-block')).block, '')
    delete st.pendingPtcSkills

    notePtcSkillDispatch(st, 'constructor', 'sub-c', Number.NaN, 'x'.repeat(TALLY_NAME_CHARS_MAX + 10), text(skillContentBlock('c', 'valid body without other spans')))
    const cList = pendingListOf(st, 'constructor')
    assert.equal(cList.length, 1)
    const cFirst = firstItemOf(cList)
    assert.equal(cFirst.name.length, TALLY_NAME_CHARS_MAX)
    assert.equal(cFirst.seq, 0)
    assert.equal(cFirst.block.length > 0, true)

    const hugeBodyBlock = skillContentBlock('huge', 'B'.repeat(PTC_SKILL_TEXT_CHARS_MAX + 100))
    notePtcSkillDispatch(st, 'huge-root', 'hs', 7, 'huge', text(hugeBodyBlock))
    notePtcSkillDispatch(st, 'huge-root', 'hs', 8, 'huge', text(hugeBodyBlock))
    const hugeList = pendingListOf(st, 'huge-root')
    assert.equal(hugeList.length, 1, 'same subCallId replaces prior pending entry')
    assert.equal(firstItemOf(hugeList).block, '', 'blocks larger than text cap store empty block probe')
    const headOnlyNode: SurfaceNode = {seq: 1, cat: 'tool', tokens: 1}
    attachPtcSkillsForResult(st, headOnlyNode, 'huge-root', true, text(''))
    const hugeNode: SurfaceNode = {seq: 2, cat: 'tool', tokens: 1}
    const instBody = 'B'.repeat(PTC_SKILL_TEXT_CHARS_MAX + 100)
    attachPtcSkillsForResult(st, hugeNode, 'huge-root', false, text(instBody))
    assert.equal(hugeNode.ptcSkills?.[0].partial, true)
    assert.equal(hugeNode.ptcSkills?.[0].text.length, PTC_SKILL_TEXT_CHARS_MAX)
    assert.equal(hugeNode.ptcSkills?.[0].tokens, estimateTextTokens(hugeNode.ptcSkills?.[0].text ?? ''))

    const instCapState = createTimelineState()
    const giantInst = 'G'.repeat(PENDING_INST_CHARS_MAX + 500)
    notePtcSkillDispatch(instCapState, 'g', 'gs', 3, 'giant', text(skillContentBlock('giant', giantInst)))
    const gEntry = firstItemOf(pendingListOf(instCapState, 'g'))
    assert.equal(gEntry.inst.length, PENDING_INST_CHARS_MAX)
    assert.equal(gEntry.instFullLen, giantInst.length)
    const gNode: SurfaceNode = {seq: 5, cat: 'tool', tokens: 1}
    attachPtcSkillsForResult(instCapState, gNode, 'g', false, text(giantInst.slice(0, PENDING_INST_CHARS_MAX)))
    assert.equal(gNode.ptcSkills?.[0].partial, true, 'matched retained inst still partial when source instructions longer')

    const capState = createTimelineState()
    for (let i = 0; i < PENDING_PTC_SKILLS_PER_ROOT_MAX + 10; i++)
      notePtcSkillDispatch(capState, 'many', `sub-${String(i)}`, i + 1, `s${String(i)}`, text(skillContentBlock(`s${String(i)}`, `body-${String(i)}`)))
    assert.equal(capState.pendingPtcSkills?.many?.length, PENDING_PTC_SKILLS_PER_ROOT_MAX)
    const manyFirst = capState.pendingPtcSkills?.many?.[0]
    assert.ok(manyFirst !== undefined)
    assert.equal(manyFirst.sub, 'sub-10')
    for (let r = 0; r < PENDING_PTC_SKILL_ROOTS_MAX + 5; r++) notePtcSkillDispatch(capState, `root-${String(r)}`, 'sub', r + 1, 's', text(skillContentBlock('s', 'body')))
    assert.equal(Object.keys(capState.pendingPtcSkills ?? {}).length, PENDING_PTC_SKILL_ROOTS_MAX)
    assert.equal(Object.hasOwn(capState.pendingPtcSkills ?? {}, 'root-0'), false)
    notePtcSkillDispatch(capState, 'root-10', 'new-sub', 99, 's', text(skillContentBlock('s', 'body')))
    assert.equal(Object.keys(capState.pendingPtcSkills ?? {}).length, PENDING_PTC_SKILL_ROOTS_MAX, 'existing root update at cap does not evict')

    const shortInstState = createTimelineState()
    notePtcSkillDispatch(shortInstState, 'si', 's1', 1, 'si', text(skillContentBlock('si', 'short')))
    const siNode: SurfaceNode = {seq: 1, cat: 'tool', tokens: 1}
    attachPtcSkillsForResult(shortInstState, siNode, 'si', false, text('short'))
    assert.equal(siNode.ptcSkills, undefined)

    const partialSpanState = createTimelineState()
    notePtcSkillDispatch(partialSpanState, 'ps', 'p1', 2, 'ps', text(skillContentBlock('ps', 'A'.repeat(1000))))
    const psNode: SurfaceNode = {seq: 2, cat: 'tool', tokens: 1}
    attachPtcSkillsForResult(partialSpanState, psNode, 'ps', false, text(`x${'A'.repeat(90)}y`))
    assert.equal(psNode.ptcSkills, undefined, 'anchor span below MIN_INST_MATCH_CHARS rejected')

    const multiHitState = createTimelineState()
    const repBody = Array.from({length: 200}, (_, i) => `rep line ${String(i)}`).join('\n')
    const repSlice = repBody.slice(0, 500)
    notePtcSkillDispatch(multiHitState, 'mh', 'm1', 1, 'mh', text(skillContentBlock('mh', repBody)))
    const mhNode: SurfaceNode = {seq: 3, cat: 'tool', tokens: 1}
    attachPtcSkillsForResult(multiHitState, mhNode, 'mh', false, text(Array.from({length: 6}, () => repSlice).join(' | ')))
    assert.deepEqual(
      mhNode.ptcSkills?.map(s => s.text),
      [repSlice],
      'repeated slice matches one span and respects hit cap',
    )

    const noMatch = createTimelineState()
    notePtcSkillDispatch(noMatch, 'nr', 'ns', 1, 's', text(skillContentBlock('s', 'NEVER-IN-OUTER-BODY-LONG-ENOUGH-TO-BE-A-REAL-SKILL-INSTRUCTION-BODY-'.repeat(10))))
    notePtcSkillDispatch(noMatch, 'keep-root', 'ks', 2, 's2', text(skillContentBlock('s2', 'other body')))
    const n2: SurfaceNode = {seq: 101, cat: 'tool', tokens: 5}
    attachPtcSkillsForResult(noMatch, n2, '__proto__', false, text('x'))
    attachPtcSkillsForResult(noMatch, n2, undefined, false, text('x'))
    attachPtcSkillsForResult(noMatch, n2, 'missing-root', false, text('x'))
    attachPtcSkillsForResult(noMatch, n2, 'nr', false, text(''))
    assert.equal(n2.ptcSkills, undefined)
    assert.equal(Object.keys(noMatch.pendingPtcSkills ?? {}).join(','), 'keep-root')
    attachPtcSkillsForResult(noMatch, n2, 'keep-root', false, text('unrelated'))
    assert.equal(Object.hasOwn(noMatch, 'pendingPtcSkills'), false, 'last pending root removal deletes map key')

    const plain = createTimelineState()
    plain.surface.push({seq: 1, cat: 'tool', tokens: 10})
    const withPtc = createTimelineState()
    withPtc.surface.push({seq: 1, cat: 'tool', tokens: 10, ptcSkills: [{name: 's', seq: 2, tokens: 3, text: 'abc'}]})
    assert.ok(stateBytesOf(withPtc) > stateBytesOf(plain))
    const pendWith = createTimelineState()
    notePtcSkillDispatch(pendWith, 'pk', 'ps', 1, 's', text(skillContentBlock('s', 'probe')))
    assert.ok(stateBytesOf(pendWith) > stateBytesOf(createTimelineState()))
  })
})
