import { createElement as h, type ReactElement } from 'react'
import { useTimelineSource } from '../../../src/client/timelineSource'
import type { ContextTimelineDetail } from '../../../src/shared/types'
import { isWatchUrl, jsonReply, stubFetch } from './fetch'

export function detail(rev: number, over: Record<string, unknown> = {}): ContextTimelineDetail {
  return {
    rev,
    requests: [{ seq: rev, time: 0, system: 1, tools: 2, user: 3, inject: 0, assistant: 4, tool: 5, total: 15 }],
    events: [{ seq: rev, time: 0, kind: 'inject', form: 'context' }],
    nodes: [{ seq: rev, cat: 'user', tokens: 3 }],
    droppedNodes: 0,
    archive: [],
    ...over,
  }
}

export function slimHead(rev: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: true,
    model: 'm',
    current: { system: 1, tools: 2, user: 3, inject: 0, skill: 0, assistant: 4, tool: 5, total: 15 },
    counts: { turns: 1, steps: 1, injects: 1, compactions: 0, prunes: 0 },
    last: { seq: 9, total: 15, prompt: 14 },
    detailRev: rev,
    ...over,
  }
}

export function stubDetailFetch(behavior: () => { status?: number; body?: unknown }): void {
  stubFetch(call => {
    if (isWatchUrl(call.url)) return jsonReply({ ok: true, value: null })
    const outcome = behavior()
    return jsonReply(outcome.body, outcome.status ?? 200)
  })
}

export function DetailProbe(props: { sessionId?: string; value?: unknown; useProjection?: (key: string) => unknown }): ReactElement {
  const useProjection = props.useProjection ?? ((key: string) => (key === 'contextTimeline' ? props.value : undefined))
  const source = useTimelineSource({ sessionId: props.sessionId, useProjection })
  const data = source.data
  const cacheReads = data === null ? 'x' : data.requests.map(req => String(req.cacheRead ?? 'x')).join(',')
  return h(
    'div',
    null,
    h('span', { 'data-k': 'state' }, source.detailState),
    h('span', { 'data-k': 'steps' }, data === null ? 'null' : String(data.requests.length)),
    h('span', { 'data-k': 'cache' }, cacheReads),
    h('span', { 'data-k': 'turns' }, String(data?.counts?.turns ?? 'x')),
    h('span', { 'data-k': 'rev' }, String(data?.detailRev ?? 'x')),
    h('span', { 'data-k': 'floors' }, `${String(data?.surfaceFloor ?? 'x')}/${String(data?.archiveFloor ?? 'x')}`),
    h('span', { 'data-k': 'ops' }, String(data?.fileOps?.length ?? 'x')),
    h('span', { 'data-k': 'spans' }, String(data?.spans?.length ?? 'x')),
    h('span', { 'data-k': 'model' }, data?.model ?? 'x'),
    h('span', { 'data-k': 'cost' }, String(data?.costRead?.usd ?? 'x')),
    h('span', { 'data-k': 'cmds' }, String(data?.commands?.length ?? 'x')),
    h('button', { 'data-k': 'retry', onClick: source.retryDetail }, 'retry'),
    h(
      'button',
      {
        'data-k': 'part',
        onClick: () => {
          source.ensurePart('nodes')
        },
      },
      'part',
    ),
  )
}

export function probeRead(container: HTMLElement, key: string): string {
  return container.querySelector(`[data-k="${key}"]`)?.textContent ?? ''
}
