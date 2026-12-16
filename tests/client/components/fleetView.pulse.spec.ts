import { act, createElement as h } from 'react'
import assert from 'node:assert/strict'
import { afterEach, describe, test, vi } from 'vitest'
import { makeFleetView } from '../../../src/client/components/fleetView'
import { makeAgentHeads } from '../../../src/client/agentHeads'
import { DICT_EN, DICT_ZH } from '../../../src/client/i18n'
import { resetTimelineDetailStores } from '../../../src/client/timelineSource'
import { TestClientCtx, asClientCtx } from '../helpers/harness'
import { assertElementCount, assertElementExists, assertElementText, assertElementTexts, assertTextIncludesAll, click, makeKit, mount, query, queryAll, text, textOfElement, typeText, until, assertElementHasClasses, assertElementAttribute } from '../helpers/kit'
import { projectionsFor, richTimeline } from './contextViewHarness'
import { restoreLayout, stubRowRects } from '../helpers/layout'

const TEAM = {
  members: [
    { id: 'root', name: 'lead', role: 'lead', phase: 'active' },
    { id: 'w1', name: 'worker-bee', role: 'teammate', phase: 'active' },
    { id: 'w9', name: 'ghost-nine', role: 'teammate', phase: 'active' },
  ],
  tasks: [
    { id: 'task-1', revision: 1, subject: 'schema parsing', description: 'Parse it.', status: 'pending', ownerName: 'worker-bee', blockedBy: ['task-0', 'task-missing'], writeScopes: ['src/'], ready: false, writeScopeWarnings: ['overlap warning'] },
    { id: 'task-0', revision: 1, subject: 'schema research', description: 'Research it.', status: 'completed', ownerName: 'lead', blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [] },
  ],
  failure: 'invalid revision',
}

function familySessions(team: unknown = TEAM) {
  const snapshot = {
    byId: {
      root: { displayTitle: 'Main Agent', running: true, updatedAt: 10, projectionValues: { agentTeam: team } },
      w1: {
        parentId: 'root', origin: 'subagent', running: true, updatedAt: 8,
        projectionValues: { subagent: { mode: 'continuable', label: 'worker-bee' } },
      },
      w2: {
        parentId: 'root', origin: 'subagent', running: false, updatedAt: 6,
        projectionValues: { subagent: { mode: 'one-shot', label: 'side-quest' }, subagentTiming: { lastTurnCompleted: true } },
      },
    },
  }
  return { list: { getSnapshot: (): unknown => snapshot, subscribe: (): (() => void) => () => {} } }
}

function stubFleetRoute(): void {
  vi.stubGlobal('fetch', (_url: unknown, init: { body: string }) => {
    const { sessionId } = JSON.parse(init.body) as { sessionId: string }
    const value = sessionId === 'w1'
      ? {
        messages: [
          { seq: 2, time: 2000, kind: 'settled', from: 'root', text: 'done', summary: 'Background subagent w1 finished and will do no further work unless you send it more.', report: 'Schema report' },
          { seq: 1, time: 1000, kind: 'relay', from: 'root', text: 'Parse the schema' },
        ],
        messagesTotal: 6,
        truncated: false,
      }
      : sessionId === 'w2'
        ? { messages: [], truncated: false, initialPrompt: 'Scan the package namespace apps/web in the TypeScript monorepo at the workspace root.' }
        : { messages: [], truncated: false }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value }) } as Response)
  })
}

function makeView(ctx: TestClientCtx, locale: 'en' | 'zh' = 'en') {
  return makeFleetView(asClientCtx(ctx), makeKit(locale), makeAgentHeads())
}

async function settleEvents(m: Awaited<ReturnType<typeof mount>>, count = 2): Promise<void> {
  await until(() => queryAll(m.container, '.lc-pulse-event').length === count, 'timeline events never landed')
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  restoreLayout()
  resetTimelineDetailStores()
})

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
    assert.ok(events.find(event => event.dataset.time === '2000')!.getAttribute('aria-label')!.includes('runtime settlement notice'))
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
      const value = sessionId === 'catalog-root'
        ? {
          messages: [],
          delegations: [{ seq: 9, time: 500, to: 'catalog-child', mode: 'continuable', label: 'Explore the host' }],
          truncated: false,
        }
        : { messages: [], truncated: false, initialPrompt: 'Walk the host package tree and report its boundaries.' }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value }) } as Response)
    })
    const snapshot = {
      byId: {
        'catalog-root': { displayTitle: 'Main Agent', running: false, updatedAt: 10 },
        'catalog-child': {
          parentId: 'catalog-root', origin: 'subagent', running: false, updatedAt: 8,
          projectionValues: { subagent: { mode: 'continuable', label: 'catalog-worker' } },
        },
      },
    }
    const ctx = new TestClientCtx({ services: { sessions: { list: { getSnapshot: () => snapshot, subscribe: () => () => {} } } } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'catalog-root', useProjection: projectionsFor(richTimeline()) }))
    await until(() => queryAll(m.container, '.lc-pulse-event').length === 1, 'delegation never landed')
    assertElementText(m.container, '[data-pulse-stat="messages"]', '0')
    assert.ok(textOfElement(m.container, '.lc-pulse-timeline .lc-card-sub').includes('1/1'))
    await until(
      () => textOfElement(m.container, '.lc-comms-event[data-kind="delegation"]').includes('Walk the host package tree'),
      'delegation prompt preview never landed',
    )
    await click(query(m.container, '.lc-comms-event[data-kind="delegation"] .lc-comms-hit'))
    assertTextIncludesAll(textOfElement(m.container, '.lc-pulse-delegation-detail'), ['Explore the host', 'Walk the host package tree and report its boundaries.', DICT_EN['fleet.tasks.brief']], 'the delegation detail carries its label, prompt, and brief')
    await m.unmount()
    ctx.dispose()
  })

  test('names members of a members-less team view from the carrier Lead catalog synthesis', async () => {
    stubFleetRoute()
    const modernTeam = {
      enabled: true,
      tasks: [{
        id: 'task-7',
        subject: 'Modern task',
        description: 'Rendered with a synthesized roster.',
        status: 'in_progress',
        ownerId: 'w1',
        blockedBy: [],
        writeScopes: [],
        ready: false,
        writeScopeWarnings: [],
      }],
    }
    const catalog = [
      { id: 'w1', createdAt: 1, mode: 'continuable', label: 'worker-bee', name: 'agent-1' },
      { id: 'w2', createdAt: 2, mode: 'one-shot', name: 'agent-2' },
    ]
    const ctx = new TestClientCtx({ services: { sessions: familySessions({}) } })
    const View = makeView(ctx)
    const m = await mount(h(View, {
      sessionId: 'root',
      useProjection: projectionsFor(richTimeline(), { agentTeam: modernTeam, subagentCatalog: catalog }),
    }))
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
      tasks: [{
        id: 'task-7',
        subject: 'Modern task',
        description: 'Rendered without a roster.',
        status: 'in_progress',
        ownerId: 'w1',
        blockedBy: [],
        writeScopes: [],
        ready: false,
        writeScopeWarnings: [],
      }],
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
    assert.deepEqual(chips.map(chip => text(chip)), ['1', '1'])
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
    await act(async () => { chips[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    assertLinked(true)
    await act(async () => { chips[0].dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
    assertLinked(false)
    await act(async () => { firstEvent.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    assertLinked(true)
    await act(async () => { firstEvent.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
    assertLinked(false)
    await act(async () => { firstEvent.dispatchEvent(new FocusEvent('focusin', { bubbles: true })) })
    assertLinked(true)
    await act(async () => { firstEvent.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
    assertLinked(false)
    await act(async () => { arrow.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    assertLinked(true)
    await act(async () => { arrow.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
    assertLinked(false)
    await m.unmount()
    ctx.dispose()
  })

  test('filters the collaboration records and lanes by task and keeps task reveal and clear actions', async () => {
    vi.stubGlobal('fetch', (_url: unknown, init: { body: string }) => {
      const { sessionId } = JSON.parse(init.body) as { sessionId: string }
      const messages = sessionId === 'root'
        ? [{ seq: 1, time: 500, kind: 'relay', from: 'w1', text: 'Research done' }]
        : sessionId === 'w1'
          ? [{ seq: 1, time: 1000, kind: 'relay', from: 'root', text: 'Parse the schema' }]
          : []
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ ok: true, value: { messages, messagesTotal: messages.length, truncated: false } }),
      } as Response)
    })
    const ctx = new TestClientCtx({ services: { sessions: familySessions() } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await settleEvents(m)
    assert.deepEqual(queryAll(m.container, '[data-task-chip]').map(chip => chip.dataset.taskChip), ['task-0', 'task-1'])
    await click(query(m.container, '[data-task-chip="task-1"]'))
    assertElementCount(m.container, '.lc-pulse-event', 1)
    assertElementAttribute(m.container, '.lc-pulse-event', 'data-to', 'w1')
    assertElementCount(m.container, '[data-task-chip]', 1)
    assertElementAttribute(m.container, '[data-task-chip="task-1"]', 'aria-pressed', 'true')
    assertElementAttribute(m.container, '[data-task="task-1"] .lc-pulse-work-focus', 'aria-expanded', 'true')
    assert.deepEqual(queryAll(m.container, '.lc-pulse-lane-label[data-lane-label]').map(el => el.dataset.laneLabel), ['root', 'w1'])
    assertElementCount(m.container, '[data-quiet-lane]', 0)
    assert.ok(textOfElement(m.container, '.lc-pulse-timeline .lc-card-sub').includes('1/2 records · 2 lanes'))
    assertElementText(m.container, '.lc-pulse-task-filter', 'Task 1 ×')
    await click(query(m.container, '.lc-pulse-task-filter'))
    assertElementCount(m.container, '.lc-pulse-event', 2)
    assertElementCount(m.container, '.lc-pulse-task-filter', 0)
    assert.equal(m.container.ownerDocument.activeElement, query(m.container, '[data-sequence-scroller]'))
    assert.deepEqual(queryAll(m.container, '.lc-pulse-lane-label[data-lane-label]').map(el => el.dataset.laneLabel), ['root', 'w1', 'w2', 'w9'])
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
    await act(async () => { card.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    assert.ok(card.className.includes('lc-agent-hover'))
    assert.ok(label.className.includes('lc-pulse-lane-hover'))
    assert.ok(track.className.includes('lc-pulse-lane-hover'))
    assert.ok(task.className.includes('lc-pulse-work-linked'))
    assert.ok(!otherTask.className.includes('lc-pulse-work-linked'))
    assert.ok(!leadTask.className.includes('lc-pulse-work-linked'))
    await act(async () => { otherLabel.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    assert.ok(label.className.includes('lc-pulse-lane-hover'))
    assert.ok(otherLabel.className.includes('lc-pulse-lane-hover'))
    await act(async () => { otherLabel.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
    assert.ok(!otherLabel.className.includes('lc-pulse-lane-hover'))
    assert.ok(label.className.includes('lc-pulse-lane-hover'))
    await act(async () => { card.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
    assert.ok(!label.className.includes('lc-pulse-lane-hover'))
    assert.ok(!track.className.includes('lc-pulse-lane-hover'))
    assert.ok(!task.className.includes('lc-pulse-work-linked'))
    await m.unmount()
    ctx.dispose()
  })

  test('links event participants, lanes, owners, and focused dependencies through one agent selection', async () => {
    stubFleetRoute()
    const opened: string[] = []
    const ctx = new TestClientCtx({ services: { sessions: familySessions(), uiWorkspace: { openSession: (id: string) => { opened.push(id) } } } })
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
    assert.deepEqual(queryAll(m.container, '.lc-pulse-lane-label[data-lane-label]').map(el => el.dataset.laneLabel), ['root', 'w1'])
    assertElementHasClasses(m.container, '[data-task="task-1"]', ['lc-pulse-work-related'])
    assertElementCount(m.container, '.lc-pulse-work-item', 1)
    assertElementCount(m.container, '.lc-comms-event', 2)
    assert.deepEqual(queryAll(m.container, '.lc-agent-card.lc-agent-on').map(el => el.dataset.agent).sort(), ['root', 'w1'])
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
    assert.deepEqual(queryAll(m.container, '.lc-pulse-lane-label[data-lane-label]').map(el => el.dataset.laneLabel), ['root', 'w1', 'w2', 'w9'])
    assertElementCount(m.container, '.lc-pulse-work-item', 3)
    const subjectOf = (): string => textOfElement(m.container, '[data-task="w2"] .lc-pulse-work-subject')
    await until(() => subjectOf().startsWith('Scan the package namespace apps/web'), 'delegation prompt never reached the work header')
    assert.equal(subjectOf().length, 61)
    assert.ok(subjectOf().endsWith('…'))
    assert.ok(textOfElement(m.container, '[data-task="w2"] .lc-pulse-work-owner').includes('side-quest'))
    await typeText(query<HTMLInputElement>(m.container, '.lc-pulse-tasks .lc-pulse-search'), 'namespace')
    assert.deepEqual(queryAll(m.container, '.lc-pulse-work-item').map(el => el.dataset.task), ['w2'])
    await typeText(query<HTMLInputElement>(m.container, '.lc-pulse-tasks .lc-pulse-search'), '')
    await click(query(m.container, '[data-owner="w1"]'))
    assertElementCount(m.container, '.lc-pulse-work-item', 1)
    await click(query(m.container, '[data-task="task-1"] .lc-pulse-work-focus'))
    assert.ok(textOfElement(m.container, '[data-task="task-1"] .lc-pulse-work-detail').includes('Parse it.'))
    assertTextIncludesAll(textOfElement(m.container, '[data-task="task-1"]'), ['overlap warning', 'src/', DICT_EN['fleet.taskBlocked']], 'the expanded task carries its warning, scope, and blocked state')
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
    const ownerless = { ...TEAM, tasks: TEAM.tasks.map(task => task.id === 'task-0' ? { ...task, ownerName: undefined } : task) }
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

  test('filters both the primary timeline and the compact stream by kind and search', async () => {
    stubFleetRoute()
    const ctx = new TestClientCtx({ services: { sessions: familySessions() } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await settleEvents(m)

    const reports = queryAll(m.container, '.lc-pulse-event-tools button').find(button => text(button).includes(DICT_EN['fleet.comms.kind.report']))!
    await click(reports)
    assertElementCount(m.container, '.lc-pulse-event', 1)
    assertElementCount(m.container, '.lc-comms-event', 1)
    assert.ok(textOfElement(m.container, '.lc-comms-event').includes('Schema report'))
    const search = query<HTMLInputElement>(m.container, '.lc-pulse-event-tools .lc-pulse-search')
    await typeText(search, 'no matching event')
    assertElementCount(m.container, '.lc-pulse-event, .lc-comms-event', 0)
    assert.ok(textOfElement(m.container, '.lc-pulse-events').includes(DICT_EN['fleet.comms.noMatch']))
    await typeText(search, '')
    const messages = queryAll(m.container, '.lc-pulse-event-tools button').find(button => text(button).includes(DICT_EN['fleet.comms.kind.message']))!
    await click(messages)
    await typeText(search, 'worker-bee')
    assertElementCount(m.container, '.lc-pulse-event', 1)
    assertElementCount(m.container, '.lc-comms-event', 1)
    assert.ok(textOfElement(m.container, '.lc-comms-event').includes('Parse the schema'))
    await m.unmount()
    ctx.dispose()
  })

  test('scrolls the natural sequence to its earliest and latest records', async () => {
    stubFleetRoute()
    const ctx = new TestClientCtx({ services: { sessions: familySessions() } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await settleEvents(m)
    const scroller = query(m.container, '[data-sequence-scroller]')
    Object.defineProperties(scroller, {
      clientWidth: { configurable: true, value: 200 },
      scrollWidth: { configurable: true, value: 1000 },
    })
    const actions = queryAll<HTMLButtonElement>(m.container, '.lc-pulse-sequence-actions button')
    await click(actions[0])
    assert.equal(scroller.scrollLeft, 0)
    await click(actions[1])
    assert.equal(scroller.scrollLeft, 1000)
    await m.unmount()
    ctx.dispose()
  })

  test('folds quiet lanes without changing fleet totals, reveals search matches, and scopes lanes to the filtered task', async () => {
    const quietTeam = {
      enabled: true,
      tasks: [{ id: 'task-2', subject: 'burst task', description: '', status: 'in_progress', ownerId: 'q2', blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [] }],
    }
    const byId = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`q${index}`, {
      ...(index > 0 ? { parentId: 'q0', origin: 'subagent' } : {}),
      displayTitle: `Agent ${index}`,
      running: index === 1,
      updatedAt: 10 - index,
      projectionValues: index > 0 ? { subagent: { mode: 'one-shot', label: `Agent ${index}` } } : { agentTeam: quietTeam },
    }]))
    vi.stubGlobal('fetch', (_url: unknown, init: { body: string }) => {
      const { sessionId } = JSON.parse(init.body) as { sessionId: string }
      const messages = sessionId === 'q2'
        ? [{ seq: 1, time: 500, kind: 'relay', from: 'q3', text: 'burst' }]
        : []
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value: { messages, truncated: false } }) } as Response)
    })
    const snapshot = { byId }
    const ctx = new TestClientCtx({ services: { sessions: { list: { getSnapshot: () => snapshot, subscribe: () => () => {} } } } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'q0', useProjection: projectionsFor(richTimeline()) }))
    await until(() => queryAll(m.container, '.lc-pulse-lane-label[data-lane-label]').length === 3, 'quiet lanes never folded')
    assertElementCount(m.container, '[data-quiet-lane]', 1)
    assertElementText(m.container, '[data-pulse-stat="agents"]', '10')
    assert.ok(textOfElement(m.container, '.lc-pulse-quiet').includes('7'))
    await click(query(m.container, '[data-quiet-lane] button'))
    assertElementCount(m.container, '.lc-pulse-lane-label[data-lane-label]', 10)
    assertElementCount(m.container, '[data-quiet-lane]', 0)
    await click(query(m.container, '.lc-pulse-quiet'))
    assertElementCount(m.container, '.lc-pulse-lane-label[data-lane-label]', 3)
    assertElementCount(m.container, '[data-quiet-lane]', 1)
    await act(async () => { query(query(m.container, '[data-quiet-lane]'), 'button').dispatchEvent(new FocusEvent('focusin', { bubbles: true })) })
    assert.ok(query(m.container, '[data-sequence-scroller]').scrollTop > 0)
    await typeText(query<HTMLInputElement>(m.container, '.lc-pulse-timeline .lc-pulse-search'), 'Agent 8')
    assertElementExists(m.container, '[data-lane-label="q8"]')
    assertElementText(m.container, '[data-pulse-stat="agents"]', '10')
    await typeText(query<HTMLInputElement>(m.container, '.lc-pulse-timeline .lc-pulse-search'), '')
    await click(query(m.container, '[data-task-chip="task-2"]'))
    assert.deepEqual(queryAll(m.container, '.lc-pulse-lane-label[data-lane-label]').map(el => el.dataset.laneLabel), ['q2', 'q3'])
    assert.ok(textOfElement(m.container, '.lc-pulse-timeline .lc-card-sub').includes('1/1 records · 2 lanes'))
    assertElementCount(m.container, '[data-quiet-lane]', 0)
    await click(query(m.container, '.lc-pulse-task-filter'))
    await click(query(m.container, '[data-quiet-lane] button'))
    assert.ok(textOfElement(m.container, '.lc-pulse-quiet').includes(DICT_EN['fleet.pulse.hideQuiet']))
    await click(query(m.container, '[data-task-chip="task-2"]'))
    assertElementCount(m.container, '.lc-pulse-quiet', 0)
    await click(query(m.container, '.lc-pulse-task-filter'))
    assertElementCount(m.container, '.lc-pulse-quiet', 1)
    await click(queryAll(m.container, '.lc-agents-tools .lc-gran-btn')[1])
    assert.deepEqual(queryAll(m.container, '.lc-pulse-lane-label[data-lane-label]').map(el => el.dataset.laneLabel), ['q0', 'q1'])
    assertElementCount(m.container, '[data-quiet-lane]', 0)
    assertElementCount(m.container, '.lc-pulse-quiet', 0)
    await m.unmount()
    ctx.dispose()
  })

  test('loads a clipped event in full once and keeps the complete detail on reopen', async () => {
    const snapshot = {
      byId: {
        'full-root': { displayTitle: 'Main Agent', running: true, updatedAt: 10 },
        'full-w1': { parentId: 'full-root', origin: 'subagent', running: false, updatedAt: 8, projectionValues: { subagent: { mode: 'continuable', label: 'full-worker' } } },
      },
    }
    const fulls: Array<(value: unknown) => void> = []
    vi.stubGlobal('fetch', (_url: unknown, init: { body: string }) => {
      const body = JSON.parse(init.body) as { sessionId: string; full?: boolean }
      if (body.full === true) return new Promise(resolve => { fulls.push(resolve) })
      const value = body.sessionId === 'full-w1'
        ? { messages: [{ seq: 1, time: 1000, kind: 'relay', from: 'full-root', text: 'excerpt…', clipped: true }], truncated: true }
        : { messages: [], truncated: false }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value }) } as Response)
    })
    const ctx = new TestClientCtx({ services: { sessions: { list: { getSnapshot: () => snapshot, subscribe: () => () => {} } } } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'full-root', useProjection: projectionsFor(richTimeline()) }))
    await settleEvents(m, 1)
    await click(query(m.container, '.lc-pulse-event'))
    assert.ok(textOfElement(m.container, '.lc-pulse-inspector').includes('excerpt…'))
    assert.equal(fulls.length, 1)
    fulls[0]({
      ok: true,
      json: () => Promise.resolve({
        ok: true,
        value: { messages: [{ seq: 1, time: 1000, kind: 'relay', from: 'full-root', text: 'the complete event body' }], truncated: false },
      }),
    })
    await until(() => textOfElement(m.container, '.lc-pulse-inspector').includes('the complete event body'), 'full event never landed')
    await click(query(m.container, '.lc-comms-hit'))
    assert.ok(textOfElement(m.container, '.lc-pulse-inspector').includes('the complete event body'))
    await click(query(m.container, '.lc-comms-hit'))
    assert.ok(textOfElement(m.container, '.lc-pulse-inspector').includes('the complete event body'))
    assert.equal(fulls.length, 1)
    await click(query(m.container, '.lc-comms-detail-close'))
    assert.ok(textOfElement(m.container, '.lc-pulse-inspector').includes('the complete event body'))
    await m.unmount()
    ctx.dispose()
  })

  test('upgrades a focused delegation to its full prompt and reply', async () => {
    const snapshot = {
      byId: {
        'task-root': { displayTitle: 'Main Agent', running: false, updatedAt: 10 },
        'task-w1': { parentId: 'task-root', origin: 'subagent', running: false, updatedAt: 8, projectionValues: { subagent: { mode: 'one-shot', label: 'task-worker' }, subagentTiming: { lastTurnCompleted: true } } },
      },
    }
    const fulls: Array<(value: unknown) => void> = []
    const opened: string[] = []
    vi.stubGlobal('fetch', (_url: unknown, init: { body: string }) => {
      const body = JSON.parse(init.body) as { sessionId: string; full?: boolean }
      if (body.full === true) return new Promise(resolve => { fulls.push(resolve) })
      const value = body.sessionId === 'task-w1'
        ? { initialPrompt: 'Inspect the…', lastReply: { time: 1000, text: 'Three of…' }, messages: [], truncated: true }
        : { messages: [], truncated: false }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value }) } as Response)
    })
    const ctx = new TestClientCtx({ services: { sessions: { list: { getSnapshot: () => snapshot, subscribe: () => () => {} } }, uiWorkspace: { openSession: (id: string) => { opened.push(id) } } } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'task-root', useProjection: projectionsFor(richTimeline()) }))
    await until(() => textOfElement(m.container, '[data-task="task-w1"]').includes('latest turn complete'), 'delegation state never landed')
    await click(query(m.container, '[data-task="task-w1"] .lc-pulse-work-focus'))
    assert.equal(fulls.length, 1)
    assert.ok(textOfElement(m.container, '[data-task="task-w1"]').includes('Inspect the…'))
    fulls[0]({
      ok: true,
      json: () => Promise.resolve({
        ok: true,
        value: { initialPrompt: 'Inspect the complete schema.', lastReply: { time: 1000, text: 'Three of three checks passed.' }, messages: [], truncated: false },
      }),
    })
    await until(() => textOfElement(m.container, '[data-task="task-w1"]').includes('Three of three checks passed.'), 'full delegation reply never landed')
    assert.ok(textOfElement(m.container, '[data-task="task-w1"]').includes('Inspect the complete schema.'))
    const detail = query(m.container, '[data-task="task-w1"] .lc-pulse-work-detail')
    assertElementTexts(detail, '.lc-ts-card .lc-gran-btn', [DICT_EN['rich.raw'], DICT_EN['rich.md'], DICT_EN['rich.raw'], DICT_EN['rich.md']])
    assertElementCount(detail, '.lc-rich-copy', 2)
    assertElementCount(detail, '.lc-find-btn', 2)
    const actions = queryAll(m.container, '[data-task="task-w1"] .lc-pulse-work-actions button')
    await click(actions[0])
    await click(actions[1])
    assert.deepEqual(opened, ['task-w1', 'task-w1'])
    await m.unmount()
    ctx.dispose()
  })

  test('treats non-team subagents as compact delegations rather than member cards', async () => {
    stubFleetRoute()
    const ctx = new TestClientCtx({ services: { sessions: familySessions(null) } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    assertElementText(m.container, '[data-pulse-stat="agents"]', '3')
    assertElementText(m.container, '[data-pulse-stat="tasks"]', '2')
    assertElementCount(m.container, '.lc-pulse-work-item', 2)
    assertElementExists(m.container, '[data-task="w1"]')
    assertElementExists(m.container, '[data-task="w2"]')
    assert.ok(textOfElement(m.container, '[data-task="w2"]').includes(DICT_EN['fleet.pulse.latestTurn']))
    assert.ok(!textOfElement(m.container, '[data-task="w2"]').includes(DICT_EN['fleet.task.completed']))
    const agentItem = query(m.container, '[data-task="w2"]')
    await act(async () => { agentItem.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    assert.ok(!agentItem.className.includes('lc-pulse-work-task-hover'))
    await act(async () => { agentItem.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
    await click(query(m.container, '[data-task="w2"] .lc-pulse-work-focus'))
    assert.ok(textOfElement(m.container, '[data-task="w2"]').includes(DICT_EN['fleet.pulse.delegation']))
    await m.unmount()
    ctx.dispose()
  })

  test('keeps unowned team work actionable without inventing an agent owner', async () => {
    stubFleetRoute()
    const team = {
      members: TEAM.members,
      tasks: [{ id: 'free', subject: 'Claimable research', description: 'Anyone can claim this.', status: 'pending', blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [] }],
    }
    const ctx = new TestClientCtx({ services: { sessions: familySessions(team) } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    assert.ok(textOfElement(m.container, '.lc-pulse-work-unowned').includes(DICT_EN['fleet.taskUnowned']))
    await click(query(m.container, '[data-task="free"] .lc-pulse-work-focus'))
    assertTextIncludesAll(textOfElement(m.container, '[data-task="free"]'), ['Anyone can claim this.', DICT_EN['fleet.taskReady']], 'the unowned task carries its description and ready state')
    assertElementCount(m.container, '[data-task="free"] .lc-pulse-work-actions', 0)
    await m.unmount()
    ctx.dispose()
  })

  test('an in-place session switch removes all previous traffic', async () => {
    stubFleetRoute()
    let snapshot: unknown = {
      byId: {
        root: { displayTitle: 'Main Agent', running: true, updatedAt: 10, projectionValues: { agentTeam: TEAM } },
        w1: { parentId: 'root', origin: 'subagent', running: true, updatedAt: 8, projectionValues: { subagent: { mode: 'continuable', label: 'worker-bee' } } },
        w2: { parentId: 'root', origin: 'subagent', running: false, updatedAt: 6, projectionValues: { subagent: { mode: 'one-shot', label: 'side-quest' } } },
      },
    }
    const listeners = new Set<() => void>()
    const face = {
      list: {
        getSnapshot: () => snapshot,
        subscribe: (fn: () => void) => {
          listeners.add(fn)
          return () => { listeners.delete(fn) }
        },
      },
    }
    const ctx = new TestClientCtx({ services: { sessions: face } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await settleEvents(m)
    await click(queryAll<HTMLButtonElement>(m.container, '.lc-agents-tools .lc-gran-btn')[1])
    assertElementAttribute(m.container, '.lc-agents-tools .lc-gran-btn:last-child', 'aria-pressed', 'true')
    snapshot = { byId: { solo: { displayTitle: 'Solo', running: false, updatedAt: 1 } } }
    for (const listener of listeners) listener()
    await m.update(h(View, { sessionId: 'solo', useProjection: projectionsFor(richTimeline()) }))
    await until(() => queryAll(m.container, '.lc-pulse-event').length === 0, 'old-session traffic contaminated solo')
    assertElementText(m.container, '[data-pulse-stat="agents"]', '1')
    assertElementAttribute(m.container, '.lc-agents-tools .lc-gran-btn:first-child', 'aria-pressed', 'true')
    await m.unmount()
    ctx.dispose()
  })

  test('complete history backfills beyond the preview cap without any user action', async () => {
    stubRowRects('lc-comms-event', () => 60, 4)
    const total = 245
    const snapshot = {
      byId: {
        'hist-root': { displayTitle: 'Main Agent', running: false, updatedAt: 10 },
        'hist-w1': { parentId: 'hist-root', origin: 'subagent', running: false, updatedAt: 8, projectionValues: { subagent: { mode: 'continuable', label: 'history-worker' } } },
      },
    }
    const messages = Array.from({ length: total }, (_, index) => ({ seq: index + 1, time: 1000 + index, kind: 'relay', from: 'hist-root', text: `event ${index + 1}` }))
    vi.stubGlobal('fetch', (_url: unknown, init: { body: string }) => {
      const body = JSON.parse(init.body) as { sessionId: string; history?: boolean }
      const value = body.sessionId === 'hist-w1'
        ? { messages: body.history === true ? messages : messages.slice(0, 80), messagesTotal: total, truncated: true }
        : { messages: [], truncated: false }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value }) } as Response)
    })
    const ctx = new TestClientCtx({ services: { sessions: { list: { getSnapshot: () => snapshot, subscribe: () => () => {} } } } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'hist-root', useProjection: projectionsFor(richTimeline()) }))
    await until(() => query(m.container, '[data-pulse-stat="messages"]').textContent === String(total), 'complete history never backfilled')
    assert.ok(textOfElement(m.container, '.lc-pulse-timeline .lc-card-sub').includes(`${total}/${total}`), 'the exact family record total reaches the summary chip')
    assert.ok(queryAll(m.container, '.lc-pulse-event').length < total, 'the timeline DOM stays windowed')
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
    const sequence = query(m.container, '[data-sequence-scroller]')
    Object.defineProperty(sequence, 'clientWidth', { configurable: true, value: 256 })
    sequence.scrollLeft = 640
    await act(async () => { sequence.dispatchEvent(new Event('scroll')) })
    await until(() => queryAll(m.container, '.lc-pulse-event').length < total, 'sequence window never bounded the DOM')
    assert.ok(query(m.container, '.lc-pulse-track-stack').style.width.includes('7856px'))
    const list = query(m.container, '.lc-pulse-event-list')
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 256 })
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
    list.scrollTop = 640
    await act(async () => { list.dispatchEvent(new Event('scroll')) })
    await until(() => queryAll(m.container, '.lc-comms-event').length < total, 'event window never bounded the DOM')
    await click(query(m.container, '.lc-pulse-event-list .lc-comms-hit'))
    assertElementExists(m.container, '.lc-pulse-inspector .lc-comms-detail')
    assert.ok(queryAll(m.container, '.lc-comms-event').length < total)
    assert.ok(queryAll(m.container, '.lc-pulse-event').length < total)
    assert.ok(sequence.scrollLeft > 0)
    assertElementText(m.container, '[data-pulse-stat="messages"]', String(total))
    await m.unmount()
    ctx.dispose()
  })

  test('preview details remain visible when complete-history reads fail', async () => {
    const snapshot = {
      byId: {
        'preview-root': { displayTitle: 'Main Agent', running: false, updatedAt: 10 },
        'preview-w1': { parentId: 'preview-root', origin: 'subagent', running: false, updatedAt: 8, projectionValues: { subagent: { mode: 'continuable', label: 'preview-worker' } } },
      },
    }
    vi.stubGlobal('fetch', (_url: unknown, init: { body: string }) => {
      const body = JSON.parse(init.body) as { sessionId: string; history?: boolean }
      const value = body.history === true ? null : body.sessionId === 'preview-w1'
        ? { messages: [{ seq: 1, time: 1000, kind: 'relay', from: 'preview-root', text: 'preview event' }], truncated: false }
        : { messages: [], truncated: false }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value }) } as Response)
    })
    const ctx = new TestClientCtx({ services: { sessions: { list: { getSnapshot: () => snapshot, subscribe: () => () => {} } } } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'preview-root', useProjection: projectionsFor(richTimeline()) }))
    await until(() => queryAll(m.container, '.lc-pulse-event').length === 1, 'preview fallback never landed')
    assert.ok(text(m.container).includes('preview event'))
    await m.unmount()
    ctx.dispose()
  })

  test('failed detail reads leave team work standing and settle to an empty stream', async () => {
    const team = {
      members: [
        { id: 'cold-root', name: 'lead', role: 'lead', phase: 'active' },
        { id: 'cold-w1', name: 'cold-worker', role: 'teammate', phase: 'active' },
      ],
      tasks: [],
    }
    const snapshot = {
      byId: {
        'cold-root': { displayTitle: 'Cold Lead', running: false, updatedAt: 3, projectionValues: { agentTeam: team } },
        'cold-w1': { parentId: 'cold-root', origin: 'subagent', running: false, updatedAt: 2, projectionValues: { subagent: { mode: 'one-shot', label: 'cold-worker' } } },
      },
    }
    vi.stubGlobal('fetch', () => Promise.resolve({ ok: false, status: 503 } as Response))
    const ctx = new TestClientCtx({ services: { sessions: { list: { getSnapshot: () => snapshot, subscribe: () => () => {} } } } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'cold-root', useProjection: projectionsFor(richTimeline()) }))
    assert.ok(text(m.container).includes('cold-worker'))
    await until(() => textOfElement(m.container, '.lc-pulse-events').includes(DICT_EN['fleet.comms.empty']), 'failed reads never settled')
    await m.unmount()
    ctx.dispose()
  })

  test('serves a direct team projection without a family forest and localizes the mission header', async () => {
    vi.stubGlobal('fetch', (_url: unknown, init: { body: string }) => {
      const body = JSON.parse(init.body) as { sessionId: string }
      const value = body.sessionId === 'w1'
        ? {
          messages: [
            { seq: 1, time: 1000, kind: 'relay', from: 'root', text: 'first note' },
            { seq: 2, time: 2000, kind: 'relay', from: 'root', text: 'second note' },
          ],
          truncated: false,
        }
        : { messages: [], truncated: false }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value }) } as Response)
    })
    const ctx = new TestClientCtx({ services: {} })
    const View = makeView(ctx, 'zh')
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline(), { agentTeam: TEAM }) }))
    assert.ok(textOfElement(m.container, '.lc-pulse-header').includes(DICT_ZH['fleet.pulse.title']))
    assertElementText(m.container, '[data-pulse-stat="agents"]', '3')
    assertElementText(m.container, '[data-pulse-stat="tasks"]', '2')
    assertElementCount(m.container, '.lc-pulse-work-item', 2)
    await until(() => queryAll(m.container, '.lc-pulse-event').length === 2, 'direct projection events never landed')
    assertElementText(m.container, '[data-pulse-stat="running"]', '—')
    assert.ok(textOfElement(m.container, '[data-owner-group="id:w1"] .lc-pulse-work-group-head').includes(DICT_ZH['fleet.pulse.statusUnknown']))
    assert.ok(textOfElement(m.container, '[data-task="task-1"] .lc-pulse-work-identity').includes(DICT_ZH['fleet.pulse.statusUnknown']))
    await click(query(m.container, '[data-task="task-1"] .lc-pulse-work-focus'))
    assert.ok(textOfElement(m.container, '[data-task="task-1"] .lc-pulse-work-detail').includes(DICT_ZH['fleet.pulse.statusUnknown']))
    await m.unmount()
    ctx.dispose()
  })

  test('keeps moderate fleets complete and measures windows only for very large lane sets', async () => {
    const observers: { callback: ResizeObserverCallback; elements: Set<Element> }[] = []
    vi.stubGlobal('ResizeObserver', class {
      readonly elements = new Set<Element>()
      constructor(readonly callback: ResizeObserverCallback) { observers.push(this) }
      observe(el: Element): void { this.elements.add(el) }
      unobserve(el: Element): void { this.elements.delete(el) }
      disconnect(): void { this.elements.clear() }
    })
    const snapshotOf = (count: number): unknown => ({
      byId: Object.fromEntries(Array.from({ length: count }, (_, index) => {
        const id = index === 0 ? 'root' : `large-${index}`
        return [id, {
          ...(index > 0 ? { parentId: 'root', origin: 'subagent' } : {}),
          displayTitle: `Agent ${index}`,
          running: true,
          updatedAt: 300 - index,
          projectionValues: index > 0 ? { subagent: { mode: 'one-shot', label: `Agent ${index}` } } : {},
        }]
      })),
    })
    vi.stubGlobal('fetch', (_url: unknown, init: { body: string }) => {
      const body = JSON.parse(init.body) as { sessionId?: string; ids?: string[] }
      if (body.ids !== undefined) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value: {} }) } as Response)
      }
      const sessionId = body.sessionId as string
      const index = Number(sessionId.slice(6))
      const value = Number.isInteger(index) && index > 0
        ? { messages: [], delegations: [{ seq: 1, time: 1000 + index, to: sessionId, mode: 'continuable', label: `Task ${index}` }], truncated: false }
        : { messages: [], truncated: false }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value }) } as Response)
    })
    let snapshot = snapshotOf(148)
    const listeners = new Set<() => void>()
    const face = {
      list: {
        getSnapshot: (): unknown => snapshot,
        subscribe: (fn: () => void): (() => void) => {
          listeners.add(fn)
          return () => { listeners.delete(fn) }
        },
      },
    }
    const ctx = new TestClientCtx({ services: { sessions: face } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await until(() => queryAll(m.container, '.lc-pulse-event').length === 147, 'moderate history never landed')
    const scroller = query(m.container, '[data-sequence-scroller]')
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, value: 200 },
      clientWidth: { configurable: true, value: 200 },
    })
    scroller.scrollTop = 1900
    await act(async () => { scroller.dispatchEvent(new Event('scroll')) })
    assertElementCount(m.container, '[data-lane-label]', 148)
    assertElementCount(m.container, '.lc-pulse-event', 147)
    await act(async () => {
      snapshot = snapshotOf(242)
      for (const listener of listeners) listener()
    })
    await until(() => textOfElement(m.container, '.lc-pulse-timeline .lc-card-sub').includes('241/241'), 'large history never landed')
    await act(async () => { scroller.dispatchEvent(new Event('scroll')) })
    assert.ok(queryAll(m.container, '[data-lane-label]').length < 100)
    assert.ok(queryAll(m.container, '.lc-pulse-event').length < 241)
    assertElementExists(m.container, '[data-lane-label="large-30"]')
    await act(async () => {
      for (const observer of observers) {
        if (observer.elements.has(scroller)) observer.callback([], {} as ResizeObserver)
      }
    })
    assertElementExists(m.container, '[data-lane-label="large-30"]')
    await m.unmount()
    ctx.dispose()
  })

  test('jumps each lane to its agent session or the current session Context view', async () => {
    stubFleetRoute()
    const opened: string[] = []
    const sidebarOpened: string[] = []
    const ctx = new TestClientCtx({
      services: {
        sessions: familySessions(),
        uiWorkspace: { openSession: (id: string) => { opened.push(id) } },
        sidebarRight: { openTab: (kind: string) => { sidebarOpened.push(kind) } },
      },
    })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    const lane = query(m.container, '[data-lane-label="w2"]')
    assertElementCount(lane, 'button', 2)
    await click(query(lane, '[aria-label="Open session"]'))
    assert.deepEqual(opened, ['w2'])
    const tab = document.createElement('button')
    tab.setAttribute('role', 'tab')
    tab.textContent = DICT_EN['tab.context']
    let tabClicks = 0
    tab.addEventListener('click', () => { tabClicks += 1 })
    document.body.append(tab)
    const selfLane = query(m.container, '[data-lane-label="root"]')
    try {
      assertElementCount(selfLane, 'button', 2)
      await click(query(selfLane, '[aria-label="Open session"]'))
      assert.equal(tabClicks, 1)
      assert.deepEqual(sidebarOpened, [])
    } finally {
      tab.remove()
    }
    await click(query(selfLane, '[aria-label="Open session"]'))
    assert.deepEqual(sidebarOpened, ['dsh-context'])
    assert.deepEqual(opened, ['w2'])
    await m.unmount()
    ctx.dispose()

    const sidebar: Array<{ address: string; options: unknown }> = []
    const sidebarCtx = new TestClientCtx({
      services: {
        sessions: familySessions(),
        sidebarRight: { openResource: (address: string, options?: unknown) => { sidebar.push({ address, options }) } },
      },
    })
    const SidebarView = makeView(sidebarCtx)
    const sidebarMount = await mount(h(SidebarView, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await click(query(query(sidebarMount.container, '[data-task="w2"]'), '.lc-pulse-work-focus'))
    await click(queryAll(sidebarMount.container, '[data-task="w2"] .lc-pulse-work-actions button')[0])
    assert.deepEqual(sidebar, [{ address: 'dsh-resource://subagentchat/session/w2?parent=root&mode=one-shot', options: { kind: 'subagentchat', preferNewPane: true } }])
    await sidebarMount.unmount()
    sidebarCtx.dispose()
  })

  test('opens each event message as markdown and resets the rich tools when the event changes', async () => {
    stubFleetRoute()
    const ctx = new TestClientCtx({ services: { sessions: familySessions() } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await settleEvents(m)
    const modes = (): Array<[string, boolean]> => queryAll(m.container, '.lc-pulse-inspector .lc-comms-detail-tools .lc-gran-btn')
      .map(button => [text(button), button.classList.contains('lc-gran-on')])
    assert.deepEqual(modes(), [[DICT_EN['rich.raw'], false], [DICT_EN['rich.md'], true]])
    await click(query(m.container, '.lc-pulse-inspector .lc-comms-detail-tools .lc-gran-btn'))
    assertElementExists(m.container, '.lc-pulse-inspector .lc-ts-line')
    await click(query(m.container, '.lc-pulse-inspector .lc-comms-detail-tools .lc-find-btn'))
    assertElementCount(m.container, '.lc-pulse-inspector .lc-find', 1)
    const events = queryAll(m.container, '.lc-pulse-event-list .lc-comms-hit')
    assert.ok(events.length >= 2)
    await click(events[1])
    assert.deepEqual(modes(), [[DICT_EN['rich.raw'], false], [DICT_EN['rich.md'], true]])
    assertElementCount(m.container, '.lc-pulse-inspector .lc-ts-line', 0)
    assertElementCount(m.container, '.lc-pulse-inspector .lc-find', 0)
    await m.unmount()
    ctx.dispose()
  })
})
