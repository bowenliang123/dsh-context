import { makeContextSection } from '../../../src/client/components/contextPanel'
import type { ContextTimeline, RequestRecord } from '../../../src/shared/types'
import { TestClientCtx, asClientCtx } from '../helpers/harness'
import { makeKit } from '../helpers/kit'

export const T0 = 1700000000000

export function head(over: Partial<ContextTimeline> = {}): ContextTimeline {
  return {
    ok: true,
    contextWindow: 128000,
    toolCalls: 7,
    commandStats: { runs: 1, failed: 0, ms: 0, bg: 0 },
    counts: { turns: 1, steps: 3, injects: 0, compactions: 0, prunes: 0, events: 0, modelSwitches: 0, skills: 2 },
    current: { system: 100, tools: 200, user: 300, inject: 50, skill: 0, assistant: 400, tool: 150, total: 1200 },
    requests: [],
    events: [],
    nodes: [],
    droppedNodes: 0,
    archive: [],
    ...over,
  }
}

export function request(seq: number, over: Partial<RequestRecord> = {}): RequestRecord {
  return { seq, turn: 1, step: seq, time: T0 + seq, total: 1200, system: 100, tools: 200, user: 300, inject: 50, skill: 0, assistant: 400, tool: 150, ...over }
}

export function fullHead(): ContextTimeline {
  return head({
    requests: [request(1), request(3, { user: 310, assistant: 410, total: 1220 }), request(5, { turn: undefined, step: undefined, user: 300, assistant: 400, tool: 120, total: 1170 })],
    last: { seq: 5, total: 1170 },
  })
}

export function projectionsOf(data: ContextTimeline, extra: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = { contextTimeline: data, ...extra }
  return (key: string) => values[key]
}

export function section(ctx = new TestClientCtx(), active = 'en') {
  return makeContextSection(asClientCtx(ctx), makeKit(active))
}
