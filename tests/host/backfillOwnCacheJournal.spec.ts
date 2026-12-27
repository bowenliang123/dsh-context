import assert from 'node:assert/strict'
import {Context} from '@deepseek-ai/cordis'
import {type SessionEvent} from '@deepseek-ai/dsh-session'
import {SessionProjectionRegistry} from '@deepseek-ai/dsh-session-projection'
import {describe, test} from 'vitest'
import {createContextActivityDefinition} from '../../src/host/activity'
import {type BackfillHandle, watchActivityBackfill} from '../../src/host/backfill'
import {foldOverview} from '../../src/host/foldWorker'
import {createContextHeadersDefinition} from '../../src/host/headers'
import {type DurableIdentity, type OverviewCache} from '../../src/host/overviewCache'
import {type HostSession} from '../../src/host/overviewCorpus'
import {createContextTimelineDefinition} from '../../src/host/timeline'
import {arm, fakeState, trigger, until} from './helpers/backfill'
import {userMessage} from './helpers/events'

function messageEvents(count: number): SessionEvent[] {
  return Array.from({length: count}, (_, index) => userMessage(index + 1, [{type: 'text', text: `prompt ${index}`}], {kind: 'user'}) as unknown as SessionEvent)
}

async function runPass(opts: {
  events: SessionEvent[]
  coldSnapshot: boolean
  slicedFaces: boolean
  savableColdSnapshot?: boolean
}): Promise<{ids: string[] | null; workerIds: string[] | null; saved: {session: HostSession; identity: DurableIdentity | null}[]; coldSnapshotIds: string[]}> {
  const ctx = new Context()
  const events = opts.events
  const id = 'cold-1'
  const saved: {session: HostSession; identity: DurableIdentity | null}[] = []
  const coldSnapshotIds: string[] = []
  const state = fakeState([{header: {id, createdAt: 1, cwd: '/repo'}}])
  const projectionCache: Record<string, unknown> = {cachedSnapshot: () => {}}
  if (opts.coldSnapshot) {
    projectionCache.coldSnapshot = (header: {id: string}) => {
      coldSnapshotIds.push(header.id)
      if (opts.savableColdSnapshot !== true) return {asOfSeq: events.length, values: {}}
      const folded = foldOverview({}, events)
      return {
        asOfSeq: events.at(-1)?.seq ?? -1,
        values: {
          contextTimeline: folded.timeline,
          contextActivity: folded.activity,
          ...(folded.title === undefined ? {} : {title: folded.title}),
          sessionListMetadata: {blank: folded.blank, ...(folded.lastPromptAt > 0 ? {lastPromptAt: folded.lastPromptAt} : {})},
        },
      }
    }
  }
  const route = arm(ctx, state, {
    sessionProjectionCache: projectionCache,
    sessionPersistence: {
      stat: async () => ({path: `/repo/${id}.jsonl`, sizeBytes: 10, mtimeMs: 3}),
      open: async () => ({header: {id, version: 1, createdAt: 1, cwd: '/repo', isSeeded: false}, inheritedEventCount: 0, read: async () => ({events}), close: async () => {}}),
    },
  })
  if (opts.slicedFaces) {
    const registry = new SessionProjectionRegistry(ctx)
    registry.register(createContextTimelineDefinition({}, () => true) as never)
    registry.register(createContextActivityDefinition() as never)
    registry.register(createContextHeadersDefinition() as never)
  }
  const ownCache = {
    load: async () => ({sessions: new Map(), identities: new Map(), rebuild: new Set<string>()}),
    probe: async () => ({warm: new Set<string>(), identities: new Map(), rebuild: new Set<string>()}),
    refresh: async () => ({identities: new Map(), changed: new Set<string>()}),
    capture: async (ids: readonly string[]) => new Map(ids.map(item => [item, {path: `/repo/${item}.jsonl`, sizeBytes: 10, mtimeMs: 3}])),
    save: async (records: readonly {session: HostSession; identity: DurableIdentity | null}[]) => {
      saved.push(...records)
      return true
    },
    flush: async () => {},
    dispose: () => {},
  } as unknown as OverviewCache
  const handle: BackfillHandle = watchActivityBackfill(ctx, undefined, undefined, {ownCache, config: {}})
  try {
    await trigger(route)
    await until(() => (handle.coverage().complete ? true : undefined), 'backfill pass completed')
    const drained = handle.foldedSince(0)
    return {ids: drained.ids, workerIds: drained.workerIds, saved, coldSnapshotIds}
  } finally {
    handle()
  }
}

describe('backfill foldedSince own-cache journal contract', () => {
  test('inline foldOverview without harness coldSnapshot marks the folded session for own-cache reload', async () => {
    const result = await runPass({events: messageEvents(4), coldSnapshot: false, slicedFaces: false})
    assert.deepEqual(result.ids, ['cold-1'])
    assert.deepEqual(result.workerIds, ['cold-1'])
    assert.deepEqual(result.coldSnapshotIds, [])
    assert.equal(result.saved.length, 1)
    const materialization = (result.saved[0]?.session as unknown as {materialization?: {values?: {contextTimeline?: unknown; contextActivity?: unknown}}})?.materialization
    assert.ok(materialization?.values?.contextTimeline !== undefined)
    assert.ok(materialization?.values?.contextActivity !== undefined)
  })

  test('sliced restore fold over 2000 events marks the folded session for own-cache reload even when coldSnapshot exists', async () => {
    const todoEvents = Array.from({length: 2_010}, (_, seq) => ({type: 'todo/write', seq, time: seq + 1, data: {}}) as unknown as SessionEvent)
    const result = await runPass({events: todoEvents, coldSnapshot: true, slicedFaces: true})
    assert.deepEqual(result.ids, ['cold-1'])
    assert.deepEqual(result.workerIds, ['cold-1'])
    assert.deepEqual(result.coldSnapshotIds, [])
    assert.equal(result.saved.length, 1)
    assert.ok((result.saved[0]?.session as unknown as {materialization?: unknown}).materialization !== undefined)
  })

  test('unsavable coldSnapshot result not saved to ownCache stays out of own-cache reload ids', async () => {
    const result = await runPass({events: messageEvents(4), coldSnapshot: true, slicedFaces: true})
    assert.deepEqual(result.ids, ['cold-1'])
    assert.deepEqual(result.workerIds, [])
    assert.deepEqual(result.coldSnapshotIds, ['cold-1'])
    assert.equal(result.saved.length, 0)
  })

  test('coldSnapshot result persisted to ownCache marks the folded session for own-cache reload', async () => {
    const result = await runPass({events: messageEvents(4), coldSnapshot: true, slicedFaces: true, savableColdSnapshot: true})
    assert.deepEqual(result.ids, ['cold-1'])
    assert.deepEqual(result.workerIds, ['cold-1'])
    assert.deepEqual(result.coldSnapshotIds, ['cold-1'])
    assert.equal(result.saved.length, 1)
  })
})
