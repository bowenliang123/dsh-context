// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act, createElement as h, createRef, useRef, useState, type ReactElement} from 'react'
import {describe, test, vi} from 'vitest'
import {makeDetailNote} from '../../../src/client/components/detailNote'
import {Donut, type DonutSegment, donutKeyAt} from '../../../src/client/components/donut'
import {makeNodeText} from '../../../src/client/components/nodes'
import {SliceList, type SliceRow} from '../../../src/client/components/sliceList'
import {clampTipLeft, TipBubble, tipShiftOf, tipShiftStyle, tipShiftTransform, useTipShift} from '../../../src/client/components/tip'
import {DICT_EN} from '../../../src/client/i18n'
import {
  assertElementAttribute,
  assertElementHasClasses,
  assertElementCount,
  assertElementExists,
  assertElementMissing,
  assertElementText,
  assertElementTexts,
  ControlledResizeObserver,
  makeKit,
  mount,
  query,
  queryAll,
  text,
  hover,
  unhover,
  focus,
  blur,
  pinRect,
  click,
} from '../helpers/kit'

describe('donut', () => {
  function HoverHarness(props: {segments: DonutSegment[]}) {
    const [hoverKey, setHoverKey] = useState<string | null>(null)
    return h(Donut, {segments: props.segments, centerTop: 'x', hoverKey, onHoverKey: setHoverKey})
  }

  describe('Donut', () => {
    test('segments render one circle each, in order, with accumulating offsets', async () => {
      const m = await mount(
        h(Donut, {
          segments: [
            {key: 'a', color: '#ff0000', value: 30},
            {key: 'b', color: '#00ff00', value: 70},
          ],
          centerTop: '2h 14m',
          centerSub: 'active time',
        }),
      )
      const circles = queryAll(m.container, 'circle')
      assert.equal(circles.length, 2)
      const dash = (el: Element): string => el.getAttribute('stroke-dasharray') ?? ''
      const offset = (el: Element): number => Number(el.getAttribute('stroke-dashoffset'))
      assert.equal(dash(circles[0]), '29.5 70.5')
      assert.equal(offset(circles[0]), 124.75)
      assert.equal(dash(circles[1]), '69.5 30.5')
      assert.equal(offset(circles[1]), 94.75)
      assertElementText(m.container, '.lc-donut-center b', '2h 14m')
      assertElementText(m.container, '.lc-donut-center span', 'active time')
      await m.unmount()
    })

    test('non-positive and non-finite values are skipped; the surviving positive slice paints alone', async () => {
      const m = await mount(
        h(Donut, {
          segments: [
            {key: 'a', color: '#ff0000', value: 0},
            {key: 'b', color: '#00ff00', value: -5},
            {key: 'c', color: '#0000ff', value: Number.NaN},
            {key: 'd', color: '#ffffff', value: 100},
          ],
          centerTop: 'x',
        }),
      )
      const circles = queryAll(m.container, 'circle')
      assert.equal(circles.length, 1)
      assert.equal(circles[0].style.stroke, 'rgb(255, 255, 255)')
      await m.unmount()
    })
  })

  describe('Donut slice divider', () => {
    const lenOf = (el: Element): number => Number((el.getAttribute('stroke-dasharray') ?? '').split(' ')[0])

    test('a lone slice keeps a full ring, and a sliver is cut a quarter per end', async () => {
      const lone = await mount(h(Donut, {segments: [{key: 'a', color: '#ff0000', value: 42}], centerTop: 'x'}))
      assert.equal(lenOf(query(lone.container, '.lc-donut-seg')), 100)
      await lone.unmount()

      const sliver = await mount(
        h(Donut, {
          segments: [
            {key: 'tiny', color: '#ff0000', value: 0.2},
            {key: 'rest', color: '#00ff00', value: 99.8},
          ],
          centerTop: 'x',
        }),
      )
      const [tiny, rest] = queryAll(sliver.container, '.lc-donut-seg')
      assert.ok(Math.abs(lenOf(tiny) - 0.1) < 1e-9)
      assert.ok(Math.abs(lenOf(rest) - 99.3) < 1e-9)
      await sliver.unmount()
    })
  })

  describe('Donut entrance sweep', () => {
    test('segments carry the sweep-in stagger slot in paint order', async () => {
      const m = await mount(
        h(Donut, {
          segments: [
            {key: 'a', color: '#ff0000', value: 30},
            {key: 'b', color: '#00ff00', value: 70},
          ],
          centerTop: 'x',
        }),
      )
      const arcs = queryAll(m.container, '.lc-donut-seg')
      assert.equal(arcs[0].style.getPropertyValue('--lc-i'), '0')
      assert.equal(arcs[1].style.getPropertyValue('--lc-i'), '1')
      await m.unmount()
    })
  })

  describe('Donut pop vector', () => {
    test('each arc carries its radial pop vector along its mid-angle', async () => {
      const m = await mount(
        h(Donut, {
          segments: [
            {key: 'a', color: '#ff0000', value: 25},
            {key: 'b', color: '#00ff00', value: 25},
            {key: 'c', color: '#0000ff', value: 50},
          ],
          centerTop: 'x',
        }),
      )
      const arcs = queryAll(m.container, '.lc-donut-seg')
      for (const [i, pctMid] of [12.5, 37.5, 75].entries()) {
        const angle = (pctMid / 100) * Math.PI * 2 - Math.PI / 2
        assert.equal(arcs[i].style.getPropertyValue('--pop-x'), `${(Math.cos(angle) * 2).toFixed(3)}px`)
        assert.equal(arcs[i].style.getPropertyValue('--pop-y'), `${(Math.sin(angle) * 2).toFixed(3)}px`)
      }
      await m.unmount()
    })
  })

  describe('Donut hover link', () => {
    const SEGS: DonutSegment[] = [
      {key: 'a', color: '#ff0000', value: 30},
      {key: 'b', color: '#00ff00', value: 70},
    ]

    function pointAt(pct: number, radiusOffset = 0, left = 0, top = 0): {clientX: number; clientY: number} {
      const r = 15.9155 * (118 / 42) + radiusOffset
      const angle = (pct / 100) * Math.PI * 2
      return {clientX: left + 59 + r * Math.sin(angle), clientY: top + 59 - r * Math.cos(angle)}
    }

    async function mouseMove(el: Element, point: {clientX: number; clientY: number}): Promise<void> {
      await act(async () => {
        el.dispatchEvent(new MouseEvent('mousemove', {bubbles: true, ...point}))
      })
    }

    test('donutKeyAt resolves angles from top clockwise and rejects the hole, outer space, and unmapped arcs', () => {
      const rect = {left: 10, top: 20, width: 118, height: 118}
      const at = (pct: number, radiusOffset = 0): {clientX: number; clientY: number} => pointAt(pct, radiusOffset, 10, 20)
      const arcs = [
        {key: 'a', end: 25},
        {key: 'b', end: 100},
      ]
      assert.equal(donutKeyAt(arcs, 69, 79, {left: 10, top: 20, width: 0, height: 0}), null)
      assert.equal(donutKeyAt(arcs, 69, 79, rect), null)
      assert.equal(donutKeyAt(arcs, at(25, 30).clientX, at(25, 30).clientY, rect), null)
      assert.equal(donutKeyAt(arcs, at(0).clientX, at(0).clientY, rect), 'a')
      assert.equal(donutKeyAt(arcs, at(25).clientX, at(25).clientY, rect), 'b')
      assert.equal(donutKeyAt(arcs, at(75).clientX, at(75).clientY, rect), 'b')
      assert.equal(donutKeyAt(arcs, at(96).clientX, at(96).clientY, rect), 'b')
      const outsideMap = at(50)
      assert.equal(donutKeyAt([{key: 'a', end: 40}], outsideMap.clientX, outsideMap.clientY, rect), null)
    })

    test('hovering an arc dims the ring and lights it; a ghost key or a relay-less ring stays at rest', async () => {
      const m = await mount(h(HoverHarness, {segments: SEGS}))
      pinRect(query(m.container, '.lc-donut'), 118, 118)
      const arcs = queryAll(m.container, '.lc-donut-seg')
      const cls = (el: Element): string => el.getAttribute('class') ?? ''
      await hover(arcs[0], pointAt(15))
      assertElementHasClasses(m.container, '.lc-donut', ['lc-donut-dim'])
      assert.ok(cls(arcs[0]).includes('lc-donut-seg-on'))
      assert.ok(!cls(arcs[1]).includes('lc-donut-seg-on'))
      await unhover(query(m.container, '.lc-donut'))
      assert.ok(!query(m.container, '.lc-donut').className.includes('lc-donut-dim'))
      assert.ok(!cls(arcs[0]).includes('lc-donut-seg-on'))
      await m.unmount()

      const ghost = await mount(h(Donut, {segments: SEGS, centerTop: 'x', hoverKey: 'ghost'}))
      assert.ok(!query(ghost.container, '.lc-donut').className.includes('lc-donut-dim'))
      await ghost.unmount()

      const inert = await mount(h(Donut, {segments: SEGS, centerTop: 'x'}))
      await hover(query(inert.container, '.lc-donut-seg'), pointAt(15))
      await unhover(query(inert.container, '.lc-donut'))
      assert.ok(!query(inert.container, '.lc-donut').className.includes('lc-donut-dim'))
      await inert.unmount()
    })

    test('moving from an arc into the hole or svg background clears hover; arc-to-arc moves stay lit', async () => {
      const m = await mount(h(HoverHarness, {segments: SEGS}))
      pinRect(query(m.container, '.lc-donut'), 118, 118)
      const arcs = queryAll(m.container, '.lc-donut-seg')
      await hover(arcs[0], pointAt(15))
      assertElementHasClasses(m.container, '.lc-donut', ['lc-donut-dim'])
      await hover(query(m.container, 'svg'), {clientX: 59, clientY: 59})
      assert.ok(!query(m.container, '.lc-donut').className.includes('lc-donut-dim'), 'moving into the donut hole clears hover')

      await hover(arcs[0], pointAt(15))
      await hover(arcs[1], pointAt(65))
      assert.ok(arcs[1].classList.contains('lc-donut-seg-on'), 'direct arc-to-arc hover lights the new arc')
      assert.ok(!arcs[0].classList.contains('lc-donut-seg-on'))
      await m.unmount()

      const inert = await mount(h(Donut, {segments: SEGS, centerTop: 'x'}))
      await hover(query(inert.container, 'svg'))
      assert.ok(!query(inert.container, '.lc-donut').className.includes('lc-donut-dim'))
      await inert.unmount()
    })

    test('hover at inner and segment-gap edges never oscillates when pop moves arcs away from a stationary cursor', async () => {
      const m = await mount(
        h(HoverHarness, {
          segments: [
            {key: 'a', color: '#ff0000', value: 50},
            {key: 'b', color: '#00ff00', value: 50},
          ],
        }),
      )
      pinRect(query(m.container, '.lc-donut'), 118, 118)
      const donutEl = query(m.container, '.lc-donut')
      const svg = query(m.container, 'svg')
      const arcs = queryAll(m.container, '.lc-donut-seg')
      const innerEdge = pointAt(25, -(2 * 118) / 42 + 0.5)

      await mouseMove(svg, innerEdge)
      assert.ok(arcs[0].classList.contains('lc-donut-seg-on'), 'inner edge starts on segment a')
      for (let i = 0; i < 8; i++) {
        await hover(svg, innerEdge)
        await mouseMove(svg, innerEdge)
        assert.ok(arcs[0].classList.contains('lc-donut-seg-on'), `synthetic boundary hover ${i} keeps segment a lit without clearing`)
        assert.ok(donutEl.classList.contains('lc-donut-dim'))
      }

      await mouseMove(svg, pointAt(49.9))
      assert.ok(arcs[0].classList.contains('lc-donut-seg-on'), 'approaching the divider gap stays on a')
      await mouseMove(svg, pointAt(50.1))
      assert.ok(arcs[1].classList.contains('lc-donut-seg-on'), 'crossing the divider boundary switches straight to b without a dead gap')
      assert.ok(!arcs[0].classList.contains('lc-donut-seg-on'))

      await mouseMove(svg, {clientX: 59, clientY: 59})
      assert.ok(!donutEl.className.includes('lc-donut-dim'), 'moving into the hole via mousemove clears hover')
      await mouseMove(svg, pointAt(75))
      assert.ok(arcs[1].classList.contains('lc-donut-seg-on'), 'mousemove back onto the ring lights b again')
      await m.unmount()
    })

    test('emits once per hovered key and re-asserts pointer hover after an external hoverKey change', async () => {
      const onHoverKey = vi.fn()
      function Controlled(props: {hoverKey: string | null}) {
        return h(Donut, {segments: SEGS, centerTop: 'x', hoverKey: props.hoverKey, onHoverKey})
      }
      const m = await mount(h(Controlled, {hoverKey: null}))
      pinRect(query(m.container, '.lc-donut'), 118, 118)
      const svg = query(m.container, 'svg')

      const pointA = pointAt(15)
      await mouseMove(svg, pointA)
      assert.deepEqual(onHoverKey.mock.calls, [['a']])
      await m.update(h(Controlled, {hoverKey: 'a'}))
      await mouseMove(svg, pointA)
      await hover(svg, pointA)
      assert.deepEqual(onHoverKey.mock.calls, [['a']], 'repeated moves over the already-highlighted key emit nothing')

      await m.update(h(Controlled, {hoverKey: 'b'}))
      await mouseMove(svg, pointA)
      assert.deepEqual(onHoverKey.mock.calls, [['a'], ['a']], 'external highlight change re-asserts the key under the pointer')

      await mouseMove(svg, {clientX: 59, clientY: 59})
      assert.deepEqual(onHoverKey.mock.calls, [['a'], ['a'], [null]])
      await m.unmount()
    })
  })
})

describe('tip', () => {
  describe('tipShiftOf', () => {
    test('shifts a centered tip back inside either edge and leaves a fitting one alone', () => {
      assert.equal(tipShiftOf(100, 80, 300), 0)
      assert.equal(tipShiftOf(10, 80, 300), 30)
      assert.equal(tipShiftOf(290, 80, 300), -30)
      assert.equal(tipShiftOf(45, 80, 300), 0)
    })
  })

  describe('clampTipLeft', () => {
    test('clamps the left edge to the frame on both sides, centers a fitting tip, and half-overflows an oversized one', () => {
      assert.equal(clampTipLeft(100, 80, 300), 60)
      assert.equal(clampTipLeft(0, 80, 300), 0)
      assert.equal(clampTipLeft(300, 80, 300), 220)
      assert.equal(clampTipLeft(150, 400, 300), -50)
    })
  })

  describe('tip transforms', () => {
    test('a zero shift keeps the plain centered transform and a signed one moves by pixels', () => {
      assert.equal(tipShiftTransform(0), 'translateX(-50%)')
      assert.equal(tipShiftTransform(6), 'translateX(calc(-50% + 6px))')
      assert.equal(tipShiftTransform(-6), 'translateX(calc(-50% - 6px))')
      assert.equal(tipShiftStyle(0), undefined)
      assert.deepEqual(tipShiftStyle(-6), {transform: 'translateX(calc(-50% - 6px))'})
    })
  })

  function ShiftProbe(props: {anchor: number | null}): ReactElement {
    const wrapRef = useRef<HTMLDivElement>(null)
    const tipRef = useRef<HTMLDivElement>(null)
    const shift = useTipShift(wrapRef, tipRef, props.anchor === null ? null : {unit: 'px', value: props.anchor})
    return h('div', {ref: wrapRef, className: 'probe-wrap'}, h('div', {ref: tipRef, className: 'probe-tip'}), h('span', {className: 'probe-shift'}, String(shift)))
  }

  describe('useTipShift', () => {
    test('measures the frame and tip, shifts an edge anchor inside, and resets when the anchor clears', async () => {
      const m = await mount(h(ShiftProbe, {anchor: null}))
      pinRect(query(m.container, '.probe-wrap'), 300)
      pinRect(query(m.container, '.probe-tip'), 80)
      await m.update(h(ShiftProbe, {anchor: 10}))
      assertElementText(m.container, '.probe-shift', '30')
      await m.update(h(ShiftProbe, {anchor: null}))
      assertElementText(m.container, '.probe-shift', '0')
      await m.unmount()
    })

    test('re-measures from the frame resize observer instead of every render', async () => {
      vi.stubGlobal('ResizeObserver', ControlledResizeObserver)
      ControlledResizeObserver.reset()
      try {
        const m = await mount(h(ShiftProbe, {anchor: 290}))
        pinRect(query(m.container, '.probe-wrap'), 300)
        pinRect(query(m.container, '.probe-tip'), 80)
        await act(async () => {
          for (const observer of ControlledResizeObserver.all) observer.callback([], {} as ResizeObserver)
        })
        assertElementText(m.container, '.probe-shift', '-30')
        pinRect(query(m.container, '.probe-wrap'), 600)
        await m.update(h(ShiftProbe, {anchor: 290}))
        assertElementText(m.container, '.probe-shift', '-30', 'a same-anchor render keeps the measured shift')
        await act(async () => {
          for (const observer of ControlledResizeObserver.all) observer.callback([], {} as ResizeObserver)
        })
        assertElementText(m.container, '.probe-shift', '0', 'the frame resize observer re-measures')
        await m.unmount()
      } finally {
        vi.unstubAllGlobals()
      }
    })

    test('percent anchors resolve against the frame width', async () => {
      function PctProbe(props: {leftPct: number}): ReactElement {
        const wrapRef = useRef<HTMLDivElement>(null)
        const tipRef = useRef<HTMLDivElement>(null)
        const shift = useTipShift(wrapRef, tipRef, {unit: 'pct', value: props.leftPct})
        return h('div', {ref: wrapRef, className: 'probe-wrap'}, h('div', {ref: tipRef, className: 'probe-tip'}), h('span', {className: 'probe-shift'}, String(shift)))
      }
      const m = await mount(h(PctProbe, {leftPct: 50}))
      pinRect(query(m.container, '.probe-wrap'), 300)
      pinRect(query(m.container, '.probe-tip'), 80)
      await m.update(h(PctProbe, {leftPct: 10}))
      assertElementText(m.container, '.probe-shift', '10')
      await m.update(h(PctProbe, {leftPct: 50}))
      assertElementText(m.container, '.probe-shift', '0')
      await m.unmount()
    })

    test('attaches the resize observer when the measured frame mounts late', async () => {
      vi.stubGlobal('ResizeObserver', ControlledResizeObserver)
      ControlledResizeObserver.reset()
      try {
        function LateProbe(props: {mounted: boolean; anchor: number | null}): ReactElement {
          const wrapRef = useRef<HTMLDivElement>(null)
          const tipRef = useRef<HTMLDivElement>(null)
          const shift = useTipShift(wrapRef, tipRef, props.anchor === null ? null : {unit: 'px', value: props.anchor})
          const frame = props.mounted ? h('div', {ref: wrapRef, className: 'late-wrap'}, h('div', {ref: tipRef, className: 'late-tip'})) : null
          return h('div', null, frame, h('span', {className: 'probe-shift'}, String(shift)))
        }
        const m = await mount(h(LateProbe, {mounted: false, anchor: null}))
        await m.update(h(LateProbe, {mounted: true, anchor: 290}))
        pinRect(query(m.container, '.late-wrap'), 300)
        pinRect(query(m.container, '.late-tip'), 80)
        await act(async () => {
          for (const observer of ControlledResizeObserver.all) observer.callback([], {} as ResizeObserver)
        })
        assertElementText(m.container, '.probe-shift', '-30', 'a late-mounted frame still gets a live observer')
        await m.unmount()
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })

  describe('TipBubble', () => {
    test('renders the head, figure and note as a tooltip only while shown', async () => {
      const tipRef = createRef<HTMLDivElement>()
      const m = await mount(h(TipBubble, {tipRef, className: 'lc-tip lc-bar-tip', onClass: 'lc-bar-tip-on', shown: true, style: {left: '25%'}, content: {head: 'Head', figure: '42', note: 'Note'}}))
      const bubble = query(m.container, '.lc-bar-tip')
      assert.equal(bubble.getAttribute('role'), 'tooltip')
      assert.equal(bubble.className, 'lc-tip lc-bar-tip lc-bar-tip-on')
      assertElementText(bubble, '.lc-bar-tip-head', 'Head')
      assertElementText(bubble, '.lc-bar-tip-fig', '42')
      assertElementText(bubble, '.lc-bar-tip-note', 'Note')
      await m.update(h(TipBubble, {tipRef, className: 'lc-tip lc-bar-tip', onClass: 'lc-bar-tip-on', shown: false, style: {left: '25%'}, content: {head: 'Head', figure: '42'}}))
      assert.equal(bubble.getAttribute('role'), null)
      assert.equal(bubble.className, 'lc-tip lc-bar-tip')
      assert.equal(bubble.childElementCount, 0)
      await m.unmount()
    })

    test('renders the delta, stat and plain layouts and tolerates missing fields', async () => {
      const tipRef = createRef<HTMLDivElement>()
      const base = {tipRef, className: 'lc-tip lc-bar-tip', onClass: 'lc-bar-tip-on', shown: true, style: {}}
      const m = await mount(h(TipBubble, {...base, content: {layout: 'delta', head: 'T1 S1', figure: 'Δ 0'}}))
      const bubble = query(m.container, '.lc-bar-tip')
      assertElementCount(bubble, '.lc-bar-tip-row', 0)
      assertElementCount(bubble, '.lc-bar-tip-divider', 0)
      assertElementAttribute(bubble, '.lc-bar-tip-fig', 'class', 'lc-bar-tip-fig')
      await m.update(h(TipBubble, {...base, content: {layout: 'stat', head: 'Used'}}))
      assertElementText(bubble, '.lc-bar-tip-head', 'Used')
      assertElementCount(bubble, '.lc-bar-tip-stat-fig', 0)
      assertElementCount(bubble, '.lc-bar-tip-stat-sub', 0)
      await m.update(h(TipBubble, {...base, content: {layout: 'stat', head: 'Used', headColor: '#123456', metric: '1.2k', meta: '5%'}}))
      assertElementCount(bubble, '.lc-bar-tip-dot', 1)
      assertElementText(bubble, '.lc-bar-tip-stat-head', 'Used1.2k')
      assertElementText(bubble, '.lc-bar-tip-stat-fig', '1.2k')
      assertElementText(bubble, '.lc-bar-tip-stat-sub', '5%')
      await m.update(h(TipBubble, {...base, content: {layout: 'delta', head: 'T1 S1', figure: 'Δ +1', tone: 'up', rows: []}}))
      assertElementHasClasses(bubble, '.lc-bar-tip-fig', ['lc-bar-tip-fig-up'])
      assertElementCount(bubble, '.lc-bar-tip-row', 0)
      await m.update(h(TipBubble, {...base, content: {head: 'Plain', figure: 'v'}}))
      assertElementCount(bubble, '.lc-bar-tip-note', 0)
      await m.unmount()
    })

    test('renders the brief skeleton and the step content lines', async () => {
      const tipRef = createRef<HTMLDivElement>()
      const base = {tipRef, className: 'lc-tip lc-bar-tip', onClass: 'lc-bar-tip-on', shown: true, style: {}}
      const m = await mount(h(TipBubble, {...base, content: {layout: 'delta', head: 'T1', figure: 'Δ +1', briefLoading: true}}))
      const bubble = query(m.container, '.lc-bar-tip')
      assertElementCount(bubble, '.lc-bar-tip-brief-skeleton', 1)
      assertElementCount(bubble, '.lc-bar-tip-brief-line', 0)
      await m.update(h(TipBubble, {...base, content: {layout: 'delta', head: 'T1', figure: 'Δ +1', briefLoading: true, brief: []}}))
      assertElementCount(bubble, '.lc-bar-tip-brief-skeleton', 1)
      await m.update(
        h(TipBubble, {
          ...base,
          content: {
            layout: 'delta',
            head: 'T1',
            figure: 'Δ +1',
            brief: [
              {color: '#112233', tag: 'User', text: 'Open'},
              {color: '#223344', text: 'a.ts', more: '+2'},
              {color: '#334455', tag: 'Response', text: 'Done'},
            ],
          },
        }),
      )
      assertElementCount(bubble, '.lc-bar-tip-brief-skeleton', 0)
      assertElementCount(bubble, '.lc-bar-tip-brief-line', 3)
      assertElementTexts(bubble, '.lc-bar-tip-brief-tag', ['User', 'Response'])
      assertElementTexts(bubble, '.lc-bar-tip-brief-text', ['Open', 'a.ts', 'Done'])
      assertElementText(bubble, '.lc-bar-tip-brief-more', '+2')
      await m.unmount()
    })
  })
})

describe('sliceList', () => {
  function HoverHarness(props: {rows: SliceRow[]}) {
    const [hoverKey, setHoverKey] = useState<string | null>(null)
    return h(SliceList, {rows: props.rows, hoverKey, onHoverKey: setHoverKey})
  }

  describe('SliceList', () => {
    test('rows render the primary line and the secondary count line in order', async () => {
      const m = await mount(
        h(SliceList, {
          rows: [
            {key: 'a', color: '#ff0000', label: 'Alpha', pct: '84%', count: '204.9k'},
            {key: 'b', color: '#00ff00', label: 'Beta', pct: '<1%', count: '3m 20s · 9 runs'},
          ],
        }),
      )
      const rows = queryAll(m.container, '.lc-sl-row')
      assert.equal(rows.length, 2)
      assert.equal(rows[0].querySelector('.lc-sl-pct')?.textContent, '84%')
      assert.equal(rows[0].querySelector('.lc-sl-dot')?.getAttribute('style'), 'background: rgb(255, 0, 0);')
      assert.equal(rows[0].querySelector('.lc-sl-label')?.textContent, 'Alpha')
      assert.equal(rows[0].querySelector('.lc-sl-sub')?.textContent, '204.9k')
      assert.equal(rows[1].querySelector('.lc-sl-pct')?.textContent, '<1%')
      assert.equal(rows[1].querySelector('.lc-sl-sub')?.textContent, '3m 20s · 9 runs')
      assert.equal(rows[0].style.getPropertyValue('--row-c'), '#ff0000')
      assert.equal(rows[1].style.getPropertyValue('--row-c'), '#00ff00')
      await m.unmount()
    })

    test('a row tip overrides the label tooltip and rides the row; a tipless row keeps the label title', async () => {
      const tip = 'Line one\n• Line two'
      const m = await mount(
        h(SliceList, {
          rows: [
            {key: 'a', color: '#ff0000', label: 'Alpha', pct: '1%', count: '1', tip},
            {key: 'b', color: '#00ff00', label: 'Beta', pct: '1%', count: '1'},
          ],
        }),
      )
      const rows = queryAll(m.container, '.lc-sl-row')
      assert.equal(rows[0].getAttribute('title'), tip)
      assert.equal(rows[0].querySelector('.lc-sl-label')?.getAttribute('title'), tip)
      assert.equal(rows[1].getAttribute('title'), null)
      assert.equal(rows[1].querySelector('.lc-sl-label')?.getAttribute('title'), 'Beta')
      await m.unmount()
    })

    test('a zero-figure row dims; an empty count renders no secondary line', async () => {
      const m = await mount(
        h(SliceList, {
          rows: [
            {key: 'a', color: '#ff0000', label: 'Alpha', pct: '0%', count: '—', dim: true},
            {key: 'b', color: '#00ff00', label: 'Beta', pct: '—', count: ''},
          ],
        }),
      )
      const rows = queryAll(m.container, '.lc-sl-row')
      assert.ok(rows[0].className.includes('lc-sl-row-dim'))
      assert.ok(!rows[1].className.includes('lc-sl-row-dim'))
      assertElementCount(m.container, '.lc-sl-sub', 1)
      assertElementCount(m.container, '.lc-sl-pct', 2)
      await m.unmount()
    })

    test('hovering a row lights it; leaving the list clears it; without a relay hovers stay inert', async () => {
      const rowsIn: SliceRow[] = [
        {key: 'a', color: '#ff0000', label: 'Alpha', pct: '84%', count: '204.9k'},
        {key: 'b', color: '#00ff00', label: 'Beta', pct: '<1%', count: '3m 20s · 9 runs'},
      ]
      const m = await mount(h(HoverHarness, {rows: rowsIn}))
      const rows = queryAll(m.container, '.lc-sl-row')
      await hover(rows[1])
      assert.ok(rows[1].className.includes('lc-sl-row-on'))
      assert.ok(!rows[0].className.includes('lc-sl-row-on'))
      await unhover(query(m.container, '.lc-sl'))
      assert.ok(!rows[1].className.includes('lc-sl-row-on'))
      await m.unmount()

      const inert = await mount(h(SliceList, {rows: [{key: 'a', color: '#ff0000', label: 'Alpha', pct: '1%', count: '1'}]}))
      await hover(query(inert.container, '.lc-sl-row'))
      await unhover(query(inert.container, '.lc-sl'))
      assertElementCount(inert.container, '.lc-sl-row-on', 0)
      await inert.unmount()
    })

    test('moving into the list blank area clears hover; moving within a row or directly to another row keeps hover', async () => {
      const rowsIn: SliceRow[] = [
        {key: 'a', color: '#ff0000', label: 'Alpha', pct: '84%', count: '204.9k'},
        {key: 'b', color: '#00ff00', label: 'Beta', pct: '<1%', count: '3m 20s · 9 runs'},
      ]
      const m = await mount(h(HoverHarness, {rows: rowsIn}))
      const list = query(m.container, '.lc-sl')
      const rows = queryAll(m.container, '.lc-sl-row')
      await hover(rows[1])
      assertElementCount(m.container, '.lc-sl-row-on', 1)
      await hover(list)
      assertElementCount(m.container, '.lc-sl-row-on', 0, 'pointer over the list background (empty cell or gap) clears hover')

      await hover(rows[0])
      await hover(query(rows[0], '.lc-sl-label'))
      assertElementCount(m.container, '.lc-sl-row-on', 1, 'moving within a row does not clear hover')

      await hover(rows[1])
      assertElementCount(m.container, '.lc-sl-row-on', 1)
      assert.ok(rows[1].className.includes('lc-sl-row-on'))
      await m.unmount()

      const inert = await mount(h(SliceList, {rows: rowsIn}))
      await hover(query(inert.container, '.lc-sl'))
      assertElementCount(inert.container, '.lc-sl-row-on', 0)
      await inert.unmount()
    })

    test('focusing a row lights it like hover; blur clears it; rows tab only when a relay is wired', async () => {
      const rowsIn: SliceRow[] = [
        {key: 'a', color: '#ff0000', label: 'Alpha', pct: '84%', count: '204.9k'},
        {key: 'b', color: '#00ff00', label: 'Beta', pct: '<1%', count: '3m 20s · 9 runs'},
      ]
      const m = await mount(h(HoverHarness, {rows: rowsIn}))
      const rows = queryAll(m.container, '.lc-sl-row')
      assert.equal(rows[0].getAttribute('tabindex'), '0')
      await focus(rows[0])
      assert.ok(rows[0].className.includes('lc-sl-row-on'))
      await focus(rows[1])
      assert.ok(rows[1].className.includes('lc-sl-row-on'))
      assert.ok(!rows[0].className.includes('lc-sl-row-on'))
      await blur(rows[1])
      assert.ok(!rows[1].className.includes('lc-sl-row-on'))
      await m.unmount()

      const inert = await mount(h(SliceList, {rows: [{key: 'a', color: '#ff0000', label: 'Alpha', pct: '1%', count: '1'}]}))
      assertElementAttribute(inert.container, '.lc-sl-row', 'tabindex', null)
      await inert.unmount()
    })
  })
})

describe('nodes', () => {
  const kit = makeKit()
  const nodeText = makeNodeText(kit)

  describe('makeNodeText', () => {
    test('tool results name the tool; failures carry the warning glyph; a skill tag leads only off the tool arm', () => {
      assert.equal(nodeText({seq: 1, cat: 'tool', tokens: 1, tool: 'bash'}), 'Tool Result ← bash')
      assert.equal(nodeText({seq: 1, cat: 'tool', tokens: 1}), 'Tool Result')
      assert.equal(nodeText({seq: 1, cat: 'tool', tokens: 1, tool: 'bash', err: true}), 'Tool Result ← bash ⚠')
      assert.equal(nodeText({seq: 1, cat: 'tool', tokens: 1, skill: 'code-review'}), 'Tool Result')
      assert.equal(nodeText({seq: 1, cat: 'inject', tokens: 1, skill: 'code-review'}), 'Skill: code-review')
    })

    test('assistant replies show text, a calls breadcrumb, or the empty marker', () => {
      assert.equal(nodeText({seq: 1, cat: 'assistant', tokens: 1, text: 'hi'}), 'hi')
      assert.equal(nodeText({seq: 1, cat: 'assistant', tokens: 1, calls: ['bash', 'read']}), 'Calls bash, read')
      assert.equal(nodeText({seq: 1, cat: 'assistant', tokens: 1}), '(empty reply)')
    })

    test('snapshot-form text gets the snapshot prefix; plain text shows as-is', () => {
      assert.equal(nodeText({seq: 1, cat: 'inject', tokens: 1, form: 'snapshot', text: 'a, b'}), 'Snapshot: a, b')
      assert.equal(nodeText({seq: 1, cat: 'user', tokens: 1, text: 'plain'}), 'plain')
    })

    test('textless injects label their form; anything else is a non-text message', () => {
      assert.equal(nodeText({seq: 1, cat: 'inject', tokens: 1, form: 'notice'}), 'Notice')
      assert.equal(nodeText({seq: 1, cat: 'inject', tokens: 1}), 'Context Injection')
      assert.equal(nodeText({seq: 1, cat: 'user', tokens: 1}), '(non-text message)')
    })
  })
})

describe('detailNote', () => {
  const DetailNote = makeDetailNote(makeKit())

  describe('DetailNote', () => {
    test('the loading strip paints the pending bar in the default well', async () => {
      const m = await mount(h(DetailNote, {state: 'loading' as const}))
      const note = query(m.container, 'div')
      assert.equal(note.className, 'lc-empty', 'the default well class')
      assert.equal(note.getAttribute('aria-busy'), 'true')
      assertElementExists(note, '.lc-skel-note', 'the bar replaces the text claim')
      await m.unmount()
    })

    test('the failed strip arms the retry button; the caller class applies', async () => {
      let retries = 0
      const m = await mount(
        h(DetailNote, {
          state: 'failed' as const,
          onRetry: () => {
            retries++
          },
          className: 'lc-br-note',
        }),
      )
      assertElementAttribute(m.container, 'div', 'class', 'lc-br-note')
      await click(query(m.container, '.lc-br-retry'))
      assert.equal(retries, 1)
      await m.unmount()
    })

    test('a failed note without a retry callback renders the inert text', async () => {
      const m = await mount(h(DetailNote, {state: 'failed' as const}))
      assert.equal(text(m.container), DICT_EN['detail.loadFailed'])
      assertElementMissing(m.container, 'button')
      await m.unmount()
    })
  })
})
