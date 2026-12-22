// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h } from 'react'
import { afterEach, describe, test, vi } from 'vitest'
import { makeAgentHeads } from '../../../src/client/agentHeads'
import { makeStatsContext, makeSubagentCost, type SubagentStats } from '../../../src/client/components/statsContext'
import { invalidate, resetInvalidations } from '../../../src/client/invalidation'
import type { ContextTimeline, SessionCostRead, SessionCostUsage } from '../../../src/shared/types'
import { TestClientCtx, asClientCtx } from '../helpers/harness'
import { assertElementCount, assertTextIncludesAll, textsOfElements, flush, mount, query, text } from '../helpers/kit'
import { chipsOf, COST, costCellsOf, costTipOf, FACE_FLASH, FACE_GLM, kit, NO_COUNTS, NO_FILES, OWN_READ, StatsContext, stubLane, SUB_READ } from './statsContextHarness'

class FakeSessions {
  private listeners = new Set<() => void>()
  state: unknown
  constructor(byId: Record<string, unknown>) {
    this.state = { byId }
  }
  readonly list = {
    getSnapshot: (): unknown => this.state,
    subscribe: (fn: () => void): (() => void) => {
      this.listeners.add(fn)
      return () => {
        this.listeners.delete(fn)
      }
    },
  }
  setState(byId: Record<string, unknown>): void {
    this.state = { byId }
    for (const fn of this.listeners) fn()
  }
}

describe('StatsContext — the subagent split (injected seat)', () => {
  const SUB: SessionCostUsage = { 'zai-coding-cn': { 'glm-5.3-flash': { peak: { uncached: 2_000_000, cacheRead: 0, cacheWrite: 0, output: 0 } } } }

  test('the family figure merges the subagent usage in; the split cells price each share alone', async () => {
    for (const own of [OWN_READ, undefined] as const) {
      const Stats = makeStatsContext(kit, () => ({ usage: SUB, count: 2, costRead: SUB_READ }))
      const m = await mount(h(Stats, { counts: NO_COUNTS, files: NO_FILES, tools: [], ...(own !== undefined ? { cost: COST, costRead: own } : {}), locale: 'en' }))
      await flush()
      assert.deepEqual(
        costCellsOf(m.container),
        own !== undefined ? ['Fleet?3.0M/$0.45', 'Current Agent?1.0M/$0.30', 'Subagents × 2?2.0M/$0.15'] : ['Fleet?2.0M/$0.15', 'Current Agent?0/—', 'Subagents × 2?2.0M/$0.15'],
      )
      if (own !== undefined) {
        const teamTip = costTipOf(m.container, 'team')
        assertTextIncludesAll(teamTip, ['for deepseek · deepseek-v4-flash.', 'for zhipuai · glm-5.3-flash.'])
        const ownTip = costTipOf(m.container, 'own')
        assert.ok(ownTip.includes('for deepseek · deepseek-v4-flash.'))
        assert.ok(!ownTip.includes('glm-5.3-flash'), 'the own tip never borrows a subagent face')
        const subTip = costTipOf(m.container, 'sub')
        for (const part of ['every descendant subagent session', 'all levels', 'for zhipuai · glm-5.3-flash.']) assert.ok(subTip.includes(part), `the sub tip carries: ${part}`)
      }
      await m.unmount()
    }
  })

  test('dedupes repeated faces and misses across the own and sub reads', async () => {
    const MISS = { provider: 'future', model: 'mystery', reason: 'model-unknown' as const }
    const Stats = makeStatsContext(kit, () => ({ usage: SUB, count: 1, costRead: { usd: 0.1, ready: true, faces: [FACE_FLASH, FACE_GLM], misses: [MISS] } }))
    const m = await mount(h(Stats, { counts: NO_COUNTS, files: NO_FILES, tools: [], cost: COST, costRead: { usd: 0.3, ready: true, faces: [FACE_FLASH], misses: [MISS] }, locale: 'en' }))
    await flush()
    const teamTip = costTipOf(m.container, 'team')
    assert.equal(teamTip.split('for deepseek · deepseek-v4-flash.').length - 1, 1, 'the shared face appears once')
    assert.equal(teamTip.split('Not priced: future / mystery').length - 1, 1, 'the shared miss appears once')
    assertElementCount(m.container, 'a.lc-strip-link', 0, 'two priced providers keep the figure unlinked')
    await m.unmount()
  })

  test('a non-ready sub read dashes the family figure and notes the outage under both tips', async () => {
    const Stats = makeStatsContext(kit, () => ({ usage: SUB, count: 2, costRead: { usd: 0.15, ready: false } }))
    const m = await mount(h(Stats, { counts: NO_COUNTS, files: NO_FILES, tools: [], cost: COST, costRead: OWN_READ, locale: 'en' }))
    await flush()
    assert.deepEqual(costCellsOf(m.container), ['Fleet?3.0M/—', 'Current Agent?1.0M/$0.30', 'Subagents × 2?2.0M/—'])
    assert.ok(costTipOf(m.container, 'team').includes('unavailable'))
    assert.ok(costTipOf(m.container, 'sub').includes('unavailable'))
    await m.unmount()
  })

  test('a DeepSeek-billing subagent surfaces the peak/off-peak note under both tips', async () => {
    const deepseekSub: SessionCostUsage = { 'deepseek-official': { 'deepseek-v4-flash': { off: { uncached: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 0 } } } }
    const Stats = makeStatsContext(kit, () => ({ usage: deepseekSub, count: 1, costRead: { usd: 0.15, ready: true, faces: [FACE_FLASH] } }))
    const m = await mount(h(Stats, { counts: NO_COUNTS, files: NO_FILES, tools: [], locale: 'en' }))
    await flush()
    assert.deepEqual(costCellsOf(m.container)[0], 'Fleet?1.0M/$0.15')
    assert.ok(costTipOf(m.container, 'team').includes('peak windows'))
    assert.ok(costTipOf(m.container, 'sub').includes('peak windows'), 'the sub tip explains the scheme its own figure rides')
    await m.unmount()
  })

  test('a sub read the host cannot price dashes the sub cell and names the miss in its tip', async () => {
    const Stats = makeStatsContext(kit, () => ({
      usage: { future: { 'mystery-model': { peak: { uncached: 1, cacheRead: 0, cacheWrite: 0, output: 0 } } } },
      count: 1,
      costRead: { usd: null, ready: true, misses: [{ provider: 'future', model: 'mystery-model', reason: 'model-unknown' }] },
    }))
    const m = await mount(h(Stats, { counts: NO_COUNTS, files: NO_FILES, tools: [], cost: COST, costRead: OWN_READ, locale: 'en' }))
    await flush()
    assert.deepEqual(costCellsOf(m.container), ['Fleet?1.0M/$0.30', 'Current Agent?1.0M/$0.30', 'Subagents × 1?1/—'])
    assert.ok(costTipOf(m.container, 'sub').includes('Not priced: future / mystery-model'))
    await m.unmount()
  })
})

describe('StatsContext — the real subagent-cost seat (makeSubagentCost)', () => {
  function head(cost?: SessionCostUsage, costRead?: SessionCostRead): ContextTimeline {
    return {
      ok: true,
      contextWindow: 1000,
      current: { system: 10, tools: 10, user: 80, inject: 0, skill: 0, assistant: 0, tool: 0, total: 100 },
      requests: [],
      events: [],
      nodes: [],
      droppedNodes: 0,
      archive: [],
      ...(cost !== undefined ? { cost } : {}),
      ...(costRead !== undefined ? { costRead } : {}),
    }
  }

  function makeSeat(byId: Record<string, unknown>): { seat: (sessionId: string | undefined) => SubagentStats; face: FakeSessions } {
    const face = new FakeSessions(byId)
    const ctx = new TestClientCtx({ services: { sessions: face } })
    return { seat: makeSubagentCost(asClientCtx(ctx), makeAgentHeads()), face }
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('warm rows fold live; cold rows fetch once and land; snapshot ticks never refetch', async () => {
    const calls: string[] = []
    let release: ((value: unknown) => void) | undefined
    vi.stubGlobal('fetch', async (_url: unknown, init: { body: string }) => {
      calls.push(String((JSON.parse(init?.body) as { sessionId?: unknown }).sessionId))
      return await new Promise(resolve => {
        release = resolve
      })
    })
    const SUB_WARM: SessionCostUsage = { 'zai-coding-cn': { 'glm-5.3-flash': { peak: { uncached: 2_000_000, cacheRead: 0, cacheWrite: 0, output: 0 } } } }
    const WARM_READ: SessionCostRead = { usd: 0.15, ready: true }
    const { seat, face } = makeSeat({
      root: { running: false, updatedAt: 1 },
      warm: { parentId: 'root', origin: 'subagent', updatedAt: 2, projectionValues: { contextTimeline: head(SUB_WARM, WARM_READ) } },
      cold: { parentId: 'root', origin: 'subagent', updatedAt: 3 },
    })
    const Stats = makeStatsContext(kit, seat)
    const m = await mount(h(Stats, { counts: NO_COUNTS, files: NO_FILES, tools: [], locale: 'en', sessionId: 'root' }))
    await flush()
    assert.deepEqual(costCellsOf(m.container), ['Fleet?2.0M/—', 'Current Agent?0/—', 'Subagents × 2?2.0M/—'], 'a missing member read dashes the family figure')
    assert.deepEqual(calls, ['cold'], 'only the timeline-less relative fetched')
    await act(async () => {
      face.setState({
        root: { running: false, updatedAt: 1 },
        warm: { parentId: 'root', origin: 'subagent', updatedAt: 2, projectionValues: { contextTimeline: head(SUB_WARM, WARM_READ) } },
        cold: { parentId: 'root', origin: 'subagent', updatedAt: 3 },
      })
    })
    await flush()
    await act(async () => {
      release?.({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          value: {
            rev: 1,
            head: head({ 'zai-coding-cn': { 'glm-5.3-flash': { peak: { uncached: 2_000_000, cacheRead: 0, cacheWrite: 0, output: 0 } } } }, { usd: 0.15, ready: true }),
            requests: [],
            events: [],
            nodes: [],
            droppedNodes: 0,
            archive: [],
          },
        }),
      })
    })
    await flush()
    assert.deepEqual(costCellsOf(m.container), ['Fleet?4.0M/$0.30', 'Current Agent?0/—', 'Subagents × 2?4.0M/$0.30'])
    await m.unmount()
  })

  test('a pricing invalidation re-reads landed child heads that still lack a price', async () => {
    let round = 0
    const calls: unknown[] = []
    vi.stubGlobal('fetch', async (_url: unknown, init: { body: string }) => {
      calls.push(JSON.parse(init.body))
      round++
      const read = round === 1 ? { usd: null, ready: false } : { usd: 0.2, ready: true }
      const value = {
        a: { head: head({ 'zai-coding-cn': { 'glm-5.3-flash': { peak: { uncached: 2_000_000, cacheRead: 0, cacheWrite: 0, output: 0 } } } }, read) },
        b: { head: head({ 'zai-coding-cn': { 'glm-5.3-flash': { peak: { uncached: 2_000_000, cacheRead: 0, cacheWrite: 0, output: 0 } } } }, read) },
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, value }) }
    })
    const { seat, face } = makeSeat({ root: { running: false, updatedAt: 1 }, a: { parentId: 'root', origin: 'subagent', updatedAt: 2 }, b: { parentId: 'root', origin: 'subagent', updatedAt: 3 } })
    const Stats = makeStatsContext(kit, seat)
    const m = await mount(h(Stats, { counts: NO_COUNTS, files: NO_FILES, tools: [], locale: 'en', sessionId: 'root' }))
    await flush()
    await flush()
    assert.deepEqual(costCellsOf(m.container), ['Fleet?4.0M/—', 'Current Agent?0/—', 'Subagents × 2?4.0M/—'])
    assert.equal(calls.length, 1)
    await act(async () => {
      invalidate('pricing')
    })
    await flush()
    await flush()
    assert.equal(calls.length, 2, 'the unpriced landed heads were re-read')
    assert.deepEqual(costCellsOf(m.container), ['Fleet?4.0M/$0.40', 'Current Agent?0/—', 'Subagents × 2?4.0M/$0.40'])
    await act(async () => {
      invalidate('heads')
    })
    await flush()
    assert.equal(calls.length, 2)
    await act(async () => {
      invalidate('pricing')
    })
    await flush()
    assert.equal(calls.length, 2, 'priced heads stay landed')
    await act(async () => {
      face.setState({ root: { running: false, updatedAt: 1 }, a: { parentId: 'root', origin: 'subagent', updatedAt: 2 }, b: { parentId: 'root', origin: 'subagent', updatedAt: 3 } })
    })
    await flush()
    await m.unmount()
    resetInvalidations()
  })

  test('a failing cold fetch degrades the card without crashing or retrying', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (_url: unknown, init: { body: string }) => {
      calls.push(String((JSON.parse(init?.body) as { sessionId?: unknown }).sessionId))
      throw new Error('transport down')
    })
    const { seat, face } = makeSeat({ root: { running: false, updatedAt: 1 }, cold: { parentId: 'root', origin: 'subagent', updatedAt: 2 } })
    const Stats = makeStatsContext(kit, seat)
    const m = await mount(h(Stats, { counts: NO_COUNTS, files: NO_FILES, tools: [], locale: 'en', sessionId: 'root' }))
    await flush()
    assert.deepEqual(calls, ['cold'])
    assert.deepEqual(costCellsOf(m.container), ['Fleet?0/—', 'Current Agent?0/—', 'Subagents × 1?0/—'])
    await act(async () => {
      face.setState({ root: { running: false, updatedAt: 1 }, cold: { parentId: 'root', origin: 'subagent', updatedAt: 2 } })
    })
    await flush()
    assert.deepEqual(calls, ['cold'])
    await m.unmount()
  })

  test('a headless detail answer (or a null value) lands nothing and never retries', async () => {
    const calls: unknown[] = []
    vi.stubGlobal('fetch', async (_url: unknown, init: { body: string }) => {
      calls.push(JSON.parse(init?.body))
      const headless = { rev: 1, requests: [], events: [], nodes: [], droppedNodes: 0, archive: [] }
      return { ok: true, status: 200, json: async () => ({ ok: true, value: { headless: { head: headless } } }) }
    })
    const { seat, face } = makeSeat({
      root: { running: false, updatedAt: 1 },
      headless: { parentId: 'root', origin: 'subagent', updatedAt: 2 },
      absent: { parentId: 'root', origin: 'subagent', updatedAt: 3 },
    })
    const Stats = makeStatsContext(kit, seat)
    const m = await mount(h(Stats, { counts: NO_COUNTS, files: NO_FILES, tools: [], locale: 'en', sessionId: 'root' }))
    await flush()
    assert.deepEqual(calls, [{ ids: ['headless', 'absent'] }, { sessionId: 'absent', head: true }], 'both cold children ride one batch; the missing head falls back to one detail read')
    assert.deepEqual(costCellsOf(m.container), ['Fleet?0/—', 'Current Agent?0/—', 'Subagents × 2?0/—'])
    await act(async () => {
      face.setState({ root: { running: false, updatedAt: 1 }, headless: { parentId: 'root', origin: 'subagent', updatedAt: 2 }, absent: { parentId: 'root', origin: 'subagent', updatedAt: 3 } })
    })
    await flush()
    assert.equal(calls.length, 2, 'a landed null head never retries past the one detail fallback')
    await m.unmount()
  })

  test('the Subagents row counts the DESCENDANT subtree only', async () => {
    const { seat } = makeSeat({
      root: { running: false, updatedAt: 1, projectionValues: { contextTimeline: head() } },
      kid: { parentId: 'root', origin: 'subagent', updatedAt: 2, projectionValues: { contextTimeline: head(), subagent: { mode: 'one-shot', label: 'kid-label' } } },
      sib: { parentId: 'root', origin: 'subagent', updatedAt: 3, projectionValues: { contextTimeline: head(), subagent: { mode: 'one-shot', label: 'sibling-label' } } },
      grand: { parentId: 'kid', origin: 'subagent', updatedAt: 4, projectionValues: { contextTimeline: head(), subagent: { mode: 'one-shot', label: 'grand-label' } } },
    })
    const Stats = makeStatsContext(kit, seat)
    const m = await mount(h(Stats, { counts: NO_COUNTS, files: NO_FILES, tools: [], locale: 'en', sessionId: 'kid' }))
    await flush()
    assert.deepEqual(
      textsOfElements(m.container, '.lc-ledger-team .lc-strip-cell')[2].startsWith('Subagents × 1'),
      true,
      'the count folds the subtree below the current session, never the parent or a sibling',
    )
    await m.unmount()
  })

  test('without a sessions face or a session id the seat prices nothing and fetches nothing', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (_url: unknown, init: { body: string }) => {
      calls.push(String((JSON.parse(init?.body) as { sessionId?: unknown }).sessionId))
      throw new Error('must not fetch')
    })
    const face = new FakeSessions({ root: { running: false, updatedAt: 1 }, kid: { parentId: 'root', origin: 'subagent', updatedAt: 2 } })
    for (const [ctx, sessionId] of [
      [new TestClientCtx(), 'root'],
      [new TestClientCtx({ services: { sessions: face } }), undefined],
    ] as const) {
      const Stats = makeStatsContext(kit, makeSubagentCost(asClientCtx(ctx), makeAgentHeads()))
      const m = await mount(h(Stats, { counts: NO_COUNTS, files: NO_FILES, tools: [], locale: 'en', ...(sessionId !== undefined ? { sessionId } : {}) }))
      await flush()
      assert.deepEqual(calls, [])
      assert.deepEqual(costCellsOf(m.container), ['Fleet?0/—', 'Current Agent?0/—', 'Subagents × 0?—/—'])
      await m.unmount()
    }
  })
})

describe('makeSubagentCost — batch head channel', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function coldChild(id: string): unknown {
    return { parentId: 'root', origin: 'subagent', updatedAt: 2, id }
  }

  test('batches the cold relative heads in one read and survives a failed batch', async () => {
    const face = new FakeSessions({ root: { running: true, updatedAt: 1 }, a: coldChild('a'), b: coldChild('b') })
    const ctx = new TestClientCtx({ services: { sessions: face } })
    const calls: string[][] = []
    const heads = {
      headOf: () => Promise.resolve(null),
      headOfMany: (ids: readonly string[]) => {
        calls.push([...ids])
        return Promise.reject(new Error('offline'))
      },
    }
    const Stats = makeStatsContext(kit, makeSubagentCost(asClientCtx(ctx), heads))
    const m = await mount(h(Stats, { counts: NO_COUNTS, files: NO_FILES, tools: [], locale: 'en', sessionId: 'root' }))
    await flush()
    assert.deepEqual(calls[0]?.slice().sort(), ['a', 'b'], 'both cold children ride one batch')
    assert.ok(text(m.container).length > 0)
    await m.unmount()
  })
})

describe('StatsContext chip width cache', () => {
  class PipeRO {
    static all: { el: HTMLElement; fire: () => void }[] = []
    private readonly cb: ResizeObserverCallback
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb
    }
    observe(el: Element): void {
      PipeRO.all.push({
        el: el as HTMLElement,
        fire: () => {
          this.cb([], this)
        },
      })
    }

    unobserve(): void {}
    disconnect(): void {}
  }

  test('the width table is reused across resizes and re-measured only on real changes', async () => {
    vi.stubGlobal('ResizeObserver', PipeRO)
    const restore = stubLane(100, 40, 260)
    try {
      const m = await mount(
        h(StatsContext, {
          counts: NO_COUNTS,
          files: NO_FILES,
          locale: 'en',
          tools: [
            ['read', 8],
            ['bash', 3],
            ['grep', 2],
          ],
        }),
      )
      const row = query(m.container, '.lc-ledger-out-chips')
      const entry = PipeRO.all.find(e => e.el === row)
      assert.ok(entry !== undefined, 'the row width observer never attached')
      Object.defineProperty(row, 'clientWidth', { value: 260, configurable: true })
      await act(async () => {
        entry.fire()
      })
      assert.deepEqual(chipsOf(row), ['read8', 'bash3', '+1 more'], 'the first measured fit folds')
      await act(async () => {
        entry.fire()
      })
      assert.deepEqual(chipsOf(row), ['read8', 'bash3', '+1 more'], 'an unchanged width keeps the fitted row')
      restore()
      const wider = stubLane(100, 40, 320)
      Object.defineProperty(row, 'clientWidth', { value: 320, configurable: true })
      try {
        await act(async () => {
          entry.fire()
        })
        assert.deepEqual(chipsOf(row), ['read8', 'bash3', 'grep2'], 'the cached width table serves the wider row')
      } finally {
        wider()
      }
      const shifted = stubLane(170, 40, 320)
      Object.defineProperty(row, 'clientWidth', { value: 321, configurable: true })
      try {
        await act(async () => {
          entry.fire()
        })
        assert.deepEqual(chipsOf(row), ['read8', '+2 more'], 'a shifted first chip re-measures the whole table')
      } finally {
        shifted()
      }
      const reads: string[] = []
      const refold = stubLane(100, 40, 260, name => {
        reads.push(name)
      })
      Object.defineProperty(row, 'clientWidth', { value: 260, configurable: true })
      try {
        await m.update(
          h(StatsContext, {
            counts: NO_COUNTS,
            files: NO_FILES,
            locale: 'en',
            tools: [
              ['read', 8],
              ['bash', 3],
              ['grep', 2],
            ],
          }),
        )
        assert.equal(reads.length, 0, 'a same-content re-render measures nothing')
        await m.update(
          h(StatsContext, {
            counts: NO_COUNTS,
            files: NO_FILES,
            locale: 'en',
            tools: [
              ['read', 8],
              ['grep', 2],
              ['bash', 3],
            ],
          }),
        )
        assert.deepEqual(chipsOf(row), ['read8', 'grep2', '+1 more'], 'a content change re-fits at the same width')
      } finally {
        refold()
      }
      await m.unmount()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
