import assert from 'node:assert/strict'
import {join} from 'node:path'
import {Context} from '@deepseek-ai/cordis'
import {type SessionEvent} from '@deepseek-ai/dsh-session'
import {SessionProjectionRegistry} from '@deepseek-ai/dsh-session-projection'
import z from '@deepseek-ai/schemastery'
import {describe, test} from 'vitest'
import {ATTACHMENT_ROUTE, BACKFILL_ROUTE, BALANCE_ROUTE, COMMANDS_ROUTE, DETAIL_ROUTE, FLEET_ROUTE, OVERVIEW_ROUTE, SKILLS_ROUTE, TOOL_SOURCES_ROUTE} from '../../src/client/apiRoutes'
import {createContextActivityDefinition} from '../../src/host/activity'
import {ATTACHMENT_ROUTE as HOST_ATTACHMENT_ROUTE} from '../../src/host/attachment'
import {nextSliceSize, watchActivityBackfill, type FoldPool, BACKFILL_ROUTE as HOST_BACKFILL_ROUTE} from '../../src/host/backfill'
import {BALANCE_ROUTE as HOST_BALANCE_ROUTE} from '../../src/host/balance'
import {COMMANDS_ROUTE as HOST_COMMANDS_ROUTE} from '../../src/host/commandPages'
import {Config, DEFAULT_BOUNDS, resolveBounds, volatileField} from '../../src/host/config'
import {DETAIL_ROUTE as HOST_DETAIL_ROUTE} from '../../src/host/detail'
import {FLEET_ROUTE as HOST_FLEET_ROUTE} from '../../src/host/fleet'
import {createContextHeadersDefinition} from '../../src/host/headers'
import {OVERVIEW_ROUTE as HOST_OVERVIEW_ROUTE} from '../../src/host/overview'
import {createOverviewCache, type DurableIdentity, type OverviewCache} from '../../src/host/overviewCache'
import {type HostSession} from '../../src/host/overviewCorpus'
import {activityOf} from '../../src/host/overviewDecode'
import {serviceIdentityOf} from '../../src/host/serviceIdentity'
import {SKILLS_ROUTE as HOST_SKILLS_ROUTE} from '../../src/host/skills'
import {createContextTimelineDefinition} from '../../src/host/timeline'
import {TOOL_SOURCES_ROUTE as HOST_TOOL_SOURCES_ROUTE} from '../../src/host/toolSourcesRoute'
import {arm, captureLogs, connectionOf, fakeState, trigger, until, type RouteBox} from './helpers/backfill'
import {NO_RUN} from './helpers/ctx'
import {userMessage} from './helpers/events'
import {inProcessPool} from './helpers/foldWorker'
import {withTempHome} from './helpers/tempHome'

describe('backfill-sliced', () => {
  interface SavedRecord {
    session: HostSession
    identity: DurableIdentity | null
  }

  function ownCacheStub(
    sessions: Map<string, HostSession> = new Map(),
    captureMissing: string[] = [],
    rebuild: Set<string> = new Set(),
    saveResults: boolean[] = [],
  ): OverviewCache & {saved: SavedRecord[]; saveAttempts: () => number} {
    const saved: SavedRecord[] = []
    let saveAttempts = 0
    return {
      load: async () => ({sessions, identities: new Map(), rebuild}),
      probe: async () => ({warm: new Set(sessions.keys()), identities: new Map(), rebuild}),
      refresh: async () => ({identities: new Map(), changed: new Set()}),
      capture: async (ids: readonly string[]) => new Map(ids.filter(id => !captureMissing.includes(id)).map(id => [id, {path: `/repo/${id}.jsonl`, sizeBytes: 10, mtimeMs: 3}])),
      save: async (records: readonly SavedRecord[]) => {
        saveAttempts++
        const accepted = saveResults.shift() ?? true
        if (accepted) saved.push(...records)
        return accepted
      },
      flush: async () => {},
      dispose: () => {},
      saved,
      saveAttempts: () => saveAttempts,
    } as unknown as OverviewCache & {saved: SavedRecord[]; saveAttempts: () => number}
  }

  function activityReference(events: readonly SessionEvent[]): unknown {
    const ctx = new Context()
    const registry = new SessionProjectionRegistry(ctx)
    registry.register(createContextTimelineDefinition({}, () => false) as never)
    registry.register(createContextActivityDefinition() as never)
    registry.register(createContextHeadersDefinition() as never)
    const values = registry.restore({}, events, 0 as never, {id: 'monster', version: 1, createdAt: 1, cwd: '/repo/monster', isSeeded: false} as never, 0 as never).snapshot.values
    return (values as {contextActivity: unknown}).contextActivity
  }

  function fakeEvents(length: number): SessionEvent[] {
    return Array.from({length}, (_, seq) => ({type: 'todo/write', seq, time: seq + 1, data: {}})) as unknown as SessionEvent[]
  }

  interface SliceRig {
    route: RouteBox
    coldSnapshots: string[]
    restoreCalls: number[]
    viewed: number
  }

  function armSliced(
    ctx: Context,
    eventsById: Map<string, SessionEvent[]>,
    opts: {hostileRestoreAt?: number; stat?: boolean; coldValues?: Record<string, unknown>; readHeader?: unknown; noViewCheckpoint?: boolean} = {},
  ): SliceRig {
    const route: RouteBox = {}
    const state = fakeState([...eventsById.keys()].map(id => ({header: {id, cwd: `/repo/${id}`}})))
    const rig: SliceRig = {route, coldSnapshots: state.coldSnapshots, restoreCalls: [], viewed: 0}
    const registry = new SessionProjectionRegistry(ctx)
    registry.register(createContextTimelineDefinition({}, () => true) as never)
    registry.register(createContextActivityDefinition() as never)
    registry.register(createContextHeadersDefinition() as never)
    const realRestore = registry.restore.bind(registry)
    registry.restore = ((...args: Parameters<typeof realRestore>) => {
      rig.restoreCalls.push((args[1] as SessionEvent[]).length)
      if (opts.hostileRestoreAt !== undefined && rig.restoreCalls.length === opts.hostileRestoreAt) return
      return realRestore(...args)
    }) as typeof registry.restore
    const realViewCheckpoint = registry.viewCheckpoint.bind(registry)
    registry.viewCheckpoint = (...args: Parameters<typeof realViewCheckpoint>) => {
      rig.viewed++
      return realViewCheckpoint(...args)
    }
    if (opts.noViewCheckpoint === true) (registry as unknown as {viewCheckpoint?: unknown}).viewCheckpoint = undefined
    ctx.provide('connection', connectionOf(route))
    ctx.provide('sessionQuery', {listSessions: async () => state.listed})
    ctx.provide('sessionProjectionCache', {
      cachedSnapshot: () => {},
      coldSnapshot: (header: {id: string}) => {
        state.coldSnapshots.push(header.id)
        return {asOfSeq: 0, values: opts.coldValues ?? {}}
      },
    })
    ctx.provide('sessionPersistence', {
      ...(opts.stat === true ? {stat: async (id: string) => ({path: `/repo/${id}.jsonl`, sizeBytes: 10, mtimeMs: 3})} : {}),
      open: async (id: string) => {
        state.coldReads.push(id)
        return {
          header: opts.readHeader ?? {id, version: 1, createdAt: 1, cwd: `/repo/${id}`, isSeeded: false},
          inheritedEventCount: 0,
          read: async () => ({events: eventsById.get(id) ?? []}),
          close: async () => {},
        }
      },
    })
    ctx.provide('sessions', {get: (id: string) => (state.live.has(id) ? {id} : undefined)})
    return rig
  }

  describe('the sliced cold fold (issue #145)', () => {
    test('a monster session folds in slices (a dropped restore answer refolds from init) and lands only the plugin cache', async () => {
      const ctx = new Context()
      const events = fakeEvents(4_001)
      const rig = armSliced(ctx, new Map([['monster', events]]), {hostileRestoreAt: 2, stat: true})
      const ownCache = ownCacheStub()
      const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}})
      await trigger(rig.route)
      await until(() => (ownCache.saved.length === 1 ? true : undefined), 'the plugin-cache row landed')
      handle()
      assert.deepEqual(rig.coldSnapshots, [], 'the sliced path never calls coldSnapshot')
      assert.equal(rig.viewed, 1, 'the sliced rows are viewed once')
      assert.ok(rig.restoreCalls.length >= 3, `expected ≥3 sliced restores, got ${rig.restoreCalls.join(',')}`)
      const session = ownCache.saved[0].session
      assert.equal(session.id, 'monster')
      assert.deepStrictEqual(session.activity, activityOf(activityReference(events)))
      const materialization = (session as unknown as {materialization?: {asOfSeq: number; values: Record<string, unknown>}}).materialization
      assert.equal(materialization?.asOfSeq, events.at(-1)?.seq)
      assert.ok(materialization?.values.contextTimeline !== undefined)
    })

    test('a generation without the view face stays single-shot', async () => {
      const ctx = new Context()
      const rig = armSliced(ctx, new Map([['monster', fakeEvents(4_001)]]), {noViewCheckpoint: true})
      const dispose = watchActivityBackfill(ctx)
      await trigger(rig.route)
      await until(() => (rig.coldSnapshots.length === 1 ? true : undefined), 'the single-shot fold ran')
      dispose()
      assert.deepEqual(rig.coldSnapshots, ['monster'])
    })

    test('a session at or under the slice threshold, or one without the slice faces, stays on the single-shot coldSnapshot path', async () => {
      const smallCtx = new Context()
      const small = armSliced(smallCtx, new Map([['small', fakeEvents(2_000)]]))
      const disposeSmall = watchActivityBackfill(smallCtx)
      await trigger(small.route)
      await until(() => (small.coldSnapshots.length === 1 ? true : undefined), 'the coldSnapshot ran')
      disposeSmall()
      assert.deepEqual(small.coldSnapshots, ['small'])
    })

    test('dispose mid-fold aborts between slices: no write, no completion line', async () => {
      const ctx = new Context()
      const rig = armSliced(ctx, new Map([['monster', fakeEvents(6_001)]]))
      const lines = captureLogs(ctx)
      const dispose = watchActivityBackfill(ctx)
      await trigger(rig.route)
      await until(() => (rig.restoreCalls.length >= 1 ? true : undefined), 'the first slice folded')
      dispose()
      await new Promise(resolve => setTimeout(resolve, 250))
      assert.equal(rig.viewed, 0, 'nothing durable lands mid-fold')
      assert.deepEqual(
        lines.filter(l => l.level === 'info' && l.text.includes('backfilled')),
        [],
        'the pass stopped quietly',
      )
    })

    test('pacing rests proportionally between folds and takes a logged recovery pause at the round budget', async () => {
      const ctx = new Context()
      const state = fakeState([1, 2, 3, 4].map(i => ({header: {id: `s${i}`, cwd: `/repo/s${i}`}})))
      const route = arm(ctx, state)
      const lines = captureLogs(ctx)
      const sleeps: number[] = []
      let clock = 0
      const dispose = watchActivityBackfill(ctx, undefined, {
        now: () => (clock += 400),
        sleep: async ms => {
          sleeps.push(ms)
        },
        minRestMs: 25,
        workBudgetMs: 1_000,
        roundPauseMs: 1_000,
      })
      await trigger(route)
      await until(() => (state.coldSnapshots.length === 4 ? true : undefined), 'all four sessions folded')
      await new Promise(resolve => setTimeout(resolve, 30))
      dispose()
      assert.deepEqual(state.coldSnapshots.sort(), ['s1', 's2', 's3', 's4'])
      assert.deepEqual(sleeps, [400, 400, 1_000], 'rests happen between sessions, never after the final fold')
      const pauses = lines.filter(l => l.level === 'info' && l.text.includes('pausing after'))
      assert.equal(pauses.length, 1, 'the budget pause reports once')
      assert.match(pauses[0].text, /pausing after 1s of fold work; resuming in 1s/)

      const floorCtx = new Context()
      const floorState = fakeState([{header: {id: 'a', cwd: '/repo/a'}}, {header: {id: 'b', cwd: '/repo/b'}}])
      const floorRoute = arm(floorCtx, floorState)
      const floorSleeps: number[] = []
      const disposeFloor = watchActivityBackfill(floorCtx, undefined, {
        now: () => 0,
        sleep: async ms => {
          floorSleeps.push(ms)
        },
        minRestMs: 25,
        workBudgetMs: 60_000,
        roundPauseMs: 2_000,
      })
      await trigger(floorRoute)
      await until(() => (floorState.coldSnapshots.length === 2 ? true : undefined), 'both sessions folded')
      disposeFloor()
      assert.deepEqual(floorSleeps, [25], 'zero-cost sessions rest the floor between folds only')
    })

    test('sliced folds rest proportionally between slices, billed once across both granularities', async () => {
      const ctx = new Context()
      const rig = armSliced(ctx, new Map([['monster', fakeEvents(4_001)]]))
      const sleeps: number[] = []
      let clock = 0
      const dispose = watchActivityBackfill(ctx, undefined, {
        now: () => (clock += 400),
        sleep: async ms => {
          sleeps.push(ms)
        },
        minRestMs: 25,
        workBudgetMs: 60_000,
        roundPauseMs: 2_000,
        sliceBudgetMs: 10_000,
      })
      await trigger(rig.route)
      await until(() => (rig.viewed === 1 ? true : undefined), 'the viewed rows landed')
      dispose()
      assert.deepEqual(sleeps, [400, 400], 'only inter-slice rests run; nothing sleeps after the last slice')
    })

    test('dispose wakes a pending rest early and stops before any post-dispose fold', async () => {
      const ctx = new Context()
      const state = fakeState([{header: {id: 'a', cwd: '/repo/a'}}, {header: {id: 'b', cwd: '/repo/b'}}])
      const route = arm(ctx, state)
      let sleeping = false
      const dispose = watchActivityBackfill(ctx, undefined, {
        now: () => 0,
        sleep: async () => {
          sleeping = true
          await new Promise(() => {})
        },
        minRestMs: 25,
        workBudgetMs: 60_000,
        roundPauseMs: 2_000,
      })
      await trigger(route)
      await until(() => (sleeping ? true : undefined), 'the first rest is pending')
      dispose()
      await new Promise(resolve => setTimeout(resolve, 30))
      assert.deepEqual(state.coldSnapshots, ['a'], 'the abort woke the pending rest; the pass stopped without hanging')

      const laterCtx = new Context()
      const laterState = fakeState([{header: {id: 'a', cwd: '/repo/a'}}, {header: {id: 'b', cwd: '/repo/b'}}])
      const laterRoute = arm(laterCtx, laterState)
      let disposeLater: () => void = () => {}
      let folds = 0
      const gate = {
        run: NO_RUN,
        admit: <T>(read: () => Promise<T>): Promise<T | undefined> => {
          const p = read()
          folds++
          if (folds === 2) disposeLater()
          return p
        },
      }
      const laterSleeps: number[] = []
      disposeLater = watchActivityBackfill(laterCtx, gate, {
        now: () => 0,
        sleep: async ms => {
          laterSleeps.push(ms)
        },
        minRestMs: 25,
        workBudgetMs: 60_000,
        roundPauseMs: 2_000,
      })
      await trigger(laterRoute)
      await until(() => (laterState.coldSnapshots.length === 2 ? true : undefined), 'both sessions folded')
      await new Promise(resolve => setTimeout(resolve, 30))
      assert.deepEqual(laterSleeps, [25], 'only the pre-second-fold rest ran before fold two disposed the pass')
    })

    test('a budget trip inside one monster session pauses mid-fold and still completes the exact rows', async () => {
      const ctx = new Context()
      const events = fakeEvents(4_001)
      const rig = armSliced(ctx, new Map([['monster', events]]))
      const lines = captureLogs(ctx)
      const sleeps: number[] = []
      let clock = 0
      const dispose = watchActivityBackfill(ctx, undefined, {
        now: () => (clock += 400),
        sleep: async ms => {
          sleeps.push(ms)
        },
        minRestMs: 25,
        workBudgetMs: 800,
        roundPauseMs: 2_000,
        sliceBudgetMs: 10_000,
      })
      await trigger(rig.route)
      await until(() => (rig.viewed === 1 ? true : undefined), 'the viewed rows landed')
      dispose()
      assert.deepEqual(sleeps, [400, 2_000])
      const pauses = lines.filter(l => l.level === 'info' && l.text.includes('pausing after'))
      assert.equal(pauses.length, 1)
      assert.match(pauses[0].text, /pausing after 1s of fold work; resuming in 2s/)
    })

    test('the slice size adapts to the measured cost and still lands the exact rows', async () => {
      const ctx = new Context()
      const events = fakeEvents(4_001)
      const rig = armSliced(ctx, new Map([['monster', events]]))
      let clock = 0
      const dispose = watchActivityBackfill(ctx, undefined, {now: () => (clock += 400), sleep: async () => {}, minRestMs: 25, workBudgetMs: 60_000, roundPauseMs: 2_000, sliceBudgetMs: 150})
      await trigger(rig.route)
      await until(() => (rig.viewed === 1 ? true : undefined), 'the viewed rows landed')
      dispose()
      assert.deepEqual(rig.restoreCalls.slice(0, 11), [2_000, 2_750, 3_031, 3_159, 3_287, 3_415, 3_543, 3_671, 3_799, 3_927, 4_001])
    })

    test('nextSliceSize shrinks over budget, floors, grows when cheap, and holds in band', () => {
      assert.equal(nextSliceSize(2_000, 400, 150), 750)
      assert.equal(nextSliceSize(200, 1_000, 150), 128)
      assert.equal(nextSliceSize(500, 10, 150), 1_000)
      assert.equal(nextSliceSize(500, 50, 150), 500)
      assert.equal(nextSliceSize(500, 0, 150), 1_000)
      assert.equal(nextSliceSize(4_000, 10, 150), 2_000)
    })

    test('worker metadata mirrors dsh turn, source, ordering, and logged-title semantics', async () => {
      const pool = inProcessPool()
      const nonUser = {type: 'user/message', seq: 0, time: 100, data: {content: [], source: {kind: 'skill-invocation'}}} as unknown as SessionEvent
      const blank = await pool.fold({}, [nonUser])
      assert.equal(blank.blank, true)
      assert.equal(blank.lastPromptAt, 0)
      const events = [
        {type: 'session/title', seq: 0, time: 100, data: {title: ''}},
        {type: 'turn/start', seq: 1, time: 110, data: {}},
        userMessage(2, [{type: 'text', text: 'newer'}], {kind: 'user'}, {time: 200}),
        {type: 'session/title', seq: 3, time: 210, data: {title: 'First'}},
        userMessage(4, [{type: 'text', text: 'older'}], {kind: 'user'}, {time: 150}),
        {type: 'session/title', seq: 5, time: 220, data: {title: 'Latest'}},
      ] as unknown as SessionEvent[]
      const folded = await pool.fold({}, events)
      assert.equal(folded.blank, false)
      assert.equal(folded.lastPromptAt, 150)
      assert.equal((folded as typeof folded & {title?: string}).title, 'Latest')
      pool.dispose()
    })

    test('a sliced cold fold also lands its materialized snapshot in the plugin cache', async () => {
      const ctx = new Context()
      const events = fakeEvents(2_001)
      const rig = armSliced(ctx, new Map([['sliced', events]]), {stat: true})
      const ownCache = ownCacheStub()
      const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}})
      await trigger(rig.route)
      await until(() => (rig.viewed === 1 ? true : undefined), 'the sliced rows landed')
      await new Promise(resolve => setTimeout(resolve, 20))
      handle()
      assert.equal(ownCache.saved.length, 1)
      const session = ownCache.saved[0].session
      assert.equal(session.id, 'sliced')
      assert.deepStrictEqual(session.activity, activityOf(activityReference(events)))
      const materialization = (session as unknown as {materialization?: {asOfSeq: number; values: Record<string, unknown>}}).materialization!
      assert.ok(Number.isSafeInteger(materialization.asOfSeq))
      assert.ok(materialization.values.contextTimeline !== undefined)
    })

    test('invalid read headers and empty snapshots complete without a materialized cache write', async () => {
      for (const options of [{readHeader: {id: ''}}, {}]) {
        const ctx = new Context()
        const rig = armSliced(ctx, new Map([['small', []]]), {stat: true, ...options})
        const ownCache = ownCacheStub()
        const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}})
        await trigger(rig.route)
        await until(() => (rig.coldSnapshots.length === 1 ? true : undefined), 'the cold read completed')
        await new Promise(resolve => setTimeout(resolve, 10))
        handle()
        assert.deepEqual(ownCache.saved, [])
      }
    })

    test('a single-shot cold fold lands the same materialized session in the plugin cache', async () => {
      const ctx = new Context()
      const rig = armSliced(ctx, new Map([['small', []]]), {
        stat: true,
        coldValues: {
          contextTimeline: {
            ok: true,
            current: {system: 1, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 1},
            counts: {turns: 1, steps: 1, injects: 0, compactions: 0, prunes: 0},
          },
          contextActivity: {days: {}},
          title: 'Named session',
          sessionListMetadata: {blank: false, lastPromptAt: 50},
        },
      })
      const ownCache = ownCacheStub()
      const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}})
      await trigger(rig.route)
      await until(() => (rig.coldSnapshots.length === 1 ? true : undefined), 'the single-shot fold completed')
      await new Promise(resolve => setTimeout(resolve, 20))
      handle()
      assert.equal(ownCache.saved.length, 1)
      const record = ownCache.saved[0]
      assert.equal(record.session.title, 'Named session')
      assert.equal(record.session.updatedAt, 50)
      const materialization = (record.session as unknown as {materialization?: {asOfSeq: number; values: Record<string, unknown>}}).materialization
      assert.equal(materialization?.asOfSeq, 0)
      assert.equal(materialization?.values.title, 'Named session')
    })

    test('a session over the worker threshold folds off-thread and lands only in the plugin cache', async () => {
      const ctx = new Context()
      const events = [
        ...fakeEvents(30_001),
        {type: 'turn/start', seq: 30_001, time: 499, data: {}} as unknown as SessionEvent,
        userMessage(30_002, [{type: 'text', text: 'prompt'}], {kind: 'user'}, {time: 500}) as unknown as SessionEvent,
        {type: 'session/title', seq: 30_003, time: 501, data: {title: 'Worker title'}} as unknown as SessionEvent,
      ]
      const rig = armSliced(ctx, new Map([['monster', events]]), {stat: true})
      const ownCache = ownCacheStub()
      const pool = inProcessPool()
      const dispose = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}, pool})
      await trigger(rig.route)
      await until(() => (ownCache.saved.length === 1 ? true : undefined), 'the plugin-cache row landed')
      dispose()
      assert.deepEqual(rig.restoreCalls, [], 'the host thread never folds')
      const record = ownCache.saved[0]
      assert.equal(record.session.id, 'monster')
      assert.equal(record.session.title, 'Worker title')
      assert.equal(record.session.blank, false, 'the turn start marks the session non-blank')
      assert.equal(record.session.updatedAt, 500)
      assert.equal(record.identity !== null && 'path' in record.identity ? record.identity.path : undefined, '/repo/monster.jsonl')
      assert.deepStrictEqual(record.session.activity, activityOf(activityReference(events)))
      assert.ok(record.session.timeline !== null)
      const timeline = record.session.materialization?.values.contextTimeline as Record<string, unknown>
      assert.equal(typeof timeline.detailRev, 'number')
      assert.deepEqual(timeline.nodes, [], 'the worker persists only empty slim-head collections')
      assert.deepEqual(timeline.requests, [])
      assert.equal(timeline.fileOps, undefined)
      pool.dispose()
    })

    test('a missing durable identity still lands the worker row with an identity-less signature', async () => {
      const ctx = new Context()
      const events = fakeEvents(30_001)
      const rig = armSliced(ctx, new Map([['monster', events]]), {stat: true})
      const ownCache = ownCacheStub(new Map(), ['monster'])
      const pool = inProcessPool()
      const dispose = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}, pool})
      await trigger(rig.route)
      await until(() => (ownCache.saved.length === 1 ? true : undefined), 'the plugin-cache row landed')
      dispose()
      assert.equal(ownCache.saved[0].identity, null)
      assert.ok(ownCache.saved[0].session.signature.startsWith('C'))
      assert.equal(ownCache.saved[0].session.blank, true, 'a promptless session lands blank')
      pool.dispose()
    })

    test('a worker result is discarded when the durable identity changes across its read and fold', async () => {
      const ctx = new Context()
      const events = fakeEvents(30_001)
      const rig = armSliced(ctx, new Map([['monster', events]]), {stat: true})
      const ownCache = ownCacheStub()
      const pool = inProcessPool()
      let captures = 0
      ownCache.capture = async (ids: readonly string[]) => {
        captures++
        const mtimeMs = captures === 1 ? 1 : 2
        return new Map(ids.map(id => [id, {path: `/repo/${id}.jsonl`, sizeBytes: 10, mtimeMs}]))
      }
      const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}, pool})
      await trigger(rig.route)
      await until(() => (captures >= 2 || ownCache.saved.length > 0 ? true : undefined), 'the worker reached its commit check')
      await new Promise(resolve => setTimeout(resolve, 20))
      handle()
      assert.equal(captures, 2, 'identity is captured before the read and again before the commit')
      assert.deepEqual(ownCache.saved, [], 'the older event cut never lands under a newer identity')
      pool.dispose()
    })

    test('a small result never reaches coldSnapshot when the source moves after the read', async () => {
      const ctx = new Context()
      const rig = armSliced(ctx, new Map([['small', []]]), {stat: true})
      const ownCache = ownCacheStub()
      let captures = 0
      ownCache.capture = async (ids: readonly string[]) => {
        captures++
        const mtimeMs = captures === 1 ? 1 : 2
        return new Map(ids.map(id => [id, {path: `/repo/${id}.jsonl`, sizeBytes: 10, mtimeMs}]))
      }
      const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}})
      await trigger(rig.route)
      await until(() => (captures >= 2 ? true : undefined), 'the small fold reached its preflight check')
      await new Promise(resolve => setTimeout(resolve, 20))
      handle()
      assert.deepEqual(rig.coldSnapshots, [])
      assert.deepEqual(ownCache.saved, [])
    })

    test('a sliced result changes neither cache when the source moves before commit', async () => {
      const ctx = new Context()
      const events = fakeEvents(2_001)
      const rig = armSliced(ctx, new Map([['sliced', events]]), {stat: true})
      const ownCache = ownCacheStub()
      let captures = 0
      ownCache.capture = async (ids: readonly string[]) => {
        captures++
        const mtimeMs = captures === 1 ? 1 : 2
        return new Map(ids.map(id => [id, {path: `/repo/${id}.jsonl`, sizeBytes: 10, mtimeMs}]))
      }
      const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}})
      await trigger(rig.route)
      await until(() => (captures >= 2 ? true : undefined), 'the sliced fold reached its commit check')
      await new Promise(resolve => setTimeout(resolve, 20))
      handle()
      assert.deepEqual(ownCache.saved, [])
    })

    test('oversize sessions without the worker seam fold on the host thread', async () => {
      const ctx = new Context()
      const events = fakeEvents(30_001)
      const rig = armSliced(ctx, new Map([['monster', events]]))
      const dispose = watchActivityBackfill(ctx, undefined, {now: () => performance.now(), sleep: async () => {}, minRestMs: 0, workBudgetMs: 600_000, roundPauseMs: 1_000})
      await trigger(rig.route)
      await until(() => (rig.viewed === 1 ? true : undefined), 'the host-thread fold landed')
      dispose()
      assert.ok(rig.restoreCalls.length > 1, 'the sliced fold ran')
    })

    test('an abort during a worker fold lands nothing', async () => {
      const ctx = new Context()
      const events = fakeEvents(30_001)
      const rig = armSliced(ctx, new Map([['monster', events]]), {stat: true})
      const ownCache = ownCacheStub()
      let rejectFold!: (error: Error) => void
      const pool = {
        fold: () =>
          new Promise((_resolve, reject) => {
            rejectFold = reject
          }),
        dispose: () => {},
      } as unknown as FoldPool
      const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}, pool})
      await trigger(rig.route)
      await until(() => (rejectFold !== undefined ? true : undefined), 'the worker fold started')
      handle()
      rejectFold(new Error('worker died'))
      await new Promise(resolve => setTimeout(resolve, 40))
      assert.deepEqual(ownCache.saved, [], 'the aborted fold left no plugin-cache row')
    })

    test('a worker fold failure falls back to the host-thread sliced fold', async () => {
      const ctx = new Context()
      const events = fakeEvents(30_001)
      const rig = armSliced(ctx, new Map([['monster', events]]), {stat: true})
      const lines = captureLogs(ctx)
      const ownCache = ownCacheStub()
      const dispose = watchActivityBackfill(
        ctx,
        undefined,
        {now: () => performance.now(), sleep: async () => {}, minRestMs: 0, workBudgetMs: 600_000, roundPauseMs: 1_000},
        {ownCache, config: {}, pool: {fold: () => Promise.reject(new Error('fold worker unavailable')), dispose: () => {}}},
      )
      await trigger(rig.route)
      await until(() => (rig.viewed === 1 ? true : undefined), 'the sliced fallback landed')
      dispose()
      assert.equal(ownCache.saved.length, 1, 'the host fallback lands the same canonical cache record')
      assert.deepStrictEqual(ownCache.saved[0].session.activity, activityOf(activityReference(events)))
      const warns = lines.filter(l => l.level === 'warn' && l.text.includes('worker fold for "monster" failed'))
      assert.equal(warns.length, 1)
    })

    test('a persistently rejected cache record pauses coverage without reporting completion', async () => {
      const ctx = new Context()
      const rig = armSliced(ctx, new Map([['small', []]]), {
        stat: true,
        coldValues: {
          contextTimeline: {
            ok: true,
            current: {system: 1, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 1},
            counts: {turns: 1, steps: 1, injects: 0, compactions: 0, prunes: 0},
          },
          contextActivity: {days: {}},
        },
      })
      const lines = captureLogs(ctx)
      const ownCache = ownCacheStub(new Map(), [], new Set(), [false])
      const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}})
      await trigger(rig.route)
      await until(() => (!handle.coverage().running && handle.coverage().total === 1 ? true : undefined), 'the rejected pass settled')
      handle()
      assert.equal(handle.coverage().complete, false)
      assert.equal(handle.coverage().remaining, 1)
      assert.equal(ownCache.saveAttempts(), 1)
      assert.equal(ownCache.saved.length, 0)
      assert.ok(lines.some(line => line.level === 'info' && line.text.includes('overview cache could not accept a record')))
    })

    test('a rejected worker cache write falls back without reporting the worker result as accepted', async () => {
      const ctx = new Context()
      const events = fakeEvents(30_001)
      const rig = armSliced(ctx, new Map([['monster', events]]), {stat: true})
      const ownCache = ownCacheStub(new Map(), [], new Set(), [false, true])
      const pool = inProcessPool()
      const dispose = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}, pool})
      await trigger(rig.route)
      await until(() => (ownCache.saved.length === 1 ? true : undefined), 'the host fallback row landed')
      dispose()
      assert.equal(ownCache.saveAttempts(), 2)
      assert.ok(rig.restoreCalls.length > 1, 'the rejected worker result fell back to the sliced host fold')
      pool.dispose()
    })

    test('a session already warm in the plugin cache skips the read entirely', async () => {
      const ctx = new Context()
      const state = fakeState([{header: {id: 'warm', cwd: '/repo/warm'}}, {header: {id: 'cold', cwd: '/repo/cold'}}, {header: {id: 'nocwd'}}])
      const route = arm(ctx, state)
      const warm = {id: 'warm', title: 'Warm', updatedAt: 1, blank: false, timeline: null, activity: null, signature: ''}
      const ownCache = ownCacheStub(new Map([['warm', warm]]))
      const dispose = watchActivityBackfill(ctx, undefined, undefined, {ownCache})
      await trigger(route)
      await until(() => (state.coldSnapshots.length === 1 ? true : undefined), 'only the cold session folded')
      dispose()
      assert.deepEqual(state.coldReads, ['cold'])
      assert.deepEqual(state.coldSnapshots, ['cold'])
    })

    test('a verified pass does not hide a cold identity change behind the same list headers', async () => {
      const ctx = new Context()
      const state = fakeState([{header: {id: 'a', cwd: '/repo/a'}}])
      const route = arm(ctx, state)
      let loads = 0
      const ownCache = ownCacheStub()
      ownCache.probe = async () => {
        loads++
        return loads === 1
          ? {warm: new Set(['a']), identities: new Map([['a', {path: '/repo/a.jsonl', sizeBytes: 10, mtimeMs: 1}]]), rebuild: new Set()}
          : {warm: new Set(), identities: new Map([['a', {path: '/repo/a.jsonl', sizeBytes: 10, mtimeMs: 3}]]), rebuild: new Set(['a'])}
      }
      const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}})
      await trigger(route)
      await until(() => (handle.coverage().complete ? true : undefined), 'the warm pass finished')
      await trigger(route)
      await until(() => (state.coldReads.length === 1 ? true : undefined), 'the changed cold source was read')
      handle()
      assert.equal(loads, 2, 'a verified pass still validates durable identities')
      assert.deepEqual(state.coldSnapshots, ['a'])
    })

    test('a presence-only projection hit does not certify freshness when the own cache is enabled', async () => {
      const ctx = new Context()
      const state = fakeState([{header: {id: 'cold', cwd: '/repo/cold'}}])
      state.served.add('cold')
      const route = arm(ctx, state)
      const ownCache = ownCacheStub()
      const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache})
      await trigger(route)
      await until(() => (handle.coverage().complete ? true : undefined), 'the verification pass finished')
      handle()
      assert.deepEqual(state.coldReads, ['cold'])
      assert.deepEqual(state.coldSnapshots, ['cold'])
    })

    test('an own-cache rebuild marker wins over a presence-only projection hit', async () => {
      const ctx = new Context()
      const state = fakeState([{header: {id: 'stale', cwd: '/repo/stale'}}])
      state.served.add('stale')
      const route = arm(ctx, state)
      const ownCache = ownCacheStub(new Map(), [], new Set(['stale']))
      const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache})
      await trigger(route)
      await until(() => (handle.coverage().complete ? true : undefined), 'the rebuild pass finished')
      handle()
      assert.deepEqual(state.coldReads, ['stale'])
      assert.deepEqual(state.coldSnapshots, ['stale'])
    })
    test('a SQLite stat revision keeps a folded session warm on the next pass', async () => {
      await withTempHome('dsh-context-sqlite-cache-', async home => {
        const ctx = new Context()
        const state = fakeState([{header: {id: 'sqlite', cwd: '/repo/sqlite'}}])
        const header = {id: 'sqlite', version: 1, createdAt: 1, cwd: '/repo/sqlite', isSeeded: false}
        const snapshot = {header, formatStatus: 'current', eventCount: 0, revision: 'sqlite-head:0'}
        const stat = async (): Promise<unknown> => snapshot
        const route = arm(ctx, state, {
          sessionPersistence: {
            stat,
            list: async () => [snapshot],
            open: async (id: string) => {
              state.coldReads.push(id)
              return {header, inheritedEventCount: 0, read: async () => ({events: []}), close: async () => {}}
            },
          },
          sessionProjectionCache: {
            cachedSnapshot: () => {},
            coldSnapshot: (coldHeader: {id: string}) => {
              state.coldSnapshots.push(coldHeader.id)
              return {
                asOfSeq: 0,
                values: {
                  contextTimeline: {
                    ok: true,
                    current: {system: 1, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 1},
                    counts: {turns: 1, steps: 1, injects: 0, compactions: 0, prunes: 0},
                  },
                  contextActivity: {days: {}},
                  title: 'SQLite session',
                  sessionListMetadata: {blank: false, lastPromptAt: 50},
                },
              }
            },
          },
        })
        const cache = createOverviewCache({path: join(home, 'overview-cache.v3'), debounceMs: 1})
        const handle = watchActivityBackfill(ctx, undefined, undefined, {ownCache: cache, config: {}})
        await trigger(route)
        await until(() => (handle.coverage().complete ? true : undefined), 'the first pass finished')
        await cache.flush()
        assert.deepEqual(state.coldReads, ['sqlite'])
        const probed = await cache.probe(new Set(['sqlite']), {stat})
        assert.deepEqual([...probed.warm], ['sqlite'])
        await trigger(route)
        await until(() => (!handle.coverage().running ? true : undefined), 'the second pass settled')
        handle()
        assert.deepEqual(state.coldReads, ['sqlite'], 'the unchanged revision stays warm')
        assert.deepEqual(state.coldSnapshots, ['sqlite'])
        await cache.dispose()
      })
    })
  })
})

describe('apiRoutes', () => {
  describe('apiRoutePairing', () => {
    test('each client fetch route is its host registration minus the leading slash', () => {
      for (const [host, client] of [
        [HOST_DETAIL_ROUTE, DETAIL_ROUTE],
        [HOST_COMMANDS_ROUTE, COMMANDS_ROUTE],
        [HOST_BALANCE_ROUTE, BALANCE_ROUTE],
        [HOST_FLEET_ROUTE, FLEET_ROUTE],
        [HOST_SKILLS_ROUTE, SKILLS_ROUTE],
        [HOST_BACKFILL_ROUTE, BACKFILL_ROUTE],
        [HOST_ATTACHMENT_ROUTE, ATTACHMENT_ROUTE],
        [HOST_OVERVIEW_ROUTE, OVERVIEW_ROUTE],
        [HOST_TOOL_SOURCES_ROUTE, TOOL_SOURCES_ROUTE],
      ])
        assert.equal(client, host.slice(1), `${host} and ${client} lost their pairing`)
    })
  })
})

describe('serviceIdentity', () => {
  describe('serviceIdentityOf', () => {
    test('uses the stable identity of a re-bound service wrapper', () => {
      assert.equal(serviceIdentityOf({identity: 'persistence-1', generation: 1}), 'persistence-1')
      assert.equal(serviceIdentityOf({identity: 'persistence-1', generation: 2}), 'persistence-1')
    })

    test('falls back to the value itself when no identity is exposed', () => {
      const service = {id: 'persistence'}
      assert.equal(serviceIdentityOf(service), service)
      assert.equal(serviceIdentityOf(undefined), undefined)
      assert.equal(serviceIdentityOf('persistence'), 'persistence')
    })
  })
})

describe('config', () => {
  function deref(value: unknown): unknown {
    return value !== null && typeof value === 'object' && typeof (value as {get?: unknown}).get === 'function' ? (value as {get: () => unknown}).get() : value
  }

  describe('Config validator (cordis Standard Schema face)', () => {
    test('an absent config resolves to defaults; each bounds field overrides independently', () => {
      const resolved = Config(undefined) as unknown as Record<string, unknown>
      const resolvedPrefs = Object.fromEntries(Object.entries(resolved).map(([key, value]) => [key, deref(value)]))
      assert.deepEqual(resolvedPrefs, {
        ...DEFAULT_BOUNDS,
        defaultPlacement: 'all',
        defaultGranularity: 'step',
        defaultTimelineMode: 'total',
        defaultTimelineMetric: 'duration',
        defaultDeltaBase: 'step',
        defaultToolSort: 'count',
        defaultFileSort: 'lines',
        insightsEntry: 'show',
        overviewAutoSteps: '100',
        defaultOverviewRange: '30d',
        fleetTab: 'show',
        fleetAgentFilter: 'all',
        sessionPanelCard: 'show',
        balanceSource: 'account',
        promptPrefix: '',
        promptSuffix: '',
      })
      assert.deepEqual(resolveBounds(undefined), DEFAULT_BOUNDS)
      assert.deepEqual(resolveBounds({}), DEFAULT_BOUNDS)
      assert.equal(resolveBounds({maxRequestSteps: 7}).maxRequestSteps, 7)
      assert.equal(resolveBounds({maxKeptTurns: 7}).maxKeptTurns, 7)
      assert.equal(resolveBounds({maxEvents: 7}).maxEvents, 7)
      assert.equal(resolveBounds({maxNodes: 7}).maxNodes, 7)
      assert.equal(resolveBounds({maxArchiveNodes: 7}).maxArchiveNodes, 7)
      assert.equal(resolveBounds({maxNodes: 7}).maxEvents, DEFAULT_BOUNDS.maxEvents)
    })

    test('rejects bounds below 1, non-integers, and non-numbers', () => {
      assert.throws(() => Config({maxRequestSteps: 0}))
      assert.throws(() => Config({maxNodes: -1}))
      assert.throws(() => Config({maxEvents: 1.5}))
      assert.throws(() => Config({maxKeptTurns: '300'} as unknown as Config))
    })

    test('unknown keys merge through (schemastery objects are not key-strict)', () => {
      assert.equal(deref(Config({unknown: 1}).maxEvents), DEFAULT_BOUNDS.maxEvents)
    })
  })

  describe('preference fields (the Config-form generation surface)', () => {
    test('every preference is volatile-marked; the bounds are not', () => {
      const dict = Config.dict ?? {}
      for (const pref of [
        'defaultPlacement',
        'defaultGranularity',
        'defaultTimelineMode',
        'defaultTimelineMetric',
        'defaultDeltaBase',
        'defaultToolSort',
        'defaultFileSort',
        'insightsEntry',
        'overviewAutoSteps',
        'defaultOverviewRange',
        'fleetTab',
        'fleetAgentFilter',
        'sessionPanelCard',
        'balanceSource',
        'promptPrefix',
        'promptSuffix',
      ])
        assert.equal((dict[pref] as z['dict'] extends undefined ? never : {meta?: {volatile?: boolean}}).meta?.volatile, true, pref)
      for (const bound of ['maxRequestSteps', 'maxKeptTurns', 'maxEvents', 'maxNodes', 'maxArchiveNodes', 'maxFileOps'])
        assert.notEqual((dict[bound] as {meta?: {volatile?: boolean}}).meta?.volatile, true, bound)
    })

    test('preferences resolve to defaults, stale values degrade, and stored values survive', () => {
      const resolved = Config({
        defaultGranularity: 'bogus',
        defaultTimelineMetric: 'speed',
        overviewAutoSteps: '50',
        defaultOverviewRange: 'bogus',
        fleetAgentFilter: 'visible',
        sessionPanelCard: 'visible',
        balanceSource: 'bogus',
        promptPrefix: 7,
        promptSuffix: {},
      } as unknown as Config)
      assert.equal(deref(resolved.defaultGranularity), 'step')
      assert.equal(deref(resolved.defaultTimelineMetric), 'duration', 'an unknown metric degrades to the duration default')
      assert.equal(deref(resolved.overviewAutoSteps), '100')
      assert.equal(deref(resolved.defaultOverviewRange), '30d')
      assert.equal(deref(resolved.fleetAgentFilter), 'all', 'an unknown fleet filter arm degrades to all')
      assert.equal(deref(resolved.sessionPanelCard), 'show', 'an unknown card arm degrades to show')
      assert.equal(deref(resolved.balanceSource), 'account', 'an unknown source degrades to the account arm')
      assert.equal(deref(resolved.promptPrefix), '', 'a non-string prompt value degrades to the empty default')
      assert.equal(deref(resolved.promptSuffix), '')
      const stored = Config({
        defaultPlacement: 'hide',
        defaultTimelineMetric: 'tps',
        defaultFileSort: 'count',
        insightsEntry: 'hide',
        overviewAutoSteps: 'off',
        defaultOverviewRange: '7d',
        fleetTab: 'hide',
        fleetAgentFilter: 'running',
        sessionPanelCard: 'hide',
        balanceSource: 'api',
        promptPrefix: 'Be terse.',
        promptSuffix: 'Sign as Atlas.',
      }) as unknown as Record<string, unknown>
      assert.deepEqual(
        [
          'defaultPlacement',
          'defaultTimelineMetric',
          'defaultFileSort',
          'insightsEntry',
          'overviewAutoSteps',
          'defaultOverviewRange',
          'fleetTab',
          'fleetAgentFilter',
          'sessionPanelCard',
          'balanceSource',
          'promptPrefix',
          'promptSuffix',
        ].map(key => deref(stored[key])),
        ['hide', 'tps', 'count', 'hide', 'off', '7d', 'hide', 'running', 'hide', 'api', 'Be terse.', 'Sign as Atlas.'],
      )
    })
  })

  describe('volatileField', () => {
    test('marks the field where schemastery ships the modifier; returns it unchanged on an older schemastery', () => {
      assert.equal(volatileField(z.union(['a', 'b']).default('a')).meta?.volatile, true)
      const plain = z.union(['a', 'b']).default('a')
      const legacy = {meta: plain.meta} as typeof plain
      assert.equal(volatileField(legacy), legacy)
      assert.equal(legacy.meta?.volatile, undefined)
    })
  })
})
