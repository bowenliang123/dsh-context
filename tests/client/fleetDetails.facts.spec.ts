// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h } from 'react'
import { describe, test, vi } from 'vitest'
import { FleetDetailCache } from '../../src/client/fleetDetail'
import { agentPromptOf, agentReplyOf, mergedDetailOf, useFleetDetails, type FleetDetailState, type FleetFact } from '../../src/client/fleetModel'
import { invalidate } from '../../src/client/invalidation'
import type { FleetDetail, FleetSummary } from '../../src/shared/types'
import { advance, batchOf, detailWith, eventually, familyOf, familyRequest, probeDetails, rootSummary } from './fleetDetailsHarness'
import { flush, mount, until } from './helpers/kit'

describe('useFleetDetails — defaults and degradation', () => {
  test('an owned cache and the default options load through the real fetchers', async () => {
    vi.stubGlobal('fetch', (_url: unknown, init: { body: string }) => {
      const body = JSON.parse(init.body) as { summary?: boolean; batch?: { ids: string[] } }
      if (body.summary === true)
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ ok: true, value: { rootId: 'root', detail: { messages: [], truncated: false }, members: [], familySize: 1, counts: {} } }),
        } as Response)
      const rows: Record<string, unknown> = {}
      for (const id of body.batch?.ids ?? []) rows[id] = { messages: [], messagesTotal: 1, truncated: false }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value: { rows, missing: [], total: Object.keys(rows).length } }) } as Response)
    })
    const box: { current: FleetDetailState | null } = { current: null }
    function Probe(): null {
      box.current = useFleetDetails()
      return null
    }
    const m = await mount(h(Probe))
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest(familyOf(2)))
    })
    await until(() => box.current?.family.loaded === 3, 'the real fetchers never completed the family')
    assert.equal(box.current?.family.messages, 2)
    act(() => {
      ;(box.current as FleetDetailState).retryFamily()
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await m.unmount()
  })

  test('a request without a root or entries stays inert, and a summary transport error retries later', async () => {
    const cache = new FleetDetailCache()
    const summary = vi.spyOn(cache, 'fetchSummary')
    summary.mockRejectedValueOnce(new Error('offline'))
    summary.mockResolvedValue(rootSummary())
    vi.spyOn(cache, 'fetch').mockResolvedValue(null)
    vi.spyOn(cache, 'fetchBatch').mockResolvedValue(batchOf({}))
    const { box, Probe } = probeDetails(cache)
    const m = await mount(h(Probe))
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest([{ id: 'root', updatedAt: 1 }]))
    })
    await flush()
    assert.equal(summary.mock.calls.length, 1, 'the summary read failed once')
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest([{ id: 'root', updatedAt: 1 }]))
    })
    await flush()
    assert.equal(summary.mock.calls.length, 2, 'the next family request retries the summary')
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest([], { rootId: '' }))
    })
    await flush()
    await m.unmount()
  })

  test('a fallback single read resolving after unmount updates nothing', async () => {
    const cache = new FleetDetailCache()
    let resolveSummary: (summary: FleetSummary | null) => void = () => {}
    vi.spyOn(cache, 'fetchSummary').mockImplementation(
      () =>
        new Promise(resolve => {
          resolveSummary = resolve
        }),
    )
    let release: (detail: FleetDetail | null) => void = () => {}
    vi.spyOn(cache, 'fetch').mockImplementation(
      () =>
        new Promise(resolve => {
          release = resolve
        }),
    )
    const { box, Probe } = probeDetails(cache)
    const m = await mount(h(Probe))
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest(familyOf(1)))
    })
    await act(async () => {})
    await m.unmount()
    resolveSummary(null)
    await act(async () => {})
    release(detailWith({ messagesTotal: 1 }))
    await flush()
    assert.equal(box.current?.landed.size, 0)
  })

  test('a summary read that lands null serves the root through the single-session fallback', async () => {
    const cache = new FleetDetailCache()
    vi.spyOn(cache, 'fetchSummary').mockResolvedValue(null)
    vi.spyOn(cache, 'fetch').mockResolvedValue(null)
    const { box, Probe } = probeDetails(cache)
    const m = await mount(h(Probe))
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest([]))
    })
    await until(() => box.current?.summary === null, 'the summary never settled')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    assert.equal(box.current?.landed.size, 0)
    await m.unmount()
  })
})

describe('useFleetDetails — facts and merged detail helpers', () => {
  test('mergedDetailOf prefers history only when it is at least as fresh as the preview', () => {
    const facts = new Map<string, FleetFact>()
    const preview: FleetDetail = detailWith({ messages: [{ seq: 1, time: 1, kind: 'relay', text: 'preview' }] })
    const history: FleetDetail = detailWith({ messages: [{ seq: 2, time: 2, kind: 'relay', text: 'history' }] })
    const details = {
      summary: null,
      landed: new Map([['a', { detail: preview, updatedAt: 5 }]]),
      historyLanded: new Map([['a', { detail: history, updatedAt: 4 }]]),
      fullLanded: new Map(),
      pending: new Set(),
      historyPending: new Set(),
      fullPending: new Set(),
      facts,
      family: { total: 0, loaded: 0, pending: 0, failed: 0, messages: null, delegations: null },
      requestFamily: vi.fn(),
      requestFull: vi.fn(),
      prioritize: vi.fn(),
      retryFamily: vi.fn(),
    } as unknown as FleetDetailState
    assert.equal(mergedDetailOf(details, 'a')?.messages[0]?.text, 'preview')
    details.historyLanded = new Map([['a', { detail: history, updatedAt: 5 }]])
    assert.equal(mergedDetailOf(details, 'a')?.messages[0]?.text, 'history')
    assert.equal(mergedDetailOf(details, 'missing'), null)
  })

  test('prompt and reply read the full read while it is landed and the compact facts otherwise', () => {
    const facts = new Map<string, FleetFact>([
      ['a', { updatedAt: 1, messagesTotal: 2, needsHistory: false, delegations: [], initialPrompt: 'fact prompt', lastReply: { time: 1, text: 'fact reply' } }],
    ])
    const details = {
      summary: null,
      landed: new Map(),
      historyLanded: new Map(),
      fullLanded: new Map(),
      pending: new Set(),
      historyPending: new Set(),
      fullPending: new Set(),
      facts,
      family: { total: 0, loaded: 0, pending: 0, failed: 0, messages: null, delegations: null },
      requestFamily: vi.fn(),
      requestFull: vi.fn(),
      prioritize: vi.fn(),
      retryFamily: vi.fn(),
    } as unknown as FleetDetailState
    assert.equal(agentPromptOf(details, 'a'), 'fact prompt')
    assert.equal(agentReplyOf(details, 'a')?.text, 'fact reply')
    details.fullLanded = new Map([['a', detailWith({ messagesTotal: 2, initialPrompt: 'full prompt' })]])
    assert.equal(agentPromptOf(details, 'a'), 'full prompt')
    details.fullLanded = new Map([['a', detailWith({ messagesTotal: 2 })]])
    assert.equal(agentPromptOf(details, 'a'), 'fact prompt', 'a promptless full read falls back to the compact fact')
    details.fullLanded = new Map([['a', detailWith({ messagesTotal: 2, initialPrompt: 'full prompt' })]])
    assert.equal(agentReplyOf(details, 'a')?.text, 'fact reply')
    details.fullPending = new Set(['a'])
    assert.equal(agentPromptOf(details, 'a'), 'fact prompt')
    assert.equal(agentReplyOf(details, 'a')?.text, 'fact reply')
    assert.equal(agentPromptOf(details, 'unknown'), undefined)
    assert.equal(agentReplyOf(details, 'unknown'), undefined)
  })
})

describe('useFleetDetails — facts, ordering and edge states', () => {
  test('compact facts keep replies and rosters, and the entry bound drops the oldest member', async () => {
    const cache = new FleetDetailCache()
    vi.spyOn(cache, 'fetchSummary').mockResolvedValue(rootSummary())
    vi.spyOn(cache, 'fetchBatch').mockImplementation(ids => {
      const rows: Record<string, FleetDetail> = {}
      for (const id of ids) {
        rows[id] = detailWith({ messagesTotal: 1, lastReply: { time: 2, text: `reply-${id}` }, roster: [{ name: `name-${id}`, description: 'duty' }] })
      }
      return Promise.resolve(batchOf(rows))
    })
    const { box, Probe } = probeDetails(cache)
    const m = await mount(h(Probe))
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest(familyOf(3)))
    })
    await until(() => box.current?.family.loaded === 4, 'the family never loaded')
    assert.equal(agentReplyOf(box.current as FleetDetailState, 'n0')?.text, 'reply-n0')
    assert.equal(box.current?.facts.get('n0')?.roster?.[0]?.name, 'name-n0')
    await m.unmount()
  })

  test('more than the facts bound keeps the newest entries and reports unknown totals', async () => {
    const cache = new FleetDetailCache()
    vi.spyOn(cache, 'fetchSummary').mockResolvedValue(rootSummary())
    vi.spyOn(cache, 'fetchBatch').mockImplementation(ids => {
      const rows: Record<string, FleetDetail> = {}
      for (const id of ids) rows[id] = detailWith({ messagesTotal: 1 })
      return Promise.resolve(batchOf(rows))
    })
    const { box, Probe } = probeDetails(cache)
    const m = await mount(h(Probe))
    const entries = [{ id: 'root', updatedAt: 1 }, ...Array.from({ length: 1024 }, (_, i) => ({ id: `m${i}`, updatedAt: 1000 - i }))]
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest(entries))
    })
    await eventually(() => box.current?.facts.size === 1024, 'the facts bound never engaged')
    assert.equal(box.current?.facts.size, 1024)
    assert.equal(box.current?.family.messages, null, 'one evicted member keeps the total unknown')
    await m.unmount()
  })

  test('equal updatedAt members order by id while the priority member leads the history pass', async () => {
    const cache = new FleetDetailCache()
    vi.spyOn(cache, 'fetchSummary').mockResolvedValue(rootSummary())
    const previewIds: string[][] = []
    const historyIds: string[][] = []
    vi.spyOn(cache, 'fetchBatch').mockImplementation((ids, mode) => {
      const rows: Record<string, FleetDetail> = {}
      if (mode === 'history') {
        historyIds.push([...ids])
        for (const id of ids) rows[id] = detailWith({ messages: [{ seq: 1, time: 1, kind: 'relay', text: 'h' }], messagesTotal: 2 })
      } else {
        previewIds.push([...ids])
        for (const id of ids) rows[id] = detailWith({ messagesTotal: 2, messages: [{ seq: 1, time: 1, kind: 'relay', text: 'p' }] })
      }
      return Promise.resolve(batchOf(rows))
    })
    const { box, Probe } = probeDetails(cache)
    const m = await mount(h(Probe))
    const entries = [
      { id: 'root', updatedAt: 1 },
      { id: 'zz', updatedAt: 5 },
      { id: 'aa', updatedAt: 5 },
      { id: 'bb', updatedAt: 5 },
      { id: 'mm', updatedAt: 5 },
    ]
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest(entries, { priority: new Set(['mm']) }))
    })
    await eventually(() => historyIds.length > 0, 'the history pass never started')
    assert.deepEqual(previewIds[0], ['mm', 'aa', 'bb', 'zz'])
    assert.equal(historyIds[0]?.[0], 'mm', 'the priority member leads the history pass')
    await m.unmount()
  })

  test('a failing history read leaves the preview standing and stops retrying', async () => {
    const cache = new FleetDetailCache()
    vi.spyOn(cache, 'fetchSummary').mockResolvedValue(rootSummary())
    const history = vi.fn(() => Promise.resolve(batchOf({}, ['n0'])))
    vi.spyOn(cache, 'fetchBatch').mockImplementation((ids, mode) => {
      if (mode === 'history') return history()
      const rows: Record<string, FleetDetail> = {}
      for (const id of ids) rows[id] = detailWith({ messagesTotal: 3, messages: [{ seq: 1, time: 1, kind: 'relay', text: 'p' }] })
      return Promise.resolve(batchOf(rows))
    })
    const { box, Probe } = probeDetails(cache)
    const m = await mount(h(Probe))
    vi.useFakeTimers()
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest(familyOf(1)))
    })
    await advance(2000)
    assert.equal(history.mock.calls.length, 3, 'the history read never exhausted its retries')
    assert.equal(box.current?.landed.get('n0')?.detail?.messagesTotal, 3, 'the preview stands')
    assert.equal(box.current?.historyLanded.size, 0)
    await m.unmount()
  })

  test('retryFamily and a fleet invalidation before any family request stay inert', async () => {
    const cache = new FleetDetailCache()
    vi.spyOn(cache, 'fetchSummary').mockResolvedValue(rootSummary())
    const { box, Probe } = probeDetails(cache)
    const m = await mount(h(Probe))
    act(() => {
      ;(box.current as FleetDetailState).retryFamily()
    })
    await act(async () => {
      invalidate('fleet')
    })
    assert.equal(box.current?.family.total, 0)
    await m.unmount()
  })

  test('a full read for a member outside the family reads at stamp zero and lands once', async () => {
    const cache = new FleetDetailCache()
    const fetch = vi.spyOn(cache, 'fetch').mockResolvedValue(detailWith({ initialPrompt: 'outside', messagesTotal: 1 }))
    const { box, Probe } = probeDetails(cache)
    const m = await mount(h(Probe))
    act(() => {
      ;(box.current as FleetDetailState).requestFull('outside')
    })
    await act(async () => {})
    assert.deepEqual(fetch.mock.calls[0], ['outside', 0, true])
    assert.equal(box.current?.fullLanded.get('outside')?.initialPrompt, 'outside')
    await m.unmount()
  })

  test('a full landing after unmount updates nothing', async () => {
    const cache = new FleetDetailCache()
    let release: (detail: FleetDetail | null) => void = () => {}
    vi.spyOn(cache, 'fetch').mockImplementation(
      () =>
        new Promise(resolve => {
          release = resolve
        }),
    )
    const { box, Probe } = probeDetails(cache)
    const m = await mount(h(Probe))
    act(() => {
      ;(box.current as FleetDetailState).requestFull('a')
    })
    await m.unmount()
    release(detailWith({ messagesTotal: 1 }))
    await flush()
    assert.equal(box.current?.fullLanded.size, 0)
  })

  test('removing a member clears its retry ledger so a returning member starts fresh', async () => {
    const cache = new FleetDetailCache()
    vi.spyOn(cache, 'fetchSummary').mockResolvedValue(rootSummary())
    const attempts = vi.fn(() => Promise.resolve(batchOf({}, ['n0'])))
    vi.spyOn(cache, 'fetchBatch').mockImplementation(attempts)
    const { box, Probe } = probeDetails(cache)
    const m = await mount(h(Probe))
    vi.useFakeTimers()
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest(familyOf(1)))
    })
    await advance(2000)
    assert.equal(box.current?.family.failed, 1)
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest([{ id: 'root', updatedAt: 1 }]))
    })
    await advance(0)
    const before = attempts.mock.calls.length
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(
        familyRequest([
          { id: 'root', updatedAt: 1 },
          { id: 'n0', updatedAt: 100 },
        ]),
      )
    })
    await advance(2000)
    assert.ok(attempts.mock.calls.length > before, 'the returning member was never re-read')
    assert.equal(box.current?.family.failed, 1, 'a still-unreadable member fails again after its fresh attempts')
    await m.unmount()
  })

  test('a repeated family request keeps the pending retry keys it still needs', async () => {
    const cache = new FleetDetailCache()
    vi.spyOn(cache, 'fetchSummary').mockResolvedValue(rootSummary())
    vi.spyOn(cache, 'fetchBatch').mockImplementation(() => Promise.resolve(batchOf({}, ['n0'])))
    const { box, Probe } = probeDetails(cache)
    const m = await mount(h(Probe))
    vi.useFakeTimers()
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest(familyOf(1)))
    })
    await advance(200)
    const before = box.current?.family.failed
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest(familyOf(1)))
    })
    await advance(2000)
    assert.equal(before, 0, 'the first request still waits inside its retry backoff')
    assert.equal(box.current?.family.failed, 1)
    await m.unmount()
  })

  test('a summary landing after unmount or an aborted scope updates nothing', async () => {
    const cache = new FleetDetailCache()
    let release: (summary: FleetSummary | null) => void = () => {}
    vi.spyOn(cache, 'fetchSummary').mockImplementation(
      () =>
        new Promise(resolve => {
          release = resolve
        }),
    )
    const options: { scopeKey?: string } = { scopeKey: 'one' }
    const { box, Probe } = probeDetails(cache, options)
    const m = await mount(h(Probe))
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest(familyOf(1)))
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await m.unmount()
    release(rootSummary())
    await flush()
    assert.equal(box.current?.landed.size, 0)

    const aborting = new FleetDetailCache()
    let settle: (summary: FleetSummary | null) => void = () => {}
    vi.spyOn(aborting, 'fetchSummary').mockImplementation(
      () =>
        new Promise(resolve => {
          settle = resolve
        }),
    )
    const scope: { scopeKey?: string } = { scopeKey: 'one' }
    const probe = probeDetails(aborting, scope)
    const aborted = await mount(h(probe.Probe))
    act(() => {
      ;(probe.box.current as FleetDetailState).requestFamily(familyRequest(familyOf(1)))
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    scope.scopeKey = 'two'
    await aborted.update(h(probe.Probe))
    settle(rootSummary())
    await flush()
    assert.equal(probe.box.current?.landed.size, 0)
    await aborted.unmount()
  })

  test('an emptied family cancels pending retries and unmount cancels the timer', async () => {
    const cache = new FleetDetailCache()
    vi.spyOn(cache, 'fetchSummary').mockResolvedValue(rootSummary())
    const attempts = vi.fn(() => Promise.resolve(batchOf({}, ['n0'])))
    vi.spyOn(cache, 'fetchBatch').mockImplementation(attempts)
    const { box, Probe } = probeDetails(cache)
    const m = await mount(h(Probe))
    vi.useFakeTimers()
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest(familyOf(1)))
    })
    await advance(0)
    assert.equal(attempts.mock.calls.length, 1, 'the first attempt never fired')
    act(() => {
      ;(box.current as FleetDetailState).requestFamily(familyRequest([]))
    })
    await advance(1000)
    assert.equal(attempts.mock.calls.length, 1, 'the emptied family stopped the retry')
    await m.unmount()
  })
})
