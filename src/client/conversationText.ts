import type { ConversationNodeLike } from './seats'

type TextBlockKind = 'reasoning' | 'text'

function blocksTextOf(conv: ConversationNodeLike | undefined, kind: TextBlockKind): string {
  if (conv === undefined) return ''
  let out = ''
  for (const blocks of [conv.blocks, conv.content]) {
    if (!Array.isArray(blocks)) continue
    for (const b of blocks) {
      const blk = b !== null && typeof b === 'object' ? b as { type?: unknown; kind?: unknown; text?: unknown } : null
      const k = blk !== null
        ? typeof blk.kind === 'string' ? blk.kind : typeof blk.type === 'string' ? blk.type : ''
        : ''
      if (k === kind && typeof blk?.text === 'string') out += blk.text + '\n'
    }
  }
  return out
}

export function reasoningTextOf(conv: ConversationNodeLike | undefined): string {
  return blocksTextOf(conv, 'reasoning')
}

export function answerTextOf(conv: ConversationNodeLike | undefined): string {
  return blocksTextOf(conv, 'text')
}
