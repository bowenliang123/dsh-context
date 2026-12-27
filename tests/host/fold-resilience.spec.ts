import assert from 'node:assert/strict'
import {Context} from '@deepseek-ai/cordis'
import SessionStore from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import {describe, test} from 'vitest'
import {applyActivity, createContextActivityDefinition, type ActivityState} from '../../src/host/activity'
import {type TimelineEvent} from '../../src/host/fold'
import {addBilledUsage, copyCostUsage, durOf, tokenCountOf} from '../../src/host/foldMetering'
import {type TimelineState} from '../../src/host/foldState'
import {createContextHeadersDefinition} from '../../src/host/headers'
import {firstTokenTimeOfStream} from '../../src/host/logShapes'
import {ptcRootCallIdOf, ptcSubCallIdOf} from '../../src/host/ptcEvents'
import {addRequestTokens, addTokenParts, addTokenTotals, balanceTokenTotals, tokenTotalsOf} from '../../src/host/requestLedger'
import {costUsageSchema, createContextTimelineDefinition} from '../../src/host/timeline'
import {addSafeCount, ownGet} from '../../src/shared/decode'
import {mergeCostUsage} from '../../src/shared/pricing'
import type {SessionCostUsage} from '../../src/shared/types'
import {assistantMessage, codeDispatch, codeDispatchStart, compaction, header, jobRegistered, jobSettled, requestContext, stepStart, toolCall, toolResult} from './helpers/events'
import {assertPlainJson, assertStatesPlainJson, driveTimeline, fullDef} from './helpers/projection'

function skillMsgPayload(): Record<string, unknown> {
  return {id: 'tr-1', role: 'tool', toolCallId: 'sk-1', source: {kind: 'tool', callId: 'sk-1'}, content: [{type: 'text', text: `<skill_content name="grilling">\n${'x'.repeat(9000)}`}]}
}

function parseJson(text: string): unknown {
  return JSON.parse(text) as unknown
}

function assertValidFoldState(state: TimelineState): void {
  assertPlainJson(state)
  const def = createContextTimelineDefinition({}, () => false)
  const parsed = def.stateSchema.parse(structuredClone(state))
  assert.deepEqual(parsed, state, 'stateSchema round-trip preserves every state field including any own special keys')
  assert.equal(def.wire.viewSchema.safeParse(def.wire.view(state)).success, true)
}

function timelineEvent(type: string, seq: number, data: unknown, surfaceOp?: unknown): TimelineEvent {
  return {type, seq, time: 1_700_000_000_000 + seq * 100, data, ...(surfaceOp === undefined ? {} : {surfaceOp})} as TimelineEvent
}

describe('fold resilience — numeric bounds, prototype keys, and replacement safety', () => {
  test('addSafeCount clamps non-negative sums and ignores non-finite operands', () => {
    assert.equal(addSafeCount(10, 20), 30)
    assert.equal(addSafeCount(8_000_000_000_000_000, 8_000_000_000_000_000), Number.MAX_SAFE_INTEGER)
    assert.equal(addSafeCount(1e308, 1e308), Number.MAX_SAFE_INTEGER)
    assert.equal(addSafeCount(-1e308, -1e308), 0)
    assert.equal(addSafeCount(10, Number.NaN), 10)
    assert.equal(addSafeCount(Number.NaN, 5), 5)
    assert.equal(addSafeCount(-50, 20), 0)
  })

  test('ownGet reads only own string-keyed entries and tolerates missing records', () => {
    const rec = {a: 1, constructor: 2}
    assert.equal(ownGet(rec, 42), undefined)
    assert.equal(ownGet(rec, 'missing'), undefined)
    assert.equal(ownGet(rec, 'a'), 1)
    assert.equal(ownGet({length: 1}, 'length'), 1)
  })

  test('tokenCountOf clamps finite numbers and numeric strings to safe integers', () => {
    assert.equal(tokenCountOf(1e20), Number.MAX_SAFE_INTEGER)
    assert.equal(tokenCountOf('1e20'), Number.MAX_SAFE_INTEGER)
    assert.equal(tokenCountOf(Number.POSITIVE_INFINITY), null)
    assert.equal(tokenCountOf('not-a-number'), null)
  })

  test('durOf never returns a non-finite span for extreme finite timestamps', () => {
    assert.equal(durOf(1, 100), 99)
    assert.equal(durOf(-1e308, 1e308), 0)
    assert.equal(durOf(100, 50), 0)
  })

  test('addBilledUsage and copyCostUsage survive __proto__, constructor, and inherited prototype pollution without touching global prototypes', () => {
    assert.deepEqual(addBilledUsage(undefined, '__proto__', 'm', 1000, {uncached: 1, cacheRead: 0, cacheWrite: 0, output: 1}), {})
    const existing: SessionCostUsage = {p: {m: {peak: {uncached: 1, cacheRead: 1, cacheWrite: 1, output: 1}}}}
    assert.equal(addBilledUsage(existing, 'p', '__proto__', 1000, {uncached: 1, cacheRead: 0, cacheWrite: 0, output: 1}), existing)

    const pollutedProto = {inheritedModel: {peak: {uncached: 999}}}
    const protoPayload = parseJson('{"__proto__":{"evil":{"peak":{"uncached":5}}}}') as Record<string, PropertyDescriptor>
    const poisonedPrev = Object.create(pollutedProto, Object.getOwnPropertyDescriptors(protoPayload)) as SessionCostUsage
    assert.equal(Object.hasOwn(poisonedPrev, '__proto__'), true)
    assert.equal(ownGet(poisonedPrev, 'inheritedModel'), undefined)
    const next = addBilledUsage(poisonedPrev, 'constructor', 'constructor', 1000, {uncached: 5, cacheRead: 2, cacheWrite: 1, output: 3})
    assert.ok(Object.hasOwn(next, 'constructor'))
    assert.equal(Object.getPrototypeOf(next), Object.prototype)
    assert.equal((Object.prototype as Record<string, unknown>).peak, undefined)

    const huge = addBilledUsage(next, 'constructor', 'constructor', 1000, {uncached: 8e15, cacheRead: 8e15, cacheWrite: 8e15, output: 8e15})
    const branch = (huge as unknown as Record<string, Record<string, {peak: Record<string, number>}>>)['constructor']
    const bucket = branch['constructor'].peak
    assert.ok(Number.isSafeInteger(bucket.uncached) && bucket.uncached <= Number.MAX_SAFE_INTEGER)
    assert.equal(costUsageSchema.safeParse(huge).success, true)
    const copied = copyCostUsage(huge)
    assert.deepEqual(copied, huge)
    assert.equal(Object.getPrototypeOf(copied), Object.prototype)
    assert.equal(costUsageSchema.safeParse(copied).success, true)
  })

  test('mergeCostUsage never pollutes Object.prototype or Object constructor on __proto__/constructor keys', () => {
    const hostile = parseJson(
      '{"__proto__":{"peak":{"uncached":5}},"p1":{"__proto__":{"peak":{"uncached":5}},"constructor":{"peak":{"uncached":7}}},"constructor":{"toString":{"off":{"uncached":3}}}}',
    ) as SessionCostUsage
    const merged = mergeCostUsage(hostile)
    assert.ok(merged !== null)
    assert.equal((Object.prototype as Record<string, unknown>).peak, undefined)
    assert.equal(typeof ({} as Record<string, unknown>).toString, 'function')
    assert.equal(typeof (Object as unknown as Record<string, unknown>).toString, 'function')
    assert.equal(Object.getPrototypeOf(merged), Object.prototype)
    assert.equal(costUsageSchema.safeParse(merged).success, true)
    const ownConstructor = (merged as unknown as Record<string, unknown>)['constructor'] as Record<string, unknown>
    assert.deepEqual(ownConstructor['toString'], {off: {uncached: 3, cacheRead: 0, cacheWrite: 0, output: 0}})

    const zeroProto = mergeCostUsage(parseJson('{"__proto__":{"m":{"peak":{"uncached":5}}}}') as SessionCostUsage)
    assert.equal(zeroProto, null)
    const onlyModelProto = mergeCostUsage(parseJson('{"p":{"__proto__":{"uncached":5}}}') as SessionCostUsage)
    assert.equal(onlyModelProto, null)
  })

  test('requestLedger token helpers clamp oversized totals on every accumulation path', () => {
    const big = Number.MAX_SAFE_INTEGER
    const parts = addTokenParts(undefined, '2026-01-01', {system: big, tools: big})
    const next = addTokenParts(parts, '2026-01-01', {system: big})
    assert.equal(next['2026-01-01'].system, big)
    const totals = tokenTotalsOf([
      {key: 'system', value: big},
      {key: 'system', value: big},
    ])
    assert.equal(totals.system, big)
    const balanced = balanceTokenTotals({system: big, tools: big}, big * 8)
    assert.ok(Object.values(balanced).every(v => Number.isSafeInteger(v) && v >= 0))
    const target = {user: big}
    addTokenTotals(target, {user: big})
    assert.equal(target.user, big)
    const ledger = addRequestTokens(
      undefined,
      '2026-01-01',
      {system: 0, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, assistantReasoning: 0, assistantAnswerTokens: 0, assistantCallTokens: 0, tool: 0, total: 0},
      {uncached: big, cacheRead: big, cacheWrite: big, output: big},
      {reasoning: big, answers: big, calls: big},
    )
    assert.ok(Object.values(ledger['2026-01-01']).every(v => Number.isSafeInteger(v) && v >= 0))
  })

  test('firstTokenTimeOfStream drops non-finite accumulated times instead of emitting Infinity', () => {
    assert.equal(firstTokenTimeOfStream([{type: 'text-chunks', time0: 1.7e308, dt: [1.7e308, 1.7e308], texts: ['', 'a'], index: 0}]), undefined)
    assert.equal(firstTokenTimeOfStream([{type: 'text-chunks', time0: 100, dt: [20, 20], texts: ['', 'a'], index: 0}]), 120)
  })

  test('PTC root/sub id helpers reject __proto__ keys and fall back cleanly while keeping constructor keys', () => {
    assert.equal(ptcRootCallIdOf({rootCallId: '__proto__', parentCallId: 'parent-1'}), 'parent-1')
    assert.equal(ptcRootCallIdOf({rootCallId: '__proto__', parentCallId: '__proto__'}), undefined)
    assert.equal(ptcSubCallIdOf({subCallId: '__proto__'}), undefined)
    assert.equal(ptcSubCallIdOf({subCallId: 'constructor'}), 'constructor')
    assert.equal(ptcRootCallIdOf({rootCallId: 'constructor'}), 'constructor')
  })

  test('assistant messages with extreme finite usage keep state, wire view, and token ledgers schema-valid', () => {
    const drive = driveTimeline([
      header(1, {model: 'deepseek-v4-flash', provider: 'deepseek'}),
      stepStart(2),
      requestContext(3, {contextWindow: 1e20}),
      assistantMessage(4, {turn: 1, step: 1, usage: {inputTokens: 8e15, cacheReadTokens: 8e15, cacheWriteTokens: 8e15, outputTokens: 1e16, reasoningTokens: 9e15}}),
      assistantMessage(5, {turn: 1, step: 2, usage: {inputTokens: 1e20, cacheReadTokens: 1.7e308, outputTokens: '1e20' as unknown as number, reasoningTokens: 1e16}}),
      requestContext(6, {contextWindow: Number.POSITIVE_INFINITY}),
    ])
    assertStatesPlainJson(drive)
    assertValidFoldState(drive.state)
    const slimDef = createContextTimelineDefinition({}, () => true)
    let slim = slimDef.init()
    for (const event of [
      header(1, {model: 'deepseek-v4-flash', provider: 'deepseek'}),
      assistantMessage(2, {turn: 1, step: 1, usage: {inputTokens: 1e20, outputTokens: 1e20, reasoningTokens: 1e20}}),
    ]) {
      slim = slimDef.apply(slim, event as never)
    }
    assert.equal(slimDef.stateSchema.safeParse(structuredClone(slim)).success, true)
    assert.equal(slimDef.wire.viewSchema.safeParse(slimDef.wire.view(slim)).success, true)
  })

  test('assistant/attempt with overflowing packed dt stream never poisons stepStart firstToken', () => {
    const drive = driveTimeline([
      stepStart(1, {time: 10}),
      assistantMessage(2, {turn: 1, step: 1, stream: [{type: 'text-chunks', time0: 1.7e308, dt: [1.7e308, 1.7e308], texts: ['', 'a'], index: 0}], usage: {inputTokens: 1, outputTokens: 1}}),
      {type: 'assistant/attempt', seq: 3, time: 200, data: {turn: 1, step: 1, stream: [{type: 'text-chunks', time0: 1.7e308, dt: [1.7e308, 1.7e308], texts: ['', 'a'], index: 0}]}},
      stepStart(4, {time: 300}),
      {type: 'assistant/attempt', seq: 5, time: 400, data: {turn: 1, step: 1, stream: [{type: 'chunk', time: 360, chunk: {type: 'text-delta', text: 'hi'}}]}},
    ])
    assertStatesPlainJson(drive)
    assertValidFoldState(drive.state)
  })

  test('native tool/result with prototype-chain callId constructor/toString is never silently dropped when PTC buffers are non-empty', () => {
    for (const callId of ['constructor', 'toString']) {
      const events = [
        codeDispatchStart(1, {rootCallId: 'root-a', subCallId: 'sub-a', name: 'write', arguments: {file_path: 'a.txt', content: 'hello'}}),
        codeDispatch(2, {rootCallId: 'root-a', subCallId: 'sub-a', name: 'write', arguments: {file_path: 'a.txt', content: 'hello'}, content: [{type: 'text', text: 'ok'}]}),
        toolCall(3, {callId, name: 'bash', arguments: '{"command":"echo hi","description":"echo"}'}),
        toolResult(4, {callId, content: [{type: 'text', text: 'done'}]}),
      ]
      const drive = driveTimeline(events)
      assertStatesPlainJson(drive)
      assertValidFoldState(drive.state)
      const seqs = drive.state.surface.map(n => n.seq)
      assert.ok(seqs.includes(4), `native tool result for ${callId} must appear on the surface`)
      assert.equal(Object.hasOwn(drive.state.callNames, callId), false, 'callNames entry cleaned up after result')
      assert.equal(drive.state.commands.filter(c => c.call === callId && c.status !== 'running').length, 1, 'command settled rather than stuck running')
      assert.ok(drive.state.sums.tool > 0)
    }
  })

  test('PTC rootCallId constructor flows through buffered starts, inner commands, settles, and outer flush without TypeError drops', () => {
    const events = [
      codeDispatchStart(1, {rootCallId: 'constructor', subCallId: 'sub-1', name: 'write', arguments: {file_path: 'x.txt', content: 'abc'}}),
      codeDispatchStart(2, {rootCallId: 'constructor', subCallId: 'sub-2', name: 'bash', arguments: {command: 'echo hi', description: 'say hi'}}),
      jobRegistered(3, {callId: 'constructor', jobId: 'j1'}),
      jobSettled(4, {callId: 'constructor', jobId: 'j1', finishedAt: 1200, status: 'completed'}),
      codeDispatch(5, {rootCallId: 'constructor', subCallId: 'sub-1', name: 'write', arguments: {file_path: 'x.txt', content: 'abc'}, content: [{type: 'text', text: 'wrote'}]}),
      codeDispatchStart(6, {rootCallId: 'constructor', subCallId: 'sub-3', name: 'bash', arguments: {command: 'echo bye', description: 'say bye'}}),
      codeDispatch(7, {rootCallId: 'constructor', subCallId: 'sub-2', name: 'bash', arguments: {command: 'echo hi', description: 'say hi'}, content: [{type: 'text', text: 'hi'}]}),
      toolResult(8, {callId: 'constructor', content: [{type: 'text', text: 'program done'}]}),
    ]
    const drive = driveTimeline(events)
    assertStatesPlainJson(drive)
    assertValidFoldState(drive.state)
    assert.ok(
      drive.state.surface.some(n => n.seq === 8 && n.cat === 'tool'),
      'outer program tool/result lands on surface',
    )
    assert.ok((drive.state.toolTally?.write ?? 0) >= 1, 'inner write call counted instead of dropped')

    const openFlush = driveTimeline([
      codeDispatchStart(1, {rootCallId: 'root-flush', subCallId: 'sub-f', name: 'bash', arguments: {command: 'sleep 1', description: 'sleep'}}),
      toolResult(2, {callId: 'root-flush', content: [{type: 'text', text: 'done'}]}),
    ])
    assertValidFoldState(openFlush.state)
    assert.ok(
      openFlush.state.commands.some(c => c.call === 'sub-f'),
      'unsettled buffered inner commands flush onto the command list',
    )
  })

  test('approval approval keys reject __proto__ and handle constructor keys without prototype lookup or clone failure', () => {
    const events = [
      stepStart(1),
      timelineEvent('approval/asked', 2, {id: '__proto__'}),
      timelineEvent('approval/asked', 3, {id: 'other'}),
      timelineEvent('approval/decided', 4, {id: 'constructor'}),
      timelineEvent('approval/asked', 5, {id: 'constructor'}),
      timelineEvent('approval/decided', 6, {id: 'constructor'}),
      timelineEvent('approval/decided', 7, {id: 'other'}),
      timelineEvent('approval/asked', 8, {id: 'plain'}),
      timelineEvent('approval/decided', 9, {id: 'plain'}),
    ]
    const drive = driveTimeline(events)
    assertStatesPlainJson(drive)
    assertValidFoldState(drive.state)
    assert.deepEqual(drive.state.stepApprovals, undefined)
  })

  test('tool result replacement of a pruned skill result updates surface and sums without double-counting skill injects', () => {
    const skillText = `<skill_content name="grilling">\n${'x'.repeat(9000)}\n</skill_content>`
    const prunedText = `<skill_content name="grilling">\n${'x'.repeat(500)}\n[truncated]`
    const events = [
      header(1, {model: 'deepseek-v4-flash', provider: 'deepseek'}),
      toolCall(2, {callId: 'sk-1', name: 'skill', arguments: '{"name":"grilling"}'}),
      toolResult(3, {callId: 'sk-1', content: [{type: 'text', text: skillText}]}),
      compaction(4, 'prune', {shadowedSeqs: [3], shadowedTokenCount: 100}),
      {...toolResult(5, {callId: 'sk-1', content: [{type: 'text', text: prunedText}]}), surfaceOp: {op: 'replace', startSeq: 3, endSeq: 3}},
      {...toolResult(6, {callId: 'sk-1', content: [{type: 'text', text: prunedText}]}), surfaceOp: 'append'},
    ]
    for (const headOnly of [false, true]) {
      const def = headOnly ? createContextTimelineDefinition({}, () => true) : fullDef()
      let state = def.init()
      for (const event of events.slice(0, 5)) state = def.apply(state, event as never)
      assertValidFoldState(state)
      const skillNodes = state.surface.filter(n => n.cat === 'skill')
      assert.equal(skillNodes.length, 1)
      if (!headOnly) assert.equal(skillNodes[0].skill, 'grilling')
      assert.equal(
        state.sums.skill,
        skillNodes.reduce((sum, n) => sum + n.tokens, 0),
      )
      assert.equal(
        state.sums.tool,
        state.surface.filter(n => n.cat === 'tool').reduce((sum, n) => sum + n.tokens, 0),
      )
      const injectEvents = state.events.filter(e => e.kind === 'inject' && e.sub === 'skill')
      if (!headOnly) assert.equal(injectEvents.length, 1)
      assert.equal((def.wire.view(state).counts as {injects: number}).injects, 1)
    }
  })

  test('timeline prepared import matches import-ready on exact dsh request ids including whitespace and 121-128 char lengths', () => {
    const longId = `  ${'x'.repeat(125)}`
    const dataTree = {id: 'tree-1', title: 'Imported tree', tasks: [{id: 't1', title: 'task one', status: 'pending'}]}
    const drive = driveTimeline([
      {type: 'plugin:timeline/import', seq: 1, time: 1000, data: {callId: longId, prepared: true, tree: dataTree}},
      {type: 'plugin:timeline/import-ready', seq: 2, time: 2000, data: {callId: longId}},
      {type: 'plugin:timeline/import', seq: 3, time: 3000, data: {callId: '', prepared: true, tree: dataTree}},
      {type: 'plugin:timeline/import', seq: 4, time: 4000, data: {callId: 'other-call', prepared: true, tree: dataTree}},
      {type: 'plugin:timeline/import-ready', seq: 5, time: 5000, data: {callId: 'different-call'}},
    ])
    assertValidFoldState(drive.state)
    assert.ok(drive.state.timelineImport !== undefined, 'non-matching ready keeps pending import intact')
    assert.equal(drive.state.timelineImport?.callId, 'other-call')

    const published = driveTimeline([
      {type: 'plugin:timeline/import', seq: 1, time: 1000, data: {callId: longId, prepared: true, tree: dataTree}},
      {type: 'plugin:timeline/import-ready', seq: 2, time: 2000, data: {callId: longId}},
    ])
    assert.equal(published.state.timelineImport, undefined, 'matching ready consumes pending import')
    assert.ok(published.state.events.some(e => e.kind === 'timeline-tree-create'))
  })

  test('activity fold skips __proto__ tool calls, clamps huge day tokens/cost, and stays schema-valid and round-trip exact', () => {
    const def = createContextActivityDefinition()
    let state: ActivityState = def.init()
    const push = (type: string, seq: number, data: unknown): void => {
      state = applyActivity(state, {type, seq, time: 1_700_000_000_000 + seq * 60_000, data} as never)
    }
    push('request/header', 1, {header: {config: {model: 'deepseek-v4-flash', provider: 'deepseek'}}})
    push('tool/call', 2, {callId: '__proto__', name: 'bash', arguments: '{}'})
    push('tool/call', 3, {callId: 'constructor', name: 'bash', arguments: '{}'})
    push('tool/result', 4, {message: {role: 'tool', toolCallId: 'constructor', source: {kind: 'tool', callId: 'constructor'}, content: [{type: 'text', text: 'ok'}]}})
    push('assistant/message', 5, {turn: 1, step: 1, usage: {inputTokens: 8e15, cacheReadTokens: 8e15, cacheWriteTokens: 8e15, outputTokens: 1e16}})
    push('assistant/message', 6, {turn: 1, step: 2, usage: {inputTokens: 8e15, cacheReadTokens: 8e15, cacheWriteTokens: 8e15, outputTokens: 8e15}})
    push('assistant/message', 7, {turn: 2, step: 1, usage: {inputTokens: 10, outputTokens: 5}})
    assert.equal(def.stateSchema.safeParse(structuredClone(state)).success, true)
    assert.equal(def.wire.viewSchema.safeParse(def.wire.view(state)).success, true)
    for (const day of Object.values(state.days)) {
      assert.ok(Number.isSafeInteger(day.tokens) && day.tokens >= 0)
    }
    assert.equal(
      Object.values(state.days).some(d => d.toolCalls === 1),
      true,
      'constructor tool call timed and counted once',
    )
  })

  test('real SessionStore and SessionProjectionRegistry serve all units and preserve live/checkpoint/restore equality on hostile usage and skill prune', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    const timelineDef = createContextTimelineDefinition({}, () => true)
    ctx.sessionProjections.register(timelineDef as never)
    ctx.sessionProjections.register(createContextHeadersDefinition() as never)
    ctx.sessionProjections.register(createContextActivityDefinition() as never)
    try {
      const session = ctx.sessions.create()
      const events: unknown[] = []
      const append = (type: string, data: unknown, options?: unknown): {seq: number} => {
        const fn = session.append.bind(session) as unknown as (t: string, d: unknown, o?: unknown) => {seq: number}
        const ev = options === undefined ? fn(type, data) : fn(type, data, options)
        events.push(ev)
        return ev
      }
      append('request/header', {header: {config: {model: 'deepseek-v4-flash', provider: 'deepseek'}}, reason: 'initial'})
      append('request/context', {contextWindow: 128000})
      const user = (text: string, id: string) => append('user/message', {id, role: 'user', source: {kind: 'user'}, content: [{type: 'text', text}]}, {surfaceOp: 'append'})
      const asst = (turn: number, step: number, id: string, usage: Record<string, unknown>) =>
        append(
          'assistant/message',
          {turn, step, stream: [], message: {id, role: 'assistant', source: {kind: 'model', provider: 'deepseek', model: 'deepseek-v4-flash'}, content: [{type: 'text', text: 'reply'}]}, usage},
          {surfaceOp: 'append'},
        )
      const call1 = append('tool/call', {callId: 'sk-1', name: 'skill', arguments: '{"name":"grilling"}'})
      const res = append('tool/result', {message: skillMsgPayload()}, {surfaceOp: 'append', sourceEventSeqs: [call1.seq]})
      append('compaction/prune', {shadowedRange: {start: res.seq, end: res.seq}, shadowedSeqs: [res.seq], shadowedTokenCount: 100})
      append(
        'tool/result',
        {message: {...skillMsgPayload(), content: [{type: 'text', text: '<skill_content name="grilling">\nshort'}]}},
        {surfaceOp: {op: 'replace', startSeq: res.seq, endSeq: res.seq}, sourceEventSeqs: [res.seq]},
      )
      asst(1, 1, 'a-1', {inputTokens: 8e15, cacheReadTokens: 8e15, outputTokens: 1e16, reasoningTokens: 8e15})
      asst(1, 2, 'a-2', {inputTokens: 8e15, cacheReadTokens: 1.7e308, outputTokens: 20, reasoningTokens: 8e15})
      const call2 = append('tool/call', {callId: 'constructor', name: 'bash', arguments: '{"command":"ls","description":"list"}'})
      append(
        'tool/result',
        {message: {id: 'tr-c', role: 'tool', toolCallId: 'constructor', source: {kind: 'tool', callId: 'constructor'}, content: [{type: 'text', text: 'ok'}]}},
        {surfaceOp: 'append', sourceEventSeqs: [call2.seq]},
      )
      user('keep going', 'u-2')

      const registry = ctx.sessionProjections as unknown as {
        snapshot(s: unknown): {values: Record<string, unknown>}
        checkpoint(s: unknown): Record<string, {ver: number; seq: number; val: unknown}>
        viewCheckpoint(rows: unknown): Record<string, unknown>
        restore(rows: unknown, events: unknown[], baseSeq: number, header: unknown, inheritedEventCount: number): {snapshot: {values: Record<string, unknown>}}
      }
      const live = registry.snapshot(session).values
      assert.deepEqual(Object.keys(live).sort(), ['contextActivity', 'contextHeaders', 'contextTimeline'])
      const timelineView = live.contextTimeline as {counts: {injects: number}; totals?: {injects?: number}}
      assert.equal(timelineView.counts.injects, 1, 'pruned skill result still counted once on live registry')

      const rows = registry.checkpoint(session)
      assert.deepEqual(JSON.parse(JSON.stringify(rows)), rows)
      const fromView = registry.viewCheckpoint(rows)
      assert.deepEqual(fromView, live)
      const warm = registry.restore(rows, events, 0, session.header, 0).snapshot.values
      const cold = registry.restore({}, events, 0, session.header, 0).snapshot.values
      assert.deepEqual(warm, live, 'warm restore from stateSchema-parsed checkpoint equals live snapshot')
      assert.deepEqual(cold, live, 'cold restore equals live snapshot')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  test('non-skill pruned tool result replacement preserves tool identity and exact sums across restores', () => {
    const bashText = 'x'.repeat(9000)
    const events = [
      header(1, {model: 'deepseek-v4-flash', provider: 'deepseek'}),
      toolCall(2, {callId: 'b-1', name: 'bash', arguments: '{"command":"cat big","description":"cat"}'}),
      toolResult(3, {callId: 'b-1', content: [{type: 'text', text: bashText}]}),
      compaction(4, 'prune', {shadowedSeqs: [3], shadowedTokenCount: 100}),
      {...toolResult(5, {callId: 'b-1', content: [{type: 'text', text: bashText.slice(0, 500)}]}), surfaceOp: {op: 'replace', startSeq: 3, endSeq: 3}},
    ]
    for (const headOnly of [false, true]) {
      const def = headOnly ? createContextTimelineDefinition({}, () => true) : fullDef()
      let state = def.init()
      for (const ev of events) state = def.apply(state, ev as never)
      assertValidFoldState(state)
      const node = state.surface.find(n => n.seq === 5)!
      assert.equal(node.tool, 'bash')
      assert.equal(node.cat, 'tool')
      assert.equal(
        state.sums.tool,
        state.surface.filter(n => n.cat === 'tool').reduce((sum, n) => sum + n.tokens, 0),
      )
      const parsed = def.stateSchema.parse(structuredClone(state)) as typeof state
      assert.equal(parsed.surface.find(n => n.seq === 5)?.tool, 'bash')
    }
  })

  test('todo/write with __proto__ content never materializes __proto__ keys and stays idempotent across warm restore', () => {
    const events = [
      timelineEvent('todo/write', 1, {
        todos: [
          {content: '__proto__', status: 'pending'},
          {content: 'real task', status: 'pending'},
        ],
      }),
    ]
    const def = fullDef()
    const live1 = def.apply(def.init(), events[0])
    assertValidFoldState(live1)
    assert.deepEqual(Object.keys(live1.todoItems ?? {}), ['real task'])
    const warmState = def.stateSchema.parse(structuredClone(live1)) as TimelineState
    const live2 = def.apply(live1, events[0])
    const warm2 = def.apply(warmState, events[0])
    assert.equal(live2, live1, 'repeat identical todo/write is inert on live state')
    assert.deepEqual(warm2, live2, 'warm-restored state stays identical to live after repeat event')
    assert.deepEqual(live2.events, live1.events, 'no duplicate todo-add milestone on repeat')
  })

  test('activity skill/cmd tallies with __proto__ names never pollute prototypes and serve identical validated wire views across warm restore', () => {
    const def = createContextActivityDefinition()
    let state = def.init()
    for (const ev of [
      {type: 'request/header', seq: 1, time: 1_700_000_000_000, data: {header: {config: {model: 'm', provider: 'p'}}}},
      {type: 'tool/call', seq: 2, time: 1_700_000_001_000, data: {callId: 'c1', name: 'bash', arguments: JSON.stringify({command: '__proto__'})}},
      {type: 'tool/result', seq: 3, time: 1_700_000_002_000, data: {message: {role: 'tool', toolCallId: 'c1', source: {kind: 'tool', callId: 'c1'}, content: [{type: 'text', text: 'ok'}]}}},
      {type: 'user/message', seq: 4, time: 1_700_000_003_000, data: {source: {kind: 'skill-invocation', name: '__proto__'}, content: [{type: 'text', text: 'hi'}]}},
    ]) {
      state = def.apply(state, ev as never)
    }
    assert.equal((Object.prototype as Record<string, unknown>).n, undefined)
    const warm = def.stateSchema.parse(structuredClone(state))
    const liveWire = def.wire.viewSchema.parse(def.wire.view(state))
    const warmWire = def.wire.viewSchema.parse(def.wire.view(warm))
    assert.deepEqual(warmWire, liveWire)
  })

  test('pendingCodeCmds deletes emptied map and retains sibling roots after outer flush', () => {
    const twoRoots = [
      codeDispatchStart(1, {rootCallId: 'root-a', subCallId: 'sub-a', name: 'write', arguments: {file_path: 'a.txt', content: 'aaa'}}),
      codeDispatch(2, {rootCallId: 'root-a', subCallId: 'sub-a', name: 'write', arguments: {file_path: 'a.txt', content: 'aaa'}, content: [{type: 'text', text: 'ok'}]}),
      codeDispatchStart(3, {rootCallId: 'root-b', subCallId: 'sub-b', name: 'bash', arguments: {command: 'echo b', description: 'b'}}),
      codeDispatch(4, {rootCallId: 'root-a', subCallId: 'sub-a', name: 'write', arguments: {file_path: 'a.txt', content: 'bbb'}, content: [{type: 'text', text: 'ok2'}]}),
      toolResult(5, {callId: 'root-a', content: [{type: 'text', text: 'outer a'}]}),
    ]
    const drive = driveTimeline(twoRoots)
    assertValidFoldState(drive.state)
    assert.equal(Object.hasOwn(drive.state.pendingCodeOps ?? {}, 'root-a'), false)
    assert.equal(Object.hasOwn(drive.state.pendingCodeOps ?? {}, 'root-c'), false)
    assert.equal(Object.hasOwn(drive.state.pendingCodeCmds ?? {}, 'root-a'), false)
    assert.equal(Object.hasOwn(drive.state.pendingCodeCmds ?? {}, 'root-b'), true)
  })
})
