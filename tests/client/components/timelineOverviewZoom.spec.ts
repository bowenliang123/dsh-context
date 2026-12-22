// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h } from 'react'
import { describe, test } from 'vitest'
import { makeTimelineOverview } from '../../../src/client/components/timelineOverview'
import { ZOOM_CAP_FLOOR, ZOOM_FIT, ZOOM_MAX, ZOOM_PITCH_PX, anchoredScrollLeft, clampZoom, maxZoomOf, wheelZoomFactor, zoomAnchorOf, zoomLabelOf } from '../../../src/client/components/timelineZoom'
import { WHEEL_LINE_PX, wheelDeltaPx } from '../../../src/client/wheel'
import { assertElementAttribute, assertElementCount, assertElementText, assertElementTexts, flush, mount, query, wheel, stubResizeObserverCallbacks, type Mounted } from '../helpers/kit'
import { kit, req, viewport } from './timelineChartHarness'
import { probeScroll, propsOf, steps, wheelAt } from './timelineOverviewHarness'

const TimelineOverview = makeTimelineOverview(kit)

async function clickChip(m: Mounted): Promise<void> {
  await act(async () => {
    query(m.container, '.lc-zoom-chip').click()
  })
  await flush()
}

const TOTAL = 50
const PANE = 400
const ONE_NOTCH = wheelZoomFactor(-300, 0, PANE)

describe('TimelineOverview wheel zoom', () => {
  describe('zoom gesture and fit chip', () => {
    test('the wheel magnifies around the pointer, caps at the readable pitch, and the chip fits it back', async () => {
      const m = await mount(h(TimelineOverview, propsOf(steps(TOTAL))))
      const wrap = query(m.container, '.lc-chart-wrap')
      const scroller = query(m.container, '.lc-chart-scroll')
      const probe = probeScroll(scroller, PANE)
      assertElementCount(m.container, '.lc-zoom-chip', 0)
      assert.equal(query(m.container, '.lc-chart').style.width, '')

      assert.equal(await wheelAt(wrap, 0, 120, { clientX: 300 }), true, 'a wheel-out at fit still belongs to the chart')
      assertElementCount(m.container, '.lc-zoom-chip', 0)

      assert.equal(await wheelAt(wrap, 0, -300, { clientX: 300 }), true)
      assertElementText(m.container, '.lc-zoom-chip', '×1.6')
      assert.equal(query(m.container, '.lc-chart').style.width, '156.8%')
      assert.equal(query(m.container, '.lc-turns').style.width, '156.8%')
      const content = ONE_NOTCH * PANE
      assert.ok(Math.abs(probe.scrollLeft - (0.75 * content - 300)) < 0.01, String(probe.scrollLeft))

      assert.equal(await wheelAt(wrap, 0, -3000, { clientX: 300 }), true)
      assertElementText(m.container, '.lc-zoom-chip', '×2.9')
      assert.equal(query(m.container, '.lc-chart').style.width, '294%')
      assert.ok(Math.abs(probe.scrollLeft - (0.75 * 2.94 * PANE - 300)) < 0.01)

      assert.equal(await wheelAt(wrap, 0, -300, { clientX: 300 }), true, 'a further notch is swallowed at the cap')
      assertElementText(m.container, '.lc-zoom-chip', '×2.9')
      assert.ok(Math.abs(probe.scrollLeft - (0.75 * 2.94 * PANE - 300)) < 0.01)

      await clickChip(m)
      assertElementCount(m.container, '.lc-zoom-chip', 0)
      assert.equal(query(m.container, '.lc-chart').style.width, '')
      assert.equal(probe.scrollLeft, 0)
      await m.unmount()
    })

    test('the pointer record stays put across notches at different horizontal positions', async () => {
      for (const vx of [50, 200, 380]) {
        const m = await mount(h(TimelineOverview, propsOf(steps(TOTAL))))
        const wrap = query(m.container, '.lc-chart-wrap')
        const probe = probeScroll(query(m.container, '.lc-chart-scroll'), PANE)
        await wheelAt(wrap, 0, -300, { clientX: vx })
        await wheelAt(wrap, 0, -200, { clientX: vx })
        assert.equal(query(m.container, '.lc-chart').style.width, '211.7%')
        const content = Math.exp(0.75) * PANE
        assert.ok(Math.abs((probe.scrollLeft + vx) / content - vx / PANE) < 1e-9, `cursor ${vx} drifted`)
        await m.unmount()
      }
    })

    test('a burst of notches inside one frame accumulates instead of collapsing', async () => {
      const m = await mount(h(TimelineOverview, propsOf(steps(TOTAL))))
      const wrap = query(m.container, '.lc-chart-wrap')
      const probe = probeScroll(query(m.container, '.lc-chart-scroll'), PANE)
      let prevented = false
      await act(async () => {
        prevented = wheel(wrap, 0, -300, { clientX: 300 }) && wheel(wrap, 0, -300, { clientX: 300 })
      })
      assert.equal(prevented, true)
      assertElementText(m.container, '.lc-zoom-chip', '×2.5')
      assert.equal(query(m.container, '.lc-chart').style.width, '246%')
      const content = Math.exp(0.9) * PANE
      assert.ok(Math.abs(probe.scrollLeft - (0.75 * content - 300)) < 0.01)
      await m.unmount()
    })
  })

  describe('pan and pass-through', () => {
    test('shift pans without handing the page its edges, and gestures that are not the chart gesture stay native', async () => {
      const m = await mount(h(TimelineOverview, propsOf(steps(TOTAL))))
      const wrap = query(m.container, '.lc-chart-wrap')
      const probe = probeScroll(query(m.container, '.lc-chart-scroll'), PANE)
      await wheelAt(wrap, 0, -300, { clientX: 200 })
      const start = probe.scrollLeft
      assert.ok(start > 0)

      assert.equal(await wheelAt(wrap, 0, -300, { clientX: 200, ctrlKey: true }), false, 'pinch zoom keeps the browser')
      assert.equal(await wheelAt(wrap, 0, -300, { clientX: 200, metaKey: true }), false, 'command-wheel keeps the browser')
      assert.equal(await wheelAt(wrap, 120, 0, { clientX: 200 }), false, 'a horizontal gesture is not the zoom gesture')
      assert.equal(query(m.container, '.lc-chart').style.width, '156.8%', 'none of the pass-through gestures changed the zoom')

      assert.equal(await wheelAt(wrap, 0, 60, { clientX: 200, shiftKey: true }), true)
      assert.ok(Math.abs(probe.scrollLeft - (start + 60)) < 0.01)

      assert.equal(await wheelAt(wrap, 0, -2000, { clientX: 200, shiftKey: true }), true)
      assert.equal(probe.scrollLeft, 0)
      assert.equal(await wheelAt(wrap, 0, -100, { clientX: 200, shiftKey: true }), true, 'the left edge still owns the gesture')

      const max = ONE_NOTCH * PANE - PANE
      assert.equal(await wheelAt(wrap, 0, 5000, { clientX: 200, shiftKey: true }), true)
      assert.ok(Math.abs(probe.scrollLeft - max) < 0.01)
      assert.equal(await wheelAt(wrap, 0, 100, { clientX: 200, shiftKey: true }), true, 'the right edge still owns the gesture')
      assert.ok(Math.abs(probe.scrollLeft - max) < 0.01)
      await m.unmount()
    })

    test('a sparse history still zooms up to the floor and then swallows the notch', async () => {
      const m = await mount(h(TimelineOverview, propsOf(steps(3))))
      const wrap = query(m.container, '.lc-chart-wrap')
      probeScroll(query(m.container, '.lc-chart-scroll'), PANE)
      assert.equal(await wheelAt(wrap, 0, -300, { clientX: 100 }), true)
      assertElementText(m.container, '.lc-zoom-chip', '×1.6')
      assert.equal(await wheelAt(wrap, 0, -300, { clientX: 100 }), true)
      assertElementText(m.container, '.lc-zoom-chip', '×2')
      assert.equal(query(m.container, '.lc-chart').style.width, '200%')
      assert.equal(await wheelAt(wrap, 0, -300, { clientX: 100 }), true)
      assertElementText(m.container, '.lc-zoom-chip', '×2')
      await m.unmount()
    })

    test('an unmeasured viewport still zooms, without an anchor to apply', async () => {
      const saved = viewport.clientW
      viewport.clientW = 0
      try {
        const m = await mount(h(TimelineOverview, propsOf(steps(30))))
        const wrap = query(m.container, '.lc-chart-wrap')
        const probe = probeScroll(query(m.container, '.lc-chart-scroll'), 0)
        assert.equal(await wheelAt(wrap, 0, -300, { clientX: 10 }), true)
        assertElementText(m.container, '.lc-zoom-chip', '×1.6')
        assert.equal(probe.scrollLeft, 0)
        await m.unmount()
      } finally {
        viewport.clientW = saved
      }
    })
  })

  describe('window stability', () => {
    test('an appended step keeps the left record fixed, the end follows the newest, and a reset record does not drift', async () => {
      const list = steps(40)
      const m = await mount(h(TimelineOverview, propsOf(list)))
      const wrap = query(m.container, '.lc-chart-wrap')
      const scroller = query(m.container, '.lc-chart-scroll')
      const probe = probeScroll(scroller, PANE)
      await wheelAt(wrap, 0, -300, { clientX: 300 })
      const content = ONE_NOTCH * PANE
      assert.ok(Math.abs(probe.scrollLeft - (0.75 * content - 300)) < 0.01)

      await m.update(h(TimelineOverview, propsOf([...list, req(41, { turn: 41, step: 0 })])))
      assert.ok(Math.abs(probe.scrollLeft - ((0.75 * content - 300) * 39) / 40) < 0.01, String(probe.scrollLeft))
      assertElementText(m.container, '.lc-zoom-chip', '×1.6', 'an append keeps the zoom')

      scroller.scrollLeft = content - 400
      await m.update(h(TimelineOverview, propsOf([...list, req(41, { turn: 41, step: 0 }), req(42, { turn: 42, step: 0 })])))
      assert.ok(Math.abs(probe.scrollLeft - (content - 400)) < 0.01, 'a reader at the newest end stays there')

      await clickChip(m)
      await m.update(h(TimelineOverview, propsOf([...list, req(41, { turn: 41, step: 0 }), req(42, { turn: 42, step: 0 }), req(43, { turn: 43, step: 0 })])))
      assert.equal(probe.scrollLeft, 0)
      await m.unmount()
    })

    test('a pane resize keeps the zoomed record window and re-caps an over-zoomed scale', async () => {
      const callbacks = stubResizeObserverCallbacks()
      let width = PANE
      const m = await mount(h(TimelineOverview, propsOf(steps(100))))
      const wrap = query(m.container, '.lc-chart-wrap')
      const scroller = query(m.container, '.lc-chart-scroll')
      const probe = probeScroll(scroller, () => width)
      await wheelAt(wrap, 0, -300, { clientX: 300 })
      assertElementText(m.container, '.lc-zoom-chip', '×1.6')
      const start = probe.scrollLeft

      width = 600
      await act(async () => {
        for (const cb of callbacks) cb()
      })
      assertElementText(m.container, '.lc-zoom-chip', '×1.6', 'the pane resize keeps the factor under the cap')
      assert.ok(Math.abs(probe.scrollLeft - start * 1.5) < 0.01, String(probe.scrollLeft))

      for (let i = 0; i < 8; i++) {
        const chip = query(m.container, '.lc-zoom-chip').textContent
        if (chip === '×4') break
        await wheelAt(wrap, 0, -3000, { clientX: 300 })
      }
      assertElementText(m.container, '.lc-zoom-chip', '×4')
      scroller.scrollLeft = 1000

      width = 800
      await act(async () => {
        for (const cb of callbacks) cb()
      })
      assertElementText(m.container, '.lc-zoom-chip', '×3', 'a wider pane lowers the pitch cap and re-caps the zoom')
      assert.ok(Math.abs(probe.scrollLeft - 1000) < 0.01, 'the visible records survive the re-cap')
      await m.unmount()
    })

    test('a pane shrink that clamps scrollLeft keeps the pre-clamp record window', async () => {
      const callbacks = stubResizeObserverCallbacks()
      let width = PANE
      const m = await mount(h(TimelineOverview, propsOf(steps(100))))
      const wrap = query(m.container, '.lc-chart-wrap')
      const scroller = query(m.container, '.lc-chart-scroll')
      const probe = probeScroll(scroller, () => width)
      await wheelAt(wrap, 0, -300, { clientX: 300 })
      width = 600
      await act(async () => {
        for (const cb of callbacks) cb()
      })
      const before = probe.scrollLeft
      assert.ok(before > 0)

      width = 300
      probe.scrollLeft = ONE_NOTCH * width - width
      await act(async () => {
        scroller.dispatchEvent(new Event('scroll'))
      })
      await act(async () => {
        for (const cb of callbacks) cb()
      })
      assert.ok(Math.abs(probe.scrollLeft - before / 2) < 0.01, String(probe.scrollLeft))

      width = 600
      await act(async () => {
        for (const cb of callbacks) cb()
      })
      assert.ok(Math.abs(probe.scrollLeft - before) < 0.01, 'growing back restores the original record window')
      await m.unmount()
    })

    test('switching the mode, the granularity, or the focused category fits the timeline again', async () => {
      const list = steps(TOTAL, 5)
      const m = await mount(h(TimelineOverview, propsOf(list)))
      const wrap = query(m.container, '.lc-chart-wrap')
      const probe = probeScroll(query(m.container, '.lc-chart-scroll'), PANE)
      const zoom = async (): Promise<void> => {
        await wheelAt(wrap, 0, -300, { clientX: 200 })
        assertElementCount(m.container, '.lc-zoom-chip', 1)
      }
      await zoom()
      await m.update(h(TimelineOverview, propsOf(list, { mode: 'delta' })))
      assertElementCount(m.container, '.lc-zoom-chip', 0)
      assert.equal(probe.scrollLeft, 0)
      await zoom()
      await m.update(h(TimelineOverview, propsOf(list, { mode: 'delta', granularity: 'turn' })))
      assertElementCount(m.container, '.lc-zoom-chip', 0)
      await zoom()
      await m.update(h(TimelineOverview, propsOf(list, { mode: 'delta', granularity: 'turn', focusCat: 'tool' })))
      assertElementCount(m.container, '.lc-zoom-chip', 0)
      await m.unmount()
    })

    test('a deep zoom resets to fit rather than to a lower cap when the axis changes', async () => {
      const m = await mount(h(TimelineOverview, propsOf(steps(TOTAL))))
      const wrap = query(m.container, '.lc-chart-wrap')
      const probe = probeScroll(query(m.container, '.lc-chart-scroll'), PANE)
      await wheelAt(wrap, 0, -3000, { clientX: 300 })
      await wheelAt(wrap, 0, -3000, { clientX: 300 })
      assertElementText(m.container, '.lc-zoom-chip', '×2.9')
      await m.update(h(TimelineOverview, propsOf(steps(10), { granularity: 'turn' })))
      assertElementCount(m.container, '.lc-zoom-chip', 0, 'the switch fits the chart instead of clamping it')
      assert.equal(query(m.container, '.lc-chart').style.width, '')
      assert.equal(probe.scrollLeft, 0)
      await m.unmount()
    })
  })

  describe('zoomed overlays', () => {
    test('the turn strip labels blocks by width and adds labels as zoom widens them', async () => {
      const expected = Array.from({ length: TOTAL }, (_, i) => String(i + 1))
      const m = await mount(h(TimelineOverview, propsOf(steps(TOTAL))))
      assertElementCount(m.container, '.lc-turn-label', 0)
      const wrap = query(m.container, '.lc-chart-wrap')
      probeScroll(query(m.container, '.lc-chart-scroll'), PANE)
      await wheelAt(wrap, 0, -300, { clientX: 300 })
      assertElementTexts(m.container, '.lc-turn-label', expected.slice(0, 9), 'one-digit turns fit before two-digit turns')
      await wheelAt(wrap, 0, -300, { clientX: 300 })
      assertElementTexts(m.container, '.lc-turn-label', expected)
      await m.unmount()
    })

    test('the duration curve rides the widened plot without rescaling', async () => {
      const m = await mount(h(TimelineOverview, propsOf(steps(TOTAL), { metric: 'duration' })))
      const wrap = query(m.container, '.lc-chart-wrap')
      probeScroll(query(m.container, '.lc-chart-scroll'), PANE)
      const svg = query(m.container, '.lc-fit-svg')
      assert.equal(svg.getAttribute('viewBox'), '0 0 49 112')
      await wheelAt(wrap, 0, -300, { clientX: 300 })
      assertElementText(m.container, '.lc-zoom-chip', '×1.6')
      assertElementAttribute(m.container, '.lc-fit-svg', 'viewBox', '0 0 49 112')
      await m.unmount()
    })

    test('the tip tracks the record while the plot is scrolled by the gesture or the scrollbar', async () => {
      const m = await mount(h(TimelineOverview, propsOf(steps(40), { hoveredSeq: 21 })))
      const wrap = query(m.container, '.lc-chart-wrap')
      const scroller = query(m.container, '.lc-chart-scroll')
      probeScroll(scroller, PANE)
      assert.equal(query(m.container, '.lc-chart-tip').style.transform, 'translate(205px, 0)')

      await wheelAt(wrap, 0, -300, { clientX: 120 })
      assert.equal(query(m.container, '.lc-chart-tip').style.transform, 'translate(254px, 0)')
      scroller.scrollLeft = 118.1975
      assert.equal(query(m.container, '.lc-chart-tip').style.transform, 'translate(204px, 0)')
      await m.unmount()
    })

    test('the keyboard zooms and fits without a pointer', async () => {
      const m = await mount(h(TimelineOverview, propsOf(steps(TOTAL))))
      probeScroll(query(m.container, '.lc-chart-scroll'), PANE)
      const chart = query(m.container, '.lc-chart')
      const press = async (key: string): Promise<void> => {
        await act(async () => {
          chart.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
        })
      }
      await act(async () => {
        chart.dispatchEvent(new KeyboardEvent('keydown', { key: '+', ctrlKey: true, bubbles: true, cancelable: true }))
      })
      assertElementCount(m.container, '.lc-zoom-chip', 0, 'a modified shortcut stays with the browser')
      await press('+')
      assertElementText(m.container, '.lc-zoom-chip', '×1.3')
      await press('=')
      assertElementText(m.container, '.lc-zoom-chip', '×1.6')
      await press('-')
      assertElementText(m.container, '.lc-zoom-chip', '×1.3')
      for (let i = 0; i < 5; i++) await press('+')
      assertElementText(m.container, '.lc-zoom-chip', '×2.9', 'the cap swallows further zoom keys')
      await press('0')
      assertElementCount(m.container, '.lc-zoom-chip', 0)
      assert.equal(query(m.container, '.lc-chart').style.width, '')
      await m.unmount()
    })

    test('arrow keys keep the cursor inside the zoomed window while focusing alone keeps the window put', async () => {
      const m = await mount(h(TimelineOverview, propsOf(steps(TOTAL))))
      const wrap = query(m.container, '.lc-chart-wrap')
      const probe = probeScroll(query(m.container, '.lc-chart-scroll'), PANE)
      await wheelAt(wrap, 0, -300, { clientX: 300 })
      const content = ONE_NOTCH * PANE
      const chart = query(m.container, '.lc-chart')
      const before = probe.scrollLeft
      await act(async () => {
        chart.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      })
      assert.ok(Math.abs(probe.scrollLeft - before) < 0.01, 'focusing the chart does not jump to the first record')

      const press = async (key: string): Promise<void> => {
        await act(async () => {
          chart.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
        })
      }
      await press('End')
      assert.ok(Math.abs(probe.scrollLeft - (content - PANE)) < 0.01)
      await press('ArrowLeft')
      assert.ok(Math.abs(probe.scrollLeft - (content - PANE)) < 0.01, 'a cursor already in view never scrolls')
      await m.unmount()
    })
  })
})

describe('timelineZoom', () => {
  describe('wheel normalization', () => {
    test('turns pixel, line and page deltas into pixels', () => {
      assert.equal(wheelDeltaPx(120, 0, 400), 120)
      assert.equal(wheelDeltaPx(3, 1, 400), 3 * WHEEL_LINE_PX)
      assert.equal(wheelDeltaPx(1, 2, 400), 400)
    })

    test('maps the wheel direction onto a multiplicative factor, sharper for line deltas', () => {
      assert.equal(wheelZoomFactor(-120, 0, 400), Math.exp(0.18))
      assert.ok(wheelZoomFactor(120, 0, 400) < 1)
      assert.ok(wheelZoomFactor(-3, 1, 400) > wheelZoomFactor(-3, 0, 400))
    })
  })

  describe('zoom bounds', () => {
    test('caps a dense history at the readable pitch, floors a sparse one, and keeps the hard ceiling', () => {
      assert.equal(maxZoomOf(0, 100), ZOOM_MAX)
      assert.equal(maxZoomOf(400, 0), ZOOM_MAX)
      assert.equal(maxZoomOf(400, 2), ZOOM_CAP_FLOOR)
      assert.equal(maxZoomOf(1000, 1), ZOOM_CAP_FLOOR)
      assert.equal(maxZoomOf(400, 100), (ZOOM_PITCH_PX * 100) / 400)
      assert.equal(maxZoomOf(100, 10_000), ZOOM_MAX)
    })

    test('clamps the factor into the supported band', () => {
      assert.equal(clampZoom(0.5, 4), ZOOM_FIT)
      assert.equal(clampZoom(9, 4), 4)
      assert.equal(clampZoom(2, 4), 2)
      assert.equal(clampZoom(2, 0.5), ZOOM_FIT)
    })

    test('prints a compact factor label', () => {
      assert.equal(zoomLabelOf(1.24), '×1.2')
      assert.equal(zoomLabelOf(3), '×3')
    })
  })

  describe('cursor anchoring', () => {
    test('records the cursor fraction and resolves the scroll that keeps it in place', () => {
      const anchor = zoomAnchorOf(150, 100, 500)
      assert.deepEqual(anchor, { frac: 0.5, vx: 100 })
      assert.equal(anchoredScrollLeft(anchor, 1000, 500), 400)
      assert.equal(anchoredScrollLeft(zoomAnchorOf(0, 0, 500), 1000, 500), 0)
      assert.equal(anchoredScrollLeft(zoomAnchorOf(400, 500, 500), 1000, 500), 500)
      assert.equal(anchoredScrollLeft(zoomAnchorOf(0, 0, 0), 0, 500), 0)
    })

    test('keeps the fraction inside the content for a pointer outside the plot', () => {
      assert.equal(zoomAnchorOf(-40, -20, 500).frac, 0)
      assert.equal(zoomAnchorOf(999, 20, 500).frac, 1)
    })
  })
})
