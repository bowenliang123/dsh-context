import type {Context} from '@deepseek-ai/cordis'
import {asPlainObject} from '../shared/decode'
import {TOOL_SOURCES_BATCH_MAX} from '../shared/types'
import type {ToolAttribution} from './attribution'
import {failure, mountPostRoute, readBody, reply} from './postRoute'

export const TOOL_SOURCES_ROUTE = '/api/dsh-context/tools'

function sourcesOf(raw: unknown, attribution: ToolAttribution): Record<string, string> | null {
  const body = asPlainObject(raw)
  if (body === null || !Array.isArray(body.names)) return null
  const entries: [string, string][] = []
  const seen = new Set<string>()
  for (const item of body.names.slice(0, TOOL_SOURCES_BATCH_MAX)) {
    if (typeof item !== 'string' || item === '' || seen.has(item)) continue
    seen.add(item)
    const owner = attribution.ownerOf(item)
    if (owner !== undefined) entries.push([item, owner])
  }
  return Object.fromEntries(entries)
}

export function watchToolSourcesRoute(ctx: Context, attribution: ToolAttribution): void {
  mountPostRoute({
    ctx,
    deps: ['connection'],
    path: TOOL_SOURCES_ROUTE,
    label: 'dsh-context: tool sources route',
    handler:
      () =>
      async (request: Request): Promise<Response> => {
        const read = await readBody(request)
        if (!read.ok) return read.response
        const sources = sourcesOf(read.body, attribution)
        if (sources === null) return failure('dsh-context/bad-request', 'names must be an array of strings')
        return reply({ok: true, value: {sources}})
      },
  })
}
