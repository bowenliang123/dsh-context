import {deriveEventMessage, type SessionEvent} from '@deepseek-ai/dsh-session'
import {commandArgsOf, commandArgsRecordOf, commandProgramsOf, commandTool, markersOfText, outcomeOfMarkers} from '../shared/commands'
import {dayKeyOf} from '../shared/days'
import {addSafeCount, ownGet} from '../shared/decode'
import {estimateSystemContent} from '../shared/estimate'
import {opBearingTool, opsOfCall, parseCallArgs, rawArgsNeeded} from '../shared/fileOps'
import {catalogSourceMetaOf} from '../shared/skills'
import type {ContextEventRecord, FileOpRecord, RequestRecord, SlimRequestRecord, SurfaceNode, TimingSpan} from '../shared/types'
import type {FoldBounds} from './config'
import {bumpBg, commandRecordOf, findCommandIndex, jobCallIdOf, jobOutcomePatch, patchBufferedCommand, resultPatchOf, resultTextsOf, setCommand, tallyRun} from './foldCommands'
import {cuaBoundaryToMark, markCuaBoundary} from './foldCua'
import {agentOfInjection, applyCatalogEvent, categoryOf, messageOf, skillNameOf, type MessageLike} from './foldInjections'
import {accumulateCost, addDecodeSpan, addOutputSpeed, bumpToolTotals, carveWindows, durOf, ensureTiming, idleGapWindows, mergeWindows, tokenCountOf, type UsageLike} from './foldMetering'
import {attachPtcSkillsForResult, notePtcSkillDispatch} from './foldPtcSkills'
import {
  TALLY_NAME_CHARS_MAX,
  TALLY_NAMES_MAX,
  countCompaction,
  countInject,
  countModelSwitch,
  countStep,
  countTurnRuns,
  currentContextOf,
  noteCommandCall,
  noteSkillName,
  noteTurn,
  pushEvent,
  slimSurfaceNode,
  trimState,
  type CommandStateRecord,
  type TimelineEvent,
  type TimelineState,
} from './foldState'
import {attachSubTalliesForResult, noteSubToolSettle} from './foldSubTools'
import {dropSystems, pushSystem, systemMetadataOf, systemPositionOf} from './foldSystems'
import {applyWorkflowEvent, askRecordOf} from './foldWorkflow'
import {firstTokenTimeOfStream, replaceRangeOf, streamTimingOf, type DecodeSpan} from './logShapes'
import {
  estimateAnswerTokens,
  estimateCallTokens,
  estimateMessage,
  estimateReasoningTokens,
  estimateToolsTotal,
  firstText,
  imageCountOf,
  injectionSourceName,
  isInjection,
  toolCallNames,
} from './pricing'
import {canonicalPtcEventType, countableToolName, ptcRootCallIdOf, ptcSubCallIdOf} from './ptcEvents'
import {addCallTimingDay, addDecodeTimingDay, addRequestTokens, addStepTimingDay, addToolRunTimingDay, type RequestTokenUsage} from './requestLedger'

function bumpDetailRev(st: TimelineState): void {
  st.detailRev = (st.detailRev ?? 0) + 1
}

const PENDING_CODE_OPS_MAX = 10_000

const PENDING_CODE_CMDS_MAX = 200

const PENDING_CODE_STARTS_MAX = 200

function argsRawOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return undefined
  try {
    return JSON.stringify(value)
  } catch {
    return undefined
  }
}

export function dispatchedSkillOf(data: unknown): string {
  const args = commandArgsRecordOf((data as {arguments?: unknown} | null | undefined)?.arguments)
  const name = args?.name
  return typeof name === 'string' && name !== '' ? name : skillNameOf(data)
}

function pushFileOps(st: TimelineState, ops: FileOpRecord[]): void {
  for (const op of ops) st.fileOps.push(op)
}

function tallyName(map: Record<string, number> | undefined, name: string): Record<string, number> | undefined {
  if (name === '' || name === '__proto__') return undefined
  const key = name.length > TALLY_NAME_CHARS_MAX ? name.slice(0, TALLY_NAME_CHARS_MAX) : name
  const next = {...map}
  if (!Object.hasOwn(next, key) && Object.keys(next).length >= TALLY_NAMES_MAX) return undefined
  next[key] = (Object.hasOwn(next, key) ? next[key] : 0) + 1
  return next
}

function tallyTool(st: TimelineState, name: string): void {
  const next = tallyName(st.toolTally, name)
  if (next !== undefined) st.toolTally = next
}

function countTool(st: TimelineState, name: string): void {
  tallyTool(st, name)
  st.toolCalls = (st.toolCalls ?? 0) + 1
}

function canMarkTransport(state: TimelineState, id: string | undefined): id is string {
  return id !== undefined && id !== '' && Object.hasOwn(state.callNames, id) && state.callNames[id].transport !== true
}

function markTransportOnce(s: TimelineState, state: TimelineState, id: string | undefined): void {
  if (!canMarkTransport(state, id)) return
  s.callNames = {...s.callNames, [id]: {...s.callNames[id], transport: true}}
  s.ptcRuns = (state.ptcRuns ?? 0) + 1
}

function dropPendingStarts(s: TimelineState, state: TimelineState, ids: ReadonlySet<string>): void {
  const keptStarts: Record<string, number> = {}
  for (const [key, value] of Object.entries(state.pendingCodeStarts ?? {})) if (!ids.has(key)) keptStarts[key] = value
  const keptRoots: Record<string, string> = {}
  for (const [key, value] of Object.entries(state.pendingCodeRoots ?? {})) if (!ids.has(key)) keptRoots[key] = value
  if (Object.keys(keptStarts).length > 0) s.pendingCodeStarts = keptStarts
  else delete s.pendingCodeStarts
  if (Object.keys(keptRoots).length > 0) s.pendingCodeRoots = keptRoots
  else delete s.pendingCodeRoots
}

function tallyPrograms(st: TimelineState, tool: Parameters<typeof commandProgramsOf>[0], cmd: string): void {
  let tally = st.programTally
  for (const name of commandProgramsOf(tool, cmd)) {
    const next = tallyName(tally, name)
    if (next !== undefined) tally = next
  }
  if (tally !== undefined && tally !== st.programTally) st.programTally = tally
}

function bufferCodeOps(st: TimelineState, rootCallId: string, ops: FileOpRecord[]): void {
  const pending = st.pendingCodeOps ?? {}
  let total = 0
  for (const k of Object.keys(pending)) total += pending[k].length
  const room = PENDING_CODE_OPS_MAX - total
  if (room <= 0) return
  st.pendingCodeOps = {...pending, [rootCallId]: [...(ownGet(pending, rootCallId) ?? []), ...ops.slice(0, room)]}
}

function omitField(target: TimelineState, field: 'stepApprovals' | 'pendingCodeOps' | 'pendingCodeCmds', key: string): void {
  const rec = target[field]
  if (rec === undefined) return
  const kept = Object.fromEntries(Object.entries(rec).filter(([k]) => k !== key))
  if (Object.keys(kept).length > 0) Reflect.set(target, field, kept)
  else Reflect.deleteProperty(target, field)
}

function archiveRemoved(st: TimelineState, removed: SurfaceNode[], goneSeq: number, bounds: FoldBounds): void {
  if (bounds.headOnly === true) return
  for (const n of removed) st.archived.push({...n, gone: goneSeq})
}

function applyLiveSubsets(st: TimelineState, node: SurfaceNode, sign: 1 | -1): void {
  if (node.reasoning !== undefined) st.assistantReasoning += sign * node.reasoning
  if (node.answerTokens !== undefined) st.assistantAnswerTokens += sign * node.answerTokens
  if (node.callTokens !== undefined) st.assistantCallTokens += sign * node.callTokens
}

function surfaceNodeOf(node: SurfaceNode, bounds: FoldBounds): SurfaceNode {
  return bounds.headOnly === true ? slimSurfaceNode(node) : node
}

interface SurfaceRemoval {
  removed: SurfaceNode[]
  insertAt: number
}

function removeSurfaceSeqs(st: TimelineState, claimed: ReadonlySet<number>, goneSeq: number, bounds: FoldBounds): SurfaceRemoval {
  if (claimed.size === 0) return {removed: [], insertAt: st.surface.length}
  const kept: SurfaceNode[] = []
  const removed: SurfaceNode[] = []
  let insertAt = -1
  for (const n of st.surface) {
    if (claimed.has(n.seq)) {
      if (insertAt < 0) insertAt = kept.length
      st.sums[n.cat] -= n.tokens
      applyLiveSubsets(st, n, -1)
      removed.push(n)
    } else kept.push(n)
  }
  archiveRemoved(st, removed, goneSeq, bounds)
  st.surface = kept
  return {removed, insertAt: insertAt < 0 ? kept.length : insertAt}
}

type SurfaceEventLike = Pick<TimelineEvent, 'seq' | 'time' | 'surfaceOp'>

function applySurface(st: TimelineState, ev: SurfaceEventLike, type: string, message: MessageLike | null | undefined, bounds: FoldBounds): SurfaceNode {
  const cat = categoryOf(type, message ?? undefined)
  const node: SurfaceNode = {seq: ev.seq, time: ev.time, cat, tokens: estimateMessage(message, type === 'assistant/message' || type === 'developer/message')}
  if (cat === 'assistant') {
    const reasoning = estimateReasoningTokens(message?.content)
    if (reasoning > 0) node.reasoning = reasoning
    const answers = estimateAnswerTokens(message?.content)
    if (answers > 0) node.answerTokens = answers
    const calls = estimateCallTokens(message?.content)
    if (calls > 0) node.callTokens = calls
  }
  const imgs = imageCountOf(message?.content)
  if (imgs > 0) node.imgs = imgs
  const source = message?.source
  if (typeof source?.form === 'string') node.form = source.form
  const catalogMeta = catalogSourceMetaOf(source)
  if (catalogMeta !== undefined) Object.assign(node, catalogMeta)
  if (type === 'assistant/message') {
    const text = firstText(message?.content)
    if (text !== '') node.text = text
    else {
      const names = toolCallNames(message?.content)
      if (names.length > 0) node.calls = names.slice(0, 3)
    }
  } else if (type === 'tool/result') {
    const srcId = (source as {callId?: unknown} | undefined)?.callId
    const toolEntry = typeof srcId === 'string' && Object.hasOwn(st.callNames, srcId) ? st.callNames[srcId] : undefined
    if (toolEntry !== undefined) {
      node.tool = toolEntry.name
      if (toolEntry.transport !== true && countableToolName(toolEntry.name)) {
        const timing = ensureTiming(st)
        const dur = durOf(toolEntry.start, ev.time)
        timing.toolsMs += dur
        timing.toolCalls += 1
        bumpToolTotals(timing, toolEntry.name, dur)
        const day = toolEntry.day ?? dayKeyOf(st.stepStart?.time ?? toolEntry.start)
        if (day !== null) st.timingDays = addToolRunTimingDay(st.timingDays, day, dur)
      }
      if (st.stepStart !== undefined) st.stepSpans = [...(st.stepSpans ?? []), {kind: 'tools', start: toolEntry.start, end: ev.time}]
    }
    if (typeof srcId === 'string') {
      st.callNames = Object.fromEntries(Object.entries(st.callNames).filter(([k]) => k !== srcId))
    }
    if (message?.isError === true) node.err = true
  } else if (source?.kind === 'skill-invocation') node.skill = typeof source.name === 'string' ? source.name : '?'
  else if (source?.kind === 'plugin') {
    if (source.form === 'notice' && typeof source.summary === 'string') node.text = source.summary
    else if (source.form === 'snapshot' && Array.isArray(source.sections))
      node.text = source.sections
        .map(s => s?.name)
        .filter(Boolean)
        .join(', ')
        .slice(0, 80)
    else {
      const ptext = firstText(message?.content)
      if (ptext !== '') node.text = ptext
    }
  } else {
    const utext = firstText(message?.content)
    if (utext !== '') node.text = utext
  }

  const shadowedSeqs = st.pendingShadowedSeqs
  const shadowEventSeq = st.pendingShadowEventSeq
  delete st.pendingShadowedSeqs
  delete st.pendingShadowEventSeq

  const op = replaceRangeOf(ev.surfaceOp)
  if (type === 'tool/result') attachSubTalliesForResult(st, node, (message?.source as {callId?: unknown} | undefined)?.callId, op, bounds.headOnly === true)
  if (type === 'tool/result') attachPtcSkillsForResult(st, node, (message?.source as {callId?: unknown} | undefined)?.callId, bounds.headOnly === true, message?.content)
  if (op !== null) {
    if (type === 'tool/result') {
      const priorTool = st.surface.find(n => n.seq >= op.start && n.seq <= op.end && n.tool !== undefined)?.tool
      if (node.tool === undefined && priorTool !== undefined) node.tool = priorTool
    }
    if (Array.isArray(shadowedSeqs) && shadowedSeqs.length > 0) {
      const claimedSeqs = new Set(shadowedSeqs)
      const {removed, insertAt} = removeSurfaceSeqs(st, claimedSeqs, ev.seq, bounds)
      const droppedSystemTokens = dropSystems(st, n => !claimedSeqs.has(n.seq), ev.seq)
      st.sums[cat] += node.tokens
      applyLiveSubsets(st, node, 1)
      st.surface.splice(insertAt, 0, surfaceNodeOf(node, bounds))
      if (shadowEventSeq !== undefined) {
        const removedSum = removed.reduce((sum, n) => sum + n.tokens, 0) + droppedSystemTokens
        const i = st.events.findIndex(e => e.seq === shadowEventSeq)
        if (i >= 0) {
          st.events[i] = {...st.events[i], tokens: Math.max(0, removedSum - node.tokens), ...(st.events[i].kind === 'compaction' ? {grossTokens: removedSum} : {})}
        }
      }
      return node
    }
    let si = -1
    let ei = -1
    for (let i = 0; i < st.surface.length; i++) {
      if (si < 0 && st.surface[i].seq === op.start) si = i
      if (st.surface[i].seq === op.end) {
        ei = i
        break
      }
    }
    if (si >= 0 && ei >= si) {
      const removed = st.surface.splice(si, ei - si + 1, surfaceNodeOf(node, bounds))
      archiveRemoved(st, removed, ev.seq, bounds)
      for (const r of removed) {
        st.sums[r.cat] -= r.tokens
        applyLiveSubsets(st, r, -1)
      }
      st.sums[cat] += node.tokens
      applyLiveSubsets(st, node, 1)
      return node
    }
  }
  st.surface.push(surfaceNodeOf(node, bounds))
  st.sums[cat] += node.tokens
  applyLiveSubsets(st, node, 1)
  return node
}

const ASK_USER_TOOL = 'ask_user_question'

type CloneKey = 'surface' | 'sums' | 'requests' | 'events' | 'archived' | 'callNames' | 'fileOps' | 'timing' | 'commands' | 'commandCalls'

const CLONE_ALL: readonly CloneKey[] = ['surface', 'sums', 'requests', 'events', 'archived', 'callNames', 'fileOps', 'timing', 'commands', 'commandCalls']

const STEP_BEATS_MAX = 1024

export function applyTimeline(state: TimelineState, event: TimelineEvent, bounds: FoldBounds): TimelineState {
  if (
    event.type === 'subagent/catalog' ||
    event.type === 'team/member' ||
    event.type === 'plugin:timeline/tree' ||
    event.type === 'plugin:timeline/import' ||
    event.type === 'plugin:timeline/import-ready' ||
    event.type === 'plugin:timeline/remove' ||
    state.stepStart === undefined ||
    state.stepBeatsFull === true ||
    !Number.isFinite(event.time) ||
    event.time < 0
  )
    return applyTimelineEvent(state, event, bounds)
  const beats = state.stepBeats
  const next = beats !== undefined && beats.length >= STEP_BEATS_MAX ? {...state, stepBeats: [], stepBeatsFull: true} : {...state, stepBeats: [...(beats ?? []), event.time]}
  const applied = applyTimelineEvent(next, event, bounds)
  return applied === next ? state : applied
}

function applyTimelineEvent(state: TimelineState, event: TimelineEvent, bounds: FoldBounds): TimelineState {
  let st: TimelineState | undefined
  const ensure = (keys: readonly CloneKey[] = CLONE_ALL): TimelineState => {
    st = {...state}
    for (const key of keys) {
      if (key === 'surface') st.surface = [...state.surface]
      else if (key === 'sums') st.sums = {...state.sums}
      else if (key === 'requests') st.requests = [...state.requests]
      else if (key === 'events') st.events = [...state.events]
      else if (key === 'archived') st.archived = [...state.archived]
      else if (key === 'callNames') st.callNames = {...state.callNames}
      else if (key === 'fileOps') st.fileOps = [...state.fileOps]
      else if (key === 'commands') st.commands = [...state.commands]
      else if (key === 'commandCalls' && state.commandCalls !== undefined) st.commandCalls = [...state.commandCalls]
      else if (state.timing !== undefined) st.timing = {...state.timing, tools: {...state.timing.tools}}
    }
    return st
  }

  const bumpTrimmedCommand = (callId: string): TimelineState | undefined => {
    if (bounds.headOnly !== true || (state.commandCallsOverflow !== true && state.commandCalls?.includes(callId) !== true)) return undefined
    const s = ensure([])
    bumpDetailRev(s)
    return s
  }

  const data = event.data
  try {
    switch (canonicalPtcEventType(event.type)) {
      case 'request/header': {
        const header = (data?.header ?? {}) as {tools?: unknown[]; config?: {model?: unknown; provider?: unknown; reasoningEffort?: unknown; maxTokens?: unknown}}
        const tools = Array.isArray(header.tools) ? header.tools : []
        const s = ensure(['events'])
        s.toolsTokens = estimateToolsTotal(tools)
        if (header.config && typeof header.config.model === 'string') s.model = header.config.model
        if (header.config && typeof header.config.provider === 'string') s.provider = header.config.provider
        if (header.config && typeof header.config.reasoningEffort === 'string' && header.config.reasoningEffort !== '') s.reasoningEffort = header.config.reasoningEffort
        else delete s.reasoningEffort
        const maxOutputTokens = header.config?.maxTokens
        if (typeof maxOutputTokens === 'number' && Number.isFinite(maxOutputTokens) && maxOutputTokens > 0) s.maxOutputTokens = maxOutputTokens
        else delete s.maxOutputTokens
        if ((data?.reason === 'change' || data?.reason === 'resume') && s.model && s.lastModel && s.model !== s.lastModel) {
          pushEvent(s, {seq: event.seq, time: event.time, kind: 'model', from: s.lastModel, to: s.model})
          countModelSwitch(s)
          bumpDetailRev(s)
        }
        if (s.model) s.lastModel = s.model
        break
      }
      case 'system/message': {
        const s = ensure(['surface', 'sums', 'archived'])
        delete s.pendingShadowedSeqs
        delete s.pendingShadowEventSeq
        const op = replaceRangeOf(event.surfaceOp)
        if (op !== null) {
          dropSystems(s, n => n.seq < op.start || n.seq > op.end, event.seq)
          const claimed = new Set<number>()
          for (const n of s.surface) if (n.seq >= op.start && n.seq <= op.end) claimed.add(n.seq)
          if (removeSurfaceSeqs(s, claimed, event.seq, bounds).removed.length > 0) bumpDetailRev(s)
        }
        pushSystem(s, {
          seq: event.seq,
          time: event.time,
          tokens: estimateSystemContent(messageOf(data)?.content),
          ...systemMetadataOf(event as SessionEvent<'system/message'>, op === null ? event.seq : systemPositionOf(s, op.start)),
        })
        break
      }
      case 'request/context': {
        const contextWindow = data && typeof data.contextWindow === 'number' && Number.isFinite(data.contextWindow) ? data.contextWindow : undefined
        const model = data && typeof data.model === 'string' ? data.model : undefined
        const provider = data && typeof data.provider === 'string' ? data.provider : undefined
        if (contextWindow === undefined && model === undefined && provider === undefined) return state
        if ((contextWindow ?? state.contextWindow) === state.contextWindow && (model ?? state.model) === state.model && (provider ?? state.provider) === state.provider) return state
        const s = ensure([])
        if (contextWindow !== undefined) s.contextWindow = contextWindow
        if (model !== undefined) s.model = model
        if (provider !== undefined) s.provider = provider
        break
      }
      case 'tool/call': {
        if (data && typeof data.callId === 'string' && typeof data.name === 'string') {
          const cmdTool = commandTool(data.name)
          const ask = data.name === ASK_USER_TOOL ? askRecordOf(event.seq, event.time, data) : undefined
          const cuaBoundary = cuaBoundaryToMark(state, data.name)
          const keys: CloneKey[] = cmdTool === null ? ['callNames'] : ['callNames', 'commands']
          if (ask !== undefined || cuaBoundary !== null) keys.push('events')
          if (cmdTool !== null && bounds.headOnly === true) keys.push('commandCalls')
          const s = ensure(keys)
          const argsRaw = bounds.headOnly === true || !rawArgsNeeded(data.name) ? undefined : argsRawOf(data.arguments)
          if (data.callId !== '__proto__') {
            const day = dayKeyOf(state.stepStart?.time ?? event.time)
            s.callNames[data.callId] = {name: data.name, start: event.time, ...(day === null ? {} : {day}), ...(argsRaw !== undefined ? {argsRaw} : {})}
          }
          if (cmdTool !== null) {
            const parsed = commandArgsOf(cmdTool, data.arguments, bounds.maxCommandChars)
            if (parsed !== null) {
              s.commands.push(commandRecordOf({seq: event.seq, time: event.time, tool: cmdTool, parsed, turn: data.turn, step: data.step, call: data.callId}, bounds.headOnly === true))
              tallyPrograms(s, cmdTool, parsed.cmd)
              if (bounds.headOnly === true) noteCommandCall(s, data.callId)
              if (parsed.background === true) bumpBg(s)
              bumpDetailRev(s)
            }
          }
          if (ask !== undefined) {
            pushEvent(s, ask)
            bumpDetailRev(s)
          }
          if (cuaBoundary !== null) markCuaBoundary(s, cuaBoundary, event.seq, event.time)
        }
        break
      }
      case 'job/registered': {
        const callId = jobCallIdOf(data)
        const startedAt = data?.startedAt
        if (callId === undefined || typeof startedAt !== 'number' || !Number.isFinite(startedAt)) return state
        const index = findCommandIndex(state.commands, callId)
        if (index >= 0) {
          const s = ensure(['commands'])
          s.commands[index] = {...s.commands[index], start: startedAt}
          bumpDetailRev(s)
          break
        }
        if (state.pendingCodeCmds === undefined) return bumpTrimmedCommand(callId) ?? state
        const s = ensure([])
        if (!patchBufferedCommand(s, state.pendingCodeCmds, callId, rec => ({...rec, start: startedAt}))) return bumpTrimmedCommand(callId) ?? state
        break
      }
      case 'job/settled': {
        const callId = jobCallIdOf(data)
        const finishedAt = data?.finishedAt
        const status = data?.status
        if (callId === undefined || typeof finishedAt !== 'number' || !Number.isFinite(finishedAt)) return state
        if (status !== 'completed' && status !== 'killed' && status !== 'failed') return state
        const index = findCommandIndex(state.commands, callId)
        if (index >= 0) {
          const s = ensure(['commands'])
          setCommand(s, index, jobOutcomePatch(s.commands[index], status, finishedAt, data?.detail))
          bumpDetailRev(s)
          break
        }
        const pendingCmds = state.pendingCodeCmds
        if (pendingCmds === undefined) return bumpTrimmedCommand(callId) ?? state
        const s = ensure([])
        if (!patchBufferedCommand(s, pendingCmds, callId, rec => jobOutcomePatch(rec, status, finishedAt, data?.detail))) return bumpTrimmedCommand(callId) ?? state
        break
      }
      case 'tool/ptc-dispatch-start': {
        const rootKey = ptcRootCallIdOf(data)
        const subKey = ptcSubCallIdOf(data)
        const name = typeof data?.name === 'string' ? data.name : undefined
        if (rootKey === undefined || subKey === undefined) return state
        const cmdTool = commandTool(name)
        const parsed = cmdTool === null ? null : commandArgsOf(cmdTool, data?.arguments, bounds.maxCommandChars)
        const pending = state.pendingCodeCmds ?? {}
        let total = 0
        for (const k of Object.keys(pending)) total += pending[k].length
        const buffered = cmdTool !== null && parsed !== null && total + 1 <= PENDING_CODE_CMDS_MAX
        const starts = state.pendingCodeStarts ?? {}
        const withStart = Number.isFinite(event.time) && event.time >= 0 ? {...starts, [subKey]: event.time} : starts
        const entries = Object.entries(withStart)
        const overCap = entries.length > PENDING_CODE_STARTS_MAX
        const bounded = overCap ? Object.fromEntries(entries.slice(1)) : withStart
        const candidateRoot = Object.hasOwn(bounded, subKey) && canMarkTransport(state, rootKey) ? rootKey : undefined
        if (!buffered && candidateRoot === undefined && bounded === starts) return state
        const s = ensure(buffered && bounds.headOnly === true ? ['commandCalls'] : [])
        if (bounded !== starts) {
          s.pendingCodeStarts = bounded
          const nextRoots = {...state.pendingCodeRoots, [subKey]: rootKey}
          s.pendingCodeRoots = overCap ? Object.fromEntries(Object.entries(nextRoots).filter(([key]) => key !== entries[0][0])) : nextRoots
        }
        markTransportOnce(s, state, candidateRoot)
        if (!buffered) break
        const rec: CommandStateRecord = commandRecordOf({seq: event.seq, time: event.time, tool: cmdTool, parsed, codeMode: true, call: subKey}, bounds.headOnly === true)
        if (parsed.background === true) bumpBg(s)
        tallyPrograms(s, cmdTool, parsed.cmd)
        if (bounds.headOnly === true) noteCommandCall(s, subKey)
        s.pendingCodeCmds = {...pending, [rootKey]: [...(ownGet(pending, rootKey) ?? []), rec]}
        break
      }
      case 'tool/ptc-dispatch': {
        const rootKey = ptcRootCallIdOf(data)
        const subKey = ptcSubCallIdOf(data)
        if (rootKey === undefined || subKey === undefined) return state
        const name = data?.name
        const toolName = typeof name === 'string' ? name : undefined
        const starts = state.pendingCodeStarts
        const start = starts !== undefined && Object.hasOwn(starts, subKey) ? starts[subKey] : undefined
        const bufferedCmds = ownGet(state.pendingCodeCmds, rootKey)
        const cmdIndex = bufferedCmds?.findIndex(r => r.call === subKey) ?? -1
        const ops =
          bounds.headOnly === true || toolName === undefined
            ? []
            : opsOfCall({
                seq: event.seq,
                time: event.time,
                tool: toolName,
                argsRaw: opBearingTool(toolName) ? argsRawOf(data?.arguments) : undefined,
                meta: data?.meta,
                error: data?.error,
                err: data?.isError === true,
                resultText: toolName === 'apply_patch' ? resultTextsOf(data?.content).join('\n') : undefined,
              })
        const skill = toolName === 'skill' && data?.isError !== true ? dispatchedSkillOf(data) : ''
        const cuaBoundary = cuaBoundaryToMark(state, toolName ?? '')
        const s = ensure(cuaBoundary !== null ? ['timing', 'events'] : ['timing'])
        const outerEntry = Object.hasOwn(state.callNames, rootKey) ? state.callNames[rootKey] : undefined
        markTransportOnce(s, state, rootKey)
        if (start !== undefined) dropPendingStarts(s, state, new Set([subKey]))
        if (toolName !== undefined && countableToolName(toolName)) {
          if (bounds.headOnly !== true) noteSubToolSettle(s, rootKey, toolName, data?.isError === true)
          const timing = ensureTiming(s)
          const dur = start !== undefined ? durOf(start, event.time) : 0
          timing.toolsMs += dur
          timing.toolCalls += 1
          bumpToolTotals(timing, toolName, dur)
          const day = start !== undefined ? (outerEntry?.day ?? dayKeyOf(start)) : dayKeyOf(event.time)
          if (day !== null) s.timingDays = addToolRunTimingDay(s.timingDays, day, dur)
          countTool(s, toolName)
          s.ptcInnerCalls = (state.ptcInnerCalls ?? 0) + 1
        }
        if (skill !== '') noteSkillName(s, skill)
        if (skill !== '' && bounds.headOnly !== true) notePtcSkillDispatch(s, rootKey, subKey, event.seq, skill, data?.content)
        if (ops.length > 0) bufferCodeOps(s, rootKey, ops)
        if (bufferedCmds !== undefined && cmdIndex >= 0) {
          const prev = bufferedCmds[cmdIndex]
          const texts = resultTextsOf(data?.content)
          const markers = markersOfText(texts.at(-1) ?? '')
          const isError = data?.isError === true
          const next: CommandStateRecord = {...prev, ...resultPatchOf(texts, markers), err: isError}
          if (markers.backgroundAck === true) {
            next.background = true
            if (prev.background !== true) bumpBg(s)
          } else {
            const outcome = outcomeOfMarkers(markers, isError)
            next.status = outcome.status
            if (outcome.exit !== undefined) next.exit = outcome.exit
            if (outcome.exitInferred === true) next.exitInferred = true
            next.end = event.time
            next.derived = true
          }
          const list = [...bufferedCmds]
          list[cmdIndex] = next
          s.pendingCodeCmds = {...state.pendingCodeCmds, [rootKey]: list}
        }
        if (cuaBoundary !== null) markCuaBoundary(s, cuaBoundary, event.seq, event.time)
        break
      }
      case 'assistant/attempt': {
        const start = state.stepStart
        if (start === undefined || start.firstToken !== undefined) return state
        const first = firstTokenTimeOfStream(data?.stream)
        if (first === undefined) return state
        const s = ensure([])
        s.stepStart = {time: start.time, firstToken: first}
        break
      }
      case 'step/start': {
        const s = ensure([])
        s.stepStart = {time: event.time}
        delete s.stepSpans
        delete s.stepWaits
        delete s.stepApprovals
        delete s.stepRequestSeq
        delete s.stepBeats
        delete s.stepBeatsFull
        break
      }
      case 'step/end': {
        const start = state.stepStart
        if (start === undefined) return state
        const s = ensure(state.stepRequestSeq !== undefined ? ['timing', 'requests'] : ['timing'])
        const timing = ensureTiming(s)
        const wallMs = durOf(start.time, event.time)
        timing.wallMs += wallMs
        const waits: {start: number; end: number}[] = [...(state.stepWaits ?? [])]
        for (const [, at] of Object.entries(state.stepApprovals ?? {})) waits.push({start: at, end: event.time})
        waits.sort((a, b) => a.start - b.start || a.end - b.end)
        let waitMs = 0
        let waitCursor = start.time
        for (const wait of waits) {
          const from = Math.max(waitCursor, wait.start)
          const to = Math.min(wait.end, event.time)
          if (to > from) {
            waitMs += to - from
            waitCursor = to
          }
        }
        const activeMs = durOf(start.time, event.time) - waitMs
        const last = state.requests.at(-1)
        const responseTime = last !== undefined && last.seq === state.stepRequestSeq ? last.time : undefined
        if (responseTime !== undefined && last !== undefined) s.requests[s.requests.length - 1] = {...last, activeMs}
        const painted: TimingSpan[] = []
        for (const span of state.stepSpans ?? []) {
          const from = Math.max(start.time, span.start)
          const to = Math.min(event.time, span.end)
          if (to > from) painted.push({kind: span.kind, start: from, end: to})
        }
        painted.sort((a, b) => a.start - b.start || a.end - b.end)
        const zoneStart = responseTime ?? start.time
        const gapIdle = state.stepBeatsFull === true ? [] : idleGapWindows(state.stepBeats ?? [], start.time, event.time, zoneStart)
        const waitIdle = mergeWindows(waits.map(w => ({start: Math.max(w.start, zoneStart), end: Math.min(w.end, event.time)})))
        const residueIdle = mergeWindows([...gapIdle, ...waitIdle])
        const flushed: TimingSpan[] = []
        let cursor = start.time
        let idleMs = 0
        for (const span of painted) {
          const from = Math.max(cursor, span.start)
          if (span.end <= from) continue
          idleMs += carveWindows(flushed, 'other', cursor, from, residueIdle)
          idleMs += carveWindows(flushed, span.kind, from, span.end, waitIdle)
          cursor = span.end
        }
        idleMs += carveWindows(flushed, 'other', cursor, event.time, residueIdle)
        if (bounds.headOnly !== true) s.spans = [...state.spans, ...flushed]
        let toolBusyMs = 0
        for (const span of flushed) if (span.kind === 'tools') toolBusyMs += span.end - span.start
        if (timing.toolBusyMs !== undefined) timing.toolBusyMs += toolBusyMs
        if (idleMs > 0) timing.idleMs = (timing.idleMs ?? 0) + idleMs
        const day = dayKeyOf(start.time)
        if (day !== null) s.timingDays = addStepTimingDay(s.timingDays, day, {wallMs, toolBusyMs, idleMs})
        delete s.stepStart
        delete s.stepSpans
        delete s.stepWaits
        delete s.stepApprovals
        delete s.stepRequestSeq
        delete s.stepBeats
        delete s.stepBeatsFull
        bumpDetailRev(s)
        break
      }
      case 'approval/asked': {
        const id = data?.id
        if (state.stepStart === undefined || typeof id !== 'string' || id === '__proto__') return state
        const s = ensure([])
        s.stepApprovals = {...state.stepApprovals, [id]: event.time}
        break
      }
      case 'approval/decided': {
        const id = data?.id
        const open = state.stepApprovals
        const askedAt = ownGet(open, id)
        if (open === undefined || askedAt === undefined) return state
        const s = ensure([])
        s.stepWaits = [...(state.stepWaits ?? []), {start: askedAt, end: event.time}]
        if (typeof id === 'string') omitField(s, 'stepApprovals', id)
        break
      }
      case 'subagent/catalog':
      case 'team/member': {
        const next = applyCatalogEvent(state, event.type, event.seq, event.time, data)
        if (next !== undefined) st = next
        break
      }
      case 'user/message':
      case 'developer/message': {
        const developer = event.type === 'developer/message'
        const msg = developer ? messageOf(data) : (deriveEventMessage(event as never) as MessageLike | null)
        if (developer && (msg === null || !Array.isArray(msg.content))) return state
        const s = ensure(['surface', 'sums', 'archived', 'events'])
        bumpDetailRev(s)
        const node = applySurface(s, event, event.type, msg, bounds)
        const source = msg?.source
        if (developer || isInjection(source)) {
          const rec: ContextEventRecord = {
            seq: event.seq,
            time: event.time,
            kind: 'inject',
            form: typeof source?.form === 'string' && source.form !== '' ? source.form : 'context',
            tokens: node.tokens,
          }
          const agent = agentOfInjection(source, msg?.content, state)
          if (agent !== undefined) {
            rec.agent = agent
            node.agent = agent
          }
          if (source?.kind === 'skill-invocation') {
            rec.sub = 'skill'
            rec.name = typeof source.name === 'string' ? source.name : '?'
          } else {
            const label = injectionSourceName(source)
            if (label !== '') {
              rec.name = label
              node.name = label
            }
            if (source?.form === 'notice' && typeof source.summary === 'string' && source.summary !== '') rec.detail = source.summary
          }
          pushEvent(s, rec)
          countInject(s)
          if (rec.sub === 'skill' && typeof rec.name === 'string') noteSkillName(s, rec.name)
        } else {
          s.humanInputs = (s.humanInputs ?? 0) + 1
          if (node.text !== undefined && node.text !== '') s.lastUser = node.text
        }
        break
      }
      case 'tool/result': {
        const toolMsg = deriveEventMessage(event as never) as MessageLike | null
        const msgSource = toolMsg?.source as {callId?: unknown} | undefined
        const srcId = msgSource?.callId
        const pendingEntry = typeof srcId === 'string' && Object.hasOwn(state.callNames, srcId) ? state.callNames[srcId] : undefined
        const buffered = bounds.headOnly === true ? undefined : ownGet(state.pendingCodeOps, srcId)
        const bufferedCmds = ownGet(state.pendingCodeCmds, srcId)
        const commandCall = pendingEntry !== undefined && commandTool(pendingEntry.name) !== null
        const s = ensure(['surface', 'sums', 'archived', 'events', 'fileOps', 'timing', ...((bufferedCmds?.length ?? 0) > 0 || commandCall ? ['commands' as const] : [])])
        bumpDetailRev(s)
        const node = applySurface(s, event, event.type, toolMsg, bounds)
        const isReplace = replaceRangeOf(event.surfaceOp) !== null
        if (typeof srcId === 'string') {
          const roots = state.pendingCodeRoots
          let openSubs: string[] | undefined
          if (roots !== undefined) {
            for (const key of Object.keys(roots)) if (roots[key] === srcId) (openSubs ??= []).push(key)
          }
          if (openSubs !== undefined) {
            s.ptcIncomplete = true
            dropPendingStarts(s, state, new Set(openSubs))
          }
        }
        if (!isReplace && node.tool === ASK_USER_TOOL) s.humanInputs = (s.humanInputs ?? 0) + 1
        if (pendingEntry?.name === ASK_USER_TOOL && state.stepStart !== undefined) s.stepWaits = [...(state.stepWaits ?? []), {start: pendingEntry.start, end: event.time}]
        if (pendingEntry !== undefined) {
          if (bounds.headOnly !== true) {
            const ops = opsOfCall({
              seq: event.seq,
              time: event.time,
              tool: pendingEntry.name,
              argsRaw: pendingEntry.argsRaw,
              meta: data?.meta,
              error: data?.error,
              err: toolMsg?.isError === true,
              resultText: pendingEntry.name === 'apply_patch' ? resultTextsOf(toolMsg?.content).join('\n') : undefined,
            })
            pushFileOps(s, ops)
          }
          if (typeof srcId === 'string' && commandTool(pendingEntry.name) !== null) {
            const index = findCommandIndex(s.commands, srcId)
            if (index >= 0) {
              const prev = s.commands[index]
              const texts = resultTextsOf(toolMsg?.content)
              const markers = markersOfText(texts.at(-1) ?? '')
              const isError = toolMsg?.isError === true
              const next: CommandStateRecord = {...prev, ...resultPatchOf(texts, markers), resultSeq: event.seq, err: isError}
              if (markers.exit !== undefined) delete next.exitInferred
              const metaCwd = (data?.meta as {cwd?: unknown} | null | undefined)?.cwd
              if (typeof metaCwd === 'string' && metaCwd !== '') next.cwd = metaCwd
              if (markers.backgroundAck === true) {
                next.background = true
                if (prev.background !== true) bumpBg(s)
              } else if (prev.status === 'running') {
                const outcome = outcomeOfMarkers(markers, isError)
                next.status = outcome.status
                if (prev.tool !== 'run_code') {
                  if (outcome.exit !== undefined) next.exit = outcome.exit
                  if (outcome.exitInferred === true) next.exitInferred = true
                }
                next.end = event.time
                next.derived = true
              }
              setCommand(s, index, next)
            }
          }
        }
        if (buffered !== undefined && buffered.length > 0) {
          const program = parseCallArgs(pendingEntry?.argsRaw)?.description
          pushFileOps(
            s,
            buffered.map(op => ({...op, parent: event.seq, ...(typeof program === 'string' && program !== '' ? {program} : {})})),
          )
          if (typeof srcId === 'string') omitField(s, 'pendingCodeOps', srcId)
        }
        if (bufferedCmds !== undefined && bufferedCmds.length > 0) {
          for (const rec of bufferedCmds) {
            const next: CommandStateRecord = {...rec, parent: event.seq}
            s.commands.push(next)
            if (next.status !== 'running') tallyRun(s, next)
          }
          if (typeof srcId === 'string') omitField(s, 'pendingCodeCmds', srcId)
        }
        if (node.tool === 'skill' || node.tool === undefined) {
          const name = skillNameOf(toolMsg)
          if (name !== '') {
            node.skill = name
            node.tool ??= 'skill'
            s.sums.tool -= node.tokens
            node.cat = 'skill'
            s.sums.skill += node.tokens
            if (!isReplace) {
              pushEvent(s, {seq: event.seq, time: event.time, kind: 'inject', form: 'instructions', sub: 'skill', name, tokens: node.tokens})
              countInject(s)
              noteSkillName(s, name)
            }
            if (bounds.headOnly === true) {
              const i = s.surface.findIndex(n => n.seq === node.seq)
              if (i >= 0) s.surface[i] = surfaceNodeOf(node, bounds)
            }
          }
        }
        if (pendingEntry !== undefined && pendingEntry.transport !== true && (node.cat === 'tool' || node.cat === 'skill') && node.tool !== undefined && countableToolName(node.tool)) {
          countTool(s, node.tool)
        }
        break
      }
      case 'assistant/message': {
        const usage = data?.usage as UsageLike | null | undefined
        const s = ensure(['surface', 'sums', 'archived', 'events', 'requests', 'timing'])
        bumpDetailRev(s)
        const total = s.systemTokens + s.toolsTokens + s.sums.user + s.sums.inject + s.sums.skill + s.sums.assistant + s.sums.tool
        const slim: SlimRequestRecord = {time: event.time, seq: event.seq, total}
        const full: RequestRecord | null =
          bounds.headOnly === true
            ? null
            : {...slim, system: s.systemTokens, tools: s.toolsTokens, user: s.sums.user, inject: s.sums.inject, skill: s.sums.skill, assistant: s.sums.assistant, tool: s.sums.tool}
        const record = full ?? slim
        if (data && typeof data.turn === 'number') record.turn = data.turn
        if (data && typeof data.step === 'number') record.step = data.step
        if (state.stepStart !== undefined) s.stepRequestSeq = record.seq
        let output: number | null = null
        let usageIn: RequestTokenUsage | null = null
        if (usage !== null && typeof usage === 'object') {
          const input = tokenCountOf(usage.inputTokens)
          const cacheRead = tokenCountOf(usage.cacheReadTokens)
          const cacheWrite = tokenCountOf(usage.cacheWriteTokens)
          output = tokenCountOf(usage.outputTokens)
          if (input !== null || cacheRead !== null || cacheWrite !== null || output !== null) {
            const buckets = {uncached: input ?? 0, cacheRead: cacheRead ?? 0, cacheWrite: cacheWrite ?? 0, output: output ?? 0}
            usageIn = buckets
            record.prompt = addSafeCount(addSafeCount(buckets.uncached, buckets.cacheRead), buckets.cacheWrite)
            if (full !== null) {
              if (cacheRead !== null) full.cacheRead = cacheRead
              if (output !== null) full.output = output
            }
            accumulateCost(s, event.time, buckets)
          }
        }
        s.requests.push(record)
        const prevLast = state.requests.at(-1)
        s.turnRuns = (state.turnRuns ?? countTurnRuns(state.requests)) + (prevLast === undefined ? (record.turn !== undefined ? 1 : 0) : record.turn === prevLast.turn ? 0 : 1)
        countStep(s)
        noteTurn(s, record.turn)
        const timing = ensureTiming(s)
        timing.calls += 1
        const ledgerDay = dayKeyOf(state.stepStart?.time ?? event.time)
        if (ledgerDay !== null) s.timingDays = addCallTimingDay(s.timingDays, ledgerDay)
        const stepStart = state.stepStart
        if (stepStart !== undefined) {
          const streamTiming = streamTimingOf(data?.stream, event.time)
          const firstToken = stepStart.firstToken ?? streamTiming.firstToken
          if (firstToken !== undefined) {
            const genMs = durOf(firstToken, event.time)
            const ttftMs = durOf(stepStart.time, firstToken)
            timing.ttftMs += ttftMs
            timing.genMs += genMs
            const decodeSpans: DecodeSpan[] = []
            let opened = false
            let cursor = firstToken
            for (const block of streamTiming.spans) {
              const to = Math.min(event.time, block.end)
              if (to <= block.start || to <= firstToken) continue
              const from = opened ? Math.max(cursor, block.start) : firstToken
              if (to <= from) continue
              decodeSpans.push({kind: block.kind, start: from, end: to})
              cursor = to
              opened = true
            }
            s.stepSpans = [...(s.stepSpans ?? []), {kind: 'ttft', start: stepStart.time, end: firstToken}, ...decodeSpans]
            if (output !== null) addOutputSpeed(timing, full, output, genMs)
            const decoded = decodeSpans.map(span => ({kind: span.kind, ms: durOf(span.start, span.end)}))
            for (const span of decoded) addDecodeSpan(timing, span.kind, span.ms)
            if (ledgerDay !== null) s.timingDays = addDecodeTimingDay(s.timingDays, ledgerDay, {ttftMs, genMs, outputTokens: output, spans: decoded})
          }
        }
        const currentBefore = currentContextOf(state)
        const asstMsg = deriveEventMessage(event as never) as MessageLike | null
        const asstNode = applySurface(s, event, event.type, asstMsg, bounds)
        if (asstNode.text !== undefined) s.answers = (s.answers ?? 0) + 1
        const providerReasoning = usage !== null && typeof usage === 'object' ? tokenCountOf(usage.reasoningTokens) : null
        const generated = providerReasoning === null ? (asstNode.reasoning ?? 0) : output === null ? providerReasoning : Math.min(providerReasoning, output)
        if (generated > 0) s.generatedReasoning = addSafeCount(s.generatedReasoning ?? 0, generated)
        const generatedAnswers = asstNode.answerTokens ?? 0
        if (generatedAnswers > 0) s.generatedAnswerTokens = addSafeCount(s.generatedAnswerTokens ?? 0, generatedAnswers)
        const generatedCalls = asstNode.callTokens ?? 0
        if (generatedCalls > 0) s.generatedCallTokens = addSafeCount(s.generatedCallTokens ?? 0, generatedCalls)
        if (usageIn !== null && ledgerDay !== null) {
          s.tokenDays = addRequestTokens(s.tokenDays, ledgerDay, currentBefore, usageIn, {reasoning: generated, answers: generatedAnswers, calls: generatedCalls})
        }
        break
      }
      case 'session/end-seed': {
        if (data?.inherited !== true) break
        const s = ensure([])
        s.cost = {}
        delete s.generatedReasoning
        delete s.generatedAnswerTokens
        delete s.generatedCallTokens
        delete s.timingDays
        delete s.tokenDays
        break
      }
      case 'plan/mode': {
        if (data && typeof data.active === 'boolean') {
          const s = ensure(['events'])
          pushEvent(s, {seq: event.seq, time: event.time, kind: 'mode', name: data.active ? 'plan.on' : 'plan.off'})
          bumpDetailRev(s)
        }
        break
      }
      case 'goal/change':
      case 'todo/write':
      case 'team/task':
        st = applyWorkflowEvent(state, event)
        break
      case 'compaction/summary':
      case 'compaction/prune': {
        const s = ensure(['events'])
        bumpDetailRev(s)
        if (data && Array.isArray(data.shadowedSeqs)) {
          s.pendingShadowedSeqs = data.shadowedSeqs.filter((x): x is number => typeof x === 'number')
          s.pendingShadowEventSeq = event.seq
        }
        countCompaction(s, event.type === 'compaction/summary' ? 'compaction' : 'prune')
        pushEvent(s, {
          seq: event.seq,
          time: event.time,
          kind: event.type === 'compaction/summary' ? 'compaction' : 'prune',
          tokens: data && typeof data.shadowedTokenCount === 'number' ? data.shadowedTokenCount : 0,
          ...(event.type === 'compaction/summary' && data && Array.isArray(data.shadowedSeqs) ? {count: data.shadowedSeqs.length} : {}),
        })
        break
      }
      default:
        st = applyWorkflowEvent(state, event)
        break
    }
  } catch {
    st = undefined
  }

  if (st !== undefined) {
    trimState(st, bounds)
    return st
  }
  return state
}
export {skillNameOf}
export {createTimelineState, trimToLastTurns, type TimelineEvent, type TimelineState} from './foldState'
export {addBilledUsage, isBeijingPeak, tokenCountOf, type BilledUsage, type UsageLike} from './foldMetering'
export {buildTimelineDetail, buildTimelineHead, buildTimelineView} from './foldWire'
