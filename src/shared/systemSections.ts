import type { SystemPromptSection } from './types'

export function systemSectionsOf(value: unknown): SystemPromptSection[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.flatMap(section => {
    if (section === null || typeof section !== 'object') return []
    const raw = section as Record<string, unknown>
    const name = raw.name
    const order = raw.order
    const state = raw.state
    if (typeof name !== 'string' || name.length === 0 || (state !== 'active' && state !== 'retired')) return []
    if (state === 'active' && (typeof order !== 'number' || !Number.isFinite(order))) return []
    if (state === 'retired' && order !== undefined && (typeof order !== 'number' || !Number.isFinite(order))) return []
    const contentIndex = raw.contentIndex
    const noticeIndex = raw.noticeIndex
    return [
      {
        name,
        ...(typeof order === 'number' && Number.isFinite(order) ? { order } : {}),
        state,
        ...(typeof contentIndex === 'number' && Number.isInteger(contentIndex) && contentIndex >= 0 ? { contentIndex } : {}),
        ...(Array.isArray(noticeIndex) ? { noticeIndex: noticeIndex.filter((index: unknown) => typeof index === 'number' && Number.isInteger(index) && index >= 0) } : {}),
      },
    ]
  })
}
