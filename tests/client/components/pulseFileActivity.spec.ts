// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h } from 'react'
import { describe, test } from 'vitest'
import { PulseFileActivity, type PulseFileActivityProps, type PulseFileScopeOption } from '../../../src/client/components/pulseFileActivity'
import { totalsOf, type FileActivity, type FileEntry, type FileOp } from '../../../src/client/fileActivity'
import { DICTS } from '../../../src/client/i18n'
import type { LocaleService } from '../../../src/client/services'
import { createContextSettings } from '../../../src/client/settings'
import { makeViewKit, type ViewKit } from '../../../src/client/viewkit'
import {
  assertElementAttribute,
  assertElementCount,
  assertElementExists,
  assertElementMissing,
  assertElementText,
  assertElementTexts,
  assertTextIncludesAll,
  click,
  keydown,
  makeTranslate,
  mount,
  query,
  queryAll,
  text,
  typeText,
} from '../helpers/kit'

function kitOf(active: 'en' | 'zh'): ViewKit {
  return makeViewKit(makeTranslate(active, DICTS))
}

const kit = kitOf('en')
const zhKit = kitOf('zh')
const T0 = 1700000000000

const AGENTS: readonly PulseFileScopeOption[] = [
  { id: 'lead', name: 'Lead', hue: '#112233' },
  { id: 'alice', name: 'Alice' },
  { id: 'bob', name: 'Bob', hue: '#abcdef' },
]

const MANY_AGENTS: readonly PulseFileScopeOption[] = Array.from({ length: 6 }, (_, index) => ({ id: `agent-${index}`, name: `Agent ${index}`, ...(index === 0 ? { hue: '#334455' } : {}) }))

function fileOp(seq: number, kind: FileOp['kind'], tool: string, over: Partial<FileOp> = {}): FileOp {
  return { seq, kind, tool, time: T0 + seq, err: false, added: 0, removed: 0, path: '', ...over }
}

function entry(path: string, over: Partial<FileEntry> = {}): FileEntry {
  return { path, form: 'text', reads: 0, writes: 0, searches: 0, added: 0, removed: 0, ops: [], ...over }
}

function activityWith(entries: FileEntry[] = []): FileActivity {
  return { entries, totals: totalsOf(entries) }
}

function richActivity(): FileActivity {
  return activityWith([
    entry('/repo/src/a.ts', { reads: 2, writes: 1, added: 2, removed: 3, ops: [fileOp(5, 'read', 'read'), fileOp(4, 'write', 'edit', { added: 2, removed: 3 }), fileOp(3, 'read', 'read')] }),
    entry('notes.md', { writes: 1, added: 4, ops: [fileOp(2, 'write', 'write', { added: 4 })] }),
  ])
}

function propsOf(over: Partial<PulseFileActivityProps> = {}): PulseFileActivityProps {
  return { activity: richActivity(), agents: AGENTS, selectedAgents: null, onSelectedAgentsChange: () => {}, t: kit.t, ...over }
}

function render(over: Partial<PulseFileActivityProps> = {}): ReturnType<typeof h> {
  return h(PulseFileActivity, propsOf(over))
}

async function mountActivity(over: Partial<PulseFileActivityProps> = {}) {
  return mount(render(over))
}

const triggerOf = (): HTMLButtonElement => query<HTMLButtonElement>(document.body, '.lc-pf-trigger')
const panelOf = (): HTMLElement => query(document.body, '.lc-pf-pop')
const boxesOf = (): HTMLInputElement[] => queryAll<HTMLInputElement>(document.body, '.lc-pf-check')
const actsOf = (): HTMLButtonElement[] => queryAll<HTMLButtonElement>(document.body, '.lc-pf-act')

describe('PulseFileActivity', () => {
  test('renders the fleet heading, file metadata and rows with the agent picker closed by default', async () => {
    const m = await mountActivity({ workspace: '/repo' })
    assertElementCount(m.container, '.lc-card.lc-fa-card', 1)
    assertElementExists(query(m.container, '.lc-card-title-text'), 'svg')
    assert.equal(text(query(m.container, '.lc-card-title-text')), 'Fleet File Activity')
    assertTextIncludesAll(text(query(m.container, '.lc-fa-meta')), ['2 files', '+6', '−3'])
    assertElementCount(m.container, '.lc-fa-row', 2)
    assertElementCount(m.container, '.lc-fa-chips .lc-gran-btn', 5)
    const row = query(m.container, '.lc-fa-row[title="/repo/src/a.ts"]')
    assert.equal(query(row, '.lc-fa-path em').textContent, './src/')
    assert.equal(query(row, '.lc-fa-path b').textContent, 'a.ts')
    assertElementText(m.container, '.lc-pf-trigger', 'All agents')
    assertElementAttribute(m.container, '.lc-pf-trigger', 'aria-haspopup', 'dialog')
    assertElementAttribute(m.container, '.lc-pf-trigger', 'aria-expanded', 'false')
    assertElementAttribute(m.container, '.lc-pf-trigger', 'aria-controls', null)
    assertElementCount(document.body, '.lc-pf-pop', 0)
    assertElementCount(document.body, '.lc-pf-check', 0)
    assertElementCount(document.body, '.lc-pf-opt', 0)
    assert.ok(!text(document.body).includes('Alice'))
    assert.ok(!text(document.body).includes('Bob'))
    await m.unmount()
  })

  test('names the agent behind each operation and summarizes involved agents per file', async () => {
    const m = await mountActivity({
      activity: activityWith([entry('/repo/a.ts', { reads: 2, ops: [fileOp(2, 'read', 'read', { agent: 'alice' }), fileOp(1, 'read', 'read', { agent: 'lead' })] })]),
      workspace: '/repo',
    })
    const row = query(m.container, '.lc-fa-row[title="/repo/a.ts"]')
    assert.equal(query(row, '.lc-fa-agents').getAttribute('aria-label'), 'Agents: Alice, Lead')
    assert.deepEqual(
      queryAll(row, '.lc-fa-agents .lc-fa-agent-name').map(node => node.textContent),
      ['Alice', 'Lead'],
    )
    await click(row)
    assert.deepEqual(
      queryAll(m.container, '.lc-fa-op-agent .lc-fa-agent-name').map(node => node.textContent),
      ['Alice', 'Lead'],
    )
    await m.unmount()
  })

  test('re-renders the reused file card through the shared locale subscription', async () => {
    let active: 'en' | 'zh' = 'en'
    let notify: (() => void) | null = null
    const locale = {
      subscribe: (listener: () => void) => {
        notify = listener
        return () => {
          notify = null
        }
      },
      getLocale: () => ({ active }),
    } as unknown as LocaleService
    const t = (key: string, params?: Record<string, string | number>) => makeTranslate(active)(key, params)
    const m = await mount(h(PulseFileActivity, propsOf({ t, locale })))
    assert.equal(text(query(m.container, '.lc-card-title-text')), 'Fleet File Activity')
    active = 'zh'
    await act(async () => {
      notify?.()
    })
    assert.equal(text(query(m.container, '.lc-card-title-text')), '编队文件活动')
    await m.unmount()
  })

  test('opens the picker and reports explicit combinations, select all and clear', async () => {
    const changes: (string[] | null)[] = []
    const onSelectedAgentsChange = (ids: string[] | null): void => {
      changes.push(ids)
    }
    const m = await mountActivity({ onSelectedAgentsChange })
    await click(triggerOf())
    assertElementAttribute(m.container, '.lc-pf-trigger', 'aria-expanded', 'true')
    const panel = panelOf()
    assert.equal(panel.getAttribute('role'), 'dialog')
    assert.equal(panel.getAttribute('aria-label'), 'Choose agents')
    assert.equal(triggerOf().getAttribute('aria-controls'), panel.id)
    assertElementText(panel, '.lc-pf-pop-title', 'Agents')
    assertElementTexts(panel, '.lc-pf-opt-name', ['Lead', 'Alice', 'Bob'])
    assert.deepEqual(
      boxesOf().map(box => box.checked),
      [true, true, true],
    )
    assertElementCount(panel, '.lc-pf-hue', 2)
    assertElementCount(panel, '.lc-pf-opt-on', 3)
    assertElementCount(panel, '.lc-pf-search', 0)
    assert.equal(document.activeElement, boxesOf()[0])
    assertElementTexts(panel, '.lc-pf-act', ['Select all', 'Clear'])
    assert.equal(actsOf()[0].disabled, true)
    assert.equal(actsOf()[1].disabled, false)

    await click(boxesOf()[0])
    assert.deepEqual(changes, [['alice', 'bob']])
    await m.update(render({ selectedAgents: ['alice', 'bob'], onSelectedAgentsChange }))
    assert.deepEqual(
      boxesOf().map(box => box.checked),
      [false, true, true],
    )
    assert.equal(text(triggerOf()), '2 agents')
    assert.equal(actsOf()[0].disabled, false)
    await click(boxesOf()[0])
    assert.deepEqual(changes[1], null)

    await m.update(render({ selectedAgents: ['alice'], onSelectedAgentsChange }))
    assert.equal(text(triggerOf()), 'Alice')
    await click(actsOf()[0])
    assert.deepEqual(changes[2], null)
    await click(actsOf()[1])
    assert.deepEqual(changes[3], [])

    await m.update(render({ selectedAgents: [], onSelectedAgentsChange }))
    assert.equal(text(triggerOf()), 'No agents')
    assert.deepEqual(
      boxesOf().map(box => box.checked),
      [false, false, false],
    )
    assert.equal(actsOf()[1].disabled, true)
    await click(actsOf()[0])
    assert.deepEqual(changes[4], null)

    await m.update(render({ selectedAgents: ['ghost'], onSelectedAgentsChange }))
    assert.equal(text(triggerOf()), 'ghost')
    await m.update(render({ selectedAgents: ['lead', 'alice', 'bob'], onSelectedAgentsChange }))
    assert.equal(text(triggerOf()), '3 agents')
    await click(boxesOf()[1])
    assert.deepEqual(changes[5], ['lead', 'bob'])
    await m.update(render({ selectedAgents: [], onSelectedAgentsChange }))
    await click(boxesOf()[0])
    assert.deepEqual(changes[6], ['lead'])
    await m.unmount()
  })

  test('searches long agent lists, clears with Escape, closes on Escape and outside pointer and restores focus', async () => {
    const m = await mountActivity({ agents: MANY_AGENTS })
    await click(triggerOf())
    assertElementCount(document.body, '.lc-pf-opt', 6)
    const search = query<HTMLInputElement>(document.body, '.lc-pf-search')
    assert.equal(document.activeElement, search)
    await typeText(search, 'agent 3')
    assertElementTexts(document.body, '.lc-pf-opt-name', ['Agent 3'])
    await typeText(search, 'zzz')
    assertElementCount(document.body, '.lc-pf-opt', 0)
    assertElementText(document.body, '.lc-pf-empty', 'No agents match this search')
    await keydown('Escape', search)
    assert.equal(search.value, '')
    assertElementExists(document.body, '.lc-pf-pop')
    assertElementCount(document.body, '.lc-pf-opt', 6)
    await keydown('Escape', search)
    assertElementMissing(document.body, '.lc-pf-pop')
    assert.equal(document.activeElement, triggerOf())

    await click(triggerOf())
    await typeText(query<HTMLInputElement>(document.body, '.lc-pf-search'), 'Agent 5')
    assertElementCount(document.body, '.lc-pf-opt', 1)
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    })
    assertElementMissing(document.body, '.lc-pf-pop')
    await click(triggerOf())
    assert.equal(query<HTMLInputElement>(document.body, '.lc-pf-search').value, '')
    await click(triggerOf())
    assertElementMissing(document.body, '.lc-pf-pop')

    await m.update(render({ agents: [] }))
    await click(triggerOf())
    const panel = panelOf()
    assert.equal(document.activeElement, panel)
    assertElementText(panel, '.lc-pf-empty', 'No agents available')
    assertElementCount(panel, '.lc-pf-search', 0)
    await click(triggerOf())
    assertElementMissing(document.body, '.lc-pf-pop')
    await m.unmount()
  })

  test('a parent-controlled scope replaces the picker with a clearable filtered pill and hue dot', async () => {
    const cleared: number[] = []
    const m = await mountActivity()
    await click(triggerOf())
    assertElementCount(document.body, '.lc-pf-check', 3)
    await m.update(
      render({
        externalScope: {
          label: 'Task 3',
          agentIds: ['bob'],
          onClear: () => {
            cleared.push(1)
          },
        },
      }),
    )
    assertElementMissing(document.body, '.lc-pf-pop')
    assertElementMissing(m.container, '.lc-pf-trigger')
    assertElementCount(document.body, '.lc-pf-check', 0)
    const filtered = query(m.container, '.lc-pf-external')
    assertTextIncludesAll(text(filtered), ['Filtered', 'Task 3'])
    assert.equal(filtered.style.getPropertyValue('--lc-pf-hue'), '#abcdef')
    assert.ok(!text(m.container).includes('Alice'))
    const clear = query<HTMLButtonElement>(m.container, '.lc-pf-external-clear')
    assert.equal(clear.getAttribute('aria-label'), 'Clear scope filter')
    await click(clear)
    assert.equal(cleared.length, 1)

    await m.update(render({ externalScope: { label: 'Task 9', hue: '#00ff00', agentIds: ['lead', 'bob'] } }))
    const explicitHue = query(m.container, '.lc-pf-external')
    assert.equal(explicitHue.style.getPropertyValue('--lc-pf-hue'), '#00ff00')
    assertElementMissing(m.container, '.lc-pf-external-clear')
    assert.ok(explicitHue.className.includes('lc-pf-external-static'))
    await m.update(render({ externalScope: { label: 'No color pair', agentIds: ['lead', 'bob'] } }))
    assert.equal(query(m.container, '.lc-pf-external').style.getPropertyValue('--lc-pf-hue'), '')
    await m.update(render({ externalScope: { label: 'Ghost', agentIds: ['ghost'] } }))
    assert.equal(query(m.container, '.lc-pf-external').style.getPropertyValue('--lc-pf-hue'), '')
    await m.update(render({ externalScope: { label: 'Bare' } }))
    assert.equal(query(m.container, '.lc-pf-external').style.getPropertyValue('--lc-pf-hue'), '')

    await m.update(render({ externalScope: null }))
    assertElementExists(m.container, '.lc-pf-trigger')
    assertElementMissing(m.container, '.lc-pf-external')
    assertElementMissing(document.body, '.lc-pf-pop')
    assertElementCount(document.body, '.lc-pf-check', 0)
    await m.unmount()
  })

  test('shows loading progress while keeping loaded rows usable and loading skeleton when empty', async () => {
    const m = await mountActivity({ loading: true, loaded: 2, total: 4 })
    assertElementCount(m.container, '.lc-fa-row', 2)
    assertElementCount(m.container, '.lc-loading-lane', 0)
    assertTextIncludesAll(text(query(m.container, '.lc-pf-status')), ['Agents 2/4', 'Loading agent activity…'])
    await m.update(render({ activity: activityWith([]), loading: true, total: 3 }))
    assertElementExists(m.container, '.lc-loading-lane')
    assertTextIncludesAll(text(query(m.container, '.lc-pf-status')), ['Agents 0/3', 'Loading agent activity…'])
    await m.update(render({ activity: activityWith([]), loading: true }))
    assertElementExists(m.container, '.lc-loading-lane')
    assertElementText(m.container, '.lc-pf-status', 'Loading agent activity…')
    await m.unmount()
  })

  test('reports failed agent logs with retry while retaining available rows', async () => {
    let retries = 0
    const onRetry = (): void => {
      retries += 1
    }
    const m = await mountActivity({ failed: 2, onRetry })
    assertElementCount(m.container, '.lc-fa-row', 2)
    const failure = query(m.container, '.lc-pf-failed')
    assertTextIncludesAll(text(failure), ['2 failed'])
    assert.equal(failure.getAttribute('title'), 'Some agent logs failed to load; file activity may be incomplete')
    await click(query(m.container, '.lc-pf-retry'))
    assert.equal(retries, 1)

    await m.update(render({ activity: activityWith([]), failed: 2, onRetry }))
    assertElementExists(m.container, '.lc-lane .lc-br-retry')
    assertTextIncludesAll(text(m.container), ['History failed to load — click to retry', '2 failed'])
    await click(query(m.container, '.lc-lane .lc-br-retry'))
    assert.equal(retries, 2)

    await m.update(render({ failed: 1, loaded: 1, total: 2 }))
    assertElementCount(m.container, '.lc-fa-row', 2)
    assertTextIncludesAll(text(m.container), ['Agents 1/2', '1 failed'])
    assertElementCount(m.container, '.lc-pf-retry', 0)

    await m.update(render({ activity: activityWith([]), state: 'failed', onRetry }))
    assertElementExists(m.container, '.lc-lane .lc-br-retry')
    assertElementMissing(m.container, '.lc-pf-status')
    await m.unmount()
  })

  test('keeps an empty fleet view distinct from an explicit no-agent selection and renders no status when idle', async () => {
    const m = await mountActivity({ activity: activityWith([]) })
    assert.ok(text(m.container).includes('No file reads, writes, or searches in this range'))
    assertElementExists(m.container, '.lc-fa-ctl')
    assertElementExists(m.container, '.lc-pf-trigger')
    await m.update(render({ activity: activityWith([]), selectedAgents: [] }))
    assertElementText(m.container, '.lc-lane', 'No agents selected')
    assertElementText(m.container, '.lc-pf-trigger', 'No agents')
    await m.update(render({ loaded: 0, total: 0, failed: 0 }))
    assertElementMissing(m.container, '.lc-pf-status')
    await m.unmount()
  })

  test('passes workspace and system open through to FileCard', async () => {
    const opened: string[] = []
    const m = await mountActivity({
      workspace: '/repo',
      onOpen: path => {
        opened.push(path)
      },
    })
    const row = query(m.container, '.lc-fa-row[title="/repo/src/a.ts"]')
    assert.equal(query(row, '.lc-fa-path em').textContent, './src/')
    const file = query<HTMLButtonElement>(row, '.lc-fa-file')
    assert.equal(file.getAttribute('title'), 'Open on your system')
    await click(file)
    assert.deepEqual(opened, ['/repo/src/a.ts'])
    assertElementCount(row, '.lc-fa-ops', 0)
    await m.unmount()
  })

  test('honors the supplied default file sort and falls back to the shared defaults', async () => {
    const sortable = activityWith([
      entry('/repo/src/b.ts', { reads: 1, added: 10, ops: [fileOp(2, 'write', 'edit', { added: 10 })] }),
      entry('/repo/src/a.ts', { reads: 1, ops: [fileOp(1, 'read', 'read')] }),
    ])
    const custom = createContextSettings()
    custom.set('defaultFileSort', 'name')
    const withSettings = await mountActivity({ activity: sortable, workspace: '/repo', settings: custom })
    assert.deepEqual(
      queryAll(withSettings.container, '.lc-fa-row').map(row => row.title),
      ['/repo/src/a.ts', '/repo/src/b.ts'],
    )
    await withSettings.unmount()
    const withDefaults = await mountActivity({ activity: sortable, workspace: '/repo' })
    assert.deepEqual(
      queryAll(withDefaults.container, '.lc-fa-row').map(row => row.title),
      ['/repo/src/b.ts', '/repo/src/a.ts'],
    )
    await withDefaults.unmount()
  })

  test('renders the fleet heading, scope controls, status and no-agent empty state in Chinese', async () => {
    const m = await mountActivity({ t: zhKit.t })
    assert.equal(text(query(m.container, '.lc-card-title-text')), '编队文件活动')
    assert.equal(text(triggerOf()), '全部 Agent')
    await click(triggerOf())
    const panel = panelOf()
    assert.equal(panel.getAttribute('aria-label'), '选择 Agent')
    assertElementText(panel, '.lc-pf-pop-title', 'Agent')
    assertElementTexts(panel, '.lc-pf-act', ['全选', '清除'])
    await m.update(render({ t: zhKit.t, selectedAgents: ['alice', 'bob'] }))
    assert.equal(text(triggerOf()), '2 个 Agent')
    await m.update(render({ t: zhKit.t, activity: activityWith([]), selectedAgents: [] }))
    assert.equal(text(triggerOf()), '未选择 Agent')
    assertElementText(m.container, '.lc-lane', '未选择 Agent')
    await m.update(render({ t: zhKit.t, externalScope: { label: '任务 3', agentIds: ['bob'], onClear: () => {} } }))
    assertTextIncludesAll(text(query(m.container, '.lc-pf-external')), ['已筛选', '任务 3'])
    assert.equal(query(m.container, '.lc-pf-external-clear').getAttribute('aria-label'), '清除范围筛选')
    await m.update(render({ t: zhKit.t, loading: true, loaded: 1, total: 2, failed: 1, onRetry: () => {} }))
    assertTextIncludesAll(text(query(m.container, '.lc-pf-status')), ['Agent 1/2', '正在加载 Agent 文件活动…', '1 个加载失败', '重试'])
    assert.equal(query(m.container, '.lc-pf-failed').getAttribute('title'), '部分 Agent 日志加载失败，文件活动可能不完整')
    await m.unmount()
  })
})
