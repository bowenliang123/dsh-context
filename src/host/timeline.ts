import type {SessionEvent} from '@deepseek-ai/dsh-session'
import {z} from 'zod'
import {TIMING_OPTIONAL_KEYS, TOKEN_PART_KEYS, type ContextTimeline, type TimingOptionalKey} from '../shared/types'
import {resolveBounds, type Config, type FoldBounds} from './config'
import {withCost, type CostSource} from './cost'
import {applyTimeline} from './fold'
import {createTimelineState, type TimelineState} from './foldState'
import {buildTimelineHead, buildTimelineView} from './foldWire'
import type {WiredProjection} from './projection'
import {withReservePolicy, type ReserveSource} from './reservePolicy'

const surfaceNodeSchema = z
  .object({
    seq: z.number().int().nonnegative(),
    time: z.number().optional(),
    cat: z.enum(['user', 'inject', 'skill', 'assistant', 'tool']),
    tokens: z.number().int().nonnegative(),
    reasoning: z.number().int().nonnegative().optional(),
    answerTokens: z.number().int().nonnegative().optional(),
    callTokens: z.number().int().nonnegative().optional(),
    imgs: z.number().int().nonnegative().optional(),
    gone: z.number().int().nonnegative().optional(),
    form: z.string().optional(),
    name: z.string().optional(),
    text: z.string().optional(),
    tool: z.string().optional(),
    err: z.boolean().optional(),
    skill: z.string().optional(),
    catalog: z.array(z.object({name: z.string(), description: z.string()}).strict()).optional(),
    catalogUpdate: z.boolean().optional(),
    catalogIncomplete: z.boolean().optional(),
    calls: z.array(z.string()).optional(),
    agent: z.string().optional(),
    subTools: z.array(z.object({name: z.string(), count: z.number().int().nonnegative()}).strict()).optional(),
    subNames: z.array(z.string()).optional(),
    subTotal: z.number().int().nonnegative().optional(),
    subErr: z.number().int().nonnegative().optional(),
    ptcSkills: z
      .array(z.object({name: z.string(), seq: z.number().int().nonnegative(), tokens: z.number().int().nonnegative(), text: z.string(), partial: z.boolean().optional()}).strict())
      .optional(),
  })
  .strict()

const systemPromptNodeSchema = z
  .object({
    seq: z.number().int().nonnegative(),
    time: z.number(),
    tokens: z.number().int().nonnegative(),
    position: z.number().int().nonnegative().optional(),
    gone: z.number().int().nonnegative().optional(),
    sections: z
      .array(
        z
          .object({
            name: z.string(),
            order: z.number().optional(),
            state: z.enum(['active', 'retired']),
            contentIndex: z.number().int().nonnegative().optional(),
            noticeIndex: z.array(z.number().int().nonnegative()).optional(),
          })
          .strict(),
      )
      .optional(),
    reset: z.boolean().optional(),
    complete: z.boolean().optional(),
    rebuilt: z.boolean().optional(),
  })
  .strict()

const requestRecordSchema = z
  .object({
    turn: z.number().optional(),
    step: z.number().optional(),
    time: z.number(),
    seq: z.number(),
    system: z.number().int().nonnegative().optional(),
    tools: z.number().int().nonnegative().optional(),
    user: z.number().int().nonnegative().optional(),
    inject: z.number().int().nonnegative().optional(),
    assistant: z.number().int().nonnegative().optional(),
    tool: z.number().int().nonnegative().optional(),
    total: z.number().int().nonnegative(),
    prompt: z.number().int().nonnegative().optional(),
    skill: z.number().int().nonnegative().optional(),
    cacheRead: z.number().int().nonnegative().optional(),
    output: z.number().int().nonnegative().optional(),
    tps: z.number().nonnegative().optional(),
    activeMs: z.number().nonnegative().optional(),
    stepCount: z.number().int().positive().optional(),
  })
  .strict()

const contextEventSchema = z
  .object({
    seq: z.number(),
    time: z.number(),
    kind: z.enum([
      'compaction',
      'prune',
      'inject',
      'model',
      'mode',
      'agent',
      'goal-create',
      'goal-complete',
      'todo-add',
      'todo-done',
      'ask',
      'team-task-create',
      'team-task-complete',
      'cua',
      'timeline-task-done',
      'timeline-task-blocked',
      'timeline-task-add',
      'timeline-tree-create',
    ]),
    form: z.string().optional(),
    tokens: z.number().optional(),
    grossTokens: z.number().optional(),
    count: z.number().optional(),
    progressFrom: z.number().optional(),
    progressTo: z.number().optional(),
    sub: z.string().optional(),
    name: z.string().optional(),
    agent: z.string().optional(),
    detail: z.string().optional(),
    items: z.array(z.string()).optional(),
    from: z.string().optional(),
    to: z.string().optional(),
    fromTurn: z.number().optional(),
    fromStep: z.number().optional(),
    turn: z.number().optional(),
    step: z.number().optional(),
  })
  .strict()

const fileOpSchema = z
  .object({
    seq: z.number().int().nonnegative(),
    path: z.string(),
    kind: z.enum(['read', 'write', 'search']),
    tool: z.string(),
    time: z.number().optional(),
    err: z.boolean(),
    added: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
    detail: z.string().optional(),
    hits: z.number().int().positive().optional(),
    read: z
      .union([z.object({start: z.number().int().positive(), count: z.number().int().nonnegative()}).strict(), z.object({count: z.number().int().positive(), est: z.literal(true)}).strict()])
      .optional(),
    parent: z.number().int().nonnegative().optional(),
    program: z.string().optional(),
    pattern: z.literal(true).optional(),
    gone: z.number().int().nonnegative().optional(),
  })
  .strict()

const commandSchema = z
  .object({
    seq: z.number().int().nonnegative(),
    resultSeq: z.number().int().nonnegative().optional(),
    time: z.number(),
    tool: z.string(),
    cmd: z.string().optional(),
    cmdTruncated: z.literal(true).optional(),
    description: z.string().optional(),
    cwd: z.string().optional(),
    timeoutMs: z.number().positive().optional(),
    background: z.literal(true).optional(),
    sandbox: z.string().optional(),
    codeMode: z.literal(true).optional(),
    parent: z.number().int().nonnegative().optional(),
    turn: z.number().optional(),
    step: z.number().optional(),
    start: z.number(),
    end: z.number().optional(),
    status: z.enum(['running', 'completed', 'failed', 'killed']),
    exit: z.number().int().optional(),
    exitInferred: z.literal(true).optional(),
    signal: z.string().optional(),
    timedOut: z.literal(true).optional(),
    stopped: z.literal(true).optional(),
    denied: z.literal(true).optional(),
    err: z.boolean(),
    outChars: z.number().int().nonnegative().optional(),
    outTruncated: z.literal(true).optional(),
    stderr: z.literal(true).optional(),
    derived: z.literal(true).optional(),
    gone: z.number().int().nonnegative().optional(),
  })
  .strict()

const commandStateSchema = commandSchema.extend({call: z.string().optional()}).strict()

const commandStatsSchema = z.object({runs: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), ms: z.number().nonnegative(), bg: z.number().int().nonnegative()}).strict()

const timingSpanSchema = z.object({kind: z.enum(['ttft', 'reasoning', 'text', 'toolarg', 'tools', 'other']), start: z.number(), end: z.number()}).strict()

const currentSchema = z
  .object({
    system: z.number().int().nonnegative(),
    tools: z.number().int().nonnegative(),
    user: z.number().int().nonnegative(),
    inject: z.number().int().nonnegative(),
    skill: z.number().int().nonnegative(),
    assistant: z.number().int().nonnegative(),
    assistantReasoning: z.number().int().nonnegative().optional(),
    assistantAnswerTokens: z.number().int().nonnegative().optional(),
    assistantCallTokens: z.number().int().nonnegative().optional(),
    tool: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  })
  .strict()

const costBucketsSchema = z
  .object({uncached: z.number().int().nonnegative(), cacheRead: z.number().int().nonnegative(), cacheWrite: z.number().int().nonnegative(), output: z.number().int().nonnegative()})
  .strict()

const costModelSchema = z.object({peak: costBucketsSchema.optional(), off: costBucketsSchema.optional()}).strict()

const costModelsSchema = z.record(z.string(), costModelSchema)

export const costUsageSchema = z.record(z.string(), costModelsSchema)

const toolTimingSchema = z.object({calls: z.number().int().nonnegative(), ms: z.number().nonnegative()}).strict()

const timingOptionalValidators: Record<TimingOptionalKey, z.ZodNumber> = {
  reasoningMs: z.number().nonnegative(),
  reasoningBlocks: z.number().int().nonnegative(),
  textMs: z.number().nonnegative(),
  textBlocks: z.number().int().nonnegative(),
  toolArgMs: z.number().nonnegative(),
  toolArgBlocks: z.number().int().nonnegative(),
  speedTokens: z.number().nonnegative(),
  speedMs: z.number().nonnegative(),
  idleMs: z.number().nonnegative(),
}
const timingOptionalFields = Object.fromEntries(TIMING_OPTIONAL_KEYS.map(key => [key, timingOptionalValidators[key].optional()]))
const timingBaseFields = {
  wallMs: z.number().nonnegative(),
  ttftMs: z.number().nonnegative(),
  genMs: z.number().nonnegative(),
  ...timingOptionalFields,
  calls: z.number().int().nonnegative(),
  toolsMs: z.number().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
}
const timingTotalsSchema = z.object({...timingBaseFields, toolBusyMs: z.number().nonnegative().optional(), tools: z.record(z.string(), toolTimingSchema)}).strict()
const timingDaySchema = z.object({...timingBaseFields, toolBusyMs: z.number().nonnegative()}).strict()

const tokenPartTotalsSchema = z.object(Object.fromEntries(TOKEN_PART_KEYS.map(key => [key, z.number().int().nonnegative().optional()]))).strict()

const unsupportedSchema = z.object({current: z.string(), minimum: z.string()}).strict()

const countsSchema = z
  .object({
    turns: z.number().int().nonnegative(),
    steps: z.number().int().nonnegative(),
    injects: z.number().int().nonnegative(),
    compactions: z.number().int().nonnegative(),
    prunes: z.number().int().nonnegative(),
    skills: z.number().int().nonnegative().optional(),
    events: z.number().int().nonnegative().optional(),
    modelSwitches: z.number().int().nonnegative().optional(),
  })
  .strict()

const lastSchema = z.object({seq: z.number(), total: z.number().int().nonnegative(), prompt: z.number().int().nonnegative().optional()}).strict()

const tallySchema = z.record(z.string(), z.number().int().nonnegative())

const costFaceSchema = z
  .object({
    provider: z.string(),
    model: z.string(),
    priceProvider: z.string().optional(),
    priceModel: z.string().optional(),
    rate: z.object({hit: z.number(), miss: z.number(), write: z.number(), out: z.number()}).strict(),
    via: z.string(),
    confidence: z.enum(['high', 'medium', 'low']),
    canonical: z.string().optional(),
    deepseekPeak: z.literal(true).optional(),
  })
  .strict()

const costMissSchema = z.object({provider: z.string(), model: z.string(), reason: z.string(), candidates: z.number().int().nonnegative().optional()}).strict()

const sessionCostReadSchema = z.object({usd: z.number().nullable(), ready: z.boolean(), faces: z.array(costFaceSchema).optional(), misses: z.array(costMissSchema).optional()}).strict()

const reservePolicySchema = z
  .object({
    thresholdRatio: z.number().positive(),
    headroomTokens: z.number().int().nonnegative(),
    deductOutput: z.boolean(),
    retainGuardTailOnly: z.boolean(),
    retainTail: z.boolean(),
    maxTokens: z.number().int().positive(),
    minSummaryTokens: z.number().int().positive(),
    summaryProviderSet: z.boolean(),
    retainRatio: z.number().nonnegative().optional(),
    retainTokens: z.number().int().nonnegative().optional(),
    autoEnabled: z.boolean().optional(),
  })
  .strict()

export const contextTimelineSchema = z
  .object({
    ok: z.literal(true),
    unsupported: unsupportedSchema.optional(),
    model: z.string().optional(),
    provider: z.string().optional(),
    reasoningEffort: z.string().optional(),
    contextWindow: z.number().optional(),
    maxOutputTokens: z.number().positive().optional(),
    current: currentSchema,
    images: z.number().int().nonnegative().optional(),
    generatedReasoning: z.number().int().nonnegative().optional(),
    generatedAnswerTokens: z.number().int().nonnegative().optional(),
    generatedCallTokens: z.number().int().nonnegative().optional(),
    toolCalls: z.number().int().nonnegative().optional(),
    ptcRuns: z.number().int().nonnegative().optional(),
    ptcInnerCalls: z.number().int().nonnegative().optional(),
    ptcIncomplete: z.boolean().optional(),
    toolTally: tallySchema.optional(),
    programTally: tallySchema.optional(),
    skillNames: z.array(z.string()).optional(),
    humanInputs: z.number().int().nonnegative().optional(),
    answers: z.number().int().nonnegative().optional(),
    lastUser: z.string().optional(),
    counts: countsSchema.optional(),
    last: lastSchema.optional(),
    detailRev: z.number().int().nonnegative().optional(),
    requests: z.array(requestRecordSchema).optional(),
    events: z.array(contextEventSchema).optional(),
    cost: costUsageSchema.optional(),
    costRead: sessionCostReadSchema.optional(),
    reservePolicy: reservePolicySchema.optional(),
    timing: timingTotalsSchema.optional(),
    timingDays: z.record(z.string(), timingDaySchema).optional(),
    tokenDays: z.record(z.string(), tokenPartTotalsSchema).optional(),
    systems: z.array(systemPromptNodeSchema).optional(),
    systemArchive: z.array(systemPromptNodeSchema).optional(),
    nodes: z.array(surfaceNodeSchema).optional(),
    droppedNodes: z.number().int().nonnegative().optional(),
    archive: z.array(surfaceNodeSchema).optional(),
    surfaceFloor: z.number().int().nonnegative().optional(),
    archiveFloor: z.number().int().nonnegative().optional(),
    fileOps: z.array(fileOpSchema).optional(),
    fileOpsFloor: z.number().int().nonnegative().optional(),
    commands: z.array(commandSchema).optional(),
    commandsFloor: z.number().int().nonnegative().optional(),
    commandStats: commandStatsSchema.optional(),
    spans: z.array(timingSpanSchema).optional(),
  })
  .strict() as unknown as z.ZodType<ContextTimeline>

const timelineStateSchema = z.object({
  surface: z.array(surfaceNodeSchema),
  assistantReasoning: z.number().int().nonnegative(),
  assistantAnswerTokens: z.number().int().nonnegative(),
  assistantCallTokens: z.number().int().nonnegative(),
  sums: z
    .object({
      user: z.number().int().nonnegative(),
      inject: z.number().int().nonnegative(),
      skill: z.number().int().nonnegative(),
      assistant: z.number().int().nonnegative(),
      tool: z.number().int().nonnegative(),
    })
    .strict(),
  systemTokens: z.number().int().nonnegative(),
  systems: z.array(systemPromptNodeSchema).optional(),
  systemArchive: z.array(systemPromptNodeSchema).optional(),
  toolsTokens: z.number().int().nonnegative(),
  model: z.string().optional(),
  provider: z.string().optional(),
  reasoningEffort: z.string().optional(),
  lastModel: z.string().optional(),
  contextWindow: z.number().optional(),
  maxOutputTokens: z.number().positive().optional(),
  requests: z.array(requestRecordSchema),
  turnRuns: z.number().int().nonnegative().optional(),
  totals: z
    .object({
      turns: z.number().int().nonnegative(),
      steps: z.number().int().nonnegative(),
      events: z.number().int().nonnegative(),
      injects: z.number().int().nonnegative(),
      compactions: z.number().int().nonnegative(),
      prunes: z.number().int().nonnegative(),
      modelSwitches: z.number().int().nonnegative(),
      skills: z.record(z.string(), z.literal(true)),
      lastTurn: z.number().optional(),
    })
    .strict()
    .optional(),
  events: z.array(contextEventSchema),
  archived: z.array(surfaceNodeSchema),
  cost: costUsageSchema.optional(),
  generatedReasoning: z.number().int().nonnegative().optional(),
  generatedAnswerTokens: z.number().int().nonnegative().optional(),
  generatedCallTokens: z.number().int().nonnegative().optional(),
  archiveFloor: z.number().optional(),
  timing: timingTotalsSchema.optional(),
  timingDays: z.record(z.string(), timingDaySchema).optional(),
  tokenDays: z.record(z.string(), tokenPartTotalsSchema).optional(),
  humanInputs: z.number().int().nonnegative().optional(),
  answers: z.number().int().nonnegative().optional(),
  lastUser: z.string().optional(),
  stepStart: z.object({time: z.number(), firstToken: z.number().optional()}).strict().optional(),
  stepWaits: z.array(z.object({start: z.number(), end: z.number()}).strict()).optional(),
  stepApprovals: z.record(z.string(), z.number()).optional(),
  stepRequestSeq: z.number().optional(),
  stepBeats: z.array(z.number()).optional(),
  stepBeatsFull: z.boolean().optional(),
  callNames: z.record(z.string(), z.object({name: z.string(), start: z.number(), day: z.string().optional(), argsRaw: z.string().optional(), transport: z.literal(true).optional()}).strict()),
  agents: z.record(z.string(), z.object({catalogName: z.string().optional(), memberName: z.string().optional(), catalogLabel: z.string().optional()}).strict()).optional(),
  todoItems: z.record(z.string(), z.enum(['pending', 'in_progress', 'completed'])).optional(),
  teamTasks: z.record(z.string(), z.enum(['pending', 'in_progress', 'completed', 'deleted'])).optional(),
  timelineTrees: z.record(z.string(), z.record(z.string(), z.enum(['pending', 'active', 'paused', 'blocked', 'done', 'retired'])).nullable()).optional(),
  timelineImport: z
    .object({callId: z.string(), treeId: z.string(), name: z.string().optional(), tasks: z.record(z.string(), z.enum(['pending', 'active', 'paused', 'blocked', 'done', 'retired'])).nullable()})
    .strict()
    .optional(),
  pendingShadowedSeqs: z.array(z.number()).optional(),
  pendingShadowEventSeq: z.number().optional(),
  detailRev: z.number().int().nonnegative().optional(),
  fileOps: z.array(fileOpSchema),
  fileOpsFloor: z.number().int().nonnegative().optional(),
  commands: z.array(commandStateSchema),
  commandsFloor: z.number().int().nonnegative().optional(),
  commandStats: commandStatsSchema.optional(),
  pendingCodeCmds: z.record(z.string(), z.array(commandStateSchema)).optional(),
  spans: z.array(timingSpanSchema),
  stepSpans: z.array(timingSpanSchema).optional(),
  pendingCodeOps: z.record(z.string(), z.array(fileOpSchema)).optional(),
  pendingCodeStarts: z.record(z.string(), z.number()).optional(),
  pendingSubTallies: z
    .record(
      z.string(),
      z
        .object({
          total: z.number().int().nonnegative(),
          err: z.number().int().nonnegative(),
          items: z.array(z.object({name: z.string(), count: z.number().int().nonnegative()}).strict()),
          names: z.array(z.string()),
        })
        .strict(),
    )
    .optional(),
  pendingPtcSkills: z
    .record(
      z.string(),
      z.array(z.object({name: z.string(), sub: z.string(), seq: z.number().int().nonnegative(), block: z.string(), inst: z.string(), instFullLen: z.number().int().nonnegative()}).strict()),
    )
    .optional(),
  cuaMarkedReqSeq: z.number().int().optional(),
  toolTally: tallySchema.optional(),
  toolCalls: z.number().int().nonnegative().optional(),
  ptcRuns: z.number().int().nonnegative().optional(),
  ptcInnerCalls: z.number().int().nonnegative().optional(),
  ptcIncomplete: z.boolean().optional(),
  pendingCodeRoots: z.record(z.string(), z.string()).optional(),
  programTally: tallySchema.optional(),
  commandCalls: z.array(z.string()).optional(),
  commandCallsOverflow: z.boolean().optional(),
}) as unknown as z.ZodType<TimelineState>

export const TIMELINE_STATE_VERSION = 57

export function createContextTimelineDefinition(config: Config, slim: () => boolean, cost?: CostSource, reserve?: ReserveSource): WiredProjection<'contextTimeline', TimelineState> {
  const bounds = resolveBounds(config)
  const headBounds: FoldBounds = {...bounds, headOnly: true}
  const view = (state: TimelineState): ContextTimeline => withReservePolicy(reserve, withCost(cost, slim() ? buildTimelineHead(state) : buildTimelineView(state, bounds)))
  const definition: WiredProjection<'contextTimeline', TimelineState> = {
    key: 'contextTimeline',
    stateSchema: timelineStateSchema,
    wire: {viewSchema: contextTimelineSchema, view, summary: false},
    init: () => createTimelineState(),
    apply: (state: TimelineState, event: SessionEvent) => applyTimeline(state, event as Parameters<typeof applyTimeline>[1], headBounds),
    stateVersion: TIMELINE_STATE_VERSION,
  }
  return definition
}
