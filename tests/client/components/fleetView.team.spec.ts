// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h } from 'react'
import { describe, test, vi } from 'vitest'
import { DICT_EN } from '../../../src/client/i18n'
import { TestClientCtx } from '../helpers/harness'
import {
  assertElementCount,
  assertElementExists,
  assertElementText,
  assertTextIncludesAll,
  click,
  mount,
  query,
  queryAll,
  text,
  textOfElement,
  typeText,
  until,
  assertElementHasClasses,
  assertElementAttribute,
} from '../helpers/kit'
import { projectionsFor, richTimeline } from './contextViewHarness'
import { TEAM, familySessions, makeView, settleEvents, stubFleetRoute } from './fleetViewHarness'

describe('Multi-Agent Fleet', () => {
  test('combines the spatial tree with full-fleet statistics and a natural-order lane layout', async () => {
    stubFleetRoute()
    const ctx = new TestClientCtx({ services: { sessions: familySessions() } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))

    assert.ok(textOfElement(m.container, '.lc-pulse-header').includes(DICT_EN['fleet.pulse.title']))
    assertElementText(m.container, '[data-pulse-stat="agents"]', '4')
    assertElementText(m.container, '[data-pulse-stat="running"]', '2')
    assertElementText(m.container, '[data-pulse-stat="tasks"]', '3')
    await until(() => query(m.container, '[data-pulse-stat="messages"]').textContent === '6', 'message totals never landed')
    await settleEvents(m)
    const events = queryAll(m.container, '.lc-pulse-event')
    assert.deepEqual(events.map(event => event.dataset.time).sort(), ['1000', '2000'])
    assert.equal(events.find(event => event.dataset.time === '1000')!.style.left, '24px')
    assert.equal(events.find(event => event.dataset.time === '2000')!.style.left, '56px')
    assert.ok(events.every(event => event.dataset.from === 'root' && event.dataset.to === 'w1'))
    assertElementCount(m.container, '.lc-pulse-edge-line', 1)
    assert.ok(
      events
        .find(event => event.dataset.time === '2000')!
        .getAttribute('aria-label')!
        .includes('runtime settlement notice'),
    )
    assertElementExists(m.container, '[data-sequence-scroller]')
    assertElementAttribute(m.container, '.lc-pulse-slot', 'cx', '24')
    const main = query(m.container, '.lc-pulse-main-graph')
    assert.ok(main.children[0].classList.contains('lc-col-graph'))
    assert.ok(main.children[1].classList.contains('lc-pulse-boards'))
    assertElementExists(main, '.lc-col-graph > .lc-agents.lc-agents-compact')
    assertElementCount(main, '.lc-pulse-boards > .lc-card', 2)
    assertElementCount(main, '.lc-col-graph .lc-agent-card', 3)
    assertElementExists(m.container, '[data-task="task-1"]')
    assertElementExists(m.container, '[data-task="w2"]')
    await m.unmount()
    ctx.dispose()
  })

  test('merges durable parent delegations without counting them as messages', async () => {
    vi.stubGlobal('fetch', (_url: unknown, init: { body: string }) => {
      const { sessionId } = JSON.parse(init.body) as { sessionId: string }
      const value =
        sessionId === 'catalog-root'
          ? { messages: [], delegations: [{ seq: 9, time: 500, to: 'catalog-child', mode: 'continuable', label: 'Explore the host' }], truncated: false }
          : { messages: [], truncated: false, initialPrompt: 'Walk the host package tree and report its boundaries.' }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value }) } as Response)
    })
    const snapshot = {
      byId: {
        'catalog-root': { displayTitle: 'Main Agent', running: false, updatedAt: 10 },
        'catalog-child': { parentId: 'catalog-root', origin: 'subagent', running: false, updatedAt: 8, projectionValues: { subagent: { mode: 'continuable', label: 'catalog-worker' } } },
      },
    }
    const ctx = new TestClientCtx({ services: { sessions: { list: { getSnapshot: () => snapshot, subscribe: () => () => {} } } } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'catalog-root', useProjection: projectionsFor(richTimeline()) }))
    await until(() => queryAll(m.container, '.lc-pulse-event').length === 1, 'delegation never landed')
    assertElementText(m.container, '[data-pulse-stat="messages"]', '0')
    assert.ok(textOfElement(m.container, '.lc-pulse-timeline .lc-card-sub').includes('1/1'))
    await until(() => textOfElement(m.container, '.lc-comms-event[data-kind="delegation"]').includes('Walk the host package tree'), 'delegation prompt preview never landed')
    await click(query(m.container, '.lc-comms-event[data-kind="delegation"] .lc-comms-hit'))
    assertTextIncludesAll(
      textOfElement(m.container, '.lc-pulse-delegation-detail'),
      ['Explore the host', 'Walk the host package tree and report its boundaries.', DICT_EN['fleet.tasks.brief']],
      'the delegation detail carries its label, prompt, and brief',
    )
    await m.unmount()
    ctx.dispose()
  })

  test('names members of a members-less team view from the carrier Lead catalog synthesis', async () => {
    stubFleetRoute()
    const modernTeam = {
      enabled: true,
      tasks: [
        {
          id: 'task-7',
          subject: 'Modern task',
          description: 'Rendered with a synthesized roster.',
          status: 'in_progress',
          ownerId: 'w1',
          blockedBy: [],
          writeScopes: [],
          ready: false,
          writeScopeWarnings: [],
        },
      ],
    }
    const catalog = [
      { id: 'w1', createdAt: 1, mode: 'continuable', label: 'worker-bee', name: 'agent-1' },
      { id: 'w2', createdAt: 2, mode: 'one-shot', name: 'agent-2' },
    ]
    const ctx = new TestClientCtx({ services: { sessions: familySessions({}) } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline(), { agentTeam: modernTeam, subagentCatalog: catalog }) }))
    const group = query(m.container, '[data-owner-group="id:w1"]')
    assert.ok(textOfElement(group, '.lc-pulse-work-group-head').includes('worker-bee'))
    const card = query(m.container, '[data-agent="w1"]')
    assertElementText(card, '.lc-agent-label', 'agent-1', 'the named catalog child carries its name as the card label')
    assertElementText(card, '.lc-agent-duty', 'worker-bee')
    const side = query(m.container, '[data-agent="w2"]')
    assertElementText(side, '.lc-agent-label', 'side-quest', 'a one-shot catalog child keeps the plain label')
    await m.unmount()
    ctx.dispose()
  })

  test('modern ownerId team projections keep team tasks, their agent status, and one work item per owner', async () => {
    stubFleetRoute()
    const modernTeam = {
      enabled: true,
      tasks: [
        { id: 'task-7', subject: 'Modern task', description: 'Rendered without a roster.', status: 'in_progress', ownerId: 'w1', blockedBy: [], writeScopes: [], ready: false, writeScopeWarnings: [] },
      ],
    }
    const ctx = new TestClientCtx({ services: { sessions: familySessions(modernTeam) } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    const group = query(m.container, '[data-owner-group="id:w1"]')
    assertTextIncludesAll(textOfElement(group, '.lc-pulse-work-group-head'), ['worker-bee', DICT_EN['agents.running']], 'the group head names its owner and running state')
    const task = query(group, '[data-task="task-7"]')
    assertElementText(task, '.lc-pulse-work-id', '7')
    assertElementText(task, '.lc-pulse-work-subject', 'Modern task')
    assert.ok(textOfElement(task, '.lc-pulse-work-identity').includes('worker-bee'))
    assertElementCount(m.container, '[data-task="w1"]', 0)
    assertElementCount(m.container, '.lc-pulse-work-item', 2)
    await click(query(group, '.lc-pulse-work-group-owner'))
    assertElementCount(m.container, '.lc-pulse-work-item', 1)
    await m.unmount()
    ctx.dispose()
  })

  test('links a task number to its exact record and repeated numbers with two emphasis levels', async () => {
    stubFleetRoute()
    const ctx = new TestClientCtx({ services: { sessions: familySessions() } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await settleEvents(m)
    const chips = queryAll(m.container, '[data-task-chip="task-1"]')
    const firstEvent = query(m.container, '[data-event-key="w1:1:1000:relay"]')
    const secondEvent = query(m.container, '[data-time="2000"]')
    const arrow = query(m.container, '[data-edge-key="w1:1:1000:relay"]')
    const card = query(m.container, '[data-task="task-1"]')
    assert.deepEqual(
      chips.map(chip => text(chip)),
      ['1', '1'],
    )
    assert.equal(chips[0].style.getPropertyValue('--lc-task-hue'), card.style.getPropertyValue('--lc-owner-hue'))
    const assertLinked = (linked: boolean): void => {
      assert.equal(chips[0].classList.contains('lc-pulse-task-chip-current'), linked)
      assert.equal(chips[1].classList.contains('lc-pulse-task-chip-current'), false)
      assert.equal(chips[0].classList.contains('lc-pulse-task-chip-hover'), linked)
      assert.equal(chips[1].classList.contains('lc-pulse-task-chip-hover'), linked)
      assert.equal(firstEvent.classList.contains('lc-pulse-event-hover'), false)
      assert.equal(secondEvent.classList.contains('lc-pulse-event-hover'), false)
      assert.equal(card.classList.contains('lc-pulse-work-task-hover'), linked)
    }
    await act(async () => {
      chips[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    assertLinked(true)
    await act(async () => {
      chips[0].dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    })
    assertLinked(false)
    await act(async () => {
      firstEvent.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    assertLinked(true)
    await act(async () => {
      firstEvent.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    })
    assertLinked(false)
    await act(async () => {
      firstEvent.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    })
    assertLinked(true)
    await act(async () => {
      firstEvent.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    assertLinked(false)
    await act(async () => {
      arrow.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    assertLinked(true)
    await act(async () => {
      arrow.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    })
    assertLinked(false)
    await m.unmount()
    ctx.dispose()
  })

  test('filters the collaboration records and lanes by task and keeps task reveal and clear actions', async () => {
    vi.stubGlobal('fetch', (_url: unknown, init: { body: string }) => {
      const { sessionId } = JSON.parse(init.body) as { sessionId: string }
      const messages =
        sessionId === 'root'
          ? [{ seq: 1, time: 500, kind: 'relay', from: 'w1', text: 'Research done' }]
          : sessionId === 'w1'
            ? [{ seq: 1, time: 1000, kind: 'relay', from: 'root', text: 'Parse the schema' }]
            : []
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value: { messages, messagesTotal: messages.length, truncated: false } }) } as Response)
    })
    const ctx = new TestClientCtx({ services: { sessions: familySessions() } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await settleEvents(m)
    assert.deepEqual(
      queryAll(m.container, '[data-task-chip]').map(chip => chip.dataset.taskChip),
      ['task-0', 'task-1'],
    )
    await click(query(m.container, '[data-task-chip="task-1"]'))
    assertElementCount(m.container, '.lc-pulse-event', 1)
    assertElementAttribute(m.container, '.lc-pulse-event', 'data-to', 'w1')
    assertElementCount(m.container, '[data-task-chip]', 1)
    assertElementAttribute(m.container, '[data-task-chip="task-1"]', 'aria-pressed', 'true')
    assertElementAttribute(m.container, '[data-task="task-1"] .lc-pulse-work-focus', 'aria-expanded', 'true')
    assert.deepEqual(
      queryAll(m.container, '.lc-pulse-lane-label[data-lane-label]').map(el => el.dataset.laneLabel),
      ['root', 'w1'],
    )
    assertElementCount(m.container, '[data-quiet-lane]', 0)
    assert.ok(textOfElement(m.container, '.lc-pulse-timeline .lc-card-sub').includes('1/2 records · 2 lanes'))
    assertElementText(m.container, '.lc-pulse-task-filter', 'Task 1 ×')
    await click(query(m.container, '.lc-pulse-task-filter'))
    assertElementCount(m.container, '.lc-pulse-event', 2)
    assertElementCount(m.container, '.lc-pulse-task-filter', 0)
    assert.equal(m.container.ownerDocument.activeElement, query(m.container, '[data-sequence-scroller]'))
    assert.deepEqual(
      queryAll(m.container, '.lc-pulse-lane-label[data-lane-label]').map(el => el.dataset.laneLabel),
      ['root', 'w1', 'w2', 'w9'],
    )
    await click(query(m.container, '[data-task-chip="task-0"]'))
    assertElementCount(m.container, '.lc-pulse-event', 1)
    assertElementAttribute(m.container, '.lc-pulse-event', 'data-to', 'root')
    await click(query(m.container, '[data-task-chip="task-0"]'))
    assertElementCount(m.container, '.lc-pulse-event', 2)
    assertElementCount(m.container, '.lc-pulse-task-filter', 0)
    await m.unmount()
    ctx.dispose()
  })

  test('hovering a tree node highlights the matching collaboration lane and task cards', async () => {
    stubFleetRoute()
    const ctx = new TestClientCtx({ services: { sessions: familySessions() } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await settleEvents(m)
    const card = query(m.container, '.lc-agent-card[data-agent="w1"]')
    const label = query(m.container, '.lc-pulse-lane-label[data-lane-label="w1"]')
    const track = query(m.container, '.lc-pulse-lane-track[data-lane="w1"]')
    const otherLabel = query(m.container, '.lc-pulse-lane-label[data-lane-label="w2"]')
    const task = query(m.container, '[data-task="task-1"]')
    const otherTask = query(m.container, '[data-task="w2"]')
    const leadTask = query(m.container, '[data-task="task-0"]')
    await act(async () => {
      card.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    assert.ok(card.className.includes('lc-agent-hover'))
    assert.ok(label.className.includes('lc-pulse-lane-hover'))
    assert.ok(track.className.includes('lc-pulse-lane-hover'))
    assert.ok(task.className.includes('lc-pulse-work-linked'))
    assert.ok(!otherTask.className.includes('lc-pulse-work-linked'))
    assert.ok(!leadTask.className.includes('lc-pulse-work-linked'))
    await act(async () => {
      otherLabel.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    assert.ok(label.className.includes('lc-pulse-lane-hover'))
    assert.ok(otherLabel.className.includes('lc-pulse-lane-hover'))
    await act(async () => {
      otherLabel.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    })
    assert.ok(!otherLabel.className.includes('lc-pulse-lane-hover'))
    assert.ok(label.className.includes('lc-pulse-lane-hover'))
    await act(async () => {
      card.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    })
    assert.ok(!label.className.includes('lc-pulse-lane-hover'))
    assert.ok(!track.className.includes('lc-pulse-lane-hover'))
    assert.ok(!task.className.includes('lc-pulse-work-linked'))
    await m.unmount()
    ctx.dispose()
  })

  test('links event participants, lanes, owners, and focused dependencies through one agent selection', async () => {
    stubFleetRoute()
    const opened: string[] = []
    const ctx = new TestClientCtx({
      services: {
        sessions: familySessions(),
        uiWorkspace: {
          openSession: (id: string) => {
            opened.push(id)
          },
        },
      },
    })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline(), { agentTeam: TEAM }) }))
    await settleEvents(m)

    await click(query(m.container, '[data-event-key="w1:1:1000:relay"]'))
    assert.ok(textOfElement(m.container, '.lc-pulse-inspector').includes('Parse the schema'))
    const worker = queryAll(m.container, '.lc-comms-person').find(person => text(person).includes('worker-bee'))!
    await click(query(worker, '.lc-inspector-btn'))
    const peerActions = queryAll(worker, '.lc-inspector-btn')
    await click(peerActions[1])
    await click(peerActions[2])
    assert.deepEqual(opened, ['w1', 'w1'])
    assertElementAttribute(m.container, '.lc-agent-card[data-agent="w1"]', 'aria-pressed', 'true')
    assertElementAttribute(m.container, '.lc-pulse-lane-agent[data-agent="w1"]', 'aria-pressed', 'true')
    assert.deepEqual(
      queryAll(m.container, '.lc-pulse-lane-label[data-lane-label]').map(el => el.dataset.laneLabel),
      ['root', 'w1'],
    )
    assertElementHasClasses(m.container, '[data-task="task-1"]', ['lc-pulse-work-related'])
    assertElementCount(m.container, '.lc-pulse-work-item', 1)
    assertElementCount(m.container, '.lc-comms-event', 2)
    assert.deepEqual(
      queryAll(m.container, '.lc-agent-card.lc-agent-on')
        .map(el => el.dataset.agent)
        .sort(),
      ['root', 'w1'],
    )
    const selectionPill = textOfElement(m.container, '.lc-pulse-title-row .lc-pulse-selection')
    assertTextIncludesAll(selectionPill, [DICT_EN['fleet.pulse.selectedPrefix'], 'worker-bee'], 'the title pill carries the selection prefix and name')
    assert.ok(textOfElement(m.container, '.lc-pulse-event-tools .lc-pulse-selection').includes('worker-bee'))

    await click(query(m.container, '.lc-pulse-title-row .lc-pulse-selection'))
    assertElementCount(m.container, '.lc-pulse-selection', 0)
    await click(query(m.container, '[data-owner="w1"]'))
    assertElementCount(m.container, '.lc-pulse-selection', 2)
    await click(query(m.container, '.lc-pulse-event-tools .lc-pulse-selection'))
    assertElementCount(m.container, '.lc-pulse-selection', 0)
    assertElementAttribute(m.container, '.lc-agent-card[data-agent="w1"]', 'aria-pressed', 'false')
    assertElementAttribute(m.container, '.lc-pulse-lane-agent[data-agent="w1"]', 'aria-pressed', 'false')
    assert.deepEqual(
      queryAll(m.container, '.lc-pulse-lane-label[data-lane-label]').map(el => el.dataset.laneLabel),
      ['root', 'w1', 'w2', 'w9'],
    )
    assertElementCount(m.container, '.lc-pulse-work-item', 3)
    const subjectOf = (): string => textOfElement(m.container, '[data-task="w2"] .lc-pulse-work-subject')
    await until(() => subjectOf().startsWith('Scan the package namespace apps/web'), 'delegation prompt never reached the work header')
    assert.equal(subjectOf().length, 61)
    assert.ok(subjectOf().endsWith('…'))
    assert.ok(textOfElement(m.container, '[data-task="w2"] .lc-pulse-work-owner').includes('side-quest'))
    await typeText(query<HTMLInputElement>(m.container, '.lc-pulse-tasks .lc-pulse-search'), 'namespace')
    assert.deepEqual(
      queryAll(m.container, '.lc-pulse-work-item').map(el => el.dataset.task),
      ['w2'],
    )
    await typeText(query<HTMLInputElement>(m.container, '.lc-pulse-tasks .lc-pulse-search'), '')
    await click(query(m.container, '[data-owner="w1"]'))
    assertElementCount(m.container, '.lc-pulse-work-item', 1)
    await click(query(m.container, '[data-task="task-1"] .lc-pulse-work-focus'))
    assert.ok(textOfElement(m.container, '[data-task="task-1"] .lc-pulse-work-detail').includes('Parse it.'))
    assertTextIncludesAll(
      textOfElement(m.container, '[data-task="task-1"]'),
      ['overlap warning', 'src/', DICT_EN['fleet.taskBlocked']],
      'the expanded task carries its warning, scope, and blocked state',
    )
    assert.ok(textOfElement(m.container, '.lc-pulse-tasks').includes('invalid revision'))
    await click(query(m.container, '[data-dependency="task-0"]'))
    assertElementAttribute(m.container, '.lc-agent-card[data-agent="w1"]', 'aria-pressed', 'false')
    assertElementAttribute(m.container, '.lc-pulse-lane-agent[data-agent="w1"]', 'aria-pressed', 'false')
    assertElementAttribute(m.container, '[data-task="task-0"] .lc-pulse-work-focus', 'aria-expanded', 'true')
    assert.ok(textOfElement(m.container, '[data-task="task-0"]').includes('Research it.'))
    await click(query(m.container, '[data-task="task-1"] .lc-pulse-work-focus'))
    await click(query(m.container, '[data-dependency="task-missing"]'))
    assertElementAttribute(m.container, '[data-task="task-1"] .lc-pulse-work-focus', 'aria-expanded', 'true')
    await click(query(m.container, '[data-task="task-1"] .lc-pulse-work-focus'))
    assertElementAttribute(m.container, '[data-task="task-1"] .lc-pulse-work-focus', 'aria-expanded', 'false')
    const ownerless = { ...TEAM, tasks: TEAM.tasks.map(task => (task.id === 'task-0' ? { ...task, ownerName: undefined } : task)) }
    await m.update(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline(), { agentTeam: ownerless }) }))
    await click(query(m.container, '[data-task="task-1"] .lc-pulse-work-focus'))
    await click(query(m.container, '[data-dependency="task-0"]'))
    assertElementAttribute(m.container, '[data-task="task-0"] .lc-pulse-work-focus', 'aria-expanded', 'true')
    await click(query(m.container, '.lc-agent-card[data-agent="w1"]'))
    assertElementAttribute(m.container, '.lc-agent-card[data-agent="w1"]', 'aria-pressed', 'true')
    assertElementAttribute(m.container, '.lc-pulse-lane-agent[data-agent="w1"]', 'aria-pressed', 'true')
    assertElementCount(m.container, '.lc-pulse-work-item', 1)
    await click(query(m.container, '[data-owner="w1"]'))
    assertElementAttribute(m.container, '.lc-agent-card[data-agent="w1"]', 'aria-pressed', 'false')
    assertElementAttribute(m.container, '.lc-pulse-lane-agent[data-agent="w1"]', 'aria-pressed', 'false')
    assertElementCount(m.container, '.lc-pulse-work-item', 3)
    await click(query(m.container, '.lc-pulse-lane-agent[data-agent="w9"]'))
    assert.ok(textOfElement(m.container, '.lc-pulse-tasks').includes(DICT_EN['fleet.tasks.noMatch']))
    await m.unmount()
    ctx.dispose()
  })
})
