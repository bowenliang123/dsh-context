// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {afterEach, beforeEach, describe, test, vi} from 'vitest'
import {disposeRetention} from '../../src/client/retention'
import {cancelSessionContextViewSchedule, openSessionInContextTab} from '../../src/client/viewFocus'
import {TestClientCtx, asClientCtx} from './helpers/harness'

const STORAGE_KEY = 'dsh.sessions.current'

interface PanelFixture {
  panel: HTMLDivElement
  list: HTMLDivElement
  body: HTMLDivElement
  tabs: Map<string, HTMLButtonElement>
  clicks: Record<string, number>
}

function setSelected(id: string | undefined): void {
  if (id === undefined) localStorage.removeItem(STORAGE_KEY)
  else localStorage.setItem(STORAGE_KEY, JSON.stringify({sessionId: id, subagentAddress: id === 'child-1' ? `addr-${id}` : undefined}))
}

function makeBodyElement(sessionId: string): HTMLDivElement {
  const body = document.createElement('div')
  body.setAttribute('data-conversation-content', '')
  body.setAttribute('data-conversation-session', sessionId)
  return body
}

function makeMainPanel(sessionId: string, labels: string[] = ['对话', '编队', '上下文'], selected = '对话', variant?: string, withPhase = true): PanelFixture {
  const panel = document.createElement('div')
  if (withPhase) panel.setAttribute('data-phase', 'active')
  const header = document.createElement('div')
  const list = document.createElement('div')
  list.setAttribute('data-conversation-tabs', '')
  const body = makeBodyElement(sessionId)
  if (variant !== undefined) body.setAttribute('data-conversation-variant', variant)
  header.appendChild(list)
  const fixture: PanelFixture = {panel, list, body, tabs: new Map(), clicks: {}}
  for (const label of labels) {
    const tab = document.createElement('button')
    tab.type = 'button'
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-selected', label === selected ? 'true' : 'false')
    tab.textContent = ` ${label} `
    tab.addEventListener('click', () => {
      for (const [name, btn] of fixture.tabs) btn.setAttribute('aria-selected', name === label ? 'true' : 'false')
      fixture.clicks[label] = (fixture.clicks[label] ?? 0) + 1
    })
    fixture.tabs.set(label, tab)
    fixture.clicks[label] = 0
    list.appendChild(tab)
  }
  panel.appendChild(header)
  const inner = document.createElement('div')
  inner.appendChild(body)
  panel.appendChild(inner)
  document.body.appendChild(panel)
  return fixture
}

function makeCtx(opened: string[], navTargets: string[]): ReturnType<typeof asClientCtx> {
  const raw = new TestClientCtx({
    services: {
      sidebarRight: {
        openTab: (kind: string) => {
          opened.push(kind)
        },
      },
      uiWorkspace: {
        openSession: (id: string) => {
          navTargets.push(id)
        },
      },
    },
  })
  return asClientCtx(raw)
}

describe('openSessionInContextTab', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    document.body.innerHTML = ''
  })

  afterEach(() => {
    cancelSessionContextViewSchedule()
    vi.useRealTimers()
    vi.restoreAllMocks()
    localStorage.clear()
    document.body.innerHTML = ''
  })

  test('runs first tick asynchronously and skips foreign, embedded, sidebar and panel-less bodies while skipping hidden tablists in the matched panel', () => {
    setSelected('child-1')
    const opened: string[] = []
    const navTargets: string[] = []
    const ctx = makeCtx(opened, navTargets)

    makeMainPanel('other-session')
    const embeddedPlain = document.createElement('div')
    const embeddedBody = makeBodyElement('child-1')
    embeddedBody.setAttribute('data-conversation-variant', 'embedded')
    embeddedPlain.appendChild(embeddedBody)
    document.body.appendChild(embeddedPlain)

    const aside = document.createElement('aside')
    const asideBody = makeBodyElement('child-1')
    aside.appendChild(asideBody)
    document.body.appendChild(aside)

    const orphanBody = makeBodyElement('child-1')
    document.body.appendChild(orphanBody)

    const rootPanel = document.createElement('div')
    rootPanel.setAttribute('data-phase', 'active')
    const hiddenList = document.createElement('div')
    hiddenList.setAttribute('data-conversation-tabs', '')
    hiddenList.setAttribute('hidden', '')
    const hiddenBtn = document.createElement('button')
    hiddenBtn.setAttribute('role', 'tab')
    hiddenBtn.textContent = '上下文'
    let hiddenClicks = 0
    hiddenBtn.addEventListener('click', () => {
      hiddenClicks++
    })
    hiddenList.appendChild(hiddenBtn)
    rootPanel.appendChild(hiddenList)

    const realList = document.createElement('div')
    realList.setAttribute('data-conversation-tabs', '')
    const realPanel = makeMainPanel('child-1', ['对话', '编队', '上下文'], '对话')
    realPanel.panel.remove()
    realList.append(...Array.from(realPanel.list.querySelectorAll('button')))
    rootPanel.appendChild(realList)
    const inner = document.createElement('div')
    inner.appendChild(realPanel.body)
    rootPanel.appendChild(inner)
    document.body.appendChild(rootPanel)

    realList.querySelectorAll('button').forEach((btn, idx) => {
      const label = ['对话', '编队', '上下文'][idx]
      btn.addEventListener('click', () => {
        realList.querySelectorAll('button').forEach(b => {
          b.setAttribute('aria-selected', 'false')
        })
        btn.setAttribute('aria-selected', 'true')
        realClicks[label] = (realClicks[label] ?? 0) + 1
      })
    })
    const realClicks: Record<string, number> = {对话: 0, 编队: 0, 上下文: 0}

    openSessionInContextTab(ctx, 'child-1', '上下文')
    assert.deepEqual(navTargets, ['child-1'])
    assert.equal(realClicks['上下文'], 0, 'nothing clicked synchronously inside the click event')
    assert.equal(vi.getTimerCount(), 1)
    vi.advanceTimersByTime(0)
    assert.equal(realClicks['上下文'], 1)
    assert.equal(realList.querySelectorAll('button')[2].getAttribute('aria-selected'), 'true')
    assert.equal(hiddenClicks, 0)
    const storedView = JSON.parse(localStorage.getItem('dsh.conversation.child-1') ?? '{}') as {view?: unknown}
    assert.equal(storedView.view, 'context')
    assert.deepEqual(opened, [])
    vi.advanceTimersByTime(10_000)
    assert.equal(realClicks['上下文'], 1)
  })

  test('returns null list when bodies have no panel or only hidden/sidebar tablists, and handles no tab aria-selected', () => {
    setSelected('child-1')
    const ctx = makeCtx([], [])
    const noListBody = makeBodyElement('child-1')
    const noPhaseWrap = document.createElement('div')
    noPhaseWrap.appendChild(noListBody)
    document.body.appendChild(noPhaseWrap)

    const noSelPanel = document.createElement('div')
    noSelPanel.setAttribute('data-phase', 'active')
    const noSelList = document.createElement('div')
    noSelList.setAttribute('data-conversation-tabs', '')
    const unselBtn = document.createElement('button')
    unselBtn.setAttribute('role', 'tab')
    unselBtn.setAttribute('aria-selected', 'false')
    unselBtn.textContent = '上下文'
    let unselClicks = 0
    unselBtn.addEventListener('click', () => {
      unselClicks++
      unselBtn.setAttribute('aria-selected', 'true')
    })
    noSelList.appendChild(unselBtn)
    noSelPanel.appendChild(noSelList)
    const noSelBody = makeBodyElement('other-child')
    noSelPanel.appendChild(noSelBody)
    document.body.appendChild(noSelPanel)

    openSessionInContextTab(ctx, 'child-1', '上下文')
    vi.advanceTimersByTime(0)
    assert.equal(unselClicks, 0, 'child-1 has no committed main body yet')

    setSelected('other-child')
    openSessionInContextTab(ctx, 'other-child', '上下文')
    vi.advanceTimersByTime(0)
    assert.equal(unselClicks, 1, 'selectedTabText returned undefined and tab got clicked')
  })

  test('already-selected Context tab returns without re-clicking', () => {
    setSelected('child-1')
    const ctx = makeCtx([], [])
    const panel = makeMainPanel('child-1', ['上下文'], '上下文')
    openSessionInContextTab(ctx, 'child-1', '上下文')
    vi.advanceTimersByTime(0)
    assert.equal(panel.clicks['上下文'], 0)
    assert.equal(vi.getTimerCount(), 0)
  })

  test('waits while on initialId before target exists and clicks once after commit', () => {
    setSelected('root-1')
    const ctx = makeCtx([], [])
    makeMainPanel('root-1')
    openSessionInContextTab(ctx, 'child-1', '上下文')
    vi.advanceTimersByTime(0)
    assert.equal(vi.getTimerCount(), 1)
    const child = makeMainPanel('child-1', ['对话', '上下文'], '对话')
    setSelected('child-1')
    vi.advanceTimersByTime(50)
    assert.equal(child.clicks['上下文'], 1)
    assert.equal(vi.getTimerCount(), 0)
  })

  test('handles selectedTabText undefined then baseline repeat tick before dynamic Context tab appears', () => {
    setSelected('child-1')
    const ctx = makeCtx([], [])
    const panel = makeMainPanel('child-1', ['对话', '编队'], '对话')
    for (const tab of panel.tabs.values()) tab.setAttribute('aria-selected', 'false')
    openSessionInContextTab(ctx, 'child-1', '上下文')
    vi.advanceTimersByTime(0)
    assert.equal(vi.getTimerCount(), 1)
    panel.tabs.get('对话')!.setAttribute('aria-selected', 'true')
    vi.advanceTimersByTime(50)
    assert.equal(vi.getTimerCount(), 1, 'unchanged baseline selection keeps waiting')
    const ctxTab = document.createElement('button')
    ctxTab.setAttribute('role', 'tab')
    ctxTab.setAttribute('aria-selected', 'false')
    ctxTab.textContent = '上下文'
    let dynClicks = 0
    ctxTab.addEventListener('click', () => {
      dynClicks++
      ctxTab.setAttribute('aria-selected', 'true')
    })
    panel.list.appendChild(ctxTab)
    vi.advanceTimersByTime(50)
    assert.equal(dynClicks, 1)
    assert.equal(ctxTab.getAttribute('aria-selected'), 'true')
    assert.equal(vi.getTimerCount(), 0)
  })

  test('aborts without clicking when selected tab changes while waiting (manual user switch)', () => {
    setSelected('child-1')
    const ctx = makeCtx([], [])
    const panel = makeMainPanel('child-1', ['对话', '编队'], '对话')
    openSessionInContextTab(ctx, 'child-1', '上下文')
    vi.advanceTimersByTime(0)
    assert.equal(vi.getTimerCount(), 1)
    panel.tabs.get('编队')!.click()
    vi.advanceTimersByTime(50)
    assert.equal(vi.getTimerCount(), 0)
    assert.equal(panel.clicks['上下文'] ?? 0, 0)
    vi.advanceTimersByTime(10_000)
    assert.equal(panel.clicks['上下文'] ?? 0, 0)
  })

  test('aborts to third session before target seen and when seenTarget later leaves target', () => {
    setSelected('root-1')
    const ctx = makeCtx([], [])
    openSessionInContextTab(ctx, 'child-1', '上下文')
    vi.advanceTimersByTime(0)
    assert.equal(vi.getTimerCount(), 1)
    setSelected('third-1')
    vi.advanceTimersByTime(50)
    assert.equal(vi.getTimerCount(), 0)

    setSelected('child-2')
    openSessionInContextTab(ctx, 'child-2', '上下文')
    vi.advanceTimersByTime(0)
    assert.equal(vi.getTimerCount(), 1, 'child-2 has no panel yet so seenTarget armed and retry scheduled')
    setSelected('root-2')
    vi.advanceTimersByTime(50)
    assert.equal(vi.getTimerCount(), 0)
    const late = makeMainPanel('child-2')
    vi.advanceTimersByTime(10_000)
    assert.equal(late.clicks['上下文'], 0)
  })

  test('storage-less localStorage (getItem throwing) clicks via committed list or times out cleanly without sidebar when list absent', () => {
    setSelected('child-1')
    const panel = makeMainPanel('child-1', ['上下文'], '对话')
    const opened: string[] = []
    const ctx = makeCtx(opened, [])
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage denied')
    })
    openSessionInContextTab(ctx, 'child-1', '上下文')
    vi.advanceTimersByTime(0)
    assert.equal(panel.clicks['上下文'], 1)
    assert.equal(vi.getTimerCount(), 0)

    document.body.innerHTML = ''
    makeMainPanel('other', ['上下文'], '对话')
    openSessionInContextTab(ctx, 'child-1', '上下文')
    vi.advanceTimersByTime(50 * 45)
    assert.deepEqual(opened, [])
    assert.equal(vi.getTimerCount(), 0)
  })

  test('max attempts with list found but Context tab absent calls sidebar fallback via list!==null disjunct', () => {
    setSelected('child-1')
    makeMainPanel('child-1', ['对话'], '对话')
    const opened: string[] = []
    openSessionInContextTab(makeCtx(opened, []), 'child-1', '上下文')
    vi.advanceTimersByTime(50 * 42)
    assert.deepEqual(opened, ['dsh-context'])
    assert.equal(vi.getTimerCount(), 0)
  })

  test('max attempts with current===id and no list calls sidebar fallback via storage disjunct', () => {
    setSelected('child-1')
    const opened: string[] = []
    openSessionInContextTab(makeCtx(opened, []), 'child-1', '上下文')
    vi.advanceTimersByTime(50 * 42)
    assert.deepEqual(opened, ['dsh-context'])
    assert.equal(vi.getTimerCount(), 0)
  })

  test('supersede cancels earlier timer and disposeRetention clears pending timer', () => {
    setSelected('child-1')
    const ctx = makeCtx([], [])
    openSessionInContextTab(ctx, 'child-1', '上下文')
    assert.equal(vi.getTimerCount(), 1)
    openSessionInContextTab(ctx, 'child-2', '上下文')
    assert.equal(vi.getTimerCount(), 1)
    disposeRetention()
    assert.equal(vi.getTimerCount(), 0)
    const p = makeMainPanel('child-2')
    vi.advanceTimersByTime(10_000)
    assert.equal(p.clicks['上下文'], 0)
    cancelSessionContextViewSchedule()
  })
})
