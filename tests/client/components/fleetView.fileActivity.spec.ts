// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h } from 'react'
import { afterEach, describe, test, vi } from 'vitest'
import { makeAgentHeads } from '../../../src/client/agentHeads'
import { makeFleetView } from '../../../src/client/components/fleetView'
import { resetFleetFileActivityCache } from '../../../src/client/fleetFileActivity'
import { createContextSettings } from '../../../src/client/settings'
import { resetTimelineDetailStores } from '../../../src/client/timelineSource'
import type { FileOpRecord } from '../../../src/shared/types'
import { TestClientCtx, asClientCtx } from '../helpers/harness'
import { assertElementAttribute, assertElementCount, click, makeKit, mount, query, queryAll, text, textOfElement, until } from '../helpers/kit'
import { projectionsFor, richTimeline } from './contextViewHarness'

const TEAM = {
  members: [
    { id: 'root', name: 'lead', role: 'lead', phase: 'active' },
    { id: 'w1', name: 'worker-bee', role: 'teammate', phase: 'active' },
  ],
  tasks: [
    { id: 'task-1', subject: 'schema parsing', description: 'Parse it.', status: 'pending', ownerName: 'worker-bee', blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [] },
    { id: 'task-0', subject: 'schema research', description: 'Research it.', status: 'completed', ownerName: 'lead', blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [] },
  ],
}

const OPS: Record<string, FileOpRecord[]> = {
  root: [
    { seq: 1, path: 'src/a.ts', kind: 'read', tool: 'read', time: 1000, err: false, added: 0, removed: 0 },
    { seq: 2, path: 'src/b.ts', kind: 'write', tool: 'edit', time: 5000, err: false, added: 3, removed: 1 },
  ],
  w1: [
    { seq: 1, path: 'src/a.ts', kind: 'read', tool: 'read', time: 2000, err: false, added: 0, removed: 0 },
    { seq: 2, path: 'src/a.ts', kind: 'write', tool: 'write', time: 3000, err: false, added: 2, removed: 0 },
  ],
  w2: [{ seq: 1, path: 'src/c.ts', kind: 'search', tool: 'grep', time: 1500, err: false, added: 0, removed: 0, detail: 'pattern' }],
}

const MESSAGES = { w1: [{ seq: 1, time: 2000, kind: 'relay' as const, from: 'root', text: 'work' }] }

function makeSnapshot(overrides: { w1Revision?: number } = {}) {
  return {
    byId: {
      root: { displayTitle: 'Main Agent', running: false, updatedAt: 10, cwd: '/repo', projectionValues: { agentTeam: TEAM } },
      w1: {
        parentId: 'root',
        origin: 'subagent',
        running: false,
        updatedAt: 8,
        cwd: '/repo',
        projectionValues: {
          subagent: { mode: 'continuable', label: 'worker-bee' },
          ...(overrides.w1Revision === undefined ? {} : { contextTimeline: { ...richTimeline(), detailRev: overrides.w1Revision } }),
        },
      },
      w2: { parentId: 'root', origin: 'subagent', running: false, updatedAt: 6, cwd: '/repo', projectionValues: { subagent: { mode: 'one-shot', label: 'side-quest' } } },
    },
  }
}

function sessionsOf(snapshot: () => unknown) {
  const listeners = new Set<() => void>()
  return {
    listeners,
    face: {
      list: {
        getSnapshot: snapshot,
        subscribe: (fn: () => void) => {
          listeners.add(fn)
          return () => {
            listeners.delete(fn)
          }
        },
      },
    },
  }
}

function stubRoutes(options: { factFailures?: Set<string> } = {}) {
  const factsCalls: string[] = []
  vi.stubGlobal('fetch', (url: unknown, init?: { body?: string }) => {
    const target = String(url)
    const body = JSON.parse(init?.body ?? '{}') as { sessionId?: string; batch?: { ids: string[] }; parts?: string[] }
    const reply = (value: unknown): Promise<Response> => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value }) } as Response)
    if (target.includes('facts')) {
      const sessionId = body.sessionId ?? ''
      if (body.parts?.includes('series') !== true) factsCalls.push(sessionId)
      if (options.factFailures?.has(sessionId) === true) return Promise.resolve({ ok: false, status: 503 } as Response)
      return reply({ rev: 1, live: true, parts: { files: { fileOps: OPS[sessionId] ?? [] }, nodes: { nodes: [], archive: [], droppedNodes: 0 } } })
    }
    if (target.includes('fleet') && body.batch !== undefined) {
      const rows = Object.fromEntries(body.batch.ids.map(id => [id, { messages: MESSAGES[id as keyof typeof MESSAGES] ?? [], truncated: false }]))
      return reply({ rows, missing: [], total: body.batch.ids.length })
    }
    return reply({ messages: MESSAGES[body.sessionId as keyof typeof MESSAGES] ?? [], truncated: false })
  })
  return factsCalls
}

function makeView(ctx: TestClientCtx, settings = createContextSettings()) {
  return makeFleetView(asClientCtx(ctx), makeKit('en'), makeAgentHeads(), settings)
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetFleetFileActivityCache()
  resetTimelineDetailStores()
})

describe('Fleet file activity card', () => {
  test('renders below event inspection, aggregates existing agent file data, and lazy-filters agents', async () => {
    const factsCalls = stubRoutes()
    const snapshot = makeSnapshot()
    const sessions = sessionsOf(() => snapshot)
    const ctx = new TestClientCtx({ services: { sessions: sessions.face } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await until(() => textOfElement(m.container, '.lc-fa-card .lc-card-sub, .lc-fa-card .lc-card-title').includes('3 files'), 'fleet files never landed')

    const events = query(m.container, '.lc-pulse-events')
    const files = query(m.container, '.lc-fa-card')
    assert.equal(query(events.nextElementSibling as HTMLElement, '.lc-fa-card'), files)
    assert.ok(text(files).includes('Fleet File Activity'))
    assert.ok(text(files).includes('+5'))
    assert.ok(text(files).includes('−1'))
    assert.deepEqual([...factsCalls].sort(), ['root', 'w1', 'w2'])
    assert.ok(factsCalls.every(id => OPS[id] !== undefined))
    assertElementCount(files, '.lc-fa-row', 3)
    assertElementCount(files, '.lc-pf-check', 0)
    assertElementCount(files, '.lc-pf-trigger', 1)

    await click(query(m.container, '.lc-pulse-lane-agent[data-agent="w1"]'))
    await until(() => textOfElement(m.container, '.lc-pf-external').includes('worker-bee'), 'external agent scope never appeared')
    assertElementCount(m.container, '.lc-pf-trigger', 0)
    assertElementCount(m.container, '.lc-pf-check', 0)
    assertElementCount(m.container, '.lc-fa-row', 1)
    assert.ok(textOfElement(m.container, '.lc-fa-card').includes('2'))
    assert.ok(textOfElement(m.container, '.lc-fa-card').includes('+2'))
    assert.equal(factsCalls.length, 3)

    await click(query(m.container, '.lc-pf-external-clear'))
    await until(() => textOfElement(m.container, '.lc-pf-trigger').includes('All agents'), 'agent scope never cleared')
    assertElementCount(m.container, '.lc-fa-row', 3)
    assert.equal(factsCalls.length, 3)

    await click(query(m.container, '.lc-pf-trigger'))
    const options = queryAll(m.container.ownerDocument.body, '.lc-pf-opt')
    const labels = options.map(option => option.textContent?.trim())
    assert.deepEqual(labels, ['Lead', 'worker-bee', 'side-quest'])
    const workerOption = options.find(option => option.textContent?.includes('worker-bee')) as HTMLElement
    const workerBox = query<HTMLInputElement>(workerOption, 'input')
    assert.equal(workerBox.checked, true)
    await click(workerBox)
    await until(() => textOfElement(m.container, '.lc-pf-trigger').includes('2 agents'), 'agent combination never applied')
    assertElementCount(m.container, '.lc-fa-row', 3)
    assert.ok(!textOfElement(m.container, '.lc-fa-card').includes('+2'))
    await m.unmount()
    ctx.dispose()
  })

  test('shows the agents behind aggregated file operations', async () => {
    stubRoutes()
    const snapshot = makeSnapshot()
    const ctx = new TestClientCtx({ services: { sessions: sessionsOf(() => snapshot).face } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await until(() => textOfElement(m.container, '.lc-fa-card .lc-card-title').includes('3 files'), 'fleet files never landed')
    const row = queryAll(m.container, '.lc-fa-row').find(candidate => candidate.title === 'src/a.ts')
    assert.ok(row !== undefined)
    const summary = query(row, '.lc-fa-agents').getAttribute('aria-label') ?? ''
    assert.ok(summary.includes('worker-bee') && summary.includes('Lead'), summary)
    await click(row)
    assert.deepEqual(
      queryAll(m.container, '.lc-fa-op-agent .lc-fa-agent-name').map(node => node.textContent),
      ['worker-bee', 'worker-bee', 'Lead'],
    )
    await m.unmount()
    ctx.dispose()
  })

  test('defers all-agent file loading until the card nears the viewport', async () => {
    const observers: { callback: IntersectionObserverCallback; targets: Element[] }[] = []
    class Observer {
      targets: Element[] = []
      constructor(readonly callback: IntersectionObserverCallback) {
        observers.push(this)
      }
      observe(target: Element): void {
        this.targets.push(target)
      }
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
    }
    vi.stubGlobal('IntersectionObserver', Observer)
    const factsCalls = stubRoutes()
    const snapshot = makeSnapshot()
    const ctx = new TestClientCtx({ services: { sessions: sessionsOf(() => snapshot).face } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await until(() => queryAll(m.container, '.lc-pulse-files-slot').length === 1, 'the lazy file card slot never mounted')
    assert.equal(factsCalls.length, 0)
    assert.ok(textOfElement(m.container, '.lc-fa-card').includes('Loading agent activity'))
    assert.equal(observers.length, 1)
    const observer = observers[0]
    const target = observer.targets[0]
    await act(async () => {
      observer.callback([{ isIntersecting: true, target } as IntersectionObserverEntry], observer as unknown as IntersectionObserver)
    })
    await until(() => factsCalls.length === 3, 'the visible card never loaded its agents')
    await until(() => textOfElement(m.container, '.lc-fa-card .lc-card-title').includes('3 files'), 'the visible card never landed')
    await m.unmount()
    ctx.dispose()
  })

  test('scopes file activity to the task owner and clears the active task filter', async () => {
    stubRoutes()
    const snapshot = makeSnapshot()
    const ctx = new TestClientCtx({ services: { sessions: sessionsOf(() => snapshot).face } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await until(() => textOfElement(m.container, '.lc-fa-card .lc-card-title').includes('3 files'), 'fleet files never landed')

    await until(() => queryAll(m.container, '[data-task-chip="task-1"]').length > 0, 'task chip never landed')
    await click(query(m.container, '[data-task-chip="task-1"]'))
    await until(() => textOfElement(m.container, '.lc-pf-external').includes('Task 1 · schema parsing'), 'task scope never appeared')
    assertElementCount(m.container, '.lc-pf-trigger', 0)
    assertElementCount(m.container, '.lc-fa-row', 1)
    assert.ok(textOfElement(m.container, '.lc-fa-row').includes('a.ts'))
    assertElementAttribute(m.container, '[data-task-chip="task-1"]', 'aria-pressed', 'true')

    await click(query(m.container, '.lc-pf-external-clear'))
    await until(() => textOfElement(m.container, '.lc-pf-trigger').includes('All agents'), 'task scope never cleared')
    assertElementAttribute(m.container, '[data-task-chip="task-1"]', 'aria-pressed', 'false')
    assertElementCount(m.container, '.lc-fa-row', 3)
    await click(query(m.container, '[data-task-chip="task-1"]'))
    await until(() => textOfElement(m.container, '.lc-pf-external').includes('Task 1'), 'second task scope never appeared')
    await click(query(m.container, '.lc-pulse-lane-agent[data-agent="w1"]'))
    await until(() => textOfElement(m.container, '.lc-pf-external').includes('worker-bee'), 'agent selection never replaced the task filter')
    assertElementAttribute(m.container, '[data-task-chip="task-1"]', 'aria-pressed', 'false')
    assertElementCount(m.container, '.lc-fa-row', 1)
    await m.unmount()
    ctx.dispose()
  })

  test('handles a task scope whose owner is missing', async () => {
    stubRoutes()
    let team = { ...TEAM, tasks: [{ ...TEAM.tasks[0], id: 'task-9', subject: 'Orphan work', ownerName: 'worker-bee' }] }
    const snapshot = {
      byId: {
        root: { displayTitle: 'Main Agent', running: false, updatedAt: 10, cwd: '/repo', projectionValues: { agentTeam: team } },
        w1: { parentId: 'root', origin: 'subagent', running: false, updatedAt: 8, cwd: '/repo', projectionValues: { subagent: { mode: 'continuable', label: 'worker-bee' } } },
        w2: { parentId: 'root', origin: 'subagent', running: false, updatedAt: 6, cwd: '/repo', projectionValues: { subagent: { mode: 'one-shot', label: 'side-quest' } } },
      },
    }
    const ctx = new TestClientCtx({ services: { sessions: sessionsOf(() => snapshot).face } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await until(() => textOfElement(m.container, '.lc-fa-card .lc-card-title').includes('3 files'), 'fleet files never landed')
    await until(() => queryAll(m.container, '[data-task-chip="task-9"]').length > 0, 'orphan task chip never landed')
    await click(query(m.container, '[data-task-chip="task-9"]'))
    await until(() => textOfElement(m.container, '.lc-pf-external').includes('Task 9 · Orphan work'), 'orphan task scope never appeared')
    const orphan = { ...team, tasks: [{ ...team.tasks[0], ownerName: undefined }] }
    await m.update(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline(), { agentTeam: orphan }) }))
    assert.ok(textOfElement(m.container, '.lc-fa-card').includes('No file reads, writes, or searches in this range'))
    assertElementCount(m.container, '.lc-fa-row', 0)
    team = { ...team, tasks: [] }
    await m.update(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline(), { agentTeam: team }) }))
    await until(() => textOfElement(m.container, '.lc-pf-external').includes('Task 9'), 'removed task scope label never fell back')
    assertElementCount(m.container, '.lc-fa-row', 0)
    await m.unmount()
    ctx.dispose()
  })

  test('reloads only the scoped agent when its live timeline revision changes', async () => {
    const factsCalls = stubRoutes()
    let snapshot = makeSnapshot({ w1Revision: 1 })
    const sessions = sessionsOf(() => snapshot)
    const ctx = new TestClientCtx({ services: { sessions: sessions.face } })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await until(() => textOfElement(m.container, '.lc-fa-card .lc-card-title').includes('3 files'), 'fleet files never landed')
    await click(query(m.container, '.lc-pulse-lane-agent[data-agent="w1"]'))
    await until(() => textOfElement(m.container, '.lc-pf-external').includes('worker-bee'), 'agent scope never appeared')
    const before = [...factsCalls]
    const originalW1 = OPS.w1
    OPS.w1 = [...OPS.w1, { seq: 3, path: 'src/a.ts', kind: 'write', tool: 'write', time: 6000, err: false, added: 4, removed: 0 }]
    snapshot = makeSnapshot({ w1Revision: 2 })
    for (const listener of sessions.listeners) listener()
    await until(() => [...factsCalls].filter(id => id === 'w1').length === 2, 'updated scoped agent was not reloaded')
    assert.deepEqual(factsCalls.slice(before.length), ['w1'])
    await until(() => textOfElement(m.container, '.lc-fa-card').includes('+6'), 'new file operation never appeared')
    OPS.w1 = originalW1
    await m.unmount()
    ctx.dispose()
  })

  test('opens an aggregated file through the existing system opener and honors the configured sort', async () => {
    stubRoutes()
    const opened: string[] = []
    const snapshot = makeSnapshot()
    const sessions = sessionsOf(() => snapshot)
    const ctx = new TestClientCtx({
      services: {
        sessions: sessions.face,
        connection: {
          isLoopback: true,
          rpc: {
            call: (_channel: string, endpoint: string, payload: unknown) => {
              if (endpoint === 'session/canOpenWorkspacePath') return Promise.resolve({ ok: true, value: true })
              opened.push((payload as { args: { request: { path: string } } }).args.request.path)
              return Promise.resolve({ ok: true, value: { opened: true } })
            },
          },
        },
      },
    })
    const settings = createContextSettings()
    settings.attach({ getSnapshot: () => ({ status: 'ready', writable: true, value: { defaultFileSort: 'name' } }), subscribe: () => () => {}, set: async () => {} })
    const View = makeView(ctx, settings)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await until(() => textOfElement(m.container, '.lc-fa-card .lc-card-title').includes('3 files'), 'fleet files never landed')
    assert.ok(textOfElement(m.container, '.lc-fa-card .lc-fa-sort .lc-gran-on').includes('By name'))
    const fileNames = queryAll(m.container, '.lc-fa-file').map(el => el.textContent)
    assert.deepEqual(fileNames, ['a.ts', 'b.ts', 'c.ts'])
    await click(queryAll(m.container, '.lc-fa-file')[0])
    assert.deepEqual(opened, ['/repo/src/a.ts'])
    await m.unmount()
    ctx.dispose()
  })

  test('opens an aggregated file in the sidebar like the context file activity', async () => {
    stubRoutes()
    const previewed: string[] = []
    const snapshot = makeSnapshot()
    const ctx = new TestClientCtx({
      services: {
        sessions: sessionsOf(() => snapshot).face,
        sidebarRight: {
          openResource: (address: string) => {
            previewed.push(address)
          },
        },
      },
    })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await until(() => textOfElement(m.container, '.lc-fa-card .lc-card-title').includes('3 files'), 'fleet files never landed')
    const name = queryAll(m.container, '.lc-fa-file').find(el => el.textContent === 'a.ts')
    assert.ok(name !== undefined)
    await click(name)
    assert.deepEqual(previewed, ['dsh-resource://file/session/root/src/a.ts'])
    await m.unmount()
    ctx.dispose()
  })

  test('drops a file-opening capability probe that settles after unmount', async () => {
    stubRoutes()
    let resolveProbe!: (value: unknown) => void
    const snapshot = makeSnapshot()
    const ctx = new TestClientCtx({
      services: {
        sessions: sessionsOf(() => snapshot).face,
        connection: {
          isLoopback: true,
          rpc: {
            call: () =>
              new Promise(resolve => {
                resolveProbe = resolve
              }),
          },
        },
      },
    })
    const View = makeView(ctx)
    const m = await mount(h(View, { sessionId: 'root', useProjection: projectionsFor(richTimeline()) }))
    await m.unmount()
    resolveProbe({ ok: true, value: true })
    await new Promise(resolve => setTimeout(resolve, 0))
    ctx.dispose()
  })
})
