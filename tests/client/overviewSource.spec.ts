// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, test, vi } from 'vitest'
import { currentSessionOf, projectOf, UNGROUPED_KEY } from '../../src/client/overviewModel'
import { dayRangeWindow, orderedDayRange, rangeWindowOf } from '../../src/client/overviewQuery'
import { foldStateOf, overviewValueOf } from '../../src/client/overviewSource'
import { dayKeyOf, shiftDayKey, startOfDayKey } from '../../src/shared/days'
import { type OverviewRequest, type OverviewScope } from '../../src/shared/types'
import { jsonReply, stubFetch } from './helpers/fetch'
import { cleanupMounts, flush, mount, settle, type Mounted } from './helpers/kit'
import { BASE_COVERAGE, coverageOf, daysValue, pageValue, projectsValue, summaryRaw, summaryValue, tallyValue } from './helpers/overviewWire'

describe('overviewSource', () => {
  test('foldStateOf classifies a running pass before a stale complete flag', () => {
    assert.equal(foldStateOf(null), 'idle')
    assert.equal(foldStateOf(coverageOf()), 'idle')
    assert.equal(foldStateOf(coverageOf({ complete: true, running: true })), 'running')
    assert.equal(foldStateOf(coverageOf({ complete: false, running: true })), 'running')
    assert.equal(foldStateOf(coverageOf({ complete: false, total: 0, remaining: 0 })), 'starting')
    assert.equal(foldStateOf(coverageOf({ complete: false, total: 3, remaining: 2 })), 'folding')
    assert.equal(foldStateOf(coverageOf({ complete: false, total: 3, remaining: 0, failed: 1 })), 'stalled')
  })

  const OVERVIEW_ROUTE = 'api/dsh-context/overview'

  const BACKFILL_ROUTE = 'api/dsh-context/backfill'

  const POLL_MS = 30_000

  interface Modules {
    source: typeof import('../../src/client/overviewSource')
    invalidation: typeof import('../../src/client/invalidation')
  }

  async function fresh(): Promise<Modules> {
    vi.resetModules()
    const source = await import('../../src/client/overviewSource')
    const invalidation = await import('../../src/client/invalidation')
    return { source, invalidation }
  }

  interface Call {
    route: string
    body: Record<string, unknown>
    method: string | undefined
  }

  type Handler = (call: Call, index: number) => unknown

  function stubRoutes(handler: Handler): Call[] {
    const calls: Call[] = []
    stubFetch(async (call, index) => {
      const entry: Call = { route: call.url, body: call.body, method: call.method }
      calls.push(entry)
      return jsonReply({ ok: true, value: await handler(entry, index) })
    })
    return calls
  }

  function stubFailing(failure: 'thrown' | 'http' | 'envelope' | 'malformed'): void {
    if (failure === 'thrown') {
      vi.stubGlobal('fetch', async () => {
        throw new Error('offline')
      })
      return
    }
    if (failure === 'http') {
      vi.stubGlobal('fetch', async () => ({ ok: false, status: 500, json: async () => ({}) }))
      return
    }
    if (failure === 'envelope') {
      vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ ok: false }) }))
      return
    }
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ ok: true, value: { revision: 'r1', pricingReady: true, nope: 1 } }) }))
  }

  function stubServed(payload: (scope: OverviewScope) => Record<string, unknown>): Call[] {
    const served = new Set<string>()
    return stubRoutes(call => {
      const scope = call.body.scope as OverviewScope
      const key = JSON.stringify([call.body.part, scope])
      if (call.body.revision === 'r1' && served.has(key)) return { revision: 'r1', unchanged: true }
      served.add(key)
      return payload(scope)
    })
  }

  function stubDeferred(): { bodies: Record<string, unknown>[]; releases: ((value: unknown) => void)[] } {
    const bodies: Record<string, unknown>[] = []
    const releases: ((value: unknown) => void)[] = []
    vi.stubGlobal('fetch', async (_input: unknown, init: { body: string }) => {
      bodies.push(JSON.parse(init.body) as Record<string, unknown>)
      const value = await new Promise<unknown>(resolve => {
        releases.push(resolve)
      })
      return { ok: true, json: async () => ({ ok: true, value }) }
    })
    return { bodies, releases }
  }

  interface SummaryProbe {
    states: import('../../src/client/overviewSource').OverviewSummaryState[]
    m: Mounted
    update: (next: OverviewScope | null, nextEnabled?: boolean) => Promise<void>
  }

  async function mountSummary(mod: Modules, scope: OverviewScope | null, enabled = true): Promise<SummaryProbe> {
    const states: SummaryProbe['states'] = []
    function Probe(props: { scope: OverviewScope | null; enabled: boolean }): null {
      states.push(mod.source.useOverviewSummary(props.scope, props.enabled))
      return null
    }
    const m = await mount(h(Probe, { scope, enabled }))
    return { states, m, update: (next, nextEnabled = enabled) => m.update(h(Probe, { scope: next, enabled: nextEnabled })) }
  }

  interface DaysProbe {
    states: import('../../src/client/overviewSource').PartState<{ days: import('../../src/shared/types').OverviewDay[]; pricingReady: boolean }>[]
    m: Mounted
  }

  async function mountDays(mod: Modules, scope: OverviewScope | null, enabled = true): Promise<DaysProbe> {
    const states: DaysProbe['states'] = []
    function Probe(props: { scope: OverviewScope | null; enabled: boolean }): null {
      states.push(mod.source.useOverviewDays(props.scope, props.enabled))
      return null
    }
    const m = await mount(h(Probe, { scope, enabled }))
    return { states, m }
  }

  interface PageProbe {
    states: import('../../src/client/overviewSource').PartState<{ page: import('../../src/shared/types').OverviewPage; pricingReady: boolean }>[]
    m: Mounted
  }

  async function mountPage(mod: Modules, request: Omit<OverviewRequest, 'revision'> | null, enabled = true): Promise<PageProbe> {
    const states: PageProbe['states'] = []
    function Probe(props: { request: Omit<OverviewRequest, 'revision'> | null; enabled: boolean }): null {
      states.push(mod.source.useOverviewPage(props.request, props.enabled))
      return null
    }
    const m = await mount(h(Probe, { request, enabled }))
    return { states, m }
  }

  interface TallyProbe {
    states: import('../../src/client/overviewSource').PartState<{ tally: import('../../src/shared/types').OverviewTally; pricingReady: boolean }>[]
    m: Mounted
  }

  async function mountTally(mod: Modules, request: Omit<OverviewRequest, 'revision'> | null, enabled = true): Promise<TallyProbe> {
    const states: TallyProbe['states'] = []
    function Probe(props: { request: Omit<OverviewRequest, 'revision'> | null; enabled: boolean }): null {
      states.push(mod.source.useOverviewTally(props.request, props.enabled))
      return null
    }
    const m = await mount(h(Probe, { request, enabled }))
    return { states, m }
  }

  interface ProjectsProbe {
    states: import('../../src/client/overviewSource').PartState<{ projects: import('../../src/shared/types').OverviewProjectStat[]; pricingReady: boolean }>[]
    m: Mounted
  }

  async function mountProjects(mod: Modules, request: Omit<OverviewRequest, 'revision'> | null, enabled = true): Promise<ProjectsProbe> {
    const states: ProjectsProbe['states'] = []
    function Probe(props: { request: Omit<OverviewRequest, 'revision'> | null; enabled: boolean }): null {
      states.push(mod.source.useOverviewProjects(props.request, props.enabled))
      return null
    }
    const m = await mount(h(Probe, { request, enabled }))
    return { states, m }
  }

  function lastOf<T>(states: T[]): T {
    const found = states[states.length - 1]
    assert.ok(found !== undefined, 'the probe rendered')
    return found
  }

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  afterEach(async () => {
    await cleanupMounts()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    vi.resetModules()
    vi.restoreAllMocks()
  })

  describe('useOverviewSummary', () => {
    test('the first load posts the scope with a null revision and paints the summary and coverage', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const scope: OverviewScope = { range: '7d', coverage: 'all' }
      const calls = stubRoutes(() => summaryValue())
      const probe = await mountSummary(mod, scope)
      await advance(0)
      const state = lastOf(probe.states)
      assert.deepEqual(calls, [{ route: OVERVIEW_ROUTE, body: { part: 'summary', scope, revision: null }, method: 'POST' }])
      assert.equal(state.pending, false)
      assert.equal(state.stale, false)
      assert.equal(state.error, false)
      assert.equal(state.revision, 'r1')
      assert.equal(state.data?.pricingReady, true)
      assert.equal(state.data?.summary.tokens, 1800)
      assert.deepEqual(state.coverage, BASE_COVERAGE)
      await probe.m.unmount()
    })

    test('the host-resolved window is decoded as an additive summary field', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const window = { start: 10, end: 20, from: '2026-11-01', to: '2026-11-02' }
      stubRoutes(() => summaryValue({ summary: { ...summaryRaw(), window } }))
      const probe = await mountSummary(mod, { range: '30d' })
      await advance(0)
      assert.deepEqual(lastOf(probe.states).data?.summary.window, window)
      await probe.m.unmount()
    })

    test('resolved-window nulls and hostile fields degrade without dropping the summary', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const cases = [
        { start: 1, end: null, from: null, to: null },
        { start: 'bad', end: 2, from: 'a', to: 'b' },
        { start: 1, end: 'bad', from: 'a', to: 'b' },
        { start: 1, end: 2, from: 7, to: 'b' },
        { start: 1, end: 2, from: 'a', to: 7 },
        'bad',
      ]
      for (const window of cases) {
        stubRoutes(() => summaryValue({ summary: { ...summaryRaw(), window } }))
        const probe = await mountSummary(mod, { range: '30d' })
        await advance(0)
        const resolved = lastOf(probe.states).data?.summary.window
        if (typeof window === 'object' && window.start === 1 && window.end === null) assert.deepEqual(resolved, window)
        else assert.equal(resolved, undefined)
        await probe.m.unmount()
      }
    })

    test('the held revision rides the next fetch; an unchanged reply keeps the painted data', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const probe = await mountSummary(mod, { range: '30d' })
      const calls = stubRoutes((_call, index) => (index === 0 ? summaryValue() : { revision: 'r1', unchanged: true }))
      await advance(0)
      assert.equal(lastOf(probe.states).data?.summary.sessions, 2)
      mod.invalidation.invalidate('overview')
      await advance(250)
      assert.equal(calls.length, 2)
      assert.deepEqual(calls[1]?.body, { part: 'summary', scope: { range: '30d' }, revision: 'r1' })
      const state = lastOf(probe.states)
      assert.equal(state.data?.summary.sessions, 2, 'the unchanged reply leaves the painted summary in place')
      assert.equal(state.revision, 'r1', 'the held revision survives the unchanged reply')
      assert.equal(state.pending, false)
      assert.equal(state.stale, false)
      await probe.m.unmount()
    })

    test('invalidation coalesces into one refresh and only overview-carrying kinds trigger it', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const probe = await mountSummary(mod, { range: '30d' })
      const calls = stubRoutes(() => summaryValue())
      await advance(0)
      assert.equal(calls.length, 1)
      mod.invalidation.invalidate('fleet')
      mod.invalidation.invalidate('heads')
      await advance(250)
      assert.equal(calls.length, 1, 'unrelated invalidations never refetch')
      mod.invalidation.invalidate('sessions')
      mod.invalidation.invalidate('pricing')
      mod.invalidation.invalidate('overview')
      mod.invalidation.invalidate('overview')
      await advance(250)
      assert.equal(calls.length, 2, 'repeated invalidations inside the coalesce window share one read')
      await advance(250)
      assert.equal(calls.length, 2, 'one invalidation refetches once')
      await probe.m.unmount()
    })

    test('polls while the document is visible and stays quiet while hidden', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const probe = await mountSummary(mod, { range: '30d' })
      const calls = stubRoutes(() => summaryValue())
      await advance(0)
      assert.equal(calls.length, 1)
      await advance(POLL_MS)
      assert.equal(calls.length, 2, 'the visible poll refreshes')
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      try {
        await advance(POLL_MS)
        assert.equal(calls.length, 2, 'a hidden document skips the poll tick')
      } finally {
        Reflect.deleteProperty(document, 'visibilityState')
      }
      await advance(POLL_MS)
      assert.equal(calls.length, 3, 'the poll resumes once visible again')
      await probe.m.unmount()
    })

    test('a remount with no painted data posts a cold revision instead of claiming the retained one', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const calls = stubServed(() => summaryValue())
      const first = await mountSummary(mod, { range: '30d' })
      await advance(0)
      assert.equal(lastOf(first.states).data?.summary.sessions, 2)
      await first.m.unmount()
      const second = await mountSummary(mod, { range: '30d' })
      await advance(0)
      assert.equal(calls.length, 2)
      assert.deepEqual(calls[1]?.body, { part: 'summary', scope: { range: '30d' }, revision: null })
      assert.equal(lastOf(second.states).data?.summary.sessions, 2, 'the reopened panel paints instead of staying blank')
      await second.m.unmount()
    })

    test('a scope switch posts cold and each scope repaints its own numbers', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const calls = stubServed(scope => summaryValue({ revision: 'r1', summary: summaryRaw({ sessions: scope.range === 'today' ? 1 : 3 }) }))
      const probe = await mountSummary(mod, { range: 'today' })
      await advance(0)
      assert.equal(lastOf(probe.states).data?.summary.sessions, 1)
      await probe.update({ range: '30d' })
      await advance(0)
      assert.deepEqual(calls[1]?.body, { part: 'summary', scope: { range: '30d' }, revision: null })
      assert.equal(lastOf(probe.states).data?.summary.sessions, 3)
      await probe.update({ range: 'today' })
      await advance(0)
      assert.equal(calls.length, 3)
      assert.deepEqual(calls[2]?.body, { part: 'summary', scope: { range: 'today' }, revision: null })
      assert.equal(lastOf(probe.states).data?.summary.sessions, 1, 'the earlier scope repaints its own numbers')
      await probe.m.unmount()
    })

    test('a scope change keeps the previous scope data painted while the new read is in flight', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const { releases } = stubDeferred()
      const probe = await mountSummary(mod, { range: 'today' })
      await advance(0)
      await act(async () => {
        releases[0]?.(summaryValue({ summary: summaryRaw({ sessions: 1 }) }))
      })
      await flush()
      assert.equal(lastOf(probe.states).data?.summary.sessions, 1)
      await probe.update({ range: '30d' })
      await advance(0)
      assert.equal(lastOf(probe.states).data?.summary.sessions, 1, 'the previous scope stays painted under the new scope')
      assert.equal(lastOf(probe.states).pending, true)
      assert.equal(lastOf(probe.states).stale, true)
      await act(async () => {
        releases[1]?.(summaryValue({ summary: summaryRaw({ sessions: 3 }) }))
      })
      await flush()
      assert.equal(lastOf(probe.states).data?.summary.sessions, 3)
      assert.equal(lastOf(probe.states).stale, false)
      await probe.m.unmount()
    })

    test("a late reply from the previous scope never clears the new read's pending flag", async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const { releases } = stubDeferred()
      const probe = await mountSummary(mod, { range: 'today' })
      await advance(0)
      await probe.update({ range: '30d' })
      await advance(0)
      assert.equal(releases.length, 2)
      await act(async () => {
        releases[0]?.(summaryValue({ summary: summaryRaw({ sessions: 1 }) }))
      })
      await flush()
      const state = lastOf(probe.states)
      assert.equal(state.data, null, 'the previous scope payload is dropped')
      assert.equal(state.pending, true, 'the new scope read is still in flight')
      await act(async () => {
        releases[1]?.(summaryValue({ summary: summaryRaw({ sessions: 3 }) }))
      })
      await flush()
      assert.equal(lastOf(probe.states).pending, false)
      await probe.m.unmount()
    })

    test('disabled or scope-less hooks never fetch and clear their pending flag', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const calls = stubRoutes(() => summaryValue())
      const disabled = await mountSummary(mod, { range: '30d' }, false)
      await advance(0)
      assert.equal(lastOf(disabled.states).pending, false)
      assert.equal(lastOf(disabled.states).data, null)
      const scopeless = await mountSummary(mod, null)
      await advance(0)
      assert.equal(calls.length, 0, 'neither a disabled hook nor a null scope posts')
      await disabled.m.unmount()
      await scopeless.m.unmount()
    })

    test('disabling a painted hook drops its payload', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      stubRoutes(() => summaryValue())
      const probe = await mountSummary(mod, { range: '30d' })
      await advance(0)
      assert.equal(lastOf(probe.states).data?.summary.sessions, 2)
      await probe.update({ range: '30d' }, false)
      await advance(0)
      assert.equal(lastOf(probe.states).data, null)
      await probe.m.unmount()
    })

    test('an error keeps the painted data and raises the stale flag until the next success', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const probe = await mountSummary(mod, { range: '30d' })
      stubRoutes(() => summaryValue())
      await advance(0)
      assert.equal(lastOf(probe.states).data?.summary.sessions, 2)
      vi.stubGlobal('fetch', async () => {
        throw new Error('offline')
      })
      mod.invalidation.invalidate('overview')
      await advance(250)
      let state = lastOf(probe.states)
      assert.equal(state.error, true)
      assert.equal(state.stale, true)
      assert.equal(state.pending, false)
      assert.equal(state.data?.summary.sessions, 2, 'the last good summary survives a failed refresh')
      stubRoutes(() => summaryValue({ revision: 'r3' }))
      mod.invalidation.invalidate('overview')
      await advance(250)
      state = lastOf(probe.states)
      assert.equal(state.error, false)
      assert.equal(state.stale, false)
      assert.equal(state.revision, 'r3')
      await probe.m.unmount()
    })

    test('an HTTP failure, a failed envelope, a malformed part, and a value-less reply all read as errors', async () => {
      for (const failure of ['http', 'envelope', 'malformed'] as const) {
        vi.useFakeTimers()
        const mod = await fresh()
        const probe = await mountSummary(mod, { range: '30d' })
        stubFailing(failure)
        await advance(0)
        const state = lastOf(probe.states)
        assert.equal(state.error, true, `${failure} reads as an error`)
        assert.equal(state.stale, true)
        assert.equal(state.data, null)
        await probe.m.unmount()
        vi.useRealTimers()
      }
      vi.useFakeTimers()
      const mod = await fresh()
      const probe = await mountSummary(mod, { range: '30d' })
      vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ ok: true, value: null }) }))
      await advance(0)
      assert.equal(lastOf(probe.states).error, true, 'a null value reads as a failed read')
      await probe.m.unmount()
    })

    test('a reply for another part leaves the summary unpainted', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const probe = await mountSummary(mod, { range: '30d' })
      stubRoutes(() => daysValue())
      await advance(0)
      const state = lastOf(probe.states)
      assert.equal(state.data, null)
      assert.equal(state.error, false, 'a well-formed reply of the wrong part is not an error')
      await probe.m.unmount()
    })

    test('an invalidation during an in-flight read queues one follow-up read instead of racing', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const { bodies, releases } = stubDeferred()
      const probe = await mountSummary(mod, { range: '30d' })
      await advance(0)
      assert.equal(bodies.length, 1)
      mod.invalidation.invalidate('overview')
      await advance(250)
      assert.equal(bodies.length, 1, 'the queued refresh waits for the in-flight read')
      assert.equal(lastOf(probe.states).pending, true)
      await act(async () => {
        releases[0]?.(summaryValue({ revision: 'r1' }))
      })
      await flush()
      assert.equal(bodies.length, 2, 'the queued read fires right after the first settles')
      assert.deepEqual(bodies[1], { part: 'summary', scope: { range: '30d' }, revision: 'r1' })
      await act(async () => {
        releases[1]?.(summaryValue({ revision: 'r2' }))
      })
      await flush()
      assert.equal(lastOf(probe.states).revision, 'r2')
      await probe.m.unmount()
    })

    test('an unmount drops the late reply and clears the armed refresh', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      let release: ((value: unknown) => void) | null = null
      const calls = stubRoutes(
        () =>
          new Promise<unknown>(resolve => {
            release = resolve
          }),
      )
      const probe = await mountSummary(mod, { range: '30d' })
      await advance(0)
      assert.equal(calls.length, 1)
      mod.invalidation.invalidate('overview')
      await probe.m.unmount()
      await advance(250)
      assert.equal(calls.length, 1, 'the pending coalesced refresh is cleared with the hook')
      await act(async () => {
        release?.(summaryValue())
      })
      await flush()
      assert.equal(lastOf(probe.states).data, null, 'the late reply never paints')
    })

    test('a rejection that lands after unmount never touches state', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      let rejectLate: ((err: Error) => void) | null = null
      vi.stubGlobal(
        'fetch',
        () =>
          new Promise<never>((_resolve, reject) => {
            rejectLate = reject
          }),
      )
      const probe = await mountSummary(mod, { range: '30d' })
      await advance(0)
      await probe.m.unmount()
      await act(async () => {
        rejectLate?.(new Error('late'))
        await Promise.resolve()
      })
      await flush()
      assert.equal(lastOf(probe.states).error, false, 'the late rejection is dropped with the unmounted hook')
      assert.equal(lastOf(probe.states).stale, false)
    })

    test('an unmount during dispatch makes the removed listener inert', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const states: ReturnType<typeof mod.source.useOverviewSummary>[] = []
      function Probe(): null {
        states.push(mod.source.useOverviewSummary({ range: '30d' }, true))
        return null
      }
      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container)
      stubRoutes(() => summaryValue())
      mod.invalidation.subscribeInvalidations(() => {
        root.unmount()
      })
      await act(async () => {
        root.render(h(Probe, {}))
      })
      await advance(0)
      assert.equal(states[states.length - 1]?.data?.summary.sessions, 2)
      const calls = stubRoutes(() => summaryValue({ revision: 'r2' }))
      await act(async () => {
        mod.invalidation.invalidate('overview')
      })
      container.remove()
      await advance(250)
      assert.equal(calls.length, 0, 'the listener removed mid-dispatch never refetches')
    })
  })

  describe('useOverviewDays', () => {
    test('posts the days part and paints the day totals', async () => {
      const mod = await fresh()
      const scope: OverviewScope = { coverage: 'active' }
      const calls = stubRoutes(() => daysValue())
      const probe = await mountDays(mod, scope)
      await settle(5)
      assert.deepEqual(calls, [{ route: OVERVIEW_ROUTE, body: { part: 'days', scope, revision: null }, method: 'POST' }])
      const state = lastOf(probe.states)
      assert.deepEqual(state.data, { days: [{ key: '2026-09-16', tokens: 10, sessions: 1, costUsd: 0.1 }], pricingReady: true, today: '2026-09-16' })
      assert.equal(state.pending, false)
      await probe.m.unmount()
    })

    test('a days reply keeps a walkable host day key and refuses an unwalkable one', () => {
      const decoded = overviewValueOf(daysValue())
      assert.ok(decoded !== null && 'days' in decoded)
      assert.equal(decoded.today, '2026-09-16')
      const malformed = overviewValueOf(daysValue({ today: '2026-9-16' }))
      assert.ok(malformed !== null && 'days' in malformed)
      assert.equal(malformed.today, null, 'a key the day helpers cannot walk never becomes the axis')
      const impossible = overviewValueOf(daysValue({ today: '2026-02-31' }))
      assert.ok(impossible !== null && 'days' in impossible)
      assert.equal(impossible.today, null, 'a date that does not exist never becomes the axis')
      const absent = overviewValueOf(daysValue({ today: undefined }))
      assert.ok(absent !== null && 'days' in absent)
      assert.equal(absent.today, null)
    })

    test('a reply for another part leaves the days unpainted; a disabled hook never posts', async () => {
      const mod = await fresh()
      const calls = stubRoutes(() => tallyValue())
      const probe = await mountDays(mod, { coverage: 'all' })
      await settle(5)
      assert.equal(lastOf(probe.states).data, null)
      assert.equal(calls.length, 1)
      const disabled = await mountDays(mod, { coverage: 'all' }, false)
      await settle(5)
      assert.equal(calls.length, 1, 'a disabled days hook posts nothing')
      assert.equal(lastOf(disabled.states).pending, false)
      await probe.m.unmount()
      await disabled.m.unmount()
    })
  })

  describe('useOverviewPage', () => {
    test('posts the page request with sort, page, and revision; paints the page', async () => {
      const mod = await fresh()
      const request: Omit<OverviewRequest, 'revision'> = { part: 'page', scope: { range: '7d' }, sort: 'tokens', page: 2 }
      const calls = stubRoutes(() => pageValue())
      const probe = await mountPage(mod, request)
      await settle(5)
      assert.deepEqual(calls, [{ route: OVERVIEW_ROUTE, body: { ...request, revision: null }, method: 'POST' }])
      const state = lastOf(probe.states)
      assert.equal(state.data?.page.total, 1)
      assert.equal(state.data?.pricingReady, false)
      await probe.m.unmount()
    })

    test('a request for another part leaves the page unpainted; a null request never posts', async () => {
      const mod = await fresh()
      const calls = stubRoutes(() => summaryValue())
      const probe = await mountPage(mod, { part: 'page' })
      await settle(5)
      assert.equal(lastOf(probe.states).data, null)
      assert.equal(calls.length, 1)
      const empty = await mountPage(mod, null)
      await settle(5)
      assert.equal(calls.length, 1, 'a null request posts nothing')
      const disabled = await mountPage(mod, { part: 'page' }, false)
      await settle(5)
      assert.equal(calls.length, 1, 'a disabled page hook posts nothing')
      await probe.m.unmount()
      await empty.m.unmount()
      await disabled.m.unmount()
    })
  })

  describe('useOverviewTally', () => {
    test('posts the tally request with its field and pick; paints the tally', async () => {
      const mod = await fresh()
      const request: Omit<OverviewRequest, 'revision'> = { part: 'tally', scope: { query: 'x', group: 'w' }, tally: 'tools', pick: { field: 'tools', name: 'read' } }
      const calls = stubRoutes(() => tallyValue())
      const probe = await mountTally(mod, request)
      await settle(5)
      assert.deepEqual(calls, [{ route: OVERVIEW_ROUTE, body: { ...request, revision: null }, method: 'POST' }])
      assert.deepEqual(lastOf(probe.states).data, { tally: { field: 'tools', stats: [{ name: 'read', n: 2, sessions: 1, last: 5 }] }, pricingReady: true })
      await probe.m.unmount()
    })

    test('a reply for another part leaves the tally unpainted; a disabled hook never posts', async () => {
      const mod = await fresh()
      const calls = stubRoutes(() => summaryValue())
      const probe = await mountTally(mod, { part: 'tally' })
      await settle(5)
      assert.equal(lastOf(probe.states).data, null)
      assert.equal(calls.length, 1)
      const disabled = await mountTally(mod, { part: 'tally' }, false)
      await settle(5)
      assert.equal(calls.length, 1, 'a disabled tally hook posts nothing')
      await probe.m.unmount()
      await disabled.m.unmount()
    })
  })

  describe('useOverviewProjects', () => {
    test('posts the projects request and paints the scoped project totals', async () => {
      const mod = await fresh()
      const request: Omit<OverviewRequest, 'revision'> = { part: 'projects', scope: { coverage: 'active', day: '2026-11-01' } }
      const calls = stubRoutes(() => projectsValue())
      const probe = await mountProjects(mod, request)
      await settle(5)
      assert.deepEqual(calls, [{ route: OVERVIEW_ROUTE, body: { ...request, revision: null }, method: 'POST' }])
      assert.deepEqual(lastOf(probe.states).data, { projects: [{ key: 'w', tokens: 100, sessions: 2 }], pricingReady: true })
      await probe.m.unmount()
    })

    test('malformed project rows are skipped; a null or disabled request never posts', async () => {
      const mod = await fresh()
      const calls = stubRoutes(() =>
        projectsValue({ projects: [{ key: 'w', tokens: 100, sessions: 2 }, null, { key: '', tokens: 1, sessions: 1 }, { key: 'x', tokens: -1, sessions: 1 }, { key: 'y', tokens: 1 }] }),
      )
      const probe = await mountProjects(mod, { part: 'projects' })
      await settle(5)
      assert.deepEqual(lastOf(probe.states).data?.projects, [{ key: 'w', tokens: 100, sessions: 2 }])
      const empty = await mountProjects(mod, null)
      await settle(5)
      assert.equal(calls.length, 1, 'a null request posts nothing')
      const disabled = await mountProjects(mod, { part: 'projects' }, false)
      await settle(5)
      assert.equal(calls.length, 1, 'a disabled projects hook posts nothing')
      await probe.m.unmount()
      await empty.m.unmount()
      await disabled.m.unmount()
    })

    test('a non-array projects payload reads as a malformed part', async () => {
      const mod = await fresh()
      stubRoutes(() => projectsValue({ projects: null }))
      const probe = await mountProjects(mod, { part: 'projects' })
      await settle(5)
      assert.equal(lastOf(probe.states).data, null)
      assert.equal(lastOf(probe.states).error, true)
      await probe.m.unmount()
    })

    test('a reply for another part leaves the projects unpainted', async () => {
      const mod = await fresh()
      stubRoutes(() => summaryValue())
      const probe = await mountProjects(mod, { part: 'projects' })
      await settle(5)
      assert.equal(lastOf(probe.states).data, null)
      await probe.m.unmount()
    })
  })

  describe('summary coverage host continuation', () => {
    test('retrying posts one backfill pass and refreshes the overview', async () => {
      const mod = await fresh()
      const calls = stubRoutes(() => summaryValue())
      const kinds: string[] = []
      mod.invalidation.subscribeInvalidations(event => {
        kinds.push(event.kind)
      })
      await mod.source.retryBackfill()
      assert.deepEqual(calls, [{ route: BACKFILL_ROUTE, body: {}, method: 'POST' }])
      assert.deepEqual(kinds, ['overview'], 'the retried pass repaints the panel')
    })

    test('a retry refreshes the overview even when the route fails', async () => {
      const mod = await fresh()
      vi.stubGlobal('fetch', async () => {
        throw new Error('offline')
      })
      const kinds: string[] = []
      mod.invalidation.subscribeInvalidations(event => {
        kinds.push(event.kind)
      })
      await mod.source.retryBackfill()
      assert.deepEqual(kinds, ['overview'])
    })

    test('coverage decodes bounded failure detail and drops unusable entries', () => {
      const many = Array.from({ length: 70 }, (_, index) => ({ id: `s${index}`, reason: 'boom' }))
      const decoded = overviewValueOf(summaryValue({ summary: summaryRaw({ coverage: coverageOf({ complete: false, failed: 70, failedSessions: many }) }) }))
      assert.ok(decoded !== null && 'summary' in decoded)
      assert.equal(decoded.summary.coverage.failedSessions?.length, 64, 'the client cap bounds the list')
      const hostile = overviewValueOf(
        summaryValue({
          summary: summaryRaw({ coverage: { ...BASE_COVERAGE, failed: 1, failedSessions: [{ id: 'a', reason: 'boom' }, null, { id: 7, reason: 'x' }, { id: 'b' }, { id: 'c', reason: '' }] } }),
        }),
      )
      assert.ok(hostile !== null && 'summary' in hostile)
      assert.deepEqual(hostile.summary.coverage.failedSessions, [{ id: 'a', reason: 'boom' }])
    })

    test('incomplete coverage re-reads overview without posting backfill', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const calls = stubRoutes(() => summaryValue({ summary: summaryRaw({ coverage: coverageOf({ complete: false, remaining: 2, covered: 1 }) }) }))
      const probe = await mountSummary(mod, { range: '30d' })
      await advance(0)
      assert.equal(calls.filter(call => call.route === OVERVIEW_ROUTE).length, 1)
      await advance(1_000)
      await advance(250)
      assert.equal(calls.filter(call => call.route === OVERVIEW_ROUTE).length, 2)
      assert.equal(calls.filter(call => call.route === BACKFILL_ROUTE).length, 0)
      await probe.m.unmount()
    })

    test('hidden documents do not issue coverage follow-up reads', async () => {
      vi.useFakeTimers()
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      const mod = await fresh()
      const calls = stubRoutes(() => summaryValue({ summary: summaryRaw({ coverage: coverageOf({ complete: false, remaining: 2, covered: 1 }) }) }))
      const probe = await mountSummary(mod, { range: '30d' })
      await advance(0)
      await advance(2_000)
      assert.equal(calls.filter(call => call.route === OVERVIEW_ROUTE).length, 1)
      await probe.m.unmount()
    })

    test('complete coverage stops the follow-up loop and leaves the normal poll', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      let coverage = coverageOf({ complete: false, remaining: 1, covered: 1 })
      const calls = stubRoutes(() => summaryValue({ summary: summaryRaw({ coverage }) }))
      const probe = await mountSummary(mod, { range: '30d' })
      await advance(0)
      coverage = coverageOf()
      mod.invalidation.invalidate('overview')
      await advance(250)
      const reads = calls.filter(call => call.route === OVERVIEW_ROUTE).length
      await advance(1_250)
      assert.equal(calls.filter(call => call.route === OVERVIEW_ROUTE).length, reads)
      assert.equal(calls.filter(call => call.route === BACKFILL_ROUTE).length, 0)
      await probe.m.unmount()
    })

    test('non-progress coverage follow-ups are bounded and back off', async () => {
      vi.useFakeTimers()
      const mod = await fresh()
      const calls = stubRoutes(() => summaryValue({ summary: summaryRaw({ coverage: coverageOf({ complete: false, remaining: 2, covered: 1 }) }) }))
      const probe = await mountSummary(mod, { range: '30d' })
      await advance(0)
      await advance(200_000)
      const reads = calls.filter(call => call.route === OVERVIEW_ROUTE).length
      assert.ok(reads > 1 && reads <= 18, `bounded retries plus normal polls (${reads})`)
      assert.equal(calls.filter(call => call.route === BACKFILL_ROUTE).length, 0)
      await probe.m.unmount()
    })
  })
})

describe('overviewSupport', () => {
  const NOW = Date.UTC(2026, 10, 8, 12, 0, 0)

  const CURRENT_SESSION_KEY = 'dsh.sessions.current'

  function pin(id: string | null): void {
    if (id === null) localStorage.removeItem(CURRENT_SESSION_KEY)
    else localStorage.setItem(CURRENT_SESSION_KEY, JSON.stringify({ sessionId: id }))
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  describe('overview current-session seat', () => {
    test('the persisted ui-workspace selection anchors the id and the sessions seat supplies its cwd', () => {
      const selectOf = (snapshot: unknown) => ({ useSessions: (select: (value: unknown) => unknown) => select(snapshot) })
      pin('a')
      assert.deepEqual(currentSessionOf(selectOf({ byId: { a: { cwd: '/repo/a' } } })), { id: 'a', cwd: '/repo/a' })
      assert.deepEqual(currentSessionOf(selectOf({ byId: { a: {} } })), { id: 'a' })
      assert.deepEqual(currentSessionOf(selectOf({ byId: {} })), { id: 'a' })
      pin('b')
      assert.deepEqual(currentSessionOf(selectOf({ byId: { a: { cwd: '/repo/a' } } })), { id: 'b' })
      assert.deepEqual(currentSessionOf(selectOf(null)), { id: 'b' })
      assert.deepEqual(currentSessionOf({}), { id: 'b' })
      assert.deepEqual(currentSessionOf({ useSessions: 7 }), { id: 'b' })
      assert.deepEqual(
        currentSessionOf({
          useSessions: () => {
            throw new Error('seat down')
          },
        }),
        { id: 'b' },
      )
    })

    test('a missing, malformed or inaccessible selection degrades to no current session', () => {
      pin(null)
      assert.equal(currentSessionOf({}), null)
      localStorage.setItem(CURRENT_SESSION_KEY, 'not json')
      assert.equal(currentSessionOf({}), null)
      localStorage.setItem(CURRENT_SESSION_KEY, '{"sessionId":7}')
      assert.equal(currentSessionOf({}), null)
      localStorage.setItem(CURRENT_SESSION_KEY, '{"sessionId":""}')
      assert.equal(currentSessionOf({}), null)
      vi.stubGlobal('localStorage', undefined)
      assert.equal(currentSessionOf({}), null)
    })

    test('equivalent snapshots produce the same selector key, so unrelated session updates cannot repaint', () => {
      pin('a')
      const keyOf = (snapshot: unknown): unknown => {
        let key: unknown
        const read = (select: (value: unknown) => unknown): unknown => {
          key = select(snapshot)
          return key
        }
        currentSessionOf({ useSessions: read })
        return key
      }
      assert.equal(keyOf({ byId: { a: { cwd: '/repo/a' } }, ids: ['a'] }), 'a\u0000/repo/a')
      assert.equal(keyOf({ byId: { a: { cwd: '/repo/a' } }, ids: ['a', 'b'] }), 'a\u0000/repo/a')
      pin('b')
      assert.equal(keyOf({ byId: { a: { cwd: '/repo/a' }, b: { cwd: '/repo/b' } }, ids: ['a', 'b'] }), 'b\u0000/repo/b')
    })

    test('projectOf folds a workspace path to its title and treats the bare root as unnamed', () => {
      assert.equal(projectOf(undefined), undefined)
      assert.equal(projectOf(''), undefined)
      assert.equal(projectOf('/'), undefined)
      assert.equal(projectOf('/Users/bw/dev/dsh-context'), 'dsh-context')
      assert.equal(UNGROUPED_KEY, '__ungrouped__')
    })
  })

  describe('overview range windows', () => {
    test('range windows start at local midnight, so each preset covers exactly its day count', () => {
      const today = dayKeyOf(NOW) ?? ''
      assert.deepEqual(rangeWindowOf('today', NOW), { start: startOfDayKey(today), end: null })
      assert.deepEqual(rangeWindowOf('7d', NOW), { start: startOfDayKey(shiftDayKey(today, -6) ?? ''), end: null })
      assert.deepEqual(rangeWindowOf('30d', NOW), { start: startOfDayKey(shiftDayKey(today, -29) ?? ''), end: null })
    })

    test('day ranges order both ends and reject unreadable keys', () => {
      assert.deepEqual(orderedDayRange('2026-09-16', '2026-09-10'), { from: '2026-09-10', to: '2026-09-16' })
      assert.deepEqual(orderedDayRange('2026-09-10', '2026-09-16'), { from: '2026-09-10', to: '2026-09-16' })
      assert.equal(dayRangeWindow({ from: 'junk', to: '2026-09-16' }), null)
      const window = dayRangeWindow({ from: '2026-09-10', to: '2026-09-16' })
      assert.ok(window !== null)
      assert.ok((window.start ?? 0) < (window.end ?? 0))
    })
  })
})
