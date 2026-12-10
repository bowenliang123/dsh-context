import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SystemPromptNode } from '../shared/types'
import { systemSectionsOf } from '../shared/systemSections'
import type { TimelineState } from './foldState'
import { replaceRangeOf } from './logShapes'
import { messageOf } from './foldInjections'

function sumSystemTokens(systems: readonly SystemPromptNode[]): number {
  let tokens = 0
  for (const system of systems) tokens += system.tokens
  return tokens
}

function compareSystems(a: SystemPromptNode, b: SystemPromptNode): number {
  return (a.position ?? a.seq) - (b.position ?? b.seq) || a.seq - b.seq
}

export function systemPositionOf(st: TimelineState, seq: number): number {
  return st.systems?.find(node => node.seq === seq)?.position
    ?? st.systemArchive?.find(node => node.seq === seq)?.position
    ?? seq
}

export function systemMetadataOf(event: SessionEvent<'system/message'>, position: number): Pick<SystemPromptNode, 'position' | 'sections' | 'reset' | 'complete' | 'rebuilt'> {
  const source = messageOf(event.data)?.source as Record<string, unknown> | undefined
  const op = replaceRangeOf(event.surfaceOp)
  const reset = source?.reset === true
  const sections = systemSectionsOf(messageOf(event.data)?.source?.sections)
  return {
    position,
    ...(sections === undefined ? {} : { sections }),
    ...(reset ? { reset: true } : {}),
    ...(source?.complete === true ? { complete: true } : {}),
    ...(op !== null && reset ? { rebuilt: true } : {}),
  }
}

export function pushSystem(st: TimelineState, node: SystemPromptNode): void {
  st.systems = [...(st.systems ?? []), node]
    .sort(compareSystems)
  st.systemTokens += node.tokens
}

export function dropSystems(st: TimelineState, keep: (node: SystemPromptNode) => boolean, gone: number): number {
  const systems = st.systems
  if (systems === undefined || systems.length === 0) return 0
  const kept = systems.filter(keep)
  if (kept.length === systems.length) return 0
  const removed = systems.filter(node => !keep(node))
  st.systemArchive = [...(st.systemArchive ?? []), ...removed.map(node => ({ ...node, gone }))]
    .sort(compareSystems)
  const keptTokens = sumSystemTokens(kept)
  const dropped = sumSystemTokens(systems) - keptTokens
  st.systems = kept
  st.systemTokens = keptTokens
  return dropped
}

export function trimSystemArchive(st: TimelineState): void {
  const archive = st.systemArchive
  if (archive === undefined || archive.length === 0 || st.requests.length === 0) return
  const oldest = st.requests[0].seq
  st.systemArchive = archive.filter(node => (node.gone ?? Infinity) > oldest)
}
