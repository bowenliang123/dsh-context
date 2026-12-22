import type { ContextEventRecord } from '../shared/types'
import { commandArgsRecordOf } from '../shared/commands'
import { asPlainObject } from '../shared/decode'
import {
  pushEvent,
  TALLY_NAME_CHARS_MAX,
  TEAM_TASKS_MAX,
  TIMELINE_TREES_MAP_MAX,
  TIMELINE_TREES_MAX,
  TIMELINE_TREE_TASKS_MAX,
  TODO_ITEMS_MAX,
  type TimelineEvent,
  type TimelineState,
  type TimelineTaskStatus,
  type WorkflowTeamTaskStatus,
  type WorkflowTodoStatus,
} from './foldState'

const ITEMS_MAX = 8

function sameStatuses<T extends string>(a: Record<string, T>, b: Record<string, T>): boolean {
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  for (const key of keys)
    if (a[key] !== b[key]) return false
  return true
}

function clip(value: string): string {
  return value.length > TALLY_NAME_CHARS_MAX ? `${value.slice(0, TALLY_NAME_CHARS_MAX - 1)}…` : value
}

function textOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text === '' ? undefined : clip(text)
}

function withEvents(
  state: TimelineState,
  records: ContextEventRecord[],
  next: Partial<TimelineState> = {},
): TimelineState {
  if (records.length === 0) return { ...state, ...next }
  const st: TimelineState = { ...state, ...next, events: [...state.events] }
  for (const record of records) pushEvent(st, record)
  st.detailRev = (st.detailRev ?? 0) + 1
  return st
}

function todoStatusOf(value: unknown): WorkflowTodoStatus | undefined {
  return value === 'pending' || value === 'in_progress' || value === 'completed' ? value : undefined
}

function teamStatusOf(value: unknown): WorkflowTeamTaskStatus | undefined {
  return value === 'pending' || value === 'in_progress' || value === 'completed' || value === 'deleted'
    ? value
    : undefined
}

export function applyGoalChange(
  state: TimelineState,
  seq: number,
  time: number,
  data: Record<string, unknown> | undefined,
): TimelineState | undefined {
  const operation = data?.operation
  if (operation !== 'create' && operation !== 'complete') return undefined
  const goal = asPlainObject(data?.goal)
  const objective = textOf(goal?.objective)
  if (objective === undefined) return undefined
  const record: ContextEventRecord = {
    seq,
    time,
    kind: operation === 'create' ? 'goal-create' : 'goal-complete',
    name: objective,
    count: 1,
  }
  return withEvents(state, [record])
}

export function applyTodoWrite(
  state: TimelineState,
  seq: number,
  time: number,
  data: Record<string, unknown> | undefined,
): TimelineState | undefined {
  const raw = data?.todos
  if (!Array.isArray(raw)) return undefined
  const entries: [string, WorkflowTodoStatus][] = []
  for (const item of raw) {
    if (entries.length >= TODO_ITEMS_MAX) break
    const record = asPlainObject(item)
    const content = textOf(record?.content)
    const status = todoStatusOf(record?.status)
    if (content === undefined || status === undefined) continue
    entries.push([content, status])
  }
  const current: Record<string, WorkflowTodoStatus> = Object.fromEntries(entries)
  const previous = state.todoItems ?? {}
  const added: string[] = []
  const done: string[] = []
  for (const content of Object.keys(current)) {
    const status = current[content]
    if (!Object.hasOwn(previous, content)) {
      added.push(content)
      continue
    }
    if (previous[content] !== 'completed' && status === 'completed') done.push(content)
  }
  const changed = entries.length > 0 || Object.keys(previous).length > 0
  if (!changed) return undefined
  const records: ContextEventRecord[] = []
  if (added.length > 0) records.push({ seq, time, kind: 'todo-add', count: added.length })
  if (done.length > 0) {
    const items = done.slice(0, ITEMS_MAX)
    records.push({ seq, time, kind: 'todo-done', count: done.length, items, name: items[0] })
  }
  if (records.length === 0 && sameStatuses(previous, current)) return undefined
  return withEvents(state, records, { todoItems: current })
}

export function applyTeamTask(
  state: TimelineState,
  seq: number,
  time: number,
  data: Record<string, unknown> | undefined,
): TimelineState | undefined {
  const task = asPlainObject(data?.task)
  const id = textOf(task?.id)
  const subject = textOf(task?.subject)
  const status = teamStatusOf(task?.status)
  if (id === undefined || id === '__proto__' || subject === undefined || status === undefined) return undefined
  const previous = state.teamTasks ?? {}
  const prev = Object.hasOwn(previous, id) ? previous[id] : undefined
  const records: ContextEventRecord[] = []
  if (prev === undefined && status !== 'deleted')
    records.push({ seq, time, kind: 'team-task-create', count: 1 })
  if (prev !== undefined && prev !== 'completed' && status === 'completed')
    records.push({ seq, time, kind: 'team-task-complete', name: subject, count: 1 })
  let current: Record<string, WorkflowTeamTaskStatus> = {}
  for (const [key, value] of Object.entries(previous))
    if (key !== id) current[key] = value
  if (status !== 'deleted') current[id] = status
  const keys = Object.keys(current)
  if (keys.length > TEAM_TASKS_MAX)
    current = Object.fromEntries(keys.slice(keys.length - TEAM_TASKS_MAX).map(key => [key, current[key]]))
  const nextStatus = status === 'deleted' ? undefined : status
  if (records.length === 0 && nextStatus === prev) return undefined
  return withEvents(state, records, { teamTasks: current })
}

const TIMELINE_TASK_STATUSES: ReadonlySet<string> = new Set<TimelineTaskStatus>([
  'pending', 'active', 'paused', 'blocked', 'done', 'retired',
])

interface TimelineTaskItem {
  id: string
  title: string
  status: TimelineTaskStatus
  parent: string | null
  note: string | undefined
}

interface PendingImport {
  callId: string
  treeId: string
  name?: string
  tasks: Record<string, TimelineTaskStatus> | null
}

const NOTE_CHARS_MAX = 200

function treeItemId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const id = value.trim()
  return id === '' || id === '__proto__' || id.length > TALLY_NAME_CHARS_MAX ? undefined : id
}

function noteOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (text === '') return undefined
  return text.length > NOTE_CHARS_MAX ? `${text.slice(0, NOTE_CHARS_MAX - 1)}…` : text
}

function parseTimelineTasks(raw: unknown[]): TimelineTaskItem[] {
  const items: TimelineTaskItem[] = []
  const seen = new Set<string>()
  for (const row of raw) {
    const rec = asPlainObject(row)
    const id = treeItemId(rec?.id)
    const status = rec?.status
    if (id === undefined || typeof status !== 'string'
      || !TIMELINE_TASK_STATUSES.has(status) || seen.has(id)) continue
    seen.add(id)
    const parent = rec?.parent
    items.push({
      id,
      title: textOf(rec?.title) ?? id,
      status: status as TimelineTaskStatus,
      parent: typeof parent === 'string' && parent.trim() !== '' ? parent.trim() : null,
      note: noteOf(rec?.note),
    })
  }
  return items
}

function statusMapOf(items: readonly TimelineTaskItem[]): Record<string, TimelineTaskStatus> {
  const map: Record<string, TimelineTaskStatus> = {}
  for (const item of items) map[item.id] = item.status
  return map
}

function countActiveTrees(trees: Record<string, Record<string, TimelineTaskStatus> | null>): number {
  let count = 0
  for (const key in trees) if (trees[key] !== null) count++
  return count
}

function insertTreeBounded(
  trees: Record<string, Record<string, TimelineTaskStatus> | null>,
  treeId: string,
  entry: Record<string, TimelineTaskStatus> | null,
): Record<string, Record<string, TimelineTaskStatus> | null> {
  const keys = Object.keys(trees)
  if (keys.length < TIMELINE_TREES_MAP_MAX) return { ...trees, [treeId]: entry }
  const dropCount = keys.length - TIMELINE_TREES_MAP_MAX + 1
  const drop = new Set(keys.filter(key => trees[key] === null).slice(0, dropCount))
  const next: Record<string, Record<string, TimelineTaskStatus> | null> = {}
  for (const key of keys) if (!drop.has(key)) next[key] = trees[key]
  next[treeId] = entry
  return next
}

function sameTaskMap(
  a: Record<string, TimelineTaskStatus> | null,
  b: Record<string, TimelineTaskStatus> | null,
): boolean {
  if (a === null || b === null) return a === b
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  for (const key of keys)
    if (!Object.hasOwn(b, key) || a[key] !== b[key]) return false
  return true
}

function taskBatchRecord(
  seq: number,
  time: number,
  kind: 'timeline-task-add' | 'timeline-task-done' | 'timeline-task-blocked',
  titles: readonly string[],
): ContextEventRecord {
  const items = titles.slice(0, ITEMS_MAX)
  return { seq, time, kind, count: titles.length, items, name: items[0] }
}

function validProgress(
  data: Record<string, unknown> | undefined,
): { progressFrom: number; progressTo: number } | undefined {
  const receipt = asPlainObject(data?.receipt)
  const from = receipt?.before
  const to = receipt?.after
  if (typeof from !== 'number' || !Number.isFinite(from) || from < 0 || from > 1
    || typeof to !== 'number' || !Number.isFinite(to) || to < 0 || to > 1) return undefined
  return { progressFrom: from, progressTo: to }
}

function treeDiffRecords(
  seq: number,
  time: number,
  prevEntry: Record<string, TimelineTaskStatus>,
  items: readonly TimelineTaskItem[],
  data: Record<string, unknown> | undefined,
): ContextEventRecord[] {
  const parents = new Set<string>()
  for (const item of items)
    if (item.status !== 'retired' && item.parent !== null) parents.add(item.parent)
  const added: string[] = []
  const done: string[] = []
  const blocked: TimelineTaskItem[] = []
  for (const item of items) {
    if (item.status === 'retired' || parents.has(item.id)) continue
    const prevStatus = Object.hasOwn(prevEntry, item.id) ? prevEntry[item.id] : undefined
    if (prevStatus === undefined) {
      added.push(item.title)
      continue
    }
    if (prevStatus === item.status) continue
    if (item.status === 'done') done.push(item.title)
    else if (item.status === 'blocked') blocked.push(item)
  }
  const records: ContextEventRecord[] = []
  if (added.length > 0) records.push(taskBatchRecord(seq, time, 'timeline-task-add', added))
  if (blocked.length > 0) {
    const note = blocked.length === 1 ? blocked[0].note : undefined
    records.push({
      ...taskBatchRecord(seq, time, 'timeline-task-blocked', blocked.map(item => item.title)),
      ...note !== undefined ? { detail: note } : {},
    })
  }
  if (done.length > 0) {
    const progress = validProgress(data)
    records.push({
      ...taskBatchRecord(seq, time, 'timeline-task-done', done),
      ...progress ?? {},
    })
  }
  return records
}

function applyTimelineTree(
  state: TimelineState,
  seq: number,
  time: number,
  data: Record<string, unknown> | undefined,
): TimelineState | undefined {
  const tree = asPlainObject(data?.tree)
  const treeId = treeItemId(tree?.id)
  const rawTasks = tree?.tasks
  if (treeId === undefined || !Array.isArray(rawTasks)) return undefined
  const trees = state.timelineTrees ?? {}
  const track = rawTasks.length <= TIMELINE_TREE_TASKS_MAX
  const items = track ? parseTimelineTasks(rawTasks) : []
  if (!Object.hasOwn(trees, treeId)) {
    const title = textOf(tree?.title)
    const records: ContextEventRecord[] = [
      { seq, time, kind: 'timeline-tree-create', count: 1, ...title !== undefined ? { name: title } : {} },
    ]
    const admit = track && countActiveTrees(trees) < TIMELINE_TREES_MAX
    return withEvents(state, records, { timelineTrees: insertTreeBounded(trees, treeId, admit ? statusMapOf(items) : null) })
  }
  const prevEntry = trees[treeId]
  const records: ContextEventRecord[] = []
  let nextEntry: Record<string, TimelineTaskStatus> | null = null
  if (prevEntry !== null && track) {
    records.push(...treeDiffRecords(seq, time, prevEntry, items, data))
    nextEntry = statusMapOf(items)
  }
  if (records.length === 0 && sameTaskMap(prevEntry, nextEntry)) return undefined
  return withEvents(state, records, { timelineTrees: { ...trees, [treeId]: nextEntry } })
}

function publishImportTree(
  base: TimelineState,
  seq: number,
  time: number,
  pending: PendingImport,
): TimelineState {
  const trees = base.timelineTrees ?? {}
  const seen = Object.hasOwn(trees, pending.treeId)
  if (seen && trees[pending.treeId] !== null) return base
  const admit = pending.tasks !== null && countActiveTrees(trees) < TIMELINE_TREES_MAX
  const nextEntry = admit ? pending.tasks : null
  const records: ContextEventRecord[] = []
  if (!seen) {
    records.push({
      seq,
      time,
      kind: 'timeline-tree-create',
      count: 1,
      ...pending.name !== undefined ? { name: pending.name } : {},
    })
  }
  const nextTrees = seen
    ? { ...trees, [pending.treeId]: nextEntry }
    : insertTreeBounded(trees, pending.treeId, nextEntry)
  return withEvents(base, records, { timelineTrees: nextTrees })
}

function applyTimelineImport(
  state: TimelineState,
  seq: number,
  time: number,
  data: Record<string, unknown> | undefined,
): TimelineState | undefined {
  const tree = asPlainObject(data?.tree)
  const treeId = treeItemId(tree?.id)
  const callId = textOf(data?.callId)
  const rawTasks = tree?.tasks
  if (treeId === undefined || callId === undefined || !Array.isArray(rawTasks)) return undefined
  const track = rawTasks.length <= TIMELINE_TREE_TASKS_MAX
  const tasks = track ? statusMapOf(parseTimelineTasks(rawTasks)) : null
  const name = textOf(tree?.title)
  const pending: PendingImport = {
    callId,
    treeId,
    ...name !== undefined ? { name } : {},
    tasks,
  }
  if (data?.prepared === true) return { ...state, timelineImport: pending }
  return publishImportTree(state, seq, time, pending)
}

function applyTimelineImportReady(
  state: TimelineState,
  seq: number,
  time: number,
  data: Record<string, unknown> | undefined,
): TimelineState | undefined {
  const pending = state.timelineImport
  if (pending === undefined || data?.callId !== pending.callId) return undefined
  const { timelineImport: _consumed, ...rest } = state
  return publishImportTree(rest, seq, time, pending)
}

function applyTimelineRemove(
  state: TimelineState,
  data: Record<string, unknown> | undefined,
): TimelineState | undefined {
  const treeId = treeItemId(data?.treeId)
  const trees = state.timelineTrees ?? {}
  if (treeId === undefined || !Object.hasOwn(trees, treeId) || trees[treeId] === null) return undefined
  return { ...state, timelineTrees: { ...trees, [treeId]: null } }
}

export function applyWorkflowEvent(state: TimelineState, event: TimelineEvent): TimelineState | undefined {
  if (event.type === 'goal/change') return applyGoalChange(state, event.seq, event.time, event.data)
  if (event.type === 'todo/write') return applyTodoWrite(state, event.seq, event.time, event.data)
  if (event.type === 'team/task') return applyTeamTask(state, event.seq, event.time, event.data)
  if (event.type === 'plugin:timeline/tree') return applyTimelineTree(state, event.seq, event.time, event.data)
  if (event.type === 'plugin:timeline/import') return applyTimelineImport(state, event.seq, event.time, event.data)
  if (event.type === 'plugin:timeline/import-ready') return applyTimelineImportReady(state, event.seq, event.time, event.data)
  if (event.type === 'plugin:timeline/remove') return applyTimelineRemove(state, event.data)
  return undefined
}

export function askRecordOf(
  seq: number,
  time: number,
  data: Record<string, unknown> | undefined,
): ContextEventRecord | undefined {
  const args = commandArgsRecordOf(data?.arguments)
  if (args === null || !Array.isArray(args.questions)) return undefined
  const items: string[] = []
  let count = 0
  for (const question of args.questions) {
    const record = asPlainObject(question)
    const text = textOf(record?.question)
    if (text === undefined) continue
    count += 1
    if (items.length < ITEMS_MAX) items.push(text)
  }
  if (count === 0) return undefined
  return { seq, time, kind: 'ask', count, items, name: items[0] }
}
