import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {TOOL_SOURCES_ROUTE as CLIENT_TOOL_SOURCES_ROUTE} from '../../src/client/apiRoutes'
import type {ToolAttribution} from '../../src/host/attribution'
import {TOOL_SOURCES_ROUTE, watchToolSourcesRoute} from '../../src/host/toolSourcesRoute'
import {TOOL_SOURCES_BATCH_MAX, UNKNOWN_TOOL_SOURCE} from '../../src/shared/types'
import {connectionOf, fakeCtx, postJson} from './helpers/ctx'

describe('tool sources route', () => {
  test('mounts at the paired path and resolves deduplicated, bounded names through ownerOf', async () => {
    const calls: string[] = []
    const attribution: ToolAttribution = {
      ownerOf(name: string): string | undefined {
        calls.push(name)
        if (name === 'read') return '@deepseek-ai/dsh-tool-fs'
        if (name === 'mcp__srv__t') return 'mcp:srv'
        if (name.startsWith(`mcp__${'s'.repeat(20)}`)) return '@deepseek-ai/dsh-tool-fs'
        if (name === UNKNOWN_TOOL_SOURCE) return UNKNOWN_TOOL_SOURCE
        return undefined
      },
    }
    const fake = fakeCtx({connection: connectionOf()})
    watchToolSourcesRoute(fake.ctx, attribution)
    assert.equal(fake.captured.path, TOOL_SOURCES_ROUTE)
    assert.equal(TOOL_SOURCES_ROUTE.slice(1), CLIENT_TOOL_SOURCES_ROUTE)

    const longMcpName = `mcp__${'s'.repeat(300)}__t`
    const body = (await postJson(fake.captured, TOOL_SOURCES_ROUTE, {names: ['read', 'read', 'mcp__srv__t', longMcpName, 'unknown_tool', '', 42, UNKNOWN_TOOL_SOURCE]})) as {
      ok: boolean
      value: {sources: Record<string, string>}
    }
    assert.equal(body.ok, true)
    assert.deepEqual(body.value.sources, {read: '@deepseek-ai/dsh-tool-fs', mcp__srv__t: 'mcp:srv', [longMcpName]: '@deepseek-ai/dsh-tool-fs', [UNKNOWN_TOOL_SOURCE]: UNKNOWN_TOOL_SOURCE})
    assert.deepEqual(calls, ['read', 'mcp__srv__t', longMcpName, 'unknown_tool', UNKNOWN_TOOL_SOURCE])

    calls.length = 0
    const capped = (await postJson(fake.captured, TOOL_SOURCES_ROUTE, {names: Array.from({length: TOOL_SOURCES_BATCH_MAX + 8}, (_, i) => `tool_${String(i)}`)})) as {
      ok: boolean
      value: {sources: Record<string, string>}
    }
    assert.equal(capped.ok, true)
    assert.deepEqual(capped.value.sources, {})
    assert.equal(calls.length, TOOL_SOURCES_BATCH_MAX)
  })

  test('rejects malformed JSON and non-array names with bad-request instead of throwing', async () => {
    const fake = fakeCtx({connection: connectionOf()})
    watchToolSourcesRoute(fake.ctx, {ownerOf: () => 'pkg'})
    const badJson = await fake.captured.fetch!(new Request(`http://dsh.test${TOOL_SOURCES_ROUTE}`, {method: 'POST', body: 'not json'}))
    const badJsonBody = (await badJson.json()) as {ok: boolean; error: {code: string}}
    assert.equal(badJsonBody.ok, false)
    assert.equal(badJsonBody.error.code, 'dsh-context/bad-request')

    for (const bad of [null, [], 'str', {}, {names: 'read'}, {names: null}]) {
      const body = (await postJson(fake.captured, TOOL_SOURCES_ROUTE, bad)) as {ok: boolean; error: {code: string}}
      assert.equal(body.ok, false)
      assert.equal(body.error.code, 'dsh-context/bad-request')
    }
  })
})
