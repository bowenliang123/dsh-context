// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h, type ReactElement } from 'react'
import { describe, test, vi } from 'vitest'
import { detailStoreOf, resetTimelineDetailStores, useTimelineSource } from '../../src/client/timelineSource'
import type { ContextTimeline, ContextTimelineDetail } from '../../src/shared/types'
import { detail, DetailProbe, probeRead, slimHead, stubDetailFetch } from './helpers/detailFixtures'
import { isWatchUrl } from './helpers/fetch'
import { mount, until } from './helpers/kit'
import './timelineSourceHarness'

function ArchiveProbe(): ReactElement {
  const source = useTimelineSource({ sessionId: 's1' })
  return h('span', { 'data-k': 'arch' }, source.data?.systemArchive?.map(node => node.seq).join(',') ?? 'x')
}

describe('useTimelineSource', () => {
  test('a served system archive reaches the merged timeline', async () => {
    resetTimelineDetailStores()
    stubDetailFetch(() => ({ body: { ok: true, value: detail(1, { head: slimHead(1), systemArchive: [{ seq: 2, time: 200, tokens: 3 }] }) } }))
    const m = await mount(h(ArchiveProbe, null))
    try {
      await until(() => m.container.querySelector('[data-k="arch"]')?.textContent === '2', 'the system archive merges')
    } finally {
      await m.unmount()
    }
  })

  test('a refold never merges the previous generation into the pushed head', async () => {
    vi.useFakeTimers()
    const response = (value: ContextTimelineDetail) => ({ ok: true, json: async () => ({ ok: true, value }) })
    let resolve!: (value: ReturnType<typeof response>) => void
    let resolveSecond!: (value: ReturnType<typeof response>) => void
    let calls = 0
    const first = new Promise<ReturnType<typeof response>>(res => {
      resolve = res
    })
    const second = new Promise<ReturnType<typeof response>>(res => {
      resolveSecond = res
    })
    vi.stubGlobal('fetch', (input: unknown) => {
      if (isWatchUrl(input)) return Promise.resolve({ ok: true, json: async () => ({ ok: true, value: null }) })
      calls++
      return calls === 1 ? first : second
    })
    const m = await mount(h(DetailProbe, { sessionId: 's1', value: slimHead(5) }))
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300)
      })
      await m.update(h(DetailProbe, { sessionId: 's1', value: slimHead(2) }))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300)
      })
      await act(async () => {
        resolve(response(detail(5)))
        await vi.advanceTimersByTimeAsync(0)
      })
      assert.equal(probeRead(m.container, 'rev'), '2')
      assert.equal(probeRead(m.container, 'state'), 'loading')
      assert.equal(probeRead(m.container, 'steps'), '0', 'no rows from the discarded generation')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300)
      })
      assert.equal(calls, 2)
      assert.equal(probeRead(m.container, 'state'), 'loading')
      await act(async () => {
        resolveSecond(response(detail(2)))
        await vi.advanceTimersByTimeAsync(0)
      })
      assert.equal(probeRead(m.container, 'state'), 'ready')
      assert.equal(detailStoreOf('s1').getSnapshot().detail?.rev, 2)
    } finally {
      await m.unmount()
    }
  })

  test('the inline generation serves its own series, zeroing an omitted read, and never fetches', async () => {
    let calls = 0
    stubDetailFetch(() => {
      calls++
      return { body: { ok: true, value: detail(1) } }
    })
    const inline: ContextTimeline = {
      ok: true,
      model: 'inline-m',
      current: { system: 1, tools: 2, user: 3, inject: 0, skill: 0, assistant: 4, tool: 5, total: 15 },
      requests: [
        { seq: 1, time: 0, system: 1, tools: 2, user: 3, inject: 0, assistant: 4, tool: 5, total: 15, prompt: 100 },
        { seq: 2, time: 0, system: 1, tools: 2, user: 3, inject: 0, assistant: 4, tool: 5, total: 15, prompt: 100, cacheRead: 40 },
      ],
      events: [],
      nodes: [],
      droppedNodes: 0,
      archive: [],
    }
    const m = await mount(h(DetailProbe, { sessionId: 's1', value: inline }))
    await new Promise(resolve => setTimeout(resolve, 350))
    assert.equal(probeRead(m.container, 'state'), 'legacy')
    assert.equal(probeRead(m.container, 'steps'), '2')
    assert.equal(probeRead(m.container, 'cache'), '0,40')
    assert.equal(probeRead(m.container, 'model'), 'inline-m')
    assert.equal(calls, 0, 'the inline generation never opens the detail channel')
    await act(async () => {
      ;(m.container.querySelector('[data-k="retry"]') as HTMLElement).click()
    })
    await m.unmount()
  })

  test('the cold start: no pushed value opens the channel itself and renders from the read', async () => {
    let resolveRead!: () => void
    vi.stubGlobal(
      'fetch',
      () =>
        new Promise(res => {
          resolveRead = () => {
            res({ ok: true, status: 200, json: async () => ({ ok: true, value: detail(2, { head: slimHead(2) }) }) })
          }
        }),
    )
    const m = await mount(h(DetailProbe, { sessionId: 's1', value: undefined }))
    assert.equal(probeRead(m.container, 'state'), 'loading')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    await act(async () => {
      resolveRead()
    })
    await until(() => probeRead(m.container, 'state') === 'ready', 'the cold read never landed')
    assert.equal(probeRead(m.container, 'model'), 'm', 'the read head renders')
    assert.equal(probeRead(m.container, 'rev'), '2')
    assert.equal(probeRead(m.container, 'steps'), '1', 'the read collections merge')
    await m.unmount()
  })

  test('a pushed head arriving after the cold read takes the channel back', async () => {
    let servedRev = 1
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, value: detail(servedRev, { head: slimHead(servedRev, { model: servedRev === 1 ? 'cold-m' : 'pushed-m' }) }) }),
    }))
    // oxlint-disable-next-line eslint/prefer-const -- assigned after the cold render; const cannot be reassigned later
    let pushed: unknown
    function PushProbe(): ReactElement {
      return h(DetailProbe, { sessionId: 's1', useProjection: (key: string) => (key === 'contextTimeline' ? pushed : undefined) })
    }
    const m = await mount(h(PushProbe, null))
    await until(() => probeRead(m.container, 'state') === 'ready', 'the cold read never landed')
    assert.equal(probeRead(m.container, 'model'), 'cold-m')
    servedRev = 2
    pushed = slimHead(2, { model: 'pushed-m' })
    await m.update(h(PushProbe, null))
    assert.equal(probeRead(m.container, 'model'), 'pushed-m', 'the pushed head wins at once')
    assert.equal(probeRead(m.container, 'rev'), '2', 'the pushed revision renders')
    await until(() => detailStoreOf('s1').getSnapshot().detail?.rev === 2, 'the pushed head never trailed the channel')
    await m.unmount()
  })

  test('an unrenderable start — headless payload, absent answer, or no session id — types the failure', async () => {
    for (const [label, body, value] of [
      ['headless', { ok: true, value: detail(1) }, undefined],
      ['absent', { ok: true, value: null }, undefined],
      ['absent beside a served head', { ok: true, value: null }, slimHead(1)],
    ] as const) {
      resetTimelineDetailStores()
      stubDetailFetch(() => ({ body }))
      const m = await mount(h(DetailProbe, { sessionId: 's1', value }))
      await until(() => probeRead(m.container, 'state') === 'failed', `the ${label} cold start never surfaced its failure`)
      await m.unmount()
    }
    let emptyCalls = 0
    stubDetailFetch(() => {
      emptyCalls++
      return { body: { ok: true, value: detail(1, { head: slimHead(1) }) } }
    })
    const m = await mount(h(DetailProbe, { sessionId: '', value: undefined }))
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(probeRead(m.container, 'state'), 'loading', 'no session address keeps the waiting screen')
    assert.equal(emptyCalls, 0, 'no session address opens no channel')
    await m.unmount()
  })

  test('the split generation: counters render off the head immediately, the detail lands through the channel', async () => {
    let resolveRead!: () => void
    vi.stubGlobal(
      'fetch',
      () =>
        new Promise(res => {
          resolveRead = () => {
            res({
              ok: true,
              status: 200,
              json: async () => ({
                ok: true,
                value: detail(3, {
                  surfaceFloor: 2,
                  archiveFloor: 5,
                  fileOps: [{ seq: 2, path: 'a.ts', kind: 'read', tool: 'read', err: false, added: 0, removed: 0 }],
                  fileOpsFloor: 4,
                  spans: [
                    { kind: 'ttft', start: 0, end: 100 },
                    { kind: 'other', start: 100, end: 1_400 },
                  ],
                }),
              }),
            })
          }
        }),
    )
    const m = await mount(h(DetailProbe, { sessionId: 's1', value: slimHead(3) }))
    assert.equal(probeRead(m.container, 'state'), 'loading')
    assert.equal(probeRead(m.container, 'turns'), '1', 'the head counters render before the detail lands')
    assert.equal(probeRead(m.container, 'steps'), '0', 'the collections wait for the channel')
    assert.equal(probeRead(m.container, 'floors'), 'x/x', 'no floors before the detail')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    await act(async () => {
      resolveRead()
    })
    await until(() => probeRead(m.container, 'state') === 'ready', 'the detail never landed')
    assert.equal(probeRead(m.container, 'steps'), '1', 'the merged requests serve')
    assert.equal(probeRead(m.container, 'rev'), '3')
    assert.equal(probeRead(m.container, 'floors'), '2/5', 'the detail floors merge')
    assert.equal(probeRead(m.container, 'ops'), '1', 'the op log merges')
    assert.equal(probeRead(m.container, 'spans'), '2', 'the strip spans merge')
    await m.unmount()
  })

  test('a rev bump on the pushed head refetches the detail', async () => {
    let served = 3
    stubDetailFetch(() => ({ body: { ok: true, value: detail(served) } }))
    const m = await mount(h(DetailProbe, { sessionId: 's1', value: slimHead(3) }))
    await until(() => probeRead(m.container, 'state') === 'ready', 'the first read never landed')
    assert.equal(detailStoreOf('s1').getSnapshot().detail?.rev, 3)
    served = 4
    await m.update(h(DetailProbe, { sessionId: 's1', value: slimHead(4) }))
    assert.equal(probeRead(m.container, 'rev'), '4')
    await until(() => detailStoreOf('s1').getSnapshot().detail?.rev === 4, 'the refetch never landed')
    await m.unmount()
  })

  test('a failed read, cold or beside a served head, arms the retry affordance which refires the read', async () => {
    for (const value of [undefined, slimHead(1)]) {
      const scenario = value === undefined ? 'cold' : 'served head'
      resetTimelineDetailStores()
      let online = false
      let calls = 0
      stubDetailFetch(() => {
        calls++
        if (!online) throw new Error('offline')
        return { body: { ok: true, value: detail(1, { head: slimHead(1) }) } }
      })
      const m = await mount(h(DetailProbe, { sessionId: 's1', value }))
      await until(() => probeRead(m.container, 'state') === 'failed', `the failure never surfaced: ${scenario}`)
      if (value === undefined) assert.equal(probeRead(m.container, 'steps'), 'null')
      online = true
      await act(async () => {
        ;(m.container.querySelector('[data-k="retry"]') as HTMLElement).click()
      })
      await until(() => probeRead(m.container, 'state') === 'ready', `the retry never recovered: ${scenario}`)
      assert.ok(calls >= 2)
      await m.unmount()
    }
  })

  test('an omitted cache read serves as an explicit zero once the route reports reads', async () => {
    stubDetailFetch(() => ({
      body: {
        ok: true,
        value: detail(1, {
          requests: [
            { seq: 1, time: 0, total: 10, prompt: 100 },
            { seq: 2, time: 0, total: 10, prompt: 100, cacheRead: 40 },
          ],
        }),
      },
    }))
    const reported = await mount(h(DetailProbe, { sessionId: 's1', value: slimHead(1) }))
    await until(() => probeRead(reported.container, 'state') === 'ready', 'the reporting detail never landed')
    assert.equal(probeRead(reported.container, 'cache'), '0,40')
    await reported.unmount()

    resetTimelineDetailStores()
    stubDetailFetch(() => ({ body: { ok: true, value: detail(1, { requests: [{ seq: 1, time: 0, total: 10, prompt: 100 }] }) } }))
    const silent = await mount(h(DetailProbe, { sessionId: 's2', value: slimHead(1) }))
    await until(() => probeRead(silent.container, 'state') === 'ready', 'the silent detail never landed')
    assert.equal(probeRead(silent.container, 'cache'), 'x', 'a route that never reports reads keeps its gaps')
    await silent.unmount()
  })
})
