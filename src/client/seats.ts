export interface ConversationNodeLike {
  kind: string
  seq: number
  messageId?: unknown
  content?: readonly unknown[]
  blocks?: readonly unknown[]
  call?: {name: string; argsRaw: string} | null
  isError?: boolean
  summary?: string | null
  subCalls?: readonly unknown[]
  meta?: unknown
  callId?: string
  callTime?: number | null
  time?: number
  subCallsTruncated?: boolean
  error?: {name?: string; code?: string; reason?: string}
}

export type UseChatLike = <T>(selector: (snapshot: unknown) => T) => T

export function seatOf<T>(value: unknown, fallback: T): T {
  return typeof value === 'function' ? (value as T) : fallback
}

const NO_CHAT = (() => {}) as UseChatLike

const MAPPED_STORE_NODES = new WeakMap<object, readonly ConversationNodeLike[]>()

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

function seqOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function mapStoreNodes(raw: readonly unknown[]): ConversationNodeLike[] {
  const out: ConversationNodeLike[] = []
  for (const item of raw) {
    try {
      const n = recordOf(item)
      const d = n !== null ? recordOf(n.data) : null
      if (n === null || d === null || typeof n.kind !== 'string') continue
      if (n.kind === 'assistant-step') {
        const f = recordOf(d.finalNode)
        const seq = f !== null ? seqOf(f.seq) : null
        if (f !== null && seq !== null) {
          const node: ConversationNodeLike = {kind: 'assistant', seq, blocks: Array.isArray(d.blocks) ? d.blocks : Array.isArray(f.blocks) ? f.blocks : []}
          if (typeof f.messageId === 'string') node.messageId = f.messageId
          out.push(node)
        }
      } else if (n.kind === 'tool-call') {
        const root = recordOf(d.root)
        if (root !== null && root.kind === 'tool-result' && seqOf(root.seq) !== null) out.push(root as unknown as ConversationNodeLike)
      } else if (n.kind === 'user' || n.kind === 'steering' || n.kind === 'context' || n.kind === 'turn-trigger') {
        const seq = seqOf(d.seq)
        if (seq !== null) out.push({kind: 'user', seq, content: Array.isArray(d.content) ? d.content : []})
      } else if (n.kind === 'compaction' && d.kind === 'compaction') {
        const seq = seqOf(d.seq)
        if (seq !== null) out.push({kind: 'compaction', seq, summary: null})
      } else if (n.kind === 'manual-compaction') {
        const comp = recordOf(d.compaction)
        const seq = comp !== null ? seqOf(comp.seq) : null
        if (seq !== null) out.push({kind: 'compaction', seq, summary: null})
      }
    } catch {
      continue
    }
  }
  return out
}

const SEAT_PROP = /^use[A-Z]/

export function seatKeyOf(props: object): string {
  let key = ''
  for (const name of Object.keys(props)) {
    if (!SEAT_PROP.test(name)) continue
    const value: unknown = (props as Record<string, unknown>)[name]
    key += `${name}:${typeof value === 'function' ? '1' : '0'};`
  }
  return key
}

export function conversationNodesOf(props: {useChat?: UseChatLike}): readonly ConversationNodeLike[] | undefined {
  const read = seatOf(props.useChat, NO_CHAT)
  try {
    return read((s: unknown): readonly ConversationNodeLike[] | undefined => {
      const snap = recordOf(s)
      if (snap === null) return undefined
      const legacy = recordOf(snap.legacy)
      if (legacy !== null && Array.isArray(legacy.nodes)) return legacy.nodes as readonly ConversationNodeLike[]
      const store = recordOf(snap.nodes)
      const values = store !== null ? store.values : undefined
      if (typeof values !== 'function') return undefined
      const raw: unknown = (values as (this: unknown) => unknown).call(store)
      if (!Array.isArray(raw)) return undefined
      const cached = MAPPED_STORE_NODES.get(raw)
      if (cached !== undefined) return cached
      const mapped = mapStoreNodes(raw)
      MAPPED_STORE_NODES.set(raw, mapped)
      return mapped
    })
  } catch {
    return undefined
  }
}

export function conversationBySeqOf(nodes: readonly (ConversationNodeLike | null | undefined)[]): Map<number, ConversationNodeLike> {
  const map = new Map<number, ConversationNodeLike>()
  for (const node of nodes) if (node !== null && node !== undefined) map.set(node.seq, node)
  return map
}

export interface SessionStandardProps {
  sessionId?: string
  useProjection?: (key: string) => unknown
  useChat?: UseChatLike
}

export interface ContextViewProps extends SessionStandardProps {
  host?: 'sidebar'
}

const NO_PROJECTION = ((): null => null) as (key: string) => unknown

export function projectionOf<T>(props: SessionStandardProps, key: string, narrow: (value: unknown) => T | null): T | null {
  const read = seatOf(props.useProjection, NO_PROJECTION)
  return narrow(read(key))
}
