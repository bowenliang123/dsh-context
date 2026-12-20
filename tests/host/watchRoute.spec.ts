import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { WATCH_ROUTE, watchDetailPresence } from '../../src/host/watchRoute'
import { connectionOf, fakeCtx } from './helpers/ctx'

function mount() {
  const fake = fakeCtx({ connection: connectionOf() })
  const calls: string[] = []
  watchDetailPresence(fake.ctx, {
    detail: { watch: id => { calls.push(`detail:${id}`) } },
    recent: { watch: id => { calls.push(`recent:${id}`) } },
  })
  const route = fake.routes.get(WATCH_ROUTE)
  assert.ok(route?.fetch !== undefined)
  const call = async (body: unknown): Promise<{ ok: boolean; error?: { code: string } }> => {
    const response = await route.fetch!(new Request(`http://dsh.test${WATCH_ROUTE}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }))
    return await response.json() as never
  }
  return { fake, calls, call }
}

describe('dsh-context watch route', () => {
  test('without the connection face the route never registers', () => {
    const fake = fakeCtx({})
    watchDetailPresence(fake.ctx, {
      detail: { watch: () => {} },
      recent: { watch: () => {} },
    })
    assert.equal(fake.routes.has(WATCH_ROUTE), false)
  })

  test('renews the requested shadow and rejects malformed targets', async () => {
    const { fake, calls, call } = mount()
    assert.equal((await call({ sessionId: 's1', detail: true })).ok, true)
    assert.equal((await call({ sessionId: 's2', recent: true })).ok, true)
    assert.equal((await call({ sessionId: 's3', detail: true, recent: true })).ok, true)
    assert.deepEqual(calls, ['detail:s1', 'recent:s2', 'detail:s3', 'recent:s3'])
    for (const invalid of [
      'not-json',
      null,
      {},
      { sessionId: '', detail: true },
      { sessionId: 7, detail: true },
      { sessionId: 's1' },
      { sessionId: 's1', detail: false, recent: false },
    ]) {
      const reply = await call(invalid)
      assert.equal(reply.ok, false)
      assert.equal(reply.error?.code, 'dsh-context/bad-request')
    }
    assert.equal(calls.length, 4)
    fake.dispose()
  })
})
