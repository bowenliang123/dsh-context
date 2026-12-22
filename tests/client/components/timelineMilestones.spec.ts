// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import {
  bandItemsOf,
  eventTargetIndex,
  fitBandItemsOf,
  isMetricEntry,
  metricPeaksOf,
  milestoneEntryCount,
  milestoneJumpSeq,
  milestoneItemCount,
  milestoneKindOf,
  milestonesOf,
  type MilestoneEventEntry,
  type MilestoneGroup,
} from '../../../src/client/components/timelineMilestones'
import { milestoneEntryRows, milestoneLabel, milestoneTipRows } from '../../../src/client/components/timelineMilestoneText'
import type { ContextEventRecord, RequestRecord } from '../../../src/shared/types'
import { makeKit } from '../helpers/kit'

function req(seq: number, over: Partial<RequestRecord> = {}): RequestRecord {
  return { time: seq, seq, turn: 1, step: seq, system: 100, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0, total: 100, ...over }
}

function ev(over: Partial<ContextEventRecord> & { kind: ContextEventRecord['kind'] }): ContextEventRecord {
  return { seq: 1, time: 1, ...over }
}

function group(over: Partial<MilestoneGroup> & { targetIdx: number; anchor: 'boundary' | 'bar' }): MilestoneGroup {
  return {
    key: (over.anchor === 'bar' ? 'm:' : 'b:') + String(over.targetIdx),
    targetSeq: over.targetIdx + 1,
    targetTurn: 1,
    leadKind: 'compaction',
    entries: [{ kind: 'compaction', events: [] }],
    ...over,
  }
}

describe('milestoneKindOf', () => {
  test('maps context changes, workflow milestones, agent spawns, skills, and agent messages; everything else is ignored', () => {
    assert.equal(milestoneKindOf(ev({ kind: 'compaction' })), 'compaction')
    assert.equal(milestoneKindOf(ev({ kind: 'prune' })), 'prune')
    assert.equal(milestoneKindOf(ev({ kind: 'model' })), 'model')
    assert.equal(milestoneKindOf(ev({ kind: 'agent' })), 'spawn')
    assert.equal(milestoneKindOf(ev({ kind: 'goal-create', name: 'Ship' })), 'goal-create')
    assert.equal(milestoneKindOf(ev({ kind: 'goal-complete', name: 'Ship' })), 'goal-complete')
    assert.equal(milestoneKindOf(ev({ kind: 'todo-add', items: ['a'] })), 'todo-add')
    assert.equal(milestoneKindOf(ev({ kind: 'todo-done', items: ['a'] })), 'todo-done')
    assert.equal(milestoneKindOf(ev({ kind: 'ask', items: ['q'] })), 'ask')
    assert.equal(milestoneKindOf(ev({ kind: 'team-task-create', name: 't' })), 'team-task-create')
    assert.equal(milestoneKindOf(ev({ kind: 'team-task-complete', name: 't' })), 'team-task-complete')
    assert.equal(milestoneKindOf(ev({ kind: 'cua' })), 'cua')
    assert.equal(milestoneKindOf(ev({ kind: 'timeline-task-done' })), 'timeline-task-done')
    assert.equal(milestoneKindOf(ev({ kind: 'timeline-task-blocked' })), 'timeline-task-blocked')
    assert.equal(milestoneKindOf(ev({ kind: 'timeline-task-add' })), 'timeline-task-add')
    assert.equal(milestoneKindOf(ev({ kind: 'timeline-tree-create' })), 'timeline-tree-create')
    assert.equal(milestoneKindOf(ev({ kind: 'inject', sub: 'skill' })), 'skill')
    assert.equal(milestoneKindOf(ev({ kind: 'inject', agent: 'reviewer' })), 'agent')
    assert.equal(milestoneKindOf(ev({ kind: 'inject', name: 'subagent-settled' })), 'agent')
    assert.equal(milestoneKindOf(ev({ kind: 'inject', name: 'hook' })), null)
    assert.equal(milestoneKindOf(ev({ kind: 'inject', agent: '' })), null)
    assert.equal(milestoneKindOf(ev({ kind: 'inject' })), null)
    assert.equal(milestoneKindOf(ev({ kind: 'mode' })), null)
  })
})

describe('eventTargetIndex', () => {
  const requests = [req(10, { turn: 1 }), req(20, { turn: 1 }), req(30, { turn: 2 })]

  test('steps land on the first request logged after the event', () => {
    assert.equal(eventTargetIndex(requests, ev({ seq: 21, kind: 'compaction' }), 'step'), 2)
    assert.equal(eventTargetIndex(requests, ev({ seq: 5, kind: 'compaction' }), 'step'), 0)
    assert.equal(eventTargetIndex(requests, ev({ seq: 99, kind: 'compaction' }), 'step'), -1)
  })

  test('turns land on their aggregate bar, falling back to the seq boundary when the turn is absent', () => {
    assert.equal(eventTargetIndex(requests, ev({ seq: 25, turn: 2, kind: 'compaction' }), 'turn'), 2)
    assert.equal(eventTargetIndex(requests, ev({ seq: 25, turn: 9, kind: 'compaction' }), 'turn'), 2)
    assert.equal(eventTargetIndex(requests, ev({ seq: 25, kind: 'compaction' }), 'turn'), 2)
    assert.equal(eventTargetIndex([req(10, { turn: undefined })], ev({ seq: 5, turn: 0, kind: 'compaction' }), 'turn'), 0)
    assert.equal(eventTargetIndex(requests, ev({ seq: 40, kind: 'compaction' }), 'turn'), -1)
  })
})

describe('metricPeaksOf', () => {
  test('finds the largest positive step duration and total growth, skipping the first step', () => {
    const requests = [req(1, { total: 100, activeMs: 10 }), req(2, { total: 400, activeMs: 30 }), req(3, { total: 350 }), req(4, { total: 500, activeMs: 20 })]
    assert.deepEqual(metricPeaksOf(requests), { longest: { idx: 1, value: 30 }, growth: { idx: 1, value: 300 } })
  })

  test('ties keep the earliest step, while absent durations and non-positive growth stay null', () => {
    const tied = [req(1, { total: 100, activeMs: 30 }), req(2, { total: 200, activeMs: 30 }), req(3, { total: 300, activeMs: 30 })]
    assert.deepEqual(metricPeaksOf(tied), { longest: { idx: 0, value: 30 }, growth: { idx: 1, value: 100 } })
    assert.deepEqual(metricPeaksOf([req(1), req(2, { total: 50 })]), { longest: null, growth: null })
    assert.deepEqual(metricPeaksOf([req(1, { activeMs: 0, total: 0 })]), { longest: null, growth: null })
    assert.deepEqual(metricPeaksOf([]), { longest: null, growth: null })
  })
})

describe('milestonesOf', () => {
  test('groups same-kind events at one boundary, keeps distinct kinds, and adds both metric peaks', () => {
    const requests = [req(1, { turn: 1, total: 100, activeMs: 5 }), req(2, { turn: 1, total: 200, activeMs: 20 }), req(3, { turn: 2, total: 150 }), req(4, { turn: 2, total: 300, activeMs: 10 })]
    const events = [
      ev({ seq: 2, kind: 'compaction', tokens: 10 }),
      ev({ seq: 2, kind: 'prune', tokens: 5 }),
      ev({ seq: 3, kind: 'inject', sub: 'skill', name: 'review', agent: 'ignored' }),
      ev({ seq: 3, kind: 'inject' }),
      ev({ seq: 3, kind: 'mode' }),
      ev({ seq: 4, kind: 'model', from: 'a', to: 'b' }),
      ev({ seq: 4, kind: 'agent', name: 'explorer' }),
      ev({ seq: 99, kind: 'compaction' }),
    ]
    const groups = milestonesOf(requests, events, 'step')
    assert.deepEqual(
      groups.map(g => [g.key, g.anchor, g.entries.map(e => e.kind)]),
      [
        ['b:1', 'boundary', ['compaction', 'prune']],
        ['m:1', 'bar', ['longest']],
        ['b:2', 'boundary', ['skill']],
        ['b:3', 'boundary', ['spawn', 'model']],
        ['m:3', 'bar', ['growth']],
      ],
    )
    assert.equal(groups[0].leadKind, 'compaction')
    assert.equal(groups[0].targetTurn, 1)
    assert.equal(groups[3].leadKind, 'spawn')
    assert.equal(groups[3].targetSeq, 4)
    const compaction = groups[0].entries[0]
    assert.ok(!isMetricEntry(compaction))
    assert.equal(compaction.events.length, 1)
    assert.equal(isMetricEntry(groups[1].entries[0]), true)
  })

  test('turn granularity collapses events onto their turn bar and preserves the first lead kind', () => {
    const requests = [req(2, { turn: 1, stepCount: 2 }), req(3, { turn: 2 })]
    const groups = milestonesOf(requests, [ev({ seq: 2, turn: 1, kind: 'prune' }), ev({ seq: 3, turn: 2, kind: 'agent', name: 'worker' })], 'turn')
    assert.deepEqual(
      groups.map(g => [g.targetIdx, g.leadKind]),
      [
        [0, 'prune'],
        [1, 'spawn'],
      ],
    )
  })

  test('an empty history has no milestones', () => {
    assert.deepEqual(milestonesOf([], [ev({ kind: 'compaction' })], 'step'), [])
  })

  test('workflow milestones share a step in priority order', () => {
    const groups = milestonesOf(
      [req(10), req(20)],
      [
        ev({ seq: 5, kind: 'todo-add', count: 2, items: ['a', 'b'] }),
        ev({ seq: 5, kind: 'goal-create', name: 'Ship' }),
        ev({ seq: 15, kind: 'ask', count: 1, items: ['q'] }),
        ev({ seq: 15, kind: 'team-task-complete', name: 'Build' }),
      ],
      'step',
    )
    assert.deepEqual(
      groups.map(g => [g.targetIdx, g.entries.map(entry => entry.kind)]),
      [
        [0, ['goal-create', 'todo-add']],
        [1, ['team-task-complete', 'ask']],
      ],
    )
    assert.equal(groups[0].leadKind, 'goal-create')
    assert.equal(milestoneEntryCount(groups[0].entries[0]), 1)
    assert.equal(milestoneEntryCount(groups[0].entries[1]), 2)
    assert.equal(groups[1].leadKind, 'team-task-complete')
    assert.equal(milestoneEntryCount(groups[1].entries[1]), 1)
  })

  test('a flag badge counts the records items, weighted for multi-item kinds', () => {
    const groups = milestonesOf(
      [req(3), req(4), req(5), req(6)],
      [
        ev({ seq: 3, kind: 'todo-add', count: 4 }),
        ev({ seq: 4, kind: 'todo-done', items: ['a', 'b'] }),
        ev({ seq: 5, kind: 'ask', count: 2, items: ['q1', 'q2'] }),
        ev({ seq: 6, kind: 'compaction', count: 9 }),
      ],
      'step',
    )
    assert.deepEqual(
      groups.map(g => milestoneEntryCount(g.entries[0])),
      [4, 2, 2, 1],
    )
    assert.equal(milestoneEntryCount({ kind: 'longest', value: 5 }), 1)
    assert.equal(milestoneItemCount({ seq: 1, time: 1, kind: 'todo-add' }), 1)
    assert.equal(milestoneItemCount({ seq: 1, time: 1, kind: 'ask', items: ['q'] }), 1)
  })

  test('a request without a turn keeps a null target turn and repeated kinds share one entry', () => {
    const groups = milestonesOf([req(1, { turn: undefined }), req(2, { turn: undefined })], [ev({ seq: 2, kind: 'compaction' }), ev({ seq: 2, kind: 'compaction' })], 'step')
    assert.equal(groups[0].targetTurn, null)
    const entry = groups[0].entries[0]
    assert.ok(!isMetricEntry(entry))
    assert.equal(entry.events.length, 2)
  })
})

describe('cua milestone', () => {
  test('a cua flag leads the metric peaks on its boundary', () => {
    const groups = milestonesOf([req(1, { total: 100 }), req(2, { total: 300, activeMs: 5 })], [ev({ seq: 2, kind: 'cua' })], 'step')
    const items = bandItemsOf(groups, { shownFrom: 0, shownTo: 1, leftPad: 0 })
    assert.equal(items.length, 1)
    assert.equal(items[0].group.leadKind, 'cua')
    assert.deepEqual(
      items[0].group.entries.map(entry => entry.kind),
      ['cua', 'longest', 'growth'],
    )
  })

  test('cua entry rows use the localized label and event count', () => {
    const kit = makeKit()
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'cua', events: [{ seq: 1, time: 1, kind: 'cua' }] }), [kit.t('timeline.ms.cua')])
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', {
        kind: 'cua',
        events: [
          { seq: 1, time: 1, kind: 'cua' },
          { seq: 2, time: 2, kind: 'cua' },
        ],
      }),
      [`${kit.t('timeline.ms.cua')} · ×2`],
    )
  })
})

describe('milestoneJumpSeq', () => {
  test('prefers an event seq over the aggregate target seq', () => {
    const metric = group({ targetIdx: 3, anchor: 'bar', leadKind: 'longest', entries: [{ kind: 'longest', value: 10 }] })
    assert.equal(milestoneJumpSeq(metric), 4)
    const events = group({ targetIdx: 1, anchor: 'boundary', targetSeq: 30, entries: [{ kind: 'compaction', events: [ev({ seq: 15, kind: 'compaction' })] }] })
    assert.equal(milestoneJumpSeq(events), 15)
  })
})

describe('bandItemsOf', () => {
  test('positions boundary and bar anchors, clamps the first edge, filters the window, and packs icons by spacing', () => {
    const groups = [
      group({ targetIdx: 0, anchor: 'boundary' }),
      group({ targetIdx: 2, anchor: 'bar' }),
      group({ targetIdx: 3, anchor: 'bar' }),
      group({ targetIdx: 5, anchor: 'boundary' }),
      group({ targetIdx: 9, anchor: 'bar' }),
    ]
    const items = bandItemsOf(groups, { shownFrom: 0, shownTo: 3, leftPad: 0 })
    assert.deepEqual(
      items.map(i => [i.group.targetIdx, i.x, i.maxIcons]),
      [
        [0, -1, 3],
        [2, 39, 1],
        [3, 55, 1],
      ],
    )
    assert.equal(items[0].align, 'start')
    assert.equal(items[1].align, undefined)
    const isolated = bandItemsOf([group({ targetIdx: 9, anchor: 'bar' })], { shownFrom: 0, shownTo: 10, leftPad: 0 })
    assert.equal(isolated[0].x, 151)
    assert.equal(isolated[0].maxIcons, 3)
  })

  test('a virtualized left pad keeps global positions while the window shrinks', () => {
    const items = bandItemsOf([group({ targetIdx: 2, anchor: 'boundary' }), group({ targetIdx: 3, anchor: 'bar' })], { shownFrom: 2, shownTo: 3, leftPad: 30 })
    assert.deepEqual(
      items.map(i => [i.group.targetIdx, i.x, i.maxIcons]),
      [
        [2, 31, 1],
        [3, 55, 1],
      ],
    )
  })

  test('merges a boundary event and a bar metric on the same step into one mast', () => {
    const items = bandItemsOf([group({ targetIdx: 1, anchor: 'boundary' }), group({ targetIdx: 1, anchor: 'bar', leadKind: 'longest', entries: [{ kind: 'longest', value: 10 }] })], {
      shownFrom: 0,
      shownTo: 2,
      leftPad: 0,
    })
    assert.equal(items.length, 1)
    const merged = items[0].group
    assert.equal(items[0].x, 15)
    assert.equal(merged.anchor, 'boundary')
    assert.deepEqual(
      merged.entries.map(entry => entry.kind),
      ['compaction', 'longest'],
    )
    assert.equal(merged.members?.length, 2)
  })

  test('packs adjacent steps whose heads would overlap', () => {
    const items = bandItemsOf([group({ targetIdx: 0, anchor: 'bar', leadKind: 'longest', entries: [{ kind: 'longest', value: 10 }] }), group({ targetIdx: 1, anchor: 'boundary' })], {
      shownFrom: 0,
      shownTo: 2,
      leftPad: 0,
    })
    assert.equal(items.length, 1)
    assert.equal(items[0].x, 15)
    assert.equal(items[0].group.targetIdx, 1)
    assert.deepEqual(
      items[0].group.entries.map(entry => entry.kind),
      ['compaction', 'longest'],
    )
  })

  test('packs a leading bar metric with a later boundary event', () => {
    const items = bandItemsOf(
      [
        group({ targetIdx: 0, anchor: 'bar', leadKind: 'growth', entries: [{ kind: 'growth', value: 10 }] }),
        group({ targetIdx: 1, anchor: 'boundary', leadKind: 'model', entries: [{ kind: 'model', events: [ev({ kind: 'model' })] }] }),
      ],
      { shownFrom: 0, shownTo: 2, leftPad: 0 },
    )
    assert.equal(items.length, 1)
    assert.equal(items[0].x, 7)
    assert.equal(items[0].align, 'start')
    assert.equal(items[0].group.targetIdx, 0)
    assert.deepEqual(
      items[0].group.entries.map(entry => entry.kind),
      ['growth', 'model'],
    )
  })
})

describe('fitBandItemsOf', () => {
  test('maps fractions to pixels, clamps the edge, and returns nothing before the pane is measured', () => {
    assert.deepEqual(fitBandItemsOf([group({ targetIdx: 0, anchor: 'boundary' })], 0, 10), [])
    const items = fitBandItemsOf(
      [
        group({ targetIdx: 10, anchor: 'bar', leadKind: 'longest', entries: [{ kind: 'longest', value: 1 }] }),
        group({ targetIdx: 0, anchor: 'boundary' }),
        group({ targetIdx: 5, anchor: 'bar', leadKind: 'growth', entries: [{ kind: 'growth', value: 1 }] }),
      ],
      100,
      10,
    )
    assert.deepEqual(
      items.map(i => [i.group.targetIdx, i.x, i.maxIcons]),
      [
        [0, 0, 3],
        [5, 50, 3],
        [10, 100, 3],
      ],
    )
    assert.deepEqual(
      items.map(i => i.align),
      ['start', undefined, 'end'],
    )
  })

  test('clusters nearby groups, merges repeated kinds, and keeps the highest-priority representative', () => {
    const items = fitBandItemsOf(
      [
        group({ targetIdx: 2, anchor: 'boundary', leadKind: 'compaction', entries: [{ kind: 'compaction', events: [ev({ kind: 'compaction', tokens: 10 })] }] }),
        group({ targetIdx: 3, anchor: 'boundary', leadKind: 'prune', entries: [{ kind: 'prune', events: [ev({ kind: 'prune' })] }] }),
        group({ targetIdx: 5, anchor: 'boundary', leadKind: 'spawn', entries: [{ kind: 'spawn', events: [ev({ kind: 'agent', name: 'worker' })] }] }),
      ],
      100,
      10,
    )
    assert.equal(items.length, 2)
    const cluster = items[0].group
    assert.equal(items[0].x, 20)
    assert.equal(items[0].maxIcons, 1)
    assert.deepEqual(
      cluster.entries.map(entry => entry.kind),
      ['compaction', 'prune'],
    )
    assert.equal(cluster.leadKind, 'compaction')
    assert.equal(cluster.targetSeq, 3)
    assert.equal(cluster.anchor, 'boundary')
    assert.equal(cluster.members?.length, 2)
    assert.equal(items[1].group.targetIdx, 5)
    assert.equal(items[1].x, 45)
  })

  test('merges duplicate event rows, collapses duplicate metric rows, and carries the anchor shape', () => {
    const items = fitBandItemsOf(
      [
        group({
          targetIdx: 1,
          anchor: 'boundary',
          leadKind: 'skill',
          entries: [{ kind: 'skill', events: [ev({ kind: 'inject', sub: 'skill', name: 'a' }), ev({ kind: 'inject', sub: 'skill', name: 'b' })] }],
        }),
        group({ targetIdx: 1, anchor: 'boundary', leadKind: 'skill', entries: [{ kind: 'skill', events: [ev({ kind: 'inject', sub: 'skill', name: 'c' })] }] }),
        group({ targetIdx: 1, anchor: 'bar', leadKind: 'longest', entries: [{ kind: 'longest', value: 20 }] }),
      ],
      100,
      10,
    )
    assert.equal(items.length, 1)
    const cluster = items[0].group
    assert.deepEqual(
      cluster.entries.map(entry => entry.kind),
      ['longest', 'skill'],
    )
    assert.equal(cluster.leadKind, 'longest')
    assert.equal(cluster.targetIdx, 1)
    assert.equal(cluster.anchor, 'boundary')
    assert.ok(isMetricEntry(cluster.entries[0]))
    const skill = cluster.entries[1]
    assert.ok(!isMetricEntry(skill) && skill.events.length === 3)

    const metrics = fitBandItemsOf(
      [
        group({ targetIdx: 1, anchor: 'bar', leadKind: 'longest', entries: [{ kind: 'longest', value: 20 }] }),
        group({ targetIdx: 1, anchor: 'bar', leadKind: 'longest', entries: [{ kind: 'longest', value: 10 }] }),
      ],
      100,
      10,
    )
    assert.equal(metrics.length, 1)
    assert.equal(metrics[0].group.anchor, 'bar')
    assert.equal(metrics[0].group.entries.length, 1)
  })

  test('spaces two clusters for two icons and a lone cluster for three', () => {
    const pairs = fitBandItemsOf(
      [
        group({ targetIdx: 0, anchor: 'bar', leadKind: 'longest', entries: [{ kind: 'longest', value: 1 }] }),
        group({ targetIdx: 3, anchor: 'bar', leadKind: 'growth', entries: [{ kind: 'growth', value: 1 }] }),
      ],
      100,
      10,
    )
    assert.deepEqual(
      pairs.map(item => item.maxIcons),
      [2, 2],
    )
    const lone = fitBandItemsOf([group({ targetIdx: 3, anchor: 'bar', leadKind: 'growth', entries: [{ kind: 'growth', value: 1 }] })], 100, 10)
    assert.equal(lone[0].maxIcons, 3)
  })
})

const kit = makeKit()

function spawn(name: string, seq = 1): ContextEventRecord {
  return { seq, time: seq, kind: 'agent', form: 'spawn', name }
}

function labelReq(): RequestRecord {
  return { seq: 1, time: 1, turn: 1, step: 2, system: 10, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0, total: 100 }
}

function textGroup(entries: MilestoneEventEntry[]): MilestoneGroup {
  return { key: 'b:1', targetIdx: 1, targetSeq: 2, targetTurn: 1, anchor: 'boundary', leadKind: entries[0].kind, entries }
}

describe('milestone entry rows', () => {
  test('a multi-spawn row separates the count from the complete name list', () => {
    const entry: MilestoneEventEntry = { kind: 'spawn', events: ['fold-specialist', 'reviewer', 'explorer', 'worker', 'runner'].map((name, i) => spawn(name, i + 1)) }
    assert.deepEqual(milestoneEntryRows(kit, 'step', entry), ['Subagent created · ×5', 'fold-specialist, reviewer, explorer, worker, runner'])
  })

  test('a single spawn keeps its name on the label row', () => {
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'spawn', events: [spawn('explorer')] }), ['Subagent created · explorer'])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'spawn', events: [spawn('a'), spawn('b')] }), ['Subagent created · ×2', 'a, b'])
  })

  test('goal and team-task completion rows list every name after the count', () => {
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', {
        kind: 'goal-create',
        events: [
          { seq: 1, time: 1, kind: 'goal-create', name: 'Ship the redesign', count: 1 },
          { seq: 2, time: 2, kind: 'goal-create', name: 'Polish the docs', count: 1 },
        ],
      }),
      [`${kit.t('timeline.ms.goal-create')} · ×2`, 'Ship the redesign, Polish the docs'],
    )
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'team-task-complete', events: [{ seq: 1, time: 1, kind: 'team-task-complete', name: 'Build the parser', count: 1 }] }), [
      `${kit.t('timeline.ms.team-task-complete')} · Build the parser`,
    ])
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', {
        kind: 'goal-create',
        events: [
          { seq: 1, time: 1, kind: 'goal-create', count: 1 },
          { seq: 2, time: 2, kind: 'goal-create', count: 1 },
        ],
      }),
      [`${kit.t('timeline.ms.goal-create')} · ×2`],
    )
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'goal-complete', events: [{ seq: 1, time: 1, kind: 'goal-complete', count: 1 }] }), [kit.t('timeline.ms.goal-complete')])
  })

  test('todo-add and team-task-create rows show only their counts', () => {
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'todo-add', events: [{ seq: 1, time: 1, kind: 'todo-add', count: 3 }] }), [`${kit.t('timeline.ms.todo-add')} · ×3`])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'todo-add', events: [{ seq: 1, time: 1, kind: 'todo-add', count: 1 }] }), [kit.t('timeline.ms.todo-add')])
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', {
        kind: 'todo-add',
        events: [
          { seq: 1, time: 1, kind: 'todo-add', count: 1 },
          { seq: 2, time: 2, kind: 'todo-add', count: 1 },
        ],
      }),
      [`${kit.t('timeline.ms.todo-add')} · ×2`],
    )
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'todo-add', events: [{ seq: 1, time: 1, kind: 'todo-add' }] }), [kit.t('timeline.ms.todo-add')])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'team-task-create', events: [{ seq: 1, time: 1, kind: 'team-task-create', count: 1 }] }), [kit.t('timeline.ms.team-task-create')])
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', {
        kind: 'team-task-create',
        events: [
          { seq: 1, time: 1, kind: 'team-task-create', count: 1 },
          { seq: 2, time: 2, kind: 'team-task-create', count: 1 },
        ],
      }),
      [`${kit.t('timeline.ms.team-task-create')} · ×2`],
    )
  })

  test('todo-done and ask rows sum their counts and mark names beyond the stored list', () => {
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'todo-done', events: [{ seq: 1, time: 1, kind: 'todo-done', items: ['a'] }] }), [`${kit.t('timeline.ms.todo-done')} · a`])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'todo-done', events: [{ seq: 1, time: 1, kind: 'todo-done', count: 1, items: [], name: 'only' }] }), [
      `${kit.t('timeline.ms.todo-done')} · only`,
    ])
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', {
        kind: 'todo-done',
        events: [
          { seq: 1, time: 1, kind: 'todo-done', count: 1, items: ['a'], name: 'a' },
          { seq: 2, time: 2, kind: 'todo-done', count: 1, items: ['b'], name: 'b' },
        ],
      }),
      [`${kit.t('timeline.ms.todo-done')} · ×2`, 'a, b'],
    )
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'todo-done', events: [{ seq: 1, time: 1, kind: 'todo-done', count: 2, items: [] }] }), [`${kit.t('timeline.ms.todo-done')} · ×2`, '+2'])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'todo-done', events: [{ seq: 1, time: 1, kind: 'todo-done', count: 5, items: ['a', 'b', 'c'], name: 'a' }] }), [
      `${kit.t('timeline.ms.todo-done')} · ×5`,
      'a, b, c +2',
    ])
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', {
        kind: 'todo-done',
        events: [
          { seq: 1, time: 1, kind: 'todo-done', count: 1, items: ['a'], name: 'a' },
          { seq: 2, time: 2, kind: 'todo-done', count: 1, items: ['a'], name: 'a' },
        ],
      }),
      [`${kit.t('timeline.ms.todo-done')} · ×2`, 'a +1'],
    )
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'ask', events: [{ seq: 1, time: 1, kind: 'ask' }] }), [kit.t('timeline.ms.ask')])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'ask', events: [{ seq: 1, time: 1, kind: 'ask', count: 1 }] }), [kit.t('timeline.ms.ask')])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'ask', events: [{ seq: 1, time: 1, kind: 'ask', count: 2, items: ['Which one?', 'And when?'], name: 'Which one?' }] }), [
      `${kit.t('timeline.ms.ask')} · ×2`,
      'Which one?, And when?',
    ])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'ask', events: [{ seq: 1, time: 1, kind: 'ask', count: 1, items: ['Why?'], name: 'Why?' }] }), [`${kit.t('timeline.ms.ask')} · Why?`])
  })

  test('timeline task-tree kinds group on boundaries with priority order and item counts', () => {
    const requests = [req(10), req(20)]
    const groups = milestonesOf(
      requests,
      [
        ev({ seq: 5, kind: 'timeline-task-add', count: 2, items: ['a', 'b'] }),
        ev({ seq: 6, kind: 'timeline-task-done', count: 1, items: ['c'] }),
        ev({ seq: 6, kind: 'timeline-task-blocked', count: 1, items: ['d'] }),
        ev({ seq: 15, kind: 'timeline-tree-create', name: 'Plan A' }),
        ev({ seq: 5, kind: 'timeline-task-add', count: 1, items: ['c'] }),
      ],
      'step',
    )
    assert.equal(groups.length, 2)
    assert.deepEqual(
      groups.map(g => [g.targetIdx, g.anchor, g.leadKind]),
      [
        [0, 'boundary', 'timeline-task-blocked'],
        [1, 'boundary', 'timeline-tree-create'],
      ],
    )
    assert.deepEqual(
      groups[0].entries.map(entry => entry.kind),
      ['timeline-task-blocked', 'timeline-task-done', 'timeline-task-add'],
    )
    assert.equal(milestoneEntryCount(groups[0].entries[2]), 3)
    assert.equal(milestoneItemCount(ev({ kind: 'timeline-task-done' })), 1)
    assert.equal(milestoneItemCount(ev({ kind: 'timeline-tree-create', count: 9 })), 1)
    assert.equal(milestoneJumpSeq(groups[0]), 6)
  })

  test('timeline-tree-create rows follow the goal naming layout', () => {
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'timeline-tree-create', events: [{ seq: 1, time: 1, kind: 'timeline-tree-create', name: 'Release plan' }] }), [
      'Task tree created · Release plan',
    ])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'timeline-tree-create', events: [{ seq: 1, time: 1, kind: 'timeline-tree-create' }] }), ['Task tree created'])
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', {
        kind: 'timeline-tree-create',
        events: [
          { seq: 1, time: 1, kind: 'timeline-tree-create', name: 'Plan A' },
          { seq: 2, time: 2, kind: 'timeline-tree-create', name: 'Plan B' },
        ],
      }),
      ['Task tree created · ×2', 'Plan A, Plan B'],
    )
  })

  test('timeline-task-add rows show single names, fallbacks and summed item lists', () => {
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'timeline-task-add', events: [{ seq: 1, time: 1, kind: 'timeline-task-add', count: 1, items: ['Ship parser'] }] }), [
      'Task added · Ship parser',
    ])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'timeline-task-add', events: [{ seq: 1, time: 1, kind: 'timeline-task-add', count: 1 }] }), ['Task added'])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'timeline-task-add', events: [{ seq: 1, time: 1, kind: 'timeline-task-add' }] }), ['Task added'])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'timeline-task-add', events: [{ seq: 1, time: 1, kind: 'timeline-task-add', count: 1, name: 'fallback' }] }), ['Task added · fallback'])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'timeline-task-add', events: [{ seq: 1, time: 1, kind: 'timeline-task-add', items: ['a', 'b'] }] }), ['Task added · ×2', 'a, b'])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'timeline-task-add', events: [{ seq: 1, time: 1, kind: 'timeline-task-add', count: 3 }] }), ['Task added · ×3'])
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', {
        kind: 'timeline-task-add',
        events: [
          { seq: 1, time: 1, kind: 'timeline-task-add', count: 1, items: ['a'] },
          { seq: 2, time: 2, kind: 'timeline-task-add', count: 2, items: ['b', 'a'] },
        ],
      }),
      ['Task added · ×3', 'a, b, a'],
    )
  })

  test('timeline-task-done rows span first valid from to last valid to and keep duplicate titles', () => {
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', { kind: 'timeline-task-done', events: [{ seq: 1, time: 1, kind: 'timeline-task-done', count: 1, items: ['Ship'], progressFrom: 0.25, progressTo: 0.75 }] }),
      ['Task done · 25% → 75% · Ship'],
    )
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', {
        kind: 'timeline-task-done',
        events: [
          { seq: 1, time: 1, kind: 'timeline-task-done', count: 1, items: ['X'], progressTo: 0.4 },
          { seq: 2, time: 2, kind: 'timeline-task-done', count: 1, items: ['X'], progressFrom: 0.2, progressTo: 0.6 },
          { seq: 3, time: 3, kind: 'timeline-task-done', count: 1, items: ['Y'], progressFrom: 0.9 },
        ],
      }),
      ['Task done · ×3 · 20% → 60%', 'X, X, Y'],
    )
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', {
        kind: 'timeline-task-done',
        events: [
          { seq: 1, time: 1, kind: 'timeline-task-done', count: 2, items: ['A', 'C'], progressFrom: 0.2, progressTo: 0.4 },
          { seq: 2, time: 2, kind: 'timeline-task-done', count: 1, items: ['B'], progressFrom: 0.4, progressTo: 0.6 },
        ],
      }),
      ['Task done · ×3 · 20% → 60%', 'A, C, B'],
    )
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'timeline-task-done', events: [{ seq: 1, time: 1, kind: 'timeline-task-done', count: 1, items: ['A'], progressFrom: 0.5 }] }), [
      'Task done · A',
    ])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'timeline-task-done', events: [{ seq: 1, time: 1, kind: 'timeline-task-done', count: 1, items: ['A'], progressTo: 0.5 }] }), [
      'Task done · A',
    ])
  })

  test('timeline-task-blocked rows append a single task reason when detail is non-empty', () => {
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', { kind: 'timeline-task-blocked', events: [{ seq: 1, time: 1, kind: 'timeline-task-blocked', count: 1, items: ['Fix login'], detail: 'Missing token' }] }),
      ['Task blocked · Fix login', 'Missing token'],
    )
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'timeline-task-blocked', events: [{ seq: 1, time: 1, kind: 'timeline-task-blocked', count: 1, items: ['Fix login'], detail: '' }] }), [
      'Task blocked · Fix login',
    ])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'timeline-task-blocked', events: [{ seq: 1, time: 1, kind: 'timeline-task-blocked', count: 1, name: 'Fix login' }] }), [
      'Task blocked · Fix login',
    ])
  })

  test('agent and skill lists keep their own name fields; empty names fall back to the count row', () => {
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', {
        kind: 'agent',
        events: [
          { seq: 1, time: 1, kind: 'inject', agent: 'standards-review' },
          { seq: 2, time: 2, kind: 'inject', agent: 'spec-review' },
        ],
      }),
      [`${kit.t('timeline.ms.agent')} · ×2`, 'standards-review, spec-review'],
    )
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', {
        kind: 'skill',
        events: [
          { seq: 1, time: 1, kind: 'inject', sub: 'skill', name: 'code-review' },
          { seq: 2, time: 2, kind: 'inject', sub: 'skill', name: 'tdd' },
        ],
      }),
      ['Skill · ×2', 'code-review, tdd'],
    )
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', {
        kind: 'spawn',
        events: [
          { seq: 1, time: 1, kind: 'agent', form: 'spawn' },
          { seq: 2, time: 2, kind: 'agent', form: 'spawn' },
        ],
      }),
      ['Subagent created · ×2'],
    )
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'skill', events: [{ seq: 1, time: 1, kind: 'inject' }] }), ['Skill'])
  })

  test('agent interactions name what happened: message, team message, settled, or reference', () => {
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'agent', events: [{ seq: 1, time: 1, kind: 'inject', name: 'agent-message', agent: 'explorer' }] }), [
      `${kit.t('timeline.ms.agentMessage')} · explorer`,
    ])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'agent', events: [{ seq: 1, time: 1, kind: 'inject', name: 'team-message', agent: 'worker' }] }), [
      `${kit.t('timeline.ms.agentTeam')} · worker`,
    ])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'agent', events: [{ seq: 1, time: 1, kind: 'inject', name: 'subagent-settled', agent: 'dataplane-specialist' }] }), [
      `${kit.t('timeline.ms.agentDone')} · dataplane-specialist`,
    ])
    assert.deepEqual(milestoneEntryRows(kit, 'step', { kind: 'agent', events: [{ seq: 1, time: 1, kind: 'inject', name: 'session-reference', agent: 'Alpha' }] }), [
      `${kit.t('timeline.ms.agentRef')} · Alpha`,
    ])
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', {
        kind: 'agent',
        events: [
          { seq: 1, time: 1, kind: 'inject', name: 'agent-message', agent: 'a' },
          { seq: 2, time: 2, kind: 'inject', name: 'team-message', agent: 'b' },
        ],
      }),
      [`${kit.t('timeline.ms.agent')} · ×2`, 'a, b'],
    )
    assert.deepEqual(
      milestoneEntryRows(kit, 'step', {
        kind: 'agent',
        events: [
          { seq: 1, time: 1, kind: 'inject', name: 'subagent-settled', agent: 'a' },
          { seq: 2, time: 2, kind: 'inject', name: 'subagent-settled', agent: 'b' },
        ],
      }),
      [`${kit.t('timeline.ms.agentDone')} · ×2`, 'a, b'],
    )
  })
})

describe('milestone tip rows', () => {
  test('the tip flattens entry rows between the step head and the hint', () => {
    const entries: MilestoneEventEntry[] = [
      { kind: 'spawn', events: ['a', 'b', 'c', 'd', 'e'].map((name, i) => spawn(name, i + 1)) },
      { kind: 'compaction', events: [{ seq: 6, time: 6, kind: 'compaction', count: 2, tokens: 120 }] },
    ]
    const rows = milestoneTipRows(kit, { granularity: 'step', stepsOf: () => 5 }, textGroup(entries), labelReq())
    assert.deepEqual(rows, [kit.t('tip.step', { t: 1, s: 2, n: 5 }), 'Subagent created · ×5', 'a, b, c, d, e', `Compacted · −${kit.fmt(120)}`, kit.t('timeline.ms.open')])
    assert.equal(milestoneLabel(kit, { granularity: 'step', stepsOf: () => 5 }, textGroup(entries), labelReq()), rows.join('. '))
  })

  test('a cluster across targets says so under the head', () => {
    const entries: MilestoneEventEntry[] = [{ kind: 'compaction', events: [{ seq: 6, time: 6, kind: 'compaction', count: 2, tokens: 120 }] }]
    const clustered = { ...textGroup(entries), targetIdx: 3, targetSeq: 4, members: [textGroup(entries), { ...textGroup(entries), targetIdx: 3, targetSeq: 4 }] }
    assert.deepEqual(milestoneTipRows(kit, { granularity: 'step', stepsOf: () => 5 }, clustered, labelReq()), [
      kit.t('tip.step', { t: 1, s: 2, n: 5 }),
      kit.t('timeline.ms.cluster'),
      `Compacted · −${kit.fmt(120)}`,
      kit.t('timeline.ms.open'),
    ])
  })

  test('a long merged name list is capped with a remainder', () => {
    const names = Array.from({ length: 26 }, (_, i) => `agent-${String(i)}`)
    const rows = milestoneEntryRows(kit, 'step', { kind: 'spawn', events: names.map((name, i) => spawn(name, i + 1)) })
    assert.equal(rows[0], 'Subagent created · ×26')
    assert.equal(rows[1], `${names.slice(0, 24).join(', ')} +2`)
  })
})
