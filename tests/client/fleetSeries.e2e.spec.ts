// @vitest-environment jsdom
import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import { createElement as h, useMemo, type ReactElement } from 'react'
import { afterEach, describe, test, vi } from 'vitest'
import type { CommsAgent } from '../../src/client/commsModel'
import { PulseIncrement } from '../../src/client/components/pulseIncrement'
import { agentResolverOf } from '../../src/client/fleetAgents'
import { createFleetIncrementHook, type FleetIncrementState } from '../../src/client/fleetSeries'
import type { FleetTimelineTimings } from '../../src/client/fleetTimelineController'
import { buildPulseIncrement, type PulseIncrementFlagEvent, type PulseIncrementModel } from '../../src/client/pulseIncrementModel'
import { makeColdReadGate, type ColdReadGate } from '../../src/host/coldRead'
import { historyBounds, resolveBounds } from '../../src/host/config'
import { foldLog } from '../../src/host/detailShadow'
import { createFleetSeriesHandler, projectSeriesAndSpans, type FleetSeriesChannelDeps } from '../../src/host/fleetSeries'
import { makeKit, mount, queryAll, settle, until, type Mounted } from './helpers/kit'

const kit = makeKit('en')
const BOUNDS = historyBounds(resolveBounds(undefined))

function sleepReal(ms: number): Promise<void> {
  return new Promise<void>(resolve => {
    setTimeout(resolve, ms)
  })
}

function signalFromOptions(options: unknown): AbortSignal | undefined {
  if (typeof options !== 'object' || options === null || !('signal' in options)) return undefined
  return options.signal instanceof AbortSignal ? options.signal : undefined
}

function sleepAbortable(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new Error('aborted'))
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('aborted'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function makeSessionEvents(seed: number, turns = 24): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = []
  const base = 1_700_000_000_000 + seed * 120_000
  let seq = 1
  for (let i = 1; i <= turns; i++) {
    const t = base + i * 1_000
    events.push({ type: 'step/start', seq: seq++, time: t, data: { turn: i, step: 1 } })
    events.push({
      type: 'assistant/message',
      seq: seq++,
      time: t + 120,
      data: { turn: i, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: `reply ${seed}-${i}` }] }, usage: { inputTokens: 10 + seed + i, outputTokens: 4 + i } },
    })
    events.push({ type: 'step/end', seq: seq++, time: t + 240, data: { turn: i, step: 1 } })
  }
  return events
}

async function groundPairFor(events: Record<string, unknown>[]): Promise<{ series: { time: number; total: number }[]; spans: { start: number; end: number }[] }> {
  const folded = await foldLog(events, BOUNDS)
  const proj = projectSeriesAndSpans(folded.state)
  return { series: proj.s.map(([time, total]) => ({ time, total })), spans: proj.a.map(([start, end]) => ({ start, end })) }
}

function makeHandlerContext(sessionPersistence: unknown, sessions: unknown, disposers: (() => void)[]): Context {
  const face = {
    get(name: string): unknown {
      if (name === 'sessionPersistence') return sessionPersistence
      if (name === 'sessions') return sessions
      return null
    },
    effect(fn: () => (() => void) | void): unknown {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
  }
  return face as unknown as Context
}

function requestUrlOf(input: unknown): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  if (input instanceof Request) return input.url
  return ''
}

interface Bridge {
  handler: (request: Request) => Promise<Response>
  fetchCount: () => number
  install: () => void
}

function makeBridge(handler: (request: Request) => Promise<Response>): Bridge {
  let count = 0
  return {
    handler,
    fetchCount: () => count,
    install: () => {
      vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit): Promise<Response> => {
        const url = requestUrlOf(input)
        if (!url.includes('fleet-series')) throw new Error(`unexpected fetch URL in e2e: ${url}`)
        count += 1
        const signal = init?.signal ?? undefined
        const body = typeof init?.body === 'string' ? init.body : '{}'
        const req = new Request('http://e2e.local/api/dsh-context/fleet-series', {
          method: init?.method ?? 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          ...(signal !== undefined ? { signal } : {}),
        })
        return handler(req)
      })
    },
  }
}

interface ScenarioRig {
  gate: ColdReadGate
  disposers: (() => void)[]
  cleanup: () => Promise<void>
}

function makeScenarioRig(): ScenarioRig {
  const disposers: (() => void)[] = []
  const gate = makeColdReadGate(() => ({ used: 10, limit: 1_000_000 }), { maxConcurrent: 1 })
  return {
    gate,
    disposers,
    cleanup: async () => {
      for (const d of [...disposers].reverse()) d()
      disposers.length = 0
    },
  }
}

function buildPulseProps(ids: readonly string[], currentId: string) {
  const agents = new Map<string, CommsAgent>(ids.map((id, i) => [id, { id, name: `Agent ${id}`, role: i === 0 ? ('lead' as const) : ('subagent' as const), self: i === 0, hue: 'rgb(100, 120, 140)' }]))
  return {
    agents,
    agentOf: agentResolverOf(agents, new Map(), new Map(), kit.t),
    usage: new Map(ids.map(id => [id, 1_000])),
    delegations: [],
    comms: [],
    selectedAgent: null,
    hoveredAgent: null,
    selectedEventKey: null,
    selectedDelegationKey: null,
    t: kit.t,
    onSelectAgent: (_id: string): void => {},
    onHoverAgent: (_id: string | null): void => {},
    onPickTeamEvent: (_event: PulseIncrementFlagEvent): void => {},
    onClearTeamEvent: (): void => {},
    currentId,
  }
}

function mountFleetCard(ids: readonly string[], currentId: string, timings: Partial<FleetTimelineTimings>, random: () => number): Promise<{ m: Mounted; box: StateBox; retryClicks: () => number }> {
  const hook = createFleetIncrementHook({ timings, random })
  const box: StateBox = { state: null, model: null }
  let retryClicks = 0
  const baseProps = buildPulseProps(ids, currentId)
  function Probe(): ReactElement {
    const s = hook(
      ids.map(id => ({ id, updatedAt: 0 })),
      true,
      currentId,
    )
    const model = useMemo(() => buildPulseIncrement({ currentId, series: s.series, spans: s.spans, delegations: [], comms: [] }), [s.series, s.spans])
    box.state = s
    box.model = model
    return h(PulseIncrement, {
      ...baseProps,
      series: s.series,
      spans: s.spans,
      pending: s.pending,
      failed: s.failed,
      partial: s.partial,
      onRetry: () => {
        retryClicks += 1
        s.retry()
      },
    })
  }
  return mount(h(Probe)).then(m => ({ m, box, retryClicks: () => retryClicks }))
}

interface StateBox {
  state: FleetIncrementState | null
  model: PulseIncrementModel | null
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('fleet-series full client-host E2E with real gate, foldLog, postRoute, hook and PulseIncrement', () => {
  test('A: 63 foreground legacy admit pre-pressure then 36 members (2 live + 34 cold) converge to full chart 0 clicks matching foldLog ground truth', async () => {
    const rig = makeScenarioRig()
    const rootId = 'root-session'
    const childIds = Array.from({ length: 35 }, (_, i) => `child-${String(i).padStart(2, '0')}`)
    const ids = [rootId, ...childIds]
    const liveSet = new Set([childIds[0], childIds[1]])
    const eventsById = new Map<string, Record<string, unknown>[]>()
    ids.forEach((id, i) => {
      eventsById.set(id, makeSessionEvents(i + 1, 8))
    })
    let observeCalls = 0
    const observe: NonNullable<FleetSeriesChannelDeps['observe']> = async id => {
      observeCalls += 1
      const isLive = liveSet.has(id)
      return { source: isLive ? 'live' : 'cold', cursor: isLive ? 100 : undefined, revision: isLive ? undefined : `rev-${id}`, header: { createdAt: 1 }, events: eventsById.get(id) ?? [] }
    }
    const sessionPersistence = { identity: { tag: 'e2e-persistence-A' }, stat: async (id: string) => ({ revision: `rev-${id}` }) }
    const sessions = { get: (id: string) => (liveSet.has(id) ? { id } : undefined) }
    const ctx = makeHandlerContext(sessionPersistence, sessions, rig.disposers)
    const handler = createFleetSeriesHandler(ctx, resolveBounds(undefined), { coldReads: rig.gate, observe, batchBudgetMs: 300 })
    const bridge = makeBridge(handler)
    bridge.install()

    try {
      const legacyJobs: Promise<string | undefined>[] = []
      for (let i = 0; i < 63; i++) {
        legacyJobs.push(
          rig.gate.admit(
            async () => {
              await sleepReal(20)
              return 'legacy-done'
            },
            { priority: 'foreground' },
          ),
        )
      }
      assert.equal(legacyJobs.length, 63)
      const early = await Promise.race([Promise.all(legacyJobs).then(() => 'settled-early' as const), sleepReal(2).then(() => 'still-pending' as const)])
      assert.equal(early, 'still-pending', 'all 63 legacy admit promises must still be pending (none immediately rejected with undefined)')

      const mounted = await mountFleetCard(ids, rootId, { graceMs: 500, baseRetryMs: 60, maxBusyRetryMs: 600, unreadableRetryMs: 300, maxRetryMs: 1_500, refreshMinIntervalMs: 250 }, () => 0.5)
      try {
        await until(
          () => {
            const s = mounted.box.state
            return s !== null && !s.pending && !s.failed && s.partial === undefined && s.series.size === 36
          },
          'family of 36 did not converge to full chart under 63 legacy pre-pressure',
          1_200,
        )

        const s = mounted.box.state
        assert.ok(s !== null)
        assert.equal(mounted.retryClicks(), 0, 'must converge with zero manual retry clicks')
        assert.equal(s.failed, false)
        assert.equal(s.pending, false)
        assert.equal(s.partial, undefined)
        assert.equal(s.series.size, 36)
        assert.equal(s.spans?.size, 36)
        assert.ok(mounted.box.model !== null, 'PulseIncrement model must be non-null on full chart')
        assert.ok(queryAll(mounted.m.container, '.lc-inc-plot-wrap').length >= 1, 'real PulseIncrement DOM renders chart plot')
        assert.equal(queryAll(mounted.m.container, '[data-partial]').length, 0)

        const groundSeries = new Map<string, { time: number; total: number }[]>()
        const groundSpans = new Map<string, { start: number; end: number }[]>()
        for (const id of ids) {
          const gp = await groundPairFor(eventsById.get(id) ?? [])
          assert.deepEqual(s.series.get(id), gp.series, `series deepEqual ground truth for ${id}`)
          assert.deepEqual(s.spans?.get(id), gp.spans, `spans deepEqual ground truth for ${id}`)
          groundSeries.set(id, gp.series)
          groundSpans.set(id, gp.spans)
        }
        const groundModel = buildPulseIncrement({ currentId: rootId, series: groundSeries, spans: groundSpans, delegations: [], comms: [] })
        assert.deepEqual(mounted.box.model, groundModel, 'built model deepEqual foldLog ground truth model')
        assert.ok(observeCalls >= 34, 'real observe was called for family members')

        const legacyResults = await Promise.all(legacyJobs)
        assert.equal(legacyResults.filter(r => r === undefined).length, 0, 'none of the 63 legacy admit jobs got undefined')
        assert.ok(legacyResults.every(r => r === 'legacy-done'))
      } finally {
        await mounted.m.unmount()
      }
    } finally {
      await rig.cleanup()
    }
  }, 60_000)

  test('B: slow currentId IO 120ms exceeds host batch budget 40ms and converges 0 clicks with correct slow fold result', async () => {
    const rig = makeScenarioRig()
    const rootId = 'slow-root'
    const ids = [rootId, ...Array.from({ length: 17 }, (_, i) => `m-${i}`)]
    const eventsById = new Map<string, Record<string, unknown>[]>()
    ids.forEach((id, i) => {
      eventsById.set(id, makeSessionEvents(i + 30, 8))
    })
    const observe: NonNullable<FleetSeriesChannelDeps['observe']> = async (id, options) => {
      if (id === rootId) await sleepAbortable(120, signalFromOptions(options))
      return { source: 'prepared', revision: `rev-${id}`, header: { createdAt: 1 }, events: eventsById.get(id) ?? [] }
    }
    const ctx = makeHandlerContext({ identity: { tag: 'pB' }, stat: async (id: string) => ({ revision: `rev-${id}` }) }, {}, rig.disposers)
    const handler = createFleetSeriesHandler(ctx, resolveBounds(undefined), { coldReads: rig.gate, observe, batchBudgetMs: 40 })
    makeBridge(handler).install()

    try {
      const mounted = await mountFleetCard(ids, rootId, { graceMs: 2_000, baseRetryMs: 50, maxBusyRetryMs: 300, unreadableRetryMs: 200, maxRetryMs: 1_000, refreshMinIntervalMs: 200 }, () => 0.5)
      try {
        await until(
          () => {
            const s = mounted.box.state
            return s !== null && !s.pending && !s.failed && s.partial === undefined && s.series.size === ids.length
          },
          'slow currentId family did not converge 0 clicks under budget detach',
          1_200,
        )

        assert.equal(mounted.retryClicks(), 0)
        const s = mounted.box.state
        assert.ok(s !== null)
        assert.equal(s.series.size, ids.length)
        const slowGround = await groundPairFor(eventsById.get(rootId) ?? [])
        assert.deepEqual(s.series.get(rootId), slowGround.series)
        assert.deepEqual(s.spans?.get(rootId), slowGround.spans)
        assert.ok((s.series.get(rootId)?.length ?? 0) > 0)
      } finally {
        await mounted.m.unmount()
      }
    } finally {
      await rig.cleanup()
    }
  }, 60_000)

  test('C: one corrupt session yields 35/36 partial badge then heals to full 36/36 and badge auto-clears 0 clicks', async () => {
    const rig = makeScenarioRig()
    const rootId = 'root-c'
    const ids = [rootId, ...Array.from({ length: 35 }, (_, i) => `c-${i}`)]
    const corruptId = ids[35] ?? 'c-34'
    const eventsById = new Map<string, Record<string, unknown>[]>()
    ids.forEach((id, i) => {
      eventsById.set(id, makeSessionEvents(i + 60, 8))
    })
    let corruptOn = true
    const observe: NonNullable<FleetSeriesChannelDeps['observe']> = async id => {
      if (id === corruptId && corruptOn) {
        throw Object.assign(new Error('corrupt session fixture'), { code: 'SESSION_QUERY_CORRUPT_SESSION' })
      }
      return { source: 'prepared', revision: `rev-${id}`, header: { createdAt: 1 }, events: eventsById.get(id) ?? [] }
    }
    const ctx = makeHandlerContext({ identity: { tag: 'pC' }, stat: async (id: string) => ({ revision: `rev-${id}` }) }, {}, rig.disposers)
    const handler = createFleetSeriesHandler(ctx, resolveBounds(undefined), { coldReads: rig.gate, observe, batchBudgetMs: 2_000 })
    makeBridge(handler).install()

    try {
      const mounted = await mountFleetCard(ids, rootId, { graceMs: 50, baseRetryMs: 40, maxBusyRetryMs: 200, unreadableRetryMs: 80, maxRetryMs: 160, refreshMinIntervalMs: 150 }, () => 0.5)
      try {
        await until(() => queryAll(mounted.m.container, '[data-partial="true"]').length === 1, 'partial badge [data-partial=true] did not appear', 800)
        const partialState = mounted.box.state
        assert.ok(partialState !== null)
        assert.deepEqual(partialState.partial, { loaded: 35, total: 36 })
        assert.equal(partialState.series.size, 35)
        assert.equal(partialState.series.has(corruptId), false)
        const pill = queryAll(mounted.m.container, '[data-partial="true"]')[0]
        assert.ok(pill !== undefined)
        assert.equal(pill.textContent ?? '', kit.t('fleet.increment.partial', { loaded: 35, total: 36 }))

        corruptOn = false
        await until(
          () => {
            const s = mounted.box.state
            return queryAll(mounted.m.container, '[data-partial]').length === 0 && s !== null && s.series.size === 36 && s.partial === undefined && !s.failed && !s.pending
          },
          'partial badge did not auto-clear and reach full 36/36 after healing',
          1_200,
        )

        assert.equal(mounted.retryClicks(), 0, 'badge cleared with zero manual retry clicks')
        const healed = mounted.box.state
        assert.ok(healed !== null)
        assert.equal(healed.partial, undefined)
        assert.equal(healed.series.size, 36)
        assert.equal(healed.failed, false)
        assert.ok(queryAll(mounted.m.container, '.lc-inc-plot-wrap').length >= 1)
      } finally {
        await mounted.m.unmount()
      }
    } finally {
      await rig.cleanup()
    }
  }, 60_000)

  test('D: high heap water level rejects folds then recovers to full convergence 0 clicks', async () => {
    const rig = makeScenarioRig()
    const rootId = 'root-heap'
    const ids = [rootId, ...Array.from({ length: 11 }, (_, i) => `h-${i}`)]
    const eventsById = new Map<string, Record<string, unknown>[]>()
    ids.forEach((id, i) => {
      eventsById.set(id, makeSessionEvents(i + 90, 24))
    })
    let heapHigh = true
    const heapReading = () => (heapHigh ? { used: 70, limit: 100 } : { used: 10, limit: 100 })
    const observe: NonNullable<FleetSeriesChannelDeps['observe']> = async id => ({ source: 'prepared', revision: `rev-${id}`, header: { createdAt: 1 }, events: eventsById.get(id) ?? [] })
    const ctx = makeHandlerContext({ identity: { tag: 'pD' }, stat: async (id: string) => ({ revision: `rev-${id}` }) }, {}, rig.disposers)
    const handler = createFleetSeriesHandler(ctx, resolveBounds(undefined), { coldReads: rig.gate, observe, heapReading, batchBudgetMs: 5_000 })
    makeBridge(handler).install()

    try {
      const mounted = await mountFleetCard(ids, rootId, { graceMs: 1_500, baseRetryMs: 40, maxBusyRetryMs: 1_000, unreadableRetryMs: 200, maxRetryMs: 1_500, refreshMinIntervalMs: 200 }, () => 0.5)
      try {
        await sleepReal(60)
        assert.equal(mounted.box.state?.series.size ?? 0, 0, 'no partial fold data cached while heap is at high water')
        heapHigh = false
        await until(
          () => {
            const s = mounted.box.state
            return s !== null && !s.pending && !s.failed && s.partial === undefined && s.series.size === ids.length
          },
          'heap high-water recovery did not converge to full chart',
          1_200,
        )
        assert.equal(mounted.retryClicks(), 0)
        assert.equal(mounted.box.state?.series.size, ids.length)
      } finally {
        await mounted.m.unmount()
      }
    } finally {
      await rig.cleanup()
    }
  }, 60_000)

  test('E: mid-batch unmount aborts in-flight work, stops new fetches and logs zero console errors', async () => {
    const rig = makeScenarioRig()
    const rootId = 'root-e'
    const ids = [rootId, ...Array.from({ length: 29 }, (_, i) => `e-${i}`)]
    const eventsById = new Map<string, Record<string, unknown>[]>()
    ids.forEach((id, i) => {
      eventsById.set(id, makeSessionEvents(i + 130, 8))
    })
    let abortedJobs = 0
    const observe: NonNullable<FleetSeriesChannelDeps['observe']> = async (id, options) => {
      try {
        await sleepAbortable(250, signalFromOptions(options))
      } catch (err) {
        abortedJobs += 1
        throw err
      }
      return { source: 'prepared', revision: `rev-${id}`, header: { createdAt: 1 }, events: eventsById.get(id) ?? [] }
    }
    const ctx = makeHandlerContext({ identity: { tag: 'pE' }, stat: async (id: string) => ({ revision: `rev-${id}` }) }, {}, rig.disposers)
    const handler = createFleetSeriesHandler(ctx, resolveBounds(undefined), { coldReads: rig.gate, observe, batchBudgetMs: 5_000 })
    const bridge = makeBridge(handler)
    bridge.install()

    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const mounted = await mountFleetCard(ids, rootId, { graceMs: 5_000, baseRetryMs: 100, maxBusyRetryMs: 500, unreadableRetryMs: 500, maxRetryMs: 1_000, refreshMinIntervalMs: 300 }, () => 0.5)
      await settle(50)
      assert.ok(bridge.fetchCount() >= 1, 'batch HTTP fetch must be in flight before unmount')
      await mounted.m.unmount()
      const fetchesAtUnmount = bridge.fetchCount()
      await settle(600)

      assert.equal(bridge.fetchCount(), fetchesAtUnmount, 'no new batch fetch after unmount while time advances')
      assert.equal(mounted.retryClicks(), 0)
      assert.ok(abortedJobs >= 1, 'host running slow job observed abort signal from client disconnect')
      assert.equal(errorSpy.mock.calls.length, 0, 'console.error must not be called during or after unmount')
      assert.equal(unhandled.length, 0, 'zero unhandledRejections after unmount abort')
      await rig.cleanup()
    } finally {
      process.off('unhandledRejection', onUnhandled)
      errorSpy.mockRestore()
      await rig.cleanup()
    }
  }, 60_000)
})
