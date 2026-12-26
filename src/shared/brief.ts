import type {Category, ContextTimeline, SurfaceNode} from './types'

export interface StepBriefRequest {
  seq: number
  turn?: number
}

export interface StepBrief {
  opener?: SurfaceNode
  inputs: SurfaceNode[]
  response?: SurfaceNode
}

export interface BriefNodeFacts {
  seq: number
  cat: Category
  tag?: string
  text?: string
  form?: string
  err?: boolean
}

export interface BriefRowFacts {
  seq: number
  opener?: BriefNodeFacts
  inputs: BriefNodeFacts[]
  hiddenInputs?: number
  response?: BriefNodeFacts
}

export const BRIEF_TEXT_MAX = 80

const BRIEF_INPUTS_MAX = 4

export function briefNodesOf(nodes: readonly SurfaceNode[], archive: readonly SurfaceNode[]): SurfaceNode[] {
  return [...nodes, ...archive].sort((a, b) => a.seq - b.seq)
}

export function briefInputsOf(inputs: readonly SurfaceNode[]): SurfaceNode[] {
  if (inputs.length <= BRIEF_INPUTS_MAX) return [...inputs]
  const cats = new Set<Category>()
  const picked: SurfaceNode[] = []
  for (const node of inputs) {
    if (picked.length >= BRIEF_INPUTS_MAX) break
    if (cats.has(node.cat)) continue
    cats.add(node.cat)
    picked.push(node)
  }
  const chosen = new Set<SurfaceNode>(picked)
  for (const node of inputs) {
    if (picked.length >= BRIEF_INPUTS_MAX) break
    if (chosen.has(node)) continue
    chosen.add(node)
    picked.push(node)
  }
  return picked.sort((a, b) => a.seq - b.seq)
}

export function briefNodes(data: ContextTimeline): SurfaceNode[] {
  return briefNodesOf(data.nodes, data.archive)
}

function turnKeyOf(request: StepBriefRequest): number {
  return request.turn ?? 0
}

export function turnStartOf(requests: readonly StepBriefRequest[], idx: number): boolean {
  return idx === 0 || turnKeyOf(requests[idx - 1]) !== turnKeyOf(requests[idx])
}

function lowerBound(nodes: readonly SurfaceNode[], seq: number): number {
  let lo = 0
  let hi = nodes.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (nodes[mid].seq < seq) lo = mid + 1
    else hi = mid
  }
  return lo
}

export function briefOf(nodes: readonly SurfaceNode[], requests: readonly StepBriefRequest[], idx: number): StepBrief | null {
  if (idx < 0 || idx >= requests.length) return null
  const req = requests[idx]
  const ri = lowerBound(nodes, req.seq)
  const hit = ri < nodes.length && nodes[ri].seq === req.seq ? nodes[ri] : undefined
  const response = hit?.cat === 'assistant' ? hit : undefined

  const turnStart = turnStartOf(requests, idx)

  let firstIdx = idx
  while (firstIdx > 0 && turnKeyOf(requests[firstIdx - 1]) === turnKeyOf(req)) firstIdx--
  const upper = requests[firstIdx].seq
  const lower = firstIdx > 0 ? requests[firstIdx - 1].seq : -1
  let opener: SurfaceNode | undefined
  for (let i = lowerBound(nodes, upper) - 1; i >= 0; i--) {
    const n = nodes[i]
    if (n.seq <= lower) break
    if (n.cat === 'user') {
      opener = n
      break
    }
  }

  const inputs: SurfaceNode[] = []
  const previousRequestSeq = firstIdx > 0 ? lower : undefined
  const scanAfter = turnStart ? (previousRequestSeq ?? opener?.seq ?? lower) : requests[idx - 1].seq
  for (let i = lowerBound(nodes, scanAfter + 1); i < nodes.length && nodes[i].seq < req.seq; i++) {
    if (turnStart && nodes[i].cat === 'assistant') {
      inputs.length = 0
      break
    }
    if (turnStart && nodes[i].seq === opener?.seq) continue
    inputs.push(nodes[i])
  }
  return {opener, inputs, response}
}
