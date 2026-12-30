import assert from 'node:assert/strict'
import {afterEach, describe, test, vi} from 'vitest'
import {TOOL_SOURCES_ROUTE} from '../../src/client/apiRoutes'
import {readToolSources, toolSourcesOf} from '../../src/client/toolSources'
import {TOOL_SOURCES_BATCH_MAX} from '../../src/shared/types'

describe('toolSourcesOf', () => {
  test('narrows only non-empty string sources and rejects non-plain containers', () => {
    assert.equal(toolSourcesOf(null), null)
    assert.equal(toolSourcesOf({}), null)
    assert.equal(toolSourcesOf({sources: []}), null)
    assert.equal(toolSourcesOf({sources: 'x'}), null)
    assert.deepEqual(toolSourcesOf({sources: {}}), new Map())
    assert.deepEqual(toolSourcesOf({sources: {a: '', b: 1, c: null}}), new Map())
    assert.deepEqual(
      toolSourcesOf({sources: {a: 'pkg', b: '', c: 3, d: 'other'}}),
      new Map([
        ['a', 'pkg'],
        ['d', 'other'],
      ]),
    )
  })
})

describe('readToolSources', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('skips empty requests and posts deduplicated name lists to the tools route', async () => {
    const bodies: unknown[] = []
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      bodies.push(init?.body === undefined ? undefined : JSON.parse(init.body as string))
      return {ok: true, json: async () => ({ok: true, value: {sources: {read: '@deepseek-ai/dsh-tool-fs'}}})} as unknown as Response
    })
    assert.equal(await readToolSources([]), null)
    assert.deepEqual(bodies, [])
    const sources = await readToolSources(['read', 'read'])
    assert.equal(TOOL_SOURCES_ROUTE, 'api/dsh-context/tools')
    assert.deepEqual(bodies, [{names: ['read']}])
    assert.deepEqual(sources, new Map([['read', '@deepseek-ai/dsh-tool-fs']]))
  })

  test('chunks large tool lists across the shared batch cap and merges every result without dropping long names', async () => {
    const bodies: {names: string[]}[] = []
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      const sent = JSON.parse(init?.body as string) as {names: string[]}
      bodies.push(sent)
      const sources: Record<string, string> = {}
      for (const n of sent.names) if (n !== 'tool_2') sources[n] = 'pkg'
      return {ok: true, json: async () => ({ok: true, value: {sources}})} as unknown as Response
    })
    const longName = `long_${'x'.repeat(400)}`
    const input = Array.from({length: TOOL_SOURCES_BATCH_MAX * 2 + 3}, (_, i) => `tool_${String(i)}`)
    input.push(input[0], longName)
    const merged = await readToolSources(input)
    assert.equal(bodies.length, 3)
    assert.equal(bodies[0].names.length, TOOL_SOURCES_BATCH_MAX)
    assert.equal(bodies[1].names.length, TOOL_SOURCES_BATCH_MAX)
    assert.equal(bodies[2].names.length, 4)
    assert.equal(merged?.size, TOOL_SOURCES_BATCH_MAX * 2 + 3)
    assert.equal(merged?.get(longName), 'pkg')
  })

  test('route failures and empty answers read null without rejecting', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new Error('down')
    })
    assert.equal(await readToolSources(['read']), null)
    vi.stubGlobal('fetch', async () => ({ok: true, json: async () => ({ok: true, value: {sources: {}}})}) as unknown as Response)
    assert.equal(await readToolSources(['read']), null)
    vi.stubGlobal('fetch', async () => ({ok: true, json: async () => ({ok: true, value: null})}) as unknown as Response)
    assert.equal(await readToolSources(['read']), null)

    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls++
      if (calls === 1) return {ok: true, json: async () => ({ok: true, value: {sources: {a: 'pkg'}}})} as unknown as Response
      return {ok: false, json: async () => ({})} as unknown as Response
    })
    assert.equal(await readToolSources(Array.from({length: TOOL_SOURCES_BATCH_MAX + 1}, (_, i) => `t${String(i)}`)), null)
  })
})
