import { act, createElement as h } from 'react'
import assert from 'node:assert/strict'
import { afterEach, describe, test, vi } from 'vitest'
import { Browser, catRow, kit, props, req, tl } from './browserHarness'
import { systemRowsElement } from '../../../src/client/components/browserSystem'
import { click, keydown, mount, query, queryAll, text, until, typeText } from '../helpers/kit'
import type { HeaderEpochContent, SystemPromptNode } from '../../../src/shared/types'

function node(seq: number, sections: SystemPromptNode['sections'], tokens = 40): SystemPromptNode {
  return { seq, time: seq * 100, tokens, sections }
}

function content(...blocks: string[]): HeaderEpochContent {
  return { system: blocks.join('\n\n'), systemBlocks: blocks.map(text => ({ text })), tools: [] }
}

function systemNodes(): SystemPromptNode[] {
  return [
    node(7, [
      { name: 'harness:identity', order: -1000, state: 'active', contentIndex: 0 },
      { name: 'deployment:persona-prefix', order: 0, state: 'active', contentIndex: 1 },
      { name: 'tool:read', order: 1100, state: 'active', contentIndex: 2 },
    ], 100),
    node(1053, [{ name: 'deployment:persona-prefix', order: 0, state: 'active', contentIndex: 1, noticeIndex: [0] }]),
  ]
}

function contents(): Map<number, HeaderEpochContent> {
  return new Map([
    [7, content('You are an AI agent powered by DeepSeek Harness.', 'old model', 'Use the `read` tool.', 'Prompt notice')],
    [1053, content('The following replaces the earlier instructions from deployment:persona-prefix.', 'new model')],
  ])
}

function data(systems: SystemPromptNode[] = systemNodes(), requestSeq = 1000): ReturnType<typeof tl> {
  return tl({
    current: { system: 140, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 140 },
    systems,
    requests: [req({ seq: requestSeq, turn: 3, step: 1, system: 140, total: 140 })],
  })
}

async function mountPrompt(
  over: Partial<HeaderEpochContent> = {},
  options: { systems?: SystemPromptNode[]; epochs?: Map<number, HeaderEpochContent>; requestSeq?: number } = {},
): Promise<ReturnType<typeof mount>> {
  const epochs = options.epochs ?? contents()
  if (Object.keys(over).length > 0) epochs.set(7, { ...epochs.get(7)!, ...over })
  const fetchHeader = (seq: number): Promise<HeaderEpochContent | null> => Promise.resolve(epochs.get(seq) ?? null)
  const mounted = await mount(h(Browser, props({ data: data(options.systems, options.requestSeq), fetchHeader })))
  await click(catRow(mounted, 'system'))
  await until(() => queryAll(mounted.container, '.lc-sys-document, .lc-br-elem').length > 0, 'prompt content is loaded')
  return mounted
}

describe('continuous system prompt document', () => {
  test('shows the current full prompt with inline character diffs and global tools', async () => {
    const m = await mountPrompt()
    const body = query(m.container, '.lc-sys-document')
    assert.ok(text(body).includes('System prompt in force'))
    assert.ok(queryAll(body, '.lc-gran-btn').find(button => text(button) === 'Markdown')?.className.includes('lc-gran-on'))
    const granGroups = queryAll(body, '.lc-br-toolctl > .lc-gran')
    assert.equal(granGroups.length, 2, 'layout and format render as two separate groups')
    assert.ok(granGroups.every(group => queryAll(group, '.lc-gran-btn').every(button => button.getAttribute('aria-pressed') !== null)))
    assert.deepEqual(granGroups.map(group => group.getAttribute('aria-label')), ['Layout', 'Format'])
    assert.equal(query(body, '.lc-sys-changed').firstElementChild?.className, 'lc-sys-badge')
    assert.ok(text(body).includes('#7 → #1053'))
    assert.equal(queryAll(body, '[data-search]').length, 3)
    assert.deepEqual(queryAll(body, '.lc-sys-badge').map(el => text(el)), ['01', '02', '03'])
    assert.ok(queryAll(body, '.lc-sys-badge').every(el => el.getAttribute('aria-hidden') === 'true'))
    assert.equal(queryAll(body, 'del').length, 1)
    assert.equal(queryAll(body, 'ins').length, 1)
    assert.ok(text(query(body, 'del')).includes('old'))

    assert.ok(text(query(body, 'ins')).includes('new'))

    const search = query<HTMLInputElement>(body, 'input.lc-br-tool-search')
    await typeText(search, 'persona-prefix')
    assert.equal(queryAll(body, '[data-search]:not([hidden])').length, 1)
    assert.equal(text(query(body, '.lc-sys-block:not([hidden]) .lc-sys-badge')), '02')
    await until(() => queryAll(body, 'mark.lc-find-mark').length > 0, 'search matches are highlighted')
    assert.ok(queryAll(body, 'mark.lc-find-mark').some(mark => text(mark) === 'persona-prefix'))

    let copied = ''
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockImplementation((text: string) => { copied = text; return Promise.resolve(true) }) },
    })
    await click(query(body, '.lc-rich-copy'))
    assert.equal(copied, 'The following replaces the earlier instructions from deployment:persona-prefix.\n\nold model\nnew model')

    await click(query(body, '.lc-searchbox-x'))
    await click(queryAll(body, '.lc-gran-btn').find(button => text(button) === 'Markdown')!)
    await until(() => queryAll(body, 'code').length > 0, 'markdown is rendered')
    assert.ok(queryAll(body, 'code').some(code => text(code) === 'read'))
    await m.unmount()
  })

  test('the document body marks the markdown format so diff text follows it', async () => {
    const m = await mountPrompt()
    assert.ok(query(m.container, '.lc-sys-document-body').className.includes('lc-sys-md'))
    await click(queryAll(m.container, '.lc-gran-btn').find(button => text(button) === 'Raw')!)
    assert.equal(queryAll(m.container, '.lc-sys-document-body.lc-sys-md').length, 0)
    await m.unmount()
  })

  test('flat layout shows only effective prompt text and searches without splitting it', async () => {
    const m = await mountPrompt()
    assert.equal(query(m.container, 'button[aria-label="Blocks"]').getAttribute('aria-pressed'), 'true')
    await click(query(m.container, 'button[aria-label="Flat"]'))
    assert.equal(queryAll(m.container, '.lc-sys-badge').length, 0)
    assert.equal(queryAll(m.container, '.lc-sys-block').length, 1)
    assert.equal(queryAll(m.container, '.lc-sys-block-head').length, 0)
    assert.equal(queryAll(m.container, 'del').length, 0)
    assert.ok(['You are an AI agent powered by DeepSeek Harness.', 'new model', 'Use the read tool.'].every(part => text(m.container).includes(part)), 'flat layout renders every effective section')
    assert.equal(text(m.container).includes('old model'), false)
    await typeText(query<HTMLInputElement>(m.container, '.lc-sys-document input'), 'model')
    assert.ok(text(m.container).includes('You are an AI agent powered by DeepSeek Harness.'))
    await until(() => queryAll(m.container, 'mark.lc-find-mark').length > 0, 'flat text match is highlighted')
    let copied = ''
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockImplementation((value: string) => { copied = value; return Promise.resolve(true) }) },
    })
    await click(query(m.container, '.lc-rich-copy'))
    assert.equal(copied, 'Prompt notice\n\nYou are an AI agent powered by DeepSeek Harness.\n\nThe following replaces the earlier instructions from deployment:persona-prefix.\n\nnew model\n\nUse the `read` tool.')
    await typeText(query<HTMLInputElement>(m.container, '.lc-sys-document input'), 'not-present')
    assert.equal(text(query(m.container, '.lc-find-count')), '0/0')
    assert.ok(text(m.container).includes('You are an AI agent powered by DeepSeek Harness.'))
    await click(query(m.container, '.lc-searchbox-x'))
    await click(query(m.container, 'button[aria-label="Blocks"]'))
    assert.equal(queryAll(m.container, '.lc-sys-block-head').length, 3)
    await m.unmount()
  })

  test('delta keeps only changed sections while retaining the old value for diff', async () => {
    const m = await mountPrompt()
    await click(queryAll(m.container, '.lc-br-mode-ctl .lc-gran-btn').find(button => text(button) === 'Delta')!)
    await until(() => queryAll(m.container, '.lc-sys-document').length > 0, 'delta document is rendered')
    const body = query(m.container, '.lc-sys-document')
    assert.equal(queryAll(body, '[data-search]').length, 1)
    assert.ok(['#7 → #1053', 'old model', 'new model'].every(part => text(body).includes(part)), 'the delta section keeps the seq transition and both values')
    await m.unmount()
  })

  test('falls back to the original message list when section blocks are unavailable', async () => {
    const m = await mountPrompt({ systemBlocks: undefined })
    assert.equal(queryAll(m.container, '.lc-sys-document').length, 0)
    assert.ok(text(m.container).includes('v1') && text(m.container).includes('v2'), 'the fallback lists every original message')
    await click(query(m.container, '[data-lc-key="sys:7"] .lc-br-elem-row'))
    assert.ok(text(m.container).includes('old model'))
    await m.unmount()
  })

  test('renders a valid empty structured event without raw-row fallback', async () => {
    const systems = [node(10, [])]
    const epochs = new Map<number, HeaderEpochContent>([[10, { system: '', systemBlocks: [], tools: [] }]])
    const m = await mountPrompt({}, { systems, epochs })
    assert.equal(queryAll(m.container, '.lc-sys-document').length, 1)
    await click(queryAll(m.container, '.lc-gran-btn').find(button => text(button) === 'Raw')!)
    assert.ok(text(m.container).includes('Empty text'))
    await m.unmount()
  })

  test('keeps unchanged context lines around a character diff', async () => {
    const systems = [
      node(7, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }]),
      node(8, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }]),
    ]
    const epochs = new Map([[7, content('before\nold\nafter')], [8, content('before\nnew\nafter')]])
    const m = await mountPrompt({}, { systems, epochs })
    assert.equal(queryAll(m.container, '.lc-sys-same').length, 2)
    assert.ok(text(m.container).includes('before') && text(m.container).includes('after'), 'the unchanged context lines stay around the diff')
    const changed = query(m.container, '.lc-sys-changed')
    assert.ok(text(changed).includes('+1 −1'))
    assert.equal(changed.lastElementChild?.className, 'lc-sys-block-head')
    assert.equal(queryAll(changed, '.lc-sys-ring').length, 0)
    assert.deepEqual(queryAll(changed, '.lc-sys-sr-only').map(el => text(el)), ['unchanged: ', 'deleted: ', 'added: ', 'unchanged: '])
    await m.unmount()
  })

  test('renders inline markdown and copy exactly once per visible fused line in both formats', async () => {
    const systems = [
      node(7, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }]),
      node(8, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }]),
    ]
    const epochs = new Map([
      [7, content('Start with `subagent` now.\n\nSame')],
      [8, content('Start with `subagent` now. Limit 8.\n\nSame')],
    ])
    const m = await mountPrompt({}, { systems, epochs })
    const changed = query(m.container, '.lc-sys-changed')
    assert.ok(queryAll(changed, 'code').some(code => text(code) === 'subagent'))
    assert.equal(text(query(changed, 'ins')), ' Limit 8.')
    assert.equal(queryAll(changed, '.lc-sys-line').length, 4)
    let copied = ''
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockImplementation((value: string) => { copied = value; return Promise.resolve(true) }) },
    })
    await click(query(m.container, '.lc-rich-copy'))
    assert.equal(copied, 'Start with `subagent` now.\nStart with `subagent` now. Limit 8.\n\nSame')
    await click(queryAll(m.container, '.lc-gran-btn').find(button => text(button) === 'Raw')!)
    assert.equal(queryAll(changed, '.lc-sys-line').length, 4)
    assert.equal(queryAll(changed, 'code').length, 0)
    assert.ok(text(changed).includes('`subagent`'))
    assert.equal(queryAll(changed, '.lc-sys-line-sign').length, 4)
    await m.unmount()
  })

  test('renders changed headings lists and balanced inline markup without leaking raw html', async () => {
    const systems = [
      node(7, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }]),
      node(8, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }]),
    ]
    const epochs = new Map([
      [7, content('## Plan\n- old\nUse **bold** now\nUse **old** today')],
      [8, content('## Plan\n- new\nUse **bold** today\nUse **new** today')],
    ])
    const m = await mountPrompt({}, { systems, epochs })
    const changed = query(m.container, '.lc-sys-changed')
    assert.equal(queryAll(changed, 'h2').length, 1)
    assert.equal(queryAll(changed, 'ul').length, 2)
    assert.equal(queryAll(changed, 'li').length, 2)
    assert.ok(queryAll(changed, 'strong').some(strong => text(strong) === 'bold' && strong.parentElement?.className === 'lc-sys-line-text'))
    assert.equal(queryAll(changed, 'script').length, 0)
    await m.unmount()
  })

  test('handles paired headings standalone insertions uneven runs and unmatched inline markers', async () => {
    const section = (name: string, order: number, contentIndex: number): NonNullable<SystemPromptNode['sections']>[number] => ({ name, order, state: 'active', contentIndex })
    const systems = [
      node(7, [section('x', 1, 0), section('y', 2, 1), section('z', 3, 2), section('w', 4, 3), section('h', 5, 4), section('i', 6, 5), section('q', 7, 6), section('r', 8, 7), section('s', 9, 8), section('v', 10, 9), section('t', 11, 10), section('u', 12, 11), section('m', 13, 12)]),
      node(8, [section('x', 1, 0), section('y', 2, 1), section('z', 3, 2), section('w', 4, 3), section('h', 5, 4), section('i', 6, 5), section('q', 7, 6), section('r', 8, 7), section('s', 9, 8), section('v', 10, 9), section('t', 11, 10), section('u', 12, 11), section('m', 13, 12)]),
    ]
    const epochs = new Map([
      [7, content('## Old', '', 'old one\nold two', 'old one', '## Old', 'plain', 'Use `old` now', '- old', 'plain', '**', '', '- gone', '[old](https://old.example)')],
      [8, content('## New', 'inserted', 'new one', 'new one\nnew two', 'plain', '## New', 'Use `new` now', 'plain', '- new', 'x', '| N |\n| - |\n| x |', 'plain', 'plain')],
    ])
    const m = await mountPrompt({}, { systems, epochs })
    assert.equal(queryAll(m.container, '.lc-sys-changed').length, 13)
    assert.equal(text(queryAll(m.container, '.lc-sys-badge').at(-1)!), '13')
    assert.equal(queryAll(m.container, '.lc-sys-changed h2').length, 4)
    assert.equal(queryAll(m.container, '.lc-sys-changed ul').length, 3)
    assert.equal(queryAll(m.container, '.lc-sys-changed table').length, 1)
    assert.ok(['inserted', 'new two', 'Use `old` now', 'Use `new` now'].every(part => text(m.container).includes(part)), 'the paired headings keep their insertions and inline markers')
    let copied = ''
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockImplementation((value: string) => { copied = value; return Promise.resolve(true) }) },
    })
    await click(query(m.container, '.lc-rich-copy'))
    assert.ok(copied.includes('| N |\n| - |\n| x |') && copied.includes('- gone'), 'the copy keeps the table and the removed list row')
    assert.equal(queryAll(m.container, '.lc-sys-changed a').length, 1)
    await m.unmount()
  })

  test('preserves fenced code tables quotes and links as complete markdown structures', async () => {
    const systems = [
      node(7, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }]),
      node(8, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }]),
    ]
    const before = '```ts\nconst n = 1\n```\n\n| A |\n| - |\n| old |\n\n> old\n\n> stable\n\n[old](https://old.example)'
    const after = '```ts\nconst n = 2\n```\n\n| A |\n| - |\n| new |\n\n> new\n\n> stable\n\n[new](https://new.example)'
    const epochs = new Map([[7, content(before)], [8, content(after)]])
    const m = await mountPrompt({}, { systems, epochs })
    const changed = query(m.container, '.lc-sys-changed')
    assert.equal(queryAll(changed, 'pre').length, 2)
    assert.ok(text(changed).includes('const n = 1') && text(changed).includes('const n = 2'), 'both fenced code versions render')
    assert.equal(text(changed).includes('```ts'), false)
    assert.equal(queryAll(changed, 'table').length, 2)
    assert.equal(queryAll(changed, 'blockquote').length, 3)
    assert.equal(queryAll(changed, 'a').length, 2)
    let copied = ''
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockImplementation((value: string) => { copied = value; return Promise.resolve(true) }) },
    })
    await click(query(m.container, '.lc-rich-copy'))
    assert.equal(copied, '```ts\nconst n = 1\n```\n\n```ts\nconst n = 2\n```\n\n| A |\n| - |\n| old |\n\n| A |\n| - |\n| new |\n\n> old\n\n> new\n\n> stable\n\n[old](https://old.example)\n[new](https://new.example)')
    await click(queryAll(m.container, '.lc-gran-btn').find(button => text(button) === 'Raw')!)
    await click(query(m.container, '.lc-rich-copy'))
    assert.equal(copied, '```ts\nconst n = 1\nconst n = 2\n```\n\n| A |\n| - |\n| old |\n| new |\n\n> old\n> new\n\n> stable\n\n[old](https://old.example)\n[new](https://new.example)')
    await m.unmount()
  })

  test('shows a missing system body when the raw-row fallback has no system text', async () => {
    const m = await mountPrompt({ system: undefined, systemBlocks: undefined })
    await click(query(m.container, '[data-lc-key="sys:7"] .lc-br-elem-row'))
    assert.ok(text(m.container).includes('This request header carried no system prompt'))
    await m.unmount()
  })

  test('shows the supplied note when no current rows exist and removed content is not ready', async () => {
    const m = await mount(h('div', null, systemRowsElement({
      rows: [],
      currentSeq: null,
      removedSystems: [node(99, undefined)],
      contents: new Map(),
      note: 'Missing prompt',
      chip: null,
      elemRow: () => h('div'),
      keyOf: sys => String(sys.seq),
      stampOf: () => null,
      previewOf: () => '',
      bodyOf: () => null,
      t: kit.t,
    })))
    assert.ok(text(m.container).includes('Missing prompt'))
    await m.unmount()
  })

  test('renders an opaque removed system without a meaningless seq transition', async () => {
    const m = await mount(h('div', null, systemRowsElement({
      rows: [node(7, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }])],
      promptRows: [node(7, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }])],
      currentSeq: 7,
      removedSystems: [node(20, undefined)],
      delta: true,
      contents: new Map([[7, content('Current')], [20, { system: 'legacy prompt', tools: [] }]]),
      note: null,
      chip: null,
      elemRow: () => h('div'),
      keyOf: sys => String(sys.seq),
      stampOf: () => null,
      previewOf: () => '',
      bodyOf: () => null,
      t: kit.t,
    })))
    const head = query(m.container, '.lc-sys-removed .lc-sys-block-head')
    assert.ok(text(head).includes('#20'))
    assert.equal(text(head).includes('→'), false)
    assert.ok(text(m.container).includes('legacy prompt'))
    assert.equal(text(query(m.container, '.lc-sys-removed .lc-sys-badge')), '02')
    await m.unmount()
  })
  test('shows reset, complete and rebuild banners', async () => {
    const section = node(10, [{ name: 'exclusive', order: 1, state: 'active', contentIndex: 0 }])
    const epochs = new Map([[10, content('Only prompt')]])
    const reset = await mountPrompt({}, { systems: [{ ...section, reset: true, complete: true }], epochs })
    assert.ok(text(reset.container).includes('#10 · RESET + COMPLETE'))
    await click(queryAll(reset.container, '.lc-gran-btn').find(button => text(button) === 'Raw')!)
    assert.ok(text(reset.container).includes('Only prompt'))
    await reset.unmount()
    const rebuild = await mountPrompt({}, { systems: [{ ...section, reset: true, rebuilt: true }], epochs })
    assert.ok(text(rebuild.container).includes('#10 · REBUILD'))
    await rebuild.unmount()
  })

  test('renders empty raw text, opaque blocks and retired notices', async () => {
    const emptySystem = node(10, [{ name: 'empty', order: 1, state: 'active', contentIndex: 0 }])
    const empty = await mountPrompt({}, { systems: [emptySystem], epochs: new Map([[10, content('')]]) })
    await click(queryAll(empty.container, '.lc-gran-btn').find(button => text(button) === 'Raw')!)
    assert.ok(text(empty.container).includes('Empty text'))
    await empty.unmount()

    const systems = [
      node(10, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }]),
      node(11, undefined),
      node(12, [{ name: 'x', state: 'retired', noticeIndex: [0] }]),
      node(13, [{ name: 'never-seen', state: 'retired' }]),
    ]
    const epochs = new Map<number, HeaderEpochContent>([
      [10, content('old x')],
      [11, { system: 'opaque current', tools: [] }],
      [12, content('retired notice')],
      [13, content('')],
    ])
    const m = await mountPrompt({}, { systems, epochs, requestSeq: 11 })
    assert.ok(text(m.container).includes('System prompt · unsectioned'))
    assert.equal(text(m.container).includes('old x'), false)
    await click(queryAll(m.container, '.lc-br-mode-ctl .lc-gran-btn').find(button => text(button) === 'Delta')!)
    await until(() => text(m.container).includes('old x'), 'retired text is visible in delta')
    assert.ok(text(m.container).includes('retired notice') && text(m.container).includes('never-seen'), 'both retirement notices render in delta')
    let copied = ''
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockImplementation((value: string) => { copied = value; return Promise.resolve(true) }) },
    })
    await click(query(m.container, '.lc-rich-copy'))
    assert.ok(copied.includes('old x'))
    const search = query<HTMLInputElement>(m.container, '.lc-sys-document input')
    await typeText(search, 'not-present')
    assert.ok(text(m.container).includes('No matching sections'))
    await m.unmount()
  })

  test('shows an empty delta when a new system event leaves text unchanged', async () => {
    const systems = [
      node(10, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }]),
      node(20, [{ name: 'x', order: 1, state: 'active', contentIndex: 0 }]),
    ]
    const epochs = new Map([[10, content('same')], [20, content('same')]])
    const m = await mountPrompt({}, { systems, epochs, requestSeq: 15 })
    await click(queryAll(m.container, '.lc-br-mode-ctl .lc-gran-btn').find(button => text(button) === 'Delta')!)
    await until(() => text(m.container).includes('No new or changed sections in this step'), 'empty delta is shown')
    await m.unmount()
  })

  test('navigates search matches with buttons and keyboard', async () => {
    const m = await mountPrompt()
    const search = query<HTMLInputElement>(m.container, '.lc-sys-document input')
    await typeText(search, 'model')
    const count = query(m.container, '.lc-sys-find-nav .lc-find-count')
    assert.equal(queryAll(m.container, '.lc-searchbox-tools .lc-sys-find-nav').length, 1)
    assert.equal(queryAll(m.container, '.lc-br-toolctl > .lc-rich-copy').length, 1)
    assert.equal(queryAll(m.container, '.lc-gran > .lc-rich-copy').length, 0)
    await until(() => text(count) === '1/2', 'first match is active')
    await click(query(m.container, 'button[aria-label="Next Match"]'))
    assert.equal(text(count), '2/2')
    await click(query(m.container, 'button[aria-label="Previous Match"]'))
    assert.equal(text(count), '1/2')
    await keydown('Enter', search)
    assert.equal(text(count), '2/2')
    await act(async () => {
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }))
    })
    assert.equal(text(count), '1/2')
    await keydown('a', search)
    assert.equal(text(count), '1/2')
    await typeText(search, 'not-present')
    assert.equal(text(count), '0/0')
    assert.equal(query<HTMLButtonElement>(m.container, 'button[aria-label="Next Match"]').disabled, true)
    await keydown('Enter', search)
    assert.equal(text(count), '0/0')
    await m.unmount()
  })

  test('search matches prompt text only, never block names or header metadata', async () => {
    const m = await mountPrompt()
    const search = query<HTMLInputElement>(m.container, '.lc-sys-document input')
    await typeText(search, 'identity')
    assert.ok(text(m.container).includes('No matching sections'), 'a name-only query keeps no blocks')
    assert.equal(queryAll(m.container, '[data-search]').length, 0)
    await typeText(search, 'Harness')
    await until(() => queryAll(m.container, 'mark.lc-find-mark').length > 0, 'body match is highlighted')
    const marks = queryAll(m.container, 'mark.lc-find-mark')
    assert.equal(marks.length, 1, 'the block name chip is not marked')
    assert.equal(text(marks[0]), 'Harness')
    assert.equal(text(query(m.container, '.lc-sys-find-nav .lc-find-count')), '1/1')
    await typeText(search, 'old')
    assert.equal(queryAll(m.container, '[data-search]').length, 1, 'old diff text keeps its block visible')
    await m.unmount()
  })

  test('caps search navigation at the shared match limit', async () => {
    const systems = [node(10, undefined)]
    const epochs = new Map<number, HeaderEpochContent>([[10, { system: 'model '.repeat(501), tools: [] }]])
    const m = await mountPrompt({}, { systems, epochs })
    await typeText(query<HTMLInputElement>(m.container, '.lc-sys-document input'), 'model')
    const count = query(m.container, '.lc-sys-find-nav .lc-find-count')
    await until(() => text(count) === '1/500+', 'match cap is visible')
    await m.unmount()
  })

  test('handles clipboard failure, repeated copies and timer cleanup', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn()
      .mockRejectedValueOnce(new Error('denied'))
      .mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const m = await mountPrompt()
    const copy = query(m.container, '.lc-sys-document .lc-rich-copy')
    await click(copy)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    assert.equal(copy.getAttribute('aria-label'), 'Copy failed')
    assert.ok(queryAll(m.container, '[role="status"]').some(el => text(el) === 'Copy failed'))
    await click(copy)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    assert.equal(copy.getAttribute('aria-label'), 'Copied')
    await click(copy)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    await act(async () => { await vi.advanceTimersByTimeAsync(1200) })
    assert.equal(copy.getAttribute('aria-label'), 'Copy current view')
    await m.unmount()
  })
})

afterEach(() => {
  vi.useRealTimers()
})
