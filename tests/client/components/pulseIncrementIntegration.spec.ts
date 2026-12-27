// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act, createElement as h} from 'react'
import {describe, test} from 'vitest'
import type {AgentForest, AgentNode} from '../../../src/client/agentTree'
import type {CommsAgent} from '../../../src/client/commsModel'
import {MissionPulse} from '../../../src/client/components/missionPulse'
import {makeRichText} from '../../../src/client/components/richText'
import type {CommsRow, FleetDelegationRow} from '../../../src/client/fleetDetail'
import type {IncrementRequest} from '../../../src/client/fleetSeries'
import {assertElementCount, assertElementExists, assertElementMissing, assertTextIncludesAll, click, keydown, makeKit, mount, press, query, queryAll, textOfElement, until} from '../helpers/kit'
import {makeDetails} from './missionPulseFixtures'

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
  {key: 'r1', to: 'root', from: 'p1', seq: 3, time: 120_000, kind: 'settled', text: 'alpha done', summary: 'alpha report', clipped: true},
  {key: 'r2', to: 'root', from: 'p2', seq: 4, time: 120_000, kind: 'settled', text: 'beta done', summary: 'beta report'},
  {key: 'r3', to: 'root', from: 'p1', seq: 5, time: 180_000, kind: 'settled', text: 'alpha more', summary: 'alpha more'},
]

const AGENTS = new Map<string, CommsAgent>([
  ['root', {id: 'root', name: 'Root Agent', role: 'lead', self: true, hue: 'rgb(10, 20, 30)'}],
  ['p1', {id: 'p1', name: 'Alpha Worker', role: 'subagent', self: false, hue: 'rgb(40, 50, 60)'}],
  ['p2', {id: 'p2', name: 'Beta Worker', role: 'subagent', self: false, hue: 'rgb(70, 80, 90)'}],
])

function flagOf(container: HTMLElement, minute: string): HTMLButtonElement {
  const found = queryAll<HTMLButtonElement>(container, '.lc-inc-flag-head').find(button => (button.getAttribute('aria-label') ?? '').startsWith(minute))
  if (found === undefined) throw new Error(`flag not found: ${minute}`)
  return found
}

function makePulse(details: ReturnType<typeof makeDetails>, overrides: Record<string, unknown> = {}) {
  return h(MissionPulse, {
    sessionId: 'root',
    graph: () => null,
    forest: null,
    team: null,
    details,
    landedDetails: new Map(),
    comms: COMMS,
    delegations: DELEGATIONS,
    agents: AGENTS,
    titles: new Map([
      ['p1', 'Alpha Worker'],
      ['p2', 'Beta Worker'],
    ]),
    attested: new Map(),
    focusMember: null,
    currency: 'usd',
    onOpen: () => {},
    onEnter: () => {},
    rich: makeRichText(kit),
    increment: {series: SERIES, pending: false, failed: false, retry: () => {}},
    t: kit.t,
    ...overrides,
  })
}

describe('PulseIncrement in MissionPulse', () => {
  test('a delegation flag opens its event, selects the target agent, and links the ledger', async () => {
    const details = makeDetails()
    const m = await mount(makePulse(details))
    assertElementExists(m.container, '.lc-inc-main')
    await click(flagOf(m.container, '0:00 ·'))
    await until(() => details.requestFull.mock.calls.some(call => call[0] === 'p1'), 'delegation never requested its full log')
    assert.deepEqual(details.prioritize.mock.calls, [['p1']])
    assert.deepEqual(details.requestFull.mock.calls, [['p1']])
    assertElementCount(m.container, '.lc-inc-flag.is-active', 1)
    assertElementExists(m.container, '.lc-inc-row.is-selected')
    assert.ok(textOfElement(m.container, '.lc-pulse-selection').includes('Alpha Worker'))
    await until(() => textOfElement(m.container, '.lc-pulse-inspector').includes('Alpha task'), 'delegation inspector never opened')
    assertTextIncludesAll(textOfElement(m.container, '.lc-pulse-inspector'), ['Alpha task'], 'the delegated duty stays visible')
    assert.ok(textOfElement(m.container, '.lc-inc-side-title h3').includes(kit.t('fleet.increment.ledgerMinute')))

    await click(flagOf(m.container, '0:00 ·'))
    assertElementCount(m.container, '.lc-inc-flag.is-active', 0)
    assertElementCount(m.container, '.lc-pulse-selection', 0)
    assertElementCount(m.container, '.lc-pulse-event-selected', 0)
    assertElementCount(m.container, '.lc-inc-cursor', 0)
    assert.ok(textOfElement(m.container, '.lc-inc-side-title h3').includes(kit.t('fleet.increment.ledgerFull')))
    await m.unmount()
  })

  test('a report flag opens its event and only requests the full log when the row is clipped', async () => {
    const details = makeDetails()
    const m = await mount(makePulse(details))
    const flag = flagOf(m.container, '0:02 ·')
    await click(flag)
    await until(() => textOfElement(m.container, '.lc-pulse-inspector').includes('alpha report'), 'clipped report never opened')
    assert.deepEqual(details.requestFull.mock.calls, [['root']])
    assert.ok(textOfElement(m.container, '.lc-pulse-selection').includes('Alpha Worker'))
    assertElementCount(m.container, '.lc-inc-flag.is-active', 1)
    await click(flagOf(m.container, '0:02 ·'))
    await until(() => textOfElement(m.container, '.lc-pulse-inspector').includes('beta report'), 'second report never opened')
    assert.deepEqual(details.requestFull.mock.calls, [['root']], 'an unclipped report must not refetch')
    assert.ok(textOfElement(m.container, '.lc-pulse-selection').includes('Beta Worker'))

    await click(flagOf(m.container, '0:02 ·'))
    assertElementCount(m.container, '.lc-inc-flag.is-active', 0)
    assertElementCount(m.container, '.lc-pulse-selection', 0)
    assertElementCount(m.container, '.lc-pulse-event-selected', 0)
    assert.ok(!textOfElement(m.container, '.lc-pulse-inspector').includes('beta report'), 'deselecting a flag closes the inspector detail')

    await click(flagOf(m.container, '0:02 ·'))
    await until(() => textOfElement(m.container, '.lc-pulse-inspector').includes('alpha report'), 're-clicking after clear starts from the first event')
    assert.deepEqual(details.requestFull.mock.calls, [['root'], ['root']], 'cycling back after deselect refetches a clipped report again')
    await m.unmount()
  })

  test('Escape clears a flag selection and pin while preserving a newer manual agent filter', async () => {
    const details = makeDetails()
    const m = await mount(makePulse(details))
    await click(flagOf(m.container, '0:00 ·'))
    assertElementCount(m.container, '.lc-inc-flag.is-active', 1)
    assert.ok(textOfElement(m.container, '.lc-pulse-selection').includes('Alpha Worker'))

    await click(query(m.container, '.lc-inc-row:nth-child(3)'))
    assert.ok(textOfElement(m.container, '.lc-pulse-selection').includes('Beta Worker'))
    await keydown('Escape', window)
    assertElementCount(m.container, '.lc-inc-flag.is-active', 0)
    assertElementCount(m.container, '.lc-inc-cursor', 0)
    assert.ok(textOfElement(m.container, '.lc-pulse-selection').includes('Beta Worker'), 'Escape keeps an agent filter that was chosen after the flag click')

    await click(flagOf(m.container, '0:00 ·'))
    assertElementCount(m.container, '.lc-inc-flag.is-active', 1)
    assert.ok(textOfElement(m.container, '.lc-pulse-selection').includes('Alpha Worker'))
    const cleared = await press(flagOf(m.container, '0:00 ·'), {key: 'Escape'})
    assert.equal(cleared.ev.defaultPrevented, true)
    assertElementCount(m.container, '.lc-inc-flag.is-active', 0)
    assertElementCount(m.container, '.lc-pulse-selection', 0)
    assertElementMissing(document.body, '.lc-flagtip')
    await m.unmount()
  })

  test('flag hover shows the plugin rich tooltip and click links Event Inspection and Cross-Agent Collaboration', async () => {
    const details = makeDetails()
    const comms: CommsRow[] = [
      {
        key: 'r1',
        to: 'root',
        from: 'p1',
        seq: 3,
        time: 120_000,
        kind: 'settled',
        text: 'Background subagent Alpha finished and will do no further work unless you send it more.',
        summary: 'Background subagent Alpha finished and will do no further work unless you send it more.',
        report: 'alpha done report',
      },
      {
        key: 'r2',
        to: 'root',
        from: 'p1',
        seq: 4,
        time: 125_000,
        kind: 'settled',
        text: 'Background subagent Alpha failed before it finished.',
        summary: 'Background subagent Alpha failed before it finished.',
        report: 'alpha crash report',
      },
    ]
    const m = await mount(makePulse(details, {comms, delegations: []}))
    const flag = flagOf(m.container, '0:02 ·')
    assert.equal(flag.getAttribute('title'), null)
    await act(async () => {
      flag.dispatchEvent(new PointerEvent('pointerover', {bubbles: true, pointerType: 'mouse'}))
    })
    const tip = query(document.body, '.lc-flagtip')
    assert.equal(flag.getAttribute('aria-describedby'), tip.id)
    assertTextIncludesAll(textOfElement(document.body, '.lc-flagtip'), [
      'Alpha Worker',
      kit.t('fleet.settledShort.finished'),
      kit.t('fleet.settledShort.failed'),
      'alpha done report',
      'alpha crash report',
      '⇢',
    ])
    assertElementCount(m.container, '.lc-inc-tip', 0)
    await click(flag)
    await until(() => textOfElement(m.container, '.lc-pulse-inspector').includes('alpha done report'), 'inspector did not open the picked report')
    assertElementCount(m.container, '.lc-pulse-event-selected', 1)
    assertElementCount(document.body, '.lc-flagtip-item.is-selected', 1)
    await act(async () => {
      flag.dispatchEvent(new PointerEvent('pointerout', {bubbles: true, relatedTarget: document.body}))
    })
    assert.equal(document.body.querySelector('.lc-flagtip'), null)
    assertElementCount(m.container, '.lc-inc-tip', 1)
    await m.unmount()
  })

  test('an undefined session keeps the empty card instead of building a chart', async () => {
    const details = makeDetails()
    const m = await mount(makePulse(details, {sessionId: undefined, increment: {series: new Map<string, readonly IncrementRequest[]>(), pending: false, failed: false, retry: () => {}}}))
    assertElementExists(m.container, '.lc-inc-empty')
    assertElementCount(m.container, '.lc-inc-flag', 0)
    await m.unmount()
  })

  test('the unhovered ledger shows each agent token usage from the agent cards', async () => {
    const node = (id: string, label: string, over: Partial<AgentNode> = {}): AgentNode => ({
      id,
      label,
      depth: 1,
      family: 1,
      isCurrent: false,
      running: false,
      completed: true,
      subagent: true,
      updatedAt: 1,
      head: null,
      requests: 1,
      billed: null,
      costUsage: null,
      durationMs: null,
      identity: null,
      ...over,
    })
    const forest: AgentForest = {
      nodes: [
        node('root', 'Root Agent', {billed: 2_000_000, isCurrent: true, subagent: false}),
        node('p1', 'Alpha Worker', {costUsage: {provider: {model: {peak: {uncached: 200_000, cacheRead: 200_000, cacheWrite: 50_000, output: 50_000}}}}}),
        node('p2', 'Beta Worker', {billed: 300_000}),
      ],
      edges: [],
      solo: false,
    }
    const details = makeDetails()
    const m = await mount(makePulse(details, {forest}))
    assert.equal(textOfElement(m.container, '.lc-inc-side-title h3'), kit.t('fleet.increment.ledgerFull'))
    assert.equal(textOfElement(m.container, '.lc-inc-side-total b'), '2.8M')
    assert.deepEqual(
      queryAll(m.container, '.lc-inc-row .lc-inc-value').map(el => el.textContent),
      ['2.0M', '500.0k', '300.0k'],
    )
    assert.deepEqual(
      queryAll(m.container, '.lc-inc-row .lc-inc-row-name').map(el => el.textContent),
      [kit.t('stats.currentAgent'), 'Alpha Worker', 'Beta Worker'],
    )
    await m.unmount()
  })

  test('clicking a stacked other-agent layer filters the fleet cards', async () => {
    const details = makeDetails()
    const m = await mount(makePulse(details))
    await act(async () => {
      query(m.container, '.lc-inc-layer[data-agent="p1"]').dispatchEvent(new MouseEvent('click', {bubbles: true}))
    })
    await until(() => queryAll(m.container, '.lc-inc-row.is-selected').length === 1, 'layer never selected its agent')
    assert.deepEqual(details.prioritize.mock.calls, [['p1']])
    assert.equal(queryAll(m.container, '.lc-inc-row.is-selected .lc-inc-row-name')[0]?.textContent, 'Alpha Worker')
    assert.ok(textOfElement(m.container, '.lc-pulse-selection').includes('Alpha Worker'))
    await m.unmount()
  })

  test('closing the event inspector detail also releases the flag pin and flag-owned agent filter', async () => {
    const details = makeDetails()
    const m = await mount(makePulse(details))
    await click(flagOf(m.container, '0:00 ·'))
    assertElementCount(m.container, '.lc-inc-flag.is-active', 1)
    assertElementCount(m.container, '.lc-inc-cursor', 1)
    assert.ok(textOfElement(m.container, '.lc-pulse-selection').includes('Alpha Worker'))

    await click(query<HTMLButtonElement>(m.container, '.lc-pulse-inspector .lc-comms-detail-close'))
    assertElementCount(m.container, '.lc-inc-flag.is-active', 0)
    assertElementCount(m.container, '.lc-inc-cursor', 0)
    assertElementCount(m.container, '.lc-pulse-selection', 0)
    assertElementCount(m.container, '.lc-inc-side.is-minute', 0)
    await m.unmount()
  })

  test('hovering swimlane lines and dots spotlights the exact flag kind without selecting or guessing for relays', async () => {
    const details = makeDetails()
    const relayRow: CommsRow = {key: 'msg1', to: 'p1', from: 'root', seq: 9, time: 60_000, kind: 'relay', text: 'ping worker'}
    const m = await mount(makePulse(details, {comms: [...COMMS, relayRow]}))
    assertElementCount(m.container, '.lc-inc-flag', 3)

    const relayArrow = query(m.container, '[data-edge-key="msg1"]')
    await act(async () => {
      relayArrow.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}))
    })
    assert.ok(relayArrow.classList.contains('lc-pulse-arrow-hover'))
    assertElementCount(m.container, '.lc-inc-flag.is-linked', 0)
    await act(async () => {
      relayArrow.dispatchEvent(new MouseEvent('mouseout', {bubbles: true}))
    })

    const d1Arrow = query(m.container, '[data-edge-key="d1"]')
    await act(async () => {
      d1Arrow.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}))
    })
    assertElementCount(m.container, '.lc-inc-flag.is-linked', 1)
    const d1Flag = flagOf(m.container, '0:00 ·').closest('.lc-inc-flag') as HTMLElement
    assert.ok(d1Flag.classList.contains('is-linked'))
    assert.ok(query(d1Flag, '.lc-inc-flag-glyph.is-delegation').classList.contains('is-linked'))
    assertElementCount(m.container, '.lc-inc-flag.is-dim', 2)
    assertElementCount(m.container, '.lc-pulse-event-selected', 0)
    assertElementCount(m.container, '.lc-inc-flag.is-active', 0)
    assertElementCount(m.container, '.lc-pulse-selection', 0)
    assertElementMissing(document.body, '.lc-flagtip')
    await act(async () => {
      d1Arrow.dispatchEvent(new MouseEvent('mouseout', {bubbles: true}))
    })
    assertElementCount(m.container, '.lc-inc-flag.is-linked', 0)
    assertElementCount(m.container, '.lc-inc-flag.is-dim', 0)

    const r1Dot = query(m.container, '[data-event-key="r1"]')
    await act(async () => {
      r1Dot.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}))
    })
    const reportFlag = flagOf(m.container, '0:02 ·').closest('.lc-inc-flag') as HTMLElement
    assert.ok(reportFlag.classList.contains('is-linked'))
    assert.ok(query(reportFlag, '.lc-inc-flag-glyph.is-report').classList.contains('is-linked'))
    await act(async () => {
      r1Dot.dispatchEvent(new MouseEvent('mouseout', {bubbles: true}))
    })

    const mixedFlag = queryAll(m.container, '.lc-inc-flag').find(
      el => el.querySelector('.lc-inc-flag-glyph.is-delegation') !== null && el.querySelector('.lc-inc-flag-glyph.is-report') !== null,
    ) as HTMLElement
    assert.ok(mixedFlag !== null)
    const d2Arrow = query(m.container, '[data-edge-key="d2"]')
    await act(async () => {
      d2Arrow.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}))
    })
    assert.ok(mixedFlag.classList.contains('is-linked'))
    assert.ok(query(mixedFlag, '.lc-inc-flag-glyph.is-delegation').classList.contains('is-linked'))
    assert.ok(!query(mixedFlag, '.lc-inc-flag-glyph.is-report').classList.contains('is-linked'))
    await act(async () => {
      d2Arrow.dispatchEvent(new MouseEvent('mouseout', {bubbles: true}))
    })
    const r3Dot = query(m.container, '[data-event-key="r3"]')
    await act(async () => {
      r3Dot.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}))
    })
    assert.ok(mixedFlag.classList.contains('is-linked'))
    assert.ok(!query(mixedFlag, '.lc-inc-flag-glyph.is-delegation').classList.contains('is-linked'))
    assert.ok(query(mixedFlag, '.lc-inc-flag-glyph.is-report').classList.contains('is-linked'))
    await m.unmount()
  })

  test('hovering, focusing, and pressing Escape on flags highlights the matching swimlane marks and cleans up on removal', async () => {
    const details = makeDetails()
    const m = await mount(makePulse(details))
    const reportFlag = flagOf(m.container, '0:02 ·')
    await act(async () => {
      reportFlag.dispatchEvent(new PointerEvent('pointerover', {bubbles: true, pointerType: 'mouse'}))
    })
    assert.ok(query(m.container, '[data-event-key="r1"]').classList.contains('lc-pulse-event-hover'))
    assert.ok(query(m.container, '[data-event-key="r2"]').classList.contains('lc-pulse-event-hover'))
    assert.ok(!query(m.container, '[data-event-key="d1"]').classList.contains('lc-pulse-event-hover'))
    assertElementCount(m.container, '.lc-pulse-arrow-hover', 0)
    assertElementCount(m.container, '.lc-pulse-event-selected', 0)
    await keydown('Escape', window)
    assertElementCount(m.container, '.lc-pulse-event-hover', 0)
    await act(async () => {
      reportFlag.dispatchEvent(new PointerEvent('pointerout', {bubbles: true, relatedTarget: document.body}))
    })

    const d1Flag = flagOf(m.container, '0:00 ·')
    await act(async () => {
      d1Flag.dispatchEvent(new FocusEvent('focusin', {bubbles: true}))
    })
    assert.ok(query(m.container, '[data-edge-key="d1"]').classList.contains('lc-pulse-arrow-hover'))
    assert.ok(query(m.container, '[data-source-key="d1"]').classList.contains('lc-pulse-source-hover'))
    assert.ok(query(m.container, '[data-event-key="d1"]').classList.contains('lc-pulse-event-hover'))
    await act(async () => {
      d1Flag.dispatchEvent(new FocusEvent('focusout', {bubbles: true}))
    })
    assertElementCount(m.container, '.lc-pulse-arrow-hover', 0)
    assertElementCount(m.container, '.lc-pulse-source-hover', 0)
    assertElementCount(m.container, '.lc-pulse-event-hover', 0)

    await act(async () => {
      d1Flag.dispatchEvent(new PointerEvent('pointerover', {bubbles: true, pointerType: 'mouse'}))
    })
    assertElementCount(m.container, '.lc-pulse-arrow-hover', 1)
    await m.update(makePulse(details, {increment: {series: new Map<string, readonly IncrementRequest[]>(), pending: false, failed: false, retry: () => {}}}))
    assertElementExists(m.container, '.lc-inc-empty')
    assertElementCount(m.container, '.lc-pulse-arrow-hover', 0)
    await m.unmount()
  })

  test('removing a hovered swimlane record releases its linked flag and retracts its tooltip without pointer exit', async () => {
    const details = makeDetails()
    const m = await mount(makePulse(details))
    const d1Arrow = query(m.container, '[data-edge-key="d1"]')
    await act(async () => {
      d1Arrow.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}))
    })
    assertElementCount(m.container, '.lc-inc-flag.is-linked', 1)
    assert.ok(d1Arrow.classList.contains('lc-pulse-arrow-hover'))
    assertElementExists(document.body, '#lc-hovertip-bubble')
    await m.update(makePulse(details, {delegations: DELEGATIONS.filter(item => item.key !== 'd1')}))
    await until(() => m.container.querySelectorAll('.lc-inc-flag.is-linked').length === 0, 'linked flag never released after hovered item removal')
    assertElementCount(m.container, '.lc-inc-flag.is-dim', 0)
    assertElementCount(m.container, '.lc-pulse-arrow-hover', 0)
    await until(() => document.body.querySelector('#lc-hovertip-bubble') === null, 'orphaned tooltip never retracted')
    await m.unmount()
  })
})
