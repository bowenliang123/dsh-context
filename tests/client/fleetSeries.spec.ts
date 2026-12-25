// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h, type ReactElement } from 'react'
import { afterEach, describe, test, vi } from 'vitest'
import { FLEET_SERIES_ROUTE } from '../../src/client/apiRoutes'
import {
  fetchFleetSeriesBatch,
  fleetSeriesBatchOf,
  memberPairOf,
  createFleetIncrementHook,
  useFleetIncrement as defaultUseFleetIncrement,
  type FleetControllerHandle,
  type FleetIncrementState,
  type FleetSeriesTarget,
  type MemberPair,
  type MissingInfo,
} from '../../src/client/fleetSeries'
import type { FleetSeriesBatch, FleetSnapshotState, FleetTimelineControllerOptions } from '../../src/client/fleetTimelineController'
import { RouteError } from '../../src/client/route'
import { click, mount, query, settle } from './helpers/kit'

const wanted = new Set(['a', 'b', '__proto__', 'constructor', 'toString', 'u'])

function wireMembers(entries: [string, unknown][]): Record<string, unknown> {
  return Object.fromEntries(entries)
}

function requestUrlOf(input: unknown): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  if (input instanceof Request) return input.url
  return ''
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('fleetSeriesBatchOf and memberPairOf wire decoding', () => {
  test('rejects non-plain top-level and array/null members or missing', () => {
    for (const bad of [null, undefined, [], [1], 1, 'x', true]) {
      assert.equal(fleetSeriesBatchOf(bad, wanted), null)
    }
    for (const badMembers of [undefined, null, [], 1, 'x']) {
      assert.equal(fleetSeriesBatchOf({ members: badMembers, missing: {} }, wanted), null)
    }
    for (const badMissing of [undefined, null, [], 1, 'x']) {
      assert.equal(fleetSeriesBatchOf({ members: {}, missing: badMissing }, wanted), null)
    }
  })

  test('ignores ids outside wantedIds and returns non-null empty maps when nothing matches', () => {
    const batch = fleetSeriesBatchOf({ members: { other: { s: [[1, 2]], a: [] } }, missing: { other2: { reason: 'busy' } } }, new Set(['a']))
    assert.ok(batch !== null)
    assert.equal(batch.members.size, 0)
    assert.equal(batch.missing.size, 0)
  })

  test('parses valid member and filters non-positive spans while keeping series', () => {
    const batch = fleetSeriesBatchOf(
      {
        members: {
          a: {
            s: [
              [10, 5],
              [20, 9],
            ],
            a: [
              [10, 20],
              [20, 20],
              [40, 30],
              [50, 40],
              [-5, 0],
            ],
          },
        },
        missing: {},
      },
      wanted,
    )
    assert.ok(batch !== null)
    assert.deepEqual(batch.members.get('a'), {
      series: [
        { time: 10, total: 5 },
        { time: 20, total: 9 },
      ],
      spans: [
        { start: 10, end: 20 },
        { start: -5, end: 0 },
      ],
    })
  })

  test('any invalid series tuple rejects whole member into missing unreadable 15000 without partial series', () => {
    const badRows: unknown[] = [[[10]], [[10, 5, 7]], ['10', 5], [10, NaN], [Infinity, 5], [10, '5'], [null, 5], ['row']]
    for (const bad of badRows) {
      const batch = fleetSeriesBatchOf({ members: { a: { s: bad, a: [[1, 2]] } }, missing: {} }, wanted)
      assert.ok(batch !== null)
      assert.equal(batch.members.has('a'), false, `bad s ${JSON.stringify(bad)} must not be in members`)
      assert.deepEqual(batch.missing.get('a'), { reason: 'unreadable', retryAfterMs: 15_000 })
    }
  })

  test('invalid s array / a array / non-object entry / bad a tuple handling', () => {
    for (const entry of [null, 1, [], { s: 'x', a: [] }, { s: [], a: 'x' }, { s: [[]], a: [] }]) {
      assert.equal(memberPairOf(entry), null)
    }
    assert.deepEqual(memberPairOf({ s: [], a: [] }), { series: [], spans: [] })
    assert.equal(memberPairOf({ s: [], a: [[1]] }), null)
    assert.equal(memberPairOf({ s: [], a: [[1, NaN]] }), null)
    const batch = fleetSeriesBatchOf({ members: { a: { s: [[1, 2]], a: 'bad' } }, missing: {} }, wanted)
    assert.ok(batch !== null)
    assert.equal(batch.members.has('a'), false)
    assert.equal(batch.missing.get('a')?.reason, 'unreadable')
  })

  test('members priority over missing and special prototype keys safe via Map', () => {
    const wire = {
      members: wireMembers([
        ['__proto__', { s: [[1, 2]], a: [] }],
        ['constructor', { s: [[1, 3]], a: [] }],
        ['toString', { s: [[1, 4]], a: [] }],
      ]),
      missing: wireMembers([
        ['__proto__', { reason: 'busy', retryAfterMs: 200 }],
        ['toString', { reason: 'unreadable', retryAfterMs: 9000 }],
        ['constructor', 'garbage'],
      ]),
    }
    const batch = fleetSeriesBatchOf(wire, wanted)
    assert.ok(batch !== null)
    assert.deepEqual([...batch.members.keys()].sort(), ['__proto__', 'constructor', 'toString'])
    assert.equal(batch.missing.size, 0)
  })

  test('missing reason mapping and retryAfterMs clamp boundaries including non-object info', () => {
    const cases: [unknown, 'busy' | 'unreadable', number][] = [
      [{ reason: 'unreadable', retryAfterMs: 50 }, 'unreadable', 100],
      [{ reason: 'unreadable', retryAfterMs: 0 }, 'unreadable', 100],
      [{ reason: 'unreadable', retryAfterMs: -500 }, 'unreadable', 100],
      [{ reason: 'unreadable', retryAfterMs: 100.9 }, 'unreadable', 100],
      [{ reason: 'unreadable', retryAfterMs: 123.9 }, 'unreadable', 123],
      [{ reason: 'unreadable', retryAfterMs: 999_999 }, 'unreadable', 60_000],
      [{ reason: 'unreadable', retryAfterMs: 60_000 }, 'unreadable', 60_000],
      [{ reason: 'unreadable', retryAfterMs: 100 }, 'unreadable', 100],
      [{ reason: 'unreadable' }, 'unreadable', 15_000],
      [{ reason: 'unreadable', retryAfterMs: NaN }, 'unreadable', 15_000],
      [{ reason: 'unreadable', retryAfterMs: Infinity }, 'unreadable', 15_000],
      [{ reason: 'unreadable', retryAfterMs: '200' }, 'unreadable', 15_000],
      [{ reason: 'weird', retryAfterMs: 500 }, 'busy', 500],
      [{ reason: 42, retryAfterMs: 500 }, 'busy', 500],
      [{ reason: 'busy', retryAfterMs: NaN }, 'busy', 400],
      [{ reason: 'busy', retryAfterMs: undefined }, 'busy', 400],
      [{}, 'busy', 400],
      [null, 'busy', 400],
      [42, 'busy', 400],
    ]
    for (const [info, reason, retryAfterMs] of cases) {
      const batch = fleetSeriesBatchOf({ members: {}, missing: { a: info } }, wanted)
      assert.ok(batch !== null)
      assert.deepEqual(batch.missing.get('a'), { reason, retryAfterMs })
    }
  })

  test('rawMissing cannot overwrite corrupt member unreadable fallback from rawMembers', () => {
    const raw = { members: { bad: { s: [[1, NaN]], a: [] } }, missing: { bad: { reason: 'busy', retryAfterMs: 400 } } }
    const out = fleetSeriesBatchOf(raw, new Set(['bad']))
    assert.ok(out !== null)
    assert.equal(out.members.has('bad'), false)
    assert.deepEqual(out.missing.get('bad'), { reason: 'unreadable', retryAfterMs: 15_000 })

    const alsoBad = fleetSeriesBatchOf({ members: { u: { s: [['bad', 1]], a: [] } }, missing: { u: { reason: 'busy', retryAfterMs: 200 } } }, wanted)
    assert.ok(alsoBad !== null)
    assert.deepEqual(alsoBad.missing.get('u'), { reason: 'unreadable', retryAfterMs: 15_000 })
  })
})

describe('fetchFleetSeriesBatch over real postRoute', () => {
  test('normal route envelope decodes maps and posts expected route body and signal', async () => {
    const seen: { url: string; body: unknown; signal: unknown }[] = []
    vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit): Promise<Response> => {
      const rawBody = typeof init?.body === 'string' ? init.body : '{}'
      seen.push({ url: requestUrlOf(url), body: JSON.parse(rawBody) as unknown, signal: init?.signal ?? null })
      return new Response(JSON.stringify({ ok: true, value: { members: { a: { s: [[1, 2]], a: [] } }, missing: { b: { reason: 'busy', retryAfterMs: 500 } } }, unchanged: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    const ac = new AbortController()
    const batch = await fetchFleetSeriesBatch(['a', 'b'], ac.signal)
    assert.equal(seen.length, 1)
    assert.equal(seen[0]?.url, FLEET_SERIES_ROUTE)
    assert.deepEqual(seen[0]?.body, { ids: ['a', 'b'] })
    assert.equal(seen[0]?.signal, ac.signal)
    assert.ok(batch.members.has('a'))
    assert.deepEqual(batch.missing.get('b'), { reason: 'busy', retryAfterMs: 500 })
  })

  test('envelope.value === null throws fleet-series batch missing', async () => {
    vi.stubGlobal('fetch', async (): Promise<Response> => new Response(JSON.stringify({ ok: true, value: null, unchanged: false }), { status: 200 }))
    await assert.rejects(fetchFleetSeriesBatch(['a']), (err: unknown) => {
      assert.ok(err instanceof Error)
      assert.equal(err instanceof RouteError, false)
      assert.equal(err.message, 'fleet-series batch missing')
      return true
    })
  })

  test('decoder null causes real postRoute RouteError malformed; HTTP and envelope failures map to RouteError', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ok: true, value: { members: [] }, unchanged: false }), { status: 200 }))
    await assert.rejects(fetchFleetSeriesBatch(['a']), (err: unknown) => {
      assert.ok(err instanceof RouteError)
      assert.equal(err.message, 'dsh-context: fleet-series read malformed')
      return true
    })

    vi.stubGlobal('fetch', async () => new Response('server error', { status: 503 }))
    await assert.rejects(fetchFleetSeriesBatch(['a']), (err: unknown) => {
      assert.ok(err instanceof RouteError)
      assert.equal(err.status, 503)
      return true
    })

    vi.stubGlobal('fetch', async () => new Response('{bad json', { status: 200 }))
    await assert.rejects(fetchFleetSeriesBatch(['a']), (err: unknown) => {
      assert.ok(err instanceof RouteError)
      assert.equal(err.message, 'dsh-context: fleet-series read failed')
      return true
    })

    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ok: false }), { status: 200 }))
    await assert.rejects(fetchFleetSeriesBatch(['a']), RouteError)
  })

  test('omits signal option when undefined', async () => {
    let gotSignal: unknown = 'unset'
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit): Promise<Response> => {
      gotSignal = init?.signal ?? null
      return new Response(JSON.stringify({ ok: true, value: { members: {}, missing: {} }, unchanged: false }), { status: 200 })
    })
    await fetchFleetSeriesBatch(['a'])
    assert.equal(gotSignal, null)
  })
})

function asyncNoopFetchBatch(): Promise<{ members: Map<string, MemberPair>; missing: Map<string, MissingInfo> }> {
  return Promise.resolve({ members: new Map<string, MemberPair>(), missing: new Map<string, MissingInfo>() })
}

describe('useFleetIncrement hook in jsdom', () => {
  test('default exported useFleetIncrement with global fetch stub loads, retries on button click and unmounts cleanly', async () => {
    let fetchCalls = 0
    vi.stubGlobal('fetch', async (): Promise<Response> => {
      fetchCalls += 1
      return Response.json({
        ok: true,
        value: {
          members: {
            root: {
              s: [
                [1, 10],
                [2, 12],
              ],
              a: [[0, 10]],
            },
          },
          missing: {},
        },
        unchanged: false,
      })
    })
    let latest: FleetIncrementState | null = null
    function Probe(): ReactElement {
      const s = defaultUseFleetIncrement([{ id: 'root', updatedAt: 0 }], true, 'root')
      latest = s
      return h('div', { 'data-size': s.series.size }, h('button', { type: 'button', className: 'probe-retry', onClick: s.retry }, 'Retry'))
    }
    const m = await mount(h(Probe))
    await settle(60)
    const first = latest as FleetIncrementState | null
    assert.ok(first !== null)
    assert.equal(first.series.size, 1)
    assert.equal(first.failed, false)
    assert.equal(first.partial, undefined)
    const callsBeforeClick = fetchCalls
    await click(query(m.container, '.probe-retry'))
    await settle(60)
    assert.ok(fetchCalls > callsBeforeClick, 'clicking retry button must trigger another batch request')
    await m.unmount()
    const callsAtUnmount = fetchCalls
    await settle(40)
    assert.equal(fetchCalls, callsAtUnmount, 'unmounted hook must not trigger further batch requests')
  })

  test('createFleetIncrementHook with custom controller receives all deps and forwards updates, retries and disposes', async () => {
    const updates: { targets: readonly FleetSeriesTarget[]; enabled: boolean; currentId: string }[] = []
    let disposeCalls = 0
    let retryCalls = 0
    const captured: { options?: FleetTimelineControllerOptions; push?: (s: FleetSnapshotState) => void } = {}

    const fakeHandle: FleetControllerHandle = {
      update: (targets, enabled, currentId) => {
        updates.push({ targets, enabled, currentId })
      },
      retry: () => {
        retryCalls += 1
      },
      dispose: () => {
        disposeCalls += 1
      },
    }
    const clearedHandles: unknown[] = []
    const customClock = {
      now: () => 123,
      setTimer: (_fn: () => void, _ms: number) => ({}),
      clearTimer: (handle: unknown) => {
        clearedHandles.push(handle)
      },
    }
    const hook = createFleetIncrementHook({
      fetchBatch: asyncNoopFetchBatch,
      timings: { graceMs: 4321 },
      random: () => 0.25,
      clock: customClock,
      roundWatchdogMs: 777,
      createController: (opts: FleetTimelineControllerOptions): FleetControllerHandle => {
        captured.options = opts
        captured.push = opts.onChange
        return fakeHandle
      },
    })
    let latest: FleetIncrementState | null = null
    const t0: FleetSeriesTarget[] = [
      { id: 'a', updatedAt: 1 },
      { id: 'b', updatedAt: 2 },
    ]
    function Probe(props: { targets: readonly FleetSeriesTarget[]; enabled: boolean; currentId: string }): ReactElement {
      const s = hook(props.targets, props.enabled, props.currentId)
      latest = s
      return h('div')
    }

    const m = await mount(h(Probe, { targets: t0, enabled: true, currentId: 'a' }))
    const opt = captured.options
    assert.ok(opt !== undefined)
    assert.equal(opt.roundWatchdogMs, 777)
    assert.equal(opt.timings?.graceMs, 4321)
    assert.equal(opt.clock?.now(), 123)
    assert.equal(opt.random?.(), 0.25)
    assert.equal(customClock.clearTimer !== undefined, true)
    customClock.clearTimer('probe-handle')
    assert.deepEqual(clearedHandles, ['probe-handle'])

    const afterMountUpdates = updates.length
    await m.update(h(Probe, { targets: [t0[1], t0[0]], enabled: true, currentId: 'a' }))
    assert.equal(updates.length, afterMountUpdates)

    await m.update(h(Probe, { targets: [t0[1], t0[0]], enabled: false, currentId: 'a' }))
    assert.ok(updates.length > afterMountUpdates)
    await m.update(h(Probe, { targets: [t0[1], t0[0]], enabled: false, currentId: 'b' }))
    await m.update(h(Probe, { targets: [t0[1], t0[0]], enabled: false, currentId: 'b' }))
    await m.update(
      h(Probe, {
        targets: [
          { id: 'a', updatedAt: 9 },
          { id: 'b', updatedAt: 2 },
        ],
        enabled: false,
        currentId: 'b',
      }),
    )
    await m.update(h(Probe, { targets: [{ id: 'c', updatedAt: 9 }], enabled: true, currentId: 'c' }))

    const push = captured.push
    assert.ok(push !== undefined)
    const pair = { series: [{ time: 1, total: 5 }], spans: [{ start: 0, end: 5 }] }
    await act(async () => {
      push({ series: new Map([['c', pair.series]]), spans: new Map([['c', pair.spans]]), pending: false, failed: false, partial: { loaded: 1, total: 2 } })
    })
    const withPartial = latest as FleetIncrementState | null
    assert.ok(withPartial !== null)
    assert.deepEqual(withPartial.partial, { loaded: 1, total: 2 })
    await act(async () => {
      push({ series: new Map(), spans: new Map(), pending: false, failed: true, partial: undefined })
    })
    assert.equal((latest as FleetIncrementState | null)?.failed, true)

    const cur = latest as FleetIncrementState | null
    assert.ok(cur !== null)
    await act(async () => {
      cur.retry()
    })
    assert.equal(retryCalls, 1)
    await m.unmount()
    assert.equal(disposeCalls, 1)
  })

  test('createFleetIncrementHook with only fetchBatch uses default controller and converges in jsdom', async () => {
    let fetchCalls = 0
    const hook = createFleetIncrementHook({
      fetchBatch: async ids => {
        fetchCalls += 1
        const members = new Map(ids.map(id => [id, { series: [{ time: 1, total: 4 }], spans: [{ start: 0, end: 4 }] }]))
        return { members, missing: new Map<string, MissingInfo>() }
      },
    })
    let latest: FleetIncrementState | null = null
    const t: FleetSeriesTarget[] = [
      { id: 'x', updatedAt: 0 },
      { id: 'y', updatedAt: 0 },
    ]
    function Probe(props: { targets: readonly FleetSeriesTarget[] }): ReactElement {
      const s = hook(props.targets, true, 'x')
      latest = s
      return h('span')
    }
    const m = await mount(h(Probe, { targets: t }))
    await settle(50)
    const s0 = latest as FleetIncrementState | null
    assert.ok(s0 !== null)
    assert.equal(s0.series.size, 2)
    assert.equal(s0.failed, false)
    const fc = fetchCalls
    await m.update(h(Probe, { targets: [t[1], t[0]] }))
    await settle(50)
    assert.equal(fetchCalls, fc)
    await m.unmount()
  })
})

describe('useFleetIncrement scope masking across session switches', () => {
  test('never returns previous scope series on the first render for new targets and masks disabled state', async () => {
    let resolveB: (b: FleetSeriesBatch) => void = () => {
      throw new Error('resolver not assigned')
    }
    const promiseB = new Promise<FleetSeriesBatch>(res => {
      resolveB = res
    })
    const hook = createFleetIncrementHook({
      fetchBatch: async (ids: readonly string[]) => {
        if (ids.includes('a'))
          return {
            members: new Map([
              [
                'a',
                {
                  series: [
                    { time: 10, total: 110 },
                    { time: 20, total: 111 },
                  ],
                  spans: [],
                },
              ],
            ]),
            missing: new Map(),
          }
        return promiseB
      },
    })
    const renders: FleetIncrementState[] = []
    function Probe(props: { targets: readonly FleetSeriesTarget[]; enabled: boolean; currentId: string }): ReactElement {
      const s = hook(props.targets, props.enabled, props.currentId)
      renders.push(s)
      return h('div')
    }
    const m = await mount(h(Probe, { targets: [{ id: 'a', updatedAt: 1 }], enabled: true, currentId: 'a' }))
    try {
      await settle(60)
      assert.equal(renders.at(-1)?.series.get('a')?.[1]?.total, 111)
      const beforeSwitch = renders.length
      await m.update(h(Probe, { targets: [{ id: 'b', updatedAt: 1 }], enabled: true, currentId: 'b' }))
      const switchRenders = renders.slice(beforeSwitch)
      assert.ok(switchRenders.length >= 1)
      assert.equal(switchRenders[0].series.get('a'), undefined)
      assert.equal(switchRenders[0].series.size, 0)
      assert.equal(switchRenders[0].pending, true)
      assert.equal(switchRenders[0].failed, false)
      resolveB({
        members: new Map([
          [
            'b',
            {
              series: [
                { time: 30, total: 220 },
                { time: 40, total: 222 },
              ],
              spans: [],
            },
          ],
        ]),
        missing: new Map(),
      })
      await settle(60)
      assert.equal(renders.at(-1)?.series.get('b')?.[1]?.total, 222)
      assert.equal(renders.at(-1)?.series.get('a'), undefined)
      await m.update(h(Probe, { targets: [{ id: 'b', updatedAt: 1 }], enabled: false, currentId: 'b' }))
      assert.equal(renders.at(-1)?.series.size, 0)
      assert.equal(renders.at(-1)?.pending, false)
    } finally {
      resolveB({ members: new Map(), missing: new Map() })
      await m.unmount()
    }
  })
})
