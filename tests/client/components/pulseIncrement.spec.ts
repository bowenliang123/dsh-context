// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act, createElement as h} from 'react'
import {describe, test, vi} from 'vitest'
import type {CommsAgent} from '../../../src/client/commsModel'
import {PulseIncrement, incrementRangeKeysOf, isPartialActive, type PulseIncrementProps} from '../../../src/client/components/pulseIncrement'
import {agentResolverOf} from '../../../src/client/fleetAgents'
import type {CommsRow, FleetDelegationRow} from '../../../src/client/fleetDetail'
import type {IncrementRequest} from '../../../src/client/fleetSeries'
import type {PulseIncrementFlagEvent} from '../../../src/client/pulseIncrementModel'
import {
  assertElementAttribute,
  assertElementCount,
  assertElementExists,
  assertElementHasClasses,
  assertElementMissing,
  assertElementText,
  blur,
  click,
  focus,
  keydown,
  makeKit,
  mount,
  press,
  query,
  queryAll,
} from '../helpers/kit'
import {cssRulesOf, pulseContainerRules, pulseCss} from '../helpers/pulseCss'

const kit = makeKit()

const SERIES = new Map<string, readonly IncrementRequest[]>([
  [
    'root',
    [
      {time: 0, total: 10},
      {time: 120_000, total: 20},
    ],
  ],
  [
    'p1',
    [
      {time: 0, total: 4},
      {time: 240_000, total: 8},
    ],
  ],
  ['p2', [{time: 180_000, total: 6}]],
])

const DELEGATIONS: FleetDelegationRow[] = [
  {key: 'd1', from: 'root', to: 'p1', time: 0, seq: 1, mode: 'continuable', label: 'Alpha task'},
  {key: 'd2', from: 'root', to: 'p2', time: 180_000, seq: 2, mode: 'one-shot', label: 'Beta task'},
]

const COMMS: CommsRow[] = [
  {key: 'r1', to: 'root', from: 'p1', seq: 3, time: 120_000, kind: 'settled', text: 'alpha done', summary: 'alpha done'},
  {key: 'r2', to: 'root', from: 'p2', seq: 4, time: 120_000, kind: 'settled', text: 'beta done', summary: 'beta done'},
  {key: 'r3', to: 'root', from: 'p1', seq: 5, time: 180_000, kind: 'settled', text: 'alpha more', summary: 'alpha more'},
  {key: 'r4', to: 'root', from: 'p1', seq: 6, time: 240_000, kind: 'settled', text: 'alpha final', summary: 'alpha final'},
]

const AGENTS = new Map<string, CommsAgent>([
  ['root', {id: 'root', name: 'Root Agent', role: 'lead', self: true, hue: 'rgb(10, 20, 30)'}],
  ['p1', {id: 'p1', name: 'Alpha Worker', role: 'subagent', self: false, hue: 'rgb(40, 50, 60)'}],
  ['p2', {id: 'p2', name: 'Beta Worker', role: 'subagent', self: false, hue: 'rgb(70, 80, 90)'}],
])

const USAGE = new Map<string, number>([
  ['root', 2_000_000],
  ['p1', 500_000],
  ['p2', 300_000],
])

function rectOf(left: number, top: number, width: number, height: number): DOMRect {
  return {left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({})}
}

function stubRect(el: Element, rect: DOMRect): void {
  Object.defineProperty(el, 'getBoundingClientRect', {configurable: true, value: () => rect})
}

async function pointerOver(el: Element): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerover', {bubbles: true, pointerType: 'mouse'}))
  })
}

async function pointerOut(el: Element, relatedTarget: EventTarget | null = document.body): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerout', {bubbles: true, pointerType: 'mouse', relatedTarget}))
  })
}

async function pointerMove(el: Element, clientX: number, clientY: number): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointermove', {bubbles: true, clientX, clientY, pointerType: 'mouse'}))
  })
}

async function pointerClick(el: Element, clientX: number): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', {bubbles: true, clientX, clientY: 0}))
  })
}

type Props = Partial<PulseIncrementProps>

function makeProps(overrides: Props = {}): PulseIncrementProps {
  return {
    currentId: 'root',
    series: SERIES,
    pending: false,
    failed: false,
    onRetry: vi.fn(),
    agents: AGENTS,
    agentOf: agentResolverOf(AGENTS, new Map(), new Map(), kit.t),
    usage: USAGE,
    delegations: DELEGATIONS,
    comms: COMMS,
    selectedAgent: null,
    hoveredAgent: null,
    selectedEventKey: null,
    selectedDelegationKey: null,
    t: kit.t,
    onSelectAgent: vi.fn(),
    onHoverAgent: vi.fn(),
    onPickTeamEvent: vi.fn(),
    onClearTeamEvent: vi.fn(),
    ...overrides,
  }
}

function flagOf(container: HTMLElement, minute: string): HTMLButtonElement {
  const found = queryAll<HTMLButtonElement>(container, '.lc-inc-flag-head').find(button => (button.getAttribute('aria-label') ?? '').startsWith(minute))
  if (found === undefined) throw new Error(`flag not found: ${minute}`)
  return found
}

function flagWrapOf(container: HTMLElement, minute: string): Element {
  const el = flagOf(container, minute).parentElement
  assert.ok(el !== null)
  return el
}

function rowOf(container: HTMLElement, index: number): HTMLButtonElement {
  return queryAll<HTMLButtonElement>(container, '.lc-inc-row')[index]
}

function layerOf(container: HTMLElement, id: string): SVGPathElement {
  return query<SVGPathElement>(container, `.lc-inc-layer[data-agent="${id}"]`)
}

function ticksText(container: ParentNode): string[] {
  return queryAll(container, '.lc-inc-tick').map(tick => tick.textContent ?? '')
}

const textsOf = (container: ParentNode, sel: string): (string | null)[] => queryAll(container, sel).map(el => el.textContent)
const subTextOf = (els: readonly Element[], sel: string): (string | null | undefined)[] => els.map(el => el.querySelector(sel)?.textContent)

describe('PulseIncrement', () => {
  test('range buckets switch the ledger wording to range labels', () => {
    assert.deepEqual(incrementRangeKeysOf(1), {hint: 'fleet.increment.hint', ledger: 'fleet.increment.ledgerMinute', tag: 'fleet.increment.tagMinute', caption: 'fleet.increment.captionMinute'})
    assert.deepEqual(incrementRangeKeysOf(2), {
      hint: 'fleet.increment.hintRange',
      ledger: 'fleet.increment.ledgerMinuteRange',
      tag: 'fleet.increment.tagMinuteRange',
      caption: 'fleet.increment.captionMinuteRange',
    })
  })

  test('top and bottom plots share equal row tracks and padding for identical drawing heights', () => {
    const rules = cssRulesOf(pulseCss())
    const rows = 'grid-template-rows: minmax(0, 1fr) minmax(0, 1fr) 17px'
    for (const selector of ['.lc-inc-labels', '.lc-inc-plot-wrap']) {
      const matched = rules.filter(rule => rule.selectors.includes(selector))
      assert.ok(matched.length === 1 && matched[0].body.includes(rows), `${selector} uses equal plot rows`)
    }
    const sharedPad = rules.filter(rule => rule.selectors.includes('.lc-inc-plot-top') && rule.selectors.includes('.lc-inc-plot-bottom'))
    assert.equal(sharedPad.length, 1, 'both plots share one padding rule')
    assert.ok(sharedPad[0].body.includes('padding-top: 12px') && !sharedPad[0].body.includes('padding-bottom'), 'shared rule sets 12px top padding and no bottom padding')
    for (const name of ['.lc-inc-plot-top', '.lc-inc-plot-bottom']) {
      const padded = rules.filter(rule => rule.body.includes('padding') && rule.selectors.some(selector => selector.includes(name)))
      assert.deepEqual(padded, sharedPad, `${name} has no other padding override`)
    }
    const waves = rules.find(rule => rule.selectors.includes('.lc-inc-waves'))
    assert.ok(waves?.body.includes('top: calc(50% - 27.5px)'), 'wave pills stay anchored to the top baseline')
  })

  test('step outlines close both end columns to the baseline without container clipping', async () => {
    const rules = cssRulesOf(pulseCss())
    const sharedPlot = rules.find(rule => rule.selectors.includes('.lc-inc-plot-top') && rule.selectors.includes('.lc-inc-plot-bottom'))
    assert.ok(sharedPlot?.body.includes('overflow: visible'), 'plot containers do not clip half of the boundary strokes')

    const m = await mount(h(PulseIncrement, makeProps()))
    const root = m.container
    assert.equal(query(root, '.lc-inc-step-current').getAttribute('d'), 'M 0 100 V 6 H 200 V 100 H 400 V 6 H 600 V 100 H 800 V 100 H 1000 V 100')
    assert.equal(query(root, '.lc-inc-stack-line').getAttribute('d'), 'M 0 100 V 37.333333333333336 H 200 V 100 H 400 V 100 H 600 V 6 H 800 V 37.333333333333336 H 1000 V 100')
    await m.unmount()
  })

  test('wide increment cards use a 3:1 track ratio and fold below 1100px container width', () => {
    const css = pulseCss()
    const rules = cssRulesOf(css)
    const containers = pulseContainerRules(css)
    const base = rules.find(rule => rule.selectors.length === 1 && rule.selectors[0] === '.lc-inc' && rule.body.includes('display: grid'))
    assert.ok(base?.body.includes('grid-template-columns: minmax(0, 1fr)'), 'narrow layout stacks cards in one column')
    const wide = containers.find(entry => entry.query === 'min-width: 1100px' && entry.rules.some(rule => rule.selectors.length === 1 && rule.selectors[0] === '.lc-inc'))
    assert.ok(wide, '1100px two-column container block exists')
    const mainTrack = wide.rules.find(rule => rule.selectors.length === 1 && rule.selectors[0] === '.lc-inc')
    const ledgerTrack = wide.rules.find(rule => rule.selectors.length === 1 && rule.selectors[0] === '.lc-inc-ledger')
    assert.ok(mainTrack?.body.includes('grid-template-columns: minmax(0, 3fr) minmax(0, 1fr)'), '1100px block gives main and side cards 3fr and 1fr tracks')
    assert.ok(ledgerTrack?.body.includes('grid-template-columns: minmax(0, 1fr)'), '1100px block switches the side ledger to one column')
    const folded = containers.find(entry => entry.query === 'max-width: 1099px' && entry.rules.some(rule => rule.selectors.length === 1 && rule.selectors[0] === '.lc-inc-ledger'))
    assert.ok(
      folded?.rules.some(rule => rule.body.includes('repeat(2, minmax(0, 1fr))')),
      'below 1100px stacked ledger uses two columns',
    )
    assert.ok(!css.includes('minmax(0, 1fr) 342px'), 'side card is no longer fixed at 342px')
    const legacy = containers.filter(entry => entry.query === 'min-width: 900px' || entry.query === 'max-width: 899px')
    assert.ok(!legacy.some(entry => entry.rules.some(rule => rule.selectors.some(s => s === '.lc-inc' || s === '.lc-inc-ledger' || s.startsWith('.lc-inc.is-solo')))))
  })

  test('shows a skeleton while pending and the empty or failed card otherwise', async () => {
    const props = makeProps({series: new Map(), pending: true})
    const m = await mount(h(PulseIncrement, props))
    assertElementExists(m.container, '.lc-inc.lc-inc-loading')
    assertElementMissing(m.container, '.lc-inc-empty')
    assertElementExists(m.container, '.lc-inc-loading-main')
    assertElementExists(m.container, '.lc-inc-loading-side')
    assertElementExists(m.container, '.lc-inc-loading-plot .lc-skel-plot')
    assertElementAttribute(m.container, '.lc-inc.lc-inc-loading', 'aria-busy', 'true')
    assertElementText(m.container, '.lc-inc-window', kit.t('fleet.increment.loading'))
    await m.update(h(PulseIncrement, {...props, series: SERIES, pending: true}))
    assertElementExists(m.container, '.lc-inc.lc-inc-loading')
    assertElementMissing(m.container, '.lc-inc-empty')
    await m.update(h(PulseIncrement, {...props, pending: false}))
    assertElementExists(m.container, '.lc-inc.lc-inc-empty')
    assertElementMissing(m.container, '.lc-inc-loading')
    assertElementMissing(m.container, '.lc-inc-main')
    assertElementMissing(m.container, '.lc-inc-retry')
    assertElementText(m.container, '.lc-inc-empty-note', kit.t('fleet.increment.empty'))
    const retry = vi.fn()
    await m.update(h(PulseIncrement, {...props, pending: false, failed: true, onRetry: retry}))
    assertElementText(m.container, '.lc-inc-empty-note', kit.t('fleet.increment.loadFailed'))
    assertElementExists(m.container, '.lc-inc-retry')
    await click(query(m.container, '.lc-inc-retry'))
    assert.equal(retry.mock.calls.length, 1)
    await m.unmount()
  })

  test('a failed background refresh keeps the chart and offers retry', async () => {
    const props = makeProps({failed: true})
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    assertElementExists(root, '.lc-inc-main')
    assertElementExists(root, '.lc-inc-head-retry')
    assertElementMissing(root, '.lc-inc-empty')
    assertElementAttribute(root, '.lc-inc-head-retry', 'title', kit.t('fleet.increment.loadFailed'))
    await click(query(root, '.lc-inc-head-retry'))
    assert.equal((props.onRetry as ReturnType<typeof vi.fn>).mock.calls.length, 1)
    await m.unmount()
  })

  test('renders the dual-track chart, wave chips, team flags, and the full ledger', async () => {
    const props = makeProps()
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    assertElementHasClasses(root, '.lc-inc', [])
    assertElementMissing(root, '.lc-inc.is-solo')
    assertElementText(root, '.lc-inc-heading h3', kit.t('fleet.increment.title'))
    assertElementAttribute(root, '.lc-inc-info', 'aria-label', kit.t('fleet.increment.definition'))
    assertElementAttribute(root, '.lc-inc-info', 'data-tip', kit.t('fleet.increment.definition'))
    assertElementMissing(root, '.lc-inc-sub')
    assertElementText(root, '.lc-inc-hint', kit.t('fleet.increment.hint'))
    assertElementText(root, '.lc-inc-window', kit.t('tip.duration', {n: '5m'}))
    assertElementText(root, '.lc-inc-label-top .lc-inc-label-k', kit.t('fleet.increment.currentAdded'))
    assertElementText(root, '.lc-inc-label-bottom .lc-inc-label-k', kit.t('fleet.increment.others'))
    assertElementText(root, '.lc-inc-label-top b', '+20')
    assertElementText(root, '.lc-inc-label-top small', `${kit.t('agents.steps', {n: 2})} · ${kit.t('fleet.increment.peak', {value: '10'})}`)
    assertElementText(root, '.lc-inc-label-bottom b', '+14')
    assertElementText(root, '.lc-inc-label-bottom small', `${kit.t('agents.chip.count', {n: 2})} · ${kit.t('agents.steps', {n: 3})} · ${kit.t('fleet.increment.peak', {value: '6'})}`)
    assertElementCount(root, '.lc-inc-plot-top svg', 1)
    assertElementCount(root, '.lc-inc-plot-bottom svg', 1)
    assertElementExists(root, '.lc-inc-plot-bottom')
    assert.equal(queryAll(root, '.lc-inc-tick')[0].className, 'lc-inc-tick start')
    assert.equal(queryAll(root, '.lc-inc-tick')[1].className, 'lc-inc-tick end')
    assert.deepEqual(ticksText(root), ['0:00', '0:05'])
    assert.deepEqual(textsOf(root, '.lc-inc-wave'), ['01', '02'])
    assert.equal(queryAll(root, '.lc-inc-wave')[0].getAttribute('title'), `${kit.t('fleet.increment.wave', {n: '01'})} · 0:00–0:05 · ${kit.t('agents.chip.count', {n: 1})}`)
    assert.equal(queryAll(root, '.lc-inc-wave')[0].getAttribute('aria-pressed'), 'false')
    assert.equal(queryAll(root, '.lc-inc-wave')[0].style.left, '0%')
    assert.equal(queryAll(root, '.lc-inc-wave')[1].style.left, '60%')
    assertElementCount(root, '.lc-inc-plot-top svg rect[fill]', 2)
    assert.equal(queryAll(root, '.lc-inc-plot-top svg rect[fill]')[0].getAttribute('fill-opacity'), '0.05')
    const rows = queryAll<HTMLButtonElement>(root, '.lc-inc-row')
    assert.equal(rows.length, 3)
    assert.deepEqual(subTextOf(rows, '.lc-inc-row-name'), [kit.t('stats.currentAgent'), 'Alpha Worker', 'Beta Worker'])
    assert.deepEqual(subTextOf(rows, '.lc-inc-value'), ['2.0M', '500.0k', '300.0k'])
    assert.deepEqual(
      rows.map(row => row.querySelector<HTMLElement>('.lc-inc-fill')?.style.width),
      ['100%', '25%', '15%'],
    )
    assertElementHasClasses(root, '.lc-inc-row:nth-child(1)', ['is-top'])
    assert.ok(rows.every(row => row.getAttribute('aria-pressed') === 'false'))
    assertElementText(root, '.lc-inc-side-title h3', kit.t('fleet.increment.ledgerFull'))
    assertElementText(root, '.lc-inc-mode-tag', kit.t('fleet.increment.tagTotal'))
    assertElementText(root, '.lc-inc-mode-sub', `${kit.t('agents.chip.count', {n: 3})} · ${kit.t('agents.steps', {n: 5})}`)
    assertElementText(root, '.lc-inc-side-total b', '2.8M')
    assertElementText(root, '.lc-inc-side-total small', kit.t('fleet.increment.captionFull'))
    assertElementAttribute(root, '.lc-inc-side', 'aria-label', kit.t('fleet.increment.ledgerAria'))
    const flags = queryAll<HTMLButtonElement>(root, '.lc-inc-flag-head')
    assert.equal(flags.length, 4)
    assert.deepEqual(
      flags.map(flag => flag.getAttribute('aria-label')),
      [
        `0:00 · ${kit.t('fleet.pulse.delegationShort')}`,
        `0:02 · ${kit.t('fleet.increment.reportKind')} ×2`,
        `0:03 · ${kit.t('fleet.pulse.delegationShort')} · ${kit.t('fleet.increment.reportKind')}`,
        `0:04 · ${kit.t('fleet.increment.reportKind')}`,
      ],
    )
    assert.ok(flags.every(flag => flag.getAttribute('aria-pressed') === 'false'))
    assertElementCount(root, '.lc-inc-flag-glyph.is-delegation', 2)
    assertElementCount(root, '.lc-inc-flag-glyph.is-report', 3)
    assertElementCount(root, '.lc-inc-flag-count', 1)
    assertElementCount(root, '.lc-inc-flag.is-active', 0)
    assertElementCount(root, '.lc-inc-flag.is-dim', 0)
    assertElementCount(root, '.lc-inc-flag.is-hover', 0)
    await m.unmount()
  })

  test('solo sessions drop the other-agent track and keep the current ledger', async () => {
    const series = new Map<string, readonly IncrementRequest[]>([['root', [{time: 0, total: 5}]]])
    const props = makeProps({series, agents: new Map(), usage: new Map(), delegations: [], comms: []})
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    assertElementExists(root, '.lc-inc.is-solo')
    assertElementText(root, '.lc-inc-window', kit.t('tip.duration', {n: '1m'}))
    assertElementMissing(root, '.lc-inc-label-bottom')
    assertElementMissing(root, '.lc-inc-plot-bottom')
    assertElementCount(root, '.lc-inc-layer', 0)
    assertElementCount(root, '.lc-inc-wave', 0)
    assertElementCount(root, '.lc-inc-flag', 0)
    assertElementCount(root, '.lc-inc-row', 1)
    assertElementMissing(root, '.lc-inc-solo-note')
    assertElementText(root, '.lc-inc-label-top b', '+5')
    assertElementText(root, '.lc-inc-row .lc-inc-value', '—')
    assertElementText(root, '.lc-inc-side-total b', '—')
    assertElementCount(root, '.lc-inc-tick', 2)
    assert.equal(queryAll(root, '.lc-inc-tick')[0].className, 'lc-inc-tick start')
    assert.equal(queryAll(root, '.lc-inc-tick')[1].className, 'lc-inc-tick end')
    assert.deepEqual(ticksText(root), ['0:00', '0:01'])
    await m.unmount()
  })

  test('active axes compress idle time and label the window as active time', async () => {
    const series = new Map<string, readonly IncrementRequest[]>([
      [
        'root',
        [
          {time: 0, total: 10},
          {time: 600_000, total: 20},
        ],
      ],
      ['p1', [{time: 300_000, total: 5}]],
    ])
    const spans = new Map([
      [
        'root',
        [
          {start: -30_000, end: 30_000},
          {start: 570_000, end: 630_000},
        ],
      ],
      ['p1', [{start: 270_000, end: 330_000}]],
    ])
    const props = makeProps({series, spans, delegations: [], comms: []})
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    assertElementText(root, '.lc-inc-window', kit.t('fleet.increment.activeWindow', {n: '3m'}))
    assert.deepEqual(ticksText(root), ['0:00', '0:03'])
    assertElementExists(root, '.lc-inc-plot-bottom')
    await m.unmount()
  })

  test('long sessions keep ticks readable and right-align the last wave chip', async () => {
    const series = new Map<string, readonly IncrementRequest[]>([
      ['root', [{time: 0, total: 1}]],
      ['p1', [{time: 59 * 60_000, total: 1}]],
      ['p2', [{time: 30 * 60_000, total: 1}]],
    ])
    const delegations: FleetDelegationRow[] = [
      {key: 'd1', from: 'root', to: 'p1', time: 59 * 60_000, seq: 1, mode: 'one-shot'},
      {key: 'd2', from: 'root', to: 'p2', time: 30 * 60_000, seq: 2, mode: 'one-shot'},
      {key: 'd0', from: 'root', to: 'p2', time: 0, seq: 3, mode: 'one-shot'},
    ]
    const props = makeProps({series, delegations, comms: [], agents: new Map()})
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    assertElementText(root, '.lc-inc-window', kit.t('tip.duration', {n: '1h'}))
    assert.deepEqual(ticksText(root), ['0:00', '0:10', '0:20', '0:30', '0:40', '0:50', '1:00'])
    const waves = queryAll(root, '.lc-inc-wave')
    assert.equal(waves[0].style.left, '0%')
    assert.equal(waves[1].style.right, '2px')
    assert.equal(waves[1].style.left, '')
    assert.deepEqual(textsOf(root, '.lc-inc-row .lc-inc-row-name'), [kit.t('stats.currentAgent'), 'p1', 'p2'])
    assert.deepEqual(
      queryAll(root, '.lc-inc-flag').map(el => el.querySelector('.lc-inc-flag-head')?.getAttribute('aria-label')),
      [`0:00 · ${kit.t('fleet.pulse.delegationShort')}`, `0:30 · ${kit.t('fleet.pulse.delegationShort')}`, `0:59 · ${kit.t('fleet.pulse.delegationShort')}`],
    )
    await m.unmount()
  })

  test('minute hover drives the ledger, tooltip, cursor, and agent hover linkage', async () => {
    const props = makeProps()
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    const plot = query(root, '.lc-inc-plot-wrap')
    const topSvg = query<SVGSVGElement>(root, '.lc-inc-plot-top svg')
    const bottomSvg = query<SVGSVGElement>(root, '.lc-inc-plot-bottom svg')
    stubRect(plot, rectOf(0, 0, 1000, 188))
    stubRect(bottomSvg, rectOf(0, 100, 1000, 80))
    const onHover = props.onHoverAgent as ReturnType<typeof vi.fn>
    await pointerMove(topSvg, 100, 20)
    assert.equal(onHover.mock.calls.at(-1)?.[0], 'root')
    assertElementText(root, '.lc-inc-side-title h3', kit.t('fleet.increment.ledgerMinute'))
    assertElementText(root, '.lc-inc-mode-tag', kit.t('fleet.increment.tagMinute'))
    assertElementText(root, '.lc-inc-mode-sub', '0:00–0:01')
    assertElementText(root, '.lc-inc-side-total b', '+14')
    assertElementText(root, '.lc-inc-side-total small', kit.t('fleet.increment.captionMinute'))
    assertElementExists(root, '.lc-inc-side.is-minute')
    assertElementExists(root, '.lc-inc-cursor')
    assert.equal(query(root, '.lc-inc-tip').textContent?.includes('0:00–0:01'), true)
    assert.equal(query(root, '.lc-inc-tip').textContent?.includes('+14'), true)
    assert.equal(queryAll(root, '.lc-inc-tip em').length, 0)
    assertElementHasClasses(root, '.lc-inc-row:nth-child(1)', ['is-top'])
    assertElementHasClasses(root, '.lc-inc-row:nth-child(3)', ['is-zero'])
    assertElementAttribute(root, '.lc-inc-row:nth-child(3)', 'aria-pressed', 'false')
    assertElementMissing(root, '.lc-inc-flag.is-active')
    await pointerMove(bottomSvg, 100, 154.9)
    assert.equal(onHover.mock.calls.at(-1)?.[0], 'p1')
    assert.equal(query(root, '.lc-inc-side-title h3').textContent, kit.t('fleet.increment.ledgerMinute'))
    assertElementCount(root, '.lc-inc-flag-head', 4)
    await pointerMove(bottomSvg, 700, 104.8)
    assert.equal(onHover.mock.calls.at(-1)?.[0], 'p2')
    await pointerMove(bottomSvg, 300, 120)
    assert.equal(onHover.mock.calls.at(-1)?.[0], null)
    await pointerOut(plot, document.body)
    assert.equal(onHover.mock.calls.at(-1)?.[0], null)
    assertElementText(root, '.lc-inc-side-title h3', kit.t('fleet.increment.ledgerFull'))
    assertElementMissing(root, '.lc-inc-tip')
    assertElementMissing(root, '.lc-inc-cursor')
    await m.unmount()
  })

  test('minute-only hover highlights the minute column band and keeps stacked color blocks vivid', async () => {
    const props = makeProps()
    const m = await mount(h(PulseIncrement, props))
    const plot = query(m.container, '.lc-inc-plot-wrap')
    const bottomSvg = query<SVGSVGElement>(m.container, '.lc-inc-plot-bottom svg')
    const bandX = (): (string | null)[] => queryAll(m.container, '.lc-inc-minute-band').map(el => el.getAttribute('x'))
    stubRect(plot, rectOf(0, 0, 1000, 188))
    stubRect(bottomSvg, rectOf(0, 100, 1000, 80))
    await pointerMove(query(m.container, '.lc-inc-plot-top svg'), 300, 20)
    await m.update(h(PulseIncrement, {...props, hoveredAgent: 'root'}))
    assert.deepEqual(bandX(), ['200', '200'])
    assert.equal(layerOf(m.container, 'p1').getAttribute('fill-opacity'), '0.619')
    await pointerMove(bottomSvg, 100, 154.9)
    await m.update(h(PulseIncrement, {...props, hoveredAgent: 'p1'}))
    assert.deepEqual(bandX(), [])
    assert.equal(layerOf(m.container, 'p1').getAttribute('fill-opacity'), '0.72')
    await pointerMove(bottomSvg, 300, 120)
    await m.update(h(PulseIncrement, {...props, selectedAgent: 'p1', hoveredAgent: null}))
    assert.deepEqual(bandX(), [])
    assert.equal(layerOf(m.container, 'p2').getAttribute('fill-opacity'), '0.115')
    await m.update(h(PulseIncrement, {...props, selectedAgent: null, hoveredAgent: null}))
    assert.deepEqual(bandX(), ['200', '200'])
    const flag = flagOf(m.container, '0:00 ·')
    await pointerOver(flag)
    assert.deepEqual(bandX(), [])
    await pointerOut(flag)
    await pointerOut(plot, document.body)
    assert.deepEqual(bandX(), [])
    await m.unmount()
  })

  test('minute hover and pin list valued other agents first while keeping current agent on top', async () => {
    const seriesOf = (flat: number[]): IncrementRequest[] => Array.from({length: flat.length / 2}, (_, i) => ({time: flat[i * 2], total: flat[i * 2 + 1]}))
    const spec: Record<string, number[]> = {root: [0, 20, 60_000, 25, 180_000, 30], p1: [0, 8], p2: [60_000, 15], p3: [0, 2, 60_000, 32, 180_000, 40], p4: [120_000, 9]}
    const series = new Map<string, readonly IncrementRequest[]>(Object.entries(spec).map(([id, flat]) => [id, seriesOf(flat)]))
    const m = await mount(h(PulseIncrement, makeProps({series})))
    const root = m.container
    const plot = query(root, '.lc-inc-plot-wrap')
    const topSvg = query<SVGSVGElement>(root, '.lc-inc-plot-top svg')
    stubRect(plot, rectOf(0, 0, 1000, 188))
    const col = (sel: string): (string | null)[] => queryAll(root, sel).map(el => el.textContent)
    const current = kit.t('stats.currentAgent')
    await pointerMove(topSvg, 300, 20)
    assert.deepEqual(col('.lc-inc-row-name'), [current, 'Beta Worker', 'p3', 'Alpha Worker', 'p4'])
    assert.deepEqual(col('.lc-inc-value'), ['+5', '+15', '+30', '—', '—'])
    assertElementHasClasses(root, '.lc-inc-row:nth-child(3)', ['is-top'])
    await pointerOut(plot, document.body)
    assert.deepEqual(col('.lc-inc-row-name'), [current, 'Alpha Worker', 'Beta Worker', 'p3', 'p4'])
    await pointerMove(topSvg, 800, 20)
    assert.deepEqual(col('.lc-inc-row-name'), [current, 'p3', 'Alpha Worker', 'Beta Worker', 'p4'])
    assert.deepEqual(col('.lc-inc-value'), ['+5', '+8', '—', '—', '—'])
    await pointerClick(topSvg, 800)
    await pointerOut(plot, document.body)
    assert.deepEqual(col('.lc-inc-row-name'), [current, 'p3', 'Alpha Worker', 'Beta Worker', 'p4'])
    await m.update(h(PulseIncrement, {...makeProps({series}), hoveredAgent: 'p3'}))
    assertElementHasClasses(root, '.lc-inc-row:nth-child(2)', ['is-hover'])
    assert.deepEqual(col('.lc-inc-row.is-dim .lc-inc-row-name'), [current, 'Alpha Worker', 'Beta Worker', 'p4'])
    await m.unmount()
  })

  test('chart click pins, the tooltip marks pinned minutes, and keyboard navigation moves the pin', async () => {
    const props = makeProps()
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    const plot = query(root, '.lc-inc-plot-wrap')
    const topSvg = query<SVGSVGElement>(root, '.lc-inc-plot-top svg')
    stubRect(plot, rectOf(0, 0, 1000, 188))
    await pointerClick(topSvg, 500)
    assertElementText(root, '.lc-inc-side-title h3', kit.t('fleet.increment.ledgerMinute'))
    assertElementText(root, '.lc-inc-mode-sub', `0:02–0:03 · ${kit.t('fleet.increment.pinned')}`)
    assertElementExists(root, '.lc-inc-side.is-minute')
    assertElementExists(root, '.lc-inc-tip em')
    assertElementText(root, '.lc-inc-tip em', kit.t('fleet.increment.pinned'))
    await pointerClick(topSvg, 500)
    assertElementText(root, '.lc-inc-side-title h3', kit.t('fleet.increment.ledgerFull'))
    assertElementMissing(root, '.lc-inc-tip')
    assertElementMissing(root, '.lc-inc-side.is-minute')
    await keydown('ArrowRight', plot)
    assertElementText(root, '.lc-inc-mode-sub', `0:01–0:02 · ${kit.t('fleet.increment.pinned')}`)
    await keydown('ArrowLeft', plot)
    assertElementText(root, '.lc-inc-mode-sub', `0:00–0:01 · ${kit.t('fleet.increment.pinned')}`)
    await keydown('ArrowLeft', plot)
    assertElementText(root, '.lc-inc-mode-sub', `0:00–0:01 · ${kit.t('fleet.increment.pinned')}`)
    await keydown('Home', plot)
    assertElementText(root, '.lc-inc-mode-sub', `0:00–0:01 · ${kit.t('fleet.increment.pinned')}`)
    await keydown('End', plot)
    assertElementText(root, '.lc-inc-mode-sub', `0:04–0:05 · ${kit.t('fleet.increment.pinned')}`)
    await keydown('ArrowRight', plot)
    assertElementText(root, '.lc-inc-mode-sub', `0:04–0:05 · ${kit.t('fleet.increment.pinned')}`)
    await keydown('ArrowLeft', plot)
    assertElementText(root, '.lc-inc-mode-sub', `0:03–0:04 · ${kit.t('fleet.increment.pinned')}`)
    await keydown('x', plot)
    assertElementText(root, '.lc-inc-mode-sub', `0:03–0:04 · ${kit.t('fleet.increment.pinned')}`)
    await m.unmount()
  })

  test('drops a pinned minute that no longer exists after a refresh', async () => {
    const props = makeProps()
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    const plot = query(root, '.lc-inc-plot-wrap')
    await keydown('End', plot)
    assertElementText(root, '.lc-inc-mode-sub', `0:04–0:05 · ${kit.t('fleet.increment.pinned')}`)
    const refreshed = new Map<string, readonly IncrementRequest[]>([
      ['root', [{time: 0, total: 10}]],
      ['p1', [{time: 0, total: 4}]],
    ])
    await m.update(h(PulseIncrement, {...props, series: refreshed}))
    assertElementText(root, '.lc-inc-mode-sub', `${kit.t('agents.chip.count', {n: 2})} · ${kit.t('agents.steps', {n: 2})}`)
    assertElementMissing(root, '.lc-inc-tip')
    assertElementMissing(root, '.lc-inc-side.is-minute')
    await m.update(h(PulseIncrement, {...props, series: SERIES}))
    assertElementText(root, '.lc-inc-mode-sub', `${kit.t('agents.chip.count', {n: 3})} · ${kit.t('agents.steps', {n: 5})}`)
    assertElementMissing(root, '.lc-inc-tip')
    await m.unmount()
  })

  test('wave focus highlights one band, dims other layers, rows, and flags, then clears', async () => {
    const props = makeProps()
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    const waves = queryAll<HTMLButtonElement>(root, '.lc-inc-wave')
    await pointerOver(waves[1])
    assertElementHasClasses(root, '.lc-inc-wave:nth-child(2)', ['is-hover'])
    assert.equal(queryAll(root, '.lc-inc-plot-top svg rect[fill]')[1].getAttribute('fill-opacity'), '0.09')
    assert.equal(queryAll(root, '.lc-inc-plot-top svg rect[fill]')[1].getAttribute('stroke-opacity'), '0.5')
    await pointerOut(waves[1])
    assertElementMissing(root, '.lc-inc-wave.is-hover')
    assert.equal(queryAll(root, '.lc-inc-plot-top svg rect[fill]')[1].getAttribute('fill-opacity'), '0.05')
    await click(waves[1])
    assertElementHasClasses(root, '.lc-inc-wave:nth-child(2)', ['is-on'])
    assertElementHasClasses(root, '.lc-inc-wave:nth-child(1)', ['is-dim'])
    assert.equal(waves[1].getAttribute('aria-pressed'), 'true')
    assert.deepEqual(
      queryAll(root, '.lc-inc-plot-top svg rect[fill]').map(rect => rect.getAttribute('fill-opacity')),
      ['0.02', '0.12'],
    )
    assert.deepEqual(
      queryAll(root, '.lc-inc-plot-top svg rect[fill]').map(rect => rect.getAttribute('stroke-opacity')),
      ['0.22', '0.5'],
    )
    assert.equal(layerOf(root, 'p1').getAttribute('fill-opacity'), '0.115')
    assert.equal(layerOf(root, 'p2').getAttribute('fill-opacity'), '0.619')
    assert.equal(layerOf(root, 'p1').getAttribute('stroke'), null)
    assertElementHasClasses(root, '.lc-inc-row:nth-child(1)', [])
    assertElementHasClasses(root, '.lc-inc-row:nth-child(2)', ['is-dim'])
    assertElementHasClasses(root, '.lc-inc-row:nth-child(3)', [])
    assert.equal(queryAll(root, '.lc-inc-flag.is-dim').length, 2)
    await click(waves[1])
    assertElementMissing(root, '.lc-inc-wave.is-on')
    assertElementMissing(root, '.lc-inc-wave.is-dim')
    assert.equal(queryAll(root, '.lc-inc-flag.is-dim').length, 0)
    assertElementMissing(root, '.lc-inc-row.is-dim')
    assert.equal(layerOf(root, 'p1').getAttribute('fill-opacity'), '0.619')
    await m.unmount()
  })

  test('flag hover shows only its rich tooltip without flipping the ledger or dimming agents', async () => {
    const props = makeProps()
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    const flagSingle = flagOf(root, '0:00 ·')
    const onHover = props.onHoverAgent as ReturnType<typeof vi.fn>
    await pointerOver(flagSingle)
    assertElementHasClasses(root, '.lc-inc-flag:nth-child(1)', ['is-hover'])
    assertElementText(root, '.lc-inc-side-title h3', kit.t('fleet.increment.ledgerFull'))
    assert.ok(onHover.mock.calls.every(call => call[0] === null))
    assertElementCount(document.body, '.lc-flagtip', 1)
    await pointerOut(flagSingle)
    assertElementMissing(root, '.lc-inc-flag.is-hover')
    assertElementText(root, '.lc-inc-side-title h3', kit.t('fleet.increment.ledgerFull'))
    assert.ok(onHover.mock.calls.every(call => call[0] === null))
    assertElementCount(document.body, '.lc-flagtip', 0)
    onHover.mockClear()
    await focus(flagSingle)
    assertElementText(root, '.lc-inc-side-title h3', kit.t('fleet.increment.ledgerFull'))
    assert.equal(onHover.mock.calls.length, 0)
    assertElementCount(document.body, '.lc-flagtip', 1)
    await blur(flagSingle)
    assertElementText(root, '.lc-inc-side-title h3', kit.t('fleet.increment.ledgerFull'))
    assert.equal(onHover.mock.calls.length, 0)
    assertElementCount(document.body, '.lc-flagtip', 0)
    const flagMany = flagOf(root, '0:02 ·')
    await pointerOver(flagMany)
    assert.ok(onHover.mock.calls.every(call => call[0] === null))
    assertElementText(root, '.lc-inc-side-title h3', kit.t('fleet.increment.ledgerFull'))
    assertElementText(root, '.lc-inc-side-total b', '2.8M')
    assertElementCount(root, '.lc-inc-flag.is-hover', 1)
    assertElementMissing(root, '.lc-inc-tip')
    assertElementMissing(root, '.lc-inc-cursor')
    await pointerOut(flagMany)
    assertElementMissing(root, '.lc-inc-tip')
    assertElementCount(document.body, '.lc-flagtip', 0)

    const plot = query(root, '.lc-inc-plot-wrap')
    const topSvg = query<SVGSVGElement>(root, '.lc-inc-plot-top svg')
    stubRect(plot, rectOf(0, 0, 1000, 188))
    await pointerMove(topSvg, 700, 20)
    assertElementText(root, '.lc-inc-side-title h3', kit.t('fleet.increment.ledgerMinute'))
    await pointerOver(flagOf(root, '0:03 ·'))
    assertElementText(root, '.lc-inc-side-title h3', kit.t('fleet.increment.ledgerMinute'))
    assertElementText(root, '.lc-inc-mode-sub', '0:03–0:04')
    assertElementCount(document.body, '.lc-flagtip', 1)
    assertElementMissing(root, '.lc-inc-tip')
    await m.unmount()
  })

  test('selected team events mark flags and label the tooltip; unrelated selections stay quiet', async () => {
    const props = makeProps()
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    const plot = query(root, '.lc-inc-plot-wrap')
    const topSvg = query<SVGSVGElement>(root, '.lc-inc-plot-top svg')
    stubRect(plot, rectOf(0, 0, 1000, 188))
    await m.update(h(PulseIncrement, {...props, selectedEventKey: 'r1'}))
    assertElementCount(root, '.lc-inc-flag.is-active', 1)
    assert.equal(queryAll(root, '.lc-inc-flag.is-active .lc-inc-flag-head')[0].getAttribute('aria-label')?.startsWith('0:02 ·'), true)
    assert.equal(queryAll(root, '.lc-inc-flag.is-active .lc-inc-flag-head')[0].getAttribute('aria-pressed'), 'true')
    await pointerMove(topSvg, 500, 20)
    assertElementText(root, '.lc-inc-tip-event', `Alpha Worker · ${kit.t('fleet.increment.reportKind')}`)
    await pointerMove(topSvg, 100, 20)
    assertElementMissing(root, '.lc-inc-tip-event')
    await m.update(h(PulseIncrement, {...props, selectedDelegationKey: 'd2'}))
    assert.equal(queryAll(root, '.lc-inc-flag.is-active .lc-inc-flag-head')[0].getAttribute('aria-label')?.startsWith('0:03 ·'), true)
    await pointerMove(topSvg, 700, 20)
    assertElementText(root, '.lc-inc-tip-event', `Beta Worker · ${kit.t('fleet.pulse.delegationShort')}`)
    await m.update(h(PulseIncrement, {...props, selectedEventKey: 'missing'}))
    assertElementCount(root, '.lc-inc-flag.is-active', 0)
    assert.equal(queryAll(root, '.lc-inc-flag.is-dim').length, 0)
    await pointerMove(topSvg, 100, 20)
    assertElementMissing(root, '.lc-inc-tip-event')
    await pointerOut(plot, document.body)
    await m.unmount()
  })

  test('flag clicks cycle within the cluster, deselect after the last event, and toggle single-event flags off', async () => {
    const props = makeProps()
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    const pickMock = props.onPickTeamEvent as ReturnType<typeof vi.fn>
    const clearMock = props.onClearTeamEvent as ReturnType<typeof vi.fn>
    await click(flagOf(root, '0:02 ·'))
    assert.equal(pickMock.mock.calls.length, 1)
    const first = pickMock.mock.calls[0][0] as PulseIncrementFlagEvent
    assert.equal(first.kind, 'report')
    assert.equal(first.key, 'r1')
    assertElementText(root, '.lc-inc-mode-sub', `0:02–0:03 · ${kit.t('fleet.increment.pinned')}`)
    await m.update(h(PulseIncrement, {...props, selectedEventKey: 'r1'}))
    await click(flagOf(root, '0:02 ·'))
    const second = pickMock.mock.calls[1][0] as PulseIncrementFlagEvent
    assert.equal(second.key, 'r2')
    await m.update(h(PulseIncrement, {...props, selectedEventKey: 'r2'}))
    await click(flagOf(root, '0:02 ·'))
    assert.equal(pickMock.mock.calls.length, 2)
    assert.equal(clearMock.mock.calls.length, 1)
    assertElementMissing(root, '.lc-inc-side.is-minute')
    assertElementMissing(root, '.lc-inc-cursor')

    await m.update(h(PulseIncrement, {...props, selectedEventKey: null}))
    await click(flagOf(root, '0:02 ·'))
    assert.equal((pickMock.mock.calls[2][0] as PulseIncrementFlagEvent).key, 'r1')

    await m.update(h(PulseIncrement, {...props, selectedDelegationKey: 'd2'}))
    await click(flagOf(root, '0:03 ·'))
    const fourth = pickMock.mock.calls[3][0] as PulseIncrementFlagEvent
    assert.equal(fourth.kind, 'report')
    assert.equal(fourth.key, 'r3')
    await m.update(h(PulseIncrement, {...props, selectedEventKey: 'r3', selectedDelegationKey: null}))
    await click(flagOf(root, '0:03 ·'))
    assert.equal(pickMock.mock.calls.length, 4)
    assert.equal(clearMock.mock.calls.length, 2)

    await m.update(h(PulseIncrement, {...props, selectedDelegationKey: 'd1'}))
    await click(flagOf(root, '0:00 ·'))
    assert.equal(pickMock.mock.calls.length, 4)
    assert.equal(clearMock.mock.calls.length, 3)
    await m.unmount()
  })

  test('Escape clears pinned flags, minute pins, and open flag tooltips only while active', async () => {
    const props = makeProps()
    const m = await mount(h(PulseIncrement, props))
    const clearMock = props.onClearTeamEvent as ReturnType<typeof vi.fn>

    await press(query(m.container, '.lc-inc-plot-wrap'), {key: 'Escape'})
    assert.equal(clearMock.mock.calls.length, 0)

    const plot = query(m.container, '.lc-inc-plot-wrap')
    const topSvg = query<SVGSVGElement>(m.container, '.lc-inc-plot-top svg')
    stubRect(plot, rectOf(0, 0, 1000, 188))
    await pointerClick(topSvg, 500)
    assertElementExists(m.container, '.lc-inc-side.is-minute')
    const unpin = await press(query(m.container, '.lc-inc-plot-wrap'), {key: 'Escape'})
    assert.equal(unpin.ev.defaultPrevented, true)
    assert.equal(unpin.reachedDocument, false)
    assert.equal(clearMock.mock.calls.length, 1)
    assertElementMissing(m.container, '.lc-inc-side.is-minute')

    await pointerOver(flagOf(m.container, '0:02 ·'))
    assertElementCount(document.body, '.lc-flagtip', 1)
    await m.update(h(PulseIncrement, {...props, selectedEventKey: 'r1'}))
    assertElementExists(document.body, '.lc-flagtip-item.is-selected')
    await keydown('Escape', window)
    assert.equal(clearMock.mock.calls.length, 2)
    assertElementCount(document.body, '.lc-flagtip', 0)
    assertElementMissing(m.container, '.lc-inc-cursor')

    await pointerMove(topSvg, 100, 20)
    await click(flagOf(m.container, '0:03 ·'))
    assertElementText(m.container, '.lc-inc-mode-sub', `0:03–0:04 · ${kit.t('fleet.increment.pinned')}`)
    await pointerMove(topSvg, 100, 20)
    assertElementCount(m.container, '.lc-inc-cursor', 1)
    await keydown('Escape', window)
    assertElementMissing(m.container, '.lc-inc-cursor')
    assertElementMissing(m.container, '.lc-inc-side.is-minute')

    await pointerOut(plot, document.body)
    await pointerOver(flagOf(m.container, '0:00 ·'))
    assertElementCount(document.body, '.lc-flagtip', 1)
    assert.equal(clearMock.mock.calls.length, 3)
    await keydown('Escape', window)
    assertElementCount(document.body, '.lc-flagtip', 0)
    assert.equal(clearMock.mock.calls.length, 4)
    await m.unmount()
  })

  test('flag pins release on external deselect while chart pins stay, and cycle delegations before reports', async () => {
    const delegations: FleetDelegationRow[] = [{key: 'dlate', from: 'root', to: 'p1', time: 140_000, seq: 1, mode: 'one-shot', label: 'Later delegation'}]
    const comms: CommsRow[] = [{key: 'rearly', to: 'root', from: 'p1', seq: 2, time: 120_000, kind: 'settled', text: 'early report', summary: 'early report'}]
    const props = makeProps({delegations, comms})
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    const plot = query(root, '.lc-inc-plot-wrap')

    await click(flagOf(root, '0:02 ·'))
    const pickMock = props.onPickTeamEvent as ReturnType<typeof vi.fn>
    assert.equal((pickMock.mock.calls[0][0] as PulseIncrementFlagEvent).key, 'dlate')
    await m.update(h(PulseIncrement, {...props, selectedDelegationKey: 'dlate'}))
    assertElementExists(root, '.lc-inc-side.is-minute')
    assert.ok(flagWrapOf(root, '0:02 ·').classList.contains('is-active'))
    assert.ok(!flagWrapOf(root, '0:02 ·').classList.contains('is-hover'))

    await m.update(h(PulseIncrement, {...props, selectedDelegationKey: null}))
    assertElementExists(root, '.lc-inc-side.is-minute')
    await m.update(h(PulseIncrement, {...props, selectedDelegationKey: null, clearPinVersion: 1}))
    assertElementMissing(root, '.lc-inc-side.is-minute')
    assertElementMissing(root, '.lc-inc-cursor')

    await keydown('ArrowRight', plot)
    assertElementExists(root, '.lc-inc-side.is-minute')
    await m.update(h(PulseIncrement, {...props, clearPinVersion: 2}))
    assertElementMissing(root, '.lc-inc-side.is-minute')
    await m.unmount()
  })

  test('agent selection and hover dim the chart, flags, and ledger consistently', async () => {
    const props = makeProps()
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    await m.update(h(PulseIncrement, {...props, selectedAgent: 'p2'}))
    assert.equal(query(root, '.lc-inc-step-current').style.opacity, '0.32')
    assert.equal(layerOf(root, 'p1').getAttribute('fill-opacity'), '0.115')
    assert.equal(layerOf(root, 'p2').getAttribute('fill-opacity'), '0.72')
    assertElementHasClasses(root, '.lc-inc-row:nth-child(1)', ['is-dim'])
    assertElementHasClasses(root, '.lc-inc-row:nth-child(2)', ['is-dim'])
    assertElementHasClasses(root, '.lc-inc-row:nth-child(3)', ['is-selected'])
    assert.equal(queryAll(root, '.lc-inc-flag.is-dim').length, 2)
    const onSelect = props.onSelectAgent as ReturnType<typeof vi.fn>
    await click(rowOf(root, 1))
    assert.deepEqual(onSelect.mock.calls, [['p1']])
    const onHover = props.onHoverAgent as ReturnType<typeof vi.fn>
    await pointerOver(rowOf(root, 1))
    assert.deepEqual(onHover.mock.calls.at(-1), ['p1'])
    await pointerOut(rowOf(root, 1))
    assert.deepEqual(onHover.mock.calls.at(-1), [null])
    await m.update(h(PulseIncrement, {...props, selectedAgent: 'root'}))
    assert.equal(query(root, '.lc-inc-step-current').style.opacity, '1')
    assert.equal(layerOf(root, 'p1').getAttribute('fill-opacity'), '0.202')
    assert.equal(layerOf(root, 'p2').getAttribute('fill-opacity'), '0.202')
    assertElementHasClasses(root, '.lc-inc-row:nth-child(1)', ['is-selected'])
    assertElementHasClasses(root, '.lc-inc-row:nth-child(2)', ['is-dim'])
    assertElementCount(root, '.lc-inc-flag.is-dim', 0)
    await m.update(h(PulseIncrement, {...props, selectedAgent: 'root', hoveredAgent: 'p2'}))
    assertElementHasClasses(root, '.lc-inc-row:nth-child(3)', ['is-hover'])
    assertElementHasClasses(root, '.lc-inc-row:nth-child(1)', ['is-dim'])
    assertElementHasClasses(root, '.lc-inc-row:nth-child(1)', ['is-selected'])
    assert.equal(query(root, '.lc-inc-step-current').style.opacity, '0.32')
    assert.equal(layerOf(root, 'p2').getAttribute('fill-opacity'), '0.72')
    await m.update(h(PulseIncrement, props))
    assertElementMissing(root, '.lc-inc-row.is-dim')
    assert.equal(layerOf(root, 'p1').getAttribute('fill-opacity'), '0.619')
    await m.unmount()
  })

  test('flag dimming follows sender or recipient participation and never dims hovered, focused, or active flags', async () => {
    const delegations: FleetDelegationRow[] = [
      {key: 'da', from: 'p1', to: 'p2', time: 0, seq: 1, mode: 'one-shot', label: 'p1 to p2'},
      {key: 'db', from: 'p2', to: 'p1', time: 120_000, seq: 2, mode: 'one-shot', label: 'p2 to p1'},
    ]
    const comms: CommsRow[] = [{key: 'rc', to: 'root', from: 'p1', seq: 3, time: 60_000, kind: 'settled', text: 'alpha done', summary: 'alpha done'}]
    const props = makeProps({delegations, comms})
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    const plot = query(root, '.lc-inc-plot-wrap')
    const topSvg = query<SVGSVGElement>(root, '.lc-inc-plot-top svg')
    stubRect(plot, rectOf(0, 0, 1000, 188))

    await m.update(h(PulseIncrement, {...props, hoveredAgent: 'p2'}))
    assertElementCount(root, '.lc-inc-flag.is-dim', 1)
    assert.ok(flagWrapOf(root, '0:01 ·').classList.contains('is-dim'))
    assert.ok(!flagWrapOf(root, '0:00 ·').classList.contains('is-dim'))
    assert.ok(!flagWrapOf(root, '0:02 ·').classList.contains('is-dim'))

    await m.update(h(PulseIncrement, {...props, hoveredAgent: 'root'}))
    assertElementCount(root, '.lc-inc-flag.is-dim', 2)
    assert.ok(!flagWrapOf(root, '0:01 ·').classList.contains('is-dim'))

    await pointerMove(topSvg, 500, 20)
    assert.ok(flagWrapOf(root, '0:02 ·').classList.contains('is-hover'))
    assert.ok(!flagWrapOf(root, '0:02 ·').classList.contains('is-dim'))
    assertElementCount(root, '.lc-inc-flag.is-dim', 1)
    await pointerOver(flagOf(root, '0:00 ·'))
    assertElementCount(root, '.lc-inc-flag.is-hover', 1)
    assert.ok(flagWrapOf(root, '0:00 ·').classList.contains('is-hover'))
    assert.ok(!flagWrapOf(root, '0:00 ·').classList.contains('is-dim'))
    assert.ok(flagWrapOf(root, '0:02 ·').classList.contains('is-dim'))
    assertElementCount(root, '.lc-inc-flag.is-dim', 1)
    await pointerOut(flagOf(root, '0:00 ·'))

    await focus(flagOf(root, '0:00 ·'))
    assert.ok(!flagWrapOf(root, '0:00 ·').classList.contains('is-dim'))
    assertElementCount(root, '.lc-inc-flag.is-dim', 1)
    await blur(flagOf(root, '0:00 ·'))
    assert.ok(flagWrapOf(root, '0:00 ·').classList.contains('is-dim'))
    await pointerOut(plot, document.body)

    await m.update(h(PulseIncrement, {...props, hoveredAgent: null, selectedAgent: 'root', selectedEventKey: 'rc'}))
    assert.ok(flagWrapOf(root, '0:01 ·').classList.contains('is-active'))
    assert.ok(!flagWrapOf(root, '0:01 ·').classList.contains('is-dim'))
    assertElementCount(root, '.lc-inc-flag.is-dim', 2)
    await m.unmount()
  })

  test('stacked other-agent bands keep composition without per-agent outlines', async () => {
    const props = makeProps()
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    const p2Layer = layerOf(root, 'p2')
    const layers = queryAll(root, '.lc-inc-layer')
    assert.equal(layers.length, 2)
    assert.ok(layers.every(layer => layer.getAttribute('stroke') === null))
    assertElementExists(root, '.lc-inc-stack-line')
    assert.ok((p2Layer.getAttribute('d') ?? '').startsWith('M 0 37.333'))
    assert.equal(p2Layer.getAttribute('stroke'), null)
    await m.update(h(PulseIncrement, {...props, selectedAgent: 'p2'}))
    assert.equal(layerOf(root, 'p2').getAttribute('fill-opacity'), '0.72')
    await m.unmount()
  })

  test('stacked other-agent layers select agents while the chart background still pins minutes', async () => {
    const props = makeProps()
    const m = await mount(h(PulseIncrement, props))
    const root = m.container
    const onSelect = props.onSelectAgent as ReturnType<typeof vi.fn>
    await act(async () => {
      query(root, '.lc-inc-layer[data-agent="p1"]').dispatchEvent(new MouseEvent('click', {bubbles: true}))
    })
    assert.deepEqual(onSelect.mock.calls, [['p1']])
    assertElementText(root, '.lc-inc-side-title h3', kit.t('fleet.increment.ledgerFull'))
    assertElementText(root, '.lc-inc-side-total b', '2.8M')
    onSelect.mockClear()
    const plot = query(root, '.lc-inc-plot-wrap')
    stubRect(plot, rectOf(0, 0, 1000, 188))
    await act(async () => {
      query(root, '.lc-inc-area-current').dispatchEvent(new MouseEvent('click', {bubbles: true, clientX: 200}))
    })
    assert.equal(onSelect.mock.calls.length, 0)
    assertElementText(root, '.lc-inc-side-title h3', kit.t('fleet.increment.ledgerMinute'))
    await m.unmount()
  })

  test('partial active badge renders exact text, two window pills and one working head retry', async () => {
    const retry = vi.fn()
    const partial = {loaded: 35, total: 36}
    const expectedText = kit.t('fleet.increment.partial', partial)
    const m = await mount(h(PulseIncrement, makeProps({partial, failed: false, onRetry: retry})))
    const root = m.container
    assertElementAttribute(root, '[data-partial="true"]', 'data-partial', 'true')
    assertElementText(root, '[data-partial="true"]', expectedText)
    assertElementCount(root, '.lc-inc-window', 2)
    assertElementCount(root, '.lc-inc-head-retry', 1)
    assertElementAttribute(root, '.lc-inc-head-retry', 'title', expectedText)
    await click(query(root, '.lc-inc-head-retry'))
    assert.equal(retry.mock.calls.length, 1)
    await m.unmount()
  })

  test('failed true without partial keeps failed head retry title and no partial badge', async () => {
    const m = await mount(h(PulseIncrement, makeProps({failed: true})))
    const root = m.container
    assertElementCount(root, '.lc-inc-head-retry', 1)
    assertElementAttribute(root, '.lc-inc-head-retry', 'title', kit.t('fleet.increment.loadFailed'))
    assertElementMissing(root, '[data-partial]')
    assertElementCount(root, '.lc-inc-window', 1)
    await m.unmount()
  })

  test('partial loaded equal to total without failure hides partial badge and head retry', async () => {
    const m = await mount(h(PulseIncrement, makeProps({partial: {loaded: 36, total: 36}, failed: false})))
    const root = m.container
    assertElementMissing(root, '[data-partial]')
    assertElementMissing(root, '.lc-inc-head-retry')
    assertElementCount(root, '.lc-inc-window', 1)
    await m.unmount()
  })

  test('failed true with partial still renders single failed head retry with loadFailed title', async () => {
    const retry = vi.fn()
    const m = await mount(h(PulseIncrement, makeProps({failed: true, partial: {loaded: 35, total: 36}, onRetry: retry})))
    const root = m.container
    assertElementCount(root, '.lc-inc-head-retry', 1)
    assertElementAttribute(root, '.lc-inc-head-retry', 'title', kit.t('fleet.increment.loadFailed'))
    await click(query(root, '.lc-inc-head-retry'))
    assert.equal(retry.mock.calls.length, 1)
    await m.unmount()
  })

  test('isPartialActive pure predicate matches loaded strictly below total', () => {
    assert.equal(isPartialActive(undefined), false)
    assert.equal(isPartialActive({loaded: 35, total: 36}), true)
    assert.equal(isPartialActive({loaded: 0, total: 36}), true)
    assert.equal(isPartialActive({loaded: 36, total: 36}), false)
    assert.equal(isPartialActive({loaded: 0, total: 0}), false)
  })
})
