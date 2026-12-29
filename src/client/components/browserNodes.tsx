import type {ReactElement, ReactNode} from 'react'
import type {Assembled} from '../../shared/assemble'
import type {Category, SurfaceNode} from '../../shared/types'
import type {Translate} from '../i18n'
import type {CallSubCalls} from '../ptcSubCalls'
import type {ConversationNodeLike} from '../services'
import type {AttachmentKit} from './attachments'
import {AssistantBlocksBody, type CallInnerLoader} from './browserProgramCall'
import {TextSection, BlocksBody, type DetailLabels} from './browserToolCard'
import {ToolResultContent} from './browserToolResult'
import type {RichKit} from './richText'

export function NodeContent(props: {
  node: SurfaceNode
  conv: ConversationNodeLike | undefined
  hint: ReactNode
  rich: RichKit
  att: AttachmentKit
  labels: DetailLabels
  t: Translate
  workspace?: string
  innerByCall?: ReadonlyMap<string, CallSubCalls>
  innerLoader?: CallInnerLoader
}): ReactElement {
  const {node, conv, rich, att, labels} = props
  if (conv === undefined) {
    if (node.text === undefined || node.text === '') return <div className="lc-br-note">{props.hint}</div>
    return (
      <>
        <TextSection label={labels.content} text={node.text} rich={rich} lines={labels.lines} />
        <div className="lc-br-note">{props.hint}</div>
      </>
    )
  }
  if (conv.kind === 'assistant' && Array.isArray(conv.blocks))
    return (
      <AssistantBlocksBody
        blocks={conv.blocks}
        anchorSeq={node.seq}
        rich={rich}
        att={att}
        labels={labels}
        t={props.t}
        workspace={props.workspace}
        innerByCall={props.innerByCall}
        innerLoader={props.innerLoader}
      />
    )
  if (conv.kind === 'tool-result') {
    return <ToolResultContent node={node} conv={conv} rich={rich} att={att} labels={labels} t={props.t} workspace={props.workspace} />
  }
  if (conv.kind === 'compaction') {
    const summary = compactionSummaryOf(conv)
    return summary === null ? <div className="lc-br-note">{props.hint}</div> : <TextSection label={labels.summary} text={summary} rich={rich} lines={labels.lines} />
  }
  if (Array.isArray(conv.content) && conv.content.length > 0) return <BlocksBody blocks={conv.content} textLabel={labels.content} rich={rich} att={att} labels={labels} />
  return <div className="lc-br-note">{props.hint}</div>
}

function compactionSummaryOf(conv: ConversationNodeLike): string | null {
  return typeof conv.summary === 'string' && conv.summary !== '' ? conv.summary : null
}

export function conversationLacksDetail(conv: ConversationNodeLike): boolean {
  if (conv.kind === 'assistant' || conv.kind === 'tool-result') return false
  if (conv.kind === 'compaction') return compactionSummaryOf(conv) === null
  return !Array.isArray(conv.content) || conv.content.length === 0
}

export function conversationMergeOf(base: ReadonlyMap<number, ConversationNodeLike>, fetched: ReadonlyMap<number, ConversationNodeLike>): ReadonlyMap<number, ConversationNodeLike> {
  if (fetched.size === 0) return base
  const merged = new Map(base)
  for (const [seq, node] of fetched) {
    const current = merged.get(seq)
    if (current === undefined || (conversationLacksDetail(current) && !conversationLacksDetail(node))) merged.set(seq, node)
  }
  return merged
}

export function byCatOf(asm: Assembled): Partial<Record<Category, SurfaceNode[]>> {
  const m: Partial<Record<Category, SurfaceNode[]>> = {}
  for (const n of asm.nodes) (m[n.cat] ??= []).push(n)
  return m
}

export function nodeNameOf(n: SurfaceNode): string {
  return typeof n.name === 'string' ? n.name : ''
}

export function msgKindsOf(n: SurfaceNode, conv: ConversationNodeLike | undefined): {think: boolean; tool: boolean; answer: boolean} {
  let think = false
  let tool = false
  for (const blocks of [conv?.blocks, conv?.content]) {
    if (!Array.isArray(blocks)) continue
    for (const b of blocks) {
      const blk = b !== null && typeof b === 'object' ? (b as {type?: unknown; kind?: unknown}) : null
      const k = blk !== null ? (typeof blk.kind === 'string' ? blk.kind : typeof blk.type === 'string' ? blk.type : '') : ''
      if (k === 'reasoning') think = true
      else if (k === 'tool-call') tool = true
    }
  }
  return {think, tool: tool || (Array.isArray(n.calls) && n.calls.length > 0), answer: typeof n.text === 'string' && n.text !== ''}
}

export const ROW_KINDS = ['think', 'tool', 'answer'] as const
export type RowKind = (typeof ROW_KINDS)[number]
