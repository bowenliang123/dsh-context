import { afterEach, vi } from 'vitest'
import { makeAgentHeads } from '../../../src/client/agentHeads'
import { makeFleetView } from '../../../src/client/components/fleetView'
import { resetTimelineDetailStores } from '../../../src/client/timelineSource'
import { TestClientCtx, asClientCtx } from '../helpers/harness'
import { makeKit, mount, queryAll, until } from '../helpers/kit'
import { restoreLayout } from '../helpers/layout'

export const TEAM = {
  members: [
    { id: 'root', name: 'lead', role: 'lead', phase: 'active' },
    { id: 'w1', name: 'worker-bee', role: 'teammate', phase: 'active' },
    { id: 'w9', name: 'ghost-nine', role: 'teammate', phase: 'active' },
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
    { id: 'task-0', revision: 1, subject: 'schema research', description: 'Research it.', status: 'completed', ownerName: 'lead', blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [] },
  ],
  failure: 'invalid revision',
}

export function familySessions(team: unknown = TEAM) {
  const snapshot = {
    byId: {
      root: { displayTitle: 'Main Agent', running: true, updatedAt: 10, projectionValues: { agentTeam: team } },
      w1: { parentId: 'root', origin: 'subagent', running: true, updatedAt: 8, projectionValues: { subagent: { mode: 'continuable', label: 'worker-bee' } } },
      w2: {
        parentId: 'root',
        origin: 'subagent',
        running: false,
        updatedAt: 6,
        projectionValues: { subagent: { mode: 'one-shot', label: 'side-quest' }, subagentTiming: { lastTurnCompleted: true } },
      },
    },
  }
  return { list: { getSnapshot: (): unknown => snapshot, subscribe: (): (() => void) => () => {} } }
}

export function stubFleetRoute(): void {
  vi.stubGlobal('fetch', (_url: unknown, init: { body: string }) => {
    const { sessionId } = JSON.parse(init.body) as { sessionId: string }
    const value =
      sessionId === 'w1'
        ? {
            messages: [
              {
                seq: 2,
                time: 2000,
                kind: 'settled',
                from: 'root',
                text: 'done',
                summary: 'Background subagent w1 finished and will do no further work unless you send it more.',
                report: 'Schema report',
              },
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

export function makeView(ctx: TestClientCtx, locale: 'en' | 'zh' = 'en') {
  return makeFleetView(asClientCtx(ctx), makeKit(locale), makeAgentHeads())
}

export async function settleEvents(m: Awaited<ReturnType<typeof mount>>, count = 2): Promise<void> {
  await until(() => queryAll(m.container, '.lc-pulse-event').length === count, 'timeline events never landed')
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  restoreLayout()
  resetTimelineDetailStores()
})
