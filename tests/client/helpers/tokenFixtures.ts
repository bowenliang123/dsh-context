import type { TokenSequenceInput } from '../../../src/client/tokenSequence'
import type { GeneratedTokens } from '../../../src/shared/categories'
import type { RequestRecord, Snapshot, SurfaceNode, TokenUsage } from '../../../src/shared/types'

export const TOKEN_USAGE: TokenUsage = { uncachedInputTokens: 300, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 }

export const TOKEN_CURRENT: Snapshot['current'] = {
  system: 100, tools: 50, user: 100, inject: 50, skill: 30,
  assistant: 100, assistantReasoning: 50, assistantAnswerTokens: 30, assistantCallTokens: 20,
  tool: 200, total: 630,
}

export const TOKEN_GENERATED: GeneratedTokens = { reasoning: 50, answers: 30, calls: 20 }

export const TOKEN_NODES: SurfaceNode[] = [
  { seq: 1, cat: 'user', tokens: 100 },
  { seq: 2, cat: 'inject', tokens: 50, name: 'AGENTS.md' },
  { seq: 3, cat: 'skill', tokens: 30, skill: 'dsh-doc' },
  { seq: 4, cat: 'assistant', tokens: 100, reasoning: 50, answerTokens: 30, callTokens: 20 },
  { seq: 5, cat: 'tool', tokens: 200, tool: 'pwsh' },
]

export function tokenRequest(seq: number, over: Partial<RequestRecord> = {}): RequestRecord {
  return {
    seq, time: seq, total: 630, system: 100, tools: 50, user: 100, inject: 50, assistant: 100, tool: 200,
    ...over,
  }
}

export const TOKEN_TURN_NODES: SurfaceNode[] = [
  { seq: 1, cat: 'user', tokens: 100 },
  { seq: 2, cat: 'assistant', tokens: 100, reasoning: 60, answerTokens: 40 },
  { seq: 3, cat: 'user', tokens: 100 },
  { seq: 4, cat: 'assistant', tokens: 100, reasoning: 60, answerTokens: 40 },
]

export const TOKEN_TURN_REQUESTS: RequestRecord[] = [
  tokenRequest(2, { turn: 1, step: 1, output: 40 }),
  tokenRequest(4, { turn: 2, step: 1, output: 60 }),
]

export const TOKEN_REQUESTS: RequestRecord[] = [tokenRequest(4, { output: 100, turn: 1, step: 4 })]

export const TOKEN_INPUT: TokenSequenceInput = {
  usage: TOKEN_USAGE,
  current: TOKEN_CURRENT,
  breakdown: null,
  generated: TOKEN_GENERATED,
  nodes: TOKEN_NODES,
  requests: TOKEN_REQUESTS,
}
