import {textBytes, WIRE_BYTES} from '../shared/bytes'
import type {
  Category,
  CommandRecord,
  CommandStats,
  ContextEventRecord,
  FileOpRecord,
  SessionCostUsage,
  SlimRequestRecord,
  Snapshot,
  SurfaceNode,
  SurfaceNodeWindow,
  SystemPromptNode,
  TimingDay,
  TimingSpan,
  TimingTotals,
  TokenPartTotals,
} from '../shared/types'
import {HISTORY_LIMIT, type FoldBounds} from './config'
import type {PendingSubTally} from './foldSubTools'
import {trimSystemArchive} from './foldSystems'

export function slimSurfaceNode(node: SurfaceNode): SurfaceNode {
  const slim: SurfaceNode = {seq: node.seq, cat: node.cat, tokens: node.tokens}
  if (node.reasoning !== undefined) slim.reasoning = node.reasoning
  if (node.answerTokens !== undefined) slim.answerTokens = node.answerTokens
  if (node.callTokens !== undefined) slim.callTokens = node.callTokens
  if (node.imgs !== undefined) slim.imgs = node.imgs
  if (node.tool !== undefined) slim.tool = node.tool
  return slim
}

export function currentContextOf(state: TimelineState): Snapshot['current'] {
  const total = state.systemTokens + state.toolsTokens + state.sums.user + state.sums.inject + state.sums.skill + state.sums.assistant + state.sums.tool
  return {
    system: state.systemTokens,
    tools: state.toolsTokens,
    user: state.sums.user,
    inject: state.sums.inject,
    skill: state.sums.skill,
    assistant: state.sums.assistant,
    assistantReasoning: state.assistantReasoning,
    assistantAnswerTokens: state.assistantAnswerTokens,
    assistantCallTokens: state.assistantCallTokens,
    tool: state.sums.tool,
    total,
  }
}

export interface CommandStateRecord extends CommandRecord {
  call?: string
}

export interface TimelineEvent {
  type: string
  seq: number
  time: number
  data?: Record<string, unknown>
  surfaceOp?: unknown
}

export interface AgentAlias {
  catalogName?: string
  memberName?: string
  catalogLabel?: string
}

export type WorkflowTodoStatus = 'pending' | 'in_progress' | 'completed'

export type WorkflowTeamTaskStatus = WorkflowTodoStatus | 'deleted'

export type TimelineTaskStatus = 'pending' | 'active' | 'paused' | 'blocked' | 'done' | 'retired'

export interface PendingPtcSkill {
  name: string
  sub: string
  seq: number
  block: string
  inst: string
  instFullLen: number
}

export interface TimelineState {
  surface: SurfaceNode[]
  sums: Record<Category, number>
  assistantReasoning: number
  assistantAnswerTokens: number
  assistantCallTokens: number
  systemTokens: number
  systems?: SystemPromptNode[]
  systemArchive?: SystemPromptNode[]
  toolsTokens: number
  model?: string
  provider?: string
  reasoningEffort?: string
  lastModel?: string
  contextWindow?: number
  maxOutputTokens?: number
  requests: SlimRequestRecord[]
  turnRuns?: number
  totals?: CumulativeTotals
  events: ContextEventRecord[]
  archived: SurfaceNode[]
  cost?: SessionCostUsage
  generatedReasoning?: number
  generatedAnswerTokens?: number
  generatedCallTokens?: number
  humanInputs?: number
  answers?: number
  lastUser?: string
  archiveFloor?: number
  detailRev?: number
  timing?: TimingTotals
  timingDays?: Record<string, TimingDay>
  tokenDays?: Record<string, TokenPartTotals>
  stepStart?: {time: number; firstToken?: number}
  stepWaits?: {start: number; end: number}[]
  stepApprovals?: Record<string, number>
  stepRequestSeq?: number
  stepBeats?: number[]
  stepBeatsFull?: boolean
  spans: TimingSpan[]
  stepSpans?: TimingSpan[]
  callNames: Record<string, {name: string; start: number; day?: string; argsRaw?: string; transport?: true}>
  pendingShadowedSeqs?: number[]
  pendingShadowEventSeq?: number
  fileOps: FileOpRecord[]
  fileOpsFloor?: number
  commands: CommandStateRecord[]
  commandsFloor?: number
  commandStats?: CommandStats
  toolTally?: Record<string, number>
  toolCalls?: number
  ptcRuns?: number
  ptcInnerCalls?: number
  ptcIncomplete?: boolean
  pendingCodeRoots?: Record<string, string>
  programTally?: Record<string, number>
  commandCalls?: string[]
  commandCallsOverflow?: boolean
  agents?: Record<string, AgentAlias>
  todoItems?: Record<string, WorkflowTodoStatus>
  teamTasks?: Record<string, WorkflowTeamTaskStatus>
  timelineTrees?: Record<string, Record<string, TimelineTaskStatus> | null>
  timelineImport?: {callId: string; treeId: string; name?: string; tasks: Record<string, TimelineTaskStatus> | null}
  pendingCodeCmds?: Record<string, CommandStateRecord[]>
  pendingCodeOps?: Record<string, FileOpRecord[]>
  pendingCodeStarts?: Record<string, number>
  pendingSubTallies?: Record<string, PendingSubTally>
  pendingPtcSkills?: Record<string, PendingPtcSkill[]>
  cuaMarkedReqSeq?: number
}

const stateBytes = new WeakMap<TimelineState, number>()

function nodeBytesOf(node: SurfaceNode): number {
  let bytes = WIRE_BYTES.node + textBytes(node.text) + textBytes(node.name) + textBytes(node.tool) + textBytes(node.skill) + textBytes(node.agent) + textBytes(node.form)
  for (const entry of node.catalog ?? []) bytes += WIRE_BYTES.entry + textBytes(entry.name) + textBytes(entry.description)
  for (const item of node.subTools ?? []) bytes += textBytes(item.name) + 16
  for (const n of node.subNames ?? []) bytes += textBytes(n)
  for (const s of node.ptcSkills ?? []) bytes += textBytes(s.name) + textBytes(s.text) + 32
  return bytes
}

function commandBytesOf(rec: CommandStateRecord): number {
  return WIRE_BYTES.command + textBytes(rec.cmd) + textBytes(rec.tool) + textBytes(rec.description) + textBytes(rec.cwd)
}

function systemBytesOf(node: SystemPromptNode): number {
  let bytes = WIRE_BYTES.system
  for (const section of node.sections ?? []) bytes += 48 + textBytes(section.name) + (section.noticeIndex?.length ?? 0) * 8
  return bytes
}

export function stateBytesOf(state: TimelineState): number {
  const known = stateBytes.get(state)
  if (known !== undefined) return known
  let bytes =
    WIRE_BYTES.base +
    state.requests.length * WIRE_BYTES.request +
    state.events.length * WIRE_BYTES.event +
    state.fileOps.length * WIRE_BYTES.fileOp +
    state.commands.length * WIRE_BYTES.command +
    state.spans.length * WIRE_BYTES.span +
    (state.stepWaits?.length ?? 0) * 16 +
    (state.stepBeats?.length ?? 0) * 8 +
    (state.stepSpans?.length ?? 0) * WIRE_BYTES.span +
    (state.pendingShadowedSeqs?.length ?? 0) * 8 +
    (state.commandCalls?.length ?? 0) * 24 +
    textBytes(state.lastUser)
  for (const node of state.surface) bytes += nodeBytesOf(node)
  for (const node of state.archived) bytes += nodeBytesOf(node)
  for (const node of state.systems ?? []) bytes += systemBytesOf(node)
  for (const node of state.systemArchive ?? []) bytes += systemBytesOf(node)
  for (const op of state.fileOps) bytes += WIRE_BYTES.fileOp + textBytes(op.path) + textBytes(op.tool) + textBytes(op.detail) + textBytes(op.program)
  for (const rec of state.commands) bytes += commandBytesOf(rec)
  for (const event of state.events) {
    bytes += WIRE_BYTES.event + textBytes(event.name) + textBytes(event.detail) + textBytes(event.agent)
    if (event.items !== undefined) for (const item of event.items) bytes += textBytes(item)
  }
  for (const key of Object.keys(state.callNames)) {
    const entry = state.callNames[key]
    bytes += WIRE_BYTES.entry + textBytes(key) + textBytes(entry.name) + textBytes(entry.argsRaw)
  }
  for (const key of Object.keys(state.timingDays ?? {})) bytes += WIRE_BYTES.entry + textBytes(key)
  for (const key of Object.keys(state.tokenDays ?? {})) bytes += WIRE_BYTES.entry + textBytes(key)
  const agents = state.agents ?? {}
  for (const key of Object.keys(agents)) {
    const entry = agents[key]
    bytes += WIRE_BYTES.entry + textBytes(key) + textBytes(entry.catalogName) + textBytes(entry.memberName) + textBytes(entry.catalogLabel)
  }
  for (const key of Object.keys(state.todoItems ?? {})) bytes += WIRE_BYTES.entry + textBytes(key)
  for (const key of Object.keys(state.teamTasks ?? {})) bytes += WIRE_BYTES.entry + textBytes(key)
  const timelineTrees = state.timelineTrees ?? {}
  for (const treeId of Object.keys(timelineTrees)) {
    bytes += WIRE_BYTES.entry + textBytes(treeId)
    const tasks = timelineTrees[treeId]
    if (tasks !== null) for (const taskId of Object.keys(tasks)) bytes += WIRE_BYTES.entry + textBytes(taskId)
  }
  const pendingTasks = state.timelineImport?.tasks
  if (pendingTasks !== undefined && pendingTasks !== null) for (const taskId of Object.keys(pendingTasks)) bytes += WIRE_BYTES.entry + textBytes(taskId)
  for (const key of Object.keys(state.totals?.skills ?? {})) bytes += WIRE_BYTES.entry + textBytes(key)
  const pendingCmds = state.pendingCodeCmds ?? {}
  for (const key of Object.keys(pendingCmds)) {
    bytes += WIRE_BYTES.entry + textBytes(key)
    for (const rec of pendingCmds[key]) bytes += commandBytesOf(rec)
  }
  const pendingOps = state.pendingCodeOps ?? {}
  for (const key of Object.keys(pendingOps)) {
    bytes += WIRE_BYTES.entry + textBytes(key)
    for (const op of pendingOps[key]) bytes += WIRE_BYTES.fileOp + textBytes(op.path) + textBytes(op.detail)
  }
  const pendingRoots = state.pendingCodeRoots ?? {}
  for (const key of Object.keys(pendingRoots)) bytes += WIRE_BYTES.entry + textBytes(key) + textBytes(pendingRoots[key])
  const pendingSubs = state.pendingSubTallies ?? {}
  for (const key of Object.keys(pendingSubs)) {
    const rec = pendingSubs[key]
    bytes += WIRE_BYTES.entry + textBytes(key)
    for (const item of rec.items) bytes += textBytes(item.name) + 16
    for (const n of rec.names) bytes += textBytes(n)
  }
  for (const key of Object.keys(state.pendingPtcSkills ?? {})) {
    bytes += WIRE_BYTES.entry + textBytes(key)
    for (const item of state.pendingPtcSkills?.[key] ?? []) bytes += textBytes(item.name) + textBytes(item.sub) + textBytes(item.block) + textBytes(item.inst) + 32
  }
  stateBytes.set(state, bytes)
  return bytes
}

export function archiveWindowOf(state: TimelineState, tail: number): {archive: SurfaceNode[]; archiveFloor?: number} {
  let drop = 0
  const oldestReq = state.requests.length > 0 ? state.requests[0].seq : undefined
  if (oldestReq !== undefined) {
    while (drop < state.archived.length && (state.archived[drop].gone ?? Infinity) <= oldestReq) drop++
  }
  if (state.archived.length - drop > tail) drop = state.archived.length - tail
  if (drop === 0) return {archive: state.archived, ...(state.archiveFloor !== undefined ? {archiveFloor: state.archiveFloor} : {})}
  const stateFloor = state.archiveFloor
  const dropFloor = state.archived[drop - 1].gone
  if (stateFloor === undefined && dropFloor === undefined) return {archive: state.archived.slice(drop)}
  return {archive: state.archived.slice(drop), archiveFloor: Math.max(stateFloor ?? 0, dropFloor ?? 0)}
}

function pinnedSurfaceNode(node: SurfaceNode): boolean {
  return node.cat === 'inject' || node.cat === 'skill' || node.ptcSkills !== undefined
}

export function surfaceWindowOf(state: TimelineState, tail: number, archiveTail: number): SurfaceNodeWindow {
  const overflowCount = Math.max(0, state.surface.length - tail)
  const overflow = state.surface.slice(0, overflowCount)
  const kept = state.surface.slice(overflowCount)
  const pinned = overflow.filter(pinnedSurfaceNode)
  const nodes = pinned.length > 0 ? [...pinned, ...kept] : kept
  const droppedNodes = overflowCount - pinned.length
  const archive = archiveWindowOf(state, archiveTail)
  const window: SurfaceNodeWindow = {nodes, droppedNodes, archive: archive.archive}
  if (droppedNodes > 0) {
    let floor = 0
    for (const node of overflow) if (!pinnedSurfaceNode(node)) floor = Math.max(floor, node.seq)
    window.surfaceFloor = floor
  }
  if (archive.archiveFloor !== undefined) window.archiveFloor = archive.archiveFloor
  return window
}

export function trimToLastTurns(requests: SlimRequestRecord[], maxTurns: number): SlimRequestRecord[] {
  let runs = 0
  let start = requests.length
  let prevTurn: number | undefined
  for (let i = requests.length - 1; i >= 0; i--) {
    const turn = requests[i].turn
    if (turn !== prevTurn) {
      if (runs >= maxTurns) break
      runs++
      prevTurn = turn
    }
    start = i
  }
  return requests.slice(start)
}

export function countTurnRuns(requests: readonly SlimRequestRecord[]): number {
  let runs = 0
  let prevTurn: number | undefined
  for (const r of requests) {
    if (r.turn !== prevTurn) {
      runs++
      prevTurn = r.turn
    }
  }
  return runs
}

export function trimState(st: TimelineState, bounds: FoldBounds): void {
  st.turnRuns = st.turnRuns ?? countTurnRuns(st.requests)
  if (st.turnRuns > bounds.maxKeptTurns) {
    st.requests = trimToLastTurns(st.requests, bounds.maxKeptTurns)
    st.turnRuns = countTurnRuns(st.requests)
  }
  if (st.requests.length > bounds.maxRequestSteps) {
    st.requests = st.requests.slice(-bounds.maxRequestSteps)
    st.turnRuns = countTurnRuns(st.requests)
  }
  if (st.events.length > bounds.maxEvents) st.events = st.events.slice(-bounds.maxEvents)
  if (st.spans.length > bounds.maxSpans) st.spans = st.spans.slice(-bounds.maxSpans)
  if (st.fileOps.length > bounds.maxFileOps) {
    const drop = st.fileOps.length - bounds.maxFileOps
    st.fileOpsFloor = Math.max(st.fileOpsFloor ?? 0, st.fileOps[drop - 1].seq)
    st.fileOps = st.fileOps.slice(drop)
  }
  if (st.commands.length > bounds.maxCommands) {
    let excess = st.commands.length - bounds.maxCommands
    let floor = 0
    const kept: CommandStateRecord[] = []
    for (const rec of st.commands) {
      if (excess > 0 && rec.status !== 'running') {
        excess--
        floor = Math.max(floor, rec.seq)
        continue
      }
      kept.push(rec)
    }
    if (kept.length > bounds.maxCommands) {
      const extra = kept.length - bounds.maxCommands
      for (const rec of kept.slice(0, extra)) floor = Math.max(floor, rec.seq)
      kept.splice(0, extra)
    }
    st.commandsFloor = Math.max(st.commandsFloor ?? 0, floor)
    st.commands = kept
  }
  if (bounds.headOnly === true) {
    trimHeadState(st)
    return
  }
  if (st.archived.length > 0 && bounds.maxRequestSteps !== HISTORY_LIMIT) {
    let drop = 0
    const oldestReq = st.requests.length > 0 ? st.requests[0].seq : undefined
    if (oldestReq !== undefined) {
      while (drop < st.archived.length && (st.archived[drop].gone ?? Infinity) <= oldestReq) drop++
    }
    if (drop > 0) {
      const floor = st.archived[drop - 1].gone
      if (floor !== undefined) st.archiveFloor = Math.max(st.archiveFloor ?? 0, floor)
      st.archived = st.archived.slice(drop)
    }
  }
  if (bounds.maxRequestSteps !== HISTORY_LIMIT) trimSystemArchive(st)
}

const COMMAND_CALLS_MAX = 1024

export function noteCommandCall(st: TimelineState, callId: string): void {
  if (callId === '') return
  const calls = st.commandCalls
  if (calls === undefined) {
    st.commandCalls = [callId]
    return
  }
  if (calls.includes(callId)) return
  calls.push(callId)
  if (calls.length > COMMAND_CALLS_MAX) {
    calls.splice(0, calls.length - COMMAND_CALLS_MAX)
    st.commandCallsOverflow = true
  }
}

export function trimHeadState(st: TimelineState): void {
  if (st.requests.length > 2) st.requests = st.requests.slice(-2)
  if (st.events.length > 0) st.events = []
  if (st.agents !== undefined) delete st.agents
  if (st.commands.length > 0) st.commands = st.commands.filter(rec => rec.status === 'running').slice(-16)
  if (st.fileOps.length > 0) st.fileOps = []
  if (st.spans.length > 0) st.spans = []
  if (st.archived.length > 0) st.archived = []
  if (st.systemArchive !== undefined && st.systemArchive.length > 0) st.systemArchive = []
}

export const SKILL_NAMES_MAX = 500

export const TALLY_NAMES_MAX = 128

export const TALLY_NAME_CHARS_MAX = 120

export const TODO_ITEMS_MAX = 128

export const TEAM_TASKS_MAX = 256

export const TIMELINE_TREES_MAX = 64

export const TIMELINE_TREES_MAP_MAX = 128

export const TIMELINE_TREE_TASKS_MAX = 1000

export interface CumulativeTotals {
  turns: number
  steps: number
  events: number
  injects: number
  compactions: number
  prunes: number
  modelSwitches: number
  skills: Record<string, true>
  lastTurn?: number
}

function emptyTotals(): CumulativeTotals {
  return {turns: 0, steps: 0, events: 0, injects: 0, compactions: 0, prunes: 0, modelSwitches: 0, skills: {}}
}

function ownedTotals(st: TimelineState): CumulativeTotals {
  return st.totals === undefined ? emptyTotals() : {...st.totals}
}

export function countStep(st: TimelineState): void {
  const totals = ownedTotals(st)
  totals.steps += 1
  st.totals = totals
}

export function countInject(st: TimelineState): void {
  const totals = ownedTotals(st)
  totals.injects += 1
  st.totals = totals
}

export function countCompaction(st: TimelineState, kind: 'compaction' | 'prune'): void {
  const totals = ownedTotals(st)
  if (kind === 'compaction') totals.compactions += 1
  else totals.prunes += 1
  st.totals = totals
}

export function countModelSwitch(st: TimelineState): void {
  const totals = ownedTotals(st)
  totals.modelSwitches += 1
  st.totals = totals
}

export function pushEvent(st: TimelineState, record: ContextEventRecord): void {
  const totals = ownedTotals(st)
  totals.events += 1
  st.totals = totals
  st.events.push(record)
}

export function noteTurn(st: TimelineState, turn: number | undefined): void {
  const label = turn !== undefined && Number.isFinite(turn) ? turn : 0
  if (st.totals?.lastTurn === label) return
  const totals = ownedTotals(st)
  totals.turns += 1
  totals.lastTurn = label
  st.totals = totals
}

export function noteSkillName(st: TimelineState, name: string): void {
  if (name === '' || name === '__proto__') return
  const current = st.totals
  if (current !== undefined && Object.hasOwn(current.skills, name)) return
  if (current !== undefined && Object.keys(current.skills).length >= SKILL_NAMES_MAX) return
  const totals = ownedTotals(st)
  totals.skills = {...totals.skills, [name]: true}
  st.totals = totals
}

export function createTimelineState(): TimelineState {
  return {
    surface: [],
    sums: {user: 0, inject: 0, skill: 0, assistant: 0, tool: 0},
    assistantReasoning: 0,
    assistantAnswerTokens: 0,
    assistantCallTokens: 0,
    systemTokens: 0,
    toolsTokens: 0,
    requests: [],
    turnRuns: 0,
    totals: emptyTotals(),
    events: [],
    archived: [],
    callNames: {},
    fileOps: [],
    commands: [],
    spans: [],
  }
}
