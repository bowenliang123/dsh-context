import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { watchActivityBackfill } from '../../src/host/backfill'
import { arm, assertIssueDetail, captureLogs, FAST_PACING, fakeState, trigger, until } from './helpers/backfill'
import { assertTextIncludesAll } from '../assertions'

describe('watchActivityBackfill host-refused logs', () => {
  test('a host-refused log reports unreadable instead of a fold failure and is retried on the next pass', async () => {
    const ctx = new Context()
    const state = fakeState([
      { header: { id: 'good', cwd: '/repo/good' } },
      { header: { id: 'corrupt', cwd: '/repo/corrupt' } },
    ])
    let refuse = true
    const route = arm(ctx, state, {
      sessionPersistence: {
        open: async (id: string) => {
          if (id === 'corrupt' && refuse) {
            const error = new Error('stored log is corrupt: assistant/message repeats advertised tool call abc')
            error.name = 'SessionPersistenceCorruptionError'
            throw error
          }
          return {
            header: { id, version: 1, createdAt: 1, cwd: '/repo', isSeeded: false },
            inheritedEventCount: 0,
            read: async () => ({ events: [] }),
            close: async () => {},
          }
        },
      },
    })
    const lines = captureLogs(ctx)
    const handle = watchActivityBackfill(ctx, undefined, FAST_PACING)
    await trigger(route)
    await until(() => (handle.coverage().complete ? true : undefined), 'the unreadable pass settled')
    assert.deepEqual(handle.coverage(), {
      complete: true,
      remaining: 0,
      failed: 0,
      running: false,
      total: 2,
      covered: 1,
      unsupported: 0,
      unreadable: 1,
      unreadableSessions: [{
        id: 'corrupt',
        reason: 'SessionPersistenceCorruptionError: stored log is corrupt: assistant/message repeats advertised tool call abc',
      }],
    })
    const warns = lines.filter(line => line.level === 'warn')
    assert.equal(warns.length, 1, 'one warn names the refused log')
    assertTextIncludesAll(warns[0].text, ['cannot read "corrupt"', 'SessionPersistenceCorruptionError'])
    assert.ok(lines.some(line => line.level === 'info' && line.text.includes('left 1 session(s) unreadable')))
    refuse = false
    await trigger(route)
    await until(
      () => (handle.coverage().unreadable === 0 && handle.coverage().covered === 2 ? true : undefined),
      'the next pass retried the log once the host could read it',
    )
    assert.deepEqual(handle.coverage(), { complete: true, remaining: 0, failed: 0, running: false, total: 2, covered: 2, unsupported: 0, unreadable: 0 })
    handle()
  })

  test('unreadable detail is bounded and reasons are truncated', async () => {
    const ctx = new Context()
    const ids = Array.from({ length: 17 }, (_, index) => `bad${index}`)
    const state = fakeState(ids.map(id => ({ header: { id, cwd: `/repo/${id}` } })))
    const route = arm(ctx, state, {
      sessionPersistence: {
        open: async () => {
          const error = new Error('x'.repeat(400))
          error.name = 'SessionPersistenceCorruptionError'
          throw error
        },
      },
    })
    const handle = watchActivityBackfill(ctx, undefined, FAST_PACING)
    await trigger(route)
    await until(() => (handle.coverage().complete ? true : undefined), 'the unreadable pass settled')
    const coverage = handle.coverage()
    assert.equal(coverage.unreadable, 17)
    assertIssueDetail(coverage.unreadableSessions, 'bad0')
    assert.equal(coverage.failed, 0)
    assert.equal(coverage.remaining, 0)
    handle()
  })

  test('SQLite storage refusal codes count as unreadable logs', async () => {
    const ctx = new Context()
    const codes = ['SESSION_STORAGE_CORRUPT', 'SESSION_STORAGE_MISSING', 'SESSION_STORAGE_IDENTITY', 'SESSION_STORAGE_FORMAT', 'SESSION_STORAGE_UPGRADE']
    const state = fakeState(codes.map((_, index) => ({ header: { id: `sqlite-${index}`, cwd: `/repo/sqlite-${index}` } })))
    const route = arm(ctx, state, {
      sessionPersistence: {
        open: async (id: string) => {
          const error = new Error(`sqlite refused ${id}`) as Error & { code?: string }
          error.name = 'HarnessError'
          error.code = codes[Number(id.slice(-1))]
          throw error
        },
      },
    })
    const handle = watchActivityBackfill(ctx, undefined, FAST_PACING)
    await trigger(route)
    await until(() => (handle.coverage().complete ? true : undefined), 'the SQLite refusal pass settled')
    const coverage = handle.coverage()
    assert.equal(coverage.unreadable, codes.length)
    assert.equal(coverage.failed, 0)
    assert.equal(coverage.unreadableSessions?.length, codes.length)
    assert.ok(coverage.unreadableSessions?.every(entry => entry.reason.startsWith('HarnessError: sqlite refused')))
    handle()
  })

  test('a transient SQLite storage lock remains a retryable fold failure', async () => {
    const ctx = new Context()
    const state = fakeState([{ header: { id: 'locked', cwd: '/repo/locked' } }])
    const route = arm(ctx, state, {
      sessionPersistence: {
        open: async () => {
          const error = new Error('SQLite Session database is locked') as Error & { code?: string }
          error.name = 'HarnessError'
          error.code = 'SESSION_STORAGE_LOCKED'
          throw error
        },
      },
    })
    const handle = watchActivityBackfill(ctx, undefined, FAST_PACING)
    await trigger(route)
    const failed = await until(
      () => (!handle.coverage().running && handle.coverage().failed === 1 ? handle.coverage() : undefined),
      'the locked pass settled',
    )
    assert.equal(failed.unreadable, 0)
    assert.equal(failed.failed, 1)
    assert.equal(failed.complete, false)
    assert.equal(failed.failedSessions?.[0]?.reason, 'HarnessError: SQLite Session database is locked')
    handle()
  })
})
