// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h } from 'react'
import { describe, test } from 'vitest'
import { makeEventList, makeEventText } from '../../../src/client/components/events'
import { fmtTime } from '../../../src/client/format'
import { DICT_EN } from '../../../src/client/i18n'
import { type ContextEventRecord } from '../../../src/shared/types'
import {
  assertElementAttribute,
  assertElementCount,
  assertElementExists,
  assertElementMissing,
  assertElementText,
  assertTextIncludesAll,
  click,
  fireScroll,
  makeKit,
  mount,
  query,
  queryAll,
  settle,
  text,
} from '../helpers/kit'

describe('events', () => {
  const kit = makeKit()
  const { eventLabel, eventLabelParts, eventAt } = makeEventText(kit.t)
  const EventList = makeEventList(kit)

  function ev(over: Partial<ContextEventRecord> & { kind: ContextEventRecord['kind'] }): ContextEventRecord {
    return { seq: 1, time: 0, ...over }
  }

  describe('makeEventText.eventLabel', () => {
    test('compaction counts the replaced messages; prune, model switch, and mode labels resolve', () => {
      assert.equal(eventLabel(ev({ kind: 'compaction', count: 3 })), 'Context compacted (summary replaced 3 messages)')
      assert.equal(eventLabel(ev({ kind: 'compaction' })), 'Context compacted (summary replaced 0 messages)')
      assert.equal(eventLabel(ev({ kind: 'prune' })), 'Tool output pruned')
      assert.equal(eventLabel(ev({ kind: 'model', from: 'a', to: 'b' })), 'Model switched: a → b')
      assert.equal(eventLabel(ev({ kind: 'model', from: 'a' })), 'Model switched: a → ?')
      assert.equal(eventLabel(ev({ kind: 'model', to: 'b' })), 'Model switched: ? → b')
      assert.equal(eventLabel(ev({ kind: 'mode', name: 'plan.on' })), 'Plan mode on')
      assert.equal(eventLabel(ev({ kind: 'mode', name: 'plan.off' })), 'Plan mode off')
      assert.equal(eventLabel(ev({ kind: 'mode' })), 'ev.mode.?')
      assert.equal(eventLabel(ev({ kind: 'agent', name: 'explorer' })), 'Subagent created · explorer')
      assert.equal(eventLabel(ev({ kind: 'agent', name: 'explorer', detail: 'Spec review' })), 'Subagent created · explorer · Spec review')
      assert.equal(eventLabel(ev({ kind: 'agent' })), 'Subagent created')
    })

    test('workflow labels name the goal, task, or item count with its names', () => {
      assert.equal(eventLabel(ev({ kind: 'goal-create', name: 'Ship it' })), 'Goal created · Ship it')
      assert.equal(eventLabel(ev({ kind: 'goal-complete', name: 'Ship it' })), 'Goal completed · Ship it')
      assert.equal(eventLabel(ev({ kind: 'goal-create' })), 'Goal created')
      assert.equal(eventLabel(ev({ kind: 'team-task-create', name: 'Build' })), 'Team task created')
      assert.equal(eventLabel(ev({ kind: 'team-task-complete', name: 'Build' })), 'Team task done · Build')
      assert.equal(eventLabel(ev({ kind: 'todo-add', count: 2, items: ['a', 'b'] })), 'Todo added · ×2')
      assert.equal(eventLabel(ev({ kind: 'todo-done', count: 1, items: ['a'] })), 'Todo done · a')
      assert.equal(eventLabel(ev({ kind: 'todo-done', count: 1, items: [] })), 'Todo done +1')
      assert.equal(eventLabel(ev({ kind: 'todo-add', items: ['a', 'b'] })), 'Todo added')
      assert.equal(eventLabel(ev({ kind: 'todo-add', count: 3, items: ['a', 'b'] })), 'Todo added · ×3')
      assert.equal(eventLabel(ev({ kind: 'todo-add', count: 1, items: [] })), 'Todo added')
      assert.equal(eventLabel(ev({ kind: 'ask', count: 2, items: ['Why?', 'When?'] })), 'Asked user · ×2 · Why?, When?')
      assert.equal(eventLabel(ev({ kind: 'ask', count: 1, items: ['Why?'] })), 'Asked user · Why?')
      assert.equal(eventLabel(ev({ kind: 'ask', items: ['Why?'] })), 'Asked user · Why?')
      assert.equal(eventLabel(ev({ kind: 'ask', count: 2 })), 'Asked user · ×2 +2')
      assert.equal(eventLabel(ev({ kind: 'cua' })), 'Computer use')
      assert.equal(eventLabel(ev({ kind: 'timeline-tree-create', name: 'Plan X' })), 'Task tree created · Plan X')
      assert.equal(eventLabel(ev({ kind: 'timeline-tree-create' })), 'Task tree created')
      assert.equal(eventLabel(ev({ kind: 'timeline-task-done', count: 2, items: ['a', 'b'] })), 'Task done · ×2 · a, b')
      assert.equal(eventLabel(ev({ kind: 'timeline-task-add', count: 3 })), 'Task added · ×3 +3')
      assert.equal(eventLabel(ev({ kind: 'timeline-task-add', items: ['x'] })), 'Task added · x')
      assert.equal(eventLabel(ev({ kind: 'timeline-task-blocked' })), 'Task blocked')
    })

    test('inject labels: skill injects name the skill, plain injects label their form then append name and detail', () => {
      assert.equal(eventLabel(ev({ kind: 'inject', sub: 'skill', name: 'code-review' })), 'Skill Injection · code-review')
      assert.equal(eventLabel(ev({ kind: 'inject', sub: 'skill' })), 'Skill Injection · ?')
      assert.equal(eventLabel(ev({ kind: 'inject' })), 'Context Injection')
      assert.equal(eventLabel(ev({ kind: 'inject', form: 'notice' })), 'Notice')
      assert.equal(eventLabel(ev({ kind: 'inject', form: 'notice', name: 'hook' })), 'Notice · hook')
      assert.equal(eventLabel(ev({ kind: 'inject', detail: 'from the producer' })), 'Context Injection · from the producer')
      assert.equal(eventLabel(ev({ kind: 'inject', form: 'notice', name: 'hook', detail: 'd' })), 'Notice · hook · d')
      assert.equal(eventLabel(ev({ kind: 'inject', form: 'relay', name: 'agent-message', agent: 'reviewer' })), 'Agent Relay · agent-message · reviewer')
      assert.equal(eventLabel(ev({ kind: 'inject', form: 'context', name: 'team-message', agent: 'worker' })), 'Context Injection · team-message · worker')
      assert.equal(eventLabel(ev({ kind: 'inject', form: 'recall', name: 'session-reference', agent: 'Alpha +1' })), 'Recall · session-reference · Alpha +1')
      assert.equal(eventLabel(ev({ kind: 'inject', form: 'notice', name: 'subagent-settled', detail: 'summary', agent: 'explorer' })), 'Notice · subagent-settled · explorer')
      assert.equal(eventLabel(ev({ kind: 'inject', form: 'notice', name: 'subagent-settled', detail: 'summary' })), 'Notice · subagent-settled · summary')
      assert.equal(eventLabel(ev({ kind: 'inject', form: 'notice', name: 'hook', detail: 'd', agent: 'explorer' })), 'Notice · hook · explorer')
      assert.equal(eventLabel(ev({ kind: 'inject', form: 'context', name: 'hook', detail: 'd', agent: 'explorer' })), 'Context Injection · hook · d · explorer')
      assert.equal(eventLabel(ev({ kind: 'inject', form: 'notice', name: 'hook', agent: '' })), 'Notice · hook')
    })
  })

  describe('makeEventText.eventLabelParts', () => {
    test('an injection leads with its context form and trails its source name and account; other kinds are all tail', () => {
      assert.deepEqual(eventLabelParts(ev({ kind: 'inject', form: 'notice' })), { lead: 'Notice', tail: '' })
      assert.deepEqual(eventLabelParts(ev({ kind: 'inject', form: 'notice', name: 'hook', detail: 'd' })), { lead: 'Notice', tail: ' · hook · d' })
      assert.deepEqual(eventLabelParts(ev({ kind: 'inject', sub: 'skill', name: 'code-review' })), { lead: 'Skill Injection', tail: ' · code-review' })
      assert.deepEqual(eventLabelParts(ev({ kind: 'inject', form: 'notice', name: 'subagent-settled', detail: 'summary', agent: 'explorer' })), {
        lead: 'Notice',
        tail: ' · subagent-settled · explorer',
      })
      assert.deepEqual(eventLabelParts(ev({ kind: 'inject', form: 'relay', name: 'agent-message', agent: 'reviewer' })), { lead: 'Agent Relay', tail: ' · agent-message · reviewer' })
      assert.deepEqual(eventLabelParts(ev({ kind: 'compaction', count: 2 })), { lead: '', tail: 'Context compacted (summary replaced 2 messages)' })
      assert.deepEqual(eventLabelParts(ev({ kind: 'agent' })), { lead: 'Subagent created', tail: '' })
      assert.deepEqual(eventLabelParts(ev({ kind: 'agent', name: 'explorer', detail: 'Spec review' })), { lead: 'Subagent created', tail: ' · explorer · Spec review' })
      assert.deepEqual(eventLabelParts(ev({ kind: 'goal-create', name: 'Ship it' })), { lead: 'Goal created', tail: ' · Ship it' })
      assert.deepEqual(eventLabelParts(ev({ kind: 'team-task-complete', name: 'Build' })), { lead: 'Team task done', tail: ' · Build' })
      assert.deepEqual(eventLabelParts(ev({ kind: 'team-task-create', name: 'Build' })), { lead: 'Team task created', tail: '' })
      assert.deepEqual(eventLabelParts(ev({ kind: 'cua' })), { lead: 'Computer use', tail: '' })
      assert.deepEqual(eventLabelParts(ev({ kind: 'todo-add', count: 2, items: ['a', 'b'] })), { lead: 'Todo added', tail: ' · ×2' })
      assert.deepEqual(eventLabelParts(ev({ kind: 'ask', count: 1, items: ['Why?'] })), { lead: 'Asked user', tail: ' · Why?' })
      assert.deepEqual(eventLabelParts(ev({ kind: 'timeline-tree-create' })), { lead: 'Task tree created', tail: '' })
      assert.deepEqual(eventLabelParts(ev({ kind: 'timeline-tree-create', name: 'Plan X' })), { lead: 'Task tree created', tail: ' · Plan X' })
    })
  })

  describe('makeEventText.eventAt', () => {
    test('boundary events label the gap or their single point; a partial from-side and missing turn/step degrade', () => {
      assert.equal(eventAt(ev({ kind: 'compaction', turn: 2, step: 4, fromTurn: 2, fromStep: 3 })), 'T2 S3→4')
      assert.equal(eventAt(ev({ kind: 'prune', turn: 51, step: 1, fromTurn: 50, fromStep: 8 })), 'T50 S8 → T51 S1')
      assert.equal(eventAt(ev({ kind: 'compaction', turn: 2, step: 3 })), 'T2 S3')
      assert.equal(eventAt(ev({ kind: 'compaction', turn: 2, step: 3, fromTurn: 2 })), 'T2 S3')
      assert.equal(eventAt(ev({ kind: 'compaction' })), null)
      assert.equal(eventAt(ev({ kind: 'prune', turn: 1 })), null)
      assert.equal(eventAt(ev({ kind: 'inject', turn: 1, step: 2 })), 'T1 S2')
      assert.equal(eventAt(ev({ kind: 'agent', turn: 1, step: 2 })), 'T1 S2')
      assert.equal(eventAt(ev({ kind: 'agent' })), null)
      assert.equal(eventAt(ev({ kind: 'model' })), null)
    })
  })

  describe('EventList', () => {
    test('rows render newest first with icons, kinds, labels, positions, tokens, and times', async () => {
      const time = new Date(2024, 0, 2, 3, 4, 5).getTime()
      const events: ContextEventRecord[] = [
        ev({ seq: 1, time, kind: 'inject', form: 'notice', tokens: 50, turn: 1, step: 1 }),
        ev({ seq: 2, time, kind: 'model', from: 'a', to: 'b' }),
        ev({ seq: 3, time, kind: 'compaction', count: 2, tokens: 100, grossTokens: 102 }),
        ev({ seq: 4, time, kind: 'mystery' as never }),
        ev({ seq: 5, time, kind: 'inject', tokens: 0 }),
        ev({ seq: 6, time, kind: 'agent', form: 'spawn', name: 'explorer', detail: 'Spec review', turn: 1, step: 2 }),
      ]
      const m = await mount(h(EventList, { events }))
      const rows = queryAll(m.container, '.lc-event')
      assert.equal(rows.length, 6)

      assert.ok(query(rows[0], '.lc-event-icon svg') instanceof SVGElement)
      assertElementText(rows[0], '.lc-kind', 'Agent')
      assertElementText(rows[0], '.lc-event-label b', 'Subagent created')
      assert.ok(text(rows[0]).includes('explorer · Spec review'))
      assertElementCount(rows[0], '.lc-event-tokens', 0)
      assertElementText(rows[0], '.lc-event-at', 'T1 S2')
      assertElementText(rows[0], '.lc-event-time', fmtTime(time))

      assertElementText(rows[1], '.lc-event-label b', 'Context Injection')
      assertElementCount(rows[1], '.lc-event-tokens', 0)

      assertElementText(rows[2], '.lc-event-icon', '•')
      assertElementText(rows[2], '.lc-kind', 'kind.mystery')

      assert.ok(query(rows[3], '.lc-event-icon svg') instanceof SVGElement)
      const down = query(rows[3], '.lc-event-tokens')
      assert.ok(down.className.includes('lc-down'))
      assert.equal(down.textContent, '−100')
      assert.equal(down.getAttribute('title'), 'Removed 102; 100 net after the summary replacement')
      assertElementCount(rows[3], '.lc-event-at', 0)

      assert.ok(query(rows[4], '.lc-event-icon svg') instanceof SVGElement)
      assert.ok(text(rows[4]).includes('Model switched: a → b'))
      assertElementMissing(rows[4], '.lc-event-label b', 'only an injection form is emphasized')
      assertElementText(rows[4], '.lc-kind', 'Switch')

      assert.ok(query(rows[5], '.lc-event-icon svg') instanceof SVGElement)
      assertElementText(rows[5], '.lc-event-label b', 'Notice')
      const up = query(rows[5], '.lc-event-tokens')
      assert.ok(up.className.includes('lc-up'))
      assert.equal(up.textContent, '+50')
      assertElementText(rows[5], '.lc-event-at', 'T1 S1')
      assertElementText(rows[5], '.lc-event-time', fmtTime(time))
      await m.unmount()
    })

    test('workflow rows carry their own icons, kinds, and jump targets', async () => {
      const events: ContextEventRecord[] = [
        ev({ seq: 1, kind: 'goal-create', name: 'Ship it', turn: 1, step: 2 }),
        ev({ seq: 2, kind: 'todo-add', count: 2, items: ['a', 'b'] }),
        ev({ seq: 3, kind: 'ask', count: 1, items: ['Why?'] }),
        ev({ seq: 4, kind: 'team-task-complete', name: 'Build' }),
      ]
      const focused: ContextEventRecord[] = []
      const m = await mount(
        h(EventList, {
          events,
          onEventFocus: e => {
            focused.push(e)
          },
          canEventFocus: e => e.kind !== 'ask',
        }),
      )
      const rows = queryAll(m.container, '.lc-event')
      assert.deepEqual(
        rows.map(row => query(row, '.lc-kind').textContent),
        ['Team task', 'Question', 'Todo', 'Goal'],
      )
      assert.ok(rows.every(row => query(row, '.lc-event-icon svg') instanceof SVGElement))
      assertElementText(rows[0], '.lc-event-label', 'Team task done · Build')
      assertElementText(rows[1], '.lc-event-label', 'Asked user · Why?')
      assertElementCount(rows[1], '.lc-event-jump', 0)
      assertElementText(rows[2], '.lc-event-label', 'Todo added · ×2')
      assertElementText(rows[3], '.lc-event-at', 'T1 S2')
      await click(query(rows[0], '.lc-event-jump'))
      await click(query(rows[2], '.lc-event-jump'))
      assert.deepEqual(
        focused.map(e => e.seq),
        [4, 2],
      )
      await m.unmount()
    })

    test('timeline task milestones render milestone icons, kind badges, and jump buttons', async () => {
      const events: ContextEventRecord[] = [
        ev({ seq: 1, kind: 'timeline-task-done', count: 1, items: ['Done task'], name: 'Done task', turn: 1, step: 2 }),
        ev({ seq: 2, kind: 'timeline-task-blocked', count: 1, items: ['Stuck'], name: 'Stuck' }),
        ev({ seq: 3, kind: 'timeline-task-add', count: 2, items: ['New A', 'New B'] }),
        ev({ seq: 4, kind: 'timeline-tree-create', name: 'Roadmap' }),
      ]
      const focused: ContextEventRecord[] = []
      const m = await mount(
        h(EventList, {
          events,
          onEventFocus: e => {
            focused.push(e)
          },
        }),
      )
      const rows = queryAll(m.container, '.lc-event')
      assert.deepEqual(
        rows.map(row => query(row, '.lc-kind').textContent),
        ['Task tree', 'Plan task', 'Plan task', 'Plan task'],
      )
      assert.ok(rows.every(row => query(row, '.lc-event-icon svg') instanceof SVGElement))
      assertElementText(rows[0], '.lc-event-label', 'Task tree created · Roadmap')
      assertElementText(rows[3], '.lc-event-label', 'Task done · Done task')
      for (const row of rows) await click(query(row, '.lc-event-jump'))
      assert.deepEqual(
        focused.map(e => e.seq),
        [4, 3, 2, 1],
      )
      await m.unmount()
    })

    test('same-seq add and done rows both survive', async () => {
      const events: ContextEventRecord[] = [ev({ seq: 9, kind: 'todo-add', count: 1 }), ev({ seq: 9, kind: 'todo-done', count: 1, items: ['a'], name: 'a' })]
      const m = await mount(h(EventList, { events }))
      assertElementCount(m.container, '.lc-event', 2)
      assertTextIncludesAll(text(m.container), ['Todo added', 'Todo done · a'], 'the same-seq add and done rows both keep their labels')
      await m.unmount()
    })

    test('a cua row carries the cursor glyph, its kind and a jump to the boundary', async () => {
      const events = [ev({ seq: 1, kind: 'cua' })]
      const focused: ContextEventRecord[] = []
      const m = await mount(
        h(EventList, {
          events,
          onEventFocus: e => {
            focused.push(e)
          },
        }),
      )
      assert.ok(query(m.container, '.lc-event-icon svg') instanceof SVGElement)
      assertElementText(m.container, '.lc-kind', 'Computer use')
      assertElementText(m.container, '.lc-event-label', 'Computer use')
      await click(query(m.container, '.lc-event-jump'))
      assert.deepEqual(
        focused.map(e => e.seq),
        [1],
      )
      await m.unmount()
    })

    test('a long event log mounts only its window', async () => {
      const events = Array.from({ length: 80 }, (_, index) => ev({ seq: index + 1, kind: 'prune' }))
      const m = await mount(h(EventList, { events }))
      const rows = queryAll(m.container, '.lc-event')
      assert.ok(rows.length > 0)
      assert.ok(rows.length < events.length, 'the off-screen rows stay unmounted')
      const root = query(m.container, '.lc-events')
      Object.defineProperty(root, 'clientHeight', { value: 100, configurable: true })
      Object.defineProperty(root, 'scrollTop', { value: 900, writable: true, configurable: true })
      await fireScroll(root)
      await settle(20)
      assertElementExists(m.container, '.lc-row-pad')
      await m.unmount()
    })

    test('equal gross and net tokens omit the tooltip', async () => {
      const m = await mount(h(EventList, { events: [ev({ seq: 1, kind: 'compaction', tokens: 60, grossTokens: 60 })] }))
      assertElementAttribute(m.container, '.lc-event-tokens', 'title', null)
      await m.unmount()
    })

    test('a named settlement keeps its summary out of the row and in the tooltip', async () => {
      const events = [ev({ seq: 1, kind: 'inject', form: 'notice', name: 'subagent-settled', detail: 'Background subagent explorer finished.', agent: 'explorer' })]
      const m = await mount(h(EventList, { events }))
      const label = query(m.container, '.lc-event-label')
      assert.equal(label.textContent, 'Notice · subagent-settled · explorer')
      assert.equal(label.getAttribute('data-tip'), 'Background subagent explorer finished.')
      assert.equal(label.getAttribute('title'), 'Background subagent explorer finished.')
      await m.unmount()

      const focused: ContextEventRecord[] = []
      const linked = await mount(
        h(EventList, {
          events,
          onEventFocus: e => {
            focused.push(e)
          },
        }),
      )
      const button = query(linked.container, '.lc-event-jump')
      assert.equal(button.getAttribute('data-tip'), 'Background subagent explorer finished.')
      await click(button)
      assert.deepEqual(
        focused.map(e => e.seq),
        [1],
      )
      await linked.unmount()
    })

    test('an unnamed settlement and a named relay keep their existing row shapes', async () => {
      const unnamed = await mount(h(EventList, { events: [ev({ seq: 1, kind: 'inject', form: 'notice', name: 'subagent-settled', detail: 'summary' })] }))
      const unnamedLabel = query(unnamed.container, '.lc-event-label')
      assert.equal(unnamedLabel.textContent, 'Notice · subagent-settled · summary')
      assert.equal(unnamedLabel.getAttribute('data-tip'), null)
      await unnamed.unmount()

      const relay = await mount(h(EventList, { events: [ev({ seq: 1, kind: 'inject', form: 'relay', name: 'agent-message', agent: 'reviewer' })] }))
      const relayLabel = query(relay.container, '.lc-event-label')
      assert.equal(relayLabel.textContent, 'Agent Relay · agent-message · reviewer')
      assert.equal(relayLabel.getAttribute('data-tip'), null)
      await relay.unmount()

      const context = await mount(h(EventList, { events: [ev({ seq: 1, kind: 'inject', form: 'context', name: 'hook', detail: 'd', agent: 'explorer' })] }))
      const contextLabel = query(context.container, '.lc-event-label')
      assert.equal(contextLabel.textContent, 'Context Injection · hook · d · explorer')
      assert.equal(contextLabel.getAttribute('data-tip'), null)
      await context.unmount()
    })

    test('a clipped named settlement keeps the summary tooltip', async () => {
      const m = await mount(h(EventList, { events: [ev({ seq: 1, kind: 'inject', form: 'notice', name: 'subagent-settled', detail: 'summary', agent: 'explorer' })] }))
      const label = query(m.container, '.lc-event-label')
      Object.defineProperty(label, 'scrollWidth', { value: 100, configurable: true })
      await act(async () => {
        window.dispatchEvent(new Event('resize'))
      })
      await settle(20)
      assert.equal(label.getAttribute('title'), 'Notice · subagent-settled · explorer\nsummary')
      await m.unmount()
    })

    test('truncation effect: jsdom widths are 0 so titles stay empty; a forced overflow syncs the title', async () => {
      const events = [ev({ seq: 1, kind: 'inject', form: 'notice' }), ev({ seq: 2, kind: 'prune' })]
      const m = await mount(h(EventList, { events }))
      const labels = queryAll(m.container, '.lc-event-label')
      assert.equal(labels[0].getAttribute('title'), '')
      assert.equal(labels[1].getAttribute('title'), '')

      Object.defineProperty(labels[0], 'scrollWidth', { value: 100, configurable: true })
      Object.defineProperty(labels[1], 'scrollWidth', { value: 100, configurable: true })
      labels[0].textContent = ''
      await act(async () => {
        window.dispatchEvent(new Event('resize'))
        window.dispatchEvent(new Event('resize'))
      })
      await settle(20)
      assert.equal(labels[0].getAttribute('title'), '')
      assert.equal(labels[1].getAttribute('title'), 'Notice')
      await m.unmount()
    })

    test('a resize while the list shows a remote state syncs nothing (no root yet)', async () => {
      const m = await mount(h(EventList, { events: [], state: 'loading' }))
      await act(async () => {
        window.dispatchEvent(new Event('resize'))
      })
      await settle(20)
      assertElementExists(m.container, '.lc-loading-lane', 'the loading lane stays painted')
      await m.unmount()
    })

    test('unmounting with a resize frame pending cancels it without touching a detached root', async () => {
      const events = [ev({ seq: 1, kind: 'prune' })]
      const m = await mount(h(EventList, { events }))
      Object.defineProperty(query(m.container, '.lc-event-label'), 'scrollWidth', { value: 100, configurable: true })
      await act(async () => {
        window.dispatchEvent(new Event('resize'))
        await m.unmount()
      })
      await settle(20)
    })

    test('a resize while the list is empty (no rows, no root) does not throw; empty → non-empty → empty stays stable', async () => {
      const m = await mount(h(EventList, { events: [] }))
      await act(async () => {
        window.dispatchEvent(new Event('resize'))
      })
      assert.ok(text(m.container).includes('No context events yet'))
      await m.update(h(EventList, { events: [ev({ seq: 1, kind: 'prune' })] }))
      assertElementCount(m.container, '.lc-event', 1)
      const label = query(m.container, '.lc-event-label')
      Object.defineProperty(label, 'scrollWidth', { value: 100, configurable: true })
      await act(async () => {
        window.dispatchEvent(new Event('resize'))
      })
      await settle(20)
      assert.equal(label.getAttribute('title'), 'Tool output pruned')
      await m.update(h(EventList, { events: [] }))
      assert.ok(text(m.container).includes('No context events yet'))
      await m.unmount()
    })

    test('an appended event keeps every existing row mounted (seq-keyed, newest prepends)', async () => {
      const base = [ev({ seq: 1, kind: 'inject', form: 'notice', name: 'first' }), ev({ seq: 2, kind: 'prune' })]
      const m = await mount(h(EventList, { events: base }))
      const before = queryAll(m.container, '.lc-event')
      assert.equal(before.length, 2)

      await m.update(h(EventList, { events: [...base, ev({ seq: 3, kind: 'model', from: 'a', to: 'b' })] }))
      const after = queryAll(m.container, '.lc-event')
      assert.equal(after.length, 3)
      assert.ok(after[0] !== before[0], 'the new event prepends a new row')
      assert.equal(after[1], before[0], 'the previously-newest row keeps its DOM node')
      assert.equal(after[2], before[1], 'the oldest row keeps its DOM node')
      await m.unmount()
    })

    test('inject, compaction and prune rows link; other kinds and a handler-less list keep plain labels', async () => {
      const events = [
        ev({ seq: 1, kind: 'inject', form: 'notice', name: 'hook' }),
        ev({ seq: 2, kind: 'compaction', count: 2 }),
        ev({ seq: 3, kind: 'prune' }),
        ev({ seq: 4, kind: 'model', from: 'a', to: 'b' }),
      ]
      const focused: ContextEventRecord[] = []
      const m = await mount(
        h(EventList, {
          events,
          onEventFocus: e => {
            focused.push(e)
          },
        }),
      )
      const rows = queryAll(m.container, '.lc-event')
      assertElementMissing(rows[0], '.lc-event-jump')
      assert.equal(query(rows[0], '.lc-event-label').tagName, 'SPAN')
      const prune = query(rows[1], '.lc-event-jump')
      assert.equal(prune.tagName, 'BUTTON')
      assert.equal(prune.textContent, 'Tool output pruned')
      const compaction = query(rows[2], '.lc-event-jump')
      assert.equal(compaction.tagName, 'BUTTON')
      assert.ok(compaction.textContent?.includes('Context compacted'))
      const link = query(rows[3], '.lc-event-jump')
      assert.equal(link.tagName, 'BUTTON')
      assert.equal(link.textContent, 'Notice · hook')
      await click(link)
      await click(compaction)
      await click(prune)
      assert.deepEqual(
        focused.map(e => e.seq),
        [1, 2, 3],
      )
      await m.unmount()

      const plain = await mount(h(EventList, { events }))
      assertElementCount(plain.container, '.lc-event-jump', 0)
      assertElementCount(plain.container, '.lc-event-label', 4)
      await plain.unmount()

      const focused2: ContextEventRecord[] = []
      const guarded = await mount(
        h(EventList, {
          events,
          onEventFocus: e => {
            focused2.push(e)
          },
          canEventFocus: e => e.kind === 'inject',
        }),
      )
      const guardedRows = queryAll(guarded.container, '.lc-event')
      assertElementMissing(guardedRows[2], '.lc-event-jump', 'the compaction has no landing step')
      assert.equal(query(guardedRows[2], '.lc-event-label').tagName, 'SPAN')
      await click(query(guardedRows[3], '.lc-event-jump'))
      assert.deepEqual(
        focused2.map(e => e.seq),
        [1],
      )
      await guarded.unmount()
    })
  })

  describe('EventList — the split generation detail states', () => {
    test('a pending read shows the loading note; a failed read arms the retry, or falls back to the empty claim', async () => {
      const loading = await mount(h(EventList, { events: [], state: 'loading', onRetry: () => {} }))
      assertElementExists(loading.container, '.lc-loading-lane', 'a pending read paints the loading lane')
      assert.ok(!text(loading.container).includes('No context events yet'))
      await loading.unmount()

      let retries = 0
      const m = await mount(
        h(EventList, {
          events: [],
          state: 'failed',
          onRetry: () => {
            retries++
          },
        }),
      )
      const retry = query(m.container, '.lc-br-retry')
      assert.ok(text(m.container).includes(DICT_EN['detail.loadFailed']))
      await click(retry)
      assert.equal(retries, 1)

      const inert = await mount(h(EventList, { events: [], state: 'failed' }))
      assert.ok(text(inert.container).includes('No context events yet'), 'no retry wired — the plain empty state')
      await inert.unmount()
      await m.unmount()
    })
  })
})
