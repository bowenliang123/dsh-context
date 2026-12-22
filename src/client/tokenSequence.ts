import type { ContextBreakdown, RequestRecord, Snapshot, SurfaceNode, TokenUsage } from '../shared/types'
import { billedLedger, type GeneratedTokens } from './categories'

export type TokenSequenceKey = 'system' | 'tools' | 'user' | 'inject' | 'skill' | 'toolCalls' | 'thinking' | 'answers'

export interface TokenSequenceSlice {
  key: TokenSequenceKey
  value: number
  hint?: string
  turn?: number
  step?: number
  generated?: boolean
}

export interface TokenSequenceInput {
  usage: TokenUsage | null
  current: Snapshot['current']
  breakdown: ContextBreakdown | null
  generated?: GeneratedTokens
  nodes?: readonly SurfaceNode[]
  requests?: readonly RequestRecord[]
}

export interface TokenSequenceModel {
  slices: TokenSequenceSlice[]
  turnEnds: ReadonlyMap<number, number>
}

export interface TokenSequenceCompleteness {
  droppedNodes: number
  nodes: readonly SurfaceNode[]
  requests: readonly RequestRecord[]
  counts?: { steps?: number }
}

export function tokenWindowCompleteOf(data: TokenSequenceCompleteness): boolean {
  return data.droppedNodes === 0 && data.nodes.length > 0 && data.requests.length >= (data.counts?.steps ?? 0)
}

interface Allocation {
  values: number[]
  rest: number
}

type SliceMeta = Pick<TokenSequenceSlice, 'hint' | 'turn' | 'step' | 'generated'>

export function allocateTokenTotal(total: number, weights: readonly number[]): Allocation {
  const values = weights.map(() => 0)
  if (!(total > 0)) return { values, rest: 0 }
  const safe = weights.map(weight => Math.max(0, weight))
  let sum = 0
  for (const weight of safe) sum += weight
  if (!(sum > 0)) return { values, rest: total }
  let used = 0
  for (let i = 0; i < safe.length; i++) {
    const count = Math.floor((total * safe[i]) / sum)
    values[i] = count
    used += count
  }
  const target = safe.findIndex(weight => weight > 0)
  values[target] += total - used
  return { values, rest: 0 }
}

function turnStepFieldsOf(request: RequestRecord): Pick<TokenSequenceSlice, 'turn' | 'step'> {
  return request.turn !== undefined && request.step !== undefined ? { turn: request.turn, step: request.step } : {}
}

function hintFieldsOf(hint: string | undefined): Pick<TokenSequenceSlice, 'hint'> {
  return hint === undefined || hint === '' ? {} : { hint }
}

export function tokenSequenceModelOf(input: TokenSequenceInput): TokenSequenceModel {
  if (input.usage === null || input.nodes === undefined || input.nodes.length === 0) return { slices: [], turnEnds: new Map() }
  const nodes = input.nodes
  const requests = input.requests ?? []
  const ledger = billedLedger(input.current, input.breakdown, input.usage, input.generated ?? {})
  const prompt = Object.fromEntries(ledger.prompt.map(part => [part.key, part.value])) as Record<string, number>
  const userNodes = nodes.filter(node => node.cat === 'user')
  const injectNodes = nodes.filter(node => node.cat === 'inject')
  const skillNodes = nodes.filter(node => node.cat === 'skill')
  const assistantNodes = nodes.filter(node => node.cat === 'assistant')
  const toolNodes = nodes.filter(node => node.cat === 'tool')
  const userAlloc = allocateTokenTotal(
    prompt.user,
    userNodes.map(node => node.tokens),
  )
  const injectAlloc = allocateTokenTotal(
    prompt.inject,
    injectNodes.map(node => node.tokens),
  )
  const skillAlloc = allocateTokenTotal(
    prompt.skill,
    skillNodes.map(node => node.tokens),
  )
  const toolAlloc = allocateTokenTotal(
    prompt.tool,
    toolNodes.map(node => node.tokens),
  )
  const thinkingAlloc = allocateTokenTotal(
    ledger.promptAssistant.thinking,
    assistantNodes.map(node => node.reasoning ?? 0),
  )
  const answersAlloc = allocateTokenTotal(
    ledger.promptAssistant.answers,
    assistantNodes.map(node => node.answerTokens ?? 0),
  )
  const callsAlloc = allocateTokenTotal(
    ledger.promptAssistant.calls,
    assistantNodes.map(node => node.callTokens ?? 0),
  )
  const orderedRequests = requests.map((request, index) => ({ request, index })).sort((a, b) => a.request.seq - b.request.seq)
  const outputWeights = requests.map(request => request.output ?? 0)
  const outThinking = allocateTokenTotal(ledger.output.thinking, outputWeights)
  const outAnswers = allocateTokenTotal(ledger.output.answers, outputWeights)
  const outCalls = allocateTokenTotal(ledger.output.calls, outputWeights)
  const slices: TokenSequenceSlice[] = []
  const turnEnds = new Map<number, number>()
  let tokens = 0
  const push = (key: TokenSequenceKey, value: number, meta: SliceMeta = {}): void => {
    if (value > 0) {
      slices.push({ key, value, ...meta })
      tokens += value
    }
  }
  const pushAssistant = (meta: SliceMeta, thinking: number, answers: number, calls: number): void => {
    push('thinking', thinking, meta)
    push('answers', answers, meta)
    push('toolCalls', calls, meta)
  }
  const emitOutput = (requestIndex: number): void => {
    const request = requests[requestIndex]
    const meta: SliceMeta = { ...turnStepFieldsOf(requests[requestIndex]), generated: true }
    pushAssistant(meta, outThinking.values[requestIndex], outAnswers.values[requestIndex], outCalls.values[requestIndex])
    outThinking.values[requestIndex] = 0
    outAnswers.values[requestIndex] = 0
    outCalls.values[requestIndex] = 0
    if (request.turn !== undefined) turnEnds.set(request.turn, tokens)
  }
  let nextRequest = 0
  const emitBefore = (seq: number): void => {
    while (nextRequest < orderedRequests.length && orderedRequests[nextRequest].request.seq < seq) {
      emitOutput(orderedRequests[nextRequest].index)
      nextRequest++
    }
  }
  push('system', prompt.system)
  push('tools', prompt.tools)
  let userIndex = 0
  let injectIndex = 0
  let skillIndex = 0
  let assistantIndex = 0
  let toolIndex = 0
  for (const node of nodes) {
    emitBefore(node.seq)
    if (node.cat === 'user') {
      push('user', userAlloc.values[userIndex])
      userIndex++
    } else if (node.cat === 'inject') {
      push('inject', injectAlloc.values[injectIndex], hintFieldsOf(node.name ?? node.form))
      injectIndex++
    } else if (node.cat === 'skill') {
      push('skill', skillAlloc.values[skillIndex], hintFieldsOf(node.skill ?? node.name))
      skillIndex++
    } else if (node.cat === 'tool') {
      push('toolCalls', toolAlloc.values[toolIndex], hintFieldsOf(node.tool))
      toolIndex++
    } else {
      const first = nextRequest < orderedRequests.length && orderedRequests[nextRequest].request.seq === node.seq ? orderedRequests[nextRequest] : undefined
      const meta = first === undefined ? {} : turnStepFieldsOf(first.request)
      pushAssistant(meta, thinkingAlloc.values[assistantIndex], answersAlloc.values[assistantIndex], callsAlloc.values[assistantIndex])
      if (first !== undefined) {
        while (nextRequest < orderedRequests.length && orderedRequests[nextRequest].request.seq === node.seq) {
          emitOutput(orderedRequests[nextRequest].index)
          nextRequest++
        }
      }
      assistantIndex++
    }
  }
  while (nextRequest < orderedRequests.length) {
    emitOutput(orderedRequests[nextRequest].index)
    nextRequest++
  }
  push('user', userAlloc.rest)
  push('inject', injectAlloc.rest)
  push('skill', skillAlloc.rest)
  push('thinking', thinkingAlloc.rest)
  push('answers', answersAlloc.rest)
  push('toolCalls', toolAlloc.rest)
  push('toolCalls', callsAlloc.rest)
  pushAssistant({ generated: true }, outThinking.rest, outAnswers.rest, outCalls.rest)
  return { slices, turnEnds }
}
