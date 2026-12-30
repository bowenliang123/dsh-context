import {asPlainObject} from '../shared/decode'
import {TOOL_SOURCES_BATCH_MAX} from '../shared/types'
import {TOOL_SOURCES_ROUTE} from './apiRoutes'
import {postRouteQuietly} from './route'

export function toolSourcesOf(value: unknown): ReadonlyMap<string, string> | null {
  const raw = asPlainObject(asPlainObject(value)?.sources)
  if (raw === null) return null
  return new Map(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== ''))
}

export async function readToolSources(names: readonly string[]): Promise<ReadonlyMap<string, string> | null> {
  const unique = [...new Set(names)]
  if (unique.length === 0) return null
  const chunks: string[][] = []
  for (let start = 0; start < unique.length; start += TOOL_SOURCES_BATCH_MAX) chunks.push(unique.slice(start, start + TOOL_SOURCES_BATCH_MAX))
  const parts = await Promise.all(chunks.map(chunk => postRouteQuietly(TOOL_SOURCES_ROUTE, {names: chunk}, toolSourcesOf)))
  const merged = new Map<string, string>()
  for (const part of parts) {
    if (part === null) return null
    for (const [name, source] of part) merged.set(name, source)
  }
  return merged.size === 0 ? null : merged
}
