import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import type { TimelineEvent } from '../../src/host/fold'
import { stateBytesOf } from '../../src/host/foldState'
import { applyWorkflowEvent } from '../../src/host/foldWorkflow'
import { at, header, toolCall } from './helpers/events'
import { assertStable, driveTimeline, fullDef, timelineDef } from './helpers/projection'

const event = (type: string, seq: number, data?: Record<string, unknown>): TimelineEvent => ({ type, seq, time: at(), ...(data === undefined ? {} : { data }) })

const goal = (seq: number, operation: unknown, objective?: unknown, extra: Record<string, unknown> = {}): TimelineEvent => event('goal/change', seq, { operation, goal: { objective, ...extra } })

const todos = (seq: number, items: unknown): TimelineEvent => event('todo/write', seq, { todos: items })

const task = (seq: number, value: Record<string, unknown>): TimelineEvent => event('team/task', seq, { task: value })

describe('workflow context events', () => {
  test('unknown workflow events have no application', () => {
    assert.equal(applyWorkflowEvent(driveTimeline([]).state, event('session/end', 1)), undefined)
  })

  test('goal create and complete emit one milestone with the objective', () => {
    const drive = driveTimeline([goal(1, 'create', '  Ship the redesign  ', { phase: 'active' }), goal(2, 'complete', 'Ship the redesign', { phase: 'complete' })]).state
    assert.deepEqual(drive.events, [
      { seq: 1, time: drive.events[0].time, kind: 'goal-create', name: 'Ship the redesign', count: 1 },
      { seq: 2, time: drive.events[1].time, kind: 'goal-complete', name: 'Ship the redesign', count: 1 },
    ])
    assert.equal(drive.totals?.events, 2)
  })

  test('goal changes outside create and complete, or without an objective, are stable', () => {
    const state = driveTimeline([]).state
    for (const ev of [
      goal(1, 'clear', 'x'),
      goal(1, 'pause', 'x'),
      goal(1, 'create'),
      goal(1, 'create', '   '),
      goal(1, 'create', 7),
      event('goal/change', 1),
      event('goal/change', 1, { operation: 'create', goal: null }),
    ])
      assertStable(state, ev)
  })

  test('goal objectives are bounded', () => {
    const state = driveTimeline([goal(1, 'create', 'a'.repeat(200))]).state
    assert.equal(state.events[0].name?.length, 120)
    assert.ok(state.events[0].name?.endsWith('…'))
  })

  test('the first todo snapshot adds every item once', () => {
    const state = driveTimeline([
      todos(1, [
        { content: 'first', status: 'pending' },
        { content: 'second', status: 'in_progress' },
        { content: 'third', status: 'completed' },
      ]),
    ]).state
    assert.deepEqual(state.todoItems, { first: 'pending', second: 'in_progress', third: 'completed' })
    assert.deepEqual(
      state.events.map(ev => ev.kind),
      ['todo-add'],
    )
    assert.equal(state.events[0].count, 3)
    assert.ok(!('items' in state.events[0]))
    assert.ok(!('name' in state.events[0]))
  })

  test('an unchanged todo snapshot returns the same state', () => {
    const def = timelineDef()
    const state = driveTimeline([
      todos(1, [
        { content: 'a', status: 'pending' },
        { content: 'b', status: 'pending' },
      ]),
    ]).state
    assertStable(
      state,
      todos(2, [
        { content: 'a', status: 'pending' },
        { content: 'b', status: 'pending' },
      ]),
      def,
    )
    const reordered = driveTimeline([
      todos(1, [
        { content: 'a', status: 'pending' },
        { content: 'b', status: 'pending' },
      ]),
      todos(2, [
        { content: 'b', status: 'pending' },
        { content: 'a', status: 'pending' },
      ]),
    ]).state
    assert.equal(reordered.events.length, 1)
    assert.equal(reordered.totals?.events, 1)
  })

  test('todo transitions add before done and keep unrelated status shifts quiet', () => {
    const state = driveTimeline([
      todos(1, [
        { content: 'a', status: 'pending' },
        { content: 'b', status: 'pending' },
        { content: 'c', status: 'completed' },
      ]),
      todos(2, [
        { content: 'a', status: 'in_progress' },
        { content: 'b', status: 'completed' },
        { content: 'c', status: 'completed' },
        { content: 'd', status: 'pending' },
      ]),
      todos(3, [
        { content: 'a', status: 'in_progress' },
        { content: 'b', status: 'completed' },
        { content: 'c', status: 'completed' },
        { content: 'd', status: 'completed' },
      ]),
    ]).state
    assert.deepEqual(
      state.events.slice(1).map(ev => [ev.kind, ev.count]),
      [
        ['todo-add', 1],
        ['todo-done', 1],
        ['todo-done', 1],
      ],
    )
    assert.deepEqual(state.events[2].items, ['b'])
    assert.deepEqual(state.events[3].items, ['d'])
    assert.deepEqual(state.todoItems, { a: 'in_progress', b: 'completed', c: 'completed', d: 'completed' })
  })

  test('removing todos updates the map without a milestone', () => {
    const state = driveTimeline([
      todos(1, [
        { content: 'a', status: 'pending' },
        { content: 'b', status: 'pending' },
      ]),
      todos(2, [{ content: 'a', status: 'pending' }]),
      todos(3, []),
    ]).state
    assert.deepEqual(
      state.events.map(ev => ev.kind),
      ['todo-add'],
    )
    assert.deepEqual(state.todoItems, {})
    assert.equal(state.totals?.events, 1)
  })

  test('a pure status shift updates the map without a milestone', () => {
    const state = driveTimeline([todos(1, [{ content: 'a', status: 'pending' }]), todos(2, [{ content: 'a', status: 'in_progress' }])]).state
    assert.deepEqual(
      state.events.map(ev => ev.kind),
      ['todo-add'],
    )
    assert.deepEqual(state.todoItems, { a: 'in_progress' })
    assert.equal(state.totals?.events, 1)
  })

  test('malformed todo entries are skipped and large batches are bounded', () => {
    const malformed = driveTimeline([todos(1, [null, 'x', { content: '', status: 'pending' }, { content: 'a', status: 'done' }, { content: 'b', status: 'pending' }])]).state
    assert.deepEqual(malformed.todoItems, { b: 'pending' })
    const many = Array.from({ length: 130 }, (_, i) => ({ content: `item-${String(i)}`, status: 'pending' }))
    const capped = driveTimeline([todos(1, many)]).state
    assert.equal(Object.keys(capped.todoItems ?? {}).length, 128)
    assert.equal(capped.events[0].count, 128)
    assert.ok(!('items' in capped.events[0]))
    const nine = Array.from({ length: 9 }, (_, i) => ({ content: `n-${String(i)}`, status: 'pending' }))
    const batch = driveTimeline([todos(1, nine)]).state
    assert.equal(batch.events[0].count, 9)
    assert.ok(!('items' in batch.events[0]))
    const state = driveTimeline([]).state
    for (const ev of [todos(1, undefined), todos(1, {}), todos(1, []), event('todo/write', 1)]) assertStable(state, ev)
  })

  test('team tasks emit create then complete exactly once', () => {
    const drive = driveTimeline([
      task(1, { id: 't1', subject: '  Build the parser  ', status: 'pending' }),
      task(2, { id: 't1', subject: 'Build the parser', status: 'pending' }),
      task(3, { id: 't1', subject: 'Build the parser', status: 'in_progress' }),
      task(4, { id: 't1', subject: 'Build the parser', status: 'completed' }),
      task(5, { id: 't1', subject: 'Build the parser', status: 'completed' }),
    ]).state
    assert.deepEqual(
      drive.events.map(ev => [ev.kind, ev.name]),
      [
        ['team-task-create', undefined],
        ['team-task-complete', 'Build the parser'],
      ],
    )
    assert.deepEqual(drive.teamTasks, { t1: 'completed' })
    const def = timelineDef()
    assertStable(drive, task(6, { id: 't1', subject: 'Build the parser', status: 'completed' }), def)
  })

  test('deleted tasks stay silent and rejoining creates anew', () => {
    const drive = driveTimeline([
      task(1, { id: 't1', subject: 'one', status: 'pending' }),
      task(2, { id: 't1', subject: 'one', status: 'deleted' }),
      task(3, { id: 't1', subject: 'one', status: 'pending' }),
      task(4, { id: 'ghost', subject: 'gone', status: 'deleted' }),
    ]).state
    assert.deepEqual(
      drive.events.map(ev => ev.kind),
      ['team-task-create', 'team-task-create'],
    )
    assert.deepEqual(drive.teamTasks, { t1: 'pending' })
    const state = driveTimeline([]).state
    for (const ev of [
      task(1, { id: '', subject: 'x', status: 'pending' }),
      task(1, { id: '__proto__', subject: 'x', status: 'pending' }),
      task(1, { id: 't', subject: '   ', status: 'pending' }),
      task(1, { id: 't', subject: 'x', status: 'done' }),
      task(1, { id: 't', subject: 'x' }),
      event('team/task', 1),
      event('team/task', 1, { task: null }),
    ])
      assertStable(state, ev)
  })

  test('team task ids and names are bounded, and the board is capped', () => {
    const long = 'x'.repeat(200)
    const clipped = driveTimeline([task(1, { id: long, subject: long, status: 'pending' }), task(2, { id: long, subject: long, status: 'completed' })]).state
    assert.equal(clipped.events[1].name?.length, 120)
    assert.equal(Object.keys(clipped.teamTasks ?? {})[0].length, 120)
    const events: TimelineEvent[] = []
    for (let i = 0; i < 258; i++) events.push(task(i + 1, { id: `t-${String(i)}`, subject: 's', status: 'pending' }))
    const capped = driveTimeline(events).state
    assert.equal(Object.keys(capped.teamTasks ?? {}).length, 256)
    assert.equal(capped.teamTasks?.['t-0'], undefined)
    assert.equal(capped.teamTasks?.['t-257'], 'pending')
    assert.ok(timelineDef().stateSchema.safeParse(capped).success)
  })

  test('ask_user_question calls record the question texts', () => {
    const questions = Array.from({ length: 10 }, (_, i) => ({ id: `q${String(i)}`, question: `Question ${String(i)}` }))
    const state = driveTimeline([toolCall(1, { callId: 'c1', name: 'ask_user_question', arguments: JSON.stringify({ questions }) })]).state
    assert.deepEqual(
      state.events.map(ev => ev.kind),
      ['ask'],
    )
    assert.equal(state.events[0].count, 10)
    assert.equal(state.events[0].items?.length, 8)
    assert.equal(state.events[0].name, 'Question 0')
  })

  test('ask events accept object arguments and skip unusable calls', () => {
    const objectArgs = driveTimeline([event('tool/call', 1, { callId: 'c1', name: 'ask_user_question', arguments: { questions: [{ question: 'Pick one' }, { question: '' }, null] } })]).state
    assert.deepEqual(objectArgs.events[0].items, ['Pick one'])
    assert.equal(objectArgs.events[0].count, 1)
    const state = driveTimeline([]).state
    for (const ev of [
      toolCall(1, { callId: 'c1', name: 'ask_user_question', arguments: '{bad' }),
      toolCall(1, { callId: 'c1', name: 'ask_user_question', arguments: '{"questions":[]}' }),
      toolCall(1, { callId: 'c1', name: 'ask_user_question', arguments: '{"questions":[null]}' }),
      toolCall(1, { callId: 'c1', name: 'other', arguments: '{"questions":[{"question":"x"}]}' }),
      event('tool/call', 1, { callId: 'c1', name: 'ask_user_question' }),
    ])
      assert.equal(timelineDef().apply(state, ev).events.length, 0)
    assertStable(state, event('tool/call', 1, { name: 'ask_user_question', arguments: '{"questions":[{"question":"x"}]}' }))
  })

  test('head-only folds keep the transition maps and cumulative count', () => {
    const head = driveTimeline(
      [
        todos(1, [{ content: 'a', status: 'pending' }]),
        task(2, { id: 't1', subject: 'one', status: 'pending' }),
        toolCall(3, { callId: 'c1', name: 'ask_user_question', arguments: '{"questions":[{"question":"q"}]}' }),
        header(4, { model: 'deepseek-v4-flash', provider: 'deepseek' }),
      ],
      undefined,
      true,
    ).state
    assert.equal(head.events.length, 0)
    assert.equal(head.totals?.events, 3)
    assert.deepEqual(head.todoItems, { a: 'pending' })
    assert.deepEqual(head.teamTasks, { t1: 'pending' })
    assert.ok(timelineDef().stateSchema.safeParse(head).success)
  })
})

const tlTask = (id: string, status: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({ id, title: `Task ${id}`, parent: null, status, ...over })

const treeWrite = (seq: number, treeId: string, tasks: unknown[], opts: { title?: unknown; receipt?: unknown } = {}): TimelineEvent =>
  event('plugin:timeline/tree', seq, {
    version: 1,
    sessionId: 's1',
    callId: `call-${String(seq)}`,
    tree: { id: treeId, ...(opts.title !== undefined ? { title: opts.title } : { title: `Plan ${treeId}` }), tasks, createdAt: 1 },
    ...(opts.receipt !== undefined ? { receipt: opts.receipt } : {}),
  })

describe('timeline plugin tree milestones', () => {
  test('tree creation marks once with a title and seeds the baseline without initial task flags', () => {
    const drive = driveTimeline([treeWrite(1, 't1', [tlTask('a', 'pending'), tlTask('b', 'done')], { title: '  Release plan  ' })])
    assert.deepEqual(drive.state.events, [{ seq: 1, time: drive.state.events[0].time, kind: 'timeline-tree-create', count: 1, name: 'Release plan' }])
    assert.deepEqual(drive.state.timelineTrees, { t1: { a: 'pending', b: 'done' } })
    assert.equal(drive.state.totals?.events, 1)
    assertStable(drive.state, treeWrite(2, 't1', [tlTask('b', 'done'), tlTask('a', 'pending')]))
  })

  test('tree creation without a usable title omits the name field', () => {
    for (const title of [7, '   ', null]) {
      const state = driveTimeline([treeWrite(1, 't1', [], { title })]).state
      assert.equal(state.events.length, 1)
      assert.equal(state.events[0].kind, 'timeline-tree-create')
      assert.ok(!('name' in state.events[0]))
    }
    const missing = driveTimeline([event('plugin:timeline/tree', 1, { tree: { id: 't1', tasks: [] } })]).state
    assert.ok(!('name' in missing.events[0]))
  })

  test('task add, leaf-only done and blocked diffs carry bounded titles, counts and notes', () => {
    const tenNew = Array.from({ length: 10 }, (_, i) => tlTask(`n${String(i)}`, 'pending'))
    const state = driveTimeline([
      treeWrite(1, 't1', [tlTask('x', 'pending'), tlTask('b1', 'active'), tlTask('b2', 'active'), tlTask('keep', 'pending')]),
      treeWrite(2, 't1', [
        tlTask('x', 'done'),
        tlTask('b1', 'blocked', { note: '  Needs credentials  ' }),
        tlTask('b2', 'active'),
        tlTask('keep', 'pending'),
        ...tenNew,
        tlTask('grp', 'active'),
        tlTask('child1', 'pending', { parent: 'grp' }),
        tlTask('child2', 'pending', { parent: 'grp' }),
        tlTask('retired1', 'retired'),
      ]),
      treeWrite(3, 't1', [
        tlTask('x', 'done'),
        tlTask('b1', 'blocked', { note: 'Needs credentials' }),
        tlTask('b2', 'blocked', { note: 'Second blocker' }),
        tlTask('keep', 'blocked', { title: 'Renamed note-only title', note: 'Keep reason' }),
        ...tenNew,
        tlTask('grp', 'done'),
        tlTask('child1', 'done', { parent: 'grp' }),
        tlTask('child2', 'pending', { parent: 'grp' }),
        tlTask('retired1', 'retired'),
      ]),
    ]).state
    assert.deepEqual(
      state.events.map(ev => [ev.kind, ev.count]),
      [
        ['timeline-tree-create', 1],
        ['timeline-task-add', 12],
        ['timeline-task-blocked', 1],
        ['timeline-task-done', 1],
        ['timeline-task-blocked', 2],
        ['timeline-task-done', 1],
      ],
    )
    const firstAdd = state.events[1]
    assert.equal(firstAdd.items?.length, 8)
    assert.equal(firstAdd.name, firstAdd.items?.[0])
    assert.equal(state.events[2].detail, 'Needs credentials')
    assert.deepEqual(state.events[2].items, ['Task b1'])
    assert.deepEqual(state.events[3].items, ['Task x'])
    assert.ok(!('progressFrom' in state.events[3]))
    assert.ok(!('detail' in state.events[4]))
    assert.deepEqual(state.events[4].items, ['Task b2', 'Renamed note-only title'])
    assert.deepEqual(state.events[5].items, ['Task child1'])
    assert.deepEqual(state.timelineTrees?.t1?.retired1, 'retired')
    assert.equal(state.totals?.events, 6)
  })

  test('done transitions emit again after a silent reopen and skip non-done non-blocked shifts', () => {
    const initial = driveTimeline([treeWrite(1, 't1', [tlTask('a', 'done'), tlTask('b', 'active')])])
    const reopened = fullDef().apply(initial.state, treeWrite(2, 't1', [tlTask('a', 'active'), tlTask('b', 'active')]))
    assert.equal(reopened.events, initial.state.events)
    assert.notEqual(reopened, initial.state)
    assert.deepEqual(reopened.timelineTrees, { t1: { a: 'active', b: 'active' } })
    const redone = fullDef().apply(reopened, treeWrite(3, 't1', [tlTask('a', 'done'), tlTask('b', 'blocked')]))
    assert.deepEqual(
      redone.events.map(ev => ev.kind),
      ['timeline-tree-create', 'timeline-task-blocked', 'timeline-task-done'],
    )
    assert.equal(redone.detailRev, (initial.state.detailRev ?? 0) + 1)
  })

  test('a leaf turning into a parent is not counted as a leaf completion', () => {
    const state = driveTimeline([
      treeWrite(1, 't1', [tlTask('p', 'active')]),
      treeWrite(2, 't1', [tlTask('p', 'done'), tlTask('k', 'pending', { parent: 'p' })]),
      treeWrite(3, 't1', [tlTask('p', 'done'), tlTask('k', 'done', { parent: 'p' })]),
    ]).state
    assert.deepEqual(
      state.events.map(ev => [ev.kind, ev.count]),
      [
        ['timeline-tree-create', 1],
        ['timeline-task-add', 1],
        ['timeline-task-done', 1],
      ],
    )
    assert.deepEqual(state.events[1].items, ['Task k'])
    assert.deepEqual(state.events[2].items, ['Task k'])
  })

  test('receipt progress rides done events only when finite and inside [0, 1]', () => {
    const receipts: unknown[] = [
      { before: 0.256, after: 0.754 },
      null,
      { before: 0.5, after: '0.8' },
      { before: '0.5', after: 0.8 },
      { before: Number.NaN, after: 0.8 },
      { before: 0.5, after: Number.POSITIVE_INFINITY },
      { before: -0.01, after: 0.8 },
      { before: 1.01, after: 1.1 },
      { before: 0.5, after: -0.01 },
      { before: 0.5, after: 1.01 },
    ]
    const events: TimelineEvent[] = [treeWrite(1, 't1', [tlTask('a', 'pending')])]
    for (let i = 0; i < receipts.length; i++) {
      const id = `t${String(i + 2)}`
      events.push(treeWrite(i + 2, id, [tlTask('a', 'pending')]))
      events.push(treeWrite(i + 200, id, [tlTask('a', 'done')], { receipt: receipts[i] }))
    }
    const state = driveTimeline(events).state
    const done = state.events.filter(ev => ev.kind === 'timeline-task-done')
    assert.equal(done.length, receipts.length)
    assert.equal(done[0].progressFrom, 0.256)
    assert.equal(done[0].progressTo, 0.754)
    for (const ev of done.slice(1)) assert.ok(!('progressFrom' in ev) && !('progressTo' in ev))
  })

  test('malformed envelopes stay stable and malformed task rows are skipped', () => {
    const state = driveTimeline([]).state
    for (const ev of [
      event('plugin:timeline/tree', 1),
      event('plugin:timeline/tree', 1, { tree: null }),
      event('plugin:timeline/tree', 1, { tree: [] }),
      treeWrite(1, 't1', {} as unknown as unknown[]),
      event('plugin:timeline/tree', 1, { tree: { id: 't1', tasks: 'x' } }),
      treeWrite(1, '', []),
      treeWrite(1, '   ', []),
      treeWrite(1, '__proto__', []),
      treeWrite(1, 'x'.repeat(121), []),
      event('plugin:timeline/tree', 1, { tree: { id: 7, tasks: [] } }),
    ])
      assertStable(state, ev)

    const parsed = driveTimeline([
      treeWrite(1, 't1', [
        null,
        'x',
        tlTask('', 'pending'),
        tlTask('__proto__', 'pending'),
        tlTask('y'.repeat(121), 'pending'),
        tlTask('no-title', 'pending', { title: 42 }),
        tlTask('num-status', '1'),
        tlTask('num-type-status', 7 as unknown as string),
        tlTask('bad-status', 'weird'),
        tlTask('dup', 'pending', { title: 'first', parent: '   ' }),
        tlTask('dup', 'done', { title: 'second', parent: 9 }),
      ]),
    ]).state
    assert.deepEqual(parsed.timelineTrees, { t1: { 'no-title': 'pending', dup: 'pending' } })
    const retitled = fullDef().apply(parsed, treeWrite(2, 't1', [tlTask('no-title', 'done', { title: null }), tlTask('dup', 'done', { title: 'first' })]))
    assert.deepEqual(retitled.events[1].kind, 'timeline-task-done')
    assert.deepEqual(retitled.events[1].items, ['no-title', 'first'])
  })

  test('long notes are capped at 200 chars and blank or non-string notes omitted', () => {
    const longNote = 'r'.repeat(250)
    const state = driveTimeline([
      treeWrite(1, 't1', [tlTask('a', 'pending'), tlTask('b', 'pending'), tlTask('c', 'pending')]),
      treeWrite(2, 't1', [tlTask('a', 'blocked', { note: `  ${longNote}  ` }), tlTask('b', 'pending'), tlTask('c', 'pending')]),
      treeWrite(3, 't1', [tlTask('a', 'blocked', { note: longNote }), tlTask('b', 'blocked', { note: '  ' }), tlTask('c', 'pending')]),
    ]).state
    const blocked = state.events.filter(ev => ev.kind === 'timeline-task-blocked')
    assert.equal(blocked.length, 2)
    assert.equal(blocked[0].detail?.length, 200)
    assert.ok(blocked[0].detail?.endsWith('…'))
    assert.ok(!('detail' in blocked[1]))
    const nonString = fullDef().apply(state, treeWrite(4, 't1', [tlTask('a', 'active'), tlTask('b', 'active'), tlTask('c', 'blocked', { note: 42 })]))
    const lastBlocked = nonString.events.at(-1)
    assert.equal(lastBlocked?.kind, 'timeline-task-blocked')
    assert.ok(lastBlocked !== undefined && !('detail' in lastBlocked))
    const paddedParent = driveTimeline([
      treeWrite(1, 't1', [tlTask('p', 'active'), tlTask('kid', 'pending', { parent: '  p  ' })]),
      treeWrite(2, 't1', [tlTask('p', 'done'), tlTask('kid', 'pending', { parent: '  p  ' })]),
    ]).state
    assert.deepEqual(
      paddedParent.events.map(ev => ev.kind),
      ['timeline-tree-create'],
    )
  })

  test('same-size maps with swapped keys update the baseline without milestones', () => {
    const initial = driveTimeline([treeWrite(1, 't1', [tlTask('a', 'pending')])]).state
    const swapped = fullDef().apply(initial, treeWrite(2, 't1', [tlTask('r', 'retired')]))
    assert.equal(swapped.events, initial.events)
    assert.deepEqual(swapped.timelineTrees, { t1: { r: 'retired' } })
    const dropped = fullDef().apply(swapped, treeWrite(3, 't1', []))
    assert.equal(dropped.events, swapped.events)
    assert.deepEqual(dropped.timelineTrees, { t1: {} })
  })

  test('trees larger than the task cap stay untracked on plain tree writes and never false-add', () => {
    const many = Array.from({ length: 1001 }, (_, i) => tlTask(`k${String(i)}`, 'pending'))
    const fresh = driveTimeline([treeWrite(1, 'big', many), treeWrite(2, 'big', many)]).state
    assert.deepEqual(
      fresh.events.map(ev => ev.kind),
      ['timeline-tree-create'],
    )
    assert.equal(fresh.timelineTrees?.big, null)
    assertStable(fresh, treeWrite(3, 'big', many))
    assertStable(fresh, treeWrite(4, 'big', many.slice(0, 1000)))
    assertStable(fresh, treeWrite(5, 'big', [tlTask('k0', 'done'), ...many.slice(1, 1000)]))

    const grown = driveTimeline([treeWrite(1, 't1', [tlTask('a', 'pending')]), treeWrite(2, 't1', many)]).state
    assert.deepEqual(
      grown.events.map(ev => ev.kind),
      ['timeline-tree-create'],
    )
    assert.equal(grown.timelineTrees?.t1, null)
    assertStable(grown, treeWrite(3, 't1', many))
    assertStable(grown, treeWrite(4, 't1', many.slice(0, 1000)))
  })

  test('new trees always emit tree-create once while task baselines and map keys stay capped', () => {
    const seed: TimelineEvent[] = []
    for (let i = 0; i < 128; i++) seed.push(treeWrite(i + 1, `tree-${String(i)}`, [tlTask('a', 'pending')]))
    const seeded = driveTimeline(seed).state
    assert.equal(seeded.events.length, 128)
    assert.equal(Object.keys(seeded.timelineTrees ?? {}).length, 128)
    assert.equal(seeded.timelineTrees?.['tree-64'], null)

    const overflow = fullDef().apply(seeded, treeWrite(200, 'tree-128', [tlTask('a', 'pending')]))
    assert.deepEqual(overflow.events.at(-1)?.kind, 'timeline-tree-create')
    assert.equal(Object.keys(overflow.timelineTrees ?? {}).length, 128)
    assert.ok(!('tree-64' in (overflow.timelineTrees ?? {})), 'oldest null marker evicted')
    assert.ok('tree-0' in (overflow.timelineTrees ?? {}), 'active baseline never evicted')
    assert.equal(overflow.timelineTrees?.['tree-128'], null)

    assertStable(overflow, treeWrite(201, 'tree-65', [tlTask('a', 'done')]))
    const active = fullDef().apply(overflow, treeWrite(202, 'tree-0', [tlTask('a', 'done')]))
    assert.deepEqual(active.events.at(-1)?.kind, 'timeline-task-done')
  })

  test('head-only folds persist baselines across schema restore and keep byte estimates honest', () => {
    const drive = driveTimeline(
      [
        treeWrite(1, 't1', [tlTask('a', 'pending'), tlTask('b', 'pending')], { title: 'Head plan' }),
        treeWrite(
          2,
          'big',
          Array.from({ length: 1001 }, (_, i) => tlTask(`k${String(i)}`, 'pending')),
        ),
        treeWrite(3, 't1', [tlTask('a', 'done'), tlTask('b', 'pending')]),
      ],
      undefined,
      true,
    )
    const head = drive.state
    assert.equal(head.events.length, 0)
    assert.equal(head.totals?.events, 3)
    assert.deepEqual(head.timelineTrees, { t1: { a: 'done', b: 'pending' }, big: null })
    assert.ok(timelineDef().stateSchema.safeParse(head).success)
    const restored = timelineDef().stateSchema.parse(structuredClone(head)) as typeof head
    assert.deepEqual(restored.timelineTrees, head.timelineTrees)
    const next = timelineDef().apply(restored, treeWrite(4, 't1', [tlTask('a', 'done'), tlTask('b', 'done')]))
    assert.equal(next.totals?.events, 4)
    const tracked = driveTimeline([treeWrite(1, 't1', [tlTask('a', 'pending')])]).state
    assert.ok(stateBytesOf(head) > stateBytesOf(driveTimeline([]).state))
    assert.ok(stateBytesOf(tracked) > stateBytesOf(driveTimeline([]).state))
  })
})

const tlImport = (seq: number, callId: string, treeId: string, tasks: unknown[], opts: { prepared?: boolean; title?: unknown } = {}): TimelineEvent =>
  event('plugin:timeline/import', seq, {
    version: 1,
    sessionId: 's1',
    callId,
    ...(opts.prepared !== undefined ? { prepared: opts.prepared } : {}),
    tree: { id: treeId, ...(opts.title !== undefined ? { title: opts.title } : { title: `Imported ${treeId}` }), tasks, createdAt: 1 },
  })

describe('timeline plugin import and remove baselines', () => {
  test('prepared import publishes on matching import-ready and later edits diff the imported baseline', () => {
    const initial = driveTimeline([]).state
    const prepared = driveTimeline([tlImport(1, 'c1', 'imp', [tlTask('a', 'pending'), tlTask('b', 'done')], { prepared: true, title: '  Imported plan  ' })]).state
    assert.equal(prepared.events.length, 0)
    assert.deepEqual(prepared.timelineImport, { callId: 'c1', treeId: 'imp', name: 'Imported plan', tasks: { a: 'pending', b: 'done' } })
    assertStable(prepared, event('plugin:timeline/import-ready', 2, { callId: 'wrong' }))
    assertStable(prepared, event('plugin:timeline/import-ready', 2, { callId: 7 }))
    assertStable(prepared, event('plugin:timeline/import-ready', 2))
    assertStable(initial, event('plugin:timeline/import-ready', 2, { callId: 'c1' }))

    const published = fullDef().apply(prepared, event('plugin:timeline/import-ready', 3, { callId: 'c1' }))
    assert.deepEqual(
      published.events.map(ev => [ev.kind, ev.seq, ev.name]),
      [['timeline-tree-create', 3, 'Imported plan']],
    )
    assert.ok(!('timelineImport' in published), 'pending import cleared after publish')
    assert.deepEqual(published.timelineTrees, { imp: { a: 'pending', b: 'done' } })
    assertStable(published, event('plugin:timeline/import-ready', 4, { callId: 'c1' }))

    const edited = fullDef().apply(published, treeWrite(5, 'imp', [tlTask('a', 'pending'), tlTask('b', 'done'), tlTask('c', 'pending')]))
    assert.deepEqual(
      edited.events.map(ev => ev.kind),
      ['timeline-tree-create', 'timeline-task-add'],
    )
    assert.equal(edited.events[1].seq, 5)
    assert.deepEqual(edited.events[1].items, ['Task c'])

    const parsed = timelineDef().stateSchema.parse(JSON.parse(JSON.stringify(prepared))) as typeof prepared
    assert.deepEqual(parsed.timelineImport, prepared.timelineImport)
    assert.ok(stateBytesOf(prepared) > stateBytesOf(initial))
  })

  test('non-prepared import publishes immediately and keeps pending slots single-entry', () => {
    const direct = driveTimeline([tlImport(1, 'd1', 'direct', [tlTask('a', 'pending')], { prepared: false, title: 42 })]).state
    assert.deepEqual(
      direct.events.map(ev => ev.kind),
      ['timeline-tree-create'],
    )
    assert.ok(!('name' in direct.events[0]))
    assert.ok(!('timelineImport' in direct))

    const s1 = driveTimeline([tlImport(1, 'c1', 't1', [tlTask('a', 'pending')], { prepared: true, title: 42 })]).state
    const noTitle = s1.timelineImport
    assert.ok(noTitle !== undefined && !('name' in noTitle))
    const s2 = fullDef().apply(s1, tlImport(2, 'c2', 't2', [], { prepared: true, title: 'Second' }))
    assert.equal(s2.timelineImport?.callId, 'c2')
    assertStable(s2, event('plugin:timeline/import-ready', 3, { callId: 'c1' }))
    const pub2 = fullDef().apply(s2, event('plugin:timeline/import-ready', 4, { callId: 'c2' }))
    assert.deepEqual(
      pub2.events.map(ev => ev.name),
      ['Second'],
    )

    const pendingNullTasks = driveTimeline([
      tlImport(
        1,
        'c9',
        'big',
        Array.from({ length: 1001 }, (_, i) => tlTask(`k${i}`, 'pending')),
        { prepared: true },
      ),
    ]).state
    assert.equal(pendingNullTasks.timelineImport?.tasks, null)
    const pubNull = fullDef().apply(pendingNullTasks, event('plugin:timeline/import-ready', 2, { callId: 'c9' }))
    assert.deepEqual(
      pubNull.events.map(ev => ev.kind),
      ['timeline-tree-create'],
    )
    assert.equal(pubNull.timelineTrees?.big, null)
  })

  test('import publish mirrors existing-tree preservation and re-seeds removed or untracked null slots', () => {
    const initial = driveTimeline([treeWrite(1, 't1', [tlTask('a', 'pending')])]).state
    const reimport = fullDef().apply(initial, tlImport(2, 'r1', 't1', [tlTask('z', 'done')], { title: 'Reimport' }))
    assert.equal(reimport.events, initial.events)
    assert.deepEqual(reimport.timelineTrees, { t1: { a: 'pending' } })

    const prep = fullDef().apply(initial, tlImport(2, 'r2', 't1', [tlTask('z', 'done')], { prepared: true }))
    const pubExisting = fullDef().apply(prep, event('plugin:timeline/import-ready', 3, { callId: 'r2' }))
    assert.equal(pubExisting.events, initial.events)
    assert.ok(!('timelineImport' in pubExisting))
    assert.deepEqual(pubExisting.timelineTrees, { t1: { a: 'pending' } })

    const removed = fullDef().apply(initial, event('plugin:timeline/remove', 3, { treeId: 't1' }))
    assert.equal(removed.events, initial.events)
    assert.equal(removed.timelineTrees?.t1, null)
    assertStable(removed, event('plugin:timeline/remove', 4, { treeId: 't1' }))
    assertStable(removed, event('plugin:timeline/remove', 4, { treeId: 'unknown' }))
    assertStable(removed, event('plugin:timeline/remove', 4, { treeId: '' }))
    assertStable(driveTimeline([]).state, event('plugin:timeline/remove', 4, { treeId: 't1' }))
    assertStable(removed, treeWrite(5, 't1', [tlTask('z', 'done')]))

    const reimported = fullDef().apply(removed, tlImport(6, 'r3', 't1', [tlTask('z', 'pending')]))
    assert.equal(reimported.events, initial.events)
    assert.deepEqual(reimported.timelineTrees, { t1: { z: 'pending' } })
    const afterReimport = fullDef().apply(reimported, treeWrite(7, 't1', [tlTask('z', 'pending'), tlTask('w', 'pending')]))
    assert.equal(afterReimport.events.at(-1)?.kind, 'timeline-task-add')

    const seed: TimelineEvent[] = []
    for (let i = 0; i < 64; i++) seed.push(treeWrite(i + 1, `cap-${String(i)}`, [tlTask('a', 'pending')]))
    const fullCaps = driveTimeline(seed).state
    const importAtCap = fullDef().apply(fullCaps, tlImport(100, 'cap1', 'fresh-import', [tlTask('a', 'pending')]))
    assert.equal(importAtCap.events.at(-1)?.kind, 'timeline-tree-create')
    assert.equal(importAtCap.timelineTrees?.['fresh-import'], null)
  })

  test('malformed import payloads stay stable', () => {
    const state = driveTimeline([]).state
    for (const ev of [
      event('plugin:timeline/import', 1),
      tlImport(1, '', 't', []),
      event('plugin:timeline/import', 1, { callId: 'c', tree: { id: '', tasks: [] } }),
      event('plugin:timeline/import', 1, { callId: 'c', tree: { id: 't', tasks: 'bad' } }),
      event('plugin:timeline/import', 1, { callId: 5, tree: { id: 't', tasks: [] } }),
    ])
      assertStable(state, ev)
  })

  test('plugin timeline records never add stepBeats or perturb idle timing', () => {
    const timed = (type: string, seq: number, time: number, data?: Record<string, unknown>): TimelineEvent => ({ type, seq, time, ...(data === undefined ? {} : { data }) })
    const toolCallAt = (seq: number, time: number): TimelineEvent => timed('tool/call', seq, time, { callId: `tc${seq}`, name: 'bash', arguments: '{}' })
    const base = driveTimeline([timed('step/start', 1, 10_000), toolCallAt(2, 15_000), timed('step/end', 9, 250_000)]).state
    const withPlugins = driveTimeline([
      timed('step/start', 1, 10_000),
      toolCallAt(2, 15_000),
      { ...treeWrite(3, 'p1', [tlTask('a', 'pending')]), time: 30_000 },
      { ...tlImport(4, 'c1', 'p2', [tlTask('a', 'pending')], { prepared: true }), time: 90_000 },
      { ...event('plugin:timeline/import-ready', 5, { callId: 'c1' }), time: 120_000 },
      { ...event('plugin:timeline/remove', 6, { treeId: 'p1' }), time: 180_000 },
      timed('step/end', 9, 250_000),
    ]).state
    assert.deepEqual(withPlugins.timing, base.timing)
    assert.ok(withPlugins.events.length >= 2, 'plugin events still fold into milestones')
  })
})
