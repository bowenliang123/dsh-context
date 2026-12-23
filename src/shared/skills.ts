import { asRecord, stringOf } from './decode'
import type { SkillCatalogEntry, SkillInfo, SurfaceNode } from './types'

export function skillInfoOfValue(value: unknown): SkillInfo | null {
  const record = asRecord(value)
  if (record === null) return null
  const name = stringOf(record.name)
  if (name === undefined) return null
  const invocation = asRecord(record.invocation)
  const modelInvocable = invocation?.modelInvocable
  const userInvocable = invocation?.userInvocable
  const whenToUse = stringOf(record.whenToUse)
  const path = stringOf(record.path)
  const source = stringOf(record.source)
  const provider = stringOf(record.provider)
  return {
    name,
    description: typeof record.description === 'string' ? record.description : '',
    ...(path !== undefined ? { path } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(whenToUse !== undefined ? { whenToUse } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(typeof modelInvocable === 'boolean' ? { modelInvocable } : {}),
    ...(typeof userInvocable === 'boolean' ? { userInvocable } : {}),
  }
}

export function catalogSourceMetaOf(
  source: { kind?: string; entries?: unknown; update?: unknown; incomplete?: unknown } | undefined,
): Partial<Pick<SurfaceNode, 'catalog' | 'catalogUpdate' | 'catalogIncomplete'>> | undefined {
  if (source?.kind !== 'skill-catalog') return undefined
  const out: Partial<Pick<SurfaceNode, 'catalog' | 'catalogUpdate' | 'catalogIncomplete'>> = {}
  if (Array.isArray(source.entries)) {
    const entries: SkillCatalogEntry[] = []
    const seen = new Set<string>()
    for (const item of source.entries) {
      const row = asRecord(item)
      if (row === null) continue
      const name = stringOf(row.name)
      if (name === undefined || seen.has(name)) continue
      seen.add(name)
      entries.push({ name, description: typeof row.description === 'string' ? row.description : '' })
    }
    out.catalog = entries
  }
  if (source.update === true) out.catalogUpdate = true
  if (source.incomplete === true) out.catalogIncomplete = true
  return out
}
