import { createElement as h } from 'react'
import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { DuneReserve, DuneStrip, duneBandAt, duneColumnsOf, duneGradientOf, duneModelOf, type DuneBand } from '../../../src/client/components/duneStrip'
import { assertElementAttribute, assertElementCount, assertElementExists, assertElementHasClasses, assertElementText, fireMove, mount, query, queryAll, pinRect, unhover } from '../helpers/kit'
import { restoreLayout, stubClientSizes } from '../helpers/layout'

const BANDS: DuneBand[] = [
  { key: 'first', value: 5, color: 'var(--color-red-500)', tip: 'first tip' },
  { key: 'second', value: 10, color: 'var(--color-blue-500)', tip: 'second tip' },
  { key: 'first', value: 15, color: 'var(--color-red-500)', tip: 'third tip' },
]

const near = (actual: number, expected: number): void => {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} ≈ ${expected}`)
}

describe('duneModelOf', () => {
  test('drops hostile bands and normalizes positions and the per-slice ratio', () => {
    assert.deepEqual(duneModelOf([]), [])
    const model = duneModelOf([
      { key: 'bad', value: 0, color: 'red', tip: '' },
      { key: 'bad', value: -2, color: 'red', tip: '' },
      { key: 'bad', value: Number.NaN, color: 'red', tip: '' },
      ...BANDS,
    ])
    assert.equal(model.length, 3)
    assert.equal(model[0].leftPct, 0)
    near(model[0].widthPct, 100 / 6)
    near(model[1].leftPct, 100 / 6)
    near(model[1].widthPct, 100 / 3)
    near(model[2].leftPct, 50)
    near(model[2].widthPct, 50)
    assert.equal(model[2].ratio, 1)
    assert.ok(model[0].ratio > 0 && model[0].ratio < model[1].ratio)
  })
})

describe('duneGradientOf', () => {
  test('coalesces same-colour runs, masks non-matching bands, and handles an empty model', () => {
    assert.equal(duneGradientOf([], null), 'none')
    const model = duneModelOf([
      { key: 'a', value: 10, color: 'red', tip: '' },
      { key: 'a', value: 10, color: 'red', tip: '' },
      { key: 'b', value: 20, color: 'blue', tip: '' },
    ])
    const base = duneGradientOf(model, null)
    assert.equal((base.match(/red/g) ?? []).length, 1)
    assert.ok(base.includes('red 0.0000% 50.0000%'))
    assert.ok(base.includes('blue 50.0000% 100.0000%'))
    const hot = duneGradientOf(model, 'a')
    assert.ok(hot.includes('red 0.0000% 50.0000%'))
    assert.ok(hot.includes('transparent 50.0000% 100.0000%'))
    assert.ok(duneGradientOf(model, 'missing').includes('transparent 0.0000% 100.0000%'))
  })
})

describe('duneBandAt', () => {
  test('finds the band under a percentage, including boundaries and the far edge', () => {
    const model = duneModelOf(BANDS)
    assert.equal(duneBandAt(model, 0), 0)
    assert.equal(duneBandAt(model, 16.6), 0)
    assert.equal(duneBandAt(model, 16.7), 1)
    assert.equal(duneBandAt(model, 49.9), 1)
    assert.equal(duneBandAt(model, 50), 2)
    assert.equal(duneBandAt(model, 100), 2)
  })
})

describe('duneColumnsOf', () => {
  test('returns an empty profile for no columns or no model', () => {
    assert.deepEqual(duneColumnsOf(duneModelOf(BANDS), 0), [])
    assert.deepEqual(duneColumnsOf([], 50), [])
  })

  test('samples wide and narrow bands into percentages that fit the field', () => {
    const wide = duneColumnsOf(duneModelOf(BANDS), 2)
    assert.equal(wide.length, 2)
    assert.ok(wide.every(col => col.topPct > 0 && col.topPct <= 100))

    const narrow: DuneBand[] = Array.from({ length: 100 }, (_, i) => ({
      key: i % 2 === 0 ? 'even' : 'odd',
      value: 1,
      color: i % 2 === 0 ? 'red' : 'blue',
      tip: '',
    }))
    const profile = duneColumnsOf(duneModelOf(narrow), 100)
    assert.equal(profile.length, 100)
    assert.ok(profile.every(col => col.key === 'even' || col.key === 'odd'))

    const equal = duneColumnsOf(duneModelOf([
      { key: 'a', value: 10, color: 'red', tip: '' },
      { key: 'b', value: 10, color: 'blue', tip: '' },
    ]), 1)
    assert.equal(equal.length, 1)
    assert.ok(equal[0].topPct > 0)
  })
})

describe('DuneStrip', () => {
  test('renders the dune frame with accessible name, sampled grains, and an initially hidden tip', async () => {
    const m = await mount(h(DuneStrip, { bands: BANDS, ariaLabel: 'Dune strip' }))
    assertElementAttribute(m.container, '.lc-dune', 'role', 'img')
    assertElementAttribute(m.container, '.lc-dune', 'aria-label', 'Dune strip')
    assert.ok(queryAll(m.container, '.lc-dune-col').length > 0)
    assertElementCount(m.container, '.lc-bar-tip', 1)
    assertElementAttribute(m.container, '.lc-bar-tip', 'class', 'lc-tip lc-bar-tip')
    assert.ok((m.container.querySelector('.lc-dune-base-base')?.getAttribute('style') ?? '').includes('--color-red-500'))
    await m.unmount()

    const fallback = await mount(h(DuneStrip, { bands: BANDS, ariaLabel: 'fallback' }))
    assertElementCount(fallback.container, '.lc-dune-col', 273)
    await fallback.unmount()

    const empty = await mount(h(DuneStrip, { bands: [], ariaLabel: 'empty' }))
    assertElementCount(empty.container, '.lc-dune', 0)
    await empty.unmount()
  })

  test('uses a measured width when the layout reports one', async () => {
    stubClientSizes({ 'lc-dune-plot': { width: 500 } })
    try {
      const m = await mount(h(DuneStrip, { bands: BANDS, ariaLabel: 'narrow' }))
      assertElementCount(m.container, '.lc-dune-col', 227)
      await m.unmount()
    } finally {
      restoreLayout()
    }
  })

  test('moving over the dune floats its tip, relays the kind, clamps at the edges, and clears on leave', async () => {
    let relayed: string | null = 'unset'
    const m = await mount(h(DuneStrip, { bands: BANDS, ariaLabel: 'Dune strip', onHoverKey: (key) => { relayed = key } }))
    const plot = query(m.container, '.lc-dune-plot')
    pinRect(plot, 1000, 32)
    await fireMove(plot, 10)
    const tip = query(m.container, '.lc-bar-tip')
    assert.ok(tip.className.includes('lc-bar-tip-on'))
    assertElementText(m.container, '.lc-bar-tip', 'first tip')
    assert.equal(tip.style.left, '10%')
    assert.equal(relayed, 'first')
    await fireMove(plot, 250)
    assertElementText(m.container, '.lc-bar-tip', 'second tip')
    assert.equal(relayed, 'second')
    await fireMove(plot, 750)
    assertElementText(m.container, '.lc-bar-tip', 'third tip')
    assert.equal(relayed, 'first')
    await unhover(plot)
    assert.equal(relayed, null)
    assertElementAttribute(m.container, '.lc-bar-tip', 'class', 'lc-tip lc-bar-tip')
    await m.unmount()

    const rightClamp = await mount(h(DuneStrip, { bands: [
      { key: 'big', value: 100, color: 'var(--color-red-500)', tip: 'big' },
      { key: 'tail', value: 1, color: 'var(--color-blue-500)', tip: 'tail' },
    ], ariaLabel: 'Dune strip' }))
    const rightPlot = query(rightClamp.container, '.lc-dune-plot')
    pinRect(rightPlot, 1000, 32)
    await fireMove(rightPlot, 999)
    assertElementText(rightClamp.container, '.lc-bar-tip', 'tail')
    assert.equal(query(rightClamp.container, '.lc-bar-tip').style.left, '90%')
    await unhover(rightPlot)
    await rightClamp.unmount()

    const inert = await mount(h(DuneStrip, { bands: BANDS, ariaLabel: 'Dune strip' }))
    const inertPlot = query(inert.container, '.lc-dune-plot')
    pinRect(inertPlot, 1000, 32)
    await fireMove(inertPlot, 250)
    assertElementText(inert.container, '.lc-bar-tip', 'second tip')
    await unhover(inertPlot)
    await inert.unmount()

    const narrow = await mount(h(DuneStrip, { bands: BANDS, ariaLabel: 'Dune strip' }))
    const narrowPlot = query(narrow.container, '.lc-dune-plot')
    pinRect(narrowPlot, 0, 32)
    await fireMove(narrowPlot, 500)
    assertElementAttribute(narrow.container, '.lc-bar-tip', 'class', 'lc-tip lc-bar-tip')
    await narrow.unmount()
  })

  test('shifts a wide tip inside the frame and drops the strip when bands disappear', async () => {
    const m = await mount(h(DuneStrip, { bands: BANDS, ariaLabel: 'Dune strip' }))
    const plot = query(m.container, '.lc-dune-plot')
    const tip = query(m.container, '.lc-bar-tip')
    pinRect(plot, 1000, 32)
    pinRect(tip, 300, 20)
    await fireMove(plot, 10)
    assert.equal(tip.style.left, '10%')
    assert.equal(tip.style.transform, 'translateX(calc(-50% + 50px))')
    await m.update(h(DuneStrip, { bands: [], ariaLabel: 'Dune strip' }))
    assertElementCount(m.container, '.lc-dune', 0)
    await m.unmount()
  })

  test('a hover key dims non-matching grains and lights the hot layer without floating the tip', async () => {
    const hovered = await mount(h(DuneStrip, { bands: BANDS, ariaLabel: 'Dune strip', hoverKey: 'first' }))
    assertElementHasClasses(hovered.container, '.lc-dune', ['lc-dune-hover'])
    assert.ok(queryAll(hovered.container, '.lc-dune-col-on').length > 0)
    assert.ok(queryAll(hovered.container, '.lc-dune-col-dim').length > 0)
    const hotStyle = query(hovered.container, '.lc-dune-base-hot').getAttribute('style') ?? ''
    assert.ok(hotStyle.includes('--color-red-500'))
    assert.ok(hotStyle.includes('transparent'))
    assertElementAttribute(hovered.container, '.lc-bar-tip', 'class', 'lc-tip lc-bar-tip')
    await hovered.unmount()

    const missing = await mount(h(DuneStrip, { bands: BANDS, ariaLabel: 'Dune strip', hoverKey: 'missing' }))
    assertElementAttribute(missing.container, '.lc-dune', 'class', 'lc-dune')
    assertElementCount(missing.container, '.lc-dune-col-on', 0)
    assertElementCount(missing.container, '.lc-dune-base-hot', 0)
    await missing.unmount()
  })
})

describe('DuneReserve', () => {
  test('draws the reserved Dune frame with no grains or tip', async () => {
    const m = await mount(h(DuneReserve))
    assertElementAttribute(m.container, '.lc-dune', 'aria-hidden', 'true')
    assertElementExists(m.container, '.lc-dune-field')
    assertElementExists(m.container, '.lc-dune-base')
    assertElementCount(m.container, '.lc-dune-col', 0)
    assertElementCount(m.container, '.lc-bar-tip', 0)
    await m.unmount()
  })
})
