// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h } from 'react'
import { describe, test } from 'vitest'
import { aggregateByTurn } from '../../../src/client/components/timelineModel'
import { makeTimelineOverview, type TimelineOverviewProps } from '../../../src/client/components/timelineOverview'
import { type RequestRecord } from '../../../src/shared/types'
import {
  assertElementAttribute,
  assertElementCount,
  assertElementExists,
  assertElementMissing,
  assertElementText,
  assertElementTexts,
  click,
  hover,
  mount,
  query,
  queryAll,
  unhover,
} from '../helpers/kit'
import { kit, req } from './timelineChartHarness'
import { propsOf as overviewPropsOf, steps } from './timelineOverviewHarness'

describe('timelineOverview', () => {
  const TimelineOverview = makeTimelineOverview(kit)

  function stubSurfaceRect(el: HTMLElement, width = 400): void {
    el.getBoundingClientRect = () => ({ top: 0, left: 0, right: width, bottom: 148, width, height: 148, x: 0, y: 0, toJSON: () => null })
  }

  async function moveXY(el: HTMLElement, clientX: number, clientY: number): Promise<void> {
    await act(async () => {
      el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX, clientY }))
    })
  }

  async function moveX(el: HTMLElement, clientX: number): Promise<void> {
    await moveXY(el, clientX, 0)
  }

  async function clickXY(el: HTMLElement, clientX: number, clientY: number): Promise<void> {
    await act(async () => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX, clientY }))
    })
  }

  async function clickX(el: HTMLElement, clientX: number): Promise<void> {
    await clickXY(el, clientX, 0)
  }

  const deltaBase = req(1)
  const deltaGrown = req(2, { system: 108, tools: 58, user: 38, inject: 28, skill: 8, assistant: 48, tool: 68, total: 346 })

  describe('TimelineOverview total-mode ribbon', () => {
    const r1 = req(1, { turn: 1, step: 0, skill: 0 })
    const r2 = req(2, { turn: 1, step: 1, system: 200, tools: 100, user: 60, inject: 40, assistant: 80, tool: 120, total: 600, skill: 0 })

    test('stacks exact bands between adjacent cumulates, closes a lone record full-width, and keeps the unit axis for zero or empty histories', async () => {
      const m = await mount(h(TimelineOverview, overviewPropsOf([r1, r2])))
      const svg = query(m.container, '.lc-fit-svg')
      assert.match(svg.getAttribute('class')!, /\blc-bar-in\b/)
      assert.match(svg.getAttribute('class')!, /\blc-duration\b/)
      assert.equal(svg.getAttribute('viewBox'), '0 0 1 112')
      assert.equal(svg.getAttribute('preserveAspectRatio'), 'none')
      const polys = queryAll(svg, 'polygon')
      assert.deepEqual(
        polys.map(p => p.getAttribute('data-cat')),
        ['system', 'tools', 'user', 'inject', 'assistant', 'tool'],
      )
      assert.equal(
        polys.some(p => p.getAttribute('data-cat') === 'skill'),
        false,
        'a zero-width category paints no band',
      )
      assert.deepEqual(
        [polys[0], polys[1], polys[5]].map(p => p.getAttribute('points')),
        ['0,93.33 1,74.67 1,112 0,112', '0,84 1,56 1,74.67 0,93.33', '0,56 1,0 1,22.4 0,67.2'],
      )
      assert.equal(polys[0].style.fill, 'var(--color-indigo-500)')
      assert.equal(polys[5].style.stroke, 'var(--color-teal-500)')
      assert.deepEqual(
        ['top', 'q3', 'mid', 'q1', 'bot'].map(k => query(m.container, `.lc-axis-${k}`).textContent),
        ['600', '450', '300', '150', '0'],
      )
      for (const grid of ['mid', 'q3', 'q1', 'zero']) assertElementExists(m.container, `.lc-grid-${grid}`, `the ${grid} grid line renders`)
      await m.unmount()

      const single = await mount(h(TimelineOverview, overviewPropsOf([r1])))
      assertElementAttribute(single.container, '.lc-fit-svg', 'viewBox', '0 0 1 112')
      assertElementAttribute(single.container, 'polygon', 'points', '0,74.67 1,74.67 1,112 0,112')
      assertElementText(single.container, '.lc-turn-label', '1')
      assertElementCount(single.container, '.lc-timeline-flag', 0)
      await single.unmount()

      const zero = req(9, { turn: 1, step: 0, system: 0, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0, total: 0 })
      const zeroMount = await mount(h(TimelineOverview, overviewPropsOf([zero])))
      assertElementText(zeroMount.container, '.lc-axis-top', '1')
      assertElementCount(zeroMount.container, '.lc-fit-svg', 0)
      await zeroMount.unmount()

      const empty = await mount(h(TimelineOverview, overviewPropsOf([])))
      assert.equal(empty.container.firstElementChild, null)
      await empty.unmount()
    })
  })

  describe('TimelineOverview delta ribbon', () => {
    test('plots the positive ribbon stack; a lone record paints no bands', async () => {
      const lone = await mount(h(TimelineOverview, overviewPropsOf([deltaBase], { mode: 'delta' })))
      assertElementCount(lone.container, '.lc-fit-svg', 0)
      assertElementText(lone.container, '.lc-axis-top', '0')
      assertElementText(lone.container, '.lc-axis-bot', '0')
      await lone.unmount()

      const m = await mount(h(TimelineOverview, overviewPropsOf([deltaBase, deltaGrown, deltaBase], { mode: 'delta' })))
      assertElementText(m.container, '.lc-axis-top', '+56')
      assertElementText(m.container, '.lc-axis-q3', '+42')
      assertElementText(m.container, '.lc-axis-mid', '+28')
      assertElementText(m.container, '.lc-axis-q1', '+14')
      assertElementText(m.container, '.lc-axis-bot', '0')
      const polys = queryAll(m.container, 'polygon')
      assert.equal(polys.length, 7, 'one rising ribbon per category; no down ribbon')
      const up = polys.find(p => p.getAttribute('data-cat') === 'system')
      assert.ok(up !== undefined)
      assert.equal(up.getAttribute('points'), '0,112 1,96 2,112 2,112 1,112 0,112')
      await m.unmount()
    })

    test('the positive delta axis keeps every quarter mark', async () => {
      const heavy = req(1, { turn: 1, step: 0, system: 400, tools: 350, user: 330, inject: 320, skill: 310, assistant: 340, tool: 360, total: 2490 })
      const upSmall = req(2, { turn: 1, step: 1, system: 540, total: 2630, tools: 350, user: 330, inject: 320, skill: 310, assistant: 340, tool: 360 })
      const downBig = req(3, { turn: 2, step: 0, system: 340, tools: 290, user: 270, inject: 260, skill: 250, assistant: 280, tool: 300, total: 1990 })
      const m1 = await mount(h(TimelineOverview, overviewPropsOf([heavy, upSmall, downBig], { mode: 'delta' })))
      assertElementText(m1.container, '.lc-axis-top', '+140')
      assertElementText(m1.container, '.lc-axis-q3', '+105')
      assertElementText(m1.container, '.lc-axis-mid', '+70')
      assertElementText(m1.container, '.lc-axis-q1', '+35')
      assertElementText(m1.container, '.lc-axis-bot', '0')
      await m1.unmount()

      const upBig = req(2, { turn: 1, step: 1, system: 820, total: 2910, tools: 350, user: 330, inject: 320, skill: 310, assistant: 340, tool: 360 })
      const downSmall = req(3, { turn: 2, step: 0, system: 760, tools: 270, total: 2690, user: 330, inject: 320, skill: 310, assistant: 340, tool: 360 })
      const m2 = await mount(h(TimelineOverview, overviewPropsOf([heavy, upBig, downSmall], { mode: 'delta' })))
      assertElementText(m2.container, '.lc-axis-top', '+420')
      assertElementText(m2.container, '.lc-axis-q3', '+315')
      assertElementText(m2.container, '.lc-axis-mid', '+210')
      assertElementText(m2.container, '.lc-axis-q1', '+105')
      assertElementText(m2.container, '.lc-axis-bot', '0')
      await m2.unmount()
    })
  })

  describe('TimelineOverview metric curve', () => {
    const reqs = [req(1, { turn: 1, step: 0, activeMs: 1000 }), req(2, { turn: 1, step: 1 }), req(3, { turn: 1, step: 2, activeMs: 2000 }), req(4, { turn: 1, step: 3, activeMs: 500 })]

    test('the curve rides record positions, breaks on missing stamps, dots lone points', async () => {
      const m = await mount(h(TimelineOverview, overviewPropsOf(reqs, { metric: 'duration' })))
      const svg = query(m.container, '.lc-fit-svg')
      assert.equal(svg.getAttribute('viewBox'), '0 0 3 112')
      const lines = queryAll(svg, 'polyline:not(.lc-dur-halo)')
      assert.equal(lines.length, 1)
      assert.equal(lines[0].getAttribute('points'), '2,0 3,84')
      assertElementCount(svg, '.lc-dur-halo', 2)
      const dot = queryAll(svg, 'circle').find(c => c.getAttribute('r') === '2')
      assert.ok(dot !== undefined)
      assert.equal(dot.getAttribute('cx'), '0')
      assert.equal(dot.getAttribute('cy'), '56')
      assertElementText(m.container, '.lc-axis-r .lc-axis-top', '2.0s')
      assertElementText(m.container, '.lc-axis-r .lc-axis-q1', '500ms')
      await m.unmount()

      const unstamped = await mount(h(TimelineOverview, overviewPropsOf([req(1), req(2)], { metric: 'duration' })))
      assertElementText(unstamped.container, '.lc-axis-r .lc-axis-top', '—')
      assertElementCount(unstamped.container, 'polyline', 0, 'no stamps: the curve is absent')
      assertElementCount(unstamped.container, 'polygon', 6, 'the bands still paint')
      await unstamped.unmount()
    })

    test('tps and cache metrics label the right axis and the tip', async () => {
      const metricReqs = [req(1, { tps: 20, prompt: 100, cacheRead: 50 }), req(2, { tps: 40, prompt: 100, cacheRead: 100 })]
      const tps = await mount(h(TimelineOverview, overviewPropsOf(metricReqs, { metric: 'tps', hoveredSeq: 2 })))
      assertElementAttribute(tps.container, '.lc-axis-r', 'title', kit.t('timeline.tps'))
      assertElementText(tps.container, '.lc-axis-r .lc-axis-top', '40')
      assertElementText(tps.container, '.lc-axis-r .lc-axis-mid', '20')
      assert.equal(queryAll(query(tps.container, '.lc-chart-tip'), 'span').at(-1)?.textContent, kit.t('detail.tps', { n: '40.0' }))
      await tps.unmount()

      const cache = await mount(h(TimelineOverview, overviewPropsOf(metricReqs, { metric: 'cache', hoveredSeq: 2 })))
      assertElementAttribute(cache.container, '.lc-axis-r', 'title', kit.t('timeline.cacheAxis'))
      assertElementText(cache.container, '.lc-axis-r .lc-axis-top', '100%')
      assert.equal(queryAll(query(cache.container, '.lc-chart-tip'), 'span').at(-1)?.textContent, kit.t('detail.cache', { n: '100.00' }))
      await cache.unmount()
    })

    test('no metric draws no curve and frees the axis gutter', async () => {
      const m = await mount(h(TimelineOverview, overviewPropsOf([req(1, { activeMs: 1000 }), req(2, { activeMs: 2000 })], { metric: null })))
      assertElementMissing(m.container, '.lc-axis-r')
      assertElementCount(m.container, 'polyline', 0)
      await m.unmount()
    })
  })

  describe('TimelineOverview category focus', () => {
    test('plots the focused band rescaled to its own max; an unknown key degrades', async () => {
      const r1 = req(1, { turn: 1, step: 0 })
      const r2 = req(2, { turn: 1, step: 1, tool: 120, total: 600 })
      const m = await mount(h(TimelineOverview, overviewPropsOf([r1, r2], { focusCat: 'tool' })))
      assertElementText(m.container, '.lc-axis-top', '120')
      const polys = queryAll(m.container, 'polygon')
      assert.equal(polys.length, 1)
      assert.equal(polys[0].getAttribute('data-cat'), 'tool')
      assert.equal(polys[0].getAttribute('points'), '0,56 1,0 1,112 0,112')
      await m.unmount()

      const m2 = await mount(h(TimelineOverview, overviewPropsOf([r1, r2], { focusCat: 'nope' })))
      assertElementText(m2.container, '.lc-axis-top', '600')
      assertElementCount(m2.container, 'polygon', 6)
      await m2.unmount()

      const hover = await mount(h(TimelineOverview, overviewPropsOf([r1, r2], { hoverCat: 'tools' })))
      assertElementAttribute(hover.container, '.lc-chart', 'data-catdim', 'tools', 'the shared category hover rides the container attribute')
      await hover.update(h(TimelineOverview, overviewPropsOf([r1, r2])))
      assert.equal(query(hover.container, '.lc-chart').hasAttribute('data-catdim'), false)
      await hover.unmount()
    })
  })

  describe('TimelineOverview entrance rise', () => {
    test('remounts the fit chart when the focus, granularity, or mode switches so the rise replays', async () => {
      const r1 = req(1, { turn: 1, step: 0 })
      const r2 = req(2, { turn: 1, step: 1, system: 300, tools: 150, user: 90, inject: 60, skill: 30, assistant: 120, tool: 180, total: 930 })
      const r3 = req(3, { turn: 2, step: 0, system: 320, tools: 160, user: 100, inject: 70, skill: 40, assistant: 130, tool: 190, total: 1010 })
      const m = await mount(h(TimelineOverview, overviewPropsOf([r1, r2])))
      const chart = (): HTMLElement => query(m.container, '.lc-fit-svg')
      const apply = async (over: Partial<TimelineOverviewProps> = {}, requests = [r1, r2]): Promise<HTMLElement> => {
        await m.update(h(TimelineOverview, overviewPropsOf(requests, over)))
        return chart()
      }
      const initial = chart()
      assert.equal(await apply({ focusCat: 'nope' }), initial, 'an invalid focus leaves the chart unchanged')
      const focused = await apply({ focusCat: 'tool' })
      assert.notEqual(focused, initial)
      assert.match(focused.getAttribute('class')!, /\blc-bar-in\b/)
      const switched = await apply({ focusCat: 'system' })
      assert.notEqual(switched, focused)
      const cleared = await apply()
      assert.notEqual(cleared, switched)
      const turned = await apply({ granularity: 'turn' })
      assert.notEqual(turned, cleared)
      const delta = await apply({ granularity: 'turn', mode: 'delta' })
      assert.notEqual(delta, turned)
      await apply({ granularity: 'turn', mode: 'delta', metric: 'tps' })
      assertElementAttribute(m.container, '.lc-axis-r', 'title', kit.t('timeline.tps'), 'the metric switch repaints in place')
      assert.equal(await apply({ granularity: 'turn', mode: 'delta' }, [r1, r2, r3]), delta, 'an appended step extends the ribbon in place')
      await m.unmount()
    })
  })

  describe('TimelineOverview flags and markers', () => {
    test('plants poles at the record quartiles and the full span (step granularity)', async () => {
      const m = await mount(h(TimelineOverview, overviewPropsOf(steps(47))))
      const flags = queryAll(m.container, '.lc-timeline-flag')
      assert.equal(flags.length, 4)
      const idx = [12, 23, 35]
      flags.slice(0, 3).forEach((f, i) => {
        assert.ok(Math.abs(parseFloat(f.style.left) - (idx[i] / 46) * 100) < 1e-9, f.style.left)
      })
      assert.equal(flags[3].style.left, 'calc(100% - 1px)')
      assert.deepEqual(
        flags.map(f => query(f, '.lc-timeline-flag-label').textContent),
        ['13', '24', '36', '47'],
      )
      await m.unmount()
    })

    test('short logs keep the collapsed-at-start pole out but keep the full-span pole', async () => {
      const two = await mount(h(TimelineOverview, overviewPropsOf(steps(2))))
      const flag = query(two.container, '.lc-timeline-flag')
      assertElementText(flag, '.lc-timeline-flag-label', '2')
      assert.equal(flag.style.left, 'calc(100% - 1px)')
      await two.unmount()
      const three = await mount(h(TimelineOverview, overviewPropsOf(steps(3))))
      const flags = queryAll(three.container, '.lc-timeline-flag')
      assert.deepEqual(
        flags.map(f => query(f, '.lc-timeline-flag-label').textContent),
        ['2', '3'],
      )
      assert.equal(flags[0].style.left, '50%')
      await three.unmount()
      const one = await mount(h(TimelineOverview, overviewPropsOf([req(1, { turn: 1, step: 0 })])))
      assertElementCount(one.container, '.lc-timeline-flag', 0)
      await one.unmount()
    })

    test('a turn-less history falls back to turn zero on the flag axis and the strip labels', async () => {
      const records = [1, 2, 3].map(seq => ({ ...req(seq), turn: undefined }))
      const m = await mount(h(TimelineOverview, overviewPropsOf(records, { granularity: 'turn' })))
      assertElementTexts(m.container, '.lc-timeline-flag-label', ['0', '0'])
      assertElementTexts(m.container, '.lc-turn-label', ['0'])
      await m.unmount()
    })

    test('turn poles and strip blocks share the absolute, equal-width turn axis rather than step-span widths', async () => {
      const m = await mount(h(TimelineOverview, overviewPropsOf(aggregateByTurn(steps(10, 2)), { granularity: 'turn' })))
      const flags = queryAll(m.container, '.lc-timeline-flag')
      assert.equal(flags.length, 4)
      flags.slice(0, 3).forEach((f, i) => {
        assert.ok(Math.abs(parseFloat(f.style.left) - ((i + 1) / 4) * 100) < 1e-9, f.style.left)
      })
      assert.equal(flags[3].style.left, 'calc(100% - 1px)')
      assert.deepEqual(
        flags.map(f => query(f, '.lc-timeline-flag-label').textContent),
        ['2', '3', '4', '5'],
      )
      assertElementTexts(m.container, '.lc-turn-label', ['1', '2', '3', '4', '5'])
      const blocks = queryAll(m.container, '.lc-turn')
      assert.equal(blocks.length, 5)
      assert.deepEqual(
        blocks.map(b => b.style.flexGrow),
        ['1', '1', '1', '1', '1'],
      )
      await m.unmount()

      const wideTail = [req(1, { turn: 1, step: 0 }), req(2, { turn: 2, step: 0 }), ...Array.from({ length: 50 }, (_, i) => req(3 + i, { turn: 3, step: i }))]
      const tail = await mount(h(TimelineOverview, overviewPropsOf(aggregateByTurn(wideTail), { granularity: 'turn' })))
      assertElementTexts(tail.container, '.lc-timeline-flag-label', ['2', '3'])
      assert.equal(queryAll(tail.container, '.lc-timeline-flag')[1].style.left, 'calc(100% - 1px)')
      assert.deepEqual(
        queryAll(tail.container, '.lc-turn').map(b => b.style.flexGrow),
        ['1', '1', '1'],
      )
      assertElementTexts(tail.container, '.lc-turn-label', ['1', '2', '3'])
      await tail.unmount()
      const tailSteps = await mount(h(TimelineOverview, overviewPropsOf(wideTail)))
      assertElementTexts(tailSteps.container, '.lc-turn-label', ['3'], 'only the wide tail turn has room for its label')
      await tailSteps.unmount()

      const absolutes = aggregateByTurn([301, 302, 303, 304, 305].map((turn, i) => req(i + 1, { turn, step: 0 })))
      const absoluteMount = await mount(h(TimelineOverview, overviewPropsOf(absolutes, { granularity: 'turn' })))
      assertElementTexts(absoluteMount.container, '.lc-timeline-flag-label', ['302', '303', '304', '305'])
      assertElementTexts(absoluteMount.container, '.lc-turn-label', ['301', '302', '303', '304', '305'])
      await absoluteMount.unmount()
    })
  })

  describe('TimelineOverview pointer interaction', () => {
    const reqs = [1, 2, 3, 4, 5].map(i => req(i, { turn: 1, step: i - 1 }))

    test('mousemove picks the nearest record, dedupes repeats, lights the band under the pointer, and clears on leave', async () => {
      const spies = { select: [] as (number | null)[], hover: [] as (number | null)[], hoverTurn: [] as (number | null)[], pickTurn: [] as number[] }
      const m = await mount(
        h(
          TimelineOverview,
          overviewPropsOf(reqs, {
            onSelect: s => {
              spies.select.push(s)
            },
            onHover: s => {
              spies.hover.push(s)
            },
            onHoverTurn: t => {
              spies.hoverTurn.push(t)
            },
            onPickTurn: t => {
              spies.pickTurn.push(t)
            },
          }),
        ),
      )
      const surface = query(m.container, '.lc-chart')
      stubSurfaceRect(surface)
      await moveX(surface, 200)
      await moveX(surface, 210)
      await moveX(surface, 399)
      await moveX(surface, -100)
      assert.deepEqual(spies.hover, [3, 5, 1])
      await unhover(surface)
      assert.deepEqual(spies.hover, [3, 5, 1, null])
      await m.unmount()

      const unmeasured = { hover: [] as (number | null)[] }
      const zeroWidth = await mount(
        h(
          TimelineOverview,
          overviewPropsOf(reqs, {
            onHover: s => {
              unmeasured.hover.push(s)
            },
          }),
        ),
      )
      await moveX(query(zeroWidth.container, '.lc-chart'), 300)
      assert.deepEqual(unmeasured.hover, [1], 'a zero-width rect picks the first record')
      await zeroWidth.unmount()

      const lone = { hover: [] as (number | null)[], select: [] as (number | null)[] }
      const single = await mount(
        h(
          TimelineOverview,
          overviewPropsOf([req(1)], {
            onHover: s => {
              lone.hover.push(s)
            },
            onSelect: s => {
              lone.select.push(s)
            },
          }),
        ),
      )
      const loneSurface = query(single.container, '.lc-chart')
      stubSurfaceRect(loneSurface)
      await moveX(loneSurface, 400)
      await clickX(loneSurface, 400)
      assert.deepEqual(lone.hover, [1], 'a single record keeps the far edge on its only record')
      assert.deepEqual(lone.select, [1])
      await single.unmount()

      const band = { hover: [] as (number | null)[] }
      const banded = await mount(
        h(
          TimelineOverview,
          overviewPropsOf(reqs, {
            onHover: s => {
              band.hover.push(s)
            },
          }),
        ),
      )
      const bandSurface = query(banded.container, '.lc-chart')
      stubSurfaceRect(bandSurface)
      await moveXY(bandSurface, 200, 48)
      assert.equal(bandSurface.getAttribute('data-catdim'), 'tool', 'the band under the pointer lights its whole category')
      await moveXY(bandSurface, 200, 138)
      assert.equal(bandSurface.getAttribute('data-catdim'), 'system')
      await moveXY(bandSurface, 200, 74)
      assert.equal(bandSurface.getAttribute('data-catdim'), 'inject', 'the zero-width skill band is never hit-tested; its neighbour answers')
      assert.deepEqual(band.hover, [3])
      await unhover(bandSurface)
      assert.equal(bandSurface.hasAttribute('data-catdim'), false)
      assert.deepEqual(band.hover, [3, null])
      await banded.unmount()
    })

    test('the pointer tracks locally without waiting for the parent hover', async () => {
      const m = await mount(h(TimelineOverview, overviewPropsOf(reqs)))
      const surface = query(m.container, '.lc-chart')
      stubSurfaceRect(surface)
      await moveX(surface, 200)
      assert.equal(query(m.container, '.lc-fit-cursor').style.left, '50%')
      assertElementText(query(m.container, '.lc-chart-tip'), 'span', kit.t('tip.step', { t: 1, s: 2, n: 5 }))
      await moveX(surface, 120)
      assert.equal(query(m.container, '.lc-fit-cursor').style.left, '25%')
      await unhover(surface)
      assertElementCount(m.container, '.lc-fit-cursor', 0)
      assertElementCount(m.container, '.lc-chart-tip', 0)
      await m.unmount()
    })

    test('clicking a band opens its category and still pins the record', async () => {
      const spies = { cat: [] as string[], select: [] as (number | null)[] }
      const m = await mount(
        h(
          TimelineOverview,
          overviewPropsOf(reqs, {
            onPickCat: (c, seq) => {
              spies.cat.push(`${c}:${seq}`)
            },
            onSelect: s => {
              spies.select.push(s)
            },
          }),
        ),
      )
      const surface = query(m.container, '.lc-chart')
      stubSurfaceRect(surface)
      await clickXY(surface, 200, 48)
      assert.deepEqual(spies.cat, ['tool:3'])
      assert.deepEqual(spies.select, [3])
      await clickXY(surface, 200, 0)
      assert.deepEqual(spies.cat, ['tool:3'])
      assert.deepEqual(spies.select, [3, 3])

      await m.update(
        h(
          TimelineOverview,
          overviewPropsOf(reqs, {
            selectedSeq: 3,
            onPickCat: (c, seq) => {
              spies.cat.push(`${c}:${seq}`)
            },
            onSelect: s => {
              spies.select.push(s)
            },
          }),
        ),
      )
      await clickXY(surface, 200, 30)
      assert.deepEqual(spies.select, [3, 3, null])
      await m.update(
        h(
          TimelineOverview,
          overviewPropsOf(reqs, {
            onPickCat: (c, seq) => {
              spies.cat.push(`${c}:${seq}`)
            },
            onSelect: s => {
              spies.select.push(s)
            },
          }),
        ),
      )
      await clickXY(surface, 10, 0)
      assert.deepEqual(spies.select, [3, 3, null, 1], 'a fresh record pins')
      await m.unmount()

      const r1 = req(1, { user: 200, tools: 0, inject: 0, assistant: 0, tool: 0, total: 300 })
      const r2 = req(2, { tools: 0, user: 0, inject: 0, assistant: 0, tool: 0, total: 100 })
      const interpolated = await mount(h(TimelineOverview, overviewPropsOf([r1, r2])))
      const interpolatedSurface = query(interpolated.container, '.lc-chart')
      stubSurfaceRect(interpolatedSurface)
      await moveXY(interpolatedSurface, 100, 28)
      assert.equal(interpolatedSurface.hasAttribute('data-catdim'), false)
      await moveXY(interpolatedSurface, 300, 96)
      assert.equal(interpolatedSurface.getAttribute('data-catdim'), 'user')
      await interpolated.unmount()
    })

    test('delta ribbons resolve their categories in the positive stack', async () => {
      const m = await mount(h(TimelineOverview, overviewPropsOf([deltaBase, deltaGrown, deltaBase], { mode: 'delta' })))
      const surface = query(m.container, '.lc-chart')
      stubSurfaceRect(surface)
      await moveXY(surface, 200, 40)
      assert.equal(surface.getAttribute('data-catdim'), 'tool')
      await moveXY(surface, 200, 146)
      assert.equal(surface.getAttribute('data-catdim'), 'system')
      await moveXY(surface, 200, 88)
      assert.equal(surface.getAttribute('data-catdim'), 'inject')
      await m.unmount()
    })

    test('a lit band replaces the other-turn wash; empty space keeps it', async () => {
      const m = await mount(h(TimelineOverview, overviewPropsOf(reqs, { activeTurn: 1 })))
      const surface = query(m.container, '.lc-chart')
      stubSurfaceRect(surface)
      assertElementCount(m.container, '.lc-fit-wash', 2)
      await moveXY(surface, 200, 48)
      assertElementCount(m.container, '.lc-fit-wash', 0)
      await moveXY(surface, 200, 0)
      assertElementCount(m.container, '.lc-fit-wash', 2)
      assert.equal(surface.hasAttribute('data-catdim'), false)
      await m.update(h(TimelineOverview, overviewPropsOf(reqs, { activeTurn: 1, focusCat: 'tool' })))
      await moveXY(surface, 200, 48)
      assertElementCount(m.container, '.lc-fit-wash', 0)
      assert.equal(surface.getAttribute('data-catdim'), 'tool')
      await m.unmount()
    })

    test('the hovered record drives the tip, the brand rule, and the selection pin', async () => {
      const m = await mount(h(TimelineOverview, overviewPropsOf(reqs)))
      assertElementCount(m.container, '.lc-chart-tip', 0)
      assertElementCount(m.container, '.lc-fit-cursor', 0)

      await m.update(h(TimelineOverview, overviewPropsOf(reqs, { hoveredSeq: 3 })))
      const tip = query(m.container, '.lc-chart-tip')
      assertElementTexts(tip, 'span', [kit.t('tip.step', { t: 1, s: 2, n: 5 }), kit.t('tip.total', { n: '300' })])
      assert.equal(tip.style.transform, 'translate(200px, 0)')
      const cursor = query(m.container, '.lc-fit-cursor')
      assert.equal(cursor.style.left, '50%')

      await m.update(h(TimelineOverview, overviewPropsOf(reqs, { hoveredSeq: 3, selectedSeq: 1 })))
      const cursors = queryAll(m.container, '.lc-fit-cursor')
      assert.equal(cursors.length, 2)
      assert.match(cursors[0].className, /lc-fit-cursor/)
      assert.match(cursors[1].className, /lc-fit-pin/)
      assert.equal(cursors[1].style.left, '0%')

      await m.update(h(TimelineOverview, overviewPropsOf(reqs, { hoveredSeq: 999, selectedSeq: 999 })))
      assertElementCount(m.container, '.lc-chart-tip', 0)
      assertElementCount(m.container, '.lc-fit-cursor', 0)
      await m.unmount()
    })

    test('tip rows follow the granularity, mode, focus and duration state', async () => {
      const aggs = aggregateByTurn([req(1, { turn: 1, step: 0 }), req(2, { turn: 1, step: 1 }), req(3, { turn: 2, step: 0 })])
      const m1 = await mount(h(TimelineOverview, overviewPropsOf(aggs, { granularity: 'turn', hoveredSeq: 2 })))
      assertElementTexts(query(m1.container, '.lc-chart-tip'), 'span', [kit.t('tip.turn', { t: 1, n: 2 }), kit.t('tip.total', { n: '300' })])
      await m1.update(h(TimelineOverview, overviewPropsOf(aggs, { granularity: 'turn', hoveredSeq: 3 })))
      assertElementText(query(m1.container, '.lc-chart-tip'), 'span', kit.t('tip.turn1', { t: 2 }))
      await m1.unmount()

      const grew = req(2, { turn: 1, step: 1, system: 200, tools: 100, user: 60, inject: 40, assistant: 80, tool: 120, total: 600 })
      const m2 = await mount(h(TimelineOverview, overviewPropsOf([req(1), grew], { mode: 'delta', hoveredSeq: 2 })))
      assert.ok(query(m2.container, '.lc-chart-tip').textContent.includes(kit.t('tip.delta', { n: '+300' })))
      await m2.update(h(TimelineOverview, overviewPropsOf([grew, req(4)], { mode: 'delta', hoveredSeq: 4 })))
      assert.ok(query(m2.container, '.lc-chart-tip').textContent.includes(kit.t('tip.delta', { n: '-300' })))
      await m2.unmount()

      const m3 = await mount(h(TimelineOverview, overviewPropsOf([req(1, { activeMs: 2000 }), grew], { metric: 'duration', hoveredSeq: 1 })))
      assert.ok(query(m3.container, '.lc-chart-tip').textContent.includes(kit.t('tip.duration', { n: '2.0s' })))
      await m3.update(h(TimelineOverview, overviewPropsOf([req(1), grew], { focusCat: 'tool', hoveredSeq: 1 })))
      assert.ok(query(m3.container, '.lc-chart-tip').textContent.includes(kit.t('tip.cat', { cat: kit.catLabel('tool'), n: '60' })))
      await m3.unmount()

      const m4 = await mount(h(TimelineOverview, overviewPropsOf([req(9, { turn: undefined, step: undefined })], { hoveredSeq: 9 })))
      assertElementText(query(m4.container, '.lc-chart-tip'), 'span', kit.t('tip.step', { t: 0, s: 0, n: 1 }))
      await m4.unmount()
    })
  })

  describe('TimelineOverview turn strip', () => {
    const reqs = [1, 2, 3, 4, 5, 6].map(i => req(i, { turn: Math.ceil(i / 3), step: (i - 1) % 3 }))

    test('fit-width labels follow block width instead of quartile position', async () => {
      const counts = [70, 1, 1, 20, 5, 3]
      const list: RequestRecord[] = []
      counts.forEach((count, gi) => {
        for (let i = 0; i < count; i++) list.push(req(list.length + 1, { turn: gi + 1, step: i }))
      })
      const m = await mount(h(TimelineOverview, overviewPropsOf(list)))
      assert.deepEqual(
        queryAll(m.container, '.lc-turn').map(b => b.style.flexGrow),
        counts.map(String),
      )
      assertElementTexts(m.container, '.lc-turn-label', ['1', '4', '5', '6'])
      await m.unmount()
    })

    test('the active turn washes the plot outside its range and relays strip hover and clicks', async () => {
      const spies = { hoverTurn: [] as (number | null)[], pickTurn: [] as number[] }
      const handlers = {
        onHoverTurn: (t: number | null) => {
          spies.hoverTurn.push(t)
        },
        onPickTurn: (t: number) => {
          spies.pickTurn.push(t)
        },
      }
      const m = await mount(h(TimelineOverview, overviewPropsOf(reqs, { activeTurn: 1, ...handlers })))
      assert.match(query(m.container, '.lc-chart-scroll').className, /lc-chart-dim/)
      const washes = queryAll(m.container, '.lc-fit-wash')
      assert.equal(washes.length, 2)
      assert.equal(washes[0].style.width, '0%')
      assert.equal(washes[1].style.width, '50%')
      assert.match(query(m.container, '.lc-turn').className, /lc-turn-on/)

      await m.update(h(TimelineOverview, overviewPropsOf(reqs, { activeTurn: 2, ...handlers })))
      const washes2 = queryAll(m.container, '.lc-fit-wash')
      assert.equal(washes2[0].style.width, '50%')
      assert.equal(washes2[1].style.width, '0%')
      assert.match(queryAll(m.container, '.lc-turn')[1].className, /lc-turn-on/)

      await m.update(h(TimelineOverview, overviewPropsOf(reqs, { activeTurn: 999, ...handlers })))
      assertElementCount(m.container, '.lc-fit-wash', 0)
      assertElementCount(m.container, '.lc-turn-on', 0)

      await hover(query(m.container, '.lc-turn'))
      assert.deepEqual(spies.hoverTurn, [1])
      await click(query(m.container, '.lc-turn'))
      assert.deepEqual(spies.pickTurn, [1])
      await unhover(query(m.container, '.lc-turns'))
      assert.deepEqual(spies.hoverTurn, [1, null])
      await m.unmount()
    })
  })

  describe('TimelineOverview keyboard picks', () => {
    test('arrows walk the records, Enter and Space pin the cursor record, and turn chips pick turns', async () => {
      const pickedSeqs: Array<number | null> = []
      const turns: number[] = []
      const m = await mount(
        h(
          TimelineOverview,
          overviewPropsOf([req(1, { turn: 1, step: 0 }), req(2, { turn: 1, step: 1 }), req(3, { turn: 2, step: 0 })], {
            onSelect: (seq: number | null) => {
              pickedSeqs.push(seq)
            },
            onPickTurn: turn => {
              turns.push(turn)
            },
          }),
        ),
      )
      const chart = query(m.container, '.lc-chart')
      assert.equal(chart.getAttribute('role'), 'button')
      await act(async () => {
        chart.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      })
      await act(async () => {
        chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      })
      await act(async () => {
        chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
      })
      await act(async () => {
        chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
      })
      await act(async () => {
        chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }))
      })
      await act(async () => {
        chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
      assert.deepEqual(pickedSeqs.slice(), [1])
      await m.update(
        h(
          TimelineOverview,
          overviewPropsOf([req(1, { turn: 1, step: 0 }), req(2, { turn: 1, step: 1 }), req(3, { turn: 2, step: 0 })], {
            selectedSeq: 3,
            onSelect: (seq: number | null) => {
              pickedSeqs.push(seq)
            },
            onPickTurn: turn => {
              turns.push(turn)
            },
          }),
        ),
      )
      await act(async () => {
        query(m.container, '.lc-chart').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
      assert.deepEqual(pickedSeqs.slice(), [1, 1])
      await act(async () => {
        chart.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
      })
      assert.deepEqual(pickedSeqs.slice(), [1, 1, 1])
      await act(async () => {
        chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
      })
      await act(async () => {
        chart.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
      })
      const chartTurns = queryAll(m.container, '.lc-turn')
      await act(async () => {
        chartTurns[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
      })
      await act(async () => {
        chartTurns[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
      await act(async () => {
        chartTurns[1].dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
      })
      assert.deepEqual(turns, [2, 2])
      const picked = await mount(
        h(
          TimelineOverview,
          overviewPropsOf([req(1, { turn: 1, step: 0 })], {
            hoveredSeq: 1,
            onSelect: (seq: number | null) => {
              pickedSeqs.push(seq)
            },
          }),
        ),
      )
      const pickedChart = query(picked.container, '.lc-chart')
      await act(async () => {
        pickedChart.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
      assert.deepEqual(pickedSeqs.slice(), [1, 1, 1, 1])
      await picked.unmount()

      const pinned = await mount(
        h(
          TimelineOverview,
          overviewPropsOf([req(1, { turn: 1, step: 0 }), req(2, { turn: 1, step: 1 })], {
            selectedSeq: 2,
            onSelect: (seq: number | null) => {
              pickedSeqs.push(seq)
            },
          }),
        ),
      )
      await act(async () => {
        query(pinned.container, '.lc-chart').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
      assert.deepEqual(pickedSeqs.slice(), [1, 1, 1, 1, null])
      await pinned.unmount()
      await m.unmount()
    })
  })
})
