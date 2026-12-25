// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement as h } from 'react'
import { afterEach, describe, test, vi } from 'vitest'
import type { CommsAgent } from '../../../src/client/commsModel'
import { PulseIncrement, type PulseIncrementProps } from '../../../src/client/components/pulseIncrement'
import {
  MAX_FLAG_TIP_EVENTS,
  PulseIncrementFlagTip,
  flagEventSelectedOf,
  flagEventShortLabel,
  flagReportToneOf,
  flagTipPlacement,
  reportToneColorOf,
  reportVariantOf,
  summaryExcerptOf,
  type FlagReportTone,
} from '../../../src/client/components/pulseIncrementFlagTip'
import type { CommsRow, FleetDelegationRow, SettledVariant } from '../../../src/client/fleetDetail'
import type { IncrementRequest } from '../../../src/client/fleetSeries'
import { fmtTime } from '../../../src/client/format'
import type { PulseIncrementFlagEvent } from '../../../src/client/pulseIncrementModel'
import {
  ControlledResizeObserver,
  assertElementCount,
  assertElementExists,
  assertElementMissing,
  assertElementText,
  assertTextIncludesAll,
  blur,
  click,
  domRect,
  focus,
  makeKit,
  mount,
  query,
  queryAll,
  textOfElement,
  textsOfElements,
} from '../helpers/kit'

const kit = makeKit()
const zhKit = makeKit('zh')
const strayAnchors = new Set<HTMLElement>()

afterEach(() => {
  for (const el of strayAnchors) el.remove()
  strayAnchors.clear()
})

const SUFFIX: Record<SettledVariant, string> = {
  finished: 'finished and will do no further work unless you send it more.',
  finishedFinal: 'finished. It cannot receive follow-up messages.',
  stopped: 'was stopped before it finished.',
  outOfRoom: 'ran out of room before it finished.',
  declined: 'declined the task.',
  failed: 'failed before it finished.',
}

const settledSummaryOf = (suffix: string, name = 'p1'): string => `Background subagent ${name} ${suffix}`

const SERIES = new Map<string, readonly IncrementRequest[]>([
  [
    'root',
    [
      { time: 0, total: 10 },
      { time: 120_000, total: 20 },
    ],
  ],
  ['p1', [{ time: 0, total: 4 }]],
])

const AGENTS = new Map<string, CommsAgent>([
  ['root', { id: 'root', name: 'Root Agent', role: 'lead', self: true, hue: 'rgb(10, 20, 30)' }],
  ['p1', { id: 'p1', name: 'Alpha Worker', role: 'subagent', self: false, hue: 'rgb(40, 50, 60)' }],
  ['p2', { id: 'p2', name: 'Beta Worker', role: 'subagent', self: false, hue: 'rgb(70, 80, 90)' }],
])

const agentOfFixture = (id: string): CommsAgent => AGENTS.get(id) ?? { id, name: id, role: 'other', self: false, hue: '#888888' }

const delegationEvent = (key: string, to: string, time: number, mode: FleetDelegationRow['mode'], label?: string, from = 'root'): PulseIncrementFlagEvent => ({
  key,
  kind: 'delegation',
  time,
  agentId: to,
  delegation: { key, from, to, time, seq: Number(key.replace(/\D/g, '')) || 1, mode, ...(label !== undefined ? { label } : {}) },
})

const reportEvent = (key: string, from: string, time: number, summary: string, extra: Partial<CommsRow> = {}, to = 'root'): PulseIncrementFlagEvent => ({
  key,
  kind: 'report',
  time,
  agentId: from,
  row: { key, to, from, time, seq: Number(key.replace(/\D/g, '')) || 2, kind: 'settled', text: summary, summary, ...extra },
})

async function pointerOver(el: Element): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
  })
}

async function pointerOut(el: Element, relatedTarget: EventTarget | null = document.body): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget }))
  })
}

function bodyTip(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.lc-flagtip')
}

function makeIncrementProps(overrides: Partial<PulseIncrementProps> = {}): PulseIncrementProps {
  return {
    currentId: 'root',
    series: SERIES,
    pending: false,
    failed: false,
    onRetry: vi.fn(),
    agents: AGENTS,
    agentOf: agentOfFixture,
    usage: new Map(),
    delegations: [],
    comms: [],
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

describe('flag tooltip helpers', () => {
  test('parses every settlement variant from summary and falls back to text', () => {
    for (const [suffix, expected] of [
      [SUFFIX.finished, 'finished'],
      [SUFFIX.finishedFinal, 'finishedFinal'],
      [SUFFIX.stopped, 'stopped'],
      [SUFFIX.outOfRoom, 'outOfRoom'],
      [SUFFIX.declined, 'declined'],
      [SUFFIX.failed, 'failed'],
    ] as const) {
      assert.equal(reportVariantOf({ key: 'r', to: 'root', from: 'p1', time: 0, seq: 1, kind: 'settled', text: '', summary: settledSummaryOf(suffix) }), expected)
    }
    assert.equal(reportVariantOf({ key: 'r', to: 'root', from: 'p1', time: 0, seq: 1, kind: 'settled', text: settledSummaryOf(SUFFIX.failed) }), 'failed')
    assert.equal(reportVariantOf({ key: 'r', to: 'root', from: 'p1', time: 0, seq: 1, kind: 'settled', text: 'plain', summary: 'plain custom summary' }), null)
  })

  test('maps tones to colors and aggregates the worst report tone across a bucket', () => {
    const tones: FlagReportTone[] = ['done', 'idle', 'warning', 'error']
    assert.deepEqual(tones.map(reportToneColorOf), [
      'var(--dsw-alias-state-success-primary, #22c55e)',
      'var(--dsw-alias-state-idle-primary, var(--dsw-alias-label-tertiary, #8b8b8b))',
      'var(--color-amber-500, #f59e0b)',
      'var(--dsw-alias-state-error-primary, #ef4444)',
    ])
    const mixed = (summary: string, key: string): PulseIncrementFlagEvent => reportEvent(key, 'p1', 0, summary)
    assert.equal(flagReportToneOf([]), 'done')
    assert.equal(flagReportToneOf([delegationEvent('d1', 'p1', 0, 'one-shot')]), 'done')
    assert.equal(flagReportToneOf([mixed(settledSummaryOf(SUFFIX.finished), 'r1'), delegationEvent('d1', 'p1', 0, 'one-shot')]), 'done')
    assert.equal(flagReportToneOf([mixed(settledSummaryOf('It ended abnormally before it finished.'), 'r9')]), 'idle')
    assert.equal(flagReportToneOf([mixed(settledSummaryOf(SUFFIX.outOfRoom), 'r2'), mixed(settledSummaryOf(SUFFIX.finished), 'r1')]), 'warning')
    assert.equal(flagReportToneOf([mixed(settledSummaryOf(SUFFIX.stopped), 'r2'), mixed(settledSummaryOf(SUFFIX.finished), 'r1')]), 'warning')
    assert.equal(flagReportToneOf([mixed(settledSummaryOf(SUFFIX.finished), 'r1'), mixed(settledSummaryOf(SUFFIX.stopped), 'r2'), mixed(settledSummaryOf(SUFFIX.failed), 'r3')]), 'error')
  })

  test('maps selection state and short labels', () => {
    const del = delegationEvent('d1', 'p1', 0, 'continuable')
    const rep = reportEvent('r1', 'p1', 1, settledSummaryOf(SUFFIX.failed))
    assert.equal(flagEventSelectedOf(del, 'd1', null), false)
    assert.equal(flagEventSelectedOf(del, null, 'd1'), true)
    assert.equal(flagEventSelectedOf(del, 'd1', 'other'), false)
    assert.equal(flagEventSelectedOf(rep, 'r1', 'r1'), true)
    assert.equal(flagEventSelectedOf(rep, 'other', 'r1'), false)
    assert.equal(flagEventShortLabel(del, kit.t), kit.t('fleet.pulse.delegationShort'))
    assert.equal(flagEventShortLabel(rep, kit.t), `${kit.t('fleet.increment.reportKind')} · ${kit.t('fleet.settledShort.failed')}`)
    const unknown = reportEvent('r2', 'p1', 1, 'mystery summary')
    assert.equal(flagEventShortLabel(unknown, kit.t), kit.t('fleet.increment.reportKind'))
  })

  test('places the tooltip below, above, or clamped inside the viewport', () => {
    const box = { width: 240, height: 120 }
    assert.deepEqual(flagTipPlacement({ left: 300, top: 50, width: 20, height: 12, bottom: 62 }, box, { width: 1000, height: 800 }), { left: 190, top: 68 })
    assert.deepEqual(flagTipPlacement({ left: 100, top: 50, width: 20, height: 12, bottom: 62 }, box, { width: 1000, height: 800 }), { left: 8, top: 68 })
    assert.deepEqual(flagTipPlacement({ left: 0, top: 50.4, width: 10, height: 12, bottom: 62.4 }, box, { width: 1000, height: 800 }), { left: 8, top: 68 })
    assert.deepEqual(flagTipPlacement({ left: 980, top: 50, width: 10, height: 12, bottom: 62 }, box, { width: 1000, height: 800 }), { left: 752, top: 68 })
    assert.deepEqual(flagTipPlacement({ left: 40, top: 700, width: 20, height: 12, bottom: 712 }, box, { width: 1000, height: 800 }), { left: 8, top: 574 })
    assert.deepEqual(flagTipPlacement({ left: 40, top: 100, width: 20, height: 12, bottom: 112 }, { width: 1200, height: 780 }, { width: 800, height: 600 }), { left: 8, top: 8 })
  })

  test('summarizes first non-empty plain line with codepoint-safe truncation', () => {
    assert.equal(summaryExcerptOf('Review **auth** flow'), 'Review auth flow')
    assert.equal(summaryExcerptOf('审查报告标题\n审查范围：git status --short 与大量正文'), '审查报告标题')
    assert.equal(summaryExcerptOf('\n   \n**标题行**\n更多内容'), '标题行')
    assert.equal(summaryExcerptOf('你好🌟世界', 3), '你好🌟…')
    assert.equal(summaryExcerptOf('ab cdefg', 3), 'ab…')
    assert.equal(summaryExcerptOf('   '), '')
  })
})

describe('PulseIncrementFlagTip', () => {
  function anchorButton(rect: () => DOMRect): HTMLButtonElement {
    const el = document.createElement('button')
    document.body.appendChild(el)
    strayAnchors.add(el)
    Object.defineProperty(el, 'getBoundingClientRect', { configurable: true, value: rect })
    return el
  }

  function tipProps(overrides: Partial<Parameters<typeof PulseIncrementFlagTip>[0]> = {}) {
    const flag = { bucket: 1, events: [delegationEvent('d1', 'p1', 65_000, 'continuable', 'Investigate **auth** flow')] }
    return {
      id: 'test-flag-tip',
      anchor: anchorButton(() => domRect(100, 80, 20, 16)),
      flag,
      range: '0:01–0:02',
      agentOf: agentOfFixture,
      selectedEventKey: null,
      selectedDelegationKey: null,
      t: kit.t,
      ...overrides,
    }
  }

  test('renders three clean tiers for a delegation with kind title, party icons, names, clock, and summary', async () => {
    const props = tipProps()
    const m = await mount(h(PulseIncrementFlagTip, props))
    const tip = query(document.body, '#test-flag-tip')
    assert.equal(tip.getAttribute('role'), 'tooltip')
    assert.equal(tip.parentElement, document.body)
    assert.equal(tip.style.visibility, 'visible')
    assert.equal(tip.style.left, '110px')
    assert.equal(tip.style.top, '102px')
    assertTextIncludesAll(tip.textContent ?? '', ['0:01–0:02', fmtTime(65_000), 'Root Agent', 'Alpha Worker', '→', kit.t('fleet.pulse.delegationShort'), 'Investigate auth flow'])
    assertElementCount(tip, '.lc-flagtip-count', 0)
    assertElementCount(tip, '.lc-flagtip-summary', 1)
    assertElementCount(tip, '.lc-flagtip-top', 1)
    assertElementCount(tip, '.lc-flagtip-parties', 1)
    assertElementCount(tip, '.lc-flagtip-clock', 1)
    assertElementCount(tip, '.lc-comms-avatar', 2)
    assertElementMissing(tip, '.lc-flagtip-outcome')
    assert.equal(queryAll(tip, '.lc-flagtip-top [data-state]').length, 0)
    assert.deepEqual(
      queryAll(tip, '.lc-flagtip-pname').map(el => el.textContent),
      ['Root Agent', 'Alpha Worker'],
    )
    assert.ok(!tip.querySelector('.lc-flagtip-party')?.hasAttribute('title'))
    assertElementMissing(document.body, '.lc-inc-tip')
    await m.unmount()
    assert.equal(bodyTip(), null)
    props.anchor.remove()
  })

  test('caps shown events with overflow counter and repositions on resize and scroll without DOM churn', async () => {
    const events: PulseIncrementFlagEvent[] = [
      reportEvent('r1', 'p1', 60_000, settledSummaryOf(SUFFIX.failed), { report: 'Detailed **failure** evidence' }),
      reportEvent('r2', 'p1', 61_000, settledSummaryOf(SUFFIX.stopped)),
      reportEvent('r3', 'p1', 62_000, settledSummaryOf(SUFFIX.declined)),
      reportEvent('r4', 'p1', 63_000, settledSummaryOf(SUFFIX.outOfRoom)),
      reportEvent('r5', 'p1', 64_000, settledSummaryOf(SUFFIX.finishedFinal)),
    ]
    let rect = domRect(980, 700, 20, 16)
    const anchor = anchorButton(() => rect)
    const props = tipProps({ anchor, flag: { bucket: 2, events }, selectedEventKey: 'r1' })
    const m = await mount(h(PulseIncrementFlagTip, props))
    const tip = query(document.body, '#test-flag-tip')
    assertElementCount(tip, '.lc-flagtip-item', MAX_FLAG_TIP_EVENTS)
    assertElementCount(tip, '.lc-flagtip-item.is-selected', 1)
    assertElementText(tip, '.lc-flagtip-more', `+${events.length - MAX_FLAG_TIP_EVENTS}`)
    assertTextIncludesAll(tip.textContent ?? '', [kit.t('fleet.settledShort.failed'), 'Detailed failure evidence', kit.t('fleet.settledShort.stopped'), kit.t('fleet.settledShort.declined')])
    assert.ok(!tip.textContent?.includes(kit.t('fleet.settledShort.outOfRoom')))
    assert.ok(!tip.textContent?.includes(kit.t('fleet.settledShort.finishedFinal')))
    assertElementCount(tip, '.lc-comms-avatar', MAX_FLAG_TIP_EVENTS * 2)
    assertElementCount(tip, '.lc-flagtip-top [data-state]', MAX_FLAG_TIP_EVENTS)
    assertElementCount(tip, '.lc-flagtip-summary', MAX_FLAG_TIP_EVENTS)
    assertElementCount(tip, '.lc-flagtip-outcome', MAX_FLAG_TIP_EVENTS)

    Object.defineProperty(tip, 'offsetWidth', { configurable: true, value: 300 })
    Object.defineProperty(tip, 'offsetHeight', { configurable: true, value: 200 })
    rect = domRect(980, 700, 20, 16)
    await act(async () => {
      window.dispatchEvent(new Event('resize'))
    })
    assert.equal(tip.style.left, `${1024 - 300 - 8}px`)
    const afterResizeTop = tip.style.top
    rect = domRect(20, 40, 20, 16)
    await act(async () => {
      window.dispatchEvent(new Event('scroll'))
    })
    assert.equal(tip.style.left, '8px')
    assert.notEqual(tip.style.top, afterResizeTop)
    assert.equal(tip.style.top, `${56 + 6}px`)

    await m.update(h(PulseIncrementFlagTip, { ...props, selectedEventKey: null }))
    assertElementCount(tip, '.lc-flagtip-item.is-selected', 0)
    assert.equal(query(document.body, '#test-flag-tip'), tip)
    await m.unmount()
    assert.equal(document.body.querySelector('#test-flag-tip'), null)
    anchor.remove()
  })

  test('repositions above anchor when ResizeObserver reports box growth and disconnects on unmount', async () => {
    vi.stubGlobal('ResizeObserver', ControlledResizeObserver)
    ControlledResizeObserver.reset()
    try {
      const rect = domRect(200, 700, 20, 16)
      const anchor = anchorButton(() => rect)
      const m = await mount(h(PulseIncrementFlagTip, tipProps({ anchor })))
      const tip = query(document.body, '#test-flag-tip')
      assert.equal(tip.style.top, '722px')
      const observers = ControlledResizeObserver.all.filter(entry => entry.targets.includes(anchor))
      assert.equal(observers.length, 1)
      const observer = observers[0]
      assert.ok(observer.targets.includes(tip))
      Object.defineProperty(tip, 'offsetHeight', { configurable: true, value: 200 })
      await act(async () => {
        observer.settle(200, tip)
      })
      assert.equal(tip.style.top, '494px')
      await act(async () => {
        observer.settle(200, tip)
        window.dispatchEvent(new Event('scroll'))
      })
      assert.equal(tip.style.top, '494px')
      await m.unmount()
      assert.equal(observer.targets.length, 0)
    } finally {
      vi.unstubAllGlobals()
      ControlledResizeObserver.reset()
    }
  })

  test('uses delegation mode labels as summary fallback when label is absent or blank in zh locale', async () => {
    const events: PulseIncrementFlagEvent[] = [
      delegationEvent('d9', 'p1', 10_000, 'external', '   '),
      delegationEvent('d8', 'p1', 11_000, 'one-shot'),
      reportEvent('r1', 'p1', 12_000, settledSummaryOf(SUFFIX.failed), { report: 'closing **report**' }),
    ]
    const m = await mount(h(PulseIncrementFlagTip, tipProps({ flag: { bucket: 0, events }, t: zhKit.t })))
    const tip = query(document.body, '.lc-flagtip')
    assert.deepEqual(textsOfElements(tip, '.lc-flagtip-summary'), [zhKit.t('fleet.pulse.mode.external'), zhKit.t('fleet.pulse.mode.one-shot'), 'closing report'])
    assertTextIncludesAll(tip.textContent ?? '', [zhKit.t('fleet.settledShort.failed'), '⇢', '→'])
    assertElementCount(tip, '.lc-flagtip-summary', 3)
    assertElementCount(tip, '.lc-flagtip-outcome', 1)
    assertElementCount(tip, '.lc-flagtip-top [data-state]', 1)
    await m.unmount()
  })

  test('falls back to structured result or noReport note for known outcomes without closing report', async () => {
    const events: PulseIncrementFlagEvent[] = [
      reportEvent('r8', 'p1', 13_000, settledSummaryOf(SUFFIX.finishedFinal)),
      reportEvent('r9', 'p1', 14_000, settledSummaryOf(SUFFIX.failed), { structured: '{"code":"TIMEOUT"}' }),
      reportEvent('r10', 'p1', 15_000, settledSummaryOf(SUFFIX.declined), { report: '   ', structured: '   ' }),
    ]
    const m = await mount(h(PulseIncrementFlagTip, tipProps({ flag: { bucket: 0, events }, t: zhKit.t })))
    const tip = query(document.body, '.lc-flagtip')
    assert.deepEqual(textsOfElements(tip, '.lc-flagtip-summary'), [zhKit.t('fleet.comms.detail.noReport'), '{"code":"TIMEOUT"}', zhKit.t('fleet.comms.detail.noReport')])
    assertTextIncludesAll(tip.textContent ?? '', [zhKit.t('fleet.settledShort.finishedFinal'), zhKit.t('fleet.settledShort.failed'), zhKit.t('fleet.settledShort.declined')])
    assertElementCount(tip, '.lc-flagtip-summary', 3)
    assertElementCount(tip, '.lc-flagtip-outcome', 3)
    assertElementCount(tip, '.lc-flagtip-top [data-state]', 3)
    await m.unmount()
  })

  test('shows raw summary text for unrecognized settlement variants without a misleading outcome dot or tag', async () => {
    const abnormal = 'Background subagent x ended abnormally (RATE_LIMIT) before it finished.'
    const events: PulseIncrementFlagEvent[] = [
      reportEvent('r11', 'p1', 13_000, abnormal, { report: 'ignored closing' }),
      reportEvent('r12', 'p1', 14_000, settledSummaryOf(SUFFIX.finished), { report: 'ok body' }),
    ]
    const m = await mount(h(PulseIncrementFlagTip, tipProps({ flag: { bucket: 0, events }, t: zhKit.t })))
    const tip = query(document.body, '.lc-flagtip')
    assert.deepEqual(textsOfElements(tip, '.lc-flagtip-summary'), ['Background subagent x ended abnormally (RATELIMIT) before it finished.', 'ok body'])
    assert.ok(!tip.textContent?.includes('ignored closing'))
    assertElementCount(tip, '.lc-flagtip-outcome', 1)
    assertElementCount(tip, '.lc-flagtip-top [data-state]', 1)
    assert.ok(textOfElement(tip, '.lc-flagtip-item').includes('•'))

    await m.update(h(PulseIncrementFlagTip, { ...tipProps({ flag: { bucket: 0, events: [reportEvent('r13', 'p1', 16_000, 'custom plain summary', { summary: undefined })] }, t: zhKit.t }) }))
    assertTextIncludesAll(textOfElement(document.body, '.lc-flagtip'), ['custom plain summary'])
    assertElementCount(document.body, '.lc-flagtip-outcome', 0)
    assertElementCount(document.body, '.lc-flagtip-top [data-state]', 0)
    await m.unmount()
  })

  test('keeps plugin tooltip surface tokens, unified glyph, non-overlapping hit area, and focus ring CSS rules', () => {
    const css = readFileSync(join(process.cwd(), 'src/client/styles/pulse.css'), 'utf8')
    assert.ok(css.includes(".lc-inc-flag-dot.is-delegation::before { content: '+'; }"))
    assert.ok(css.includes(".lc-inc-flag-dot.is-report::before { content: '✓'; }"))
    assert.ok(css.includes(".lc-inc-flag-dot.is-tone-error::before { content: '✕'; }"))
    assert.ok(css.includes(".lc-inc-flag-dot.is-tone-warning::before { content: '!'; }"))
    assert.ok(css.includes('border: 1px solid var(--lc-ch-a);'))
    assert.ok(css.includes('background: var(--lc-ch-b); color: var(--dsw-alias-bg-layer-1);'))
    assert.ok(!css.includes('--lc-inc-kind'))
    assert.ok(css.includes('padding: 2px 0 8px;'))
    assert.ok(!css.includes('.lc-inc-flags::before'))
    assert.ok(css.includes('.lc-flagtip { --lc-flagtip-mono:'))
    assert.ok(css.includes('background: var(--dsw-alias-bg-layer-2);'))
    assert.ok(css.includes('pointer-events: none; }'))
    assert.ok(css.includes('.lc-inc .lc-inc-flag-head:focus-visible .lc-inc-flag-glyph { outline:'))
    assert.ok(css.includes('.lc-flagtip-parties { display: flex;'))
    assert.ok(css.includes('.lc-flagtip-hint {'))
  })
})

describe('PulseIncrement flag tooltip wiring', () => {
  test('colors flag frames by sender and inner badges by recipient matching collaboration channels', async () => {
    const comms: CommsRow[] = [
      {
        key: 'r0',
        to: 'root',
        from: 'p2',
        seq: 3,
        time: 30_000,
        kind: 'settled',
        text: settledSummaryOf(SUFFIX.failed, 'Beta'),
        summary: settledSummaryOf(SUFFIX.failed, 'Beta'),
        report: 'beta failed',
      },
      { key: 'r0b', to: 'root', from: 'p1', seq: 4, time: 40_000, kind: 'settled', text: settledSummaryOf(SUFFIX.finished, 'Alpha'), summary: settledSummaryOf(SUFFIX.finished, 'Alpha') },
    ]
    const delegations: FleetDelegationRow[] = [
      { key: 'd1', from: 'root', to: 'p1', time: 10_000, seq: 1, mode: 'continuable', label: 'Lead delegates to Alpha' },
      { key: 'd2', from: 'p1', to: 'p2', time: 130_000, seq: 2, mode: 'one-shot', label: 'Alpha delegates to Beta' },
    ]
    const series = new Map(SERIES).set('p2', [{ time: 0, total: 5 }])
    const m = await mount(h(PulseIncrement, makeIncrementProps({ series, comms, delegations })))
    const flags = queryAll(m.container, '.lc-inc-flag')
    assert.equal(flags.length, 2)

    const firstGlyphs = queryAll(flags[0], '.lc-inc-flag-glyph')
    assert.equal(firstGlyphs.length, 2)
    assert.ok(firstGlyphs[0].className.includes('is-delegation'))
    assert.equal(firstGlyphs[0].style.getPropertyValue('--lc-ch-a'), 'rgb(10, 20, 30)')
    assert.equal(firstGlyphs[0].style.getPropertyValue('--lc-ch-b'), 'rgb(40, 50, 60)')
    assertElementExists(firstGlyphs[0], '.lc-inc-flag-dot.is-delegation')
    assertElementMissing(firstGlyphs[0], '.lc-inc-flag-count')
    assert.ok(flags[0].style.getPropertyValue('--lc-inc-flag') === 'rgb(10, 20, 30)')

    assert.ok(firstGlyphs[1].className.includes('is-report') && firstGlyphs[1].className.includes('is-tone-error'))
    assert.equal(firstGlyphs[1].style.getPropertyValue('--lc-ch-a'), 'rgb(70, 80, 90)')
    assert.equal(firstGlyphs[1].style.getPropertyValue('--lc-ch-b'), 'rgb(10, 20, 30)')
    assertElementExists(firstGlyphs[1], '.lc-inc-flag-dot.is-report.is-tone-error')
    assertElementText(firstGlyphs[1], '.lc-inc-flag-count', '2')

    const secondGlyph = query(flags[1], '.lc-inc-flag-glyph.is-delegation')
    assert.equal(secondGlyph.style.getPropertyValue('--lc-ch-a'), 'rgb(40, 50, 60)')
    assert.equal(secondGlyph.style.getPropertyValue('--lc-ch-b'), 'rgb(70, 80, 90)')
    assert.equal(flags[1].style.getPropertyValue('--lc-inc-flag'), 'rgb(40, 50, 60)')
    await m.unmount()
  })

  test('replaces native title and the minute bubble on hover, then restores pinned minute after click and leave', async () => {
    const comms: CommsRow[] = [
      {
        key: 'r1',
        to: 'root',
        from: 'p1',
        seq: 3,
        time: 120_000,
        kind: 'settled',
        text: settledSummaryOf(SUFFIX.failed, 'Alpha'),
        summary: settledSummaryOf(SUFFIX.failed, 'Alpha'),
        report: 'alpha crashed',
      },
      { key: 'r2', to: 'root', from: 'p1', seq: 4, time: 120_000, kind: 'settled', text: settledSummaryOf(SUFFIX.finished), summary: settledSummaryOf(SUFFIX.finished), report: 'beta done report' },
    ]
    const delegations: FleetDelegationRow[] = [{ key: 'd1', from: 'root', to: 'p1', time: 0, seq: 1, mode: 'one-shot', label: 'First task' }]
    const props = makeIncrementProps({ comms, delegations })
    const m = await mount(h(PulseIncrement, props))
    const flags = queryAll<HTMLButtonElement>(m.container, '.lc-inc-flag-head')
    assert.ok(flags.every(flag => flag.getAttribute('title') === null))
    assert.equal(flags[1].getAttribute('aria-label'), `0:02 · ${kit.t('fleet.increment.reportKind')} ×2`)
    assert.ok(m.container.querySelector('.lc-inc-flag-glyph.is-report')?.className.includes('is-tone-error'))

    await pointerOver(flags[1])
    const tip = query(document.body, '.lc-flagtip')
    assert.equal(flags[1].getAttribute('aria-describedby'), tip.id)
    assertTextIncludesAll(tip.textContent ?? '', [kit.t('fleet.settledShort.failed'), kit.t('fleet.settledShort.finished'), 'alpha crashed', 'beta done report'])
    assertElementMissing(m.container, '.lc-inc-tip')
    assertElementMissing(m.container, '.lc-inc-cursor')
    assertElementText(m.container, '.lc-inc-side-title h3', kit.t('fleet.increment.ledgerFull'))
    assertElementText(tip, '.lc-flagtip-hint', kit.t('fleet.increment.flagHint'))

    await click(flags[1])
    await m.update(h(PulseIncrement, { ...props, selectedEventKey: 'r1' }))
    assertElementCount(document.body, '.lc-flagtip-item.is-selected', 1)
    assertElementExists(m.container, '.lc-inc-cursor')
    assertElementText(m.container, '.lc-inc-side-title h3', kit.t('fleet.increment.ledgerMinute'))
    await pointerOut(flags[1])
    assert.equal(bodyTip(), null)
    assert.equal(flags[1].getAttribute('aria-describedby'), null)
    assertElementText(m.container, '.lc-inc-tip em', kit.t('fleet.increment.pinned'))
    assertElementText(m.container, '.lc-inc-tip-event', `Alpha Worker · ${kit.t('fleet.increment.reportKind')} · ${kit.t('fleet.settledShort.failed')}`)

    await focus(flags[0])
    assertElementExists(document.body, '.lc-flagtip')
    assertTextIncludesAll(textOfElement(document.body, '.lc-flagtip'), ['Alpha Worker', 'First task'])
    await blur(flags[0])
    assert.equal(bodyTip(), null)
    await m.unmount()
  })

  test('clears focus-driven tooltip on real browser click-focus so leaving never leaves it stuck or reverting', async () => {
    const comms: CommsRow[] = [
      { key: 'r1', to: 'root', from: 'p1', seq: 3, time: 120_000, kind: 'settled', text: settledSummaryOf(SUFFIX.finished), summary: settledSummaryOf(SUFFIX.finished), report: 'done body' },
    ]
    const delegations: FleetDelegationRow[] = [{ key: 'd1', from: 'root', to: 'p1', time: 0, seq: 1, mode: 'one-shot', label: 'First task' }]
    const props = makeIncrementProps({ comms, delegations })
    const m = await mount(h(PulseIncrement, props))
    const flags = queryAll<HTMLButtonElement>(m.container, '.lc-inc-flag-head')
    await pointerOver(flags[1])
    await act(async () => {
      flags[1].focus()
    })
    assert.equal(document.activeElement, flags[1])
    assertElementCount(document.body, '.lc-flagtip', 1)
    await click(flags[1])
    await m.update(h(PulseIncrement, { ...props, selectedEventKey: 'r1' }))
    await pointerOut(flags[1])
    assert.equal(document.activeElement, flags[1])
    assert.equal(bodyTip(), null)
    await pointerOver(flags[0])
    assertElementCount(document.body, '.lc-flagtip', 1)
    await pointerOut(flags[0])
    assert.equal(bodyTip(), null)
    await m.unmount()
  })

  test('closes an open flag tooltip when the axis rescales bucket size even if bucket 0 remains', async () => {
    const comms: CommsRow[] = [{ key: 'r1', to: 'root', from: 'p1', seq: 3, time: 0, kind: 'settled', text: settledSummaryOf(SUFFIX.finished), summary: settledSummaryOf(SUFFIX.finished) }]
    const props = makeIncrementProps({ comms })
    const m = await mount(h(PulseIncrement, props))
    await pointerOver(queryAll<HTMLButtonElement>(m.container, '.lc-inc-flag-head')[0])
    assertElementCount(document.body, '.lc-flagtip', 1)
    const beforeWindow = textOfElement(m.container, '.lc-inc-window')
    const last = 20_001 * 60_000
    const wide = new Map<string, readonly IncrementRequest[]>([
      [
        'root',
        [
          { time: 0, total: 1 },
          { time: last, total: 2 },
        ],
      ],
      ['p1', [{ time: 0, total: 4 }]],
    ])
    await m.update(h(PulseIncrement, { ...props, series: wide }))
    assert.notEqual(textOfElement(m.container, '.lc-inc-window'), beforeWindow)
    assertElementExists(m.container, '.lc-inc-flag-head')
    assert.equal(bodyTip(), null)
    await m.unmount()
  })

  test('keeps tooltip on blur while hovered, switches flags without remounting portal, and clears on refresh', async () => {
    const comms: CommsRow[] = [{ key: 'r9', to: 'external-x', from: 'ghost-worker', seq: 5, time: 120_000, kind: 'settled', text: 'ended', summary: 'ended' }]
    const delegations: FleetDelegationRow[] = [{ key: 'd1', from: 'external-x', to: 'p1', time: 0, seq: 1, mode: 'unknown' }]
    const series = new Map<string, readonly IncrementRequest[]>([...SERIES, ['ghost-worker', [{ time: 120_000, total: 4 }]]])
    const props = makeIncrementProps({ series, comms, delegations })
    const m = await mount(h(PulseIncrement, props))
    const flags = queryAll<HTMLButtonElement>(m.container, '.lc-inc-flag-head')
    await pointerOver(flags[1])
    await focus(flags[1])
    assertElementCount(document.body, '.lc-flagtip', 1)
    await blur(flags[1])
    assertElementCount(document.body, '.lc-flagtip', 1)
    await pointerOut(flags[1])
    assert.equal(bodyTip(), null)

    await pointerOver(flags[0])
    assertTextIncludesAll(textOfElement(document.body, '.lc-flagtip'), ['→', 'external-x'])
    await pointerOut(flags[0])
    await pointerOver(flags[1])
    assertTextIncludesAll(textOfElement(document.body, '.lc-flagtip'), ['ghost-worker', 'external-x'])
    await m.update(h(PulseIncrement, { ...props, series: new Map(props.series), comms: [...comms], delegations: [...delegations] }))
    assertElementCount(document.body, '.lc-flagtip', 1)
    const refreshed = new Map<string, readonly IncrementRequest[]>([['root', [{ time: 0, total: 5 }]]])
    await m.update(h(PulseIncrement, { ...props, series: refreshed, comms: [], delegations: [] }))
    assert.equal(bodyTip(), null)
    await m.unmount()
  })

  test('drops the tooltip only when the hovered or focused flag bucket disappears', async () => {
    const comms: CommsRow[] = [{ key: 'r9', to: 'root', from: 'p1', seq: 5, time: 120_000, kind: 'settled', text: settledSummaryOf(SUFFIX.finished), summary: settledSummaryOf(SUFFIX.finished) }]
    const delegations: FleetDelegationRow[] = [{ key: 'd1', from: 'root', to: 'p1', time: 0, seq: 1, mode: 'one-shot' }]
    const props = makeIncrementProps({ comms, delegations })
    const m = await mount(h(PulseIncrement, props))
    await focus(queryAll<HTMLButtonElement>(m.container, '.lc-inc-flag-head')[0])
    assertElementCount(document.body, '.lc-flagtip', 1)
    await m.update(h(PulseIncrement, { ...props, delegations: [] }))
    assert.equal(bodyTip(), null)
    await pointerOver(queryAll<HTMLButtonElement>(m.container, '.lc-inc-flag-head')[0])
    assertElementCount(document.body, '.lc-flagtip', 1)
    await m.update(h(PulseIncrement, { ...props, comms: [], delegations: [] }))
    assert.equal(bodyTip(), null)
    await m.unmount()
  })

  test('uses a provided agentOf resolver for tooltip parties', async () => {
    const delegations: FleetDelegationRow[] = [{ key: 'd1', from: 'external-x', to: 'p1', time: 0, seq: 1, mode: 'one-shot' }]
    const custom = makeIncrementProps({ delegations, comms: [], agentOf: id => ({ id, name: `Named ${id}`, role: 'other', self: false, hue: '#123456' }) })
    const m = await mount(h(PulseIncrement, custom))
    await pointerOver(queryAll<HTMLButtonElement>(m.container, '.lc-inc-flag-head')[0])
    assertTextIncludesAll(textOfElement(document.body, '.lc-flagtip'), ['Named external-x', 'Named p1'])
    await m.unmount()
  })

  test('renders compact Chinese route and status text without placeholders', async () => {
    const comms: CommsRow[] = [{ key: 'r1', to: 'root', from: 'p1', seq: 3, time: 120_000, kind: 'settled', text: settledSummaryOf(SUFFIX.stopped), summary: settledSummaryOf(SUFFIX.stopped) }]
    const props = makeIncrementProps({ comms, t: zhKit.t })
    const m = await mount(h(PulseIncrement, props))
    await pointerOver(queryAll(m.container, '.lc-inc-flag-head')[0])
    const tip = textOfElement(document.body, '.lc-flagtip')
    assertTextIncludesAll(tip, [zhKit.t('fleet.increment.reportKind'), zhKit.t('fleet.settledShort.stopped'), 'Alpha Worker', 'Root Agent', '0:02–0:03'])
    assert.doesNotMatch(tip, /\{(time|timeline|inspector|n)\}/)
    await m.unmount()
  })
})
