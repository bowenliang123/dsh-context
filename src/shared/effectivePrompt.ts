import type { HeaderEpochContent, SystemPromptNode, SystemPromptSection } from './types'

export type PromptChange = 'added' | 'updated' | 'cleared' | 'reordered' | 'removed' | 'unchanged'

export interface EffectiveSection {
  name: string
  order: number
  text: string
  seq: number
  change: PromptChange
  notice?: string
  reset?: boolean
  complete?: boolean
  rebuilt?: boolean
  opaque?: boolean
  previous?: { seq: number; text: string; notice?: string; order: number }
}

export interface PromptNotice {
  seq: number
  text: string
}

export interface EffectivePrompt {
  blocks: EffectiveSection[]
  removed: EffectiveSection[]
  notices: PromptNotice[]
  total: number
}

function compareSystems(a: SystemPromptNode, b: SystemPromptNode): number {
  return (a.position ?? a.seq) - (b.position ?? b.seq) || a.seq - b.seq
}

function textAt(content: HeaderEpochContent, index: number | undefined): string | undefined {
  if (index === undefined) return undefined
  return content.systemBlocks?.[index]?.text
}

function noticeAt(content: HeaderEpochContent, indexes: readonly number[] | undefined): string | undefined {
  if (indexes === undefined || indexes.length === 0) return undefined
  return indexes.map(index => content.systemBlocks?.[index]?.text ?? '').filter(text => text.trim() !== '').join('\n\n')
}

function sectionText(content: HeaderEpochContent, section: SystemPromptSection): string | undefined {
  if (section.state === 'retired') return ''
  return textAt(content, section.contentIndex)?.trim()
}

function unassignedNotices(
  sections: readonly SystemPromptSection[],
  seq: number,
  blocks: readonly { text: string }[],
): PromptNotice[] {
  const attributed = new Set<number>()
  for (const section of sections) {
    if (section.contentIndex !== undefined) attributed.add(section.contentIndex)
    for (const index of section.noticeIndex ?? []) attributed.add(index)
  }
  return blocks.flatMap((block, index) => {
    const text = block.text.trim()
    return !attributed.has(index) && text !== '' ? [{ seq, text }] : []
  })
}

function lifecycleOf(system: SystemPromptNode): Pick<EffectiveSection, 'reset' | 'complete' | 'rebuilt'> {
  return {
    ...(system.reset === true ? { reset: true } : {}),
    ...(system.complete === true ? { complete: true } : {}),
    ...(system.rebuilt === true ? { rebuilt: true } : {}),
  }
}

function applySystem(
  system: SystemPromptNode,
  content: HeaderEpochContent | undefined,
  active: Map<string, EffectiveSection>,
  removed: EffectiveSection[],
  notices?: PromptNotice[],
): boolean {
  const baseline = new Map(active)
  if (system.reset === true) {
    active.clear()
    if (notices !== undefined) notices.length = 0
  }
  if (system.sections === undefined) {
    if (content?.system === undefined) return false
    const name = `system:${system.seq}`
    active.set(name, {
      name,
      order: Number.MAX_SAFE_INTEGER,
      text: content.system,
      seq: system.seq,
      change: 'added',
      opaque: true,
      ...lifecycleOf(system),
    })
    return true
  }
  if (content?.systemBlocks === undefined) return false
  if (notices !== undefined) notices.push(...unassignedNotices(system.sections, system.seq, content.systemBlocks))
  for (const section of system.sections) {
    const previous = baseline.get(section.name)
    const text = sectionText(content, section)
    if (text === undefined) return false
    const notice = noticeAt(content, section.noticeIndex)
    const order = section.order ?? previous?.order ?? Number.MAX_SAFE_INTEGER
    const next: EffectiveSection = {
      name: section.name,
      order,
      text,
      seq: system.seq,
      change: section.state === 'retired' ? 'removed' : previous === undefined ? 'added' : previous.text !== text ? text === '' ? 'cleared' : 'updated' : previous.order !== order ? 'reordered' : 'unchanged',
      ...(notice === undefined ? {} : { notice }),
      ...lifecycleOf(system),
      ...(previous === undefined ? {} : {
        previous: {
          seq: previous.seq,
          text: previous.text,
          order: previous.order,
          ...(previous.notice === undefined ? {} : { notice: previous.notice }),
        },
      }),
    }
    if (section.state === 'retired') {
      active.delete(section.name)
      removed.push(next)
    } else {
      active.set(section.name, next)
    }
  }
  return true
}

export function effectivePromptOf(
  systems: readonly SystemPromptNode[],
  contents: ReadonlyMap<number, HeaderEpochContent>,
  removedSystems: readonly SystemPromptNode[] = [],
): EffectivePrompt | null {
  const active = new Map<string, EffectiveSection>()
  const removed: EffectiveSection[] = []
  const notices: PromptNotice[] = []
  for (const system of [...removedSystems].sort(compareSystems)) {
    if (!applySystem(system, contents.get(system.seq), active, removed)) return null
  }
  removed.length = 0
  for (const system of [...systems].sort(compareSystems)) {
    if (!applySystem(system, contents.get(system.seq), active, removed, notices)) return null
  }
  for (const system of removedSystems) {
    const content = contents.get(system.seq) as HeaderEpochContent
    if (system.sections === undefined) {
      const name = `system:${system.seq}`
      if (active.has(name)) active.delete(name)
      removed.push({
        name,
        order: Number.MAX_SAFE_INTEGER,
        text: '',
        seq: system.seq,
        change: 'removed',
        opaque: true,
        previous: { seq: system.seq, text: content.system as string, order: Number.MAX_SAFE_INTEGER },
      })
      continue
    }
    for (const section of system.sections) {
      if (section.state === 'retired') continue
      const current = active.get(section.name)
      if (current !== undefined && current.seq !== system.seq) continue
      if (current !== undefined) active.delete(section.name)
      if (removed.some(entry => entry.name === section.name && entry.seq === system.seq)) continue
      const text = sectionText(content, section) as string
      removed.push({
        name: section.name,
        order: section.order ?? Number.MAX_SAFE_INTEGER,
        text: '',
        seq: system.seq,
        change: 'removed',
        previous: { seq: system.seq, text, order: section.order ?? Number.MAX_SAFE_INTEGER },
      })
    }
  }
  const blocks = [...active.values()].sort((a, b) => {
    const order = a.order - b.order
    if (order !== 0) return order
    return a.opaque === true && b.opaque === true ? a.seq - b.seq : a.name < b.name ? -1 : Number(a.name > b.name)
  })
  return { blocks, removed, notices, total: blocks.length }
}

export function changedPromptOf(
  prompt: EffectivePrompt,
  rows: readonly SystemPromptNode[],
  removedSystems: readonly SystemPromptNode[] = [],
): EffectivePrompt {
  const seqs = new Set(rows.map(row => row.seq))
  const removedSeqs = new Set(removedSystems.map(row => row.seq))
  return {
    ...prompt,
    blocks: prompt.blocks.filter(block => seqs.has(block.seq)
      && (block.previous === undefined || block.previous.text !== block.text || block.change === 'reordered')),
    removed: prompt.removed.filter(block => seqs.has(block.seq) || removedSeqs.has(block.seq)),
    notices: prompt.notices.filter(notice => seqs.has(notice.seq)),
  }
}

export function effectiveTextOf(
  systems: readonly SystemPromptNode[],
  prompt: EffectivePrompt,
  contents: ReadonlyMap<number, HeaderEpochContent>,
): string {
  const ordered = [...systems].sort(compareSystems)
  let resetAt = -1
  for (const [index, system] of ordered.entries()) {
    if (system.reset === true) resetAt = index
  }
  const current = resetAt >= 0 ? ordered.slice(resetAt) : ordered
  const active = new Map(prompt.blocks.map(block => [block.name, block]))
  const texts: string[] = []
  for (const system of current) {
    const content = contents.get(system.seq) as HeaderEpochContent
    if (system.sections === undefined) {
      texts.push(content.system as string)
      continue
    }
    const blocks = content.systemBlocks as { text: string }[]
    const byContent = new Map(
      system.sections.filter(section => section.contentIndex !== undefined).map(section => [section.contentIndex, section]),
    )
    const byNotice = new Map(system.sections.flatMap(section => (section.noticeIndex ?? []).map(index => [index, section] as const)))
    for (const [index, block] of blocks.entries()) {
      const text = block.text.trim()
      if (text === '') continue
      const section = byContent.get(index)
      if (section !== undefined) {
        if (active.get(section.name)?.seq === system.seq) texts.push(text)
        continue
      }
      const noticed = byNotice.get(index)
      if (noticed !== undefined) {
        if (noticed.state === 'retired' || active.get(noticed.name)?.seq === system.seq) texts.push(text)
        continue
      }
      texts.push(text)
    }
  }
  return texts.filter(text => text !== '').join('\n\n')
}
