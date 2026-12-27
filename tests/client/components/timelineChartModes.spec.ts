// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {createElement as h, act} from 'react'
import {describe, test} from 'vitest'
import {CATS, CAT_COLOR} from '../../../src/client/categories'
import {RISE_CAP} from '../../../src/client/components/timelineChart'
import {capDnaRuns, snapDnaRuns} from '../../../src/client/components/timelineDnaBars'
import {aggregateByTurn} from '../../../src/client/components/timelineModel'
import {DNA_DELTA_GAP_PX, chronologicalDeltaBandsOf, dnaDeltaGapLayoutOf, timelineBandsOf, type TimelineBand} from '../../../src/client/dna'
import {assemble} from '../../../src/shared/assemble'
import {type RequestRecord, type SurfaceNode} from '../../../src/shared/types'
import {assertElementHasClasses, assertElementCount, assertElementExists, assertElementText, assertElementTexts, click, hover, mount, query, queryAll, unhover, flush} from '../helpers/kit'
import {CHART_H, TimelineChart, assertColor, bars, kit, makeSpies, propsOf, req, viewport} from './timelineChartHarness'

describe('timelineChartModes', () => {
  describe('TimelineChart empty history', () => {
    test('renders the chart frame with no bars and no turn blocks; a zero-only history keeps the unit scale', async () => {
      const m = await mount(h(TimelineChart, propsOf([])))
      assert.equal(bars(m.container).length, 0)
      assertElementCount(m.container, '.lc-turn', 0)
      assert.deepEqual(
        ['top', 'q3', 'mid', 'q1', 'bot'].map(k => query(m.container, `.lc-axis-${k}`).textContent),
        ['1', '1', '1', '0', '0'],
      )
      for (const grid of ['mid', 'q3', 'q1', 'zero']) assertElementExists(m.container, `.lc-grid-${grid}`, `the ${grid} grid line renders`)
      await m.unmount()

      const zero = req(1, {turn: 1, step: 0, system: 0, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0, total: 0})
      const zeroMount = await mount(h(TimelineChart, propsOf([zero])))
      assertElementText(zeroMount.container, '.lc-axis-top', '1', 'maxTotal floors at 1')
      assertElementCount(bars(zeroMount.container)[0], '.lc-bar-stack > div', 0)
      await zeroMount.unmount()
    })
  })

  describe('TimelineChart entrance rise cap', () => {
    test('a log longer than the cap rises only over its newest columns, while a short log cascades fully', async () => {
      const reqs: RequestRecord[] = []
      for (let i = 0; i < RISE_CAP + 10; i++) reqs.push(req(i + 1, {turn: 1, step: i}))
      const m = await mount(h(TimelineChart, propsOf(reqs)))
      const stacks = queryAll(m.container, '.lc-bar-stack')
      assert.equal(stacks.length, RISE_CAP + 10)
      const risers = stacks.filter(s => s.className.includes('animate-lc-bar-in'))
      assert.equal(risers.length, RISE_CAP)
      assert.deepEqual(
        stacks.slice(0, 10).map(s => s.className.includes('animate-lc-bar-in')),
        new Array<boolean>(10).fill(false),
      )
      assert.deepEqual(
        stacks.slice(10).map(s => s.className.includes('animate-lc-bar-in')),
        new Array<boolean>(RISE_CAP).fill(true),
      )
      assert.equal(stacks[10].style.getPropertyValue('--lc-i'), '0')
      await m.unmount()

      const short = await mount(h(TimelineChart, propsOf([req(1, {turn: 1, step: 0}), req(2, {turn: 1, step: 1}), req(3, {turn: 2, step: 0})])))
      assert.deepEqual(
        queryAll(short.container, '.lc-bar-stack').map(s => s.className.includes('animate-lc-bar-in')),
        [true, true, true],
      )
      await short.unmount()

      const dnaReqs: RequestRecord[] = []
      const bands: TimelineBand[][] = []
      for (let i = 0; i < RISE_CAP + 5; i++) {
        const tokens = 100 + i
        dnaReqs.push(req(i + 1, {turn: 1, step: i, total: tokens}))
        bands.push([{key: 'sys', cat: 'system', tokens, off: 0, color: '#123456'}])
      }
      const total = await mount(h(TimelineChart, propsOf(dnaReqs, {dna: bands})))
      const totalDivs = queryAll(total.container, '.lc-bar-dna')
      assert.equal(totalDivs.length, RISE_CAP + 5)
      assert.equal(totalDivs.filter(d => d.className.includes('animate-lc-bar-in')).length, RISE_CAP)
      await total.unmount()
      const delta = await mount(h(TimelineChart, propsOf(dnaReqs, {dna: bands, mode: 'delta'})))
      const deltaDivs = queryAll(delta.container, '.lc-bar-dna')
      assert.equal(deltaDivs.length, RISE_CAP + 4, 'the DNA and DNA+delta interiors obey the same cap')
      assert.equal(deltaDivs.filter(d => d.className.includes('animate-lc-bar-in')).length, RISE_CAP)
      await delta.unmount()
    })
  })

  describe('TimelineChart step granularity, total mode', () => {
    test('stacks per-category segments in CATS order with real colors and proportional px heights, plotting raw fold figures', async () => {
      const r1 = req(1, {turn: 1, step: 0, skill: 40, total: 340})
      const r2 = req(2, {turn: 1, step: 1, system: 200, tools: 100, user: 60, inject: 40, skill: 60, assistant: 80, tool: 120, total: 660})
      const r3 = req(3, {turn: undefined, step: 0, user: 0, total: 280})
      const m = await mount(h(TimelineChart, propsOf([r1, r2, r3])))

      const bs = bars(m.container)
      assert.deepEqual(
        bs.map(b => b.getAttribute('data-seq')),
        ['1', '2', '3'],
      )

      const segs1 = queryAll(bs[0], '.lc-bar-stack > div')
      assert.equal(segs1.length, 7)
      for (let i = 0; i < CATS.length; i++) assertColor(segs1[i].style.background, CATS[i].color)
      assert.equal(segs1[0].style.height, `${Math.round((100 / 660) * CHART_H)}px`)
      assert.equal(segs1[4].style.height, `${Math.round((40 / 660) * CHART_H)}px`)
      assert.equal(segs1[6].style.height, `${Math.round((60 / 660) * CHART_H)}px`)
      const segs2 = queryAll(bs[1], '.lc-bar-stack > div')
      assert.equal(segs2[0].style.height, `${Math.round((200 / 660) * CHART_H)}px`)

      const segs3 = queryAll(bs[2], '.lc-bar-stack > div')
      assert.equal(segs3.length, 5)
      assert.ok(![...segs3].some(s => s.style.background.includes('var(--color-green-500)')))

      assertElementText(m.container, '.lc-axis-top', '660')
      assertElementText(m.container, '.lc-axis-q3', '495')
      assertElementText(m.container, '.lc-axis-mid', '330')
      assertElementText(m.container, '.lc-axis-q1', '165')
      assertElementText(m.container, '.lc-axis-bot', '0')

      const turns = queryAll(m.container, '.lc-turn')
      assert.equal(turns[0].style.width, '30px')
      assert.equal(turns[1].style.width, '14px')
      assert.ok(turns[0].style.background.includes('var(--color-neutral-500) 12%'))
      assert.ok(turns[1].style.background.includes('var(--color-neutral-500) 26%'))
      assert.deepEqual(
        turns.map(t => t.textContent),
        ['1', '0'],
      )
      await m.unmount()

      const composition = {system: 200, tools: 100, user: 60, inject: 40, assistant: 80, tool: 120, total: 600}
      const rawReqs = [
        req(1, {turn: 1, step: 0, ...composition}),
        req(2, {turn: 1, step: 1, ...composition, prompt: 1200}),
        req(3, {turn: 2, step: 0, system: 0, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0, total: 0, prompt: 500}),
      ]
      const raw = await mount(h(TimelineChart, propsOf(rawReqs)))
      assertElementText(raw.container, '.lc-axis-top', '600')
      const rawBars = bars(raw.container)
      assert.equal(rawBars.length, 3)
      const rawSegs1 = queryAll(rawBars[0], '.lc-bar-stack > div')
      const rawSegs2 = queryAll(rawBars[1], '.lc-bar-stack > div')
      assert.equal(rawSegs1.length, 6)
      assert.deepEqual(
        rawSegs2.map(s => s.style.height),
        rawSegs1.map(s => s.style.height),
        'identical compositions plot identical heights regardless of the reported prompt',
      )
      assert.equal(rawSegs1[0].style.height, `${Math.round((200 / 600) * CHART_H)}px`)
      assertElementCount(rawBars[2], '.lc-bar-stack > div', 0)
      await raw.unmount()
    })
  })

  describe('TimelineChart delta mode', () => {
    const base = req(1, {turn: 1, step: 0})
    const grown = req(2, {turn: 1, step: 1, system: 110, tools: 60, user: 40, inject: 30, assistant: 50, tool: 70, total: 360})
    const shrunk = req(3, {turn: 2, step: 0, system: 90, tools: 40, user: 20, inject: 10, assistant: 30, tool: 50, total: 240})

    test('positive stacks fill the plot height and a shrinking step carries no arm', async () => {
      const m = await mount(h(TimelineChart, propsOf([base, grown, shrunk], {mode: 'delta'})))

      assertElementText(m.container, '.lc-axis-top', '+60')
      assertElementText(m.container, '.lc-axis-q3', '+45')
      assertElementText(m.container, '.lc-axis-q1', '+15')
      assertElementText(m.container, '.lc-axis-mid', '+30')
      assertElementText(m.container, '.lc-axis-bot', '0')
      assert.equal(query(m.container, '.lc-grid-zero').style.top, '')
      assertElementExists(m.container, '.lc-grid-q3')
      assertElementExists(m.container, '.lc-grid-q1')
      assertElementExists(m.container, '.lc-grid-mid')

      const bs = bars(m.container)
      assertElementCount(bs[0], '.lc-bar-up > div', 0)
      const up2 = queryAll(bs[1], '.lc-bar-up > div')
      assert.equal(up2.length, 6)
      assert.equal(up2[0].style.height, `${Math.round((10 * CHART_H) / 60)}px`)
      assertColor(up2[0].style.background, CATS[0].color)
      assertElementCount(bs[2], '.lc-bar-up > div', 0)
      assert.equal(query(bs[1], '.lc-bar-up').style.bottom, '0px')
      assertElementCount(m.container, '.lc-bar-down', 0)

      await m.update(h(TimelineChart, propsOf([base, grown, shrunk], {mode: 'delta', hoveredSeq: 2})))
      assertElementTexts(query(m.container, '.lc-chart-tip'), 'span', [kit.t('tip.step', {t: 1, s: 1, n: 2}), kit.t('tip.delta', {n: '+60'})])
      await m.update(h(TimelineChart, propsOf([base, grown, shrunk], {mode: 'delta', hoveredSeq: 3})))
      assert.ok(query(m.container, '.lc-chart-tip').textContent.includes(kit.t('tip.delta', {n: '-120'})))
      await m.update(h(TimelineChart, propsOf([base, grown, shrunk], {mode: 'delta', hoveredSeq: 1})))
      assert.ok(query(m.container, '.lc-chart-tip').textContent.includes(kit.t('tip.delta', {n: '0'})))
      await m.unmount()

      const zeroReq = req(9, {turn: 3, step: 0, system: 0, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0, total: 0})
      const baseReq = req(1, {turn: 1, step: 0})
      const up = await mount(h(TimelineChart, propsOf([zeroReq, baseReq], {mode: 'delta'})))
      assertElementText(up.container, '.lc-axis-top', '+300')
      assertElementText(up.container, '.lc-axis-q3', '+225')
      assertElementText(up.container, '.lc-axis-q1', '+75')
      assertElementText(up.container, '.lc-axis-mid', '+150')
      assertElementText(up.container, '.lc-axis-bot', '0')
      const upSegs = queryAll(bars(up.container)[1], '.lc-bar-up > div')
      assert.equal(upSegs.length, 6)
      assert.equal(upSegs[0].style.height, `${Math.round((100 * CHART_H) / 300)}px`)
      await up.unmount()
      const down = await mount(h(TimelineChart, propsOf([baseReq, zeroReq], {mode: 'delta'})))
      assertElementText(down.container, '.lc-axis-top', '0')
      assertElementText(down.container, '.lc-axis-q3', '0')
      assertElementText(down.container, '.lc-axis-q1', '0')
      assertElementText(down.container, '.lc-axis-mid', '0')
      assertElementText(down.container, '.lc-axis-bot', '0')
      assertElementCount(bars(down.container)[1], '.lc-bar-up > div', 0)
      assertElementCount(down.container, '.lc-bar-down', 0)
      await down.unmount()
    })

    test('the positive delta axis keeps its quarter marks', async () => {
      const flat = req(1, {turn: 1, step: 0, system: 0, tools: 30, user: 0, inject: 0, assistant: 0, tool: 0, total: 30})
      const mixed = req(2, {turn: 1, step: 1, system: 90, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0, total: 90})
      const m = await mount(h(TimelineChart, propsOf([flat, mixed], {mode: 'delta'})))
      assertElementText(m.container, '.lc-axis-top', '+90')
      assertElementText(m.container, '.lc-axis-q3', '+68')
      assertElementText(m.container, '.lc-axis-q1', '+23')
      assertElementText(m.container, '.lc-axis-mid', '+45')
      assertElementText(m.container, '.lc-axis-bot', '0')
      assertElementExists(m.container, '.lc-grid-q3')
      assertElementExists(m.container, '.lc-grid-q1')
      assertElementExists(m.container, '.lc-grid-mid')
      await m.unmount()
    })
  })

  describe('TimelineChart turn granularity', () => {
    const t1s0 = req(1, {turn: 1, step: 0})
    const t1s1 = req(2, {turn: 1, step: 1, total: 360})
    const t2s0 = req(3, {turn: 2, step: 0, total: 280})

    test('turn aggregates render one bar per turn with aggregated labels and turn-count tooltips, and the strip drives the turn callbacks', async () => {
      const agg = aggregateByTurn([t1s0, t1s1, t2s0])
      const m = await mount(h(TimelineChart, propsOf(agg, {granularity: 'turn'})))
      const bs = bars(m.container)
      assert.equal(bs.length, 2)
      const turns = queryAll(m.container, '.lc-turn')
      assert.deepEqual(
        turns.map(t => t.style.width),
        ['14px', '14px'],
      )
      assert.deepEqual(
        turns.map(t => t.textContent),
        ['1', '2'],
      )

      await m.update(h(TimelineChart, propsOf(agg, {granularity: 'turn', hoveredSeq: t1s1.seq})))
      assert.ok(query(m.container, '.lc-chart-tip').textContent.includes(kit.t('tip.turn', {t: 1, n: 2})))
      await m.update(h(TimelineChart, propsOf(agg, {granularity: 'turn', hoveredSeq: t2s0.seq})))
      assert.ok(query(m.container, '.lc-chart-tip').textContent.includes(kit.t('tip.turn1', {t: 2})))
      await m.unmount()

      const turnless = aggregateByTurn([req(10, {turn: undefined}), req(11, {turn: undefined})])
      const m2 = await mount(h(TimelineChart, propsOf(turnless, {granularity: 'turn', hoveredSeq: 11})))
      assert.ok(query(m2.container, '.lc-chart-tip').textContent.includes(kit.t('tip.turn', {t: 0, n: 2})))
      await m2.unmount()

      const m3 = await mount(h(TimelineChart, propsOf([req(20, {turn: undefined, step: 3})], {granularity: 'turn', hoveredSeq: 20})))
      assert.ok(query(m3.container, '.lc-chart-tip').textContent.includes(kit.t('tip.turn1', {t: 0})))
      await m3.unmount()

      const {spies, handlers} = makeSpies()
      const stripAgg = aggregateByTurn([t1s0, t1s1, t2s0])
      const strip = await mount(h(TimelineChart, propsOf(stripAgg, {...handlers, granularity: 'turn'})))
      const stripBlocks = queryAll(strip.container, '.lc-turn')
      await hover(stripBlocks[0])
      assert.deepEqual(spies.hoverTurn, [1])
      await click(stripBlocks[1])
      assert.deepEqual(spies.pickTurn, [2])
      await unhover(stripBlocks[0])
      assert.deepEqual(spies.hoverTurn, [1, null])
      await strip.update(h(TimelineChart, propsOf(stripAgg, {...handlers, granularity: 'turn', activeTurn: 1})))
      assertElementHasClasses(strip.container, '.lc-chart-scroll', ['lc-chart-dim'])
      const stripBars = bars(strip.container)
      assert.ok(stripBars[0].className.includes('lc-bar-in-turn'))
      assert.ok(!stripBars[1].className.includes('lc-bar-in-turn'))
      assert.ok(queryAll(strip.container, '.lc-turn')[0].className.includes('lc-turn-on'))
      assert.ok(!queryAll(strip.container, '.lc-turn')[1].className.includes('lc-turn-on'))
      await strip.update(h(TimelineChart, propsOf(stripAgg, {...handlers, granularity: 'turn', activeTurn: null})))
      assert.ok(!query(strip.container, '.lc-chart-scroll').className.includes('lc-chart-dim'))
      assert.ok(!bars(strip.container)[0].className.includes('lc-bar-in-turn'))
      await strip.unmount()
    })
  })

  describe('TimelineChart step flags', () => {
    test('every 5th step bar plants a flag labeled with its cumulative step number', async () => {
      const reqs = Array.from({length: 12}, (_, i) => req(i + 1, {turn: 1, step: i}))
      const m = await mount(h(TimelineChart, propsOf(reqs)))
      const flags = queryAll(m.container, '.lc-timeline-flag')
      assert.deepEqual(
        flags.map(f => f.textContent),
        ['5', '10'],
      )
      const bs = bars(m.container)
      assertElementCount(bs[0], '.lc-timeline-flag', 0)
      assertElementExists(bs[4], '.lc-timeline-flag')
      assertElementExists(bs[9], '.lc-timeline-flag')
      await m.unmount()

      const deltaReqs = Array.from({length: 6}, (_, i) => req(i + 1, {turn: 1, step: i}))
      const delta = await mount(h(TimelineChart, propsOf(deltaReqs, {mode: 'delta'})))
      assertElementTexts(delta.container, '.lc-timeline-flag', ['5'], 'delta mode keeps the flags')
      await delta.unmount()

      const turns = Array.from({length: 6}, (_, i) => req(i + 1, {turn: i + 1, step: 0}))
      const turnMount = await mount(h(TimelineChart, propsOf(aggregateByTurn(turns), {granularity: 'turn'})))
      assertElementCount(turnMount.container, '.lc-timeline-flag', 0, 'the turn strip numbers that grid')
      await turnMount.unmount()
    })
  })
})

describe('timelineChartDna', () => {
  describe('TimelineChart DNA mode', () => {
    const COLORS = Object.fromEntries(CATS.map(c => [c.key, c.color])) as Record<string, string>

    function dnaBands(spec: [string, string, number, SurfaceNode?][]): TimelineBand[] {
      let off = 0
      return spec.map(([key, cat, tokens, node]) => {
        const band = (node !== undefined ? {key, cat, tokens, off, color: COLORS[cat], node} : {key, cat, tokens, off, color: COLORS[cat]}) as TimelineBand
        off += tokens
        return band
      })
    }

    function stubBarRect(el: HTMLElement): void {
      el.getBoundingClientRect = () => ({top: 0, left: 0, right: 14, bottom: CHART_H, width: 14, height: CHART_H, x: 0, y: 0, toJSON: () => null})
    }

    async function move(el: HTMLElement, clientY: number): Promise<void> {
      await act(async () => {
        el.dispatchEvent(new MouseEvent('mousemove', {bubbles: true, clientY}))
      })
    }

    test('paints one coalesced gradient per bar — read order, proportional heights, zero bands dropped', async () => {
      const r1 = req(1, {turn: 1, step: 0, total: 300})
      const r2 = req(2, {turn: 1, step: 1, total: 600})
      const d1 = dnaBands([
        ['sys', 'system', 100],
        ['tool:bash', 'tools', 50],
        ['n1', 'assistant', 80, {seq: 1, cat: 'assistant', tokens: 80}],
        ['n2', 'assistant', 70, {seq: 2, cat: 'assistant', tokens: 70}],
      ])
      const d2 = dnaBands([
        ['sys', 'system', 200],
        ['n1', 'assistant', 80, {seq: 1, cat: 'assistant', tokens: 80}],
        ['n3', 'user', 100, {seq: 3, cat: 'user', tokens: 100}],
        ['n4', 'user', 0, {seq: 4, cat: 'user', tokens: 0}],
        ['n5', 'tool', 220, {seq: 5, cat: 'tool', tokens: 220}],
      ])
      const m = await mount(h(TimelineChart, propsOf([r1, r2], {dna: [d1, d2]})))
      const dnaDivs = queryAll(m.container, '.lc-bar-dna')
      assert.equal(dnaDivs.length, 2)
      assert.equal(dnaDivs[0].style.height, `${Math.round((300 / 600) * CHART_H)}px`)
      assert.equal(dnaDivs[1].style.height, `${CHART_H}px`)
      const g1 = dnaDivs[0].style.background
      assert.ok(g1.startsWith('linear-gradient(to top, '), g1)
      assert.ok(g1.includes('var(--color-indigo-500) 0px, var(--color-indigo-500) 18px'), g1)
      assert.ok(g1.includes('var(--color-amber-500) 18px, var(--color-amber-500) 28px'), g1)
      assert.ok(g1.includes('var(--color-blue-500) 28px, var(--color-blue-500) 56px'), g1)
      const g2 = dnaDivs[1].style.background
      assert.ok(g2.includes('var(--color-indigo-500) 0px, var(--color-indigo-500) 38px'), g2)
      assert.ok(g2.includes('var(--color-blue-500) 38px, var(--color-blue-500) 52px'), g2)
      assert.ok(g2.includes('var(--color-green-500) 52px, var(--color-green-500) 70px'), g2)
      assert.ok(g2.includes('var(--color-teal-500) 70px, var(--color-teal-500) 112px'), g2)
      assertElementCount(m.container, '.lc-bar-stack', 0)
      assertElementText(m.container, '.lc-axis-top', '600')
      await act(async () => {
        dnaDivs[0].dispatchEvent(new MouseEvent('click', {bubbles: true}))
      })
      await m.unmount()

      const r1b = req(1, {turn: 1, step: 0, total: 1, system: 1})
      const r2b = req(2, {turn: 1, step: 1, total: 50000, system: 50000})
      const tiny = await mount(h(TimelineChart, propsOf([r1b, r2b], {dna: [dnaBands([['sys', 'system', 1]]), dnaBands([['sys', 'system', 50000]])]})))
      const tinyBars = queryAll(tiny.container, '.lc-bar-dna')
      assert.ok(!tinyBars[0].style.background.includes('linear-gradient(to top, )'))
      assert.ok(tinyBars[0].style.background.includes('var(--color-indigo-500)'), 'a bar far below the shared scale keeps its colour')
      await tiny.unmount()

      const empty = await mount(
        h(
          TimelineChart,
          propsOf([req(1, {turn: 1, step: 0, total: 0}), req(2, {turn: 1, step: 1, total: 600})], {
            dna: [dnaBands([['n1', 'user', 0, {seq: 1, cat: 'user', tokens: 0}]]), dnaBands([['n2', 'user', 600, {seq: 2, cat: 'user', tokens: 600}]])],
          }),
        ),
      )
      assertElementCount(empty.container, '.lc-bar-dna', 1, 'a bar whose bands carry no tokens paints no DNA strip')
      await empty.unmount()

      const focused = await mount(
        h(
          TimelineChart,
          propsOf([req(1, {turn: 1, step: 0, total: 300}), req(2, {turn: 1, step: 1, total: 600, user: 150})], {
            dna: [
              dnaBands([
                ['sys', 'system', 100],
                ['n1', 'user', 200, {seq: 1, cat: 'user', tokens: 200}],
              ]),
              dnaBands([
                ['sys', 'system', 100],
                ['n2', 'user', 500, {seq: 2, cat: 'user', tokens: 500}],
              ]),
            ],
            focusCat: 'user',
          }),
        ),
      )
      const focusedBars = queryAll(focused.container, '.lc-bar-dna')
      assert.equal(focusedBars[0].style.height, `${Math.round((CHART_H * 300) / 600)}px`, 'full-context share, not the focused category share')
      assert.equal(focusedBars[1].style.height, `${CHART_H}px`)
      assert.ok(focusedBars[0].style.background.includes('var(--color-indigo-500)'), 'the system band is still painted')
      await focused.unmount()
    })

    test('a band click reports the picked item with the bar seq, for the Context browser reveal', async () => {
      const r1 = req(1, {turn: 1, step: 0, total: 300})
      const d1 = dnaBands([
        ['sys', 'system', 100],
        ['n1', 'user', 200, {seq: 1, cat: 'user', tokens: 200}],
      ])
      const picks: [number, string][] = []
      const m = await mount(
        h(
          TimelineChart,
          propsOf([r1], {
            dna: [d1],
            onPickBand: (seq, band) => {
              picks.push([seq, band.key])
            },
          }),
        ),
      )
      const dnaDiv = query(m.container, '.lc-bar-dna')
      await act(async () => {
        dnaDiv.dispatchEvent(new MouseEvent('click', {bubbles: true, clientY: 30}))
      })
      assert.deepEqual(picks, [[1, 'sys']])
      await m.unmount()
    })

    test('hit-tests the pointer into a band; the same item lights its lifetime slice in every bar', async () => {
      const r1 = req(1, {turn: 1, step: 0, total: 300})
      const r2 = req(2, {turn: 1, step: 1, total: 600})
      const n1: SurfaceNode = {seq: 1, cat: 'user', tokens: 100, text: 'hello'}
      const d1 = dnaBands([
        ['n1', 'user', 100, n1],
        ['n2', 'assistant', 200, {seq: 2, cat: 'assistant', tokens: 200}],
      ])
      const d2 = dnaBands([
        ['n1', 'user', 100, n1],
        ['n3', 'tool', 400, {seq: 3, cat: 'tool', tokens: 400, tool: 'bash'}],
        ['n4', 'user', 0, {seq: 4, cat: 'user', tokens: 0}],
        ['n5', 'tool', 100, {seq: 5, cat: 'tool', tokens: 100, tool: 'write'}],
      ])
      const m = await mount(h(TimelineChart, propsOf([r1, r2], {dna: [d1, d2], hoveredSeq: 1})))
      const dnaDivs = queryAll(m.container, '.lc-bar-dna')
      assert.equal(dnaDivs.length, 2)
      const tipText = () => query(m.container, '.lc-chart-tip').textContent ?? ''

      await move(dnaDivs[0], 40)
      let slices = queryAll(m.container, '.lc-dna-slice')
      assert.equal(slices.length, 2)
      assert.equal(slices[0].style.bottom, '0px')
      assert.equal(slices[0].style.height, `${Math.round((100 / 600) * CHART_H)}px`)
      assert.ok(tipText().includes(kit.t('timeline.dnaItem', {label: kit.catLabel('user'), n: '100'})))

      stubBarRect(dnaDivs[0])
      stubBarRect(dnaDivs[1])
      await move(dnaDivs[0], CHART_H + 20)
      assert.ok(tipText().includes(kit.t('timeline.dnaItem', {label: kit.catLabel('user'), n: '100'})))
      await move(dnaDivs[0], 0)
      slices = queryAll(m.container, '.lc-dna-slice')
      assert.equal(slices.length, 1)
      assert.ok(tipText().includes(kit.t('timeline.dnaItem', {label: kit.catLabel('assistant'), n: '200'})))
      await m.update(h(TimelineChart, propsOf([r1, r2], {dna: [d1, d2], hoveredSeq: 2})))
      await move(dnaDivs[1], -10)
      assert.ok(tipText().includes(kit.t('timeline.dnaItem', {label: 'write', n: '100'})))

      await unhover(dnaDivs[1])
      assertElementCount(m.container, '.lc-dna-slice', 0)
      assert.ok(tipText().includes(kit.t('tip.total', {n: '600'})))

      await move(dnaDivs[0], 100)
      assertElementCount(m.container, '.lc-dna-slice', 2)
      await unhover(query(m.container, '.lc-chart'))
      assertElementCount(m.container, '.lc-dna-slice', 0)
      await m.unmount()
    })

    test('DNA + delta shows only rising items; removed items carry no strip', async () => {
      const rs = [
        req(1, {turn: 1, step: 0, total: 300}),
        req(2, {turn: 1, step: 1, total: 300}),
        req(3, {turn: 1, step: 2, total: 600}),
        req(4, {turn: 2, step: 0, total: 500}),
        req(5, {turn: 2, step: 1, total: 300}),
      ]
      const ds = [
        dnaBands([
          ['sys', 'system', 100],
          ['n1', 'user', 100, {seq: 1, cat: 'user', tokens: 100}],
        ]),
        dnaBands([
          ['sys', 'system', 100],
          ['n1', 'user', 100, {seq: 1, cat: 'user', tokens: 100}],
          ['a1', 'assistant', 60, {seq: 2, cat: 'assistant', tokens: 60}],
        ]),
        dnaBands([
          ['sys', 'system', 100],
          ['n1', 'user', 100, {seq: 1, cat: 'user', tokens: 100}],
          ['a1', 'assistant', 90, {seq: 2, cat: 'assistant', tokens: 90}],
          ['t1', 'tool', 120, {seq: 3, cat: 'tool', tokens: 120, tool: 'bash'}],
        ]),
        dnaBands([
          ['sys', 'system', 100],
          ['n1', 'user', 100, {seq: 1, cat: 'user', tokens: 100}],
          ['u1', 'user', 40, {seq: 4, cat: 'user', tokens: 40}],
          ['u2', 'user', 40, {seq: 5, cat: 'user', tokens: 40}],
        ]),
        dnaBands([
          ['sys', 'system', 100],
          ['n1', 'user', 100, {seq: 1, cat: 'user', tokens: 100}],
        ]),
      ]
      const picks: [number, string][] = []
      const m = await mount(
        h(
          TimelineChart,
          propsOf(rs, {
            dna: ds,
            mode: 'delta',
            hoveredSeq: 3,
            adaptive: true,
            onPickBand: (seq, band) => {
              picks.push([seq, band.key])
            },
          }),
        ),
      )
      const dnaDivs = queryAll(m.container, '.lc-bar-dna')
      assert.equal(dnaDivs.length, 3, 'only the rising bars carry a strip')
      assertElementText(m.container, '.lc-axis-top', '+150')
      assertElementText(m.container, '.lc-axis-q3', '+113')
      assertElementText(m.container, '.lc-axis-q1', '+38')
      assertElementText(m.container, '.lc-axis-mid', '+75')
      assertElementText(m.container, '.lc-axis-bot', '0')

      assert.equal(dnaDivs[0].style.height, '45px')
      assert.equal(dnaDivs[0].style.bottom, '0px')
      assert.ok(dnaDivs[0].style.background.includes('var(--color-blue-500) 0px, var(--color-blue-500) 45px'), dnaDivs[0].style.background)

      assert.equal(dnaDivs[1].style.height, '112px')
      assert.equal(dnaDivs[1].style.bottom, '0px')
      const g3 = dnaDivs[1].style.background
      assert.ok(g3.includes('var(--color-blue-500) 0px, var(--color-blue-500) 22.3px'), g3)
      assert.ok(g3.includes('transparent 22.3px, transparent 22.8px'), g3)
      assert.ok(g3.includes('var(--color-teal-500) 22.8px, var(--color-teal-500) 112px'), g3)

      assert.equal(dnaDivs[2].style.height, '60px')
      assert.equal(dnaDivs[2].style.bottom, '0px')
      assert.ok(
        dnaDivs[2].style.background.includes(
          'var(--color-green-500) 0px, var(--color-green-500) 29.75px, transparent 29.75px, transparent 30.25px, var(--color-green-500) 30.25px, var(--color-green-500) 60px',
        ),
        dnaDivs[2].style.background,
      )

      stubBarRect(dnaDivs[1])
      const tipText = () => query(m.container, '.lc-chart-tip').textContent ?? ''
      await move(dnaDivs[1], 100)
      assert.ok(tipText().includes(kit.t('timeline.dnaItem', {label: kit.catLabel('assistant'), n: '+30'})))
      await move(dnaDivs[1], 0)
      assert.ok(tipText().includes(kit.t('timeline.dnaItem', {label: 'bash', n: '+120'})), 'the very top is the last up band')
      await act(async () => {
        dnaDivs[1].dispatchEvent(new MouseEvent('click', {bubbles: true, clientY: 100}))
      })
      assert.deepEqual(picks, [[3, 'a1']])

      stubBarRect(dnaDivs[1])
      await move(dnaDivs[1], 0)
      const slices = queryAll(m.container, '.lc-dna-slice')
      assert.equal(slices.length, 1, 'a removed item leaves no lifetime slice')
      assert.equal(slices[0].style.bottom, '22.8px')
      assert.equal(slices[0].style.height, '89.2px')
      await unhover(dnaDivs[1])
      assertElementCount(m.container, '.lc-dna-slice', 0)
      await m.unmount()

      const noPick = await mount(h(TimelineChart, propsOf(rs, {dna: ds, mode: 'delta'})))
      const noPickBar = query(noPick.container, '.lc-bar-dna')
      await move(noPickBar, 0)
      stubBarRect(noPickBar)
      await act(async () => {
        noPickBar.dispatchEvent(new MouseEvent('click', {bubbles: true, clientY: 0}))
      })
      assertElementCount(noPick.container, '.lc-bar-dna', 3, 'a bar without a pick handler stays inert')
      await noPick.unmount()

      const downOnlyReqs = [req(1, {turn: 1, step: 0, total: 300}), req(2, {turn: 1, step: 1, total: 260})]
      const downOnlyBands = [
        dnaBands([
          ['sys', 'system', 100],
          ['n1', 'user', 200, {seq: 1, cat: 'user', tokens: 200}],
        ]),
        dnaBands([['sys', 'system', 100]]),
      ]
      const downOnly = await mount(h(TimelineChart, propsOf(downOnlyReqs, {dna: downOnlyBands, mode: 'delta', hoveredSeq: 2})))
      assertElementCount(downOnly.container, '.lc-bar-dna', 0, 'a purely removing step carries no strip')
      await downOnly.unmount()
    })

    test('combo hover off the arms keeps the delta row — the churn is never labeled a total (#96)', async () => {
      const rs = [req(1, {turn: 1, step: 0, total: 300}), req(2, {turn: 1, step: 1, total: 260, tool: 20})]
      const ds = [
        dnaBands([
          ['sys', 'system', 100],
          ['n1', 'user', 200, {seq: 1, cat: 'user', tokens: 200}],
        ]),
        dnaBands([['sys', 'system', 100]]),
      ]
      const m = await mount(h(TimelineChart, propsOf(rs, {dna: ds, mode: 'delta', hoveredSeq: 2})))
      const tipText = () => query(m.container, '.lc-chart-tip').textContent ?? ''
      assert.ok(tipText().includes(kit.t('tip.delta', {n: '-40'})))
      assert.ok(!tipText().includes(kit.t('tip.total', {n: '40'})))
      await m.unmount()
    })

    test('step DNA delta sorts up bands oldest-to-newest and spaces every block with a 0.5px hairline shared by hover, pick and highlight', async () => {
      const nb = (seq: number, cat: SurfaceNode['cat'], tokens: number): TimelineBand => ({key: `n${seq}`, cat, tokens, off: 0, color: CAT_COLOR[cat], node: {seq, cat, tokens}})
      const hb = (key: string, cat: 'system' | 'tools', tokens: number, seq?: number): TimelineBand => ({key, cat, tokens, off: 0, color: CAT_COLOR[cat], ...(seq === undefined ? {} : {seq})})
      const d0 = [hb('sys', 'system', 100, 3), hb('tool:bash', 'tools', 40, 4), nb(5, 'assistant', 50)]
      const d1 = [
        hb('sys', 'system', 140, 14),
        nb(12, 'inject', 30),
        nb(5, 'assistant', 80),
        nb(8, 'tool', 40),
        nb(7, 'tool', 80),
        hb('tool:bash', 'tools', 60, 15),
        hb('tool:read', 'tools', 50, 15),
        nb(16, 'inject', 10),
      ]
      const stepDelta = chronologicalDeltaBandsOf(d1, d0)
      assert.deepEqual(
        stepDelta.up.map(x => x.key),
        ['n5', 'n7', 'n8', 'n12', 'sys', 'tool:bash', 'tool:read', 'n16'],
      )
      assert.deepEqual(
        stepDelta.up.map(x => [x.tokens, x.off]),
        [
          [30, 0],
          [80, 30],
          [40, 110],
          [30, 150],
          [40, 180],
          [20, 220],
          [50, 240],
          [10, 290],
        ],
      )
      const noSeq = chronologicalDeltaBandsOf([nb(1, 'user', 10), hb('tool:x', 'tools', 10), hb('tool:y', 'tools', 10)], []).up
      assert.deepEqual(
        noSeq.map(x => x.key),
        ['n1', 'tool:x', 'tool:y'],
      )
      const withDown = chronologicalDeltaBandsOf(d1, [...d0, nb(3, 'user', 50)])
      assert.deepEqual(
        withDown.down.map(x => x.key),
        ['n3'],
      )
      assert.deepEqual(chronologicalDeltaBandsOf(timelineBandsOf(assemble({nodes: [], archive: []}, null, null)), null), {up: [], down: []})

      const view = assemble(
        {nodes: [{seq: 5, cat: 'user', tokens: 20}], archive: [], systems: [{seq: 3, time: 1, tokens: 100}]},
        {headers: [{seq: 4, time: 2, tools: [{name: 'bash', tokens: 40}]}]},
        6,
      )
      assert.deepEqual(
        timelineBandsOf(view).map(x => ('node' in x ? x.node.seq : x.seq)),
        [3, 4, 5],
      )

      assert.deepEqual(dnaDeltaGapLayoutOf([], 2, DNA_DELTA_GAP_PX), {height: 1, slices: []})
      assert.deepEqual(
        dnaDeltaGapLayoutOf(
          [
            {key: 'a', cat: 'tools', tokens: 50, off: 0, color: '#a'},
            {key: 'b', cat: 'tools', tokens: 50, off: 50, color: '#b'},
          ],
          1,
          DNA_DELTA_GAP_PX,
        ),
        {
          height: 100,
          slices: [
            {bottom: 0, height: 49.75},
            {bottom: 50.25, height: 49.75},
          ],
        },
      )
      assert.deepEqual(dnaDeltaGapLayoutOf([{key: 's', cat: 'tools', tokens: 10, off: 0, color: '#s'}], 3, DNA_DELTA_GAP_PX), {height: 30, slices: [{bottom: 0, height: 30}]})
      const dense = dnaDeltaGapLayoutOf(
        Array.from({length: 30}, (_, i) => ({key: `d${i}`, cat: 'tools' as const, tokens: 1, off: i, color: '#d'})),
        1 / 3,
        DNA_DELTA_GAP_PX,
      )
      assert.equal(dense.height, 10)
      const lastSlice = dense.slices[dense.slices.length - 1]
      assert.ok(Math.abs(lastSlice.bottom + lastSlice.height - dense.height) < 1e-9)
      for (let i = 1; i < dense.slices.length; i++) assert.ok(dense.slices[i].bottom >= dense.slices[i - 1].bottom + dense.slices[i - 1].height - 1e-9, 'dense slices never overlap')
      const paintedSum = dense.slices.reduce((sum, s) => sum + s.height, 0)
      assert.ok(paintedSum > dense.height * 0.4 && paintedSum <= dense.height * 0.6, `gaps never exceed half the bar (${paintedSum})`)
      const sysView = assemble(
        {
          nodes: [],
          archive: [],
          systems: [
            {seq: 40, time: 1, tokens: 60, position: 1},
            {seq: 10, time: 1, tokens: 40, position: 2},
            {seq: 45, time: 1, tokens: 0, position: 3},
          ],
        },
        null,
        50,
      )
      assert.equal(sysView.system?.seq, 10)
      const sysBand = timelineBandsOf(sysView)[0]
      assert.equal(sysBand !== undefined && 'seq' in sysBand ? sysBand.seq : undefined, 40)

      const r0 = req(5, {turn: 1, step: 1, total: 190})
      const r1 = req(30, {turn: 1, step: 2, total: 490})
      const picks: string[] = []
      const m = await mount(h(TimelineChart, propsOf([r0, r1], {dna: [d0, d1], mode: 'delta', granularity: 'step', onPickBand: (_seq, band) => picks.push(band.key)})))
      const bar = query(m.container, '.lc-bar-dna')
      const g = bar.style.background
      assert.equal(bar.style.height, '112px')
      assert.deepEqual(
        [...g.matchAll(/var\(--color-[a-z]+-500\)/g)].map(match => match[0]),
        ['blue', 'blue', 'teal', 'teal', 'teal', 'teal', 'purple', 'purple', 'indigo', 'indigo', 'amber', 'amber', 'amber', 'amber', 'purple', 'purple'].map(c => `var(--color-${c}-500)`),
      )
      const gapMatches = [...g.matchAll(/transparent ([\d.]+)px, transparent ([\d.]+)px/g)].map(match => Number(match[2]) - Number(match[1]))
      assert.equal(gapMatches.length, 7, `7 hairline gaps separate the 8 blocks: ${g}`)
      for (const width of gapMatches) assert.ok(Math.abs(width - DNA_DELTA_GAP_PX) < 0.02, `gap width ${width} is 0.5px`)

      stubBarRect(bar)
      const layout = dnaDeltaGapLayoutOf(stepDelta.up, 112 / 300, DNA_DELTA_GAP_PX)
      await move(bar, 0)
      const topSlice = query(m.container, '.lc-dna-slice')
      assert.equal(topSlice.style.bottom, `${layout.slices[7].bottom}px`)
      assert.equal(topSlice.style.height, `${layout.slices[7].height}px`)
      await act(async () => {
        bar.dispatchEvent(new MouseEvent('click', {bubbles: true, clientY: 0}))
      })
      assert.deepEqual(picks, ['n16'])

      await move(bar, 112)
      const bottomSlice = query(m.container, '.lc-dna-slice')
      assert.equal(bottomSlice.style.bottom, `${layout.slices[0].bottom}px`)
      assert.equal(bottomSlice.style.height, `${layout.slices[0].height}px`)
      await act(async () => {
        bar.dispatchEvent(new MouseEvent('click', {bubbles: true, clientY: 112}))
      })
      assert.deepEqual(picks, ['n16', 'n5'])

      const scaled = (s: number): void => {
        const h = 112 * s
        bar.getBoundingClientRect = () => ({top: 400 - h, left: 0, right: 14, bottom: 400, width: 14, height: h, x: 0, y: 400 - h, toJSON: () => null})
      }
      scaled(0.5)
      const midClientY = 400 - (84 / layout.height) * 56
      await move(bar, midClientY)
      const halfScaleSlice = layout.slices.findIndex(s => s.bottom <= 84 && 84 < s.bottom + s.height)
      await act(async () => {
        bar.dispatchEvent(new MouseEvent('click', {bubbles: true, clientY: midClientY}))
      })
      assert.ok(halfScaleSlice > 0)
      assert.deepEqual(picks.at(-1), stepDelta.up[halfScaleSlice].key, 'mid-rise scaleY(0.5) still hits by layout height, not transformed rect.height')
      stubBarRect(bar)
      const gapBottom = layout.slices[0].bottom + layout.slices[0].height + 0.2
      await act(async () => {
        bar.dispatchEvent(new MouseEvent('click', {bubbles: true, clientY: 112 - gapBottom}))
      })
      assert.deepEqual(picks.at(-1), stepDelta.up[0].key, 'a click inside a hairline gap resolves to the block below it')

      await m.update(h(TimelineChart, propsOf([r0, r1], {dna: [d0, d1], mode: 'delta', granularity: 'turn', hoveredSeq: 30})))
      const turnBars = queryAll(m.container, '.lc-bar-dna')
      assert.equal(turnBars.length, 1)
      const turnGrad = turnBars[0].style.background
      assert.ok(turnGrad.includes('%') && !turnGrad.includes('transparent'), turnGrad)
      stubBarRect(turnBars[0])
      await move(turnBars[0], 10)
      assertElementCount(m.container, '.lc-dna-slice', 1)

      await m.update(h(TimelineChart, propsOf([r0, r1], {dna: [d0, d1], mode: 'delta', granularity: 'step'})))
      assert.ok(query(m.container, '.lc-bar-dna').style.background.includes('transparent'), 'switching back to step re-enables the separated chronological layout')
      bar.getBoundingClientRect = () => ({top: 400, left: 0, right: 14, bottom: 400, width: 14, height: 0, x: 0, y: 400, toJSON: () => null})
      await act(async () => {
        bar.dispatchEvent(new MouseEvent('click', {bubbles: true, clientY: 400}))
      })
      assert.deepEqual(picks.at(-1), stepDelta.up[0].key)
      await m.unmount()
    })
  })
})

describe('timelineChartLazyDna', () => {
  const bandOf = (seq: number): TimelineBand[] => [{key: 'a', cat: 'system', tokens: 10 + (seq % 7), off: 0, color: '#8b5cf6'}]

  function requestList(n: number) {
    return Array.from({length: n}, (_, i) =>
      req(i + 1, {turn: 1 + Math.floor(i / 100), step: i % 100, system: 10 + (i % 7), tools: 20, user: 5, inject: 0, assistant: 15, tool: 5, total: 55 + (i % 7), activeMs: 1_000 + i}),
    )
  }

  function lazyBands() {
    const calls = new Map<number, number>()
    const at = (seq: number): TimelineBand[] => {
      calls.set(seq, (calls.get(seq) ?? 0) + 1)
      return bandOf(seq)
    }
    return {calls, at}
  }

  describe('snapDnaRuns', () => {
    test('snaps internal boundaries to the shared pixel grid, aligns identical bands across bars, and absorbs sub-grid strands', () => {
      const a = snapDnaRuns([
        {color: '#a', from: 0, to: 2.3},
        {color: '#b', from: 2.3, to: 7.9},
      ])
      const b = snapDnaRuns([
        {color: '#a', from: 0, to: 2.3},
        {color: '#b', from: 2.3, to: 10.9},
      ])
      assert.equal(a[0].to, 2, '2.3px snaps down to the 2px grid')
      assert.equal(b[0].to, a[0].to, 'the same prefix band keeps the same boundary in a taller bar')
      assert.equal(a[a.length - 1].to, 7.9, 'the final boundary stays exact')
      assert.equal(b[b.length - 1].to, 10.9)
      assert.deepEqual(snapDnaRuns([]), [])

      const merged = snapDnaRuns([
        {color: '#a', from: 0, to: 2.1},
        {color: '#a', from: 2.1, to: 4.4},
        {color: '#b', from: 4.4, to: 9.2},
      ])
      assert.deepEqual(
        merged.map(r => r.color),
        ['#a', '#b'],
      )
      const tiny = snapDnaRuns([
        {color: '#a', from: 0, to: 1.9},
        {color: '#b', from: 1.9, to: 2.1},
        {color: '#c', from: 2.1, to: 6.5},
      ])
      const covered = tiny.map(r => [r.from, r.to])
      for (let i = 1; i < covered.length; i++) assert.equal(covered[i][0], covered[i - 1][1], 'runs stay contiguous')
      assert.equal(covered.at(-1)?.[1], 6.5)
    })
  })

  describe('capDnaRuns', () => {
    test('passes short runs through and samples dense ones onto a fixed stop count', () => {
      const short = [
        {color: '#a', from: 0, to: 50},
        {color: '#b', from: 50, to: 100},
      ]
      assert.equal(capDnaRuns(short, 96), short)
      const dense = Array.from({length: 400}, (_, i) => ({color: i % 2 === 0 ? '#a' : '#b', from: i / 4, to: (i + 1) / 4}))
      const capped = capDnaRuns(dense, 96)
      assert.ok(capped.length <= 96)
      assert.equal(capped[0].from, 0)
      assert.equal(capped[capped.length - 1].to, dense[dense.length - 1].to)
      assert.ok(capped.every((run, i) => i === 0 || capped[i - 1].color !== run.color))
      const mono = Array.from({length: 400}, (_, i) => ({color: '#a', from: i / 4, to: (i + 1) / 4}))
      assert.equal(capDnaRuns(mono, 96).length, 1)
    })
  })

  describe('TimelineChart lazy DNA bands', () => {
    test('a lazy source assembles only the rendered window and hit-tests its bands', async () => {
      const reqs = requestList(600)
      const lazy = lazyBands()
      viewport.clientW = 400
      const m = await mount(h(TimelineChart, propsOf(reqs, {dnaAt: lazy.at})))
      const dnaBars = queryAll(m.container, '.lc-bar-dna')
      assert.ok(dnaBars.length > 0 && dnaBars.length < reqs.length, `windowed DNA bars (${dnaBars.length})`)
      assert.ok(lazy.calls.size < reqs.length, `only visible steps assembled (${lazy.calls.size})`)
      await act(async () => {
        dnaBars[0].dispatchEvent(new MouseEvent('mousemove', {bubbles: true, clientY: 10}))
      })
      await flush()
      assertElementExists(m.container, '.lc-dna-slice')
      await m.unmount()
    })

    test('entering DNA tightens the window and leaving it restores the ordinary range', async () => {
      const reqs = requestList(600)
      const lazy = lazyBands()
      viewport.clientW = 400
      const m = await mount(h(TimelineChart, propsOf(reqs, {dna: null})))
      const plain = queryAll(m.container, '.lc-bar').length
      await m.update(h(TimelineChart, propsOf(reqs, {dnaAt: lazy.at})))
      const dna = queryAll(m.container, '.lc-bar').length
      assert.ok(dna > 0 && dna < plain, `DNA window is tighter (${dna} < ${plain})`)
      await m.update(h(TimelineChart, propsOf(reqs, {dna: null})))
      assert.ok(queryAll(m.container, '.lc-bar').length > dna, 'leaving DNA expands the window again')
      await m.unmount()
    })

    test('delta mode reads every per-key band so a lazy source keeps the eager axis', async () => {
      const reqs = requestList(600)
      const lazy = lazyBands()
      viewport.clientW = 400
      const eager = reqs.map((_, i) => bandOf(i + 1))
      const eagerView = await mount(h(TimelineChart, propsOf(reqs, {dna: eager, mode: 'delta'})))
      const axisOf = (el: HTMLElement): (string | null)[] => ['.lc-axis-top', '.lc-axis-q3', '.lc-axis-mid', '.lc-axis-q1'].map(sel => el.querySelector(sel)?.textContent ?? null)
      const eagerAxis = axisOf(eagerView.container)
      await eagerView.unmount()
      const m = await mount(h(TimelineChart, propsOf(reqs, {dnaAt: lazy.at, mode: 'delta'})))
      try {
        assertElementExists(m.container, '.lc-bar-dna')
        assert.deepEqual(axisOf(m.container), eagerAxis, 'lazy delta axes match the eager per-band maxima')
        assert.ok(lazy.calls.size <= reqs.length * 2, `bounded per-seq lookups (${lazy.calls.size})`)
        assert.ok(bars(m.container).length > 0)

        const afterMount = lazy.calls.size
        const firstBar = queryAll(m.container, '.lc-bar')[0]
        await act(async () => {
          firstBar.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}))
        })
        await flush()
        assert.equal(lazy.calls.size, afterMount, 'a hover re-render re-walks no step')
      } finally {
        await m.unmount()
      }

      const rereadReqs = requestList(600)
      const rereadLazy = lazyBands()
      const total = (): number => [...rereadLazy.calls.values()].reduce((a, b) => a + b, 0)
      const reread = await mount(h(TimelineChart, propsOf(rereadReqs, {dnaAt: rereadLazy.at, mode: 'delta'})))
      assert.equal(rereadLazy.calls.size, rereadReqs.length, 'the axis walk read every step')
      const afterMount = total()
      await reread.update(h(TimelineChart, propsOf(rereadReqs, {dnaAt: rereadLazy.at, mode: 'delta', events: []})))
      await flush()
      const rereadCount = total() - afterMount
      assert.ok(rereadCount <= 400, `a re-render re-reads at most the window (${rereadCount} of ${rereadReqs.length})`)
      assert.ok(rereadCount < rereadReqs.length, 'the whole-log walk never re-runs on a hover/scroll re-render')
      await reread.unmount()
    })
  })

  describe('TimelineChart lazy DNA maxima with adaptive window', () => {
    test('an adaptive window skips the full-history maxima walk and scales from the visible window', async () => {
      const lazy = lazyBands()
      const reqs = requestList(60)
      const m = await mount(h(TimelineChart, propsOf(reqs, {dnaAt: lazy.at, mode: 'delta', adaptive: true})))
      try {
        const callsAfterMount = lazy.calls.size
        assert.ok(callsAfterMount > 0, 'the first paint resolves the pre-measure maxima through the lazy accessor')
        await m.update(
          h(
            TimelineChart,
            propsOf(
              reqs.map(r => ({...r})),
              {dnaAt: lazy.at, mode: 'delta', adaptive: true},
            ),
          ),
        )
        const total = lazy.calls.size
        await m.update(
          h(
            TimelineChart,
            propsOf(
              reqs.map(r => ({...r, total: r.total + 5})),
              {dnaAt: lazy.at, mode: 'delta', adaptive: true},
            ),
          ),
        )
        assert.ok(lazy.calls.size <= total && queryAll(m.container, '.lc-bar-dna').length > 0, 'the lazy accessor keeps serving the visible window')
        assert.notEqual(query(m.container, '.lc-axis-top')?.textContent ?? '', '', 'the adaptive chart keeps an axis')
      } finally {
        await m.unmount()
      }
    })
  })
})
