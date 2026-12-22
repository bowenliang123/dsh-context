// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h, type ReactElement } from 'react'
import { describe, test } from 'vitest'
import { TimelineMilestoneBand } from '../../../src/client/components/timelineMilestoneBand'
import type { MilestoneBandItem, MilestoneGroup } from '../../../src/client/components/timelineMilestones'
import { aggregateByTurn } from '../../../src/client/components/timelineModel'
import type { ContextEventRecord, RequestRecord } from '../../../src/shared/types'
import {
  assertElementAttribute,
  assertElementHasClasses,
  assertElementCount,
  assertElementExists,
  assertElementText,
  assertTextIncludesAll,
  textsOfElements,
  blur,
  click,
  focus,
  hover,
  keydown,
  mount,
  query,
  queryAll,
  settle,
  unhover,
} from '../helpers/kit'
import { TimelineChart, kit, makeSpies, propsOf, req, scrollEvent, scrollTo, type LayoutEl } from './timelineChartHarness'

const EXPANDED = 25

function manyRequests(): RequestRecord[] {
  return Array.from({ length: EXPANDED }, (_, i) => req(i + 1, { turn: 1 + Math.floor(i / 5), step: i % 5, total: 1000 + i * 100 + (i >= 19 ? 5000 : 0), activeMs: i === 9 ? 9000 : 100 }))
}

function allEvents(): ContextEventRecord[] {
  return [
    { seq: 4, time: 1, kind: 'compaction', count: 2, tokens: 1000, turn: 1, step: 3 },
    { seq: 4, time: 2, kind: 'compaction', count: 1, tokens: 200, turn: 1, step: 3 },
    { seq: 6, time: 3, kind: 'model' },
    { seq: 7, time: 4, kind: 'inject' },
    { seq: 8, time: 5, kind: 'prune', tokens: 0 },
    { seq: 10, time: 6, kind: 'inject', sub: 'skill' },
    { seq: 12, time: 7, kind: 'inject', sub: 'skill', name: 'review' },
    { seq: 12, time: 8, kind: 'inject', sub: 'skill', name: 'review' },
    { seq: 14, time: 9, kind: 'model', from: 'a' },
    { seq: 16, time: 10, kind: 'inject', form: 'relay', agent: 'worker' },
    { seq: 18, time: 11, kind: 'model', to: 'b' },
    { seq: 20, time: 12, kind: 'model', from: 'a', to: 'b' },
    { seq: 24, time: 13, kind: 'agent', form: 'spawn', name: 'explorer' },
    { seq: 99, time: 14, kind: 'compaction' },
  ]
}

function headAt(root: HTMLElement, idx: number, anchor: 'boundary' | 'bar'): HTMLElement {
  return query(root, `.lc-ms[data-target-idx="${idx}"][data-anchor="${anchor}"] .lc-ms-head`)
}

function tipText(root: HTMLElement): string[] {
  return textsOfElements(query(root, '.lc-chart-tip'), 'span')
}

describe('TimelineChart milestone flags', () => {
  test('every event kind and both metric peaks render one mast with the event rows in the tip', async () => {
    const reqs = manyRequests()
    const events = allEvents()
    const { spies, handlers } = makeSpies()
    const m = await mount(h(TimelineChart, propsOf(reqs, { ...handlers, events })))

    assertElementCount(m.container, '.lc-ms', 10)
    assertElementCount(m.container, '.lc-ms-flag', 12)
    assertElementCount(m.container, '.lc-bar-marker', 0)

    const cases: [number, 'boundary' | 'bar', string, string[]][] = [
      [3, 'boundary', 'compaction', [`Compacted ×2 · −${kit.fmt(1200)}`]],
      [5, 'boundary', 'model', ['Model']],
      [7, 'boundary', 'prune', ['Pruned']],
      [9, 'boundary', 'longest', [`Longest step · ${kit.fmtDuration(9000)}`, 'Skill']],
      [11, 'boundary', 'skill', ['Skill · ×2', 'review, review']],
      [13, 'boundary', 'model', ['Model · a → ?']],
      [15, 'boundary', 'agent', [`${kit.t('timeline.ms.agent')} · worker`]],
      [17, 'boundary', 'model', ['Model · ? → b']],
      [19, 'boundary', 'growth', [`Most context added · +${kit.fmt(5100)}`, 'Model · a → b']],
      [23, 'boundary', 'spawn', [`${kit.t('timeline.ms.spawn')} · explorer`]],
    ]
    for (const [idx, anchor, kind, rows] of cases) {
      const head = headAt(m.container, idx, anchor)
      await hover(head)
      const tip = query(m.container, '.lc-chart-tip')
      assertElementAttribute(head, '.lc-ms-flag', 'data-kind', kind)
      const text = tipText(m.container)
      assert.equal(text.at(-1), kit.t('timeline.ms.open'))
      assert.deepEqual(text.slice(1, -1), rows)
      const target = reqs[idx]
      const expectedHead = kit.t('tip.step', { t: target.turn ?? 0, s: target.step ?? 0, n: 5 })
      assert.equal(text[0], expectedHead)
      assert.equal(spies.hover.at(-1), target.seq)
      assert.equal(tip.style.transform, `translate(${idx * 16 + (anchor === 'bar' ? 7 : -1)}px, 0)`)
      await unhover(head)
      assertElementCount(m.container, '.lc-chart-tip', 0)
    }
    await m.unmount()
  })

  test('clicking, pressing Enter or Space picks the landing step; a selected or in-turn target lights its mast', async () => {
    const reqs = manyRequests()
    const events = allEvents()
    const { spies, handlers } = makeSpies()
    const m = await mount(h(TimelineChart, propsOf(reqs, { ...handlers, events })))

    const compaction = headAt(m.container, 3, 'boundary')
    await click(compaction)
    assert.deepEqual(spies.select, [4])
    await keydown('Enter', headAt(m.container, 15, 'boundary'))
    await keydown(' ', headAt(m.container, 23, 'boundary'))
    await keydown('a', headAt(m.container, 7, 'boundary'))
    assert.deepEqual(spies.select, [4, 16, 24])

    await m.update(h(TimelineChart, propsOf(reqs, { ...handlers, events, selectedSeq: 4, activeTurn: 1 })))
    const compMast = query(m.container, '.lc-ms[data-target-idx="3"]')
    assertTextIncludesAll(compMast.className, ['lc-ms-selected', 'lc-ms-in-turn'], 'the picked mast lights both its states')
    assertElementAttribute(compMast, '.lc-ms-head', 'aria-pressed', 'true')
    assert.ok(!query(m.container, '.lc-ms[data-target-idx="7"]').className.includes('lc-ms-in-turn'))
    assert.ok(query(m.container, '.lc-ms[data-target-idx="3"] .lc-ms-head').getAttribute('aria-label')?.includes(kit.t('timeline.ms.open')))
    await m.unmount()
  })

  test('workflow milestones share their step masts and expose their own rows', async () => {
    const reqs = Array.from({ length: 8 }, (_, i) => req(i + 1))
    const events: ContextEventRecord[] = [
      { seq: 2, time: 1, kind: 'goal-create', name: 'Ship the redesign', count: 1 },
      { seq: 2, time: 2, kind: 'todo-add', count: 2 },
      { seq: 4, time: 3, kind: 'ask', count: 1, items: ['Which approach?'], name: 'Which approach?' },
      { seq: 6, time: 4, kind: 'team-task-complete', name: 'Build the parser', count: 1 },
      { seq: 6, time: 5, kind: 'todo-done', count: 1, items: ['write code'], name: 'write code' },
      { seq: 8, time: 6, kind: 'goal-complete', name: 'Ship the redesign', count: 1 },
      { seq: 8, time: 7, kind: 'team-task-create', count: 1 },
    ]
    const { spies, handlers } = makeSpies()
    const m = await mount(h(TimelineChart, propsOf(reqs, { ...handlers, events })))

    assertElementCount(m.container, '.lc-ms', 4)
    assertElementCount(m.container, '.lc-ms-flag', 7)
    assertElementText(headAt(m.container, 1, 'boundary'), '.lc-ms-flag[data-kind="todo-add"] .lc-ms-count', '2')
    assertElementCount(headAt(m.container, 1, 'boundary'), '.lc-ms-count', 1, 'only the multi-item flag carries a badge')
    assertElementCount(headAt(m.container, 3, 'boundary'), '.lc-ms-count', 0)
    assertElementCount(headAt(m.container, 5, 'boundary'), '.lc-ms-count', 0)
    assertElementCount(headAt(m.container, 7, 'boundary'), '.lc-ms-count', 0)

    const cases: [number, string, string[]][] = [
      [1, 'goal-create', ['Goal created · Ship the redesign', 'Todo added · ×2']],
      [3, 'ask', ['Asked user · Which approach?']],
      [5, 'team-task-complete', ['Team task done · Build the parser', 'Todo done · write code']],
      [7, 'goal-complete', ['Goal completed · Ship the redesign', 'Team task created']],
    ]
    for (const [idx, kind, rows] of cases) {
      const head = headAt(m.container, idx, 'boundary')
      await hover(head)
      assertElementAttribute(head, '.lc-ms-flag', 'data-kind', kind)
      assert.deepEqual(tipText(m.container).slice(1, -1), rows)
      await unhover(head)
    }

    await click(headAt(m.container, 5, 'boundary'))
    assert.deepEqual(spies.select, [6])
    await keydown('Enter', headAt(m.container, 7, 'boundary'))
    assert.deepEqual(spies.select, [6, 8])
    await m.unmount()
  })

  test('timeline task milestones render flags, counts, colors, rows, and click targets', async () => {
    const reqs = Array.from({ length: 8 }, (_, i) => req(i + 1))
    const events: ContextEventRecord[] = [
      { seq: 2, time: 1, kind: 'timeline-tree-create', name: 'Roadmap' },
      { seq: 4, time: 2, kind: 'timeline-task-add', count: 2, items: ['Design', 'Build'] },
      { seq: 6, time: 3, kind: 'timeline-task-blocked', count: 1, items: ['Stuck'], detail: 'Waiting on review' },
      { seq: 8, time: 4, kind: 'timeline-task-add', count: 1, items: ['Next'] },
      { seq: 8, time: 5, kind: 'timeline-task-done', count: 1, items: ['Finish'], progressFrom: 0.5, progressTo: 1 },
    ]
    const { spies, handlers } = makeSpies()
    const m = await mount(h(TimelineChart, propsOf(reqs, { ...handlers, events })))
    assertElementCount(m.container, '.lc-ms', 4)
    assertElementCount(m.container, '.lc-ms-flag', 5)

    const cases: [number, string, string[], string][] = [
      [1, 'timeline-tree-create', ['Task tree created · Roadmap'], 'var(--color-blue-500)'],
      [3, 'timeline-task-add', ['Task added · ×2', 'Design, Build'], 'var(--color-indigo-500)'],
      [5, 'timeline-task-blocked', ['Task blocked · Stuck', 'Waiting on review'], 'var(--dsw-alias-state-warn-primary)'],
      [7, 'timeline-task-done', ['Task done · 50% → 100% · Finish', 'Task added · Next'], 'var(--dsw-alias-state-success-primary)'],
    ]
    for (const [idx, kind, rows, color] of cases) {
      const head = headAt(m.container, idx, 'boundary')
      await hover(head)
      assertElementAttribute(head, '.lc-ms-flag', 'data-kind', kind)
      assert.equal(query(head, '.lc-ms-flag').style.getPropertyValue('--lc-ms-c'), color)
      assert.ok(query(head, '.lc-ms-flag svg') instanceof SVGElement)
      assert.deepEqual(tipText(m.container).slice(1, -1), rows)
      await unhover(head)
    }
    assertElementText(headAt(m.container, 3, 'boundary'), '.lc-ms-count', '2')

    await click(headAt(m.container, 5, 'boundary'))
    assert.deepEqual(spies.select, [6])
    await m.unmount()
  })

  test('a bar hover replaces a milestone tip, and leaving the chart clears the active mast', async () => {
    const reqs = manyRequests()
    const events = allEvents()
    const { spies, handlers } = makeSpies()
    const m = await mount(h(TimelineChart, propsOf(reqs, { ...handlers, events })))

    const head = headAt(m.container, 3, 'boundary')
    await hover(head)
    assertElementHasClasses(m.container, '.lc-ms[data-target-idx="3"]', ['lc-ms-active'])
    assert.equal(spies.hover.at(-1), 4)

    await unhover(head)
    await hover(queryAll(m.container, '.lc-bar')[4])
    assert.ok(!query(m.container, '.lc-ms[data-target-idx="3"]').className.includes('lc-ms-active'))
    assert.equal(spies.hover.at(-1), 5)
    assertElementText(
      m.container,
      '.lc-chart-tip',
      kit.t('tip.step', { t: 1, s: 4, n: 5 }) + kit.t('tip.total', { n: kit.fmt(reqs[4].total) }) + kit.t('tip.duration', { n: kit.fmtDuration(reqs[4].activeMs ?? 0) }),
    )

    await unhover(query(m.container, '.lc-chart'))
    assertElementCount(m.container, '.lc-chart-tip', 0)
    assert.equal(spies.hover.at(-1), null)
    await m.unmount()
  })

  test('turn granularity labels the longest turn and the turn growth peak', async () => {
    const agg = aggregateByTurn([
      req(1, { turn: 1, step: 0, total: 1000, activeMs: 1000 }),
      req(2, { turn: 1, step: 1, total: 2000, activeMs: 2000 }),
      req(3, { turn: 2, step: 0, total: 2500, activeMs: 500 }),
    ])
    const events: ContextEventRecord[] = [
      { seq: 2, time: 1, kind: 'compaction', turn: 1 },
      { seq: 3, time: 2, kind: 'agent', form: 'spawn', name: 'worker', turn: 2 },
    ]
    const m = await mount(h(TimelineChart, propsOf(agg, { granularity: 'turn', events })))
    assertElementCount(m.container, '.lc-ms', 2)

    await hover(headAt(m.container, 0, 'boundary'))
    assert.deepEqual(tipText(m.container), [
      kit.t('tip.turn', { t: 1, n: 2 }),
      kit.t('timeline.ms.compaction'),
      `${kit.t('timeline.ms.longestTurn')} · ${kit.fmtDuration(3000)}`,
      kit.t('timeline.ms.open'),
    ])
    await unhover(headAt(m.container, 0, 'boundary'))

    await hover(headAt(m.container, 1, 'boundary'))
    assert.deepEqual(tipText(m.container), [kit.t('tip.turn1', { t: 2 }), `${kit.t('timeline.ms.growthTurn')} · +${kit.fmt(500)}`, `${kit.t('timeline.ms.spawn')} · worker`, kit.t('timeline.ms.open')])
    await m.unmount()
  })

  test('turnless steps and turnless turns floor their labels at zero', async () => {
    const step = await mount(h(TimelineChart, propsOf([req(1, { turn: undefined, step: undefined })], { events: [{ seq: 1, time: 1, kind: 'compaction' }] })))
    await hover(headAt(step.container, 0, 'boundary'))
    assert.equal(tipText(step.container)[0], kit.t('tip.step', { t: 0, s: 0, n: 1 }))
    await step.unmount()

    const one = aggregateByTurn([req(1, { turn: undefined, total: 100, activeMs: 1000 })])
    const single = await mount(h(TimelineChart, propsOf(one, { granularity: 'turn' })))
    await hover(headAt(single.container, 0, 'bar'))
    assert.equal(tipText(single.container)[0], kit.t('tip.turn1', { t: 0 }))
    await single.unmount()

    const two = aggregateByTurn([req(1, { turn: undefined, total: 100, activeMs: 1000 }), req(2, { turn: undefined, total: 200, activeMs: 500 })])
    const pairs = await mount(h(TimelineChart, propsOf(two, { granularity: 'turn' })))
    await hover(headAt(pairs.container, 0, 'bar'))
    assert.equal(tipText(pairs.container)[0], kit.t('tip.turn', { t: 0, n: 2 }))
    await pairs.unmount()
  })

  test('a scrolled-away mast loses its tip when the virtualization window drops it', async () => {
    const reqs = Array.from({ length: 300 }, (_, i) => req(i + 1, { turn: 1, step: i, total: 100 }))
    const events: ContextEventRecord[] = [{ seq: 6, time: 1, kind: 'compaction' }]
    const m = await mount(h(TimelineChart, propsOf(reqs, { events })))
    const scroll = query<LayoutEl>(m.container, '.lc-chart-scroll')
    assertElementCount(m.container, '.lc-ms', 0, 'the event sits before the initial window')

    await scrollTo(scroll, 0)
    await settle(20)
    assertElementCount(m.container, '.lc-ms', 1)
    const head = headAt(m.container, 5, 'boundary')
    await hover(head)
    assertElementCount(m.container, '.lc-chart-tip', 1)

    await scrollTo(scroll, 1600)
    await settle(20)
    assertElementCount(m.container, '.lc-ms', 0)
    assertElementCount(m.container, '.lc-chart-tip', 0)
    await scrollEvent(scroll)
    await m.unmount()
  })
})

function group(over: Partial<MilestoneGroup> = {}): MilestoneGroup {
  return {
    key: 'b:1',
    targetIdx: 1,
    targetSeq: 2,
    targetTurn: 1,
    anchor: 'boundary',
    leadKind: 'compaction',
    entries: [
      {
        kind: 'compaction',
        events: [
          { seq: 2, time: 1, kind: 'compaction' },
          { seq: 2, time: 2, kind: 'compaction' },
          { seq: 2, time: 3, kind: 'compaction' },
        ],
      },
      { kind: 'skill', events: [{ seq: 2, time: 4, kind: 'inject', sub: 'skill' }] },
    ],
    ...over,
  }
}

function item(over: Partial<MilestoneBandItem> = {}): MilestoneBandItem {
  return { key: 'b:1', x: 15, maxIcons: 1, group: group(), ...over }
}

describe('TimelineMilestoneBand', () => {
  test('renders a mast per group with capped icons, count badge, state classes, and aria labels', async () => {
    const items = [item(), item({ key: 'm:1', x: 23, maxIcons: 3, group: group({ key: 'm:1', anchor: 'bar', leadKind: 'longest', entries: [{ kind: 'longest', value: 20 }] }) })]
    const labels = new Map(items.map(it => [it.key, `label-${it.key}`]))
    const m = await mount(
      h(TimelineMilestoneBand, {
        items,
        activeKey: 'b:1',
        selectedSeq: 2,
        activeTurn: 1,
        bandLabel: 'Milestones',
        labelOf: it => labels.get(it.key) ?? '',
        onHoverItem: () => {},
        onLeaveItem: () => {},
        onPickItem: () => {},
      }),
    )
    const root = query(m.container, '.lc-milestones')
    assert.equal(root.getAttribute('aria-label'), 'Milestones')
    const masts = queryAll(m.container, '.lc-ms')
    assert.equal(masts.length, 2)
    assertTextIncludesAll(masts[0].className, ['lc-ms-active', 'lc-ms-selected', 'lc-ms-in-turn'], 'the active mast carries every state class')
    assert.equal(masts[0].style.left, '15px')
    assert.equal(masts[0].getAttribute('data-anchor'), 'boundary')
    assert.equal(masts[0].getAttribute('data-target-idx'), '1')
    assert.equal(masts[0].getAttribute('data-target-seq'), '2')
    const heads = queryAll(m.container, '.lc-ms-head')
    assert.equal(heads[0].getAttribute('aria-label'), 'label-b:1')
    assert.equal(heads[0].getAttribute('aria-pressed'), 'true')
    assertElementCount(masts[0], '.lc-ms-flag', 1, 'maxIcons caps the visible chips')
    const compactionFlag = query(masts[0], '.lc-ms-flag[data-kind="compaction"]')
    assertElementText(compactionFlag, '.lc-ms-count', '3')
    assertElementCount(masts[1], '.lc-ms-flag', 1)
    assert.equal(masts[1].getAttribute('data-anchor'), 'bar')
    assertElementCount(masts[1], '.lc-ms-count', 0)
    assert.equal(queryAll(masts[1], '.lc-ms-flag')[0].getAttribute('data-kind'), 'longest')
    assert.ok(query(masts[1], '.lc-ms-flag svg') instanceof SVGElement)
    assertElementExists(masts[0], '.lc-ms-pole')
    assertElementExists(masts[0], '.lc-ms-foot')
    await m.unmount()
  })

  test('hover, focus, click, keyboard, and leave all drive the callbacks', async () => {
    const hovered: string[] = []
    const left: string[] = []
    const picked: string[] = []
    const it = item()
    const m = await mount(
      h(TimelineMilestoneBand, {
        items: [it],
        activeKey: null,
        selectedSeq: null,
        activeTurn: 2,
        bandLabel: 'Milestones',
        labelOf: () => 'label',
        onHoverItem: x => {
          hovered.push(x.key)
        },
        onLeaveItem: () => {
          left.push('leave')
        },
        onPickItem: x => {
          picked.push(x.key)
        },
      }),
    )
    const head = query(m.container, '.lc-ms-head')
    const mast = query(m.container, '.lc-ms')
    assert.ok(!mast.className.includes('lc-ms-active'))
    assert.ok(!mast.className.includes('lc-ms-selected'))
    assert.ok(!mast.className.includes('lc-ms-in-turn'), 'a different active turn does not light this mast')
    assert.equal(head.getAttribute('aria-pressed'), 'false')

    await hover(head)
    await focus(head)
    await unhover(head)
    await blur(head)
    assert.deepEqual(hovered, ['b:1', 'b:1'])
    assert.deepEqual(left, ['leave', 'leave'])

    await click(head)
    await keydown('Enter', head)
    await keydown(' ', head)
    await keydown('a', head)
    assert.deepEqual(picked, ['b:1', 'b:1', 'b:1'], 'Enter and Space pick; other keys pass through')
    await m.unmount()
  })

  test('a null active turn and an empty item list render quietly', async () => {
    const empty = await mount(
      h(TimelineMilestoneBand, {
        items: [],
        activeKey: null,
        selectedSeq: null,
        activeTurn: null,
        bandLabel: 'Milestones',
        labelOf: () => '',
        onHoverItem: () => {},
        onLeaveItem: () => {},
        onPickItem: () => {},
      }),
    )
    assertElementCount(empty.container, '.lc-ms', 0)
    await empty.unmount()

    const m = await mount(
      h(TimelineMilestoneBand, {
        items: [item({ maxIcons: 3 })],
        activeKey: null,
        selectedSeq: null,
        activeTurn: null,
        bandLabel: 'Milestones',
        labelOf: () => '',
        onHoverItem: () => {},
        onLeaveItem: () => {},
        onPickItem: () => {},
      }),
    )
    assert.ok(!query(m.container, '.lc-ms').className.includes('lc-ms-in-turn'))
    assertElementCount(m.container, '.lc-ms-flag', 2)
    assertElementCount(m.container, '.lc-ms-flag[data-kind="skill"] .lc-ms-count', 0, 'a single-item flag carries no badge')
    assertElementCount(m.container, '.lc-ms-flag[data-kind="compaction"] .lc-ms-count', 1)
    await m.unmount()
  })

  test('the head consumes pointer, focus, and key events before the chart beneath sees them', async () => {
    const calls: string[] = []
    const it = item()
    const Shell = (): ReactElement =>
      h(
        'div',
        {
          onClick: () => {
            calls.push('click')
          },
          onMouseMove: () => {
            calls.push('move')
          },
          onFocus: () => {
            calls.push('focus')
          },
          onBlur: () => {
            calls.push('blur')
          },
          onKeyDown: () => {
            calls.push('key')
          },
        },
        h(TimelineMilestoneBand, {
          items: [it],
          activeKey: null,
          selectedSeq: null,
          activeTurn: null,
          bandLabel: 'Milestones',
          labelOf: () => 'label',
          onHoverItem: () => {
            calls.push('hover')
          },
          onLeaveItem: () => {
            calls.push('leave')
          },
          onPickItem: () => {
            calls.push('pick')
          },
        }),
      )
    const m = await mount(h(Shell))
    const head = query(m.container, '.lc-ms-head')
    await click(head)
    await act(async () => {
      head.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
    })
    await focus(head)
    await keydown('a', head)
    await blur(head)
    assert.ok(calls.includes('pick'))
    assert.ok(!calls.some(call => ['click', 'move', 'focus', 'blur', 'key'].includes(call)), calls.join(','))
    await m.unmount()
  })
})
