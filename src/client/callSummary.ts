import type { ConversationNodeLike } from './services'
import { parseCallArgs } from '../shared/fileOps'

export { parseCallArgs }

export function summaryInArgs(args: Record<string, unknown> | null): string | null {
  if (args === null) return null
  for (const k of ['description', 'file_path', 'path', 'filePath']) {
    const v = args[k]
    if (typeof v === 'string' && v !== '') return v
  }
  return null
}

export function callSummaryOf(conv: ConversationNodeLike | undefined): string | null {
  return summaryInArgs(parseCallArgs(conv?.call?.argsRaw))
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
    if (blk !== null && blk.kind === 'tool-call') out.push(blk)
  }
  return out
}

export function blockSummaryOf(conv: ConversationNodeLike | undefined): string | null {
  for (const blk of toolCallBlocksOf(conv)) {
    const summary = summaryInArgs(parseCallArgs(blk.argsRaw))
    if (summary !== null) return summary
  }
  return null
}

export function callNamesOf(conv: ConversationNodeLike | undefined): string[] {
  return toolCallBlocksOf(conv).flatMap(blk => typeof blk.name === 'string' ? [blk.name] : [])
}

export function callPreviewsOf(conv: ConversationNodeLike | undefined): { name: string; summary: string | null }[] {
  return toolCallBlocksOf(conv).flatMap(blk => typeof blk.name === 'string'
    ? [{ name: blk.name, summary: summaryInArgs(parseCallArgs(blk.argsRaw)) }]
    : [])
}
