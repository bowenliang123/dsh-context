// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h, Profiler, useCallback, useRef, useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, test, vi } from 'vitest'
import { makeOverviewPanel } from '../../../src/client/components/overviewPanel'
import { resetInvalidations } from '../../../src/client/invalidation'
import { shiftDayKey } from '../../../src/shared/days'
import { asClientCtx } from '../helpers/harness'
import { assertElementCount, assertElementExists, assertElementMissing, assertElementTexts, assertTextIncludesAll, click, flush, makeKit, mount, query, queryAll, settle, text } from '../helpers/kit'
import {
  COMPLETE_COVERAGE,
  TODAY,
  calendarDay,
  overviewBodies,
  panelSummaryRaw as summaryRaw,
  panelSummaryValue as summaryValueFor,
  pinCurrentSession,
  stubPanelRoutes as stubRoutes,
} from '../overview.fixtures'
import { makeCtx, openPanel, openPanelFake, settingsWith } from './overviewPanelHarness'

beforeEach(() => {
  pinCurrentSession('a')
})

afterEach(async () => {
  resetInvalidations()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  localStorage.clear()
  await new Promise(resolve => setTimeout(resolve, 1))
})

const progress = (covered: number, total: number): string => `Folding projections (${covered}/${total})…`

const STALLED = {
  complete: false,
  running: false,
  remaining: 0,
  failed: 2,
  total: 3,
  covered: 1,
  unsupported: 0,
  unreadable: 0,
  failedSessions: [{ id: 's1', reason: 'Invalid input: expected number' }],
}

describe('OverviewPanel coverage state', () => {
  test('an incomplete coverage shows progress and re-reads overview without posting backfill', async () => {
    vi.useFakeTimers()
    const incomplete = { complete: false, running: false, remaining: 2, failed: 0, total: 3, covered: 1, unsupported: 0, unreadable: 0 }
    const calls = stubRoutes({ summary: () => ({ revision: 's0', pricingReady: true, summary: summaryRaw({ coverage: incomplete }) }) })
    const { m } = await openPanelFake(makeCtx())
    assert.equal(calls.filter(c => c.route.endsWith('/overview')).length, 7, 'summary, days, page, projects, and three tallies fetched once')
    assert.ok(text(m.container).includes(progress(1, 3)), 'the partial projection set is annotated')
    assert.equal(calls.filter(c => c.route.endsWith('/backfill')).length, 0)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    assert.equal(calls.filter(c => c.route.endsWith('/backfill')).length, 0, 'the host owns continuation')
    assert.ok(calls.filter(c => c.route.endsWith('/overview')).length > 7, 'coverage progress schedules fresh overview reads')
    await m.unmount()
  })

  test('running, failed, and starting coverage never post the backfill route', async () => {
    vi.useFakeTimers()
    const running = { complete: false, running: true, remaining: 2, failed: 0, total: 3, covered: 1, unsupported: 0, unreadable: 0 }
    const runningCalls = stubRoutes({ summary: () => ({ revision: 's0', pricingReady: true, summary: summaryRaw({ coverage: running }) }) })
    const first = await openPanelFake(makeCtx())
    assert.ok(text(first.m.container).includes(progress(1, 3)))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    assert.equal(runningCalls.filter(c => c.route.endsWith('/backfill')).length, 0, 'a running pass is left alone')
    await first.m.unmount()

    const failed = { complete: false, running: false, remaining: 0, failed: 1, total: 3, covered: 2, unsupported: 0, unreadable: 0 }
    const failedCalls = stubRoutes({ summary: () => ({ revision: 's1', pricingReady: true, summary: summaryRaw({ coverage: failed }) }) })
    const second = await openPanelFake(makeCtx())
    assert.ok(text(second.m.container).includes('1 sessions failed to fold'), 'a failed pass is marked, not silent')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    assert.equal(failedCalls.filter(c => c.route.endsWith('/backfill')).length, 0, 'a failed pass is not retried forever')
    await second.m.unmount()

    const startingCalls = stubRoutes({
      summary: () => ({
        revision: 's2',
        pricingReady: true,
        summary: summaryRaw({ coverage: { complete: false, running: false, remaining: 0, failed: 0, total: 0, covered: 0, unsupported: 0, unreadable: 0 } }),
      }),
    })
    const third = await openPanelFake(makeCtx())
    assert.ok(text(third.m.container).includes('Folding projections…'), 'an unlisted pass reads as starting')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    assert.equal(startingCalls.filter(c => c.route.endsWith('/backfill')).length, 0, 'startup is host-owned even before the first corpus listing')
    await third.m.unmount()
  })

  test('a settled pass with unreadable sessions keeps their ids and reasons in the pill tooltip', async () => {
    vi.useFakeTimers()
    stubRoutes({
      summary: () => ({
        revision: 's0',
        pricingReady: true,
        summary: summaryRaw({
          coverage: {
            complete: true,
            remaining: 0,
            failed: 0,
            running: false,
            total: 3,
            covered: 2,
            unsupported: 0,
            unreadable: 1,
            unreadableSessions: [{ id: '31a305b6-session', reason: 'SessionPersistenceCorruptionError: stored log is corrupt' }],
          },
        }),
      }),
    })
    const { m } = await openPanelFake(makeCtx())
    assert.ok(text(m.container).includes('Unreadable sessions: 1'))
    const pill = m.container.querySelector('.lc-ov-folding')
    assert.ok(pill !== null, 'the unreadable pill is mounted')
    const title = pill.getAttribute('title') ?? ''
    assertTextIncludesAll(title, ['DeepSeek Harness refuses to read these session logs', '31a305b6-session', 'stored log is corrupt'], 'the tooltip names the refusal, the session, and its reason')
    await m.unmount()

    stubRoutes({
      summary: () => ({
        revision: 's1',
        pricingReady: true,
        summary: summaryRaw({
          coverage: {
            complete: false,
            remaining: 2,
            failed: 0,
            running: true,
            total: 3,
            covered: 1,
            unsupported: 0,
            unreadable: 1,
            unreadableSessions: [{ id: 'refused', reason: 'host refused the log' }],
          },
        }),
      }),
    })
    const running = await openPanelFake(makeCtx())
    assert.ok(text(running.m.container).includes(progress(1, 3)), 'a running pass still shows progress')
    const runningTitle = running.m.container.querySelector('.lc-ov-folding')?.getAttribute('title') ?? ''
    assert.ok(runningTitle.includes('refused'), 'the running tooltip carries the unreadable detail')
    await running.m.unmount()

    stubRoutes({
      summary: () => ({
        revision: 's2',
        pricingReady: true,
        summary: summaryRaw({ coverage: { complete: true, remaining: 0, failed: 0, running: false, total: 3, covered: 2, unsupported: 0, unreadable: 1 } }),
      }),
    })
    const bare = await openPanelFake(makeCtx())
    assert.ok(text(bare.m.container).includes('Unreadable sessions: 1'))
    assert.equal(
      bare.m.container.querySelector('.lc-ov-folding')?.getAttribute('title'),
      'DeepSeek Harness refuses to read these session logs, so folding skips them for now; a Harness update retries them automatically\nRetry folding',
    )
    await bare.m.unmount()
  })

  test('a stalled pill retries the pass on click and clears once coverage heals', async () => {
    vi.useFakeTimers()
    let stalled = true
    const calls = stubRoutes({ summary: () => ({ revision: stalled ? 's0' : 's1', pricingReady: true, summary: summaryRaw({ coverage: stalled ? STALLED : COMPLETE_COVERAGE }) }) })
    const { m } = await openPanelFake(makeCtx())
    const pill = m.container.querySelector('.lc-ov-folding')
    assert.ok(pill instanceof HTMLButtonElement, 'the stalled pill is a button')
    assert.ok(text(m.container).includes('2 sessions failed to fold'))
    assert.equal(pill.getAttribute('aria-label'), '2 sessions failed to fold, Retry folding')
    const title = pill.getAttribute('title') ?? ''
    assertTextIncludesAll(
      title,
      ['Retry folding', 's1 — Invalid input: expected number', 'Showing 1 of 2 reasons'],
      'the tooltip names the action, the failing session and reason, and how many reasons it hides',
    )
    stalled = false
    await click(pill)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    assert.equal(calls.filter(c => c.route.endsWith('/backfill')).length, 1, 'the click starts one fresh pass')
    assertElementMissing(m.container, '.lc-ov-folding', 'the healed coverage drops the pill')
    await m.unmount()
  })

  test('a posting retry disables its pill until the acknowledgement lands', async () => {
    vi.useFakeTimers()
    stubRoutes({ summary: () => ({ revision: 's0', pricingReady: true, summary: summaryRaw({ coverage: STALLED }) }) })
    const { m } = await openPanelFake(makeCtx())
    const pill = m.container.querySelector('.lc-ov-folding')
    assert.ok(pill instanceof HTMLButtonElement)
    let release: (() => void) | null = null
    vi.stubGlobal(
      'fetch',
      () =>
        new Promise(resolve => {
          release = () => {
            resolve({ ok: true, json: async () => ({ ok: true, coverage: STALLED }) })
          }
        }),
    )
    await click(pill)
    assert.equal(pill.disabled, true, 'the pill parks while the pass starts')
    assert.equal(pill.getAttribute('aria-busy'), 'true')
    await act(async () => {
      release?.()
    })
    await flush()
    assert.equal(pill.disabled, false, 'the acknowledgement re-enables it')
    await m.unmount()
  })

  test('a progressing coverage repaints the label in place', async () => {
    vi.useFakeTimers()
    let covered = 1
    stubRoutes({
      summary: () => ({
        revision: `s${covered}`,
        pricingReady: true,
        summary: summaryRaw({ coverage: { complete: false, running: true, remaining: 3 - covered, failed: 0, total: 3, covered, unsupported: 0, unreadable: 0 } }),
      }),
    })
    const { m } = await openPanelFake(makeCtx())
    assert.ok(text(m.container).includes(progress(1, 3)), 'the first progress tick renders')
    covered = 2
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    assert.ok(text(m.container).includes(progress(2, 3)), 'the label follows the host coverage')
    await m.unmount()
  })
})

function bodyOf(calls: ReturnType<typeof stubRoutes>, part: string): Record<string, unknown>[] {
  return overviewBodies(calls, part)
}

describe('OverviewPanel — progressive body', () => {
  test('the grid and the tallies wait behind the reserved slots until the lazy mount fires', async () => {
    class IdleObserver {
      observe(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('IntersectionObserver', IdleObserver)
    const calls = stubRoutes()
    const { m } = await openPanel(makeCtx())
    assertElementCount(m.container, '.lc-ov-tiles > .lc-deferred-skeleton', 4, 'the tile row reserves its four cards')
    assertElementCount(m.container, '.lc-ov-grid > .lc-ov-skel-card', 12, 'the session list reserves its card grid')
    assertElementExists(m.container, '.lc-ov-first .lc-stat-value', 'the KPI band is already live')
    assert.equal(bodyOf(calls, 'tally').length, 0, 'the tally parts wait for the tiles to mount')
    assert.equal(bodyOf(calls, 'page').length, 1, 'the list data is already on its way')
    await m.unmount()
  })
})

describe('OverviewPanel — session-store subscription', () => {
  test('session churn outside the current row never repaints the page', async () => {
    stubRoutes()
    pinCurrentSession('b')
    let snapshot: Record<string, unknown> = { byId: { a: { cwd: '/repo/a' }, b: {} }, ids: ['a', 'b'] }
    const listeners = new Set<() => void>()
    const subscribe = (fn: () => void): (() => void) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    }
    const getSnapshot = (): unknown => snapshot
    function useSeat<T>(select: (value: unknown) => T): T {
      const selectRef = useRef(select)
      selectRef.current = select
      const cache = useRef<{ has: boolean; value: T | undefined }>({ has: false, value: undefined })
      const getSelected = useCallback(() => {
        const next = selectRef.current(getSnapshot())
        if (!cache.current.has || !Object.is(cache.current.value, next)) cache.current = { has: true, value: next }
        return cache.current.value as T
      }, [])
      return useSyncExternalStore(subscribe, getSelected)
    }
    let commits = 0
    const Panel = makeOverviewPanel(asClientCtx(makeCtx()), makeKit(), settingsWith())
    const m = await mount(
      h(
        Profiler,
        {
          id: 'overview',
          onRender: () => {
            commits += 1
          },
        },
        h(Panel, { useSessions: useSeat }),
      ),
    )
    await flush()
    await settle(5)
    commits = 0
    for (let index = 0; index < 10; index++) {
      snapshot = { byId: { a: { cwd: '/repo/a', displayTitle: `churn ${index}` }, b: {} }, ids: ['a', 'b'], phase: `p${index}` }
      await act(async () => {
        for (const listener of [...listeners]) listener()
      })
    }
    assert.equal(commits, 0, 'rows updating around the current session do not repaint the page')
    pinCurrentSession('a')
    snapshot = { byId: { a: { cwd: '/repo/a' }, b: {} }, ids: ['a', 'b'] }
    await act(async () => {
      for (const listener of [...listeners]) listener()
    })
    assert.ok(commits >= 1, 'switching the current session repaints')
    await m.unmount()
  })
})

describe('OverviewPanel host day axis', () => {
  test('the day axis follows the host day key, not the browser date', async () => {
    const hostToday = shiftDayKey(TODAY, 1)
    assert.ok(hostToday !== null)
    const hostFrom = shiftDayKey(hostToday, -6)
    assert.ok(hostFrom !== null)
    const series = Array.from({ length: 7 }, (_, index) => {
      const from = shiftDayKey(hostFrom, index) ?? hostFrom
      return { from, to: from, tokens: from === hostToday ? 70 : 0, costUsd: null }
    })
    stubRoutes({
      summary: body => ({ ...summaryValueFor(body), summary: summaryRaw({ window: { start: 0, end: null, from: hostFrom, to: hostToday }, series }) }),
      days: () => ({
        revision: 'rev-host-day',
        pricingReady: true,
        today: hostToday,
        days: [
          { key: TODAY, tokens: 30, sessions: 1, costUsd: null },
          { key: hostToday, tokens: 40, sessions: 1, costUsd: null },
        ],
      }),
    })
    const { m } = await openPanel(makeCtx())
    await settle(5)
    const columns = queryAll(m.container, '.lc-ov-usage-col').map(el => (el.getAttribute('data-lc-tip') ?? '').split('\n')[0])
    assert.equal(columns[columns.length - 1], hostToday, 'the chart ends on the host day')
    const plotted = queryAll(m.container, '.lc-ov-usage-value').reduce((sum, el) => sum + Number(el.textContent), 0)
    assert.equal(plotted, 70, 'the host day bucket is plotted')
    assertElementTexts(m.container, '.lc-dp-half', [hostFrom, hostToday], 'the pill names the same host window the chart plots')
    assert.ok(
      queryAll<HTMLButtonElement>(m.container, 'button.lc-heat-cell').some(cell => cell.getAttribute('aria-label')?.startsWith(hostToday)),
      'the heatmap offers the host day',
    )
    await click(query(m.container, '.lc-dp-trigger'))
    const hostCell = calendarDay(hostToday)
    assert.ok(!hostCell.className.includes('lc-dp-future'), 'the picker lets the host day through')
    assert.ok(hostCell.className.includes('lc-dp-today'), 'the host day is the picker’s today')
    await m.unmount()
  })
})
