import assert from 'node:assert/strict'
import { test } from 'vitest'
import { listedSystemsOf, systemsAt } from '../../src/shared/assemble'
import { changedPromptOf, effectivePromptOf, effectiveTextOf } from '../../src/shared/effectivePrompt'
import type { HeaderEpochContent, SystemPromptNode } from '../../src/shared/types'

function content(...texts: string[]): HeaderEpochContent {
  return { system: texts.join('\n\n'), systemBlocks: texts.map(text => ({ text })), tools: [] }
}

function node(seq: number, sections: SystemPromptNode['sections'], over: Partial<SystemPromptNode> = {}): SystemPromptNode {
  return { seq, time: seq * 100, tokens: 10, sections, ...over }
}

test('lists meaningful system nodes even when they carry no tokens', () => {
  const nodes = [
    node(1, undefined, { tokens: 0 }),
    node(2, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }], { tokens: 0 }),
    node(3, undefined, { tokens: 0, reset: true }),
    node(4, undefined, { tokens: 0, complete: true }),
    node(5, undefined, { tokens: 0, rebuilt: true }),
    node(6, undefined, { tokens: 5 }),
    node(7, [], { tokens: 0 }),
  ]
  assert.deepEqual(
    listedSystemsOf(nodes).map(entry => entry.seq),
    [2, 3, 4, 5, 6],
  )
})

test('folds effective sections in canonical order and retains previous values for updates', () => {
  const systems = [
    node(7, [
      { name: 'tool:z', order: 900, state: 'active', contentIndex: 0 },
      { name: 'deployment:persona-prefix', order: 0, state: 'active', contentIndex: 1 },
    ]),
    node(1053, [{ name: 'deployment:persona-prefix', order: 0, state: 'active', contentIndex: 1, noticeIndex: [0, 99] }]),
  ]
  const contents = new Map([
    [7, content('Z instruction', 'old model')],
    [1053, content('The following replaces the earlier instructions from deployment:persona-prefix.', 'new model')],
  ])
  const prompt = effectivePromptOf(systems, contents)
  assert.ok(prompt)
  assert.deepEqual(
    prompt.blocks.map(block => block.name),
    ['deployment:persona-prefix', 'tool:z'],
  )
  assert.equal(prompt.blocks[0].previous?.text, 'old model')
  assert.equal(prompt.blocks[0].change, 'updated')
  assert.equal(prompt.blocks[0].notice, 'The following replaces the earlier instructions from deployment:persona-prefix.')
  assert.equal(effectiveTextOf(prompt), 'The following replaces the earlier instructions from deployment:persona-prefix.\n\nnew model\n\nZ instruction')
  assert.deepEqual(
    changedPromptOf(prompt, [systems[1]]).blocks.map(block => block.name),
    ['deployment:persona-prefix'],
  )
})

test('distinguishes clearing from retirement and keeps initial additions out of delta', () => {
  const systems = [
    node(10, [
      { name: 'first', order: 1, state: 'active', contentIndex: 0 },
      { name: 'second', order: 2, state: 'active', contentIndex: 1 },
    ]),
    node(20, [
      { name: 'first', order: 1, state: 'active', contentIndex: 1, noticeIndex: [0] },
      { name: 'second', order: 2, state: 'active', contentIndex: 3, noticeIndex: [2] },
    ]),
    node(30, [{ name: 'second', state: 'retired', noticeIndex: [0] }]),
  ]
  const contents = new Map([
    [10, content('First.', 'Second.')],
    [20, content('First changed.', 'Updated first.', 'Second changed.', '')],
    [30, content('The earlier instructions from second no longer apply.')],
  ])
  const prompt = effectivePromptOf(systems, contents)
  assert.ok(prompt)
  const beforeRetire = effectivePromptOf(systems.slice(0, 2), contents)
  assert.equal(beforeRetire?.blocks.find(block => block.name === 'second')?.change, 'cleared')
  assert.equal(prompt.removed[0]?.previous?.text, '')
  assert.equal(prompt.removed[0]?.change, 'removed')
  const delta = changedPromptOf(prompt, systems)
  assert.deepEqual(
    delta.blocks.map(block => block.name),
    ['first'],
  )
  assert.equal(delta.removed.length, 1)
  const deltaAtUpdate = changedPromptOf(prompt, [systems[1]])
  assert.deepEqual(
    deltaAtUpdate.blocks.map(block => block.name),
    ['first'],
  )
  assert.equal(deltaAtUpdate.removed.length, 0)
})

test('keeps a pre-reset baseline for complete changes and rebuilds', () => {
  const systems = [
    node(10, [{ name: 'normal', order: 1, state: 'active', contentIndex: 0 }]),
    node(30, [{ name: 'exclusive', order: 2, state: 'active', contentIndex: 1 }], { reset: true, complete: true }),
    node(40, [{ name: 'exclusive', order: 2, state: 'active', contentIndex: 1 }], { reset: true, complete: true }),
    node(50, [{ name: 'exclusive', order: 2, state: 'active', contentIndex: 1 }], { reset: true, complete: true }),
    node(
      60,
      [
        { name: 'normal', order: 1, state: 'active', contentIndex: 1 },
        { name: 'exclusive', state: 'retired', noticeIndex: [2] },
      ],
      { reset: true },
    ),
  ]
  const contents = new Map([
    [10, content('Ordinary instructions.')],
    [30, content('From this point onward, the following complete system prompt replaces all earlier system-prompt sections.', 'Exclusive instructions.')],
    [40, content('From this point onward, the following complete system prompt replaces all earlier system-prompt sections.', 'Changed exclusive instructions.')],
    [50, content('From this point onward, none of the earlier system-prompt sections apply.', '')],
    [
      60,
      content(
        'From this point onward, the following system-prompt sections replace all earlier system-prompt sections.',
        'Ordinary instructions.',
        'The earlier instructions from exclusive no longer apply.',
      ),
    ],
  ])
  const prompt = effectivePromptOf(systems, contents)
  assert.ok(prompt)
  assert.equal(prompt.blocks[0].name, 'normal')
  assert.equal(prompt.removed[0].previous?.text, '')
  const afterChange = effectivePromptOf(systems.slice(0, 3), contents)
  assert.equal(afterChange?.blocks[0].previous?.text, 'Exclusive instructions.')
  const afterClear = effectivePromptOf(systems.slice(0, 4), contents)
  assert.equal(afterClear?.blocks[0].previous?.text, 'Changed exclusive instructions.')
})

test('keeps unsectioned prompts as opaque blocks without inventing section metadata', () => {
  const systems = [node(7, [{ name: 'harness:identity', order: -1000, state: 'active', contentIndex: 0 }], { reset: true, complete: true, rebuilt: true }), node(9, undefined)]
  const contents = new Map<number, HeaderEpochContent>([
    [7, content('Identity.')],
    [9, { system: 'Unsectioned current prompt', tools: [] }],
  ])
  const prompt = effectivePromptOf(systems, contents)
  assert.ok(prompt)
  assert.equal(prompt.blocks.length, 2)
  assert.equal(prompt.blocks[1].opaque, true)
  assert.equal(prompt.blocks[1].text, 'Unsectioned current prompt')
  assert.equal(prompt.blocks[0].complete, true)
  assert.equal(prompt.blocks[0].rebuilt, true)
  assert.deepEqual(
    changedPromptOf(prompt, [systems[1]]).blocks.map(block => block.seq),
    [9],
  )
})

test('renders entirely unsectioned prompts as opaque and returns null for unavailable section text', () => {
  const legacy = effectivePromptOf([node(7, undefined)], new Map([[7, content('legacy')]]))
  assert.equal(legacy?.blocks[0].opaque, true)
  assert.equal(legacy?.blocks[0].text, 'legacy')
  const unavailable = effectivePromptOf([node(7, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }])], new Map([[7, { tools: [] }]]))
  assert.equal(unavailable, null)
})

test('distinguishes reordered and unchanged sections and preserves prior notices', () => {
  const systems = [
    node(1, [{ name: 'x', order: 1, state: 'active', contentIndex: 0, noticeIndex: [1] }]),
    node(2, [{ name: 'x', order: 2, state: 'active', contentIndex: 0 }]),
    node(3, [{ name: 'x', order: 2, state: 'active', contentIndex: 0 }]),
  ]
  const contents = new Map([
    [1, content('same', 'notice')],
    [2, content('same')],
    [3, content('same')],
  ])
  const reordered = effectivePromptOf(systems.slice(0, 2), contents)
  assert.equal(reordered?.blocks[0].change, 'reordered')
  assert.equal(reordered?.blocks[0].previous?.notice, 'notice')
  assert.deepEqual(changedPromptOf(reordered, [systems[1]]).blocks.length, 1)
  const unchanged = effectivePromptOf(systems, contents)
  assert.equal(unchanged?.blocks[0].change, 'unchanged')
  assert.deepEqual(changedPromptOf(unchanged, [systems[2]]).blocks, [])
  assert.deepEqual(
    changedPromptOf(reordered, systems.slice(0, 2)).blocks.map(block => block.change),
    ['reordered'],
  )
})

test('folds removed opaque and structured systems and filters them by delta', () => {
  const active = node(1, [])
  const opaqueRemoved = node(2, undefined)
  const structuredRemoved = node(3, [{ name: 'old', state: 'active', contentIndex: 0 }])
  const retiredRemoved = node(4, [{ name: 'already', state: 'retired', noticeIndex: [0] }])
  const contents = new Map<number, HeaderEpochContent>([
    [1, { systemBlocks: [], tools: [] }],
    [2, { system: 'old opaque', tools: [] }],
    [3, content('old structured')],
    [4, content('already retired')],
  ])
  const prompt = effectivePromptOf([active], contents, [opaqueRemoved, structuredRemoved, retiredRemoved])
  assert.ok(prompt)
  assert.equal(prompt.removed.length, 2)
  assert.equal(prompt.removed[0].opaque, true)
  assert.equal(prompt.removed[0].previous?.text, 'old opaque')
  assert.equal(prompt.removed[1].previous?.text, 'old structured')
  assert.equal(prompt.removed[1].order, Number.MAX_SAFE_INTEGER)
  assert.deepEqual(
    changedPromptOf(prompt, [], [structuredRemoved]).removed.map(block => block.seq),
    [3],
  )
})

test('deduplicates explicit retirements against removed system nodes', () => {
  const retired = node(30, [{ name: 'x', state: 'retired', noticeIndex: [0] }])
  const removed = node(30, [{ name: 'x', order: 1, state: 'active', contentIndex: 1 }])
  const prompt = effectivePromptOf([retired], new Map([[30, content('notice', 'old')]]), [removed])
  assert.equal(prompt?.removed.length, 1)
})

test('returns null when active or removed opaque text and structured blocks are missing', () => {
  const structured = node(1, [])
  const opaque = node(2, undefined)
  const contents = new Map<number, HeaderEpochContent>([[1, { systemBlocks: [], tools: [] }]])
  assert.equal(effectivePromptOf([structured, opaque], contents), null)
  assert.equal(effectivePromptOf([structured], contents, [opaque]), null)
  const removed = node(3, [{ name: 'old', state: 'active', contentIndex: 0 }])
  assert.equal(effectivePromptOf([structured], contents, [removed]), null)
  const invalid = node(4, [{ name: 'bad', order: 1, state: 'active', contentIndex: 9 }])
  const invalidContents = new Map([[4, content('only one')]])
  assert.equal(effectivePromptOf([invalid], invalidContents), null)
  const noIndex = node(5, [{ name: 'bad', order: 1, state: 'active' }])
  const noIndexContents = new Map([[5, content('text')]])
  assert.equal(effectivePromptOf([noIndex], noIndexContents), null)
  const invalidRemoved = node(6, [{ name: 'bad', order: 1, state: 'active', contentIndex: 9 }])
  contents.set(6, content('only one'))
  assert.equal(effectivePromptOf([structured], contents, [invalidRemoved]), null)
  assert.deepEqual(changedPromptOf({ blocks: [], removed: [], notices: [], total: 0 }, []).blocks, [])
})

test('keeps opaque reset flags and treats a single initial write as visible delta', () => {
  const opaque = node(2, undefined, { reset: true, complete: true, rebuilt: true })
  const prompt = effectivePromptOf([opaque], new Map([[2, { system: 'opaque', tools: [] }]]))
  assert.equal(prompt?.blocks[0].reset, true)
  assert.equal(prompt?.blocks[0].complete, true)
  assert.equal(prompt?.blocks[0].rebuilt, true)
  const initialNode = node(1, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }])
  const initial = effectivePromptOf([initialNode], new Map([[1, content('x')]]))
  assert.equal(changedPromptOf(initial!, [initialNode]).blocks.length, 1)
})

test('keeps unattributed notices without inventing section ownership', () => {
  const system = node(10, [{ name: 'x', order: 1, state: 'active', contentIndex: 1 }], { reset: true })
  const prompt = effectivePromptOf([system], new Map([[10, content('RESET notice', 'x text', '')]]))
  assert.deepEqual(prompt?.notices, [{ seq: 10, text: 'RESET notice' }])
  assert.deepEqual(changedPromptOf(prompt, [system]).notices, [{ seq: 10, text: 'RESET notice' }])
})

test('uses archived systems as the previous baseline for a replacement', () => {
  const old = node(7, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }], { position: 7, gone: 9, reset: true })
  const rebuilt = node(9, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }], { position: 7, reset: true })
  const contents = new Map([
    [7, content('old', 'old notice')],
    [9, content('new')],
  ])
  const prompt = effectivePromptOf([rebuilt], contents, [old])
  assert.equal(prompt?.blocks[0].previous?.text, 'old')
  assert.equal(prompt?.blocks[0].change, 'updated')
  assert.equal(prompt?.blocks[0].text, 'new')
  const delta = changedPromptOf(prompt, [rebuilt], [old])
  assert.equal(delta.blocks.length, 1)
  assert.equal(delta.removed.length, 0)
  assert.deepEqual(delta.notices, [])
})

test('keeps the current head when removed baselines precede cleanup and reset', () => {
  const a0 = node(1, [{ name: 'A', order: 1, state: 'active', contentIndex: 0 }])
  const a2 = node(2, [{ name: 'A', order: 1, state: 'active', contentIndex: 0 }])
  const a4 = node(4, [{ name: 'A', order: 1, state: 'active', contentIndex: 0 }], { reset: true })
  const contents = new Map([
    [1, content('A0')],
    [2, content('A2')],
    [4, content('A4')],
  ])
  const prompt = effectivePromptOf([a4], contents, [a0, a2])
  assert.equal(prompt?.blocks[0].text, 'A4')
  assert.equal(prompt?.blocks[0].previous?.text, 'A2')
  const delta = changedPromptOf(prompt, [a4], [a0, a2])
  assert.deepEqual(
    delta.blocks.map(block => block.text),
    ['A4'],
  )
  assert.equal(delta.removed.length, 0)
})

test('does not label an unchanged reset section as a delta', () => {
  const initial = node(7, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }])
  const reset = node(9, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }], { reset: true })
  const prompt = effectivePromptOf(
    [initial, reset],
    new Map([
      [7, content('same')],
      [9, content('same')],
    ]),
  )
  assert.deepEqual(changedPromptOf(prompt!, [reset]).blocks, [])
})

test('keeps opaque blocks in numeric event order', () => {
  const systems = [node(2, undefined), node(10, undefined)]
  const prompt = effectivePromptOf(
    systems,
    new Map([
      [2, { system: 'two', tools: [] }],
      [10, { system: 'ten', tools: [] }],
    ]),
  )
  assert.deepEqual(
    prompt?.blocks.map(block => block.seq),
    [2, 10],
  )
})

test('handles opaque removal after reset and removed sections without order', () => {
  const opaque = node(2, undefined)
  const reset = node(9, [], { reset: true })
  const malformed = node(10, [{ name: 'x', state: 'active', contentIndex: 0 }])
  const contents = new Map<number, HeaderEpochContent>([
    [2, { system: 'opaque', tools: [] }],
    [9, { system: '', systemBlocks: [], tools: [] }],
    [10, content('x')],
  ])
  const prompt = effectivePromptOf([reset], contents, [opaque, malformed])
  assert.equal(prompt?.blocks.length, 0)
  assert.equal(prompt?.removed.length, 2)
  assert.equal(prompt?.removed[1].order, Number.MAX_SAFE_INTEGER)
})

test('sorts same-order structured sections by name', () => {
  const system = node(1, [
    { name: 'a', order: 1, state: 'active', contentIndex: 0 },
    { name: 'B', order: 1, state: 'active', contentIndex: 1 },
  ])
  const prompt = effectivePromptOf([system], new Map([[1, content('a', 'B')]]))
  assert.deepEqual(
    prompt?.blocks.map(block => block.name),
    ['B', 'a'],
  )
  const reversed = effectivePromptOf([{ ...system, sections: [...(system.sections ?? [])].reverse() }], new Map([[1, content('a', 'B')]]))
  assert.deepEqual(
    reversed?.blocks.map(block => block.name),
    ['B', 'a'],
  )
})

test('effective text follows section order and excludes earlier reset content', () => {
  const first = node(1, [{ name: 'x', order: 1, state: 'active', contentIndex: 1 }])
  const second = node(2, [{ name: 'x', order: 1, state: 'active', contentIndex: 1 }], { reset: true, position: 1 })
  const contents = new Map([
    [1, content('old notice', 'old x')],
    [2, content('new notice', 'new x')],
  ])
  const prompt = effectivePromptOf([first, second], contents)
  assert.equal(effectiveTextOf(prompt!), 'new notice\n\nnew x')
  const update = node(3, [{ name: 'x', order: 1, state: 'active', contentIndex: 1, noticeIndex: [0] }])
  const all = [first, update]
  const withUpdate = new Map([
    [1, content('', 'old x')],
    [3, content('update notice', 'new x')],
  ])
  const updatedPrompt = effectivePromptOf(all, withUpdate)
  assert.equal(effectiveTextOf(updatedPrompt!), 'update notice\n\nnew x')
  const superseded = node(4, [{ name: 'x', order: 1, state: 'active', contentIndex: 1, noticeIndex: [0] }])
  const replacement = node(5, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }])
  const replacementContents = new Map([
    [4, content('old notice', 'old x')],
    [5, content('new x')],
  ])
  const replacementPrompt = effectivePromptOf([superseded, replacement], replacementContents)
  assert.equal(effectiveTextOf(replacementPrompt!), 'new x')
  const retired = node(6, [{ name: 'x', state: 'retired', noticeIndex: [0] }])
  const retiredContents = new Map([[6, content('retire x')]])
  const retiredPrompt = effectivePromptOf([retired], retiredContents)
  assert.equal(effectiveTextOf(retiredPrompt!), 'retire x')
})

test('drops pre-reset retirements from the effective text', () => {
  const retired = node(10, [{ name: 'x', state: 'retired', noticeIndex: [0] }])
  const reset = node(20, [{ name: 'y', order: 1, state: 'active', contentIndex: 0 }], { reset: true })
  const contents = new Map([
    [10, content('The earlier instructions from x no longer apply.')],
    [20, content('Fresh instructions.')],
  ])
  const prompt = effectivePromptOf([retired, reset], contents)
  assert.ok(prompt)
  assert.equal(prompt.removed.length, 0)
  assert.equal(effectiveTextOf(prompt), 'Fresh instructions.')
})

test('systemsAt reconstructs archived positions and excludes shadowed nodes', () => {
  const current = [node(20, [], { position: 20 }), node(9, [], { position: 7 })]
  const archive = [node(7, [], { position: 7, gone: 9 }), node(10, [], { position: 10, gone: 20 })]
  const data = { systems: current, systemArchive: archive }
  assert.deepEqual(
    systemsAt(data, null)?.map(node => node.seq),
    [9, 20],
  )
  assert.deepEqual(
    current.map(node => node.seq),
    [20, 9],
    'live assembly does not mutate its input',
  )
  assert.deepEqual(
    systemsAt(data, 12)?.map(node => node.seq),
    [9, 10],
  )
  assert.deepEqual(
    systemsAt(data, 8)?.map(node => node.seq),
    [7],
  )
  assert.deepEqual(
    systemsAt(data, 21)?.map(node => node.seq),
    [9, 20],
  )
})
