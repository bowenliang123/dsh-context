// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act, createElement as h} from 'react'
import {afterEach, describe, test, vi} from 'vitest'
import {makeAgentHeads} from '../../../src/client/agentHeads'
import {makeFleetView} from '../../../src/client/components/fleetView'
import {DICT_EN} from '../../../src/client/i18n'
import {createContextSettings, type ContextSettings, type SettingsScopeLike} from '../../../src/client/settings'
import {resetTimelineDetailStores} from '../../../src/client/timelineSource'
import {TestClientCtx, asClientCtx} from '../helpers/harness'
import {assertElementAttribute, assertElementCount, click, makeKit, mount, query, queryAll, textOfElement, typeText, until} from '../helpers/kit'
import {projectionsFor, richTimeline} from './contextViewHarness'

const TEAM = {
  members: [
    {id: 'root', name: 'lead', role: 'lead', phase: 'active'},
    {id: 'w1', name: 'worker-bee', role: 'teammate', phase: 'active'},
    {id: 'w9', name: 'ghost-nine', role: 'teammate', phase: 'active'},
  ],
  tasks: [
    {
      id: 'task-1',
      revision: 1,
      subject: 'schema parsing',
      description: 'Parse it.',
      status: 'pending',
      ownerName: 'worker-bee',
      blockedBy: ['task-0', 'task-missing'],
      writeScopes: ['src/'],
      ready: false,
      writeScopeWarnings: ['overlap warning'],
    },
    {id: 'task-0', revision: 1, subject: 'schema research', description: 'Research it.', status: 'completed', ownerName: 'lead', blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: []},
  ],
  failure: 'invalid revision',
}

function familySessions() {
  const snapshot = {
    byId: {
      root: {displayTitle: 'Main Agent', running: true, updatedAt: 10, projectionValues: {agentTeam: TEAM}},
      w1: {parentId: 'root', origin: 'subagent', running: true, updatedAt: 8, projectionValues: {subagent: {mode: 'continuable', label: 'worker-bee'}}},
      w2: {parentId: 'root', origin: 'subagent', running: false, updatedAt: 6, projectionValues: {subagent: {mode: 'one-shot', label: 'side-quest'}, subagentTiming: {lastTurnCompleted: true}}},
    },
  }
  return {list: {getSnapshot: (): unknown => snapshot, subscribe: (): (() => void) => () => {}}}
}

function makeView(ctx: TestClientCtx, settings?: ContextSettings) {
  return makeFleetView(asClientCtx(ctx), makeKit('en'), makeAgentHeads(), settings)
}

function stubFamilyFetch(): void {
  vi.stubGlobal('fetch', (_url: unknown, init: {body: string}) => {
    const {sessionId} = JSON.parse(init.body) as {sessionId: string}
    const value =
      sessionId === 'w1'
        ? {
            messages: [
              {seq: 1, time: 1000, kind: 'relay', from: 'root', text: 'Parse the schema'},
              {seq: 2, time: 2000, kind: 'relay', from: 'w2', text: 'Handoff from a finished worker'},
            ],
            truncated: false,
          }
        : sessionId === 'root'
          ? {messages: [{seq: 1, time: 3000, kind: 'relay', from: 'w1', text: 'Report back'}], truncated: false}
          : {messages: [], truncated: false}
    return Promise.resolve({ok: true, json: () => Promise.resolve({ok: true, value})} as Response)
  })
}

function laneLabelsOf(container: HTMLElement): (string | undefined)[] {
  return queryAll(container, '.lc-pulse-lane-label[data-lane-label]').map(el => el.dataset.laneLabel)
}

function granOf(container: HTMLElement): HTMLButtonElement[] {
  return queryAll(container, '.lc-agents-tools .lc-gran-btn')
}

function settingsScopeOf(): SettingsScopeLike & {emit: (snapshot: {status: string; value: unknown; writable: boolean}) => void} {
  let snapshot: {status: string; value: unknown; writable: boolean} = {status: 'loading', value: {}, writable: true}
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set: () => Promise.resolve(),
    emit: next => {
      snapshot = next
      for (const listener of listeners) listener()
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetTimelineDetailStores()
})

describe('Fleet running filter', () => {
  test('prefers the running filter on mount when the fleet agent filter setting is running', async () => {
    stubFamilyFetch()
    const sessions = familySessions()
    const ctx = new TestClientCtx({services: {sessions}})
    const settings = createContextSettings()
    settings.set('fleetAgentFilter', 'running')
    const View = makeView(ctx, settings)
    const m = await mount(h(View, {sessionId: 'root', useProjection: projectionsFor(richTimeline())}))
    await until(() => queryAll(m.container, '.lc-pulse-event').length === 2 && laneLabelsOf(m.container).length === 2, 'timeline events never landed')
    assertElementAttribute(m.container, '.lc-agents-tools .lc-gran-btn:last-child', 'aria-pressed', 'true')
    assert.deepEqual(laneLabelsOf(m.container), ['root', 'w1'])
    await click(granOf(m.container)[0])
    assertElementAttribute(m.container, '.lc-agents-tools .lc-gran-btn:first-child', 'aria-pressed', 'true')
    assert.deepEqual(laneLabelsOf(m.container), ['root', 'w1', 'w2', 'w9'])
    assertElementCount(m.container, '.lc-pulse-event', 3)
    await m.unmount()
    ctx.dispose()
  })

  test('adopts the running default when settings become ready after mount and keeps manual picks', async () => {
    stubFamilyFetch()
    const sessions = familySessions()
    const snapshot = sessions.list.getSnapshot() as {byId: Record<string, {running: boolean}>}
    snapshot.byId.root.running = false
    const ctx = new TestClientCtx({services: {sessions}})
    const settings = createContextSettings()
    const scope = settingsScopeOf()
    const detach = settings.attach(scope)
    const View = makeView(ctx, settings)
    const m = await mount(h(View, {sessionId: 'root', useProjection: projectionsFor(richTimeline())}))
    await until(() => queryAll(m.container, '.lc-pulse-event').length === 3, 'timeline events never landed')
    assert.deepEqual(laneLabelsOf(m.container), ['root', 'w1', 'w2', 'w9'])
    assertElementAttribute(m.container, '.lc-agents-tools .lc-gran-btn:first-child', 'aria-pressed', 'true')
    await act(async () => {
      scope.emit({status: 'ready', value: {fleetAgentFilter: 'running'}, writable: true})
    })
    await until(() => queryAll(m.container, '.lc-pulse-event').length === 2 && laneLabelsOf(m.container).length === 2, 'running default never applied')
    assertElementAttribute(m.container, '.lc-agents-tools .lc-gran-btn:last-child', 'aria-pressed', 'true')
    assert.deepEqual(laneLabelsOf(m.container), ['root', 'w1'])
    await click(granOf(m.container)[0])
    assertElementCount(m.container, '.lc-pulse-event', 3)
    await act(async () => {
      scope.emit({status: 'ready', value: {fleetAgentFilter: 'all'}, writable: true})
      scope.emit({status: 'ready', value: {fleetAgentFilter: 'running'}, writable: true})
    })
    assertElementAttribute(m.container, '.lc-agents-tools .lc-gran-btn:first-child', 'aria-pressed', 'true')
    assertElementCount(m.container, '.lc-pulse-event', 3)
    await m.unmount()
    detach()
    ctx.dispose()
  })

  test('syncs the Agent Network running filter to collaboration lanes and records', async () => {
    stubFamilyFetch()
    const sessions = familySessions()
    const snapshot = sessions.list.getSnapshot() as {byId: Record<string, {running: boolean}>}
    snapshot.byId.root.running = false
    const ctx = new TestClientCtx({services: {sessions}})
    const View = makeView(ctx)
    const m = await mount(h(View, {sessionId: 'root', useProjection: projectionsFor(richTimeline())}))
    await until(() => queryAll(m.container, '.lc-pulse-event').length === 3, 'timeline events never landed')
    assert.deepEqual(laneLabelsOf(m.container), ['root', 'w1', 'w2', 'w9'])
    await click(granOf(m.container)[1])
    assertElementAttribute(m.container, '.lc-agents-tools .lc-gran-btn:last-child', 'aria-pressed', 'true')
    assert.deepEqual(laneLabelsOf(m.container), ['root', 'w1'])
    assertElementCount(m.container, '.lc-pulse-event', 2)
    assert.ok(textOfElement(m.container, '.lc-pulse-timeline .lc-card-sub').includes('2/3 records · 2 lanes'))
    assertElementCount(m.container, '[data-quiet-lane]', 0)
    const search = (): HTMLInputElement => query(m.container, '.lc-pulse-timeline .lc-pulse-search')
    await typeText(search(), 'side-quest')
    assertElementCount(m.container, '.lc-pulse-lane-label[data-lane-label]', 0)
    assert.ok(textOfElement(m.container, '.lc-pulse-timeline').includes(DICT_EN['fleet.pulse.noLaneMatch']))
    await typeText(search(), 'worker')
    assert.deepEqual(laneLabelsOf(m.container), ['root', 'w1'])
    await typeText(search(), '')
    await click(query(m.container, '.lc-pulse-lane-agent[data-agent="w1"]'))
    assertElementAttribute(m.container, '.lc-pulse-lane-agent[data-agent="w1"]', 'aria-pressed', 'true')
    assert.deepEqual(laneLabelsOf(m.container), ['root', 'w1'])
    await click(query(m.container, '.lc-pulse-lane-agent[data-agent="w1"]'))
    await click(query(m.container, '[data-task-chip="task-1"]'))
    assertElementCount(m.container, '.lc-pulse-event', 1)
    assert.deepEqual(laneLabelsOf(m.container), ['root', 'w1'])
    await click(query(m.container, '.lc-pulse-task-filter'))
    assertElementCount(m.container, '.lc-pulse-event', 2)
    await click(granOf(m.container)[0])
    assert.deepEqual(laneLabelsOf(m.container), ['root', 'w1', 'w2', 'w9'])
    assertElementCount(m.container, '.lc-pulse-event', 3)
    await m.unmount()
    ctx.dispose()
  })
})
