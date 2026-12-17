import type { ConversationNodeLike } from './services'
import { parseCallArgs } from '../shared/fileOps'
import { relativizeToCwd } from '@deepseek-ai/dsh-util-workspace-path'

export { parseCallArgs }

const SUMMARY_KEYS = ['description', 'file_path', 'path', 'filePath'] as const

export function summaryInArgs(args: Record<string, unknown> | null, workspace?: string): string | null {
  if (args === null) return null
  for (const k of SUMMARY_KEYS) {
    const v = args[k]
    if (typeof v !== 'string' || v === '') continue
    return k === 'description' ? v : relativizeToCwd(v, workspace)
  }
  return null
}

export function callSummaryOf(conv: ConversationNodeLike | undefined, workspace?: string): string | null {
  return summaryInArgs(parseCallArgs(conv?.call?.argsRaw), workspace)
}

interface ToolCallBlock {
  readonly name?: unknown
  readonly argsRaw?: unknown
}

function toolCallBlocksOf(conv: ConversationNodeLike | undefined): ToolCallBlock[] {
  if (conv === undefined || !Array.isArray(conv.blocks)) return []
  const out: ToolCallBlock[] = []
  for (const b of conv.blocks) {
    const blk = b !== null && typeof b === 'object' ? b as { kind?: unknown; name?: unknown; argsRaw?: unknown } : null
    if (blk?.kind === 'tool-call') out.push(blk)
  }
  return out
}

export function blockSummaryOf(conv: ConversationNodeLike | undefined, workspace?: string): string | null {
  for (const blk of toolCallBlocksOf(conv)) {
    const summary = summaryInArgs(parseCallArgs(blk.argsRaw), workspace)
    if (summary !== null) return summary
  }
  return null
}

export function callNamesOf(conv: ConversationNodeLike | undefined): string[] {
  return toolCallBlocksOf(conv).flatMap(blk => typeof blk.name === 'string' ? [blk.name] : [])
}

export function callPreviewsOf(conv: ConversationNodeLike | undefined, workspace?: string): { name: string; summary: string | null }[] {
  return toolCallBlocksOf(conv).flatMap(blk => typeof blk.name === 'string'
    ? [{ name: blk.name, summary: summaryInArgs(parseCallArgs(blk.argsRaw), workspace) }]
    : [])
}
