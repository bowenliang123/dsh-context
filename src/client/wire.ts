import {asRecord} from '../shared/decode'
import {estimateSystemTokens} from '../shared/estimate'
import {systemSectionsOf} from '../shared/systemSections'
import type {
  ActivityDay,
  ActivityTally,
  CompactReservePolicy,
  ContextActivity,
  ContextBreakdown,
  ContextHeaders,
  ContextPressure,
  ContextTimeline,
  CostConfidence,
  CostModelUsage,
  SystemPromptNode,
  TimingTotals,
  TokenUsage,
  ToolTimingTotals,
} from '../shared/types'

export {asRecord}

export function numOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function objectsOf<T>(value: unknown): T[] {
  if (!Array.isArray(value)) return []
  return value.filter((v): v is T => v !== null && typeof v === 'object')
}

export function collectionsOf(
  data: Record<string, unknown>,
): Pick<
  ContextTimeline,
  | 'requests'
  | 'events'
  | 'nodes'
  | 'droppedNodes'
  | 'archive'
  | 'surfaceFloor'
  | 'archiveFloor'
  | 'systemArchive'
  | 'fileOps'
  | 'fileOpsFloor'
  | 'commands'
  | 'commandsFloor'
  | 'commandStats'
  | 'spans'
> {
  const commandStats = commandStatsOf(data.commandStats)
  return {
    requests: objectsOf(data.requests),
    events: objectsOf(data.events),
    nodes: objectsOf(data.nodes),
    droppedNodes: numOf(data.droppedNodes),
    archive: objectsOf(data.archive),
    ...(typeof data.surfaceFloor === 'number' ? {surfaceFloor: data.surfaceFloor} : {}),
    ...(typeof data.archiveFloor === 'number' ? {archiveFloor: data.archiveFloor} : {}),
    ...(data.systemArchive !== undefined ? {systemArchive: systemsOf(data.systemArchive)} : {}),
    ...(data.fileOps !== undefined ? {fileOps: objectsOf(data.fileOps)} : {}),
    ...(typeof data.fileOpsFloor === 'number' ? {fileOpsFloor: data.fileOpsFloor} : {}),
    ...(data.commands !== undefined ? {commands: objectsOf(data.commands)} : {}),
    ...(typeof data.commandsFloor === 'number' ? {commandsFloor: data.commandsFloor} : {}),
    ...(commandStats !== undefined ? {commandStats} : {}),
    ...(data.spans !== undefined ? {spans: objectsOf(data.spans)} : {}),
  }
}

function commandStatsOf(value: unknown): ContextTimeline['commandStats'] | undefined {
  const data = asRecord(value)
  if (data === null) return undefined
  return {runs: numOf(data.runs), failed: numOf(data.failed), ms: numOf(data.ms), bg: numOf(data.bg)}
}

function recordsOnly(value: unknown): boolean {
  return Array.isArray(value) && value.every(e => e !== null && typeof e === 'object')
}

function optionalStringsOk(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every(e => typeof e === 'string'))
}

export function unsupportedOf(value: unknown): {current: string; minimum: string} | null {
  const data = asRecord(value)
  if (data === null) return null
  if (typeof data.current !== 'string' || typeof data.minimum !== 'string') return null
  return {current: data.current, minimum: data.minimum}
}

function costOf(value: unknown): ContextTimeline['cost'] | undefined {
  const data = asRecord(value)
  if (data === null || Array.isArray(data)) return undefined
  const out: NonNullable<ContextTimeline['cost']> = {}
  for (const provider of Object.keys(data)) {
    const models = asRecord(data[provider])
    if (models === null || Array.isArray(models)) continue
    const branch: Record<string, CostModelUsage> = {}
    for (const model of Object.keys(models)) {
      const periods = asRecord(models[model])
      if (periods === null || Array.isArray(periods)) continue
      const copy: CostModelUsage = {}
      for (const period of ['peak', 'off'] as const) {
        const b = asRecord(periods[period])
        if (b === null || Array.isArray(b)) continue
        copy[period] = {uncached: numOf(b.uncached), cacheRead: numOf(b.cacheRead), cacheWrite: numOf(b.cacheWrite), output: numOf(b.output)}
      }
      branch[model] = copy
    }
    out[provider] = branch
  }
  return out
}

function rateOk(value: unknown): value is {hit: number; miss: number; write: number; out: number} {
  const rate = asRecord(value)
  if (rate === null) return false
  const fields = ['hit', 'miss', 'write', 'out'] as const
  return fields.every(field => typeof rate[field] === 'number' && Number.isFinite(rate[field]))
}

function costFaceBaseOk(value: unknown): boolean {
  const face = asRecord(value)
  if (face === null) return false
  if (typeof face.provider !== 'string' || typeof face.model !== 'string') return false
  if (!rateOk(face.rate)) return false
  if (typeof face.via !== 'string') return false
  return face.confidence === 'high' || face.confidence === 'medium' || face.confidence === 'low'
}

function costFaceOk(value: unknown): boolean {
  const face = asRecord(value)
  if (!costFaceBaseOk(value)) return false
  const canonical = face?.canonical
  const priceProvider = face?.priceProvider
  const priceModel = face?.priceModel
  const deepseekPeak = face?.deepseekPeak
  return (
    (canonical === undefined || typeof canonical === 'string') &&
    (priceProvider === undefined || typeof priceProvider === 'string') &&
    (priceModel === undefined || typeof priceModel === 'string') &&
    (deepseekPeak === undefined || deepseekPeak === true)
  )
}

function costMissBaseOk(value: unknown): boolean {
  const miss = asRecord(value)
  if (miss === null) return false
  return typeof miss.provider === 'string' && typeof miss.model === 'string' && typeof miss.reason === 'string'
}

function costMissOk(value: unknown): boolean {
  const miss = asRecord(value)
  if (!costMissBaseOk(value)) return false
  return miss?.candidates === undefined || (typeof miss.candidates === 'number' && Number.isFinite(miss.candidates) && miss.candidates >= 0)
}

function costReadOf(value: unknown): ContextTimeline['costRead'] | undefined {
  const data = asRecord(value)
  if (data === null || Array.isArray(data)) return undefined
  const usd = data.usd
  if (usd !== null && (typeof usd !== 'number' || !Number.isFinite(usd))) return undefined
  if (typeof data.ready !== 'boolean') return undefined
  const out: NonNullable<ContextTimeline['costRead']> = {usd, ready: data.ready}
  if (data.faces !== undefined) {
    if (!Array.isArray(data.faces)) return undefined
    const faces: NonNullable<NonNullable<ContextTimeline['costRead']>['faces']> = []
    for (const entry of data.faces) {
      if (!costFaceBaseOk(entry)) continue
      const face = entry as Record<string, unknown>
      const rate = face.rate as {hit: number; miss: number; write: number; out: number}
      faces.push({
        provider: face.provider as string,
        model: face.model as string,
        ...(typeof face.priceProvider === 'string' ? {priceProvider: face.priceProvider} : {}),
        ...(typeof face.priceModel === 'string' ? {priceModel: face.priceModel} : {}),
        rate: {hit: rate.hit, miss: rate.miss, write: rate.write, out: rate.out},
        via: face.via as string,
        confidence: face.confidence as CostConfidence,
        ...(typeof face.canonical === 'string' ? {canonical: face.canonical} : {}),
        ...(face.deepseekPeak === true ? {deepseekPeak: true} : {}),
      })
    }
    if (faces.length > 0) out.faces = faces
  }
  if (data.misses !== undefined) {
    if (!Array.isArray(data.misses)) return undefined
    const misses: NonNullable<NonNullable<ContextTimeline['costRead']>['misses']> = []
    for (const entry of data.misses) {
      if (!costMissBaseOk(entry)) continue
      const miss = entry as Record<string, unknown>
      misses.push({
        provider: miss.provider as string,
        model: miss.model as string,
        reason: miss.reason as string,
        ...(typeof miss.candidates === 'number' && Number.isFinite(miss.candidates) && miss.candidates >= 0 ? {candidates: miss.candidates} : {}),
      })
    }
    if (misses.length > 0) out.misses = misses
  }
  return out
}

function costReadFastOk(value: unknown): boolean {
  if (value === undefined) return true
  const data = asRecord(value)
  if (data === null || Array.isArray(data)) return false
  if (data.usd !== null && (typeof data.usd !== 'number' || !Number.isFinite(data.usd))) return false
  if (typeof data.ready !== 'boolean') return false
  if (data.faces !== undefined && (!Array.isArray(data.faces) || data.faces.length === 0 || !data.faces.every(costFaceOk))) return false
  if (data.misses !== undefined && (!Array.isArray(data.misses) || data.misses.length === 0 || !data.misses.every(costMissOk))) return false
  return true
}

function reservePolicyOf(value: unknown): CompactReservePolicy | undefined {
  const data = asRecord(value)
  if (data === null || Array.isArray(data)) return undefined
  if (typeof data.thresholdRatio !== 'number' || !Number.isFinite(data.thresholdRatio) || data.thresholdRatio <= 0) return undefined
  const headroomTokens = data.headroomTokens
  if (typeof headroomTokens !== 'number' || !Number.isInteger(headroomTokens) || headroomTokens < 0) return undefined
  if (typeof data.deductOutput !== 'boolean' || typeof data.retainGuardTailOnly !== 'boolean' || typeof data.retainTail !== 'boolean' || typeof data.summaryProviderSet !== 'boolean') return undefined
  const maxTokens = data.maxTokens
  if (typeof maxTokens !== 'number' || !Number.isInteger(maxTokens) || maxTokens <= 0) return undefined
  const minSummaryTokens = data.minSummaryTokens
  if (typeof minSummaryTokens !== 'number' || !Number.isInteger(minSummaryTokens) || minSummaryTokens <= 0) return undefined
  if (data.retainRatio !== undefined && (typeof data.retainRatio !== 'number' || !Number.isFinite(data.retainRatio) || data.retainRatio < 0)) return undefined
  if (data.retainTokens !== undefined && (typeof data.retainTokens !== 'number' || !Number.isInteger(data.retainTokens) || data.retainTokens < 0)) return undefined
  if (data.autoEnabled !== undefined && typeof data.autoEnabled !== 'boolean') return undefined
  return {
    thresholdRatio: data.thresholdRatio,
    headroomTokens,
    deductOutput: data.deductOutput,
    retainGuardTailOnly: data.retainGuardTailOnly,
    retainTail: data.retainTail,
    maxTokens,
    minSummaryTokens,
    summaryProviderSet: data.summaryProviderSet,
    ...(typeof data.retainRatio === 'number' ? {retainRatio: data.retainRatio} : {}),
    ...(typeof data.retainTokens === 'number' ? {retainTokens: data.retainTokens} : {}),
    ...(typeof data.autoEnabled === 'boolean' ? {autoEnabled: data.autoEnabled} : {}),
  }
}

function reservePolicyFastOk(value: unknown): boolean {
  if (value === undefined) return true
  return reservePolicyOf(value) !== undefined
}

function costFastOk(value: unknown): boolean {
  if (value === undefined) return true
  const data = asRecord(value)
  if (data === null || Array.isArray(data)) return false
  return Object.keys(data).every(provider => {
    const models = asRecord(data[provider])
    return models !== null && !Array.isArray(models)
  })
}

export function timelineOf(value: unknown): ContextTimeline | null {
  const data = asRecord(value)
  if (data === null) return null
  const current = data.current
  const numericBreakdown =
    current !== null &&
    typeof current === 'object' &&
    ['system', 'tools', 'user', 'inject', 'skill', 'assistant', 'tool', 'total'].every(k => typeof (current as Record<string, unknown>)[k] === 'number')
  if (
    numericBreakdown &&
    recordsOnly(data.requests) &&
    recordsOnly(data.events) &&
    recordsOnly(data.nodes) &&
    recordsOnly(data.archive) &&
    optionalStringsOk(data.skillNames) &&
    systemsFastOk(data.systems) &&
    systemsFastOk(data.systemArchive) &&
    timingFastOk(data.timing) &&
    costFastOk(data.cost) &&
    costReadFastOk(data.costRead) &&
    reservePolicyFastOk(data.reservePolicy)
  )
    return data as unknown as ContextTimeline
  const safeCurrent: Record<string, unknown> = current !== null && typeof current === 'object' ? (current as Record<string, unknown>) : {}
  const cost = costOf(data.cost)
  const costRead = costReadOf(data.costRead)
  const reservePolicy = reservePolicyOf(data.reservePolicy)
  const timing = timingOf(data.timing)
  const unsupported = unsupportedOf(data.unsupported)
  const counts = countsOf(data.counts)
  const last = lastOf(data.last)
  const toolTally = tallyOf(data.toolTally)
  const programTally = tallyOf(data.programTally)
  const commandStats = commandStatsOf(data.commandStats)
  const generatedReasoning = optNumOf(data.generatedReasoning)
  const generatedAnswerTokens = optNumOf(data.generatedAnswerTokens)
  const generatedCallTokens = optNumOf(data.generatedCallTokens)
  const ptcRuns = optNumOf(data.ptcRuns)
  const ptcInnerCalls = optNumOf(data.ptcInnerCalls)
  const safe: ContextTimeline = {
    ok: true,
    ...(unsupported !== null ? {unsupported} : {}),
    ...(typeof data.model === 'string' ? {model: data.model} : {}),
    ...(typeof data.provider === 'string' ? {provider: data.provider} : {}),
    ...(typeof data.reasoningEffort === 'string' ? {reasoningEffort: data.reasoningEffort} : {}),
    ...(typeof data.contextWindow === 'number' ? {contextWindow: data.contextWindow} : {}),
    ...(typeof data.maxOutputTokens === 'number' && Number.isFinite(data.maxOutputTokens) && data.maxOutputTokens > 0 ? {maxOutputTokens: data.maxOutputTokens} : {}),
    current: {
      system: numOf(safeCurrent.system),
      tools: numOf(safeCurrent.tools),
      user: numOf(safeCurrent.user),
      inject: numOf(safeCurrent.inject),
      skill: numOf(safeCurrent.skill),
      assistant: numOf(safeCurrent.assistant),
      assistantReasoning: numOf(safeCurrent.assistantReasoning),
      assistantAnswerTokens: numOf(safeCurrent.assistantAnswerTokens),
      assistantCallTokens: numOf(safeCurrent.assistantCallTokens),
      tool: numOf(safeCurrent.tool),
      total: numOf(safeCurrent.total),
    },
    ...collectionsOf(data),
    ...(typeof data.images === 'number' ? {images: data.images} : {}),
    ...(generatedReasoning !== undefined ? {generatedReasoning} : {}),
    ...(generatedAnswerTokens !== undefined ? {generatedAnswerTokens} : {}),
    ...(generatedCallTokens !== undefined ? {generatedCallTokens} : {}),
    ...(typeof data.toolCalls === 'number' ? {toolCalls: data.toolCalls} : {}),
    ...(ptcRuns !== undefined ? {ptcRuns} : {}),
    ...(ptcInnerCalls !== undefined ? {ptcInnerCalls} : {}),
    ...(data.ptcIncomplete === true ? {ptcIncomplete: true} : {}),
    ...(toolTally !== undefined ? {toolTally} : {}),
    ...(programTally !== undefined ? {programTally} : {}),
    ...(Array.isArray(data.skillNames) ? {skillNames: data.skillNames.filter((name): name is string => typeof name === 'string')} : {}),
    ...(commandStats !== undefined ? {commandStats} : {}),
    ...(typeof data.humanInputs === 'number' ? {humanInputs: data.humanInputs} : {}),
    ...(typeof data.answers === 'number' && Number.isFinite(data.answers) ? {answers: data.answers} : {}),
    ...(typeof data.lastUser === 'string' && data.lastUser !== '' ? {lastUser: data.lastUser.slice(0, 200)} : {}),
    ...(counts !== undefined ? {counts} : {}),
    ...(last !== undefined ? {last} : {}),
    ...(typeof data.detailRev === 'number' && Number.isFinite(data.detailRev) ? {detailRev: data.detailRev} : {}),
    ...(cost !== undefined ? {cost} : {}),
    ...(costRead !== undefined ? {costRead} : {}),
    ...(reservePolicy !== undefined ? {reservePolicy} : {}),
    ...(timing !== null ? {timing} : {}),
    ...(data.systems !== undefined ? {systems: systemsOf(data.systems)} : {}),
  }
  return safe
}

export function systemsOf(value: unknown): SystemPromptNode[] {
  const list = objectsOf<Record<string, unknown>>(value)
  const out: SystemPromptNode[] = []
  for (const entry of list) {
    const {seq, time, tokens} = entry
    if (typeof seq !== 'number' || !Number.isFinite(seq)) continue
    if (typeof time !== 'number' || !Number.isFinite(time)) continue
    if (typeof tokens !== 'number' || !Number.isFinite(tokens)) continue
    const node: SystemPromptNode = {seq, time, tokens}
    if (typeof entry.position === 'number' && Number.isFinite(entry.position)) node.position = entry.position
    if (typeof entry.gone === 'number' && Number.isFinite(entry.gone)) node.gone = entry.gone
    for (const key of ['reset', 'complete', 'rebuilt'] as const) if (entry[key] === true) node[key] = true
    const sections = systemSectionsOf(entry.sections)
    if (sections !== undefined) node.sections = sections
    out.push(node)
  }
  return out.sort((a, b) => (a.position ?? a.seq) - (b.position ?? b.seq) || a.seq - b.seq)
}

function systemsFastOk(value: unknown): boolean {
  if (value === undefined) return true
  if (!Array.isArray(value)) return false
  return value.every(entry => {
    if (entry === null || typeof entry !== 'object') return false
    const {seq, time, tokens} = entry as Record<string, unknown>
    if (!Object.keys(entry as Record<string, unknown>).every(key => key === 'seq' || key === 'time' || key === 'tokens')) return false
    return typeof seq === 'number' && Number.isFinite(seq) && typeof time === 'number' && Number.isFinite(time) && typeof tokens === 'number' && Number.isFinite(tokens)
  })
}

function countsOf(value: unknown): ContextTimeline['counts'] {
  const data = asRecord(value)
  if (data === null) return undefined
  const events = optNumOf(data.events)
  const modelSwitches = optNumOf(data.modelSwitches)
  return {
    turns: numOf(data.turns),
    steps: numOf(data.steps),
    injects: numOf(data.injects),
    compactions: numOf(data.compactions),
    prunes: numOf(data.prunes),
    skills: numOf(data.skills),
    ...(events !== undefined ? {events} : {}),
    ...(modelSwitches !== undefined ? {modelSwitches} : {}),
  }
}

const TALLY_KEYS_MAX = 128

const TALLY_KEY_CHARS_MAX = 120

function tallyOf(value: unknown): Record<string, number> | undefined {
  const data = asRecord(value)
  if (data === null) return undefined
  const out: Record<string, number> = {}
  for (const key of Object.keys(data).slice(0, TALLY_KEYS_MAX)) {
    const count = data[key]
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) continue
    out[key.length > TALLY_KEY_CHARS_MAX ? key.slice(0, TALLY_KEY_CHARS_MAX) : key] = Math.floor(count)
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function lastOf(value: unknown): ContextTimeline['last'] {
  const data = asRecord(value)
  if (data === null) return undefined
  if (typeof data.seq !== 'number' || !Number.isFinite(data.seq)) return undefined
  if (typeof data.total !== 'number' || !Number.isFinite(data.total)) return undefined
  return {seq: data.seq, total: data.total, ...(typeof data.prompt === 'number' && Number.isFinite(data.prompt) ? {prompt: data.prompt} : {})}
}

export function contextPressureOf(value: unknown): ContextPressure | null {
  const data = asRecord(value)
  if (data === null) return null
  const out: ContextPressure = {}
  if (typeof data.pressureTokens === 'number' && Number.isFinite(data.pressureTokens)) out.pressureTokens = data.pressureTokens
  if (typeof data.projectedTokens === 'number' && Number.isFinite(data.projectedTokens)) out.projectedTokens = data.projectedTokens
  if (typeof data.contextWindow === 'number' && Number.isFinite(data.contextWindow)) out.contextWindow = data.contextWindow
  return out
}

export function contextBreakdownOf(value: unknown): ContextBreakdown | null {
  const data = asRecord(value)
  if (data === null) return null
  const {systemTokens, toolsTokens, messageTokens} = data
  if (typeof systemTokens !== 'number' || !Number.isFinite(systemTokens)) return null
  if (typeof toolsTokens !== 'number' || !Number.isFinite(toolsTokens)) return null
  if (typeof messageTokens !== 'number' || !Number.isFinite(messageTokens)) return null
  return {systemTokens, toolsTokens, messageTokens}
}

export function tokenUsageOf(value: unknown): TokenUsage | null {
  const data = asRecord(value)
  if (data === null) return null
  const {uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens} = data
  if (typeof uncachedInputTokens !== 'number' || !Number.isFinite(uncachedInputTokens)) return null
  if (typeof outputTokens !== 'number' || !Number.isFinite(outputTokens)) return null
  if (typeof cacheReadTokens !== 'number' || !Number.isFinite(cacheReadTokens)) return null
  if (typeof cacheWriteTokens !== 'number' || !Number.isFinite(cacheWriteTokens)) return null
  return {uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens}
}

function msNumOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function optNumOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function timingFastOk(value: unknown): boolean {
  if (value === undefined) return true
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const t = value as Record<string, unknown>
  for (const k of ['wallMs', 'ttftMs', 'genMs', 'calls', 'toolsMs', 'toolCalls']) if (typeof t[k] !== 'number') return false
  for (const k of ['reasoningMs', 'textMs', 'toolArgMs', 'reasoningBlocks', 'textBlocks', 'toolArgBlocks', 'toolBusyMs', 'idleMs', 'speedTokens', 'speedMs']) {
    const v = t[k]
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < 0)) return false
  }
  const tools = t.tools
  if (tools === null || typeof tools !== 'object' || Array.isArray(tools)) return false
  for (const k in tools) {
    const row = (tools as Record<string, unknown>)[k]
    if (row === null || typeof row !== 'object') return false
    if (typeof (row as Record<string, unknown>).calls !== 'number') return false
    if (typeof (row as Record<string, unknown>).ms !== 'number') return false
  }
  return true
}

export function timingOf(value: unknown): TimingTotals | null {
  const data = asRecord(value)
  if (data === null) return null
  const tools: Record<string, ToolTimingTotals> = {}
  const rawTools = data.tools
  if (rawTools !== null && typeof rawTools === 'object' && !Array.isArray(rawTools)) {
    for (const k in rawTools) {
      if (k === '__proto__' || !Object.hasOwn(rawTools, k)) continue
      const row = (rawTools as Record<string, unknown>)[k]
      if (row === null || typeof row !== 'object') continue
      const calls = (row as Record<string, unknown>).calls
      const ms = (row as Record<string, unknown>).ms
      if (typeof calls !== 'number' || !(calls >= 0) || typeof ms !== 'number' || !(ms >= 0)) continue
      tools[k] = {calls, ms}
    }
  }
  const totals: TimingTotals = {
    wallMs: msNumOf(data.wallMs),
    ttftMs: msNumOf(data.ttftMs),
    genMs: msNumOf(data.genMs),
    calls: msNumOf(data.calls),
    toolsMs: msNumOf(data.toolsMs),
    toolCalls: msNumOf(data.toolCalls),
    tools,
  }
  const reasoning = optNumOf(data.reasoningMs)
  if (reasoning !== undefined) totals.reasoningMs = reasoning
  const reasoningBlocks = optNumOf(data.reasoningBlocks)
  if (reasoningBlocks !== undefined) totals.reasoningBlocks = reasoningBlocks
  const textMs = optNumOf(data.textMs)
  if (textMs !== undefined) totals.textMs = textMs
  const textBlocks = optNumOf(data.textBlocks)
  if (textBlocks !== undefined) totals.textBlocks = textBlocks
  const toolArgMs = optNumOf(data.toolArgMs)
  if (toolArgMs !== undefined) totals.toolArgMs = toolArgMs
  const toolArgBlocks = optNumOf(data.toolArgBlocks)
  if (toolArgBlocks !== undefined) totals.toolArgBlocks = toolArgBlocks
  const toolBusyMs = optNumOf(data.toolBusyMs)
  if (toolBusyMs !== undefined) totals.toolBusyMs = toolBusyMs
  const idleMs = optNumOf(data.idleMs)
  if (idleMs !== undefined) totals.idleMs = idleMs
  const speedTokens = optNumOf(data.speedTokens)
  if (speedTokens !== undefined) totals.speedTokens = speedTokens
  const speedMs = optNumOf(data.speedMs)
  if (speedMs !== undefined) totals.speedMs = speedMs
  return totals
}

export function activeMsOf(timing: TimingTotals | null | undefined): number {
  const wall = timing !== null && timing !== undefined && Number.isFinite(timing.wallMs) && timing.wallMs > 0 ? timing.wallMs : 0
  const idle = timing?.idleMs
  const carved = idle !== undefined && Number.isFinite(idle) && idle > 0 ? Math.min(idle, wall) : 0
  return wall - carved
}

export function headersOf(value: unknown): ContextHeaders | null {
  const headers = asRecord(value)
  if (headers === null || !Array.isArray(headers.headers)) return null
  for (const h of headers.headers as unknown[]) {
    if (h === null || typeof h !== 'object') return null
    const entry = h as {tools?: unknown; systemTokens?: unknown}
    if (!Array.isArray(entry.tools)) return null
    if (entry.systemTokens !== undefined && (typeof entry.systemTokens !== 'number' || !Number.isFinite(entry.systemTokens))) return null
    for (const t of entry.tools as unknown[]) {
      if (t === null || typeof t !== 'object') return null
      const tool = t as {name?: unknown; tokens?: unknown; plugin?: unknown}
      if (typeof tool.name !== 'string') return null
      if (typeof tool.tokens !== 'number' || !Number.isFinite(tool.tokens)) return null
      if (tool.plugin !== undefined && typeof tool.plugin !== 'string') return null
    }
  }
  let legacy = false
  for (const entry of headers.headers as {systemTokens?: unknown; system?: unknown}[]) {
    if (entry.systemTokens === undefined && typeof entry.system === 'string' && entry.system !== '') {
      legacy = true
      break
    }
  }
  if (!legacy) return headers as unknown as ContextHeaders
  return {
    headers: (headers.headers as {systemTokens?: number; system?: unknown}[]).map(entry => {
      if (entry.systemTokens !== undefined) return entry
      return {...entry, systemTokens: estimateSystemTokens(entry.system) || undefined}
    }),
  } as unknown as ContextHeaders
}

export function activityOf(value: unknown): ContextActivity | null {
  const data = asRecord(value)
  if (data === null) return null
  const rawDays = asRecord(data.days)
  if (rawDays === null || Array.isArray(rawDays)) return null
  let drops: Set<string> | null = null
  let fixes: Map<string, ActivityDay> | null = null
  for (const key in rawDays) {
    if (!Object.hasOwn(rawDays, key)) continue
    const repaired = dayEntryOf(key, rawDays[key])
    if (repaired === undefined) (drops ??= new Set()).add(key)
    else if (repaired !== rawDays[key]) (fixes ??= new Map()).set(key, repaired)
  }
  if (drops === null && fixes === null) return data as unknown as ContextActivity
  const days: Record<string, ActivityDay> = {}
  for (const key of Object.keys(rawDays)) {
    if (drops?.has(key) === true) continue
    days[key] = fixes?.get(key) ?? (rawDays[key] as ActivityDay)
  }
  return {days}
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/

function dayEntryOf(key: string, raw: unknown): ActivityDay | undefined {
  const entry = asRecord(raw)
  const tokens = entry?.tokens
  const requests = entry?.requests
  if (
    !DAY_KEY.test(key) ||
    entry === null ||
    Array.isArray(entry) ||
    typeof tokens !== 'number' ||
    !Number.isFinite(tokens) ||
    tokens < 0 ||
    typeof requests !== 'number' ||
    !Number.isFinite(requests) ||
    requests < 0
  )
    return undefined
  const turns = nonNegativeOf(entry.turns)
  const toolCalls = nonNegativeOf(entry.toolCalls)
  const toolsMs = nonNegativeOf(entry.toolsMs)
  const wallMs = nonNegativeOf(entry.wallMs)
  const clean =
    costWellFormed(entry.cost) &&
    talliesWellFormed(entry.skills) &&
    talliesWellFormed(entry.tools) &&
    talliesWellFormed(entry.cmds) &&
    (entry.turns === undefined || turns !== undefined) &&
    (entry.toolCalls === undefined || toolCalls !== undefined) &&
    (entry.toolsMs === undefined || toolsMs !== undefined) &&
    (entry.wallMs === undefined || wallMs !== undefined)
  if (clean) return entry as unknown as ActivityDay
  const costRaw = costOf(entry.cost)
  const cost = costRaw !== undefined && Object.keys(costRaw).length > 0 ? costRaw : undefined
  const skills = talliesOf(entry.skills)
  const tools = talliesOf(entry.tools)
  const cmds = talliesOf(entry.cmds)
  return {
    tokens,
    requests,
    ...(cost !== undefined ? {cost} : {}),
    ...(turns !== undefined ? {turns} : {}),
    ...(toolCalls !== undefined ? {toolCalls} : {}),
    ...(toolsMs !== undefined ? {toolsMs} : {}),
    ...(wallMs !== undefined ? {wallMs} : {}),
    ...(skills !== undefined ? {skills} : {}),
    ...(tools !== undefined ? {tools} : {}),
    ...(cmds !== undefined ? {cmds} : {}),
  }
}

function nonNegativeOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function costWellFormed(value: unknown): boolean {
  if (value === undefined) return true
  const data = asRecord(value)
  if (data === null || Array.isArray(data)) return false
  let any = false
  for (const provider in data) {
    if (!Object.hasOwn(data, provider)) continue
    const models = asRecord(data[provider])
    if (models === null || Array.isArray(models)) return false
    any = true
    for (const model in models) {
      const periods = asRecord(models[model])
      if (periods === null || Array.isArray(periods)) return false
      for (const period of ['peak', 'off'] as const) {
        const raw = periods[period]
        if (raw === undefined) continue
        const bucket = asRecord(raw)
        if (bucket === null || Array.isArray(bucket)) return false
        for (const k of ['uncached', 'cacheRead', 'cacheWrite', 'output']) {
          const v = bucket[k]
          if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) return false
        }
      }
    }
  }
  return any
}

function talliesWellFormed(value: unknown): boolean {
  if (value === undefined) return true
  const data = asRecord(value)
  if (data === null || Array.isArray(data)) return false
  let any = false
  for (const name in data) {
    if (!Object.hasOwn(data, name)) continue
    const tally = asRecord(data[name])
    const n = tally?.n
    const last = tally?.last
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return false
    if (typeof last !== 'number' || !Number.isFinite(last)) return false
    any = true
  }
  return any
}

export function costFullyQuantified(value: unknown): boolean {
  const data = asRecord(value)
  if (data === null || Array.isArray(data)) return false
  let any = false
  for (const provider of Object.keys(data)) {
    if (provider === '__proto__') return false
    const models = asRecord(data[provider])
    if (models === null || Array.isArray(models)) return false
    for (const model of Object.keys(models)) {
      if (model === '__proto__') return false
      const periods = asRecord(models[model])
      if (periods === null || Array.isArray(periods)) return false
      for (const period of ['peak', 'off'] as const) {
        const bucket = asRecord(periods[period])
        if (bucket === null || Array.isArray(bucket)) continue
        for (const k of ['uncached', 'cacheRead', 'cacheWrite', 'output']) {
          const v = bucket[k]
          if (typeof v !== 'number' || !Number.isFinite(v)) return false
        }
        any = true
      }
    }
  }
  return any
}

function talliesOf(value: unknown): Record<string, ActivityTally> | undefined {
  const data = asRecord(value)
  if (data === null || Array.isArray(data)) return undefined
  const tallies: Record<string, ActivityTally> = {}
  let any = false
  for (const name of Object.keys(data)) {
    const tally = asRecord(data[name])
    const n = tally?.n
    const last = tally?.last
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || typeof last !== 'number' || !Number.isFinite(last)) continue
    tallies[name] = {n, last}
    any = true
  }
  return any ? tallies : undefined
}
