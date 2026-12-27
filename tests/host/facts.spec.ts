import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {resolveBounds} from '../../src/host/config'
import {type DetailChannelGate} from '../../src/host/detail'
import {FACTS_ROUTE, watchFactsChannel} from '../../src/host/facts'
import {createTimelineState, type TimelineState} from '../../src/host/foldState'
import {HISTORY_ROUTE, watchHistoryChannel} from '../../src/host/history'
import {OPEN_GATE, SKIP_GATE, connectionOf, fakeCtx, observationOf, postJson, type FakeCtx, type FakeRoute} from './helpers/ctx'
import {assistantMessage, header, toolCall, toolResult, userMessage} from './helpers/events'
import {driveTimeline} from './helpers/projection'

describe('facts', () => {
  const BOUNDS = resolveBounds({})

  const EVENTS = [
    header(1, {model: 'deepseek-v4-flash', provider: 'deepseek'}),
    userMessage(2, [{type: 'text', text: 'hi'}], {kind: 'user'}),
    assistantMessage(3, {turn: 1, step: 0, usage: {inputTokens: 10, outputTokens: 5}}),
  ]

  function stateOf(): unknown {
    return driveTimeline(EVENTS, undefined, true).state
  }

  function panelRequests() {
    return [1, 3, 5, 7].map((seq, index) => ({seq, time: seq, total: 10 + index, turn: 1, step: index, system: 1, tools: 1, user: 1, inject: 0, assistant: 1, tool: 1}))
  }

  function gatesWith(state: unknown): DetailChannelGate {
    return {live: true, retain() {}, stateOf: () => state}
  }

  interface ColdObserveSpec {
    events?: unknown
    revision?: unknown
    header?: unknown
    throwOnObserve?: boolean
    throwValue?: unknown
    cache?: unknown
    persistenceWrapper?: boolean
  }

  function coldCtx(spec: ColdObserveSpec = {}): {fake: FakeCtx; calls: () => number; disposed: () => boolean} {
    let calls = 0
    let disposed = false
    const observation = observationOf((spec.events ?? EVENTS) as never[], {
      ...(spec.revision === undefined ? {} : {revision: spec.revision}),
      ...(spec.header === undefined ? {} : {header: spec.header}),
    })
    ;(observation as {[Symbol.dispose]?: () => void})[Symbol.dispose] = () => {
      disposed = true
    }
    const fake = fakeCtx(
      {
        connection: connectionOf(),
        sessionQuery: {
          observeSession: () => {
            calls++
            if (spec.throwOnObserve === true) return Promise.reject(spec.throwValue ?? new Error('observe failed'))
            return Promise.resolve(observation)
          },
        },
        sessionPersistence: {id: 'persistence'},
        ...(spec.cache === undefined ? {} : {sessionProjectionCache: spec.cache}),
      },
      spec.persistenceWrapper === true ? {serviceGetters: {sessionPersistence: () => ({identity: 'persistence-1'})}} : {},
    )
    return {fake, calls: () => calls, disposed: () => disposed}
  }

  const call = (captured: FakeRoute, body: unknown): Promise<Record<string, unknown>> => postJson(captured, FACTS_ROUTE, body)

  describe('facts route mounting', () => {
    test('mounts only with a connection and disposes cleanly', () => {
      const bare = fakeCtx({})
      watchFactsChannel(bare.ctx, BOUNDS)
      assert.equal(bare.captured.path, undefined)
      const fake = fakeCtx({connection: connectionOf()})
      watchFactsChannel(fake.ctx, BOUNDS)
      assert.equal(fake.captured.path, '/api/dsh-context/facts')
      for (const dispose of fake.disposers) dispose()
      assert.equal(fake.captured.path, undefined)
    })
  })

  describe('request validation', () => {
    test('rejects a body that is not JSON', async () => {
      const fake = fakeCtx({connection: connectionOf()})
      watchFactsChannel(fake.ctx, BOUNDS)
      for (const raw of ['not json', 'null']) {
        const body = await postJson(fake.captured, FACTS_ROUTE, raw)
        assert.equal(body.ok, false, raw)
        assert.deepEqual((body.error as {code: string}).code, 'dsh-context/bad-request', raw)
      }
    })

    test('rejects a missing or empty sessionId', async () => {
      const fake = fakeCtx({connection: connectionOf()})
      watchFactsChannel(fake.ctx, BOUNDS)
      for (const payload of [{}, {sessionId: ''}, {sessionId: 42}]) {
        const body = await call(fake.captured, payload)
        assert.equal((body.error as {code: string}).code, 'dsh-context/bad-request')
      }
    })
  })

  function liveFake(state: unknown = stateOf(), snapshot?: unknown, deps: Record<string, unknown> = {}, bounds = BOUNDS): FakeCtx {
    const projections = {stateOf: () => state, ...(snapshot === undefined ? {} : {snapshot})}
    const fake = fakeCtx({connection: connectionOf(), sessions: {get: (id: string) => (id === 's1' ? {id: 's1'} : undefined)}, sessionProjections: projections})
    watchFactsChannel(fake.ctx, bounds, {gates: gatesWith(state), ...deps})
    return fake
  }

  describe('live sessions', () => {
    test('serves head, full series and kernel stats in one consistent value', async () => {
      const snapshot = () => ({
        asOfSeq: 3,
        values: {sessionStats: {turns: 1, steps: 1}, tokenUsage: {totals: {outputTokens: 5}}, contextBreakdown: {breakdown: {messageTokens: 5}}, ignored: {value: true}},
      })
      const state = createTimelineState()
      state.detailRev = 2
      const fullRequests = [{seq: 3, time: 1, total: 9, system: 1, tools: 2, user: 1, inject: 0, assistant: 2, tool: 3}]
      state.requests = fullRequests
      const fullState = {...state}
      const fake = liveFake(state, snapshot, {detailState: async () => fullState, recentState: async () => fullState})
      const body = await call(fake.captured, {sessionId: 's1'})
      const value = body.value as Record<string, unknown>
      assert.equal(value.live, true)
      assert.equal(value.asOfSeq, 3)
      assert.equal(typeof value.rev, 'number')
      assert.equal(value.missing, undefined, 'one detail-shadow cut backs the series')
      const parts = value.parts as Record<string, unknown>
      assert.ok(parts.head !== undefined)
      assert.ok(Array.isArray(parts.series))
      assert.equal((parts.series as unknown[]).length, 1)
      const series = (parts.series as Record<string, unknown>[])[0]
      assert.equal(series.seq, 3)
      assert.equal(series.total, 9)
      assert.equal(series.assistant, 2)
      assert.equal(series.tool, 3)
      const stats = parts.stats as Record<string, unknown>
      assert.deepEqual(stats.sessionStats, {turns: 1, steps: 1})
      assert.equal(stats.tokenUsage !== undefined, true)
      assert.equal(stats.ignored, undefined)
    })

    test('serves a bounded step brief from the aligned panel fold', async () => {
      const LONG_NOTICE = 'n'.repeat(100)
      const detail = createTimelineState()
      detail.detailRev = 2
      detail.requests = [
        {seq: 2, turn: 1, time: 0, total: 0},
        {seq: 10, turn: 1, time: 0, total: 0},
        {seq: 14, turn: 2, time: 0, total: 0},
      ] as never
      detail.surface = [
        {seq: 1, cat: 'user', tokens: 1, text: 'hi'},
        {seq: 3, cat: 'tool', tokens: 1, tool: 'read'},
        {seq: 4, cat: 'skill', tokens: 1, tool: 'skill', skill: 'tdd', text: ''},
        {seq: 5, cat: 'inject', tokens: 1, name: 'notice', form: 'notice', err: true, text: LONG_NOTICE},
        {seq: 6, cat: 'tool', tokens: 1},
        {seq: 7, cat: 'tool', tokens: 1},
        {seq: 10, cat: 'assistant', tokens: 1, calls: ['read', 'edit']},
        {seq: 11, cat: 'user', tokens: 1, text: 'later turn'},
        {seq: 12, cat: 'skill', tokens: 1, skill: 'ponytail-gain', form: 'instructions', text: ''},
        {seq: 13, cat: 'inject', tokens: 1, name: 'runtime-context', form: 'snapshot', text: 'system context'},
      ] as never
      const fake = liveFake(detail, undefined, {recentState: async () => detail as never})
      const body = await call(fake.captured, {sessionId: 's1', parts: ['brief'], window: {requestsTail: 21}})
      const value = body.value as {parts: Record<string, unknown>; missing?: string[]}
      assert.equal(value.missing, undefined)
      const rows = value.parts.brief as Record<string, unknown>[]
      assert.equal(rows.length, 3)
      assert.deepEqual(rows[0].opener, {seq: 1, cat: 'user', text: 'hi'})
      assert.deepEqual(rows[0].inputs, [])
      assert.equal(rows[0].response, undefined)
      assert.equal(rows[1].opener, undefined)
      assert.deepEqual(rows[1].inputs, [
        {seq: 3, cat: 'tool', tag: 'read'},
        {seq: 4, cat: 'skill', tag: 'skill', text: 'tdd'},
        {seq: 5, cat: 'inject', tag: 'notice', form: 'notice', err: true, text: LONG_NOTICE.slice(0, 80)},
        {seq: 6, cat: 'tool'},
      ])
      assert.equal(rows[1].hiddenInputs, 1)
      assert.deepEqual(rows[1].response, {seq: 10, cat: 'assistant', tag: 'read › edit'})
      assert.deepEqual(rows[2].opener, {seq: 11, cat: 'user', text: 'later turn'})
      assert.deepEqual(rows[2].inputs, [
        {seq: 12, cat: 'skill', tag: 'skill', text: 'ponytail-gain', form: 'instructions'},
        {seq: 13, cat: 'inject', tag: 'runtime-context', text: 'system context', form: 'snapshot'},
      ])
      assert.equal(rows[2].response, undefined)
      const cached = await call(fake.captured, {sessionId: 's1', parts: ['brief'], window: {requestsTail: 21}})
      assert.deepEqual((cached.value as {parts: Record<string, unknown>}).parts.brief, rows)
      detail.detailRev = 3
      const rebased = await call(fake.captured, {sessionId: 's1', parts: ['brief'], window: {requestsTail: 21}})
      assert.deepEqual((rebased.value as {parts: Record<string, unknown>}).parts.brief, rows)
      detail.detailRev = undefined
      const unversioned = await call(fake.captured, {sessionId: 's1', parts: ['brief'], window: {requestsTail: 21}})
      assert.deepEqual((unversioned.value as {parts: Record<string, unknown>}).parts.brief, rows)
    })

    test('keeps a positive inject delta visible in the brief after three or four tool results', async () => {
      const detail = driveTimeline([
        header(1, {model: 'deepseek-v4-flash', provider: 'deepseek'}),
        userMessage(2, [{type: 'text', text: 'run three tools'}], {kind: 'user'}),
        assistantMessage(3, {turn: 1, step: 1, content: [{type: 'text', text: 'calling'}]}),
        toolCall(4, {callId: 'c1', name: 'bash'}),
        toolResult(5, {callId: 'c1', content: [{type: 'text', text: 'ok'}]}),
        toolCall(6, {callId: 'c2', name: 'timeline_tasks'}),
        toolResult(7, {callId: 'c2', content: [{type: 'text', text: 'done'}]}),
        toolCall(8, {callId: 'c3', name: 'wait_agent'}),
        toolResult(9, {callId: 'c3', content: [{type: 'text', text: 'finished'}]}),
        userMessage(10, [{type: 'text', text: '<system-reminder>runtime context</system-reminder>'}], {kind: 'runtime-context', form: 'snapshot'}),
        assistantMessage(11, {turn: 1, step: 2, content: [{type: 'text', text: 'summary'}]}),
        toolCall(12, {callId: 'c4', name: 'grep'}),
        toolResult(13, {callId: 'c4', content: [{type: 'text', text: 'hits'}]}),
        toolCall(14, {callId: 'c5', name: 'read'}),
        toolResult(15, {callId: 'c5', content: [{type: 'text', text: 'body'}]}),
        toolCall(16, {callId: 'c6', name: 'edit'}),
        toolResult(17, {callId: 'c6', content: [{type: 'text', text: 'edited'}]}),
        toolCall(18, {callId: 'c7', name: 'glob'}),
        toolResult(19, {callId: 'c7', content: [{type: 'text', text: 'files'}]}),
        userMessage(20, [{type: 'text', text: '<system-reminder>next context</system-reminder>'}], {kind: 'runtime-context', form: 'snapshot'}),
        assistantMessage(21, {turn: 1, step: 3, content: [{type: 'text', text: 'next summary'}]}),
      ]).state
      const fake = liveFake(detail, undefined, {recentState: async () => detail as never})
      const body = await call(fake.captured, {sessionId: 's1', parts: ['recent', 'brief'], window: {requestsTail: 21}})
      const value = body.value as {parts: {recent: {requests: {seq: number; inject: number}[]}; brief: Record<string, unknown>[]}}
      const injectAt = (seq: number): number => value.parts.recent.requests.find(row => row.seq === seq)!.inject
      assert.ok(injectAt(11) > injectAt(3), 'the three-tool step summary shows a positive inject delta')
      assert.deepEqual(
        value.parts.brief.find(row => row.seq === 11),
        {
          seq: 11,
          inputs: [
            {seq: 5, cat: 'tool', tag: 'bash'},
            {seq: 7, cat: 'tool', tag: 'timeline_tasks'},
            {seq: 9, cat: 'tool', tag: 'wait_agent'},
            {seq: 10, cat: 'inject', tag: 'runtime-context', text: '<system-reminder>runtime context</system-reminder>', form: 'snapshot'},
          ],
          response: {seq: 11, cat: 'assistant', text: 'summary'},
        },
      )
      assert.ok(injectAt(21) > injectAt(11), 'the four-tool step summary shows a positive inject delta')
      assert.deepEqual(
        value.parts.brief.find(row => row.seq === 21),
        {
          seq: 21,
          inputs: [
            {seq: 13, cat: 'tool', tag: 'grep'},
            {seq: 15, cat: 'tool', tag: 'read'},
            {seq: 17, cat: 'tool', tag: 'edit'},
            {seq: 20, cat: 'inject', tag: 'runtime-context', text: '<system-reminder>next context</system-reminder>', form: 'snapshot'},
          ],
          hiddenInputs: 1,
          response: {seq: 21, cat: 'assistant', text: 'next summary'},
        },
      )
    })

    test('marks the brief missing without an aligned detail fold', async () => {
      const fake = liveFake(stateOf())
      const body = await call(fake.captured, {sessionId: 's1', parts: ['brief']})
      const value = body.value as {parts: Record<string, unknown>; missing?: string[]}
      assert.equal(value.parts.brief, undefined)
      assert.deepEqual(value.missing, ['brief'])
    })

    test('honors a requested part subset, ignores unknown parts and defaults an invalid list', async () => {
      const detail = stateOf() as TimelineState
      const fake = liveFake(detail, undefined, {detailState: async () => detail})
      const onlySeries = await call(fake.routes.get(FACTS_ROUTE)!, {sessionId: 's1', parts: ['series', 'unknown']})
      const parts = (onlySeries.value as {parts: Record<string, unknown>}).parts
      assert.deepEqual(Object.keys(parts), ['series'])
      const none = await call(fake.routes.get(FACTS_ROUTE)!, {sessionId: 's1', parts: ['unknown']})
      assert.deepEqual(Object.keys((none.value as {parts: Record<string, unknown>}).parts).sort(), [
        'commands',
        'events',
        'files',
        'head',
        'nodes',
        'recent',
        'requests',
        'series',
        'spans',
        'systemArchive',
      ])
      const invalid = await call(fake.routes.get(FACTS_ROUTE)!, {sessionId: 's1', parts: 'head'})
      assert.deepEqual(Object.keys((invalid.value as {parts: Record<string, unknown>}).parts).sort(), Object.keys((none.value as {parts: Record<string, unknown>}).parts).sort())
    })

    test('serves the system archive only when requested', async () => {
      const state = createTimelineState()
      state.systemArchive = [{seq: 2, time: 200, tokens: 3, gone: 5}]
      const fake = liveFake(state)
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['systemArchive']})).value as {parts: Record<string, unknown>}
      assert.deepEqual(body.parts.systemArchive, [{seq: 2, time: 200, tokens: 3, gone: 5}])
      const headOnly = (await call(fake.captured, {sessionId: 's1', parts: ['head']})).value as {parts: Record<string, unknown>}
      assert.equal('systemArchive' in headOnly.parts, false)
    })

    test('defaults the revision when the state has none and omits non-requested parts', async () => {
      const fake = liveFake(createTimelineState())
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['head']})).value as Record<string, unknown>
      assert.equal(body.rev, 0)
      const parts = body.parts as Record<string, unknown>
      assert.deepEqual(Object.keys(parts), ['head'])
    })

    test('tags every live and cold read with the kernel asOfSeq', async () => {
      const snapshot = () => ({asOfSeq: 11, values: {sessionStats: {turns: 1}}})
      const live = liveFake(stateOf(), snapshot)
      const liveBody = (await call(live.captured, {sessionId: 's1', parts: ['head']})).value as Record<string, unknown>
      assert.equal(liveBody.asOfSeq, 11)
      assert.equal((liveBody.parts as Record<string, unknown>).stats, undefined, 'stats stay request-gated')
      const cold = coldCtx({header: {id: 'cold'}, cache: {cachedSnapshot: () => ({asOfSeq: 9, values: {}})}})
      watchFactsChannel(cold.fake.ctx, BOUNDS, {coldReads: OPEN_GATE})
      const coldBody = (await call(cold.fake.captured, {sessionId: 'cold', parts: ['series']})).value as Record<string, unknown>
      assert.equal(coldBody.asOfSeq, 9)
    })

    test('serializes every optional series field', async () => {
      const state = createTimelineState()
      state.detailRev = 4
      state.requests.push({seq: 5, time: 100, total: 9, turn: 1, step: 2, prompt: 7, activeMs: 12, system: 1, tools: 2, user: 3, inject: 0, assistant: 2, tool: 1} as never)
      state.requests.push({seq: 6, time: 200, total: 3, system: 0, tools: 0, user: 2, inject: 0, assistant: 1, tool: 0} as never)
      const fake = liveFake(state, undefined, {detailState: async () => state})
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['series']})).value as Record<string, unknown>
      const series = (body.parts as {series: Record<string, unknown>[]}).series
      assert.deepEqual(series[0], state.requests[0])
      assert.deepEqual(series[1], state.requests[1])
      assert.equal(body.rev, 4)
    })

    test('enriches facts events with the same turn/step spans as the detail route', async () => {
      const head = stateOf() as import('../../src/host/foldState').TimelineState
      const full = richState()
      full.requests = [
        {seq: 3, time: 3, total: 3, turn: 1, step: 1, system: 1, tools: 1, user: 1, inject: 0, assistant: 0, tool: 0},
        {seq: 5, time: 5, total: 5, turn: 1, step: 2, system: 1, tools: 1, user: 1, inject: 0, assistant: 2, tool: 0},
      ] as never
      const fake = liveFake(head, undefined, {detailState: async () => ({...full, detailRev: head.detailRev ?? 0})})
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['events']})).value as Record<string, unknown>
      const events = (body.parts as {events: Record<string, unknown>[]}).events
      assert.deepEqual(events, [{seq: 4, time: 9, kind: 'inject', form: 'context', tokens: 4, turn: 1, step: 2, fromTurn: 1, fromStep: 1}])
    })

    test('omits the stats part when the kernel values are not an object', async () => {
      const fake = liveFake(stateOf(), () => ({asOfSeq: 2, values: null}))
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['head', 'stats']})).value as Record<string, unknown>
      assert.equal(body.asOfSeq, 2)
      assert.equal((body.parts as Record<string, unknown>).stats, undefined)
    })

    test('returns null when the fallback projection face has no stateOf', async () => {
      const fake = fakeCtx({connection: connectionOf(), sessions: {get: () => ({id: 's1'})}, sessionProjections: {}})
      watchFactsChannel(fake.ctx, BOUNDS)
      assert.equal((await call(fake.captured, {sessionId: 's1'})).value, null)
    })

    test('returns null when the gate reports no state for an attached session', async () => {
      const fake = fakeCtx({connection: connectionOf(), sessions: {get: () => ({id: 's1'})}})
      watchFactsChannel(fake.ctx, BOUNDS, {gates: {live: true, retain() {}, stateOf: () => {}}})
      assert.equal((await call(fake.captured, {sessionId: 's1'})).value, null)
    })

    test('returns null when the live projection state is absent', async () => {
      const nullState = liveFake(null)
      assert.equal((await call(nullState.captured, {sessionId: 's1'})).value, null)
    })

    test('omits stats when the kernel read is missing, throwing, or malformed', async () => {
      const missing = liveFake(stateOf())
      assert.equal(((await call(missing.captured, {sessionId: 's1', parts: ['head', 'stats']})).value as {parts: Record<string, unknown>}).parts.stats, undefined)
      const throwing = liveFake(stateOf(), () => {
        throw new Error('kernel down')
      })
      assert.equal(((await call(throwing.captured, {sessionId: 's1', parts: ['head', 'stats']})).value as {parts: Record<string, unknown>}).parts.stats, undefined)
      const malformed = liveFake(stateOf(), () => ({asOfSeq: 1.5, values: {other: 1}}))
      const body = (await call(malformed.captured, {sessionId: 's1', parts: ['head', 'stats']})).value as Record<string, unknown>
      assert.equal(body.asOfSeq, undefined)
      assert.equal((body.parts as Record<string, unknown>).stats, undefined)
      const negative = liveFake(stateOf(), () => ({asOfSeq: -1, values: {sessionStats: {}}}))
      const negBody = (await call(negative.captured, {sessionId: 's1', parts: ['head', 'stats']})).value as Record<string, unknown>
      assert.equal(negBody.asOfSeq, undefined)
    })

    test('falls back to the projections stateOf face when no gate is supplied', async () => {
      const state = stateOf()
      const fake = fakeCtx({connection: connectionOf(), sessions: {get: () => ({id: 's1'})}, sessionProjections: {stateOf: () => state, snapshot: () => ({asOfSeq: 3, values: {}})}})
      watchFactsChannel(fake.ctx, BOUNDS)
      const body = await call(fake.captured, {sessionId: 's1', parts: ['head']})
      assert.equal((body.value as {live: boolean}).live, true)
    })

    test('turns an unexpected failure into a gateway error', async () => {
      const fake = fakeCtx({
        connection: connectionOf(),
        sessions: {get: () => ({id: 's1'})},
        sessionProjections: {
          stateOf: () => {
            throw new Error('boom')
          },
        },
      })
      watchFactsChannel(fake.ctx, BOUNDS)
      const body = await call(fake.captured, {sessionId: 's1'})
      assert.equal(body.ok, false)
      assert.equal((body.error as {code: string}).code, 'gateway/internal')
    })
  })

  function richState(): TimelineState {
    const state = createTimelineState()
    state.detailRev = 4
    state.surface = [
      {seq: 1, cat: 'user', tokens: 1},
      {seq: 2, cat: 'tool', tokens: 2},
      {seq: 3, cat: 'assistant', tokens: 3},
      {seq: 4, cat: 'inject', tokens: 4},
      {seq: 5, cat: 'tool', tokens: 5},
    ]
    state.archived = [
      {seq: 1, cat: 'tool', tokens: 1, gone: 2},
      {seq: 2, cat: 'tool', tokens: 2, gone: 6},
    ]
    state.requests = [{seq: 5, time: 10, total: 5, turn: 1, step: 2, prompt: 4, system: 1, tools: 1, user: 1, inject: 0, assistant: 1, tool: 1} as never]
    state.events = [{seq: 4, time: 9, kind: 'inject', form: 'context', tokens: 4}]
    state.fileOps = [{seq: 5, path: 'x.ts', kind: 'read', tool: 'read', err: false, added: 0, removed: 0}]
    state.fileOpsFloor = 3
    state.commands = [{seq: 5, time: 10, tool: 'bash', cmd: 'ls', start: 9, status: 'completed', err: false, run: 1} as never]
    state.commandsFloor = 4
    state.commandStats = {runs: 1, failed: 0, ms: 5, bg: 0}
    state.spans = [
      {kind: 'ttft', start: 1, end: 2},
      {kind: 'text', start: 2, end: 3},
    ]
    return state
  }

  describe('detail parts and windows', () => {
    test('serves windowed detail parts from a provided live detail state', async () => {
      const head = stateOf() as import('../../src/host/foldState').TimelineState
      const fake = liveFake(head, undefined, {detailState: async () => ({...richState(), detailRev: head.detailRev ?? 0})})
      const body = (
        await call(fake.captured, {
          sessionId: 's1',
          parts: ['requests', 'nodes', 'events', 'files', 'commands', 'spans'],
          window: {nodesTail: 2, spansTail: 1, commandsTail: 1, eventsTail: 1, filesTail: 1, requestsTail: 1},
        })
      ).value as Record<string, unknown>
      const parts = body.parts as Record<string, unknown>
      const nodes = parts.nodes as {nodes: {seq: number; cat: string}[]; droppedNodes: number; surfaceFloor: number; archive: unknown[]; archiveFloor: number}
      assert.equal(nodes.droppedNodes, 3)
      assert.equal(nodes.surfaceFloor, 3)
      assert.equal(nodes.archiveFloor, 2)
      assert.equal(nodes.archive.length, 1)
      assert.deepEqual(
        nodes.nodes.map(n => n.seq),
        [4, 5],
      )
      const files = parts.files as {fileOps: unknown[]; fileOpsFloor: number}
      assert.equal(files.fileOps.length, 1)
      assert.equal(files.fileOpsFloor, 3)
      const commands = parts.commands as {commands: {call?: unknown}[]; commandsFloor: number; commandStats: {runs: number}}
      assert.equal(commands.commands.length, 1)
      assert.equal(commands.commands[0].call, undefined)
      assert.equal(commands.commandsFloor, 4)
      assert.equal(commands.commandStats.runs, 1)
      assert.deepEqual(parts.spans, [{kind: 'text', start: 2, end: 3}])
      assert.equal((parts.events as unknown[]).length, 1)
      assert.equal((parts.requests as unknown[]).length, 1)
      assert.equal(body.missing, undefined)
    })

    test('treats a missing detail revision as revision zero', async () => {
      const head = createTimelineState()
      const fake = liveFake(head, undefined, {detailState: async () => ({...richState(), detailRev: undefined})})
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['nodes']})).value as Record<string, unknown>
      assert.equal((body.parts as Record<string, unknown>).nodes !== undefined, true)
      assert.equal(body.missing, undefined)
    })

    test('serves one coherent detail-state cut at its own revision and matches live history pages when head revisions diverge', async () => {
      const head = stateOf() as import('../../src/host/foldState').TimelineState
      head.detailRev = (head.detailRev ?? 0) + 50
      const shadow = {...richState(), detailRev: 41}
      const fake = liveFake(head, undefined, {detailState: async () => shadow})
      watchHistoryChannel(fake.ctx, BOUNDS, {detailState: async () => shadow})
      const body = (await call(fake.routes.get(FACTS_ROUTE)!, {sessionId: 's1', parts: ['head', 'series', 'nodes']})).value as Record<string, unknown>
      assert.equal(body.rev, 41, 'the served revision is the revision of the detail cut')
      assert.equal(body.missing, undefined)
      const parts = body.parts as Record<string, unknown>
      assert.equal('nodes' in parts, true)
      assert.equal((parts.series as {seq: number}[])[0]?.seq, shadow.requests[0]?.seq)
      assert.equal((parts.head as {detailRev?: number}).detailRev, 41)
      const page = (await postJson(fake.routes.get(HISTORY_ROUTE)!, HISTORY_ROUTE, {sessionId: 's1', part: 'requests', limit: 10})).value as {rev: number}
      assert.equal(page.rev, body.rev, 'live facts and live history pages agree on the shadow revision')
    })

    test('series carries the full request breakdown for the timeline and per-step composition', async () => {
      const head = stateOf() as import('../../src/host/foldState').TimelineState
      const fullRequests = [
        {seq: 1, time: 1, total: 10, turn: 1, step: 0, system: 2, tools: 3, user: 4, inject: 0, assistant: 5, tool: 6, prompt: 9},
        {seq: 2, time: 2, total: 20, turn: 1, step: 1, system: 2, tools: 3, user: 4, inject: 0, assistant: 10, tool: 11},
      ]
      const fake = liveFake(head, undefined, {detailState: async () => ({...head, requests: fullRequests as never})})
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['head', 'series']})).value as Record<string, unknown>
      const series = (body.parts as {series: Record<string, unknown>[]}).series
      assert.equal(series.length, 2)
      assert.deepEqual(series[0], fullRequests[0], 'the timeline needs the category buckets, not the trimmed total')
      assert.deepEqual(series[1], fullRequests[1])
    })

    test('serves series from the full detail state, not the trimmed head window', async () => {
      const head = stateOf() as import('../../src/host/foldState').TimelineState
      const detailState = {
        ...head,
        requests: Array.from({length: 5}, (_, i) => ({seq: i + 1, time: i, total: i + 1, turn: 1, step: i, system: 1, tools: 1, user: 1, inject: 0, assistant: 1, tool: 1})) as never,
      }
      const fake = liveFake(head, undefined, {detailState: async () => detailState})
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['head', 'series']})).value as Record<string, unknown>
      const parts = body.parts as Record<string, unknown>
      assert.equal((parts.series as unknown[]).length, 5, 'the timeline series needs the full request history')
      assert.equal(
        (parts.head as {current: {total: number}}).current.total,
        head.sums.user + head.systemTokens + head.toolsTokens + head.sums.inject + head.sums.skill + head.sums.assistant + head.sums.tool,
      )
      assert.equal(body.missing, undefined)
    })

    test('answers null instead of a head-trimmed series when the live detail companion is unavailable', async () => {
      const fake = liveFake(stateOf())
      assert.equal((await call(fake.routes.get(FACTS_ROUTE)!, {sessionId: 's1', parts: ['series']})).value, null)
      assert.equal((await call(fake.routes.get(FACTS_ROUTE)!, {sessionId: 's1'})).value, null)
      assert.equal((await call(fake.routes.get(FACTS_ROUTE)!, {sessionId: 's1', parts: ['head']})).value !== null, true)
    })

    test('serves recent and the tooltip brief from the bounded panel fold', async () => {
      const requests = panelRequests()
      const head = {...(stateOf() as TimelineState), requests: requests as never}
      const events = [
        {seq: 4, time: 4, kind: 'compaction', tokens: 3},
        {seq: 6, time: 6, kind: 'inject', sub: 'skill', name: 'tdd'},
        {seq: 8, time: 8, kind: 'prune'},
      ]
      const panel = {
        ...head,
        requests: requests as never,
        events: events as never,
        surface: [
          {seq: 1, cat: 'user', tokens: 1, text: 'Open'},
          {seq: 2, cat: 'tool', tokens: 1, tool: 'read'},
          {seq: 3, cat: 'assistant', tokens: 1, calls: ['read']},
          {seq: 4, cat: 'skill', tokens: 1, skill: 'tdd'},
          {seq: 5, cat: 'assistant', tokens: 1, calls: ['read']},
        ] as never,
      }
      let detailReads = 0
      const fake = liveFake(head, undefined, {
        detailState: async () => {
          detailReads++
          return {...head, requests: requests as never, events: events as never, detailRev: head.detailRev ?? 0} as never
        },
        recentState: async () => panel as never,
      })
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['recent'], window: {requestsTail: 2}})).value as Record<string, unknown>
      const recent = (body.parts as {recent: {requests: {seq: number}[]; events: {seq: number; turn?: number}[]}}).recent
      assert.deepEqual(
        recent.requests.map(row => row.seq),
        [5, 7],
      )
      assert.deepEqual(
        recent.events.map(event => event.seq),
        [6, 8],
        'the baseline sequence and everything before it stay out',
      )
      assert.equal('turn' in recent.events[0], false, 'the panel reads step granularity, so the window events stay raw')
      assert.equal(body.missing, undefined)
      const brief = (await call(fake.captured, {sessionId: 's1', parts: ['brief'], window: {requestsTail: 2}})).value as Record<string, unknown>
      const rows = (brief.parts as {brief: {seq: number; inputs: {seq: number}[]; response?: {tag?: string}}[]}).brief
      assert.deepEqual(
        rows.map(row => row.seq),
        [5, 7],
      )
      assert.deepEqual(
        rows[0].inputs.map(node => node.seq),
        [4],
      )
      assert.equal(rows[0].response?.tag, 'read')
      assert.equal(detailReads, 0, 'the Session panel never materializes the full fold')
    })

    test('serves per-step stacked blocks in the recent part and omits empty block maps', async () => {
      const requests = [
        {seq: 10, time: 10, total: 90, turn: 1, step: 1, system: 10, tools: 10, user: 0, inject: 0, skill: 0, assistant: 50, tool: 20},
        {seq: 20, time: 20, total: 160, turn: 1, step: 2, system: 10, tools: 10, user: 0, inject: 0, skill: 0, assistant: 80, tool: 60},
        {seq: 30, time: 30, total: 180, turn: 1, step: 3, system: 10, tools: 10, user: 10, inject: 20, skill: 0, assistant: 80, tool: 60},
      ]
      const base = stateOf() as TimelineState
      const head = {...base, requests: requests as never}
      const panel = {
        ...head,
        surface: [
          {seq: 10, cat: 'assistant', tokens: 30},
          {seq: 12, cat: 'tool', tokens: 15},
          {seq: 14, cat: 'tool', tokens: 25},
          {seq: 25, cat: 'user', tokens: 10},
        ] as never,
        systems: [{seq: 22, time: 22, tokens: 20}] as never,
      }
      const fake = liveFake(head, undefined, {recentState: async () => panel as never})
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['recent'], window: {requestsTail: 3}})).value as Record<string, unknown>
      const recent = (body.parts as {recent: {blocks?: Record<number, {key: string; color: string; value: number}[]>}}).recent
      assert.deepEqual(recent.blocks?.[20], [
        {key: 'assistant', color: 'var(--color-blue-500)', value: 30},
        {key: 'tool', color: 'var(--color-teal-500)', value: 15},
        {key: 'tool', color: 'var(--color-teal-500)', value: 25},
      ])
      assert.deepEqual(
        recent.blocks?.[30].map(block => block.key),
        ['user', 'inject'],
      )
      const one = (await call(fake.captured, {sessionId: 's1', parts: ['recent'], window: {requestsTail: 1}})).value as Record<string, unknown>
      const single = (one.parts as {recent: {requests: {seq: number}[]; blocks?: unknown}}).recent
      assert.deepEqual(
        single.requests.map(row => row.seq),
        [30],
      )
      assert.equal('blocks' in single, false)
    })

    test('reads contextHeaders seqs for tools block anchors on live sessions and header seqs on cold sessions', async () => {
      const requests = [
        {seq: 10, time: 10, total: 50, turn: 1, step: 1, system: 10, tools: 10, user: 0, inject: 0, skill: 0, assistant: 30, tool: 0},
        {seq: 20, time: 20, total: 110, turn: 1, step: 2, system: 10, tools: 50, user: 0, inject: 20, skill: 0, assistant: 30, tool: 0},
      ]
      const base = stateOf() as TimelineState
      const head = {...base, requests: requests as never}
      const panel = {...head, surface: [{seq: 13, cat: 'inject', tokens: 20}] as never}
      const customGates = {
        live: true,
        retain() {},
        stateOf(_session: unknown, key: string): unknown {
          if (key === 'contextHeaders') return {headers: [{seq: 12}, {seq: 12.5}, {seq: 'x'}, null, 42]}
          return head
        },
      }
      const fake = liveFake(head, undefined, {recentState: async () => panel as never, gates: customGates})
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['recent'], window: {requestsTail: 2}})).value as Record<string, unknown>
      const recent = (body.parts as {recent: {blocks?: Record<number, {key: string; value: number}[]>}}).recent
      assert.deepEqual(
        recent.blocks?.[20].map(block => block.key),
        ['tools', 'inject'],
      )

      const noArrayGates = {...customGates, stateOf: (_s: unknown, key: string) => (key === 'contextHeaders' ? {} : head)}
      const fake2 = liveFake(head, undefined, {recentState: async () => panel as never, gates: noArrayGates})
      const body2 = (await call(fake2.captured, {sessionId: 's1', parts: ['recent'], window: {requestsTail: 2}})).value as Record<string, unknown>
      const recent2 = (body2.parts as {recent: {blocks?: Record<number, {key: string; value: number}[]>}}).recent
      assert.deepEqual(
        recent2.blocks?.[20].map(block => block.key),
        ['inject', 'tools'],
      )

      const {fake: coldFake} = coldCtx({revision: 'r1'})
      watchFactsChannel(coldFake.ctx, BOUNDS, {coldReads: OPEN_GATE})
      const coldRecent = (await call(coldFake.captured, {sessionId: 'cold-s', parts: ['recent']})).value as Record<string, unknown>
      const coldParts = coldRecent.parts as {recent: {requests: unknown[]}}
      assert.equal(coldParts.recent.requests.length, 1)
      const coldHead = (await call(coldFake.captured, {sessionId: 'cold-s', parts: ['head']})).value as Record<string, unknown>
      assert.equal('recent' in (coldHead.parts as object), false)
    })

    test("serves the bounded recent fold when its detail revision diverges from the live head's revision", async () => {
      const requests = panelRequests()
      const base = stateOf() as TimelineState
      const head = {...base, requests: requests as never, detailRev: 12}
      const recent = {...base, requests: requests as never, detailRev: 10}
      const fake = liveFake(head, undefined, {recentState: async () => recent})
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['recent', 'brief'], window: {requestsTail: 2}})).value as {
        parts: {recent: {requests: {seq: number}[]}; brief: unknown[]}
        missing?: string[]
      }
      assert.equal(body.missing, undefined)
      assert.deepEqual(
        body.parts.recent.requests.map(row => row.seq),
        [5, 7],
      )
      assert.ok(Array.isArray(body.parts.brief), 'the tooltip brief rides the same bounded fold')
    })

    test('reports recent missing when the bounded fold lags the live request cut', async () => {
      const requests = panelRequests()
      const base = stateOf() as TimelineState
      const head = {...base, requests: requests as never}
      const stale = {...base, requests: requests.slice(0, 3) as never}
      const fake = liveFake(head, undefined, {recentState: async () => stale})
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['recent']})).value as {parts: {recent: unknown}; missing?: string[]}
      assert.deepEqual(body.missing, ['recent'])
    })

    test('serves an empty bounded window for a session without requests', async () => {
      const empty = createTimelineState()
      const fake = liveFake(empty, undefined, {recentState: async () => empty})
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['recent']})).value as {parts: {recent: unknown}; missing?: string[]}
      assert.equal(body.missing, undefined)
      assert.deepEqual(body.parts.recent, {requests: [], events: []})
    })

    test('treats a failed panel fold read as a missing recent window', async () => {
      const fake = liveFake(stateOf(), undefined, {
        recentState: async () => {
          throw new Error('panel fold down')
        },
      })
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['recent']})).value as Record<string, unknown>
      assert.deepEqual(body.missing, ['recent'])
      assert.deepEqual((body.parts as {recent: unknown}).recent, {requests: [], events: []})
    })

    test('keeps recent and brief missing when an explicit panel fold is unavailable', async () => {
      const head = stateOf() as TimelineState
      const requests = [{seq: 1, time: 1, total: 3, turn: 1, step: 0, system: 1, tools: 1, user: 1, inject: 0, assistant: 1, tool: 0}]
      const fake = liveFake(head, undefined, {detailState: async () => ({...head, requests: requests as never, detailRev: head.detailRev ?? 0}) as never, recentState: async () => null})
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['recent']})).value as Record<string, unknown>
      assert.deepEqual(body.missing, ['recent'])
      assert.deepEqual((body.parts as {recent: unknown}).recent, {requests: [], events: []})
      const brief = (await call(fake.captured, {sessionId: 's1', parts: ['brief']})).value as {parts: Record<string, unknown>; missing?: string[]}
      assert.deepEqual(brief.missing, ['brief'], 'the tooltip never falls back to the full fold')
      assert.equal(brief.parts.brief, undefined)
    })

    test('reports recent as missing when the head state has no detail companion', async () => {
      const fake = liveFake(createTimelineState())
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['recent']})).value as Record<string, unknown>
      assert.deepEqual(body.missing, ['recent'])
      assert.deepEqual((body.parts as {recent: unknown}).recent, {requests: [], events: []})
    })

    test('omits detail parts and reports them as missing when no detail state is available', async () => {
      const absent = liveFake(stateOf())
      const absentBody = (await call(absent.captured, {sessionId: 's1', parts: ['nodes', 'missing-part']})).value as Record<string, unknown>
      assert.deepEqual(absentBody.missing, ['nodes'])
      const nullRead = liveFake(stateOf(), undefined, {detailState: async () => null})
      assert.deepEqual(((await call(nullRead.captured, {sessionId: 's1', parts: ['nodes']})).value as Record<string, unknown>).missing, ['nodes'])
      const throwing = liveFake(stateOf(), undefined, {
        detailState: async () => {
          throw new Error('shadow down')
        },
      })
      assert.deepEqual(((await call(throwing.captured, {sessionId: 's1', parts: ['nodes']})).value as Record<string, unknown>).missing, ['nodes'])
    })

    test('a command window reports its own floor so the client can page the dropped gap', async () => {
      const head = stateOf() as import('../../src/host/foldState').TimelineState
      const full = {...richState(), commandsFloor: undefined, commands: [1, 2, 3, 4, 5].map(seq => ({seq, time: seq, tool: 'bash', cmd: 'ls', start: seq, status: 'completed', err: false})) as never}
      const fake = liveFake(head, undefined, {detailState: async () => ({...full, detailRev: head.detailRev ?? 0})})
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['commands'], window: {commandsTail: 2}})).value as Record<string, unknown>
      const commands = (body.parts as {commands: {commands: {seq: number}[]; commandsFloor?: number}}).commands
      assert.deepEqual(
        commands.commands.map(rec => rec.seq),
        [4, 5],
      )
      assert.equal(commands.commandsFloor, 3, 'the client must page from the last dropped command, not the state floor')
      const fullBody = (await call(fake.captured, {sessionId: 's1', parts: ['commands'], window: {commandsTail: 5}})).value as Record<string, unknown>
      assert.equal((fullBody.parts as {commands: {commandsFloor?: number}}).commands.commandsFloor, undefined, 'a full window needs no window floor')
    })

    test('derives window defaults and caps from the configured fold bounds', async () => {
      const head = stateOf() as import('../../src/host/foldState').TimelineState
      const full = {
        ...richState(),
        fileOpsFloor: undefined,
        commandsFloor: undefined,
        requests: [1, 2, 3].map(seq => ({seq, time: seq, total: seq, turn: 1, step: seq, system: 1, tools: 1, user: 1, inject: 0, assistant: 1, tool: 1})) as never,
        events: [1, 2, 3, 4].map(seq => ({seq, time: seq, kind: 'inject', form: 'context'})) as never,
        fileOps: [1, 2, 3].map(seq => ({seq, path: `x${seq}`, kind: 'read', tool: 'read', err: false, added: 0, removed: 0})) as never,
        commands: [1, 2, 3].map(seq => ({seq, time: seq, tool: 'bash', cmd: 'ls', start: seq, status: 'completed', err: false})) as never,
      }
      const bounds = {...BOUNDS, maxRequestSteps: 2, maxEvents: 2, maxFileOps: 2, maxCommands: 2, maxNodes: 2}
      const fake = liveFake(head, undefined, {detailState: async () => ({...full, detailRev: head.detailRev ?? 0})}, bounds)
      const body = (await call(fake.captured, {sessionId: 's1', parts: ['requests', 'events', 'files', 'commands']})).value as Record<string, unknown>
      const parts = body.parts as {requests: unknown[]; events: unknown[]; files: {fileOps: {seq: number}[]; fileOpsFloor?: number}; commands: {commands: {seq: number}[]; commandsFloor?: number}}
      assert.equal(parts.requests.length, 2)
      assert.equal(parts.events.length, 2)
      assert.deepEqual(
        parts.files.fileOps.map(rec => rec.seq),
        [2, 3],
      )
      assert.equal(parts.files.fileOpsFloor, 1)
      assert.deepEqual(
        parts.commands.commands.map(rec => rec.seq),
        [2, 3],
      )
      assert.equal(parts.commands.commandsFloor, 1)
      const huge = (await call(fake.captured, {sessionId: 's1', parts: ['commands'], window: {commandsTail: 9_999}})).value as Record<string, unknown>
      assert.equal((huge.parts as {commands: {commands: unknown[]}}).commands.commands.length, 2, 'a requested tail clamps to the configured bound')
    })

    test('clamps and defaults the requested window', async () => {
      const head = stateOf() as import('../../src/host/foldState').TimelineState
      const fake = liveFake(head, undefined, {detailState: async () => ({...richState(), detailRev: head.detailRev ?? 0})})
      const clamped = (await call(fake.captured, {sessionId: 's1', parts: ['nodes', 'spans'], window: {nodesTail: -5, spansTail: 99999, requestsTail: 'bad', eventsTail: Number.NaN}})).value as Record<
        string,
        unknown
      >
      const nodes = (clamped.parts as Record<string, unknown>).nodes as {nodes: {seq: number}[]; droppedNodes: number}
      assert.equal(nodes.droppedNodes, 3)
      assert.deepEqual(
        nodes.nodes.map(n => n.seq),
        [4, 5],
      )
      assert.equal(((clamped.parts as Record<string, unknown>).spans as unknown[]).length, 2)
      const nonWindow = (await call(fake.captured, {sessionId: 's1', parts: ['spans'], window: 42})).value as Record<string, unknown>
      assert.equal(((nonWindow.parts as Record<string, unknown>).spans as unknown[]).length, 2)
    })
  })

  describe('cold sessions', () => {
    test('returns null without an observation face and when the cold gate skips the read', async () => {
      const noQuery = fakeCtx({connection: connectionOf()})
      watchFactsChannel(noQuery.ctx, BOUNDS)
      assert.equal((await call(noQuery.captured, {sessionId: 's2'})).value, null)

      const {fake} = coldCtx({revision: 'r1'})
      watchFactsChannel(fake.ctx, BOUNDS, {coldReads: SKIP_GATE})
      assert.equal((await call(fake.captured, {sessionId: 's2'})).value, null)
    })

    test('folds the log, caches state per revision and reuses it on the next call', async () => {
      const cache = {
        cachedSnapshot: (header: unknown, keys: readonly string[]) => {
          assert.deepEqual(header, {id: 's2'})
          assert.deepEqual(keys, ['sessionStats', 'tokenUsage', 'contextBreakdown'])
          return {asOfSeq: 2, values: {sessionStats: {turns: 1}, tokenUsage: {totals: {}}}}
        },
      }
      const {fake, calls, disposed} = coldCtx({revision: 'r1', header: {id: 's2'}, cache})
      watchFactsChannel(fake.ctx, BOUNDS, {coldReads: OPEN_GATE})
      const body = await call(fake.captured, {sessionId: 's2', parts: ['head', 'series', 'stats']})
      const value = body.value as Record<string, unknown>
      assert.equal(value.live, false)
      assert.equal(value.asOfSeq, 2)
      assert.equal((value.parts as Record<string, unknown>).stats !== undefined, true)
      assert.equal((await call(fake.captured, {sessionId: 's2', parts: ['head', 'stats']})).value !== null, true)
      const headOnly = (await call(fake.captured, {sessionId: 's2', parts: ['head']})).value as Record<string, unknown>
      assert.deepEqual(Object.keys(headOnly.parts as Record<string, unknown>), ['head'])
      assert.equal(calls(), 3, 'the revision is re-read before the cached state is reused')
      assert.equal(disposed(), true)
    })

    test('rejects a non-array cold log without a revision', async () => {
      const {fake} = coldCtx({events: {not: 'events'}})
      watchFactsChannel(fake.ctx, BOUNDS, {coldReads: OPEN_GATE})
      assert.equal((await call(fake.captured, {sessionId: 's2'})).value, null)
    })

    test('reuses the cold state when the persistence wrapper object changes but its identity does not', async () => {
      const events = [...EVENTS]
      const {fake} = coldCtx({events, persistenceWrapper: true})
      watchFactsChannel(fake.ctx, BOUNDS, {coldReads: OPEN_GATE})
      const first = (await call(fake.captured, {sessionId: 's2', parts: ['head']})).value as Record<string, unknown>
      assert.equal((first.parts as {head: {lastUser?: string}}).head.lastUser, 'hi')
      events.push(userMessage(4, [{type: 'text', text: 'next'}], {kind: 'user'}))
      const advanced = (await call(fake.captured, {sessionId: 's2', parts: ['head']})).value as Record<string, unknown>
      assert.equal((advanced.parts as {head: {lastUser?: string}}).head.lastUser, 'next')
    })

    test('caches an empty cold log under the empty cursor', async () => {
      const {fake} = coldCtx({events: []})
      watchFactsChannel(fake.ctx, BOUNDS, {coldReads: OPEN_GATE})
      const first = (await call(fake.captured, {sessionId: 's2', parts: ['head']})).value as Record<string, unknown>
      assert.equal((first.parts as {head: {ok?: boolean}}).head.ok, true)
      const second = (await call(fake.captured, {sessionId: 's2', parts: ['head']})).value as Record<string, unknown>
      assert.equal((second.parts as {head: {ok?: boolean}}).head.ok, true)
    })

    test('evicts the oldest cached states once the bound is exceeded', async () => {
      const {fake, calls} = coldCtx({revision: 'r0'})
      watchFactsChannel(fake.ctx, BOUNDS, {coldReads: OPEN_GATE})
      for (let i = 0; i < 5; i++) assert.equal((await call(fake.captured, {sessionId: `s${i}`})).value !== null, true)
      assert.equal(calls(), 5)
    })

    test('reuses an observation without a revision until the cold log advances', async () => {
      const events = [...EVENTS]
      const {fake} = coldCtx({events})
      watchFactsChannel(fake.ctx, BOUNDS, {coldReads: OPEN_GATE})
      const first = (await call(fake.captured, {sessionId: 's2', parts: ['head']})).value as Record<string, unknown>
      assert.equal((first.parts as {head: {lastUser?: string}}).head.lastUser, 'hi')
      const repeat = (await call(fake.captured, {sessionId: 's2', parts: ['head']})).value as Record<string, unknown>
      assert.equal((repeat.parts as {head: {lastUser?: string}}).head.lastUser, 'hi')
      events.push({type: 'unknown', time: 1} as never)
      const tail = (await call(fake.captured, {sessionId: 's2', parts: ['head']})).value as Record<string, unknown>
      assert.equal((tail.parts as {head: {lastUser?: string}}).head.lastUser, 'hi')
      events.push(userMessage(4, [{type: 'text', text: 'next'}], {kind: 'user'}))
      const advanced = (await call(fake.captured, {sessionId: 's2', parts: ['head']})).value as Record<string, unknown>
      assert.equal((advanced.parts as {head: {lastUser?: string}}).head.lastUser, 'next', 'a longer log must invalidate the cold cursor cache')
    })

    test('folds without reading kernel stats when only head is requested', async () => {
      const {fake} = coldCtx({revision: 'r9'})
      watchFactsChannel(fake.ctx, BOUNDS, {coldReads: OPEN_GATE})
      const body = (await call(fake.captured, {sessionId: 's9', parts: ['head']})).value as Record<string, unknown>
      assert.deepEqual(Object.keys(body.parts as Record<string, unknown>), ['head'])
    })

    test('rejects an observation whose events are not an array', async () => {
      const {fake} = coldCtx({events: {not: 'events'}, revision: 'r1'})
      watchFactsChannel(fake.ctx, BOUNDS, {coldReads: OPEN_GATE})
      assert.equal((await call(fake.captured, {sessionId: 's2'})).value, null)
    })

    test('tolerates a missing, throwing or malformed kernel cache read', async () => {
      for (const cache of [
        undefined,
        {
          cachedSnapshot: () => {
            throw new Error('cache down')
          },
        },
        {cachedSnapshot: () => ({values: {other: 'value'}})},
        {cachedSnapshot: () => ({asOfSeq: Number.NaN, values: {sessionStats: {turns: 0}}})},
      ]) {
        const {fake} = coldCtx({revision: 'r1', header: {id: 's2'}, ...(cache === undefined ? {} : {cache})})
        watchFactsChannel(fake.ctx, BOUNDS, {coldReads: OPEN_GATE})
        const body = (await call(fake.captured, {sessionId: 's2'})).value as Record<string, unknown>
        assert.equal(body !== null, true)
      }
    })

    test('turns an observation failure into a gateway error', async () => {
      const withError = coldCtx({throwOnObserve: true})
      watchFactsChannel(withError.fake.ctx, BOUNDS, {coldReads: OPEN_GATE})
      assert.equal(((await call(withError.fake.captured, {sessionId: 's2'})).error as {code: string}).code, 'gateway/internal')
      const withString = coldCtx({throwOnObserve: true, throwValue: 'observe exploded'})
      watchFactsChannel(withString.fake.ctx, BOUNDS, {coldReads: OPEN_GATE})
      const body = await call(withString.fake.captured, {sessionId: 's2'})
      assert.equal((body.error as {message: string}).message, 'observe exploded')
    })
  })

  describe('cold state idle sweep', () => {
    test('drops the cached fold after inactivity and refolds the next read', async () => {
      const {fake, calls} = coldCtx({revision: 'r1', header: {id: 's2'}})
      watchFactsChannel(fake.ctx, BOUNDS, {coldReads: OPEN_GATE, idleSweepMs: 20})
      const first = await call(fake.captured, {sessionId: 's2', parts: ['head']})
      assert.equal(first.ok, true)
      await new Promise(resolve => setTimeout(resolve, 120))
      const second = await call(fake.captured, {sessionId: 's2', parts: ['head']})
      assert.equal(second.ok, true, 'the swept route still serves the next read')
      assert.equal(calls(), 2)
    })

    test('dispose clears the armed sweep timer', async () => {
      const {fake} = coldCtx({revision: 'r1'})
      watchFactsChannel(fake.ctx, BOUNDS, {idleSweepMs: 10})
      await call(fake.captured, {sessionId: 's2', parts: ['head']})
      fake.dispose()
      assert.doesNotThrow(() => {
        fake.dispose()
      })
    })
  })
})
