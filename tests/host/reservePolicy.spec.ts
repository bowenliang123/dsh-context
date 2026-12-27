import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {resolveBounds} from '../../src/host/config'
import {DETAIL_ROUTE, watchDetailChannel} from '../../src/host/detail'
import type {DetailShadow} from '../../src/host/detailShadow'
import {FACTS_ROUTE, watchFactsChannel} from '../../src/host/facts'
import {HEADS_ROUTE, watchHeadsChannel} from '../../src/host/headsRoute'
import {materializedSessionOf, type HeaderFacts, type HostSession} from '../../src/host/overviewCorpus'
import {createReserveSource, withDetailReservePolicy, withReservePolicy, type ReserveSource} from '../../src/host/reservePolicy'
import {contextTimelineSchema, createContextTimelineDefinition, TIMELINE_STATE_VERSION} from '../../src/host/timeline'
import type {CompactReservePolicy} from '../../src/shared/types'
import {RESERVE_POLICY_CURRENT} from '../reservePolicyFixtures'
import {connectionOf, fakeCtx, observationOf, postJson} from './helpers/ctx'
import {assistantMessage, header, userMessage} from './helpers/events'
import {materializedCache} from './helpers/materialized'
import {driveTimeline} from './helpers/projection'

const absentSession = (): undefined => {}

const EVENTS = [
  header(1, {model: 'deepseek-v4-flash', provider: 'deepseek'}),
  userMessage(2, [{type: 'text', text: 'hi'}], {kind: 'user'}),
  assistantMessage(3, {turn: 1, step: 0, usage: {inputTokens: 10, outputTokens: 5}}),
]

function sourceOf(engine: unknown, throwing = false): ReturnType<typeof createReserveSource> {
  const fake = fakeCtx(
    {compaction: engine},
    throwing
      ? {
          serviceGetters: {
            compaction: () => {
              throw new Error('hostile get')
            },
          },
        }
      : {},
  )
  return createReserveSource(fake.ctx)
}

function storeCtxOf(store: unknown): ReturnType<typeof createReserveSource> {
  const fake = fakeCtx({})
  Object.assign(fake.ctx, {reflect: {store}})
  return createReserveSource(fake.ctx)
}

function providerStoreEntry(value: unknown, get?: unknown): Record<string, unknown> {
  return {name: 'compaction', ctx: get === undefined ? {get: () => value} : {get}, value}
}

function engineWith(cfg: unknown): {compactIfNeeded: () => void; config: unknown} {
  return {compactIfNeeded: () => {}, config: cfg}
}

describe('reservePolicy host source', () => {
  test('derives deductOutput from config retainTail shape per read without version gating', () => {
    const holder: {engine: unknown} = {engine: engineWith({thresholdRatio: 0.8, headroomTokens: 65_536})}
    const fake = fakeCtx({}, {serviceGetters: {compaction: () => holder.engine}})
    const live = createReserveSource(fake.ctx)
    const legacy = live.read('deepseek', 'm')
    assert.equal(legacy.deductOutput, true)
    assert.equal(legacy.retainGuardTailOnly, false)
    assert.equal(legacy.thresholdRatio, 0.8)
    assert.equal(legacy.headroomTokens, 65_536)
    holder.engine = engineWith({thresholdRatio: 0.9, headroomTokens: 32_768, retainTail: false})
    const nextGen = live.read('deepseek', 'm')
    assert.equal(nextGen.deductOutput, false)
    assert.equal(nextGen.retainGuardTailOnly, true)
    assert.equal(nextGen.thresholdRatio, 0.9)
    assert.equal(nextGen.headroomTokens, 32_768)
    holder.engine = engineWith({retainTail: true})
    assert.equal(live.read('deepseek', 'm').retainTail, true)
    assert.equal(createReserveSource(fakeCtx({}).ctx).read('deepseek', 'm').deductOutput, true)
  })

  test('falls back cleanly when compaction service, engine method or config shape is absent or hostile', () => {
    for (const engine of [undefined, null, 42, 'x', [], {}, {compactIfNeeded: 1}, {compactIfNeeded() {}}, engineWith(null), engineWith([])]) {
      const policy = sourceOf(engine).read('p', 'm')
      assert.equal(policy.deductOutput, true)
      assert.equal(policy.thresholdRatio, 0.8)
      assert.equal(policy.headroomTokens, 65_536)
      assert.equal(policy.retainGuardTailOnly, false)
      assert.equal(policy.maxTokens, 65_536)
      assert.equal(policy.minSummaryTokens, 16_384)
      assert.equal(policy.summaryProviderSet, false)
      assert.equal(policy.retainRatio, 0.16)
      assert.equal(policy.retainTail, false)
      assert.equal(policy.autoEnabled, true)
    }
    const thrown = sourceOf(undefined, true).read('p', 'm')
    assert.equal(thrown.thresholdRatio, 0.8)
  })

  test('reads active preset compaction providers from the reflect store and skips inactive or hostile entries', () => {
    assert.equal(storeCtxOf(undefined).read('p', 'm').deductOutput, true)
    const noStoreFake = fakeCtx({})
    Object.assign(noStoreFake.ctx, {reflect: null})
    assert.equal(createReserveSource(noStoreFake.ctx).read('p', 'm').deductOutput, true)

    const raw: {[key: symbol]: unknown} = {
      [Symbol('s1')]: null,
      [Symbol('s2')]: {name: 'tools', ctx: {get: () => engineWith({thresholdRatio: 0.12, retainTail: false})}},
      [Symbol('s3')]: providerStoreEntry(engineWith({thresholdRatio: 0.13, retainTail: false}), 'not-a-function'),
      [Symbol('s4')]: {name: 'compaction', value: engineWith({thresholdRatio: 0.14, retainTail: false})},
      [Symbol('s5')]: providerStoreEntry(undefined),
      [Symbol('s6')]: providerStoreEntry({compactIfNeeded: 1, config: {thresholdRatio: 0.15}}),
      [Symbol('s7')]: {
        name: 'compaction',
        get ctx(): unknown {
          throw new Error('hostile ctx getter')
        },
      },
      [Symbol('s8')]: {
        name: 'compaction',
        ctx: {
          get: () => {
            throw new Error('teardown raced')
          },
        },
      },
      [Symbol('s9')]: providerStoreEntry(engineWith({thresholdRatio: 0.87, headroomTokens: 21_000, retainTail: false})),
      [Symbol('s10')]: providerStoreEntry(engineWith({thresholdRatio: 0.55, retainTail: true})),
    }
    Object.assign(raw, {stringKey: providerStoreEntry(engineWith({thresholdRatio: 0.11, retainTail: false}))})
    const policy = storeCtxOf(raw).read('p', 'm')
    assert.equal(policy.deductOutput, false)
    assert.equal(policy.thresholdRatio, 0.87)
    assert.equal(policy.headroomTokens, 21_000)

    const nonActiveOnly = storeCtxOf({[Symbol('x')]: providerStoreEntry(undefined), [Symbol('y')]: providerStoreEntry(undefined, () => {})}).read('p', 'm')
    assert.equal(nonActiveOnly.thresholdRatio, 0.8)
    assert.equal(nonActiveOnly.headroomTokens, 65_536)
    assert.equal(storeCtxOf({}).read('p', 'm').thresholdRatio, 0.8)
    assert.equal(storeCtxOf({[Symbol('d')]: providerStoreEntry(engineWith({}), () => null)}).read('p', 'm').deductOutput, true)

    const throwingReflect = fakeCtx({})
    Object.defineProperty(throwingReflect.ctx, 'reflect', {
      get() {
        throw new Error('hostile reflect')
      },
    })
    assert.equal(createReserveSource(throwingReflect.ctx).read('p', 'm').thresholdRatio, 0.8)
  })

  test('merges top-level config and first matching modelPolicies override with exact retention priority', () => {
    const cfg = {
      thresholdRatio: 0.88,
      headroomTokens: 40_000,
      maxTokens: 50_000,
      minSummaryTokens: 10_000,
      summarizationProvider: '',
      retainTail: true,
      retainTokens: 5_000,
      modelPolicies: [
        null,
        [],
        'bad',
        {provider: 'other', model: 'm1', thresholdRatio: 0.1},
        {provider: 'p1', model: 'm1', thresholdRatio: 0.7, headroomTokens: 1_000, maxTokens: 4_096, minSummaryTokens: 2_048, summarizationProvider: 'summarizer', retainTail: false, retainRatio: 0.05},
        {provider: 'p1', model: 'm1', thresholdRatio: 0.6},
      ],
    }
    const policy = sourceOf(engineWith(cfg)).read('p1', 'm1')
    assert.deepEqual(policy, {
      thresholdRatio: 0.7,
      headroomTokens: 1_000,
      deductOutput: false,
      retainGuardTailOnly: true,
      retainTail: false,
      maxTokens: 4_096,
      minSummaryTokens: 2_048,
      summaryProviderSet: true,
      retainRatio: 0.05,
      autoEnabled: true,
    })
    assert.equal(sourceOf(engineWith({...cfg, auto: false})).read('p1', 'm1').autoEnabled, false)
    assert.equal('retainTokens' in policy, false)
    const other = sourceOf(engineWith(cfg)).read('other', 'm1')
    assert.equal(other.thresholdRatio, 0.1)
    assert.equal(other.summaryProviderSet, false)
    assert.equal(other.retainTokens, 5_000)
    assert.equal(other.retainTail, true)
    const fallbackTarget = sourceOf(engineWith(cfg)).read('unknown', 'm1')
    assert.equal(fallbackTarget.thresholdRatio, 0.88)
    assert.equal(fallbackTarget.retainTokens, 5_000)
    assert.equal(fallbackTarget.summaryProviderSet, false)
  })

  test('guards invalid numeric and retention fields per field without throwing or emitting schema-invalid values', () => {
    const hostileCfg = {
      thresholdRatio: Number.NaN,
      headroomTokens: 1.5,
      maxTokens: 0,
      minSummaryTokens: -2,
      summarizationProvider: 123,
      retainTail: 'yes',
      modelPolicies: 'not-array',
      retainTokens: -3,
    }
    const hostile = sourceOf(engineWith(hostileCfg)).read(undefined, undefined)
    assert.equal(hostile.thresholdRatio, 0.8)
    assert.equal(hostile.headroomTokens, 65_536)
    assert.equal(hostile.maxTokens, 65_536)
    assert.equal(hostile.minSummaryTokens, 16_384)
    assert.equal(hostile.summaryProviderSet, false)
    assert.equal(hostile.retainTail, false)
    assert.equal(hostile.retainGuardTailOnly, false)
    assert.equal(hostile.retainRatio, 0.16)
    assert.equal('retainTokens' in hostile, false)

    const zeroRatio = sourceOf(engineWith({thresholdRatio: 0, headroomTokens: -1, maxTokens: 4_096, minSummaryTokens: undefined, retainRatio: 0, retainTail: false})).read('a', 'b')
    assert.equal(zeroRatio.thresholdRatio, 0.9)
    assert.equal(zeroRatio.headroomTokens, 32_768)
    assert.equal(zeroRatio.minSummaryTokens, 4_096)
    assert.equal(zeroRatio.retainRatio, 0)

    const cfgFallback = {
      retainTail: false,
      retainRatio: 0.3,
      thresholdRatio: 'bad',
      headroomTokens: 'bad',
      maxTokens: 'bad',
      minSummaryTokens: 'bad',
      modelPolicies: [{provider: 'p', model: 'm', retainTokens: 1.5, retainRatio: 0.2}],
    }
    const p1 = sourceOf(engineWith(cfgFallback)).read('p', 'm')
    assert.equal(p1.retainRatio, 0.3)
    assert.equal('retainTokens' in p1, false)
    assert.equal(p1.thresholdRatio, 0.9)
    assert.equal(p1.maxTokens, 65_536)

    const ratioOverride = {thresholdRatio: Infinity, modelPolicies: [{provider: 'p', model: 'm', retainRatio: -0.5}], retainRatio: 0.3}
    const p2 = sourceOf(engineWith(ratioOverride)).read('p', 'm')
    assert.equal(p2.retainRatio, 0.3)
    const emptyOverride = sourceOf(engineWith({retainRatio: 0.3, modelPolicies: [{provider: 'p', model: 'm'}]})).read('p', 'm')
    assert.equal(emptyOverride.retainRatio, 0.3)
    const badRatioType = sourceOf(engineWith({retainRatio: Number.POSITIVE_INFINITY, modelPolicies: [{provider: 'p', model: 'm', retainRatio: 'x'}]})).read('p', 'm')
    assert.equal(badRatioType.retainRatio, 0.16)
    const validRtOverride = sourceOf(engineWith({retainRatio: 0.3, modelPolicies: [{provider: 'p', model: 'm', retainTokens: 0}]})).read('p', 'm')
    assert.equal(validRtOverride.retainTokens, 0)
    const summaryLen = sourceOf(engineWith({summarizationProvider: 'ds'})).read('p', 'm')
    assert.equal(summaryLen.summaryProviderSet, true)
  })
})

describe('reservePolicy wrappers and wire schema', () => {
  const policy = RESERVE_POLICY_CURRENT
  const reserve: ReserveSource = {read: (provider, model) => ({...policy, thresholdRatio: provider === 'p1' && model === 'm1' ? 0.77 : 0.9})}

  test('wraps timeline and detail heads without mutating inputs and omits cleanly without a source', () => {
    const timeline = {ok: true, provider: 'p1', model: 'm1', current: {}}
    assert.equal(withReservePolicy(undefined, timeline), timeline)
    const wrapped = withReservePolicy(reserve, timeline)
    assert.equal(wrapped.reservePolicy?.thresholdRatio, 0.77)
    assert.equal('reservePolicy' in timeline, false)

    const sameDetail = {head: timeline}
    assert.equal(withDetailReservePolicy(undefined, sameDetail), sameDetail)
    for (const detail of [{}, {head: undefined}, {head: null}, {head: 5}]) assert.equal(withDetailReservePolicy(reserve, detail), detail)
    const detail = {head: timeline, rev: 3}
    const wrappedDetail = withDetailReservePolicy(reserve, detail)
    assert.equal((wrappedDetail.head as {reservePolicy?: CompactReservePolicy}).reservePolicy?.thresholdRatio, 0.77)
    assert.equal('reservePolicy' in timeline, false)
  })

  test('carries reservePolicy through the wire viewSchema without entering fold state or bumping stateVersion', () => {
    const {state} = driveTimeline(EVENTS, undefined, false)
    const def = createContextTimelineDefinition({}, () => false, undefined, reserve)
    const view = def.wire.view(state)
    assert.ok(view.reservePolicy !== undefined)
    assert.equal(view.reservePolicy.deductOutput, false)
    assert.equal(contextTimelineSchema.safeParse(view).success, true)
    assert.equal(contextTimelineSchema.safeParse({...view, reservePolicy: {...policy, maxTokens: 0}}).success, false)
    assert.equal(contextTimelineSchema.safeParse({...view, reservePolicy: {...policy, extra: 1}}).success, false)
    assert.equal(contextTimelineSchema.safeParse({...view, reservePolicy: {...policy, autoEnabled: 'yes'}}).success, false)
    const parsedState = def.stateSchema.safeParse(def.init())
    assert.equal(parsedState.success, true)
    assert.equal('reservePolicy' in (parsedState.data as unknown as Record<string, unknown>), false)
    assert.equal(def.stateVersion, TIMELINE_STATE_VERSION)
    assert.equal(def.stateVersion, 55)

    const slimView = createContextTimelineDefinition({}, () => true, undefined, reserve).wire.view(state)
    assert.ok(slimView.reservePolicy !== undefined)
    const bareView = createContextTimelineDefinition({}, () => false).wire.view(state)
    assert.equal('reservePolicy' in bareView, false)
  })

  test('strips reservePolicy from persisted overview materializations alongside costRead', () => {
    const facts: HeaderFacts = {id: 's-rp', createdAt: 10, cwd: '/repo'}
    const block = {
      asOfSeq: 8,
      values: {
        contextTimeline: {ok: true, current: {system: 1, tools: 2, user: 3, inject: 0, skill: 0, assistant: 4, tool: 5, total: 15}, reservePolicy: policy, costRead: {usd: 1, ready: true}},
        contextActivity: {days: {}},
      },
    }
    const session = materializedSessionOf(facts.id, facts, 'sig', block)
    assert.ok(session.materialization !== undefined)
    const timeline = session.materialization.values.contextTimeline as Record<string, unknown>
    assert.equal('reservePolicy' in timeline, false)
    assert.equal('costRead' in timeline, false)
  })
})

describe('routes serve reservePolicy with a configured source', () => {
  test('detail route serves reservePolicy on live head/detail and all cold branches', async () => {
    const reserve = sourceOf(engineWith({thresholdRatio: 0.91, headroomTokens: 32_768, retainTail: false}))
    const {state} = driveTimeline(EVENTS, undefined, false)
    const bounds = resolveBounds({})
    const shadowOf = (s: typeof state) => ({stateOf: async (id: string) => (id === 's1' ? s : null)}) as unknown as DetailShadow
    const gate = {live: true, retain() {}, stateOf: (session: unknown) => ((session as {id?: string})?.id === 's1' ? state : undefined)}

    const liveFake = fakeCtx({connection: connectionOf(), sessions: {get: (id: string) => (id === 's1' ? {id: 's1'} : undefined)}})
    watchDetailChannel(liveFake.ctx, bounds, undefined, gate, shadowOf(state), undefined, {reserve})
    const headOnly = await postJson(liveFake.captured, DETAIL_ROUTE, {sessionId: 's1', head: true})
    assert.equal((headOnly.value as {head: {reservePolicy?: CompactReservePolicy}}).head.reservePolicy?.thresholdRatio, 0.91)
    const full = await postJson(liveFake.captured, DETAIL_ROUTE, {sessionId: 's1'})
    assert.equal((full.value as {head: {reservePolicy?: CompactReservePolicy}}).head.reservePolicy?.thresholdRatio, 0.91)

    const coldNoRev = fakeCtx({connection: connectionOf(), sessions: {get: absentSession}, sessionQuery: {observeSession: () => Promise.resolve(observationOf(EVENTS))}})
    watchDetailChannel(coldNoRev.ctx, bounds, undefined, gate, shadowOf(state), undefined, {reserve})
    const coldHead = await postJson(coldNoRev.captured, DETAIL_ROUTE, {sessionId: 'cold', head: true})
    assert.equal((coldHead.value as {head: {reservePolicy?: CompactReservePolicy}}).head.reservePolicy?.deductOutput, false)
    const coldDetail = await postJson(coldNoRev.captured, DETAIL_ROUTE, {sessionId: 'cold'})
    assert.equal((coldDetail.value as {head: {reservePolicy?: CompactReservePolicy}}).head.reservePolicy?.deductOutput, false)

    const coldCached = fakeCtx({
      connection: connectionOf(),
      sessions: {get: absentSession},
      sessionPersistence: {kind: 'mem'},
      sessionQuery: {observeSession: () => Promise.resolve(observationOf(EVENTS, {revision: 'rev-fixed'}))},
    })
    watchDetailChannel(coldCached.ctx, bounds, undefined, gate, shadowOf(state), undefined, {reserve})
    const firstFull = await postJson(coldCached.captured, DETAIL_ROUTE, {sessionId: 'cc'})
    assert.ok((firstFull.value as {head: {reservePolicy?: CompactReservePolicy}}).head.reservePolicy !== undefined)
    const hitFull = await postJson(coldCached.captured, DETAIL_ROUTE, {sessionId: 'cc'})
    assert.ok((hitFull.value as {head: {reservePolicy?: CompactReservePolicy}}).head.reservePolicy !== undefined)
    const hitHead = await postJson(coldCached.captured, DETAIL_ROUTE, {sessionId: 'cc', head: true})
    assert.ok((hitHead.value as {head: {reservePolicy?: CompactReservePolicy}}).head.reservePolicy !== undefined)
  })

  test('facts route serves reservePolicy on its head part', async () => {
    const {state} = driveTimeline(EVENTS, undefined, true)
    const reserve = sourceOf(engineWith({thresholdRatio: 0.92, headroomTokens: 32_768, retainTail: false}))
    const fake = fakeCtx({connection: connectionOf(), sessions: {get: (id: string) => (id === 's1' ? {id: 's1'} : undefined)}})
    watchFactsChannel(fake.ctx, resolveBounds({}), {gates: {live: true, retain() {}, stateOf: () => state}, detailState: async () => state, recentState: async () => state, reserve})
    const body = await postJson(fake.captured, FACTS_ROUTE, {sessionId: 's1', parts: ['head']})
    const value = body.value as {parts: Record<string, unknown>}
    const head = value.parts.head as {reservePolicy?: CompactReservePolicy}
    assert.equal(head.reservePolicy?.thresholdRatio, 0.92)
  })

  test('heads route serves reservePolicy on materialized and cold folded heads', async () => {
    const reserve = sourceOf(engineWith({thresholdRatio: 0.93, headroomTokens: 32_768, retainTail: false}))
    const facts: HeaderFacts = {id: 'mat-1', createdAt: 1, cwd: '/tmp'}
    const materialization = {
      asOfSeq: 3,
      facts,
      signature: 'sig',
      values: {
        contextTimeline: {ok: true, current: {system: 1, tools: 1, user: 1, inject: 0, skill: 0, assistant: 1, tool: 0, total: 4}, provider: 'deepseek', model: 'deepseek-v4-flash'},
        contextActivity: {days: {}},
      },
    }
    const hostSession = {id: 'mat-1', materialization, cwd: '/tmp', updatedAt: 1} as unknown as HostSession
    const fake = fakeCtx({
      connection: connectionOf(),
      sessionQuery: {listSessions: async () => [], observeSession: () => Promise.resolve(observationOf(EVENTS))},
      sessions: {get: absentSession},
      sessionProjectionCache: {cachedSnapshot: () => ({values: {}})},
      sessionProjections: {snapshot: () => ({values: {}})},
    })
    watchHeadsChannel(fake.ctx, {reserve, cache: materializedCache(hostSession)})
    const result = await postJson(fake.routes.get(HEADS_ROUTE)!, HEADS_ROUTE, {ids: ['mat-1', 'cold-1']})
    const values = result.value as Record<string, {head: {reservePolicy?: CompactReservePolicy}}>
    assert.equal(values['mat-1']?.head.reservePolicy?.thresholdRatio, 0.93)
    assert.equal(values['cold-1']?.head.reservePolicy?.thresholdRatio, 0.93)
  })
})
