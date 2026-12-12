import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { watchActivityBackfill } from '../../src/host/backfill'
import { cachedFaceOf } from '../../src/host/faces'
import { captureLogs, connectionOf, FAST_PACING, fakeState, trigger, until, type RouteBox } from './helpers/backfill'

describe('cachedFaceOf', () => {
  test('a cache with cachedSnapshot wins; a registry adapter wraps getProjectionsFromCache; neither is undefined', () => {
    const cache = { cachedSnapshot: () => ({ values: {} }) }
    assert.equal(cachedFaceOf(cache, {}), cache)
    const fromCache: unknown[] = []
    const adapted = cachedFaceOf({}, { getProjectionsFromCache: (header: unknown, keys: unknown, options: unknown) => {
      fromCache.push([header, keys, options])
      return { asOfSeq: 9, values: { contextTimeline: { ok: true } } }
    } })
    assert.deepEqual(adapted?.cachedSnapshot({ id: 'a' }, ['contextTimeline']), { asOfSeq: 9, values: { contextTimeline: { ok: true } } })
    assert.deepEqual(fromCache, [[{ id: 'a' }, ['contextTimeline'], { acceptLowerFormatVersion: true }]])
    assert.equal(cachedFaceOf(undefined, {}), undefined)
    assert.equal(cachedFaceOf({}, {}), undefined)
    assert.equal(cachedFaceOf(7, 7), undefined)
  })
})

describe('the rc.1-shaped cold fold', () => {
  test('a cache without coldSnapshot folds cold sessions inline when a config is given', async () => {
    const ctx = new Context()
    const state = fakeState([{ header: { id: 'a', cwd: '/repo/a' } }])
    const route: RouteBox = {}
    ctx.provide('connection', connectionOf(route))
    ctx.provide('sessionQuery', { listSessions: async () => state.listed })
    ctx.provide('sessionProjectionCache', {
      cachedSnapshot: (header: { id: string }) =>
        state.served.has(header.id) ? { asOfSeq: 0, values: { contextActivity: { days: {} }, contextTimeline: { ok: true } } } : undefined,
    })
    ctx.provide('sessionPersistence', {
      open: async (id: string) => {
        state.coldReads.push(id)
        return {
          header: { id, version: 1, createdAt: 1, cwd: `/repo/${id}`, isSeeded: false },
          inheritedEventCount: 0,
          read: async () => ({ events: [{ type: 'todo/write', seq: 0, time: 1, data: {} }] }),
          close: async () => {},
        }
      },
    })
    ctx.provide('sessions', {})
    const lines = captureLogs(ctx)
    const handle = watchActivityBackfill(ctx, undefined, FAST_PACING, { config: {} })
    await trigger(route)
    await until(() => (handle.coverage().complete ? true : undefined), 'the inline fold completed the pass')
    handle()
    assert.deepEqual(state.coldReads, ['a'])
    assert.deepEqual(lines.filter(l => l.level === 'info' && l.text.includes('backfilled for 1 session(s)')).length, 1)
    assert.deepEqual(lines.filter(l => l.level === 'warn'), [], 'the inline fold never warns')
  })

  test('the inline fold is refused without a config and without coldSnapshot', async () => {
    const ctx = new Context()
    const state = fakeState([{ header: { id: 'a', cwd: '/repo/a' } }])
    const route: RouteBox = {}
    ctx.provide('connection', connectionOf(route))
    ctx.provide('sessionQuery', { listSessions: async () => state.listed })
    ctx.provide('sessionProjectionCache', {
      cachedSnapshot: () => {},
    })
    ctx.provide('sessionPersistence', {
      open: async () => ({ header: { id: 'a', version: 1, createdAt: 1, cwd: '/repo/a', isSeeded: false }, inheritedEventCount: 0, read: async () => ({ events: [] }), close: async () => {} }),
    })
    ctx.provide('sessions', {})
    const dispose = watchActivityBackfill(ctx)
    await trigger(route)
    await new Promise(resolve => setTimeout(resolve, 20))
    dispose()
    assert.deepEqual(state.coldReads, [], 'no fold face and no config → the pass never arms')
  })

  test('an empty inline fold still completes with the -1 watermark', async () => {
    const ctx = new Context()
    const state = fakeState([{ header: { id: 'a', cwd: '/repo/a' } }])
    const route: RouteBox = {}
    ctx.provide('connection', connectionOf(route))
    ctx.provide('sessionQuery', { listSessions: async () => state.listed })
    ctx.provide('sessionProjectionCache', {
      cachedSnapshot: () => {},
    })
    ctx.provide('sessionPersistence', {
      open: async (id: string) => {
        state.coldReads.push(id)
        return {
          header: { id, version: 1, createdAt: 1, cwd: `/repo/${id}`, isSeeded: false },
          inheritedEventCount: 0,
          read: async () => ({ events: [] }),
          close: async () => {},
        }
      },
    })
    ctx.provide('sessions', {})
    const handle = watchActivityBackfill(ctx, undefined, FAST_PACING, { config: {} })
    await trigger(route)
    await until(() => (handle.coverage().complete ? true : undefined), 'the empty inline fold completed')
    handle()
    assert.deepEqual(state.coldReads, ['a'])
  })
})
