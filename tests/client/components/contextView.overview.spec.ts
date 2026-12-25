// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act, createElement as h, useState} from 'react'
import {describe, test, vi, afterEach} from 'vitest'
import {makeAgentHeads} from '../../../src/client/agentHeads'
import {makeContextView, browserCapOf} from '../../../src/client/components/contextView'
import {DICT_EN} from '../../../src/client/i18n'
import {createContextSettings} from '../../../src/client/settings'
import {type OverviewAutoSteps, type SurfaceNode} from '../../../src/shared/types'
import {TestClientCtx, TestLocale, asClientCtx} from '../helpers/harness'
import {
  blur,
  click,
  flush,
  focus,
  hover,
  mount,
  pinRect,
  query,
  queryAll,
  text,
  unhover,
  until,
  silenceWindowErrors,
  makeKit,
  assertElementCount,
  assertElementExists,
  assertElementHasClasses,
  assertElementMissing,
  assertElementTexts,
  assertTextIncludesAll,
  assertElementText,
} from '../helpers/kit'
import {restoreLayout, stubClientSizes} from '../helpers/layout'
import {pickValue} from './browserHarness'
import {buttonByText, makeView, mountRich, projectionsFor, settingsWith, T0, timeline, richTimeline} from './contextViewHarness'

type ObserverCallback = IntersectionObserverCallback

function stubIntersection(): {callbacks: ObserverCallback[]; disconnects: () => number} {
  const callbacks: ObserverCallback[] = []
  let disconnects = 0
  class FakeObserver {
    constructor(callback: ObserverCallback) {
      callbacks.push(callback)
    }
    observe = (): void => {}
    disconnect = (): void => {
      disconnects += 1
    }
  }
  vi.stubGlobal('IntersectionObserver', FakeObserver)
  return {callbacks, disconnects: () => disconnects}
}

describe('contextView.overview', () => {
  afterEach(() => {
    restoreLayout()
  })

  function stepsTimeline(n: number) {
    return timeline({
      model: 'deepseek-v4-flash',
      provider: 'deepseek',
      contextWindow: 128000,
      requests: Array.from({length: n}, (_, i) => ({
        seq: (i + 1) * 2,
        turn: Math.floor(i / 2) + 1,
        step: (i % 2) + 1,
        time: T0 + i * 1000,
        system: 100,
        tools: 200,
        user: 10,
        inject: 0,
        assistant: 20,
        tool: 0,
        total: 330,
      })),
    })
  }

  function viewWith(value: OverviewAutoSteps, sessionId: string, steps: number) {
    const View = makeView(new TestClientCtx(), settingsWith({overviewAutoSteps: value}))
    return {View, props: {sessionId, useProjection: projectionsFor(stepsTimeline(steps))}}
  }

  describe('ContextView — overview face', () => {
    test('the Overview chip rides right of Duration and clears DNA/Adaptive on activation', async () => {
      const m = await mountRich('sv-overview-chip')
      const mods = buttonByText(m.container, DICT_EN['timeline.dna']).parentElement as HTMLElement
      const last = (mods.lastElementChild as HTMLElement).textContent
      assert.equal(last, DICT_EN['timeline.overview'], "Overview is the mods group's last chip")

      const overview = () => buttonByText(m.container, DICT_EN['timeline.overview'])
      const dna = () => buttonByText(m.container, DICT_EN['timeline.dna'])
      const adaptive = () => buttonByText(m.container, DICT_EN['timeline.adaptive'])
      await click(dna())
      assert.ok(dna().className.includes('lc-gran-on'))
      await click(overview())
      assert.ok(overview().className.includes('lc-gran-on'))
      assert.equal(dna().className.includes('lc-gran-on'), false)
      await click(dna())
      assert.equal(overview().className.includes('lc-gran-on'), false)
      assert.ok(dna().className.includes('lc-gran-on'))
      await click(adaptive())
      assert.ok(dna().className.includes('lc-gran-on'))
      assert.ok(adaptive().className.includes('lc-gran-on'))
      await click(overview())
      assert.equal(dna().className.includes('lc-gran-on'), false)
      assert.equal(adaptive().className.includes('lc-gran-on'), false)
      assert.ok(overview().className.includes('lc-gran-on'))
      await click(overview())
      assertElementCount(m.container, '.lc-bar', 3)
      await m.unmount()
    })

    test('the overview face swaps the bars for a full-width ribbon with the same detail flow', async () => {
      stubClientSizes({'lc-chart-scroll': {width: 400}})
      const m = await mountRich('sv-overview-ribbon')
      await click(buttonByText(m.container, DICT_EN['timeline.overview']))
      assertElementCount(m.container, '.lc-bar', 0)
      assert.match(query(m.container, '.lc-chart-scroll').className, /lc-chart-fit/)
      const svg = query(m.container, '.lc-fit-svg')
      assert.equal(svg.getAttribute('viewBox'), '0 0 2 112')
      assertElementText(m.container, '.lc-axis-top', '420')
      assertElementTexts(m.container, '.lc-timeline-flag-label', ['2', '3'])
      assertElementTexts(m.container, '.lc-turn-label', ['1', '0'])

      await click(query(m.container, '.lc-turn'))
      assert.ok(buttonByText(m.container, DICT_EN['gran.turn']).className.includes('lc-gran-on'))
      assert.match(query(m.container, '.lc-fit-cursor').className, /lc-fit-pin/)
      assert.ok(text(m.container).includes(DICT_EN['detail.turn'].replace('{t}', '1').replace('{n}', '2')))
      await m.unmount()
    })

    test('clicking a ribbon band opens that category in the browser and focuses the chart on it', async () => {
      const m = await mountRich('sv-overview-band-open')
      await click(buttonByText(m.container, DICT_EN['timeline.overview']))
      const surface = query(m.container, '.lc-chart')
      pinRect(surface, 400, 148)
      await act(async () => {
        surface.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, clientX: 200, clientY: 78}))
      })
      await flush()
      const open = queryAll(m.container, '.lc-br-cat-row.lc-br-cat-open')
      assert.equal(open.length, 1)
      assert.ok(text(open[0]).includes(DICT_EN['cat.tools']), 'the tools category opens')
      const polys = queryAll(m.container, '.lc-fit-svg polygon')
      assert.equal(polys.length, 1)
      assert.equal(polys[0].getAttribute('data-cat'), 'tools')
      assert.equal(query(m.container, '.lc-fit-pin').style.left, '50%')
      assert.equal(pickValue(m), '4')
      await m.unmount()
    })

    test('the configured step count mounts on the ribbon face; crossing it switches once, and a manual toggle-off sticks', async () => {
      const atThreshold = viewWith('100', 'sv-overview-auto', 100)
      const direct = await mount(h(atThreshold.View, atThreshold.props))
      assertElementCount(direct.container, '.lc-bar', 0)
      assertElementExists(direct.container, '.lc-fit-svg')
      assert.ok(buttonByText(direct.container, DICT_EN['timeline.overview']).className.includes('lc-gran-on'))
      await direct.unmount()

      const {View, props} = viewWith('100', 'sv-overview-auto-grow', 99)
      const m = await mount(h(View, props))
      assertElementCount(m.container, '.lc-bar', 99)
      await click(buttonByText(m.container, DICT_EN['timeline.dna']))
      await m.update(h(View, {...props, useProjection: projectionsFor(stepsTimeline(100))}))
      assertElementCount(m.container, '.lc-bar', 0)
      assert.ok(buttonByText(m.container, DICT_EN['timeline.overview']).className.includes('lc-gran-on'))
      assert.equal(buttonByText(m.container, DICT_EN['timeline.dna']).className.includes('lc-gran-on'), false)
      await click(buttonByText(m.container, DICT_EN['timeline.overview']))
      assertElementCount(m.container, '.lc-bar', 100)
      await m.update(h(View, {...props, useProjection: projectionsFor(stepsTimeline(101))}))
      assertElementCount(m.container, '.lc-bar', 101)
      await m.unmount()
    })

    test('a higher threshold or the off choice keeps the bars', async () => {
      for (const [choice, steps] of [
        ['300', 100],
        ['off', 300],
      ] as const) {
        const {View, props} = viewWith(choice, `sv-overview-auto-${choice}`, steps)
        const m = await mount(h(View, props))
        assertElementExists(m.container, '.lc-bar', `${choice} leaves the bars face on`)
        assert.equal(query(m.container, '.lc-chart-scroll').className.includes('lc-chart-fit'), false)
        await m.unmount()
      }
    })

    test('a manual toggle-off survives a session round trip out of an auto-opened session', async () => {
      const {View, props} = viewWith('100', 'sv-overview-auto-sticky', 100)
      const m = await mount(h(View, props))
      await click(buttonByText(m.container, DICT_EN['timeline.overview']))
      assertElementCount(m.container, '.lc-bar', 100)
      await m.update(h(View, {...props, sessionId: 'sv-overview-auto-other', useProjection: projectionsFor(stepsTimeline(3))}))
      assertElementExists(m.container, '.lc-bar')
      await m.update(h(View, props))
      assertElementCount(m.container, '.lc-bar', 100)
      await m.unmount()
    })
  })
})

describe('contextView.projectionGuards', () => {
  describe('ContextView — projection guards', () => {
    test('loading screen while useProjection is absent, empty, or the session id is missing; a served projection renders without one', async () => {
      vi.stubGlobal('fetch', () => new Promise(() => {}))
      const View = makeView(new TestClientCtx())

      for (const props of [{sessionId: 'sv-none'}, {sessionId: '', useProjection: () => {}}, {useProjection: () => {}}]) {
        const m = await mount(h(View, props))
        assertElementCount(m.container, '.lc-empty', 0, 'no text mask covers the cold layout')
        assertElementCount(m.container, '.lc-deferred-skeleton', 0)
        assert.ok(queryAll(m.container, '.lc-loading-lane').length >= 2, 'the event and file lanes reserve their rows')
        assert.ok(query(m.container, '.lc-cols-main').children.length >= 2)
        for (const key of ['overview.title', 'stats.title', 'tokens.title', 'timing.title', 'timeline.title', 'browser.title', 'events.title', 'files.title'] as const)
          assert.ok(text(m.container).includes(DICT_EN[key]), `the ${key} card keeps its frame`)
        await m.unmount()
      }

      const sidebar = await mount(h(View, {host: 'sidebar'}))
      try {
        assert.ok(!text(sidebar.container).includes(DICT_EN['stats.title']), 'the sidebar keeps its head-row omission')
        assert.ok(text(sidebar.container).includes(DICT_EN['tokens.title']))
        assert.ok(queryAll(sidebar.container, '.lc-loading-lane').length >= 2)
      } finally {
        await sidebar.unmount()
      }

      const m = await mount(h(View, {useProjection: projectionsFor(timeline())}))
      assertTextIncludesAll(text(m.container), [DICT_EN['overview.title'], DICT_EN.footer], 'the served projection keeps the tab frame and its footer')
      await m.unmount()
    })

    test('a cold read that settles without data surfaces the retryable failure, not a stall', async () => {
      vi.stubGlobal('fetch', () => Promise.resolve({ok: false, status: 500, json: async () => null} as Response))
      const View = makeView(new TestClientCtx())
      const m = await mount(h(View, {sessionId: 'sv-cold-fail', useProjection: () => {}}))
      await until(() => text(m.container).includes(DICT_EN['detail.loadFailed']), 'the failure note never surfaced')
      assertElementCount(m.container, '.lc-loading-lane, .lc-skel-plot', 0, 'the failure notes replace the placeholders')
      await act(async () => {
        buttonByText(m.container, DICT_EN['detail.loadFailed']).click()
      })
      await m.unmount()
    })

    test('a corrupt timeline is sanitized and the whole tab still renders empty-section states', async () => {
      const View = makeView(new TestClientCtx())
      const m = await mount(h(View, {sessionId: 'sv-garbage', useProjection: projectionsFor(timeline(), {})}))
      assert.ok(text(m.container).includes(DICT_EN['overview.title']))
      assert.ok(text(m.container).includes(DICT_EN['stats.title']))
      assert.ok(text(m.container).includes(DICT_EN['timeline.empty']))
      assert.ok(text(m.container).includes(DICT_EN['events.empty']))
      assert.ok(text(m.container).includes(DICT_EN['files.empty']))
      assert.ok(text(m.container).includes(DICT_EN['footer']))
      assert.ok(m.container.querySelector('.lc-br-cats') !== null)
      const comp = queryAll(m.container, '.lc-card').find(c => text(c).includes(DICT_EN['overview.title']))
      assert.ok(comp?.querySelector('.lc-card-sub') === null)
      await m.unmount()
    })

    test('companion projections feed the headline, stats, and browser headers', async () => {
      const View = makeView(new TestClientCtx())
      const m = await mount(
        h(View, {
          sessionId: 'sv-proj',
          useProjection: projectionsFor(timeline({model: 'm-only'}), {
            contextPressure: {projectedTokens: 100, contextWindow: 128000},
            tokenUsage: {uncachedInputTokens: 100, outputTokens: 50, cacheReadTokens: 200, cacheWriteTokens: 0},
            contextBreakdown: {systemTokens: 100, toolsTokens: 200, messageTokens: 900},
            contextHeaders: {headers: [{seq: 1, time: T0, system: 'SYS', tools: [{name: 'bash', tokens: 12}]}]},
          }),
        }),
      )
      assert.ok(text(m.container).includes(DICT_EN['overview.used']))
      const tokensCard = queryAll(m.container, '.lc-head > .lc-col-donut')[0]
      assertElementText(tokensCard, '.lc-donut-center b', '350')
      assertElementText(tokensCard, '.lc-card-rate', 'Cache Hit 66.66%')
      assert.ok(text(m.container).includes('m-only'))
      await m.unmount()
    })
  })

  describe('ContextView — the sidebar host', () => {
    test('the panel drops the context-stats and plugin-info head cards, keeping the two donut cards', async () => {
      const View = makeView(new TestClientCtx())
      const projections = projectionsFor(richTimeline())

      const tab = await mount(h(View, {useProjection: projections}))
      assertElementCount(tab.container, '.lc-stats', 1, 'the tab keeps the context stats')
      assertElementCount(tab.container, '.lc-pi-grid', 1, 'the tab keeps the plugin info')
      assertElementCount(tab.container, '.lc-recom', 1, 'the tab keeps the recom card')
      await tab.unmount()

      const panel = await mount(h(View, {host: 'sidebar', useProjection: projections}))
      assertElementCount(panel.container, '.lc-stats', 0, 'the panel drops the context stats')
      assertElementCount(panel.container, '.lc-pi-grid', 0, 'the panel drops the plugin info')
      assertElementCount(panel.container, '.lc-recom', 0, 'the panel drops the recom card')
      assertElementCount(panel.container, '.lc-head > .lc-card', 2, 'the head row keeps its two donut cards')
      assertElementCount(panel.container, '.lc-head > .lc-col-donut', 2, 'token usage and timing')
      await panel.unmount()
    })
  })

  describe('ContextView — baseline gate', () => {
    test('a gated host renders the zeroed cards under the upgrade modal', async () => {
      const View = makeView(new TestClientCtx())
      const m = await mount(h(View, {sessionId: 'sv-gated', useProjection: projectionsFor(timeline({unsupported: {current: '0.1.1-rc.2', minimum: '0.2.0-rc.2'}}))}))
      assert.ok(m.container.querySelector('.lc-modal-backdrop') !== null)
      const card = query(m.container, '.lc-gate-card')
      assertTextIncludesAll(text(card), [DICT_EN['gate.title'], 'v0.1.1-rc.2', 'v0.2.0-rc.2'], 'the gate card names the baseline and both versions')
      assertTextIncludesAll(text(m.container), [DICT_EN['overview.title'], DICT_EN['timeline.empty'], DICT_EN['events.empty']], 'the gated tab still paints its empty sections')
      await click(buttonByText(m.container, DICT_EN['gate.ok']))
      assertElementMissing(m.container, '.lc-modal-backdrop')
      assert.ok(text(m.container).includes(DICT_EN['stats.title']))
      await m.unmount()

      const junk = await mount(h(View, {sessionId: 'sv-gate-junk', useProjection: projectionsFor(timeline({unsupported: {current: 7}}))}))
      assertElementMissing(junk.container, '.lc-modal-backdrop')
      assert.ok(text(junk.container).includes(DICT_EN['overview.title']))
      await junk.unmount()
    })
  })
})

describe('contextView.agentNetwork', () => {
  function selfOnly() {
    const snapshot = {byId: {'sv-self': {displayTitle: 'Main Agent', running: false, blank: false, updatedAt: 1}}}
    return {list: {getSnapshot: (): unknown => snapshot, subscribe: (): (() => void) => () => {}}}
  }

  const TIMING = {wallMs: 387_000, ttftMs: 0, genMs: 0, calls: 0, toolsMs: 0, toolCalls: 0, tools: {}}

  describe("ContextView — the agent network card's own session", () => {
    test("the panel's active time and step count fill the current card's footer, or just the steps without timing", async () => {
      const View = makeView(new TestClientCtx({services: {sessions: selfOnly()}}))
      const m = await mount(h(View, {sessionId: 'sv-self', host: 'sidebar', useProjection: projectionsFor(richTimeline({timing: TIMING}))}))
      const self = query(m.container, '.lc-agent-card.lc-agent-self')
      assert.equal(text(self).includes('Main Agent'), true)
      assertElementText(self, '.lc-agent-meta-text', '6m27s · 3 steps')
      await m.unmount()

      const m2 = await mount(h(View, {sessionId: 'sv-self', host: 'sidebar', useProjection: projectionsFor(richTimeline())}))
      assertElementText(m2.container, '.lc-agent-self .lc-agent-meta-text', '3 steps')
      await m2.unmount()
    })

    test('the center Context tab hands the card to the Fleet tab; only the sidebar host keeps it inline', async () => {
      const View = makeView(new TestClientCtx({services: {sessions: selfOnly()}}))
      const m = await mount(h(View, {sessionId: 'sv-self', useProjection: projectionsFor(richTimeline({timing: TIMING}))}))

      assertElementCount(m.container, '.lc-agents', 0, 'no agent network on the Context tab')
      await m.unmount()
    })

    test("the stats board's Fleet section opens the Fleet tab, else the panel that keeps the card", async () => {
      const bar = document.createElement('div')
      const tab = (label: string): HTMLButtonElement => {
        const b = document.createElement('button')
        b.setAttribute('role', 'tab')
        b.setAttribute('aria-selected', 'false')
        b.textContent = label
        bar.appendChild(b)
        return b
      }
      const fleet = tab('Fleet')
      let fleetClicks = 0
      fleet.addEventListener('click', () => {
        fleetClicks++
      })
      document.body.appendChild(bar)
      try {
        const View = makeView(new TestClientCtx({services: {sessions: selfOnly()}}))
        const m = await mount(h(View, {sessionId: 'sv-self', useProjection: projectionsFor(richTimeline())}))
        await click(query(m.container, '.lc-ledger-team-head'))
        assert.equal(fleetClicks, 1, 'the served Fleet tab is activated')
        await m.unmount()
        fleet.remove()
      } finally {
        bar.remove()
      }
    })

    test('a hidden Fleet tab falls back to the right Sidebar panel, and to nothing when that is gone too', async () => {
      const opened: string[] = []
      const sidebar = {
        openTab: (kind: string): void => {
          opened.push(kind)
        },
      }
      const View = makeView(new TestClientCtx({services: {sessions: selfOnly(), sidebarRight: sidebar}}))
      const m = await mount(h(View, {sessionId: 'sv-self', useProjection: projectionsFor(richTimeline())}))
      await click(query(m.container, '.lc-ledger-team-head'))
      assert.deepEqual(opened, ['dsh-context'], 'the sidebar panel whose Context tab holds the card')
      await m.unmount()

      const bare = makeView(new TestClientCtx({services: {sessions: selfOnly()}}))
      const m2 = await mount(h(bare, {sessionId: 'sv-self', useProjection: projectionsFor(richTimeline())}))
      await click(query(m2.container, '.lc-ledger-team-head'))
      await m2.unmount()

      const settings = createContextSettings()
      settings.set('defaultPlacement', 'tab')
      settings.set('fleetTab', 'hide')
      const plainView = makeView(new TestClientCtx({services: {sessions: selfOnly()}}), settings)
      const plain = await mount(h(plainView, {sessionId: 'sv-self', useProjection: projectionsFor(richTimeline())}))
      const cell = query(plain.container, '.lc-ledger-team-head')
      assert.equal(cell.getAttribute('role'), null)
      assert.equal(cell.getAttribute('tabindex'), null)
      await plain.unmount()
    })
  })
})

describe('contextView.settings', () => {
  describe('ContextView — locale and settings', () => {
    const costed = timeline({cost: {'deepseek-official': {'deepseek-v4-flash': {peak: {uncached: 1000000, output: 500000, cacheRead: 0, cacheWrite: 0}}}}, costRead: {usd: 0.45, ready: true}})

    test('cost prices in USD by default (no locale service), CNY under zh', async () => {
      const cases = [
        ['sv-usd', new TestClientCtx(), '$', '¥'],
        ['sv-cny', new TestClientCtx({services: {locale: new TestLocale('zh')}}), '¥', '$'],
        ['sv-bare', new TestClientCtx({services: {locale: {}}}), '$', '¥'],
      ] as const
      for (const [sessionId, ctx, shown, hidden] of cases) {
        const m = await mount(h(makeView(ctx), {sessionId, useProjection: projectionsFor(costed)}))
        await flush()
        assert.ok(text(m.container).includes(shown) && !text(m.container).includes(hidden), `${sessionId}: ${shown}, never ${hidden}`)
        await m.unmount()
      }
    })

    test('mount-time granularity/timeline/metric/file-sort defaults come from the bound settings scope', async () => {
      const settings = settingsWith({defaultGranularity: 'turn', defaultTimelineMode: 'delta', defaultTimelineMetric: 'tps', defaultFileSort: 'path'})
      const View = makeView(new TestClientCtx(), settings)
      const m = await mount(
        h(View, {
          sessionId: 'sv-settings',
          useProjection: projectionsFor(
            richTimeline({
              nodes: [
                ...richTimeline().nodes,
                {seq: 7, cat: 'tool', tokens: 30, tool: 'read', text: 'z', time: T0 + 6000},
                {seq: 8, cat: 'tool', tokens: 30, tool: 'read', text: 'a', time: T0 + 7000},
                {seq: 9, cat: 'tool', tokens: 30, tool: 'read', text: 'z', time: T0 + 8000},
              ],
            }),
          ),
          useChat: sel =>
            sel({
              legacy: {
                nodes: [
                  {kind: 'tool', seq: 7, call: {name: 'read', argsRaw: JSON.stringify({file_path: '/z.ts'})}},
                  {kind: 'tool', seq: 8, call: {name: 'read', argsRaw: JSON.stringify({file_path: '/a.ts'})}},
                  {kind: 'tool', seq: 9, call: {name: 'read', argsRaw: JSON.stringify({file_path: '/z.ts'})}},
                ],
              },
            }),
        }),
      )
      assert.ok(buttonByText(m.container, DICT_EN['gran.turn']).className.includes('lc-gran-on'))
      assert.ok(buttonByText(m.container, DICT_EN['gran.delta']).className.includes('lc-gran-on'))
      assert.ok(buttonByText(m.container, DICT_EN['timeline.adaptive']).className.includes('lc-gran-on'), 'Adaptive follows the Delta default')
      assert.equal(query(m.container, '.lc-timeline-metric .lc-br-pick').dataset.value, 'tps', 'the metric picker rides the configured default')
      assertElementCount(m.container, '.lc-bar', 2)
      assert.deepEqual(
        queryAll(m.container, '.lc-fa-row').map(r => r.title),
        ['/a.ts', '/z.ts'],
      )
      await m.unmount()
    })
  })

  describe('ContextView — error boundary', () => {
    test('a render failure degrades to the error card and Retry recovers', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const silenceErrors = silenceWindowErrors()
      try {
        const real = createContextSettings()
        let fail = true
        const flaky = {
          ...real,
          defaultGranularity: (): 'step' | 'turn' => {
            if (fail) throw new Error('boom-settings')
            return real.defaultGranularity()
          },
        }
        const View = makeView(new TestClientCtx(), flaky)
        const m = await mount(h(View, {sessionId: 'sv-err', useProjection: projectionsFor(richTimeline())}))
        assertTextIncludesAll(text(m.container), [DICT_EN.error, 'boom-settings'], 'the error card carries the settings failure')

        fail = false
        await click(query(m.container, '.lc-error-retry'))
        assert.ok(text(m.container).includes(DICT_EN['overview.title']) && !text(m.container).includes(DICT_EN.error), 'the retry rebuilds the tab and drops the error card')
        await m.unmount()
      } finally {
        silenceErrors()
      }
    })
  })
})

describe('contextView.sidebarGate', () => {
  const kit = makeKit()

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  describe('ContextView — the right Sidebar gate', () => {
    test('a collapsed or inactive sidebar tab mounts no body; expanding it paints the same view', async () => {
      const ctx = new TestClientCtx()
      const View = makeContextView(asClientCtx(ctx), kit, createContextSettings(), makeAgentHeads())
      let expanded = false
      function useTabInfo(): {sidebar: {expanded: boolean}; tab: {visible: boolean}} {
        return {sidebar: {expanded}, tab: {visible: expanded}}
      }
      const props = {sessionId: 's-gate', host: 'sidebar' as const, useProjection: projectionsFor(richTimeline()), useTabInfo}
      const m = await mount(h(View, props))
      assertElementCount(m.container, '.lc-card', 0, 'nothing heavy renders while collapsed')
      assert.equal(m.container.childElementCount, 1, 'the stable root stays')
      expanded = true
      await m.update(h(View, props))
      assertElementExists(m.container, '.lc-card')
      assert.ok(text(m.container).includes(DICT_EN['tokens.title']))
      await m.unmount()
      ctx.dispose()
    })

    test('a floating pane stays mounted even while the sidebar track is collapsed', async () => {
      const ctx = new TestClientCtx()
      const View = makeContextView(asClientCtx(ctx), kit, createContextSettings(), makeAgentHeads())
      const props = {sessionId: 's-float', host: 'sidebar' as const, useProjection: projectionsFor(richTimeline()), useTabInfo: () => ({sidebar: {expanded: false}, tab: {visible: true}})}
      const m = await mount(h(View, props))
      assertElementExists(m.container, '.lc-card', 'the float is on screen; visibility wins over the track')
      await m.unmount()
      ctx.dispose()
    })

    test('without the host hook the body keeps the IntersectionObserver fallback', async () => {
      const observer = stubIntersection()
      const ctx = new TestClientCtx()
      const View = makeContextView(asClientCtx(ctx), kit, createContextSettings(), makeAgentHeads())
      const m = await mount(h(View, {sessionId: 's-gate2', host: 'sidebar', useProjection: projectionsFor(richTimeline())}))
      assertElementExists(m.container, '.lc-card')
      await act(async () => {
        observer.callbacks[0]([{isIntersecting: false} as IntersectionObserverEntry], {} as IntersectionObserver)
      })
      assertElementMissing(m.container, '.lc-card')
      await act(async () => {
        observer.callbacks[0]([{isIntersecting: true} as IntersectionObserverEntry], {} as IntersectionObserver)
      })
      assertElementExists(m.container, '.lc-card')
      await m.unmount()
      assert.ok(observer.disconnects() >= 1)
      ctx.dispose()
    })

    test('a tab-info seat that appears or disappears after mount keeps the gate rendering without shifting its hooks', async () => {
      const ctx = new TestClientCtx()
      const View = makeContextView(asClientCtx(ctx), kit, createContextSettings(), makeAgentHeads())
      const props = {sessionId: 's-flip', host: 'sidebar' as const, useProjection: projectionsFor(richTimeline())}
      const m = await mount(h(View, props))
      assertElementExists(m.container, '.lc-card')
      function useTabInfo(): {tab: {visible: boolean}} {
        const [visible] = useState(true)
        return {tab: {visible}}
      }
      const seated = {...props, useTabInfo}
      await m.update(h(View, seated))
      assertElementExists(m.container, '.lc-card')
      await m.update(h(View, props))
      assertElementExists(m.container, '.lc-card')
      await m.unmount()
      ctx.dispose()
    })
  })
})

describe('contextViewBrowserCap', () => {
  describe("browserCapOf — the Context browser column's height ceiling", () => {
    test('the card span rounded UP, and no usable measurement leaves the column uncapped', () => {
      assert.equal(
        browserCapOf([
          {top: 100, bottom: 280.4},
          {top: 287.4, bottom: 609},
        ]),
        509,
      )
      assert.equal(
        browserCapOf([
          {top: 100, bottom: 280.4},
          {top: 287.4, bottom: 609.4},
        ]),
        510,
      )
      assert.equal(browserCapOf([]), null, 'the loading frame measures nothing')
      assert.equal(browserCapOf([{top: 0, bottom: 0}]), null, 'a degenerate span')
      assert.equal(browserCapOf([{top: 10, bottom: 5}]), null)
      assert.equal(browserCapOf([{top: Number.NaN, bottom: 10}]), null, 'a layout-less stub never yields NaN')
      assert.equal(browserCapOf([{top: 0, bottom: undefined as unknown as number}]), null)
    })
  })
})

describe('contextViewLazyDna', () => {
  const kit = makeKit()

  function makeViewNoAutoOverview() {
    return makeView(new TestClientCtx(), settingsWith({overviewAutoSteps: 'off'}))
  }

  function bigTimeline() {
    const requests = Array.from({length: 600}, (_, i) => ({
      time: T0 + i * 1_000,
      seq: i + 1,
      turn: 1 + Math.floor(i / 100),
      step: i % 100,
      system: 10,
      tools: 20,
      user: 5,
      inject: 0,
      assistant: 15,
      tool: 5,
      total: 55,
      activeMs: 1_000 + i,
    }))
    const nodes: SurfaceNode[] = Array.from({length: 200}, (_, i) => ({seq: i + 1, cat: 'assistant', tokens: 10, text: `reply ${i}`}))
    return timeline({requests, nodes})
  }

  function mountBig(sessionId: string) {
    const View = makeViewNoAutoOverview()
    return mount(h(View, {sessionId, useProjection: projectionsFor(bigTimeline()), useChat: selector => selector({legacy: {nodes: []}})}))
  }

  describe('ContextView lazy DNA bands', () => {
    test('a long log assembles DNA bands only for the rendered window, in total and delta mode', async () => {
      const m = await mountBig('sv-lazy-dna')
      try {
        await act(async () => {
          buttonByText(m.container, kit.t('timeline.dna')).click()
        })
        await flush()
        const dnaBars = queryAll(m.container, '.lc-bar-dna')
        assert.ok(dnaBars.length > 0, 'DNA bars render from the lazy accessor')
        assert.ok(dnaBars.length < 600, `only the window is assembled (${dnaBars.length})`)
        assertElementCount(m.container, '.lc-cat-seg', 0)

        await act(async () => {
          buttonByText(m.container, kit.t('gran.delta')).click()
        })
        await flush()
        const deltaBars = queryAll(m.container, '.lc-bar-dna')
        assert.ok(deltaBars.length > 0)
        assert.ok(deltaBars.length < 600, `only the window paints a band (${deltaBars.length})`)
      } finally {
        await m.unmount()
      }
    })
  })
})

describe('contextViewLazyMount', () => {
  describe('ContextView below-fold lazy mount', () => {
    afterEach(() => {
      vi.unstubAllGlobals()
    })

    test('keeps the skeletons until the rows near the viewport, then mounts every card', async () => {
      const observer = stubIntersection()
      const idle: (() => void)[] = []
      vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
        idle.push(callback)
        return 1
      })
      vi.stubGlobal('cancelIdleCallback', () => {})
      const View = makeView(new TestClientCtx())
      const m = await mount(
        h(View, {
          sessionId: 'sv-lazy',
          useProjection: projectionsFor(
            timeline({events: [{seq: 1, time: 1, kind: 'inject', tokens: 1}], fileOps: [{seq: 2, path: '/src/a.ts', kind: 'read', tool: 'read', err: false, added: 0, removed: 0}]}),
          ),
          useChat: selector => selector({legacy: {nodes: []}}),
        }),
      )
      try {
        assertElementCount(m.container, '.lc-loading-lane', 3, 'the three cards reserve their bodies')
        assertElementCount(m.container, '.lc-events', 0)
        assertElementCount(m.container, '.lc-fa-list', 0)
        await act(async () => {
          for (const callback of observer.callbacks) callback([{isIntersecting: true} as IntersectionObserverEntry], {} as IntersectionObserver)
        })
        assert.equal(idle.length, 3)
        await act(async () => {
          for (const run of idle) run()
        })
        await flush()
        assertElementCount(m.container, '.lc-loading-lane', 0)
        assertElementCount(m.container, '.lc-events', 1)
        assertElementCount(m.container, '.lc-fa-list', 1)
        assertElementCount(m.container, '.lc-cmd-card', 1)

        await m.unmount()
        const second = await mount(
          h(View, {
            sessionId: 'sv-lazy-jump',
            useProjection: projectionsFor(timeline({fileOps: [{seq: 2, path: '/src/a.ts', kind: 'read', tool: 'read', err: false, added: 0, removed: 0}]})),
            useChat: selector => selector({legacy: {nodes: []}}),
          }),
        )
        const pill = queryAll(second.container, '.lc-ledger-in-chips .lc-ledger-chip').find(el => text(el).startsWith(DICT_EN['files.kind.read']))
        assert.ok(pill !== undefined)
        assertElementCount(second.container, '.lc-fa-list', 0, 'the card body waits for the mount')
        await click(pill)
        await flush()
        assertElementCount(second.container, '.lc-fa-list', 1, 'the jump mounts the lazy card')
        await second.unmount()
      } finally {
        await m.unmount()
      }
    })
  })
})

describe('ContextView — Token strip window continuity', () => {
  test('waits for a complete window, keeps the strip through head lag, and drops it on session change', async () => {
    const View = makeView(new TestClientCtx())
    const usage = {uncachedInputTokens: 300, outputTokens: 50, cacheReadTokens: 100, cacheWriteTokens: 0}
    const counts = richTimeline().counts
    assert.ok(counts !== undefined)
    const full = richTimeline({droppedNodes: 0})
    const lagged = richTimeline({droppedNodes: 0, counts: {...counts, steps: counts.steps + 1}})
    const incomplete = richTimeline()
    const laterUsage = {uncachedInputTokens: 300, outputTokens: 150, cacheReadTokens: 100, cacheWriteTokens: 0}
    const props = (sessionId: string, data: ReturnType<typeof richTimeline>, usageNow = usage) => ({sessionId, useProjection: projectionsFor(data, {tokenUsage: usageNow})})
    const m = await mount(h(View, props('sv-token', incomplete)))
    assertElementCount(m.container, '.lc-tstrip', 0, 'an incomplete node window paints no token strip')
    await m.update(h(View, props('sv-token', full)))
    assertElementCount(m.container, '.lc-tstrip', 1, 'the complete window paints the token strip')
    const segs = queryAll(m.container, '.lc-tstrip-seg').length
    assert.ok(segs > 0)
    await m.update(h(View, props('sv-token', lagged)))
    assertElementCount(m.container, '.lc-tstrip', 1, 'the strip stays while the live head leads the detail window')
    assert.equal(queryAll(m.container, '.lc-tstrip-seg').length, segs)
    const tokenCard = (): HTMLElement => queryAll(m.container, '.lc-head > .lc-col-donut')[0]
    await m.update(h(View, props('sv-token', lagged, laterUsage)))
    assertElementText(tokenCard(), '.lc-donut-center b', '450', 'the lagging card keeps the last complete token snapshot')
    await m.update(h(View, props('sv-token', full, laterUsage)))
    assertElementText(tokenCard(), '.lc-donut-center b', '550', 'the next complete window takes the live totals')
    await m.update(h(View, props('sv-token-other', incomplete)))
    assertElementCount(m.container, '.lc-tstrip', 0, 'a new session does not inherit the previous strip')
    await m.unmount()
  })
})

describe('ContextView — synchronized strip reveal', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const stripUsage = {uncachedInputTokens: 300, outputTokens: 50, cacheReadTokens: 100, cacheWriteTokens: 0}

  function stubStripParts(defer: ('nodes' | 'spans')[] = []) {
    const rich = richTimeline({droppedNodes: 0})
    const held = new Set<string>(defer)
    const resolvers = new Map<string, (value: unknown) => void>()
    let rev = 6
    const headAt = (r: number) =>
      timeline({model: 'deepseek-v4-flash', provider: 'deepseek', contextWindow: 128000, detailRev: r, counts: {turns: 1, steps: rich.requests.length, injects: 0, compactions: 0, prunes: 0}})
    const partValue = (part: 'nodes' | 'spans', r: number) =>
      part === 'nodes'
        ? {rev: r, parts: {nodes: {nodes: rich.nodes, archive: [], droppedNodes: 0}}}
        : {
            rev: r,
            parts: {
              spans: [
                {kind: 'reasoning', start: 1_000, end: 11_000},
                {kind: 'text', start: 11_000, end: 16_000},
              ],
            },
          }
    const envelope = (value: unknown) => ({ok: true, status: 200, json: async () => ({ok: true, value})})

    vi.stubGlobal('fetch', (_url: unknown, init: {body: string}) => {
      const body = JSON.parse(init.body) as {parts?: string[]}
      const parts = body.parts ?? []
      const r = rev
      if (parts.includes('head')) return Promise.resolve(envelope({rev: r, live: false, parts: {head: headAt(r), series: rich.requests}}))
      const part = parts.includes('nodes') ? 'nodes' : parts.includes('spans') ? 'spans' : null
      if (part !== null) {
        if (!held.has(part)) return Promise.resolve(envelope(partValue(part, r)))
        return new Promise(resolve => {
          resolvers.set(`${part}:${r}`, value => {
            resolve(envelope(value))
          })
        })
      }
      return Promise.resolve(envelope({rev: r, parts: {}}))
    })
    return {
      headAt,
      hold: (part: 'nodes' | 'spans') => {
        held.add(part)
      },
      bumpRev: (next: number) => {
        rev = next
      },
      hasPending: (part: 'nodes' | 'spans', r: number) => resolvers.has(`${part}:${r}`),
      release: async (part: 'nodes' | 'spans', r = 6, value: unknown = partValue(part, r)) => {
        const resolve = resolvers.get(`${part}:${r}`)
        if (resolve === undefined) assert.fail(`no pending ${part} request for rev ${r}`)
        await act(async () => {
          resolve(value)
          await new Promise(done => setTimeout(done, 0))
        })
      },
    }
  }

  const rowOpacity = (container: HTMLElement): string => queryAll(container, '.lc-cols.lc-head')[1].style.getPropertyValue('--lc-tstrip-opacity')
  const rowDuration = (container: HTMLElement): string => queryAll(container, '.lc-cols.lc-head')[1].style.getPropertyValue('--lc-tstrip-duration')

  test('holds opacity at 0 until both strips mount, then reveals both existing DOM nodes at opacity 1 for either arrival order', async () => {
    for (const first of ['nodes', 'spans'] as const) {
      const second = first === 'nodes' ? 'spans' : 'nodes'
      const rig = stubStripParts([second])
      const View = makeView(new TestClientCtx())
      const m = await mount(h(View, {sessionId: `sv-sync-${first}`, useProjection: projectionsFor(rig.headAt(6), {tokenUsage: stripUsage})}))
      try {
        await until(() => queryAll(m.container, '.lc-tstrip-fill').length === 1, `the ${first} strip never mounted`)
        assert.equal(rowOpacity(m.container), '0', `${first} strip is already in DOM but held invisible while ${second} is pending`)
        assert.equal(rowDuration(m.container), '0s')
        assertElementCount(m.container, '.lc-tstrip[role="img"]', 1)
        assertElementCount(m.container, '.lc-tstrip[aria-hidden="true"]', 1)
        const firstFill = query(m.container, '.lc-tstrip-fill')

        await rig.release(second)

        assert.equal(rowOpacity(m.container), '1', 'both strips reveal before paint on existing DOM nodes')
        assert.equal(rowDuration(m.container), '0.4s', 'both strips reveal with the fade duration')
        assertElementCount(m.container, '.lc-tstrip-fill', 2)
        assert.ok(queryAll(m.container, '.lc-tstrip-fill').includes(firstFill), 'the early strip DOM node is never unmounted or replaced on reveal')
        assertElementCount(m.container, '.lc-tstrip[aria-hidden="true"]', 0)
      } finally {
        await m.unmount()
      }
    }
  })

  test('latches opacity open across a later part drop and resets for a new session', async () => {
    const rig = stubStripParts(['spans'])
    const View = makeView(new TestClientCtx())
    const m = await mount(h(View, {sessionId: 'sv-latch-a', useProjection: projectionsFor(rig.headAt(6), {tokenUsage: stripUsage})}))
    try {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      assert.equal(rowOpacity(m.container), '0')
      await rig.release('spans')
      assert.equal(rowOpacity(m.container), '1')
      assert.equal(rowDuration(m.container), '0.4s', 'reveals via both-ready fade, not timeout fallback')
      rig.hold('spans')
      rig.bumpRev(7)
      await m.update(h(View, {sessionId: 'sv-latch-a', useProjection: projectionsFor(rig.headAt(7), {tokenUsage: stripUsage})}))
      await until(() => rig.hasPending('spans', 7), 'rev 7 spans part request never started')
      await rig.release('spans', 7, {rev: 7, parts: {}, missing: ['spans']})
      assert.equal(rowOpacity(m.container), '1', 'latch stays open even after a later part drop removes spans')

      rig.bumpRev(6)
      await m.update(h(View, {sessionId: 'sv-latch-b', useProjection: projectionsFor(rig.headAt(6), {tokenUsage: stripUsage})}))
      await until(() => rowOpacity(m.container) === '0', 'a new session gets its own reveal gate')
      assert.equal(rowOpacity(m.container), '0')
      assert.equal(rowDuration(m.container), '0s', 'session reset to 0 uses 0s duration so reused DOM never fades out in reverse')
    } finally {
      await m.unmount()
    }
  })

  test('opens after the bounded timeout when one part never arrives', async () => {
    const rig = stubStripParts(['nodes'])
    const View = makeView(new TestClientCtx())
    const m = await mount(h(View, {sessionId: 'sv-timeout', useProjection: projectionsFor(rig.headAt(6), {tokenUsage: stripUsage})}))
    try {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      assert.equal(rowOpacity(m.container), '0', 'still held before the bounded wait elapses')
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 450))
      })
      assert.equal(rowOpacity(m.container), '1', 'timeout opens the gate even if the other part never settles')
      assert.equal(rowDuration(m.container), '0s', 'timeout reveals instantly rather than fading one side solo')
      await rig.release('nodes')
      assert.equal(rowOpacity(m.container), '1')
      assert.equal(rowDuration(m.container), '0s', 'a late part after timeout never triggers a staggered fade')
    } finally {
      await m.unmount()
    }
  })
})

describe('ContextView — cross-card stats hover links', () => {
  test('the three strong pairs highlight across the token and timing cards', async () => {
    const View = makeView(new TestClientCtx())
    const usage = {uncachedInputTokens: 300, outputTokens: 50, cacheReadTokens: 100, cacheWriteTokens: 0}
    const timing = {wallMs: 60_000, ttftMs: 10_000, genMs: 20_000, reasoningMs: 10_000, textMs: 5_000, toolArgMs: 5_000, calls: 2, toolsMs: 30_000, toolCalls: 2, tools: {pwsh: {calls: 2, ms: 30_000}}}
    const spans = [
      {kind: 'reasoning' as const, start: 1_000, end: 11_000},
      {kind: 'text' as const, start: 11_000, end: 16_000},
      {kind: 'toolarg' as const, start: 16_000, end: 21_000},
      {kind: 'tools' as const, start: 21_000, end: 51_000},
    ]
    const current = {system: 100, tools: 200, user: 300, inject: 50, skill: 0, assistant: 400, assistantReasoning: 200, assistantAnswerTokens: 100, assistantCallTokens: 100, tool: 150, total: 1200}
    const data = richTimeline({droppedNodes: 0, timing, spans, current, generatedReasoning: 10, generatedAnswerTokens: 10, generatedCallTokens: 10})
    const m = await mount(h(View, {sessionId: 'sv-link', useProjection: projectionsFor(data, {tokenUsage: usage})}))
    try {
      const cards = (): HTMLElement[] => queryAll(m.container, '.lc-head > .lc-col-donut')
      const tokenCard = (): HTMLElement => cards()[0]
      const timingCard = (): HTMLElement => cards()[1]
      const rowOf = (card: HTMLElement, label: string): HTMLElement => {
        const row = queryAll(card, '.lc-sl-row').find(r => r.querySelector('.lc-sl-label')?.textContent === label)
        assert.ok(row !== undefined, label)
        return row
      }
      const on = (card: HTMLElement, label: string): boolean => rowOf(card, label).className.includes('lc-sl-row-on')

      await hover(rowOf(tokenCard(), 'Reasoning'))
      assert.ok(on(timingCard(), 'Reasoning'), 'token reasoning lights timing reasoning')
      assertElementHasClasses(timingCard(), '.lc-donut', ['lc-donut-dim'])
      assertElementHasClasses(timingCard(), '.lc-tstrip-bar', ['lc-tstrip-dim'])
      assert.ok(queryAll(timingCard(), '.lc-tstrip-seg-on').length > 0)
      await unhover(query(tokenCard(), '.lc-sl'))
      assert.ok(!on(timingCard(), 'Reasoning'))
      assert.ok(!query(timingCard(), '.lc-donut').className.includes('lc-donut-dim'))

      await hover(rowOf(timingCard(), 'Answers'))
      assert.ok(on(tokenCard(), 'Answers'), 'timing answers lights token answers')
      assertElementHasClasses(tokenCard(), '.lc-donut', ['lc-donut-dim'])
      assertElementHasClasses(tokenCard(), '.lc-tstrip-bar', ['lc-tstrip-dim'])
      assert.ok(queryAll(tokenCard(), '.lc-tstrip-seg-on').length > 0)
      await unhover(query(timingCard(), '.lc-sl'))

      await hover(rowOf(timingCard(), 'Tool runs'))
      assert.ok(on(tokenCard(), 'Tool Calls'), 'timing tool runs lights token tool calls')
      assert.ok(!on(tokenCard(), 'Tool Schemas'), 'token tool schemas share the key name but not the link')
      await unhover(query(timingCard(), '.lc-sl'))

      await hover(rowOf(tokenCard(), 'Tool Schemas'))
      assert.ok(!on(timingCard(), 'Tool runs'), 'token tool schemas do not light timing tool runs')
      assert.ok(!query(timingCard(), '.lc-donut').className.includes('lc-donut-dim'))
      await unhover(query(tokenCard(), '.lc-sl'))

      await hover(rowOf(tokenCard(), 'Tool Calls'))
      assert.ok(on(timingCard(), 'Tool runs'), 'token tool calls light timing tool runs')
      await unhover(query(tokenCard(), '.lc-sl'))
      assert.ok(!on(timingCard(), 'Tool runs'))

      await hover(rowOf(timingCard(), 'TTFT'))
      assert.ok(!query(tokenCard(), '.lc-donut').className.includes('lc-donut-dim'))
      await unhover(query(timingCard(), '.lc-sl'))

      await focus(rowOf(tokenCard(), 'Reasoning'))
      assert.ok(on(tokenCard(), 'Reasoning'), 'focus keeps the local card highlight')
      assert.ok(!on(timingCard(), 'Reasoning'), 'focus does not drive the cross-card link')
      await hover(rowOf(timingCard(), 'Answers'))
      assert.ok(on(tokenCard(), 'Answers'), 'the pointer link overrides a stale local focus key')
      assert.ok(!on(tokenCard(), 'Reasoning'))
      await unhover(query(timingCard(), '.lc-sl'))
      await blur(rowOf(tokenCard(), 'Reasoning'))
      assert.ok(!on(tokenCard(), 'Reasoning'))
      assert.ok(!on(timingCard(), 'Answers'))
    } finally {
      await m.unmount()
    }
  })
})
