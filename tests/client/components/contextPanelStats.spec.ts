// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { useModalLayer } from '@deepseek-ai/dsh-client-ui-primitives'
import { act, createElement as h, Fragment, useRef, type ReactElement } from 'react'
import { describe, test } from 'vitest'
import { subagentListOf } from '../../../src/client/agentTree'
import { makeContextSection } from '../../../src/client/components/contextPanel'
import { panelTallyOf } from '../../../src/client/components/contextPanelStats'
import type { ContextTimeline, RequestRecord } from '../../../src/shared/types'
import { FakeSessions } from '../helpers/agentGraphFixtures'
import { TestClientCtx, asClientCtx } from '../helpers/harness'
import {
  assertElementCount,
  assertElementText,
  assertElementTexts,
  blur,
  domRect,
  flush,
  focus,
  hover,
  keydown,
  makeKit,
  mount,
  press,
  query,
  queryAll,
  text,
  textOfElement,
  unhover,
} from '../helpers/kit'

function request(): RequestRecord {
  return { seq: 1, turn: 1, step: 1, time: 1, total: 1200, system: 100, tools: 200, user: 300, inject: 50, assistant: 400, tool: 150 }
}

function head(over: Partial<ContextTimeline> = {}): ContextTimeline {
  return {
    ok: true,
    contextWindow: 128000,
    toolCalls: 35,
    commandStats: { runs: 27, failed: 0, ms: 0, bg: 0 },
    counts: { turns: 1, steps: 1, injects: 0, compactions: 0, prunes: 0, skills: 6 },
    current: { system: 100, tools: 200, user: 300, inject: 50, skill: 0, assistant: 400, tool: 150, total: 1200 },
    requests: [request()],
    events: [],
    nodes: [],
    droppedNodes: 0,
    archive: [],
    last: { seq: 1, total: 1200 },
    ...over,
  }
}

function projectionsOf(data: ContextTimeline) {
  return (key: string): unknown => (key === 'contextTimeline' ? data : undefined)
}

async function mountPanel(data: ContextTimeline, face = new FakeSessions({ s1: { running: true, updatedAt: 100 } }), docked = false) {
  const ctx = new TestClientCtx({ services: { sessions: face } })
  const Section = makeContextSection(asClientCtx(ctx), makeKit('en'))
  const view = h(Section, { sessionId: 's1', useProjection: projectionsOf(data) })
  const mounted = await mount(docked ? h('aside', { 'data-session-panel': 'docked' }, view) : view)
  await flush()
  return mounted
}

function statsOf(container: HTMLElement): HTMLElement[] {
  return queryAll(container, '.lc-psec-stat')
}

function tipsOf(): HTMLElement[] {
  return queryAll(document.body, '.lc-psec-stat-tip')
}

async function settleTip(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 150))
  })
}

function ForegroundModal(): ReactElement {
  const ref = useRef<HTMLDivElement | null>(null)
  useModalLayer(ref, true, () => {})
  return h('div', { ref, role: 'dialog', 'aria-modal': true })
}

describe('Session panel stat previews', () => {
  test('ranks tools and commands by full-session invocations and replaces native titles', async () => {
    const m = await mountPanel(head({ toolCalls: 35, toolTally: { read: 12, pwsh: 8, grep: 8, edit: 4, write: 2, glob: 1 }, programTally: { git: 9, pnpm: 7, node: 5, pwsh: 3, python: 2, rg: 1 } }))
    const stats = statsOf(m.container)
    const tips = tipsOf()
    assert.equal(stats.length, 4)
    assert.equal(tips.length, 4)
    assert.equal(text(stats[0]), '35 Tools')
    assert.ok(stats.every(stat => stat.getAttribute('title') === null))

    await hover(stats[0])
    assert.ok(tips[0].classList.contains('lc-bar-tip-on'))
    assert.equal(tips[0].getAttribute('role'), 'tooltip')
    assert.equal(stats[0].getAttribute('aria-describedby'), tips[0].id)
    assertElementText(tips[0], '.lc-psec-stat-tip-head', 'Tool Calls6 items · 35 calls')
    assertElementCount(tips[0], '.lc-psec-stat-tip-sub', 0)
    assertElementTexts(tips[0], '.lc-psec-rank-name', ['read', 'grep', 'pwsh', 'edit', 'write'])
    assertElementTexts(tips[0], '.lc-psec-rank-meta > b', ['×12', '×8', '×8', '×4', '×2'])
    assertElementText(tips[0], '.lc-psec-stat-tip-foot', '+1 moreClick for full details')
    assertElementCount(tips[0], '.lc-psec-rank-track i', 5)
    await unhover(stats[0])
    await hover(tips[0])
    assert.ok(tips[0].classList.contains('lc-bar-tip-on'), 'the rich content stays open when hovered')
    let pointerReached = false
    const onPointerDown = (): void => {
      pointerReached = true
    }
    document.addEventListener('pointerdown', onPointerDown)
    const pointer = new PointerEvent('pointerdown', { bubbles: true, cancelable: true })
    await act(async () => {
      tips[0].dispatchEvent(pointer)
    })
    document.removeEventListener('pointerdown', onPointerDown)
    assert.equal(pointerReached, false, 'selecting portal content does not dismiss the Session overlay')
    assert.equal(pointer.defaultPrevented, false, 'text selection keeps its native behavior')
    await unhover(tips[0])
    await settleTip()
    assert.equal(stats[0].getAttribute('aria-describedby'), null)

    await focus(stats[0])
    await unhover(stats[0])
    await settleTip()
    assert.ok(tips[0].classList.contains('lc-bar-tip-on'), 'pointer departure does not hide the keyboard-focused preview')
    await hover(stats[1])
    assertElementCount(document.body, '.lc-psec-stat-tip.lc-bar-tip-on', 1, 'focus and hover share one active preview')
    assert.equal(tips[0].classList.contains('lc-bar-tip-on'), false)
    assert.ok(tips[1].classList.contains('lc-bar-tip-on'))
    assertElementText(tips[1], '.lc-psec-stat-tip-head', 'Command Executions6 items · 27 runs')
    assertElementTexts(tips[1], '.lc-psec-rank-name', ['git', 'pnpm', 'node', 'pwsh', 'python'])
    await unhover(stats[1])
    await settleTip()
    assert.ok(tips[0].classList.contains('lc-bar-tip-on'), 'pointer departure returns to the focused preview')
    await hover(stats[1])
    await keydown('Tab', stats[0])
    assert.ok(tips[1].classList.contains('lc-bar-tip-on'))
    const escape = await press(stats[0], { key: 'Escape' })
    assert.equal(escape.ev.defaultPrevented, true, 'the Session overlay leaves a handled Escape alone')
    assert.equal(escape.reachedDocument, false, 'the tooltip consumes Escape before the Session overlay')
    const secondEscape = await press(stats[0], { key: 'Escape' })
    assert.equal(secondEscape.ev.defaultPrevented, false, 'a hidden tooltip leaves the next Escape untouched')
    assert.equal(secondEscape.reachedDocument, true, 'the next Escape can dismiss the Session overlay')
    assert.equal(tips[1].classList.contains('lc-bar-tip-on'), false)
    await blur(stats[0])
    await focus(stats[1])
    assert.ok(tips[1].classList.contains('lc-bar-tip-on'))
    await blur(stats[1])
    await m.unmount()
    assert.equal(tipsOf().length, 0)
  })

  test('aligns all four previews with the top of the chart plot', async () => {
    const data = head({ requests: [request(), { ...request(), seq: 2, step: 2 }], last: { seq: 2, total: 1200 } })
    const m = await mountPanel(data, undefined, true)
    const panel = query(m.container, 'aside')
    Object.defineProperty(panel, 'getBoundingClientRect', { configurable: true, value: () => domRect(800, 0, 360, 700) })
    const plot = query(m.container, '.lc-psec-plot')
    Object.defineProperty(plot, 'getBoundingClientRect', { configurable: true, value: () => domRect(820, 300, 336, 52) })
    const stats = statsOf(m.container)
    for (const stat of stats) Object.defineProperty(stat, 'getBoundingClientRect', { configurable: true, value: () => domRect(820, 380, 60, 18) })
    const tips = tipsOf()
    for (const tip of tips) {
      Object.defineProperty(tip, 'offsetWidth', { configurable: true, get: () => 200 })
      Object.defineProperty(tip, 'offsetHeight', { configurable: true, get: () => 80 })
    }
    for (const index of [0, 1, 2, 3]) {
      await hover(stats[index])
      assert.equal(tips[index].style.top, '300px')
      await unhover(stats[index])
    }
    await m.unmount()
  })

  test('lists newest skills first and prioritizes running agents before recent idle agents', async () => {
    const face = new FakeSessions({
      s1: { running: true, updatedAt: 100 },
      idleNew: { parentId: 's1', origin: 'subagent', running: false, updatedAt: 50, title: 'Idle newer' },
      runOld: { parentId: 's1', origin: 'subagent', running: true, updatedAt: 10, projectionValues: { subagent: { mode: 'continuable', label: 'Busy first' } } },
      runNew: { parentId: 's1', origin: 'subagent', running: true, updatedAt: 20, title: 'Busy newer' },
      idleOld: { parentId: 's1', origin: 'subagent', running: false, updatedAt: 5, displayTitle: 'Idle older' },
      idleLast: { parentId: 's1', origin: 'subagent', running: false, updatedAt: 4, title: 'Idle last' },
      extra: { parentId: 's1', origin: 'subagent', running: false, updatedAt: 3, title: 'Extra agent' },
      side: { parentId: 's1', origin: 'side', running: true, updatedAt: 200, title: 'Side conversation' },
    })
    const m = await mountPanel(head({ skillNames: ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'] }), face)
    const stats = statsOf(m.container)
    const tips = tipsOf()
    await hover(stats[2])
    assertElementText(tips[2], '.lc-psec-stat-tip-head', 'Skill Loads6 items')
    assertElementTexts(tips[2], '.lc-psec-skill-row span', ['zeta', 'epsilon', 'delta', 'gamma', 'beta'])
    assertElementText(tips[2], '.lc-psec-stat-tip-foot', '+1 moreClick for full details')
    await unhover(stats[2])
    await focus(stats[2])
    assert.ok(tips[2].classList.contains('lc-bar-tip-on'))
    await blur(stats[2])

    await hover(stats[3])
    assertElementText(tips[3], '.lc-psec-stat-tip-head', 'Subagents6')
    assertElementCount(tips[3], '.lc-psec-stat-tip-head > b', 0)
    assertElementText(tips[3], '.lc-psec-stat-tip-head .lc-psec-stat-tip-summary', '6')
    assertElementTexts(tips[3], '.lc-psec-agent-name', ['Busy newer', 'Busy first', 'Idle newer', 'Idle older', 'Idle last'])
    assertElementTexts(tips[3], '.lc-psec-agent-state-on', ['running', 'running'])
    assert.ok(queryAll(tips[3], '.lc-psec-agent-state').some(row => text(row).startsWith('idle · ')))
    assertElementText(tips[3], '.lc-psec-stat-tip-foot', '+1 moreClick for full details')
    await focus(stats[3])
    assert.ok(tips[3].classList.contains('lc-bar-tip-on'))
    await blur(stats[3])
    await m.unmount()
  })

  test('dismisses a hover-only preview before DSH and releases the next Escape', async () => {
    const m = await mountPanel(head({ toolTally: { read: 12 } }))
    const stats = statsOf(m.container)
    const tip = tipsOf()[0]
    await hover(stats[0])
    assert.ok(tip.classList.contains('lc-bar-tip-on'))
    await unhover(stats[0])
    await unhover(stats[0])
    await act(async () => {
      document.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    })
    const composingEscape = await press(document.body, { key: 'Escape' })
    assert.equal(composingEscape.ev.defaultPrevented, false)
    assert.equal(composingEscape.reachedDocument, true)
    assert.ok(tip.classList.contains('lc-bar-tip-on'), 'IME composition retains ownership of Escape')
    await act(async () => {
      document.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    })
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }))
    })
    const prevented = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    prevented.preventDefault()
    await act(async () => {
      document.body.dispatchEvent(prevented)
    })
    assert.ok(tip.classList.contains('lc-bar-tip-on'), 'an already-owned Escape is left alone')
    const escape = await press(document.body, { key: 'Escape' })
    assert.equal(escape.ev.defaultPrevented, true)
    assert.equal(escape.reachedDocument, false)
    assert.equal(tip.classList.contains('lc-bar-tip-on'), false)
    const secondEscape = await press(document.body, { key: 'Escape' })
    assert.equal(secondEscape.ev.defaultPrevented, false)
    assert.equal(secondEscape.reachedDocument, true)
    await m.unmount()
  })

  test('leaves Escape to a foreground modal instead of dismissing the preview behind it', async () => {
    const ctx = new TestClientCtx({ services: { sessions: new FakeSessions({ s1: { running: true, updatedAt: 100 } }) } })
    const Section = makeContextSection(asClientCtx(ctx), makeKit('en'))
    const m = await mount(
      h(Fragment, null, h('aside', { 'data-session-panel': 'docked' }, h(Section, { sessionId: 's1', useProjection: projectionsOf(head({ toolTally: { read: 12 } })) })), h(ForegroundModal)),
    )
    await flush()
    const stat = statsOf(m.container)[0]
    const tip = tipsOf()[0]
    await hover(stat)
    const escape = await press(document.body, { key: 'Escape' })
    assert.equal(escape.ev.defaultPrevented, true, 'the modal owns Escape')
    assert.equal(escape.reachedDocument, true)
    assert.ok(tip.classList.contains('lc-bar-tip-on'), 'the background preview stays open')
    await m.unmount()
  })

  test('keeps empty previews useful and preserves the four click targets', async () => {
    const m = await mountPanel(
      head({
        toolCalls: 0,
        toolTally: undefined,
        programTally: undefined,
        commandStats: { runs: 0, failed: 0, ms: 0, bg: 0 },
        counts: { turns: 1, steps: 1, injects: 0, compactions: 0, prunes: 0, skills: 0 },
      }),
    )
    const stats = statsOf(m.container)
    const tips = tipsOf()
    for (const index of [0, 1, 2, 3]) {
      await hover(stats[index])
      assertElementText(tips[index], '.lc-psec-stat-tip-empty', 'None yet')
      assertElementText(tips[index], '.lc-psec-stat-tip-foot', 'Click for full details')
      await unhover(stats[index])
    }
    assert.deepEqual(stats.map(text), ['0 Tools', '0 Commands', '0 Skills', '0 Subagents'])
    await m.unmount()
  })

  test('counts PTC inner tools in one total and separates program runs and unrecoverable inner logs in the tooltip', async () => {
    const activeTip = (): HTMLElement => queryAll(document.body, '.lc-psec-stat-tip.lc-bar-tip-on')[0]
    const m = await mountPanel(head({ toolCalls: 98, ptcRuns: 32, ptcInnerCalls: 98, toolTally: { glob: 9, read: 51, grep: 36, fl_bash: 2 } }))
    const stats = statsOf(m.container)
    assert.equal(text(stats[0]), '98 Tools')
    assertElementCount(m.container, '.lc-psec-stat-warn', 0)
    await hover(stats[0])
    assertElementText(activeTip(), '.lc-psec-stat-tip-head', 'Tool Calls4 items · 98 calls')
    assertElementTexts(activeTip(), '.lc-psec-stat-tip-notes span', ['32 program runs, 98 inner tool calls'])
    assertElementCount(activeTip(), '.lc-psec-stat-tip-warn', 0)
    assertElementTexts(activeTip(), '.lc-psec-rank-name', ['read', 'grep', 'glob', 'fl_bash'])
    await unhover(stats[0])
    await m.unmount()

    const both = await mountPanel(head({ toolCalls: 98, ptcRuns: 32, ptcInnerCalls: 98, ptcIncomplete: true, toolTally: { read: 98 } }))
    assertElementText(statsOf(both.container)[0], '.lc-psec-stat-warn', '!')
    await hover(statsOf(both.container)[0])
    assertElementTexts(activeTip(), '.lc-psec-stat-tip-notes span', ['32 program runs, 98 inner tool calls', 'Inner tool calls are not fully recorded in this log and cannot be fully reconstructed'])
    assertElementText(activeTip(), '.lc-psec-stat-tip-warn', 'Inner tool calls are not fully recorded in this log and cannot be fully reconstructed')
    await unhover(statsOf(both.container)[0])
    await both.unmount()

    const incompleteOnly = await mountPanel(head({ toolCalls: 5, toolTally: { run_code: 5 }, ptcRuns: 0, ptcIncomplete: true }))
    await hover(statsOf(incompleteOnly.container)[0])
    assertElementTexts(activeTip(), '.lc-psec-stat-tip-notes span', ['Inner tool calls are not fully recorded in this log and cannot be fully reconstructed'])
    await unhover(statsOf(incompleteOnly.container)[0])
    await incompleteOnly.unmount()

    const fallback = await mountPanel(head({ toolCalls: undefined, toolTally: { read: 3 } }))
    assert.equal(text(statsOf(fallback.container)[0]), '3 Tools')
    await fallback.unmount()
  })

  test('describes missing detail fields without contradicting a nonzero total', async () => {
    const m = await mountPanel(head())
    const stats = statsOf(m.container)
    const tips = tipsOf()
    const summaries = ['Tool Calls— items · 35 calls', 'Command Executions— items · 27 runs']
    for (const index of [0, 1, 2]) {
      await hover(stats[index])
      if (index < summaries.length) assertElementText(tips[index], '.lc-psec-stat-tip-head', summaries[index])
      assert.notEqual(textOfElement(tips[index], '.lc-psec-stat-tip-empty'), 'None yet')
      await unhover(stats[index])
    }
    await m.unmount()
  })

  test('sorts tally ties by name and uses stable agent id tie breakers and labels', () => {
    assert.deepEqual(panelTallyOf(undefined), { rows: [], rest: 0, total: 0 })
    assert.deepEqual(panelTallyOf({ beta: 2, alpha: 2 }), {
      rows: [
        { name: 'alpha', n: 2 },
        { name: 'beta', n: 2 },
      ],
      rest: 0,
      total: 4,
    })
    const rows = subagentListOf(
      {
        byId: {
          root: { running: true, updatedAt: 0 },
          b: { parentId: 'root', origin: 'subagent', running: false, updatedAt: 1 },
          a: { parentId: 'root', origin: 'subagent', running: false, updatedAt: 1 },
        },
      },
      'root',
    )
    assert.deepEqual(
      rows?.map(row => [row.id, row.label]),
      [
        ['a', 'a'],
        ['b', 'b'],
      ],
    )
  })
})
