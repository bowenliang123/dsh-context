import { createElement as h } from 'react'
import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import type { TimingSpan } from '../../../src/shared/types'
import { makeTimingStrip } from '../../../src/client/components/timingStrip'
import { assertElementAttribute, assertElementCount, assertElementHasClasses, assertElementText, fireMove, makeKit, mount, query, queryAll, pinRect, unhover } from '../helpers/kit'
import { SPANS, timeOf } from './statsFixtures'

const kit = makeKit()
const Strip = makeTimingStrip(kit)

describe('TimingStrip — Dune', () => {
  test('valid spans pack into the Dune strip in occurrence order with the localized name', async () => {
    const m = await mount(h(Strip, { spans: SPANS }))
    assertElementAttribute(m.container, '.lc-dune', 'role', 'img')
    assertElementAttribute(m.container, '.lc-dune', 'aria-label', kit.t('timing.strip'))
    const bg = query(m.container, '.lc-dune-base-base').getAttribute('style') ?? ''
    const order = ['--color-blue-500', '--color-violet-500', '--color-pink-500', '--color-teal-500', '--color-slate-400']
      .map(color => bg.indexOf(color))
    assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), bg)
    assert.ok(queryAll(m.container, '.lc-dune-col').length > 0)
    assertElementAttribute(m.container, '.lc-bar-tip', 'class', 'lc-tip lc-bar-tip')
    await m.unmount()

    const zh = await mount(h(makeTimingStrip(makeKit('zh')), { spans: SPANS }))
    assertElementAttribute(zh.container, '.lc-dune', 'aria-label', makeKit('zh').t('timing.strip'))
    await zh.unmount()
  })

  test('hostile spans drop out whole; empty or all-hostile collections render nothing', async () => {
    const hostile: TimingSpan[] = [
      { kind: 'nope', start: 2_000, end: 4_000 } as unknown as TimingSpan,
      { kind: 'ttft', start: Number.NaN, end: 4_000 },
      { kind: 'ttft', start: 2_000, end: Number.NaN },
      { kind: 'ttft', start: 4_000, end: 2_000 },
      { kind: 'ttft', start: 3_000, end: 3_000 },
    ]
    const m = await mount(h(Strip, { spans: [...hostile, ...SPANS] }))
    const bg = query(m.container, '.lc-dune-base-base').getAttribute('style') ?? ''
    assert.ok(bg.includes('--color-blue-500') && bg.includes('--color-slate-400'), 'valid spans survive')
    await m.unmount()

    for (const spans of [[], hostile]) {
      const empty = await mount(h(Strip, { spans }))
      assertElementCount(empty.container, '.lc-dune', 0, JSON.stringify(spans.length))
      await empty.unmount()
    }
  })

  test('hovering a span floats a per-span tip and relays its kind; tip edges clamp; leave clears', async () => {
    let relayed: string | null = 'unset'
    const m = await mount(h(Strip, { spans: SPANS, onHoverKey: (key) => { relayed = key } }))
    const plot = query(m.container, '.lc-dune-plot')
    pinRect(plot, 1000, 32)
    await fireMove(plot, 250)
    assert.equal(relayed, 'reasoning')
    const tip = query(m.container, '.lc-bar-tip')
    assert.ok(tip.className.includes('lc-bar-tip-on'))
    assertElementText(m.container, '.lc-bar-tip', `Reasoning 10.0s · ${timeOf(6_000)}`)
    assert.equal(tip.style.left, '25%')
    await fireMove(plot, 10)
    assert.equal(relayed, 'ttft')
    assert.equal(tip.style.left, '10%')
    await fireMove(plot, 990)
    assert.equal(relayed, 'other')
    assert.equal(tip.style.left, '90%')
    await unhover(plot)
    assert.equal(relayed, null)
    assertElementAttribute(m.container, '.lc-bar-tip', 'class', 'lc-tip lc-bar-tip')
    await m.unmount()

    const inert = await mount(h(Strip, { spans: SPANS }))
    const inertPlot = query(inert.container, '.lc-dune-plot')
    pinRect(inertPlot, 1000, 32)
    await fireMove(inertPlot, 750)
    assertElementText(inert.container, '.lc-bar-tip', `Tool runs 15.0s · ${timeOf(26_000)}`)
    await unhover(inertPlot)
    await inert.unmount()

    const narrow = await mount(h(Strip, { spans: SPANS }))
    const narrowPlot = query(narrow.container, '.lc-dune-plot')
    pinRect(narrowPlot, 0, 32)
    await fireMove(narrowPlot, 500)
    assertElementAttribute(narrow.container, '.lc-bar-tip', 'class', 'lc-tip lc-bar-tip')
    await narrow.unmount()
  })

  test('a hover key lights only matching marks and the hot layer, with no tip', async () => {
    const spans: TimingSpan[] = [...SPANS, { kind: 'ttft', start: 21_000, end: 26_000 }]
    const m = await mount(h(Strip, { spans, hoverKey: 'ttft' }))
    assertElementHasClasses(m.container, '.lc-dune', ['lc-dune-hover'])
    assert.ok(queryAll(m.container, '.lc-dune-col-on').length > 0)
    assert.ok(queryAll(m.container, '.lc-dune-col-dim').length > 0)
    const hot = query(m.container, '.lc-dune-base-hot')
    const hotStyle = hot.getAttribute('style') ?? ''
    assert.ok(hotStyle.includes('--color-blue-500'))
    assert.ok(hotStyle.includes('transparent'))
    assertElementAttribute(m.container, '.lc-bar-tip', 'class', 'lc-tip lc-bar-tip')
    await m.unmount()

    for (const hoverKey of ['toolarg', 'zz']) {
      const rest = await mount(h(Strip, { spans: SPANS, hoverKey }))
      assertElementAttribute(rest.container, '.lc-dune', 'class', 'lc-dune')
      assertElementCount(rest.container, '.lc-dune-col-on', 0)
      assertElementCount(rest.container, '.lc-dune-base-hot', 0)
      await rest.unmount()
    }
  })
})
