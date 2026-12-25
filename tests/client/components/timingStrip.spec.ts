// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {act, createElement as h} from 'react'
import {describe, test} from 'vitest'
import {makeTimingStrip, timingGradientOf} from '../../../src/client/components/timingStrip'
import type {TimingSpan} from '../../../src/shared/types'
import {assertElementAttribute, assertElementHasClasses, assertElementCount, assertElementText, flush, makeKit, mount, query, queryAll, hover, unhover} from '../helpers/kit'
import {SPANS, TURN_REQUESTS, timeOf} from './statsFixtures'

const kit = makeKit()
const Strip = makeTimingStrip(kit)

const segsOf = (container: HTMLElement): HTMLElement[] => queryAll(container, '.lc-tstrip-seg')
const leftsOf = (container: HTMLElement): number[] => segsOf(container).map(s => parseFloat(s.style.left))
const widthsOf = (container: HTMLElement): number[] => segsOf(container).map(s => parseFloat(s.style.width))

describe('TimingStrip', () => {
  test('every span packs by its share of the active time in occurrence order; the axis ticks the quartiles', async () => {
    const m = await mount(h(Strip, {spans: SPANS}))
    const segs = segsOf(m.container)
    assert.equal(segs.length, 5)
    assert.deepEqual(leftsOf(m.container), [0, 12.5, 37.5, 50, 87.5])
    assert.deepEqual(widthsOf(m.container), [12.5, 25, 12.5, 37.5, 12.5])
    assert.deepEqual(
      segs.map(s => s.style.background),
      ['var(--color-blue-500)', 'var(--color-violet-500)', 'var(--color-pink-500)', 'var(--color-teal-500)', 'var(--color-slate-400)'],
    )
    const ticks = queryAll(m.container, '.lc-tstrip-tick')
    assert.deepEqual(
      ticks.map(t => t.textContent),
      ['0', '10.0s', '20.0s', '30.0s', '40.0s'],
    )
    assert.deepEqual(
      ticks.map(t => t.style.left),
      ['0%', '25%', '50%', '75%', '100%'],
    )
    assert.ok(ticks[0].className.includes('lc-tstrip-tick-first'))
    assert.ok(!ticks[2].className.includes('lc-tstrip-tick-first') && !ticks[2].className.includes('lc-tstrip-tick-last'))
    assert.ok(ticks[4].className.includes('lc-tstrip-tick-last'))
    assertElementCount(m.container, '.lc-tstrip-turn', 0, 'no turn metadata leaves no turn ticks')
    assertElementAttribute(m.container, '.lc-tstrip', 'role', 'img')
    assertElementAttribute(m.container, '.lc-tstrip', 'aria-label', kit.t('timing.strip'), 'the accessible name is the localized strip description')
    const zh = await mount(h(makeTimingStrip(makeKit('zh')), {spans: SPANS}))
    assertElementAttribute(zh.container, '.lc-tstrip', 'aria-label', makeKit('zh').t('timing.strip'))
    await zh.unmount()
    assertElementAttribute(m.container, '.lc-bar-tip', 'class', 'lc-tip lc-bar-tip')
    await m.unmount()
  })

  test('turn-boundary ticks replace the quartile notches at the real cumulative turn ends', async () => {
    const m = await mount(h(Strip, {spans: SPANS, requests: TURN_REQUESTS}))
    const strip = query(m.container, '.lc-tstrip')
    assert.equal(strip.children[0].className, 'lc-tstrip-axis')
    assert.equal(strip.children[1].className, 'lc-tstrip-wrap')
    const turns = queryAll(m.container, '.lc-tstrip-turn')
    assert.deepEqual(
      turns.map(t => t.style.left),
      ['37.5%', '50%'],
    )
    assert.deepEqual(
      turns.map(t => t.getAttribute('title')),
      [kit.t('tip.turn', {t: 1, n: kit.fmt(2)}), kit.t('tip.turn1', {t: 2})],
    )
    assert.equal(query(m.container, '.lc-tstrip-axis').textContent?.replace(/\s+/g, ''), '010.0s20.0s30.0s40.0s', 'no visible turn numerals')
    await m.unmount()
  })

  test('the fade-in rides ONE opacity transition on the wrapper, never a per-band or keyframe animation', async () => {
    const spans: TimingSpan[] = []
    for (let i = 0; i < 300; i++) spans.push({kind: 'tools', start: i * 1_000, end: i * 1_000 + 500})
    const m = await mount(h(Strip, {spans}))
    const wrapper = queryAll(m.container, '.lc-tstrip-fill')
    assert.equal(wrapper.length, 1)
    assert.equal(wrapper[0].className, 'lc-tstrip-fill')
    const css = readFileSync(new URL('../../../src/client/styles/stats.css', import.meta.url), 'utf8')
    assert.match(css, /\.lc-tstrip-fill\s*\{[^}]*opacity:\s*var\(--lc-tstrip-opacity,\s*1\)[^}]*transition:\s*opacity\s+var\(--lc-tstrip-duration,\s*0\.4s\)\s+cubic-bezier\(0\.4,\s*0,\s*0\.2,\s*1\)/)
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\.lc-tstrip-fill\s*\{\s*opacity:\s*1;\s*transition:\s*none;/)
    assert.equal(wrapper[0].querySelectorAll('.lc-tstrip-seg').length, 300)
    assert.deepEqual(
      queryAll(m.container, '.lc-tstrip-seg').filter(s => s.className.includes('animate-')),
      [],
    )
    await m.unmount()
  })

  test('a span hover floats its tip and relays the kind; hairline ends pin 10% inward; an inert strip still floats its own tip', async () => {
    let relayed: string | null = 'unset'
    const m = await mount(
      h(Strip, {
        spans: SPANS,
        hoverKey: null,
        onHoverKey: k => {
          relayed = k
        },
      }),
    )
    await hover(segsOf(m.container)[1])
    assert.equal(relayed, 'reasoning')
    const tip = query(m.container, '.lc-bar-tip')
    assert.ok(tip.className.includes('lc-bar-tip-on'))
    assert.equal(tip.textContent, `Reasoning 10.0s · ${timeOf(6_000)}`)
    assert.equal(tip.style.left, '25%')
    await unhover(query(m.container, '.lc-tstrip-bar'))
    assert.equal(relayed, null)
    assertElementAttribute(m.container, '.lc-bar-tip', 'class', 'lc-tip lc-bar-tip')

    await hover(segsOf(m.container)[0])
    assert.equal(query(m.container, '.lc-bar-tip').style.left, '10%')
    await unhover(query(m.container, '.lc-tstrip-bar'))
    await hover(segsOf(m.container)[4])
    assert.equal(query(m.container, '.lc-bar-tip').style.left, '90%')
    await m.unmount()

    const inert = await mount(h(Strip, {spans: SPANS}))
    await hover(segsOf(inert.container)[3])
    assertElementText(inert.container, '.lc-bar-tip', `Tool runs 15.0s · ${timeOf(26_000)}`)
    await unhover(query(inert.container, '.lc-tstrip-bar'))
    assertElementAttribute(inert.container, '.lc-bar-tip', 'class', 'lc-tip lc-bar-tip')
    await inert.unmount()
  })

  test('every span of the hovered KIND lights together and dims the rest, WITHOUT floating the tip (the mirror rule)', async () => {
    const spans: TimingSpan[] = [...SPANS, {kind: 'ttft', start: 21_000, end: 26_000}]
    const m = await mount(h(Strip, {spans, hoverKey: 'ttft'}))
    const on = queryAll(m.container, '.lc-tstrip-seg-on')
    assert.equal(on.length, 2)
    assert.equal(on[0], segsOf(m.container)[0])
    assert.equal(on[1], segsOf(m.container)[5])
    assertElementHasClasses(m.container, '.lc-tstrip-bar', ['lc-tstrip-dim'])
    assertElementAttribute(m.container, '.lc-bar-tip', 'class', 'lc-tip lc-bar-tip')
    await m.unmount()
  })

  test('a packed strip paints gradient layers and hit-tests the full band model', async () => {
    const spans: TimingSpan[] = []
    for (let i = 0; i < 700; i++) spans.push({kind: i % 2 === 0 ? 'ttft' : 'tools', start: i * 1_000, end: i * 1_000 + 500})
    let relayed: string | null = 'unset'
    const m = await mount(
      h(Strip, {
        spans,
        onHoverKey: k => {
          relayed = k
        },
      }),
    )
    assert.equal(segsOf(m.container).length, 0)
    const bar = query(m.container, '.lc-tstrip-bar')
    await act(async () => {
      bar.dispatchEvent(new MouseEvent('mousemove', {bubbles: true, clientX: 10}))
    })
    await flush()
    assertElementCount(m.container, '.lc-bar-tip-on', 0)
    Object.defineProperty(bar, 'getBoundingClientRect', {configurable: true, value: () => ({left: 0, top: 0, width: 1_000, height: 12, right: 1_000, bottom: 12})})
    await act(async () => {
      bar.dispatchEvent(new MouseEvent('mousemove', {bubbles: true, clientX: 500}))
    })
    await flush()
    assert.equal(relayed, 'ttft')
    const tip = query(m.container, '.lc-bar-tip')
    assert.ok(tip.className.includes('lc-bar-tip-on'))
    assert.ok(tip.textContent?.startsWith('TTFT 500ms'))
    assert.ok(tip.textContent?.includes(timeOf(350_000)))
    await act(async () => {
      bar.dispatchEvent(new MouseEvent('mousemove', {bubbles: true, clientX: 1_500}))
    })
    await flush()
    assert.equal(relayed, 'tools')
    await unhover(bar)
    assert.equal(relayed, null)
    await m.unmount()
  })

  test('gradient stops coalesce contiguous same-kind runs', () => {
    const bands = [
      {kind: 'tools' as const, leftPct: 0, widthPct: 10},
      {kind: 'tools' as const, leftPct: 10, widthPct: 10},
      {kind: 'ttft' as const, leftPct: 20, widthPct: 10},
    ]
    const base = timingGradientOf(bands, null)
    assert.equal((base.match(/--color-teal-500/g) ?? []).length, 1)
    assert.ok(base.includes('var(--color-teal-500) 0.0000% 20.0000%'))
    const hot = timingGradientOf(bands, 'tools')
    assert.ok(hot.includes('var(--color-teal-500) 0.0000% 20.0000%, transparent 20.0000% 30.0000%'))
  })

  test('a dense hover lights its kind through the hot layer', async () => {
    const spans: TimingSpan[] = []
    for (let i = 0; i < 700; i++) spans.push({kind: i % 2 === 0 ? 'ttft' : 'tools', start: i * 1_000, end: i * 1_000 + 500})
    const m = await mount(h(Strip, {spans, hoverKey: 'ttft'}))
    assertElementHasClasses(m.container, '.lc-tstrip-bar', ['lc-tstrip-dim'])
    const hot = query(m.container, '.lc-tstrip-gradient-hot')
    assert.ok(hot.style.background.includes('--color-blue-500'))
    await m.unmount()
  })

  test('a hover key naming no painted kind leaves the strip at rest', async () => {
    for (const hoverKey of ['toolarg', 'zz']) {
      const m = await mount(h(Strip, {spans: SPANS, hoverKey}))
      assert.ok(!query(m.container, '.lc-tstrip-bar').className.includes('lc-tstrip-dim'), hoverKey)
      assertElementCount(m.container, '.lc-tstrip-seg-on', 0)
      await m.unmount()
    }
  })

  test('a hostile span — unknown kind, NaN or inverted instant — drops out whole; an empty or all-hostile collection renders nothing', async () => {
    const hostile: TimingSpan[] = [
      {kind: 'nope', start: 2_000, end: 4_000} as unknown as TimingSpan,
      {kind: 'ttft', start: Number.NaN, end: 4_000},
      {kind: 'ttft', start: 2_000, end: Number.NaN},
      {kind: 'ttft', start: 4_000, end: 2_000},
      {kind: 'ttft', start: 3_000, end: 3_000},
      ...SPANS,
    ]
    const m = await mount(h(Strip, {spans: hostile}))
    assert.equal(segsOf(m.container).length, 5)
    assert.deepEqual(leftsOf(m.container), [0, 12.5, 37.5, 50, 87.5])
    await m.unmount()

    for (const spans of [[], hostile.slice(0, 4)]) {
      const empty = await mount(h(Strip, {spans}))
      assertElementCount(empty.container, '.lc-tstrip', 0, JSON.stringify(spans.length))
      await empty.unmount()
    }
  })
})
