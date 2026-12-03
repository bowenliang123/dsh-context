import { act, createElement as h } from 'react'
import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { aggregateByTurn } from '../../../src/client/components/timelineModel'
import { type RequestRecord, type ContextEventRecord } from '../../../src/shared/types'
import { flush, mount, query, queryAll, wheel, click, hover, unhover } from '../helpers/kit'
import { BAR_CELL, CHART_H, TimelineChart, bars, kit, makeSpies, propsOf, req, scrollEvent, scrollTo, viewport, type LayoutEl, assertColor } from './timelineChartHarness'
import { CATS } from '../../../src/client/categories'

describe('timelineChartLayout', () => {

describe('TimelineChart adaptive scale (the title-adjacent toggle)', () => {
  function spikedSteps(): RequestRecord[] {
    const out: RequestRecord[] = []
    for (let i = 0; i < 30; i++) {
      const total = i === 0 ? 900 : 100
      out.push(req(i + 1, { turn: 1, step: i, system: total, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0, total }))
    }
    return out
  }

  test('rescales to the visible window, follows the scroll, and yields to the whole-log scale when switched off', async () => {
    const reqs = spikedSteps()
    const m = await mount(h(TimelineChart, propsOf(reqs, { adaptive: true })))
    await flush()
    const scroll = query<LayoutEl>(m.container, '.lc-chart-scroll')
    assert.equal(scroll.scrollLeft, 80)
    assert.equal(query(m.container, '.lc-axis-top').textContent, '100')
    assert.equal(queryAll(bars(m.container)[29], '.lc-bar-stack > div')[0].style.height, `${CHART_H}px`)

    await scrollTo(scroll, 0)
    assert.equal(query(m.container, '.lc-axis-top').textContent, '900')
    assert.equal(queryAll(bars(m.container)[29], '.lc-bar-stack > div')[0].style.height, `${Math.round(100 / 900 * CHART_H)}px`)

    await scrollTo(scroll, 64)
    assert.equal(query(m.container, '.lc-axis-top').textContent, '100')

    await scrollTo(scroll, 15)
    assert.equal(query(m.container, '.lc-axis-top').textContent, '100')
    await scrollTo(scroll, 13)
    assert.equal(query(m.container, '.lc-axis-top').textContent, '900')

    await m.update(h(TimelineChart, propsOf(reqs, { adaptive: false })))
    assert.equal(query(m.container, '.lc-axis-top').textContent, '900')
    await m.unmount()

    const durations: RequestRecord[] = []
    for (let i = 0; i < 30; i++) durations.push(req(i + 1, { turn: 1, step: i, activeMs: i === 0 ? 9000 : 1000 }))
    const curve = await mount(h(TimelineChart, propsOf(durations, { adaptive: true, metric: 'duration' })))
    await flush()
    const curveScroll = query<LayoutEl>(curve.container, '.lc-chart-scroll')
    assert.equal(query(curve.container, '.lc-axis-r .lc-axis-top').textContent, '1.0s')
    await scrollTo(curveScroll, 0)
    assert.equal(query(curve.container, '.lc-axis-r .lc-axis-top').textContent, '9.0s', 'the curve rescales with the visible window like the bars')
    await curve.unmount()
  })

  test('an empty history or a zero-width viewport keeps the previous scale', async () => {
    const empty = await mount(h(TimelineChart, propsOf([], { adaptive: true })))
    assert.equal(query(empty.container, '.lc-axis-top').textContent, '1')
    await empty.unmount()

    const m = await mount(h(TimelineChart, propsOf(spikedSteps(), { adaptive: true })))
    await flush()
    const scroll = query<LayoutEl>(m.container, '.lc-chart-scroll')
    scroll.__clientW = 0
    await scrollEvent(scroll)
    assert.equal(query(m.container, '.lc-axis-top').textContent, '100')
    await m.unmount()
  })

  test('delta mode rescales the diverging arms; an all-zero window keeps the whole-log zero line', async () => {
    const step = (i: number, system: number): RequestRecord =>
      req(i + 1, { turn: 1, step: i, system, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0, total: system })
    const reqs = [step(0, 100), step(1, 600)]
    for (let i = 2; i < 30; i++) reqs.push(step(i, 600 + (i - 1) * 10 - (i >= 20 ? 40 : 0)))
    const m = await mount(h(TimelineChart, propsOf(reqs, { mode: 'delta', adaptive: true })))
    await flush()
    assert.equal(query(m.container, '.lc-axis-top').textContent, '+10')
    assert.equal(query(m.container, '.lc-axis-q3').textContent, '+8')
    assert.equal(query(m.container, '.lc-axis-q1').textContent, '+3')
    assert.equal(query(m.container, '.lc-axis-mid').textContent, '+5')
    assert.equal(query(m.container, '.lc-axis-bot').textContent, '0')
    assert.equal(queryAll(bars(m.container)[29], '.lc-bar-up > div')[0].style.height, `${CHART_H}px`)
    assert.equal(queryAll(bars(m.container)[20], '.lc-bar-up > div').length, 0, 'the decreasing step carries no up arm')
    assert.equal(queryAll(m.container, '.lc-bar-down').length, 0, 'delta mode has no down arm')
    await m.unmount()

    const flat = [step(0, 100)]
    for (let i = 1; i < 25; i++) flat.push(step(i, 100))
    flat.push(step(25, 600))
    const m2 = await mount(h(TimelineChart, propsOf(flat, { mode: 'delta', adaptive: true })))
    await flush()
    await scrollTo(query<LayoutEl>(m2.container, '.lc-chart-scroll'), 0)
    assert.equal(query(m2.container, '.lc-axis-top').textContent, '+500')
    assert.equal(query(m2.container, '.lc-axis-mid').textContent, '+250')
    await m2.unmount()
  })

  test('a container resize re-measures the visible window through the observer', async () => {
    const callbacks: (() => void)[] = []
    class FakeResizeObserver {
      constructor(cb: () => void) { callbacks.push(cb) }
      observe(): void {}
      disconnect(): void {}
    }
    const holder = globalThis as { ResizeObserver?: unknown }
    const saved = holder.ResizeObserver
    holder.ResizeObserver = FakeResizeObserver
    try {
      const m = await mount(h(TimelineChart, propsOf(spikedSteps(), { adaptive: true })))
      await flush()
      const scroll = query<LayoutEl>(m.container, '.lc-chart-scroll')
      assert.equal(query(m.container, '.lc-axis-top').textContent, '100')
      assert.equal(callbacks.length, 1)
      scroll.__clientW = 480
      scroll.__scrollL = 0
      await act(async () => { callbacks[0]() })
      assert.equal(query(m.container, '.lc-axis-top').textContent, '900')
      await m.unmount()
    } finally {
      holder.ResizeObserver = saved
    }
  })

  test('the chart scroller cancels a horizontal swipe at either edge (browser history guard)', async () => {
    const reqs: RequestRecord[] = []
    for (let i = 0; i < 40; i++) reqs.push(req(i + 1, { turn: 1, step: i }))
    const m = await mount(h(TimelineChart, propsOf(reqs)))
    await flush()
    const scroll = query<LayoutEl>(m.container, '.lc-chart-scroll')
    assert.equal(scroll.scrollLeft, 240)
    assert.equal(wheel(scroll, 30, 0), true, 'right edge cancels the forward swipe')
    assert.equal(wheel(scroll, -30, 0), false, 'leftward still scrolls the chart')
    assert.equal(wheel(scroll, 30, 120), true, 'a vertical-dominant gesture is the chart gesture')
    await scrollTo(scroll, 0)
    assert.equal(wheel(scroll, -30, 0), true, 'left edge cancels the back swipe')
    await scrollTo(scroll, 100)
    assert.equal(wheel(scroll, -30, 0), false, 'mid-chart leftward still scrolls')
    await m.unmount()
  })

  test('a vertical wheel slides the chart horizontally and keeps its ends for itself', async () => {
    const reqs: RequestRecord[] = []
    for (let i = 0; i < 40; i++) reqs.push(req(i + 1, { turn: 1, step: i }))
    const m = await mount(h(TimelineChart, propsOf(reqs)))
    await flush()
    const scroll = query<LayoutEl>(m.container, '.lc-chart-scroll')
    assert.equal(scroll.scrollLeft, 240)

    assert.equal(wheel(scroll, 0, 120), true, 'the newest end still owns the gesture')
    assert.equal(scroll.scrollLeft, 240)
    assert.equal(wheel(scroll, 0, -120), true)
    assert.equal(scroll.scrollLeft, 120)

    await scrollTo(scroll, 100)
    assert.equal(wheel(scroll, 0, 60), true, 'a vertical notch slides the chart')
    assert.equal(scroll.scrollLeft, 160)
    assert.equal(wheel(scroll, 0, -60), true)
    assert.equal(scroll.scrollLeft, 100)

    assert.equal(wheel(scroll, 0, 2, { deltaMode: 1 }), true, 'line deltas count as text lines')
    assert.equal(scroll.scrollLeft, 132)
    assert.equal(wheel(scroll, 0, 1, { deltaMode: 2 }), true, 'page deltas count as a viewport')
    assert.equal(scroll.scrollLeft, 240)
    assert.equal(wheel(scroll, 0, 120, { ctrlKey: true }), false, 'browser zoom keeps the wheel')
    assert.equal(wheel(scroll, 0, 0), true, 'a zero notch still belongs to the chart')

    await scrollTo(scroll, 0)
    assert.equal(wheel(scroll, 0, -60), true, 'the oldest end still owns the gesture')
    assert.equal(scroll.scrollLeft, 0)
    assert.equal(wheel(scroll, 0, 60), true)
    assert.equal(scroll.scrollLeft, 60)
    await m.unmount()

    const short = await mount(h(TimelineChart, propsOf(reqs.slice(0, 5))))
    await flush()
    const shortScroll = query<LayoutEl>(short.container, '.lc-chart-scroll')
    assert.equal(wheel(shortScroll, 0, 120), false, 'a chart that fits leaves the wheel to the page')
    Object.defineProperty(shortScroll, 'scrollWidth', { configurable: true, get: () => shortScroll.clientWidth + 1 })
    assert.equal(wheel(shortScroll, 0, 120), false, 'the reserved scrollbar rail still leaves the wheel to the page')
    shortScroll.scrollLeft = 1
    await act(async () => { shortScroll.dispatchEvent(new Event('scroll')) })
    assert.equal(shortScroll.scrollLeft, 0, 'the chart never parks inside the reserved rail')
    await short.unmount()
  })
})

describe('TimelineChart metric curve', () => {
  const metricY = (activeMs: number, maxActiveMs: number): number => Math.round((CHART_H - activeMs * (CHART_H / Math.max(1, maxActiveMs))) * 100) / 100

  test('a metric with no stamped values draws no curve and dashes the right axis', async () => {
    const m = await mount(h(TimelineChart, propsOf([req(1), req(2)], { metric: 'duration' })))
    assert.equal(queryAll(m.container, '.lc-duration').length, 0)
    const axis = query(m.container, '.lc-axis-r')
    assert.equal(query(axis, '.lc-axis-top').textContent, '—')
    assert.equal(query(axis, '.lc-axis-bot').textContent, '0')
    await m.unmount()

    const tps = await mount(h(TimelineChart, propsOf([req(1), req(2)], { metric: 'tps' })))
    assert.equal(query(tps.container, '.lc-axis-r .lc-axis-top').textContent, '—', 'no rate stamps: the axis dashes')
    assert.equal(queryAll(tps.container, '.lc-duration').length, 0)
    await tps.unmount()

    const cache = await mount(h(TimelineChart, propsOf([req(1, { prompt: 0 })], { metric: 'cache' })))
    assert.equal(query(cache.container, '.lc-axis-r .lc-axis-top').textContent, '—', 'no billed input: no 100% scale')
    await cache.unmount()
  })

  test('no metric draws no curve and leaves an empty axis gutter', async () => {
    const reqs = [req(1, { activeMs: 1000 }), req(2, { activeMs: 2000 })]
    const m = await mount(h(TimelineChart, propsOf(reqs, { metric: null, hoveredSeq: 1 })))
    assert.equal(queryAll(m.container, '.lc-duration').length, 0)
    const axis = query(m.container, '.lc-axis-r')
    assert.equal(axis.hasAttribute('aria-hidden'), true)
    assert.equal(axis.textContent, '')
    const rows = queryAll(query(m.container, '.lc-chart-tip'), 'span').map(row => row.textContent)
    assert.equal(rows.length, 2, 'the tip keeps the step and the total only')
    await m.unmount()
  })

  test('on: the curve rides the bar columns and the right axis carries duration quartiles', async () => {
    const reqs = [req(1, { activeMs: 1000 }), req(2, { activeMs: 2000 }), req(3, { activeMs: 4000 })]
    const m = await mount(h(TimelineChart, propsOf(reqs, { metric: 'duration' })))
    const svg = query(m.container, '.lc-duration')
    assert.equal(svg.getAttribute('width'), String(3 * BAR_CELL - 2))
    assert.equal(svg.getAttribute('height'), String(CHART_H))
    const lines = queryAll(svg, 'polyline:not(.lc-dur-halo)')
    assert.equal(lines.length, 1, 'one contiguous run of stamped bars')
    assert.equal(
      lines[0].getAttribute('points'),
      `7,${metricY(1000, 4000)} 23,${metricY(2000, 4000)} 39,${metricY(4000, 4000)}`,
    )
    const halos = queryAll(svg, 'polyline.lc-dur-halo')
    assert.equal(halos.length, 1, 'each run paints a card-bg knockout underlay')
    assert.equal(halos[0].getAttribute('points'), lines[0].getAttribute('points'))
    assert.equal(queryAll(svg, 'circle').length, 0)
    const axis = query(m.container, '.lc-axis-r')
    assert.equal(query(axis, '.lc-axis-top').textContent, '4.0s')
    assert.equal(query(axis, '.lc-axis-q3').textContent, '3.0s')
    assert.equal(query(axis, '.lc-axis-mid').textContent, '2.0s')
    assert.equal(query(axis, '.lc-axis-q1').textContent, '1.0s')
    assert.equal(query(axis, '.lc-axis-bot').textContent, '0')
    await m.unmount()

    const agg = aggregateByTurn([
      req(1, { turn: 1, step: 0, activeMs: 1000 }),
      req(2, { turn: 1, step: 1, activeMs: 500 }),
      req(3, { turn: 2, step: 0, activeMs: 2000 }),
    ])
    const turns = await mount(h(TimelineChart, propsOf(agg, { granularity: 'turn', metric: 'duration' })))
    const turnLines = queryAll(query(turns.container, '.lc-duration'), 'polyline:not(.lc-dur-halo)')
    assert.equal(turnLines[0].getAttribute('points'), `7,${metricY(1500, 2000)} 23,${metricY(2000, 2000)}`, 'each turn plots its summed active time')
    assert.equal(query(turns.container, '.lc-axis-r .lc-axis-top').textContent, '2.0s')
    await turns.unmount()
  })

  test('a bar without ms breaks the line; an isolated single point draws a dot', async () => {
    const reqs = [req(1, { activeMs: 1000 }), req(2), req(3, { activeMs: 2000 }), req(4, { activeMs: 4000 })]
    const m = await mount(h(TimelineChart, propsOf(reqs, { metric: 'duration' })))
    const svg = query(m.container, '.lc-duration')
    const lines = queryAll(svg, 'polyline:not(.lc-dur-halo)')
    assert.equal(lines.length, 1, 'the trailing pair re-joins after the gap')
    assert.equal(lines[0].getAttribute('points'), `39,${metricY(2000, 4000)} 55,${metricY(4000, 4000)}`)
    const dots = queryAll(svg, 'circle:not(.lc-dur-halo)')
    assert.equal(dots.length, 1, 'a one-point run would be an invisible polyline')
    assert.equal(dots[0].getAttribute('cx'), '7')
    assert.equal(dots[0].getAttribute('cy'), String(metricY(1000, 4000)))
    await m.unmount()
  })

  test('delta mode keeps the floor-anchored metric axis; the hover tip appends the metric row', async () => {
    const reqs = [req(1, { activeMs: 1000, tps: 10 }), req(2, { activeMs: 2000, tps: 20 })]
    const m = await mount(h(TimelineChart, propsOf(reqs, { mode: 'delta', metric: 'duration', hoveredSeq: 1 })))
    assert.equal(query(m.container, '.lc-axis-r .lc-axis-top').textContent, '2.0s')
    assert.equal(queryAll(query(m.container, '.lc-duration'), 'polyline:not(.lc-dur-halo)').length, 1)
    const rows = queryAll(query(m.container, '.lc-chart-tip'), 'span').map(r => r.textContent)
    assert.equal(rows.length, 3)
    assert.equal(rows[2], kit.t('tip.duration', { n: '1.0s' }))
    await m.update(h(TimelineChart, propsOf(reqs, { mode: 'delta', metric: 'tps', hoveredSeq: 1 })))
    const tpsRows = queryAll(query(m.container, '.lc-chart-tip'), 'span').map(r => r.textContent)
    assert.equal(tpsRows.length, 3)
    assert.equal(tpsRows[2], kit.t('detail.tps', { n: '10.0' }))
    assert.equal(query(m.container, '.lc-axis-r .lc-axis-top').textContent, '20')
    await m.unmount()
  })

  test('the tps axis tops out at the largest stamped rate', async () => {
    const reqs = Array.from({ length: 20 }, (_, i) => req(i + 1, { tps: i === 19 ? 1000 : 100 }))
    const m = await mount(h(TimelineChart, propsOf(reqs, { metric: 'tps' })))
    assert.equal(query(m.container, '.lc-axis-r .lc-axis-top').textContent, '1.0k')
    assert.ok(queryAll(query(m.container, '.lc-duration'), 'polyline:not(.lc-dur-halo)').length > 0)
    await m.unmount()
  })

  test('adaptive rescales the ceiling when the metric switches', async () => {
    const reqs = Array.from({ length: 30 }, (_, i) => req(i + 1, {
      turn: 1,
      step: i,
      activeMs: i === 0 ? 9000 : 1000,
      tps: i === 0 ? 1000 : 100,
    }))
    const m = await mount(h(TimelineChart, propsOf(reqs, { adaptive: true, metric: 'duration' })))
    await flush()
    const scroll = query<LayoutEl>(m.container, '.lc-chart-scroll')
    await scrollTo(scroll, 0)
    assert.equal(query(m.container, '.lc-axis-r .lc-axis-top').textContent, '9.0s')
    await m.update(h(TimelineChart, propsOf(reqs, { adaptive: true, metric: 'tps' })))
    await flush()
    assert.equal(query(m.container, '.lc-axis-r .lc-axis-top').textContent, '1.0k', 'the visible ceiling follows the metric')
    assert.equal(query(m.container, '.lc-axis-r').getAttribute('title'), kit.t('timeline.tps'))
    await m.unmount()
  })

  test('tps and cache metrics swap the curve and the right axis', async () => {
    const reqs = [
      req(1, { tps: 20, prompt: 100, cacheRead: 50 }),
      req(2, { tps: 40, prompt: 100, cacheRead: 100 }),
    ]
    const tps = await mount(h(TimelineChart, propsOf(reqs, { metric: 'tps', hoveredSeq: 1 })))
    const tpsAxis = query(tps.container, '.lc-axis-r')
    assert.equal(tpsAxis.getAttribute('title'), kit.t('timeline.tps'))
    assert.equal(query(tpsAxis, '.lc-axis-top').textContent, '40')
    assert.equal(query(tpsAxis, '.lc-axis-mid').textContent, '20')
    assert.equal(
      query(query(tps.container, '.lc-duration'), 'polyline:not(.lc-dur-halo)').getAttribute('points'),
      `7,${metricY(20, 40)} 23,${metricY(40, 40)}`,
    )
    assert.equal(
      queryAll(query(tps.container, '.lc-chart-tip'), 'span').at(-1)?.textContent,
      kit.t('detail.tps', { n: '20.0' }),
    )
    await tps.unmount()

    const cache = await mount(h(TimelineChart, propsOf(reqs, { metric: 'cache', hoveredSeq: 1 })))
    const cacheAxis = query(cache.container, '.lc-axis-r')
    assert.equal(cacheAxis.getAttribute('title'), kit.t('timeline.cacheAxis'))
    assert.equal(query(cacheAxis, '.lc-axis-top').textContent, '100%')
    assert.equal(query(cacheAxis, '.lc-axis-q3').textContent, '75%')
    assert.equal(query(cacheAxis, '.lc-axis-mid').textContent, '50%')
    assert.equal(query(cacheAxis, '.lc-axis-q1').textContent, '25%')
    assert.equal(
      query(query(cache.container, '.lc-duration'), 'polyline:not(.lc-dur-halo)').getAttribute('points'),
      `7,${metricY(50, 100)} 23,${metricY(100, 100)}`,
    )
    assert.equal(
      queryAll(query(cache.container, '.lc-chart-tip'), 'span').at(-1)?.textContent,
      kit.t('detail.cache', { n: '50.00' }),
    )
    await cache.unmount()
  })

})

describe('TimelineChart scroll anchoring', () => {
  function manySteps(): RequestRecord[] {
    const out: RequestRecord[] = []
    for (let i = 0; i < 40; i++) {
      out.push(req(i + 1, { turn: 1 + Math.floor(i / 10), step: i % 10 }))
    }
    return out
  }

  async function narrowViewport(body: () => Promise<void>): Promise<void> {
    const saved = viewport.clientW
    viewport.clientW = 30
    try {
      await body()
    } finally {
      viewport.clientW = saved
    }
  }

  test('the end-anchor sticks only near the end, and a data push follows the newest bar only there', async () => {
    const reqs = manySteps()
    const { handlers } = makeSpies()
    const m = await mount(h(TimelineChart, propsOf(reqs, handlers)))
    await flush()
    const scroll = query<LayoutEl>(m.container, '.lc-chart-scroll')

    assert.equal(scroll.scrollLeft, 240)
    await scrollTo(scroll, 100)

    await m.update(h(TimelineChart, propsOf(reqs, { ...handlers, selectedSeq: 1 })))
    assert.equal(scroll.scrollLeft, 100)
    await scrollTo(scroll, 230)
    await m.update(h(TimelineChart, propsOf(reqs, { ...handlers, selectedSeq: 2 })))
    await flush()
    assert.equal(scroll.scrollLeft, 230, 'selection-only update near the end does not stick')

    await scrollTo(scroll, 240)
    const labels = queryAll(m.container, '.lc-turn-label')
    assert.equal(labels.length, 4)
    assert.equal(labels[1].style.transform, 'translateX(40px)')
    assert.equal(labels[2].style.transform, '')
    assert.equal(labels[0].style.transform, '')
    await scrollTo(scroll, 0)
    assert.equal(labels[1].style.transform, '', 'back at the left edge every block centers natively')
    await m.unmount()

    const pushedReqs = manySteps()
    const pushedSpies = makeSpies()
    const pushed = await mount(h(TimelineChart, propsOf(pushedReqs, pushedSpies.handlers)))
    await flush()
    const pushedScroll = query<LayoutEl>(pushed.container, '.lc-chart-scroll')
    assert.equal(pushedScroll.scrollLeft, 240)
    const grown = [...pushedReqs, req(pushedReqs.length + 1, { turn: 1 + Math.floor(pushedReqs.length / 10), step: pushedReqs.length % 10 })]
    await pushed.update(h(TimelineChart, propsOf(grown, pushedSpies.handlers)))
    await flush()
    assert.equal(pushedScroll.scrollLeft, 256, 'near-edge reader follows the appended bar')
    await scrollTo(pushedScroll, 100)
    const grown2 = [...grown, req(grown.length + 1, { turn: 1 + Math.floor(grown.length / 10), step: grown.length % 10 })]
    await pushed.update(h(TimelineChart, propsOf(grown2, pushedSpies.handlers)))
    await flush()
    assert.equal(pushedScroll.scrollLeft, 100, 'mid-scroll reader is not yanked back to the newest')
    await pushed.unmount()
  })

  test('a granularity switch re-anchors and flips overflow for real (React #185 regression)', async () => {
    const reqs = manySteps()
    const { handlers } = makeSpies()
    const m = await mount(h(TimelineChart, propsOf(reqs, { ...handlers, granularity: 'step' })))
    await flush()
    assert.equal(query(m.container, '.lc-chart-scroll').scrollLeft, 240)

    await m.update(h(TimelineChart, propsOf(aggregateByTurn(reqs), { ...handlers, granularity: 'turn' })))
    await flush()
    assert.equal(bars(m.container).length, 4)

    await m.update(h(TimelineChart, propsOf(reqs, { ...handlers, granularity: 'step' })))
    await flush()
    assert.equal(bars(m.container).length, 40)
    assert.equal(query(m.container, '.lc-chart-scroll').scrollLeft, 240)
    await m.unmount()
  })

  test('focusTurn and focusSeq scroll-center their bar once; an absent target still consumes the focus', async () => {
    await narrowViewport(async () => {
      const agg = aggregateByTurn([...manySteps(), ...manySteps().map(r => ({ ...r, seq: r.seq + 40, turn: (r.turn ?? 0) + 4 }))])
      assert.equal(agg.length, 8)
      const { spies, handlers } = makeSpies()
      const m = await mount(h(TimelineChart, propsOf(agg, { ...handlers, granularity: 'turn', focusTurn: 2 })))
      await flush()
      const scroll = query<LayoutEl>(m.container, '.lc-chart-scroll')
      assert.ok(spies.focusHandled >= 1)
      assert.equal(scroll.scrollLeft, 8)

      const before = spies.focusHandled
      await m.update(h(TimelineChart, propsOf(agg, { ...handlers, granularity: 'turn', focusTurn: 99 })))
      await flush()
      assert.ok(spies.focusHandled > before, 'the focus is consumed even when the turn is absent')
      assert.equal(scroll.scrollLeft, 8, 'no focus target and not near the end → the scroll position holds')
      await m.unmount()

      const reqs = manySteps()
      const stepSpies = makeSpies()
      const step = await mount(h(TimelineChart, propsOf(reqs, { ...stepSpies.handlers, focusSeq: 21 })))
      await flush()
      const stepScroll = query<LayoutEl>(step.container, '.lc-chart-scroll')
      assert.ok(stepSpies.spies.seqFocusHandled >= 1)
      assert.equal(stepScroll.scrollLeft, 20 * 16 + 7 - 15)

      const stepBefore = stepSpies.spies.seqFocusHandled
      await step.update(h(TimelineChart, propsOf(reqs, { ...stepSpies.handlers, focusSeq: 999 })))
      await flush()
      assert.ok(stepSpies.spies.seqFocusHandled > stepBefore, 'the focus is consumed even when the step is absent')
      assert.equal(stepScroll.scrollLeft, 20 * 16 + 7 - 15, 'no focus target and not near the end → the scroll position holds')
      await step.unmount()
    })
  })

  test('turn labels clear their shift for blocks narrower than the measured label', async () => {
    const reqs: RequestRecord[] = []
    for (let i = 0; i < 16; i++) reqs.push(req(i + 1, { turn: 1 + Math.floor(i / 8), step: i % 8 }))
    const { handlers } = makeSpies()
    const m = await mount(h(TimelineChart, propsOf(reqs, handlers)))
    const scroll = query<LayoutEl>(m.container, '.lc-chart-scroll')
    const labels = queryAll(m.container, '.lc-turn-label')
    assert.equal(labels.length, 2)

    scroll.__clientW = 60
    await scrollTo(scroll, 150)
    assert.equal(labels[1].style.transform, 'translateX(-11px)')
    assert.equal(labels[0].style.transform, '')

    Object.defineProperty(labels[1], 'offsetWidth', { configurable: true, get: () => 200 })
    await scrollTo(scroll, 150)
    assert.equal(labels[1].style.transform, '')

    Object.defineProperty(labels[1], 'offsetWidth', { configurable: true, get: () => 40 })
    await scrollTo(scroll, 196)
    assert.equal(labels[1].style.transform, 'translateX(34px)')
    await scrollTo(scroll, 100)
    assert.equal(labels[1].style.transform, 'translateX(-43px)')
    await scrollTo(scroll, 0)
    assert.equal(labels[1].style.transform, '', 'fully out of view → shift cleared')
    await scrollEvent(scroll)
    assert.equal(labels[1].style.transform, '', 'repeat scroll with unchanged geometry writes nothing')
    await m.unmount()
  })

  test('overflowing labels render whole and thin out: a label colliding with the kept one hides until it clears', async () => {
    const agg = aggregateByTurn([req(1, { turn: 10 }), req(2, { turn: 11 }), req(3, { turn: 12 })])
    const m = await mount(h(TimelineChart, propsOf(agg, { granularity: 'turn' })))
    const scroll = query<LayoutEl>(m.container, '.lc-chart-scroll')
    const labels = queryAll(m.container, '.lc-turn-label')
    assert.deepEqual(labels.map(l => l.textContent), ['10', '11', '12'])

    for (const l of labels) Object.defineProperty(l, 'offsetWidth', { configurable: true, get: () => 20 })
    await scrollEvent(scroll)
    assert.equal(labels[0].style.visibility, '')
    assert.equal(labels[1].style.visibility, 'hidden')
    assert.equal(labels[2].style.visibility, '')

    for (const l of labels) Object.defineProperty(l, 'offsetWidth', { configurable: true, get: () => 8 })
    await scrollEvent(scroll)
    assert.equal(labels[1].style.visibility, '')
    await scrollEvent(scroll)
    assert.equal(labels[1].style.visibility, '', 'repeat scroll with unchanged geometry writes nothing')
    await m.unmount()
  })

  test('the strip shrinks every label to the largest size at which the tightest adjacent pair fits', async () => {
    const single = await mount(h(TimelineChart, propsOf(
      aggregateByTurn([req(1, { turn: 1 }), req(2, { turn: 2 }), req(3, { turn: 10 })]),
      { granularity: 'turn' },
    )))
    assert.equal(query<HTMLElement>(single.container, '.lc-turns').style.fontSize, '')
    await single.unmount()

    const three = await mount(h(TimelineChart, propsOf(
      aggregateByTurn([req(1, { turn: 100 }), req(2, { turn: 101 })]),
      { granularity: 'turn' },
    )))
    assert.equal(query<HTMLElement>(three.container, '.lc-turns').style.fontSize, '7px')
    await three.unmount()

    const four = await mount(h(TimelineChart, propsOf(
      aggregateByTurn([req(1, { turn: 1000 }), req(2, { turn: 1001 })]),
      { granularity: 'turn' },
    )))
    assert.equal(query<HTMLElement>(four.container, '.lc-turns').style.fontSize, '6px')
    await four.unmount()

    const wide: RequestRecord[] = []
    for (let i = 0; i < 20; i++) wide.push(req(i + 1, { turn: 100 + Math.floor(i / 10), step: i % 10 }))
    const step = await mount(h(TimelineChart, propsOf(wide)))
    assert.equal(query<HTMLElement>(step.container, '.lc-turns').style.fontSize, '')
    await step.unmount()
  })
})

describe('TimelineChart hover tip overlay', () => {
  function manySteps(): RequestRecord[] {
    const out: RequestRecord[] = []
    for (let i = 0; i < 40; i++) {
      out.push(req(i + 1, { turn: 1 + Math.floor(i / 10), step: i % 10 }))
    }
    return out
  }

  test('renders outside the scroller, glues to the visible slice while scrolling, and clamps real widths at both edges', async () => {
    const reqs = manySteps()
    const { handlers } = makeSpies()
    const m = await mount(h(TimelineChart, propsOf(reqs, { ...handlers, hoveredSeq: 40 })))
    await flush()
    const scroll = query<LayoutEl>(m.container, '.lc-chart-scroll')
    const tip = query(m.container, '.lc-chart-tip')
    assert.equal(tip.parentElement!.className, 'lc-chart-wrap', 'the tip is a sibling of the scroller, not its child')
    assert.equal(query(m.container, '.lc-chart-wrap').contains(tip), true)
    assert.equal(query(m.container, '.lc-chart-wrap').contains(scroll), true)

    assert.equal(tip.style.transform, 'translate(391px, 0)')

    await m.update(h(TimelineChart, propsOf(reqs, { ...handlers, hoveredSeq: 20 })))
    assert.equal(query(m.container, '.lc-chart-tip').style.transform, 'translate(71px, 0)')
    await scrollTo(scroll, 100)
    assert.equal(query(m.container, '.lc-chart-tip').style.transform, 'translate(211px, 0)')
    await scrollTo(scroll, 211)
    assert.equal(query(m.container, '.lc-chart-tip').style.transform, 'translate(100px, 0)')

    await m.update(h(TimelineChart, propsOf(reqs, { ...handlers, hoveredSeq: 2 })))
    await scrollTo(scroll, 240)
    assert.equal(query(m.container, '.lc-chart-tip').style.transform, 'translate(0px, 0)')

    assert.equal(scroll.scrollWidth, 640)
    await m.unmount()

    const wideSpies = makeSpies()
    const wide = await mount(h(TimelineChart, propsOf(manySteps(), { ...wideSpies.handlers, hoveredSeq: 30 })))
    await flush()
    const wideScroll = query<LayoutEl>(wide.container, '.lc-chart-scroll')
    const wideTip = query<LayoutEl & { offsetWidth: number }>(wide.container, '.lc-chart-tip')
    wideScroll.__clientW = 160
    Object.defineProperty(wideTip, 'offsetWidth', { configurable: true, get: () => 120 })
    try {
      await scrollTo(wideScroll, 0)
      assert.equal(wideTip.style.transform, 'translate(40px, 0)')
      await scrollTo(wideScroll, 380)
      assert.equal(wideTip.style.transform, 'translate(31px, 0)')
      await scrollTo(wideScroll, 480)
      assert.equal(wideTip.style.transform, 'translate(0px, 0)')
      Object.defineProperty(wideTip, 'offsetWidth', { configurable: true, get: () => 500 })
      await scrollTo(wideScroll, 0)
      assert.equal(wideTip.style.transform, 'translate(-170px, 0)')
    } finally {
      delete wideScroll.__clientW
      await wide.unmount()
    }
  })
})
})

describe('timelineChartInteraction', () => {

describe('TimelineChart selection and hover linking', () => {
  test('clicking a bar picks it, clicking the picked bar clears it; turnless bars match activeTurn 0', async () => {
    const { spies, handlers } = makeSpies()
    const x1 = req(1, { turn: undefined, step: undefined })
    const x2 = req(2, { turn: 2, step: 0 })
    const m = await mount(h(TimelineChart, propsOf([x1, x2], handlers)))

    await click(bars(m.container)[0])
    assert.deepEqual(spies.select, [1])
    await m.update(h(TimelineChart, propsOf([x1, x2], { ...handlers, selectedSeq: 1 })))
    assert.ok(bars(m.container)[0].className.includes('lc-bar-selected'))
    assert.ok(!bars(m.container)[1].className.includes('lc-bar-selected'))

    await click(bars(m.container)[0])
    assert.deepEqual(spies.select, [1, null])
    await m.update(h(TimelineChart, propsOf([x1, x2], { ...handlers, selectedSeq: 2 })))
    assert.ok(bars(m.container)[1].className.includes('lc-bar-selected'))

    await m.update(h(TimelineChart, propsOf([x1, x2], { ...handlers, selectedSeq: 2, activeTurn: 5 })))
    assert.ok(!bars(m.container)[0].className.includes('lc-bar-in-turn'))
    await m.update(h(TimelineChart, propsOf([x1, x2], { ...handlers, selectedSeq: 2, activeTurn: 0 })))
    assert.ok(bars(m.container)[0].className.includes('lc-bar-in-turn'))
    assert.ok(!bars(m.container)[1].className.includes('lc-bar-in-turn'))
    await m.unmount()
  })
})

describe('TimelineChart category hover-link', () => {
  test('segments carry their category key; the container mirrors the shared hover for CSS to light', async () => {
    const r1 = req(1, { turn: 1, step: 0, skill: 10 })
    const r2 = req(2, { turn: 1, step: 1, system: 200 })
    const r3 = req(3, { turn: 2, step: 0 })
    const m = await mount(h(TimelineChart, propsOf([r1, r2, r3], { hoverCat: 'tools' })))

    await m.update(h(TimelineChart, propsOf([r1, r2, r3])))
    const chart = query(m.container, '.lc-chart')
    assert.equal(chart.hasAttribute('data-catdim'), false)

    const segs = queryAll(chart, '.lc-bar[data-seq="1"] .lc-bar-stack > .lc-cat-seg')
    assert.deepEqual(segs.map(s => s.getAttribute('data-cat')), CATS.map(c => c.key))

    await m.update(h(TimelineChart, propsOf([r1, r2, r3], { hoverCat: 'tools' })))
    assert.equal(query(m.container, '.lc-chart').getAttribute('data-catdim'), 'tools')

    const big = req(4, { turn: 3, step: 0, system: 200, tools: 100, user: 60, inject: 40, skill: 30, assistant: 80, tool: 120 })
    await m.update(h(TimelineChart, propsOf([r1, big], { mode: 'delta', hoverCat: 'user' })))
    const deltaChart = query(m.container, '.lc-chart')
    assert.equal(deltaChart.getAttribute('data-catdim'), 'user')
    assert.deepEqual(
      queryAll(deltaChart, '.lc-bar-up > .lc-cat-seg').map(s => s.getAttribute('data-cat')),
      CATS.map(c => c.key),
    )
    await m.unmount()
  })
})

describe('TimelineChart category focus (the browser open category)', () => {
  const r1 = req(1, { turn: 1, step: 0 })
  const r2 = req(2, { turn: 1, step: 1, system: 200, tools: 100, user: 60, inject: 40, assistant: 80, tool: 120, total: 600 })

  test('total mode plots only the focused category, rescaled to its own max, and the tip names it', async () => {
    const m = await mount(h(TimelineChart, propsOf([r1, r2], { focusCat: 'tool' })))
    assert.equal(query(m.container, '.lc-axis-top').textContent, '120')
    const bs = bars(m.container)
    const segs1 = queryAll(bs[0], '.lc-bar-stack > div')
    assert.equal(segs1.length, 1)
    assert.equal(segs1[0].getAttribute('data-cat'), 'tool')
    assertColor(segs1[0].style.background, CATS[6].color)
    assert.equal(segs1[0].style.height, `${Math.round(60 / 120 * CHART_H)}px`)
    assert.equal(queryAll(bs[1], '.lc-bar-stack > div')[0].style.height, `${CHART_H}px`)

    await m.update(h(TimelineChart, propsOf([r1, r2], { focusCat: 'tool', hoveredSeq: 1 })))
    assert.deepEqual(
      queryAll(query(m.container, '.lc-chart-tip'), 'span').map(r => r.textContent),
      [kit.t('tip.step', { t: 1, s: 0, n: 2 }), kit.t('tip.cat', { cat: kit.catLabel('tool'), n: '60' })],
    )
    await m.unmount()

    for (const focusCat of ['nope', null]) {
      const degraded = await mount(h(TimelineChart, propsOf([r1, r2], { focusCat })))
      assert.equal(queryAll(bars(degraded.container)[0], '.lc-bar-stack > div').length, 6, 'an unknown key or explicit null degrades to the unfocused chart')
      assert.equal(query(degraded.container, '.lc-axis-top').textContent, '600')
      await degraded.unmount()
    }
  })

  test('the focused figure is the raw fold value; a category at zero everywhere keeps the unit axis', async () => {
    const r1a = req(1, { turn: 1, step: 0, prompt: 600 })
    const m = await mount(h(TimelineChart, propsOf([r1a, r2], { focusCat: 'tool' })))
    assert.equal(query(m.container, '.lc-axis-top').textContent, '120')
    assert.equal(queryAll(bars(m.container)[0], '.lc-bar-stack > div')[0].style.height, `${Math.round(60 / 120 * CHART_H)}px`)
    await m.unmount()

    const zero = req(9, { turn: 1, step: 0, system: 0, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0, total: 0 })
    const mz = await mount(h(TimelineChart, propsOf([zero], { focusCat: 'user' })))
    assert.equal(query(mz.container, '.lc-axis-top').textContent, '1')
    assert.equal(queryAll(bars(mz.container)[0], '.lc-bar-stack > div').length, 0)
    await mz.unmount()
  })

  test('delta mode diffs the focused category only', async () => {
    const base = req(1, { turn: 1, step: 0 })
    const grown = req(2, { turn: 1, step: 1, system: 130, tools: 50, user: 30, inject: 20, assistant: 40, tool: 60, total: 330 })
    const shrunk = req(3, { turn: 2, step: 0, system: 90, tools: 50, user: 30, inject: 20, assistant: 40, tool: 60, total: 290 })
    const m = await mount(h(TimelineChart, propsOf([base, grown, shrunk], { mode: 'delta', focusCat: 'system' })))
    assert.equal(query(m.container, '.lc-axis-top').textContent, '+30')
    assert.equal(query(m.container, '.lc-axis-q3').textContent, '+23')
    assert.equal(query(m.container, '.lc-axis-q1').textContent, '+8')
    assert.equal(query(m.container, '.lc-axis-mid').textContent, '+15')
    assert.equal(query(m.container, '.lc-axis-bot').textContent, '0')
    const bs = bars(m.container)
    assert.equal(queryAll(bs[0], '.lc-bar-up > div').length, 0)
    const up = queryAll(bs[1], '.lc-bar-up > div')
    assert.equal(up.length, 1)
    assert.equal(up[0].getAttribute('data-cat'), 'system')
    assert.equal(up[0].style.height, `${CHART_H}px`)
    assert.equal(queryAll(bs[2], '.lc-bar-up > div').length, 0, 'the shrinking step carries no up arm')
    assert.equal(queryAll(bs[2], '.lc-bar-down > div').length, 0)

    await m.update(h(TimelineChart, propsOf([base, grown, shrunk], { mode: 'delta', focusCat: 'system', hoveredSeq: 2 })))
    assert.ok(query(m.container, '.lc-chart-tip').textContent!.includes(kit.t('tip.delta', { n: '+30' })))
    await m.unmount()
  })

})

describe('TimelineChart milestones', () => {
  test('compaction and prune become boundary flags on the step they land on', async () => {
    const reqs = [req(1, { turn: 1, step: 0 }), req(2, { turn: 1, step: 1 }), req(3, { turn: 2, step: 0 })]
    const compaction: ContextEventRecord = { seq: 2, time: 1700000000000, kind: 'compaction', count: 5, tokens: 1200, fromTurn: 1, fromStep: 0, turn: 1, step: 1 }
    const prune: ContextEventRecord = { seq: 3, time: 1700000060000, kind: 'prune', tokens: 400 }

    const m = await mount(h(TimelineChart, propsOf(reqs, { events: [compaction, prune] })))
    const flags = queryAll(m.container, '.lc-ms-flag')
    assert.deepEqual(flags.map(f => f.getAttribute('data-kind')), ['compaction', 'prune'])
    const masts = queryAll(m.container, '.lc-ms')
    assert.equal(masts.length, 2)
    assert.equal(masts[0].getAttribute('data-anchor'), 'boundary')
    assert.equal(masts[0].getAttribute('data-target-idx'), '1')
    assert.equal(masts[1].getAttribute('data-target-idx'), '2')
    assert.ok(query(masts[0], '.lc-ms-pole'))
    assert.equal(queryAll(m.container, '.lc-bar-marker').length, 0, 'the old in-bar scissors moved into the flag band')
    await m.unmount()
  })
})

describe('TimelineChart tooltips', () => {
  const r1 = req(1, { turn: 1, step: 0 })
  const r4 = req(4, { turn: undefined, step: undefined })

  test('hover floats a two-row tip (identity + bar total) and clears on leave', async () => {
    const { spies, handlers } = makeSpies()
    const reqs = [r1, r4]
    const m = await mount(h(TimelineChart, propsOf(reqs, handlers)))

    const bs = bars(m.container)
    await hover(bs[0])
    assert.deepEqual(spies.hover, [1])
    await m.update(h(TimelineChart, propsOf(reqs, { ...handlers, hoveredSeq: 1 })))
    assert.deepEqual(
      queryAll(query(m.container, '.lc-chart-tip'), 'span').map(r => r.textContent),
      [kit.t('tip.step', { t: 1, s: 0, n: 1 }), kit.t('tip.total', { n: '300' })],
    )
    assert.equal(query(m.container, '.lc-chart-tip').style.transform, 'translate(7px, 0)')

    await m.update(h(TimelineChart, propsOf(reqs, { ...handlers, hoveredSeq: 4 })))
    assert.deepEqual(
      queryAll(query(m.container, '.lc-chart-tip'), 'span').map(r => r.textContent),
      [kit.t('tip.step', { t: 0, s: 0, n: 1 }), kit.t('tip.total', { n: '300' })],
    )

    await m.update(h(TimelineChart, propsOf(reqs, { ...handlers, hoveredSeq: 999 })))
    assert.equal(queryAll(m.container, '.lc-chart-tip').length, 0)

    await m.update(h(TimelineChart, propsOf(reqs, { ...handlers, hoveredSeq: 1 })))
    assert.equal(queryAll(m.container, '.lc-chart-tip').length, 1)
    await unhover(query(m.container, '.lc-chart'))
    assert.deepEqual(spies.hover, [1, null])
    await m.update(h(TimelineChart, propsOf(reqs, { ...handlers, hoveredSeq: null })))
    assert.equal(queryAll(m.container, '.lc-chart-tip').length, 0)
    await m.unmount()
  })
})

describe('TimelineChart keyboard picks', () => {
  test('a focused bar selects on Enter and Space only, and turn chips pick their turn number', async () => {
    const { spies, handlers } = makeSpies()
    const first = req(1, { turn: 1, step: 0 })
    const second = req(2, { turn: 2, step: 0 })
    const m = await mount(h(TimelineChart, propsOf([first, second], handlers)))
    const [bar, other] = bars(m.container)
    assert.equal(bar.getAttribute('role'), 'button')
    assert.equal(bar.getAttribute('aria-pressed'), 'false')
    await act(async () => { bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true })) })
    assert.deepEqual(spies.select, [])
    await act(async () => { bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    assert.deepEqual(spies.select, [1])
    await act(async () => { other.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })) })
    assert.deepEqual(spies.select, [1, 2])
    await m.update(h(TimelineChart, propsOf([first, second], { ...handlers, selectedSeq: 1 })))
    const picked = bars(m.container)[0]
    assert.equal(picked.getAttribute('aria-pressed'), 'true')
    await act(async () => { picked.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    assert.deepEqual(spies.select, [1, 2, null])
    const turns = queryAll(m.container, '.lc-turn')
    assert.equal(turns[1].getAttribute('role'), 'button')
    await act(async () => { turns[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })) })
    assert.deepEqual(spies.pickTurn, [])
    await act(async () => { turns[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    assert.deepEqual(spies.pickTurn, [2])
    await m.unmount()
  })
})
})
