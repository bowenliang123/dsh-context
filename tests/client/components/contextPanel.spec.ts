import { act, createElement as h } from 'react'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, test, vi } from 'vitest'
import { isWatchUrl } from '../helpers/fetch'
import { makeContextSection } from '../../../src/client/components/contextPanel'
import { makeKit, click, domRect, flush, focus, hover, mount, query, queryAll, text, unhover, until, assertArrayIncludesAll, assertElementCount, assertElementMissing, assertElementText, assertElementTexts, textOfElement, textsOfElements, assertElementHasClasses, assertElementAttribute } from '../helpers/kit'
import { TestClientCtx, asClientCtx } from '../helpers/harness'
import { FakeSessions } from '../helpers/agentGraphFixtures'
import { takeContextFocus, takeContextFocusRequest, takeContextViewRequest } from '../../../src/client/viewFocus'
import { placePanelTip } from '../../../src/client/components/tip'
import type { ContextTimeline, RequestRecord } from '../../../src/shared/types'

const T0 = 1700000000000

const tabs = new Set<HTMLButtonElement>()

afterEach(() => {
  for (const tab of tabs) tab.remove()
  tabs.clear()
  vi.unstubAllGlobals()
})

function tabOf(label = 'Context'): { clicks: () => number; tab: HTMLButtonElement } {
  const tab = document.createElement('button')
  tab.setAttribute('role', 'tab')
  tab.textContent = label
  let clicks = 0
  tab.addEventListener('click', () => { clicks += 1 })
  document.body.appendChild(tab)
  tabs.add(tab)
  return { clicks: () => clicks, tab }
}

function head(over: Partial<ContextTimeline> = {}): ContextTimeline {
  return {
    ok: true,
    contextWindow: 128000,
    toolCalls: 7,
    commandStats: { runs: 1, failed: 0, ms: 0, bg: 0 },
    counts: { turns: 1, steps: 3, injects: 0, compactions: 0, prunes: 0, events: 0, modelSwitches: 0, skills: 2 },
    current: { system: 100, tools: 200, user: 300, inject: 50, skill: 0, assistant: 400, tool: 150, total: 1200 },
    requests: [],
    events: [],
    nodes: [],
    droppedNodes: 0,
    archive: [],
    ...over,
  }
}

function request(seq: number, over: Partial<RequestRecord> = {}): RequestRecord {
  return {
    seq,
    turn: 1,
    step: seq,
    time: T0 + seq,
    total: 1200,
    system: 100,
    tools: 200,
    user: 300,
    inject: 50,
    skill: 0,
    assistant: 400,
    tool: 150,
    ...over,
  }
}

function fullHead(): ContextTimeline {
  return head({
    requests: [
      request(1),
      request(3, { user: 310, assistant: 410, total: 1220 }),
      request(5, { turn: undefined, step: undefined, user: 300, assistant: 400, tool: 120, total: 1170 }),
    ],
    last: { seq: 5, total: 1170 },
  })
}

function flaggedHead(): ContextTimeline {
  return head({
    requests: [request(1), request(3, { total: 1220 }), request(5, { total: 1300, turn: undefined, step: undefined })],
    events: [
      { seq: 2, time: T0, kind: 'compaction', tokens: 900 },
      { seq: 4, time: T0, kind: 'inject', sub: 'skill', name: 'tdd' },
      { seq: 4, time: T0, kind: 'todo-add', count: 2 },
    ],
    last: { seq: 5, total: 1300 },
  })
}

function slimHead(seq: number): ContextTimeline {
  return head({ requests: [], last: { seq, total: 1200 } })
}

function projectionsOf(data: ContextTimeline, extra: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = { contextTimeline: data, ...extra }
  return (key: string) => values[key]
}

function section(ctx = new TestClientCtx(), active = 'en') {
  return makeContextSection(asClientCtx(ctx), makeKit(active))
}

function fetchOk(value: unknown): { ok: boolean; json: () => Promise<unknown> } {
  return { ok: true, json: async () => ({ ok: true, value }) }
}

function clippedOf(container: HTMLElement): boolean {
  return query(container, '.lc-psec-collapsible').classList.contains('lc-psec-collapsible-clip')
}

describe('ContextSection', () => {
  test('renders the current composition, legend, step bars, and stats, and every figure opens the Context tab at its step', async () => {
    const dismiss = vi.fn()
    const tab = tabOf()
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()), dismissOverlay: dismiss }))
    await flush()
    assertElementText(m.container, '.lc-psec-figure', '1.2k / 128.0k tokens')
    const pct = query(m.container, '.lc-psec-pct')
    assert.equal(text(pct), '0.9%')
    assert.equal(pct.style.fontSize, '13px')
    assert.equal(pct.style.fontWeight, '600')
    assert.equal(pct.style.color, 'var(--dsw-alias-label-primary)')
    assertElementTexts(m.container, '.lc-psec-stat', ['7 Tools', '1 Commands', '2 Skills', '— Subagents'])
    assert.ok(queryAll(m.container, '.lc-psec-stat').every(stat => stat.className.includes('lc-psec-link')))
    assertElementCount(m.container, '.lc-psec-stat .lc-psec-sep', 0, 'separators stay outside the hover target')
    assertElementCount(m.container, '.lc-psec-unit', 4, 'each stat stays in one atomic unit')
    assertElementCount(m.container, '.lc-psec-unit .lc-psec-sep', 3, 'each separator trails the stat it divides')
    assertElementText(m.container, '.lc-psec-steps-label', 'Delta')
    assertElementText(m.container, '.lc-psec-view', 'Timeline')
    assert.equal(query(m.container, '.lc-psec-steps').tagName, 'BUTTON', 'the whole row is the target, not the link inside it')
    assertElementCount(m.container, '.lc-psec-steps button', 0, 'a button never nests a button')
    const cols = queryAll(m.container, '.lc-psec-col')
    assert.equal(cols.length, 2, 'the first request is the baseline, not a delta bar')
    assert.equal(cols[0].getAttribute('data-seq'), '3')
    const lanes = queryAll(m.container, '.lc-psec-lane')
    assert.equal(lanes.length, 20, 'every fixed slot keeps a resting track')
    assert.equal(lanes[0].style.gridColumn, '1')
    assert.equal(lanes[19].style.gridColumn, '20')
    assert.equal(query(m.container, '.lc-psec-plot').style.display, 'grid', 'fixed slots do not depend on a fresh stylesheet')
    assert.equal(query(m.container, '.lc-psec-plot').style.gridTemplateColumns, 'repeat(20, minmax(0, 1fr))', 'few bars keep the twenty-step track width')
    assertElementCount(m.container, '.lc-psec-down', 1)
    assertElementCount(m.container, '.lc-psec-flags', 0, 'a session without milestones keeps the bare plot')
    assertElementHasClasses(cols[0], '.lc-psec-stack', ['animate-lc-bar-in'])
    assert.equal(query(cols[0], '.lc-psec-stack').style.height, '100%')
    assert.deepEqual(queryAll(cols[0], '.lc-psec-seg').map(seg => seg.style.flexGrow), [String(Math.sqrt(10)), String(Math.sqrt(10))])

    await click(cols[0])
    assert.equal(tab.clicks(), 1)
    assert.deepEqual(takeContextFocusRequest('s1'), { seq: 3, mode: 'step', timelineMode: 'delta', overview: false })
    assert.equal(dismiss.mock.calls.length, 1)

    await click(cols[1])
    assert.equal(takeContextFocus('s1'), 5)
    assert.equal(dismiss.mock.calls.length, 2)

    await click(query(m.container, '.lc-psec-current'))
    assert.equal(takeContextViewRequest('s1'), 'current')
    assert.equal(takeContextFocus('s1'), null)

    const beforeCta = tab.clicks()
    await click(query(m.container, '.lc-psec-steps'))
    assert.equal(tab.clicks(), beforeCta + 1)
    assert.equal(takeContextViewRequest('s1'), 'timeline')
    assert.equal(takeContextFocus('s1'), null)

    const stats = queryAll(m.container, '.lc-psec-stat')
    await click(stats[0])
    assert.equal(takeContextViewRequest('s1'), 'tools')
    await click(stats[1])
    assert.equal(takeContextViewRequest('s1'), 'commands')
    await click(stats[2])
    assert.equal(takeContextViewRequest('s1'), 'skills')
    await click(stats[3])
    assert.equal(tab.clicks(), beforeCta + 5, 'an absent Fleet tab falls back to Context')
    assert.equal(takeContextViewRequest('s1'), null)
    await m.unmount()
  })

  test('every composition bar part is a button: a segment opens its browser category, the rest opens the current composition', async () => {
    const tab = tabOf()
    const Section = section()
    const data = head({ contextWindow: 1_000_000, maxOutputTokens: 64_000 })
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(data) }))
    await flush()
    const segs = queryAll(m.container, '.lc-stacked-seg')
    const keys = ['system', 'tools', 'user', 'inject', 'assistant', 'tool']
    assert.deepEqual(segs.map(seg => seg.getAttribute('aria-label')), ['System Prompt 100', 'Tool Schemas 200', 'User Messages 300', 'Injected Context 50', 'Assistant Messages 400', 'Tool Results 150'])
    for (const [i, key] of keys.entries()) {
      await click(segs[i])
      assert.deepEqual(takeContextViewRequest('s1'), { cat: key })
    }
    const rest = [
      query(m.container, '.lc-stacked-free'),
      query(m.container, '.lc-reserve-headroom'),
      query(m.container, '.lc-reserve-output'),
      query(m.container, '.lc-trigger'),
    ]
    assert.deepEqual(rest.map(el => el.getAttribute('aria-label')), ['Free Window 998.8k', 'Compaction Headroom 65.5k', 'LLM Output Reservation 64.0k', 'Auto-compaction trigger'])
    for (const el of rest) {
      await click(el)
      assert.equal(takeContextViewRequest('s1'), 'current')
    }
    assert.equal(tab.clicks(), keys.length + rest.length)
    await m.unmount()
  })

  test('panel bar heights and segment grows scale through the power exponent', async () => {
    const data = head({
      requests: [
        request(1),
        request(3, { assistant: 420, total: 1220 }),
        request(5, { turn: undefined, step: undefined, assistant: 800, tool: 700, total: 1900 }),
      ],
      last: { seq: 5, total: 1900 },
    })
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(data) }))
    await flush()
    const cols = queryAll(m.container, '.lc-psec-col')
    assert.equal(cols.length, 2)
    const stacks = cols.map(col => query(col, '.lc-psec-stack'))
    assert.equal(stacks[0].style.height, `${Math.sqrt(20 / 930) * 100}%`)
    assert.equal(stacks[1].style.height, '100%')
    assert.deepEqual(cols.flatMap(col => queryAll(col, '.lc-psec-seg').map(seg => seg.style.flexGrow)), [String(Math.sqrt(20)), String(Math.sqrt(380)), String(Math.sqrt(550))])
    await m.unmount()
  })

  test('flags the painted steps with the milestone band, reads it on hover and focus, and jumps from a flag', async () => {
    const dismiss = vi.fn()
    const tab = tabOf()
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(flaggedHead()), dismissOverlay: dismiss }))
    await flush()
    const band = query(m.container, '.lc-psec-flags')
    assert.equal(band.getAttribute('role'), 'group')
    assert.equal(band.getAttribute('aria-label'), 'Context milestone flags')
    assert.equal(band.nextElementSibling, query(m.container, '.lc-psec-plot'), 'the flags sit above the bars')
    const flags = queryAll(m.container, '.lc-psec-flag')
    assert.deepEqual(flags.map(flag => flag.getAttribute('data-target-seq')), ['3', '5'])
    assert.deepEqual(flags.map(flag => flag.getAttribute('data-target-idx')), ['0', '1'])
    assert.deepEqual(flags.map(flag => flag.getAttribute('data-kind')), ['compaction', 'todo-add'])
    assert.deepEqual(flags.map(flag => flag.style.getPropertyValue('--lc-flag-x')), ['2.5%', '7.5%'])
    const labels = flags.map(flag => flag.getAttribute('aria-label') ?? '')
    assert.equal(labels[0], 'T1 S3. Compacted · −900. Click to open this step')
    assert.equal(labels[1], 'T0 S0. Todo added · ×2. Skill · tdd. Click to open this step')
    assertElementCount(flags[0], '.lc-ms-flag', 1)
    assertElementCount(m.container, '.lc-ms-count', 0, 'the one-icon band carries no badge')

    const tip = query(document.body, '.lc-psec-tip')
    await hover(flags[0])
    assert.equal(tip.classList.contains('lc-bar-tip-on'), true)
    assertElementText(tip, '.lc-bar-tip-head', 'Turn 1 · Step 3')
    assert.equal(query(tip, '.lc-bar-tip-head .lc-bar-tip-dot').style.background, 'var(--dsw-alias-state-error-primary)')
    assertElementText(tip, '.lc-bar-tip-fig', 'Compacted · −900')
    assertElementText(tip, '.lc-bar-tip-note', 'Click to open this step')
    assert.deepEqual(queryAll(m.container, '.lc-psec-col-on').map(col => col.getAttribute('data-seq')), ['3'], 'the flag lights its own bar')
    assert.equal(flags[0].className.includes('lc-psec-flag-on'), true)
    await unhover(flags[0])
    assert.equal(tip.classList.contains('lc-bar-tip-on'), false)
    assertElementCount(m.container, '.lc-psec-col-on', 0)

    const cols = queryAll(m.container, '.lc-psec-col')
    await hover(cols[1])
    assert.equal(flags[1].className.includes('lc-psec-flag-on'), true, 'a hovered bar lights its flag')
    assert.equal(flags[0].className.includes('lc-psec-flag-on'), false)
    await unhover(cols[1])
    assert.equal(flags[1].className.includes('lc-psec-flag-on'), false)

    await hover(flags[1])
    assertElementText(tip, '.lc-bar-tip-head', 'Turn 0 · Step 0', 'a step without a turn or step number stays honest')
    assertElementText(tip, '.lc-bar-tip-fig', 'Todo added · ×2')
    assertElementText(tip, '.lc-bar-tip-note', 'Skill · tdd\nClick to open this step')
    await m.update(h(Section, { sessionId: 's1', useProjection: projectionsOf(flaggedHead()), dismissOverlay: dismiss }))
    await flush()
    assert.equal(tip.classList.contains('lc-bar-tip-on'), true, 'the same flag keeps the bubble on a re-render')

    await focus(flags[1])
    assert.equal(query(flags[1], '.lc-ms-flag').style.getPropertyValue('--lc-ms-c'), 'var(--color-indigo-500)')
    assert.equal(tip.classList.contains('lc-bar-tip-on'), true)
    await act(async () => {
      flags[1].dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }))
    })
    assert.equal(tip.classList.contains('lc-bar-tip-on'), false)

    await click(flags[0])
    assert.equal(tab.clicks(), 1)
    assert.deepEqual(takeContextFocusRequest('s1'), { seq: 3, mode: 'step', timelineMode: 'delta', overview: false })
    assert.equal(dismiss.mock.calls.length, 1)
    await click(flags[1])
    assert.deepEqual(takeContextFocusRequest('s1'), { seq: 5, mode: 'step', timelineMode: 'delta', overview: false })
    assert.equal(dismiss.mock.calls.length, 2)

    await hover(flags[1])
    await m.update(h(Section, {
      sessionId: 's1',
      useProjection: projectionsOf(head({ requests: [request(1), request(3)], last: { seq: 3, total: 1220 } })),
      dismissOverlay: dismiss,
    }))
    await flush()
    assertElementCount(m.container, '.lc-psec-flag', 0)
    assert.equal(tip.classList.contains('lc-bar-tip-on'), false, 'a vanished flag leaves no bubble behind')
    await m.unmount()
  })

  test('a cua milestone renders the cursor flag, its label and its tooltip', async () => {
    const Section = section()
    const data = head({
      requests: [request(1), request(3)],
      events: [{ seq: 2, time: T0, kind: 'cua' }],
      last: { seq: 3, total: 1200 },
    })
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(data) }))
    await flush()
    const flag = query(m.container, '.lc-psec-flag')
    assert.equal(flag.getAttribute('data-kind'), 'cua')
    assert.equal(flag.getAttribute('aria-label'), 'T1 S3. Computer use. Click to open this step')
    assert.equal(query(flag, '.lc-ms-flag').style.getPropertyValue('--lc-ms-c'), 'var(--color-blue-500)')
    assertElementCount(flag, '.lc-ms-flag svg path', 1)
    await hover(flag)
    const tip = query(document.body, '.lc-psec-tip')
    assertElementText(tip, '.lc-bar-tip-fig', 'Computer use')
    await m.unmount()
  })

  test('hovers and focuses a step with its delta and category growth, and clears the bubble on leave and blur', async () => {
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()) }))
    await flush()
    const first = queryAll(m.container, '.lc-psec-col')[0]
    await hover(first)
    const tip = query(document.body, '.lc-psec-tip')
    assertElementText(tip, '.lc-bar-tip-head', 'Turn 1 · Step 3')
    assertElementText(tip, '.lc-bar-tip-fig', 'Δ +20')
    const rows = queryAll(tip, '.lc-bar-tip-row')
    assert.deepEqual(rows.map(row => textOfElement(row, '.lc-bar-tip-row-label')), ['User Messages', 'Assistant Messages'])
    assert.deepEqual(rows.map(row => textOfElement(row, '.lc-bar-tip-row-value')), ['+10', '+10'])
    assert.deepEqual(rows.map(row => query(row, '.lc-bar-tip-dot').style.background), ['var(--color-green-500)', 'var(--color-blue-500)'])
    assert.ok(text(tip).includes('User Messages +10'), 'the accessible text keeps word separators')
    assert.ok(query(tip, '.lc-bar-tip-fig').classList.contains('lc-bar-tip-fig-up'))
    assert.ok(queryAll(tip, '.lc-bar-tip-divider').length >= 1)
    assert.ok(tip.classList.contains('lc-bar-tip-on'))
    await act(async () => {
      first.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }))
    })
    assert.equal(tip.classList.contains('lc-bar-tip-on'), false)

    const second = queryAll(m.container, '.lc-psec-col')[1]
    await hover(second)
    assertElementText(tip, '.lc-bar-tip-head', 'Turn 0 · Step 0')
    assertElementText(tip, '.lc-bar-tip-fig', 'Δ -50')
    const drops = queryAll(tip, '.lc-bar-tip-row')
    assert.deepEqual(drops.map(row => textOfElement(row, '.lc-bar-tip-row-label')), ['User Messages', 'Assistant Messages', 'Tool Results'])
    assert.deepEqual(drops.map(row => textOfElement(row, '.lc-bar-tip-row-value')), ['-10', '-10', '-30'])
    assert.ok(query(tip, '.lc-bar-tip-fig').classList.contains('lc-bar-tip-fig-down'))
    await m.update(h(Section, {
      sessionId: 's1',
      useProjection: projectionsOf(head({ requests: [request(1), request(3)], last: { seq: 3, total: 1220 } })),
    }))
    await flush()
    assert.equal(tip.classList.contains('lc-bar-tip-on'), false)

    const nextFirst = queryAll(m.container, '.lc-psec-col')[0]
    await focus(nextFirst)
    assert.equal(tip.classList.contains('lc-bar-tip-on'), true)
    await act(async () => {
      nextFirst.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }))
    })
    assert.equal(tip.classList.contains('lc-bar-tip-on'), false)
    await m.unmount()
  })

  test('a zero-net step keeps its delta and figure neutral', async () => {
    const Section = section()
    const m = await mount(h(Section, {
      sessionId: 's1',
      useProjection: projectionsOf(head({
        requests: [request(1), request(3, { user: 310, assistant: 390, total: 1200 })],
        last: { seq: 3, total: 1200 },
      })),
    }))
    await flush()
    await hover(queryAll(m.container, '.lc-psec-col')[0])
    const tip = query(document.body, '.lc-psec-tip')
    assertElementText(tip, '.lc-bar-tip-fig', 'Δ 0')
    assertElementAttribute(tip, '.lc-bar-tip-fig', 'class', 'lc-bar-tip-fig', 'zero net stays neutral')
    assertElementText(tip, '.lc-bar-tip-row-value', '+10')
    await m.unmount()
  })

  test('a step duration sits quietly beside its step count in step and milestone tips', async () => {
    const Section = section()
    const data = head({
      requests: [
        request(1),
        request(3, { activeMs: 4_200, user: 310, assistant: 410, total: 1220 }),
        request(5, { activeMs: 0, turn: 2, step: 1, total: 1220 }),
        request(7, { turn: 2, step: 2, total: 1220 }),
      ],
      events: [{ seq: 2, time: T0, kind: 'compaction', tokens: 900 }],
      last: { seq: 7, total: 1220 },
    })
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(data) }))
    await flush()
    const cols = queryAll(m.container, '.lc-psec-col')
    const tip = query(document.body, '.lc-psec-tip')
    await hover(query(m.container, '.lc-psec-flag'))
    assertElementText(tip, '.lc-bar-tip-head', 'Turn 1 · Step 3 4.2s', 'the milestone tip names the step duration too')
    await hover(cols[0])
    assertElementText(tip, '.lc-bar-tip-head-aside', '4.2s')
    await hover(cols[1])
    assertElementText(tip, '.lc-bar-tip-head', 'Turn 2 · Step 1')
    assertElementCount(tip, '.lc-bar-tip-head-aside', 0, 'zero active time stays out of the head')
    await hover(cols[2])
    assertElementText(tip, '.lc-bar-tip-head', 'Turn 2 · Step 2')
    assertElementCount(tip, '.lc-bar-tip-head-aside', 0, 'a missing active time stays out of the head')
    await m.unmount()
  })

  test('floats the step content preview under the delta rows', async () => {
    const Section = section(new TestClientCtx({ services: { sessions: new FakeSessions({ s1: { cwd: 'C:\\repo' } }) } }))
    const useChat = <T>(selector: (snapshot: unknown) => T): T => selector({
      legacy: {
        nodes: [
          { kind: 'tool-result', seq: 2, call: { name: 'read', argsRaw: JSON.stringify({ file_path: 'C:\\repo\\src\\conv.ts' }) } },
          { kind: 'assistant', seq: 3, blocks: [{ kind: 'reasoning', text: 'Think it through' }] },
        ],
      },
    })
    vi.stubGlobal('fetch', async (input: unknown) => isWatchUrl(input) ? fetchOk(null) : fetchOk({
      rev: 5,
      live: true,
      parts: {
        brief: [{
          seq: 3,
          opener: { seq: 1, cat: 'user', text: 'Open the turn' },
          inputs: [
            { seq: 2, cat: 'tool', tag: 'read', text: 'src/a.ts' },
            { seq: 3, cat: 'inject', form: 'notice', text: 'Injected note' },
          ],
          response: { seq: 3, cat: 'assistant', text: 'Done' },
        }],
      },
    }))
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()), useChat }))
    await flush()
    await hover(queryAll(m.container, '.lc-psec-col')[0])
    const tip = query(document.body, '.lc-psec-tip')
    await until(() => queryAll(tip, '.lc-bar-tip-brief-line').length === 5, 'the brief never landed')
    assertElementTexts(tip, '.lc-bar-tip-brief-tag', ['User', 'read', 'Notice', 'Thinking', 'Response'])
    const texts = textsOfElements(tip, '.lc-bar-tip-brief-text')
    assertArrayIncludesAll(texts, ['Open the turn', 'src\\conv.ts', 'Injected note', 'Think it through', 'Done'], 'the brief preview renders workspace-relative tool paths alongside the opener, inputs, thinking, and reply')
    assertElementCount(tip, '.lc-bar-tip-brief-line-wrap', 2, 'thinking and reply wrap, inputs do not')
    await m.unmount()
  })

  test('a slim head paints the step skeleton, then the fetched twenty-step chart with the same funnel', async () => {
    const rows = Array.from({ length: 21 }, (_, index) => request(1 + index * 2, {
      step: index + 1,
      user: 300 + index * 10,
      assistant: 400 + index * 20,
      total: 1200 + index * 30,
    }))
    let release: ((value: unknown) => void) | undefined
    let releaseNext: ((value: unknown) => void) | undefined
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', (input: unknown, init?: { body?: string }) => {
      if (isWatchUrl(input)) return Promise.resolve(fetchOk(null))
      bodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>)
      return new Promise(resolve => {
        if (release === undefined) release = resolve
        else releaseNext = resolve
      })
    })
    const tab = tabOf()
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(slimHead(rows[20].seq)) }))
    await until(() => release !== undefined, 'the series read never started')
    assertElementCount(m.container, '.lc-psec-skel', 1)
    assertElementCount(m.container, '.lc-psec-col', 0)
    release?.(fetchOk({
      rev: 2,
      live: true,
      parts: { recent: { requests: rows, events: [{ seq: 40, time: T0, kind: 'compaction', tokens: 1_000 }] } },
    }))
    await until(() => queryAll(m.container, '.lc-psec-col').length === 20, 'the fetched bars never rendered')
    assert.deepEqual(bodies[0], { sessionId: 's1', parts: ['recent'], window: { requestsTail: 21 } })
    assert.equal(queryAll(m.container, '.lc-psec-col')[19].getAttribute('data-seq'), String(rows[20].seq))
    assertElementAttribute(m.container, '.lc-psec-flag', 'data-target-seq', String(rows[20].seq), 'the fetched flag lands on its step')
    assertElementText(m.container, '.lc-psec-steps-label', 'Delta')
    const chart = query(m.container, '.lc-psec-chart')
    await click(queryAll(m.container, '.lc-psec-col')[19])
    assert.equal(tab.clicks(), 1)
    assert.deepEqual(takeContextFocusRequest('s1'), { seq: rows[20].seq, mode: 'step', timelineMode: 'delta', overview: false })
    const nextSeq = rows[20].seq + 2
    await m.update(h(Section, { sessionId: 's1', useProjection: projectionsOf(slimHead(nextSeq)) }))
    await flush()
    assertElementCount(m.container, '.lc-psec-skel', 0, 'the painted chart stays while the next step is read')
    assertElementCount(m.container, '.lc-psec-col', 20)
    assert.equal(queryAll(m.container, '.lc-psec-col')[19].getAttribute('data-seq'), String(rows[20].seq))
    assert.equal(query(m.container, '.lc-psec-chart'), chart, 'the same chart node survives the step change')
    assert.equal(releaseNext !== undefined, true)
    const nextRows = [...rows.slice(1), request(nextSeq, { step: 21, user: 500, assistant: 800, total: 1800 })]
    releaseNext?.(fetchOk({ rev: 3, live: true, parts: { recent: { requests: nextRows, events: [] } } }))
    await until(() => queryAll(m.container, '.lc-psec-col')[19]?.getAttribute('data-seq') === String(nextSeq), 'the next bars never landed')
    assertElementCount(m.container, '.lc-psec-skel', 0)
    assert.equal(query(m.container, '.lc-psec-chart'), chart)
    await m.unmount()
  })

  test('retries a null read and an empty tail until the rows reach the head sequence', async () => {
    const rows = [request(1), request(3, { step: 2, user: 310, assistant: 410, total: 1220 })]
    let calls = 0
    vi.stubGlobal('fetch', async (input: unknown) => {
      if (isWatchUrl(input)) return fetchOk(null)
      calls += 1
      if (calls === 1) return fetchOk(null)
      if (calls === 2) return fetchOk({ rev: 1, live: true, parts: { recent: { requests: [], events: [] } } })
      return fetchOk({ rev: 1, live: true, parts: { recent: { requests: rows, events: [] } } })
    })
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(slimHead(3)) }))
    await until(() => queryAll(m.container, '.lc-psec-col').length === 1, 'the retried bars never rendered')
    assert.equal(calls, 3)
    await m.unmount()
  })

  test('retries a stale tail that stops before the head sequence', async () => {
    const rows = [request(1), request(3, { step: 2, user: 310, assistant: 410, total: 1220 })]
    let calls = 0
    vi.stubGlobal('fetch', async (input: unknown) => {
      if (isWatchUrl(input)) return fetchOk(null)
      calls += 1
      if (calls === 1) return fetchOk({ rev: 1, live: true, parts: { recent: { requests: [request(1)], events: [] } } })
      return fetchOk({ rev: 1, live: true, parts: { recent: { requests: rows, events: [] } } })
    })
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(slimHead(3)) }))
    await until(() => queryAll(m.container, '.lc-psec-col').length === 1, 'the retried bars never rendered')
    assert.equal(calls, 2)
    await m.unmount()
  })

  test('a failed read stops after its retries and leaves the composition without a chart', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async (input: unknown) => {
      if (isWatchUrl(input)) return fetchOk(null)
      calls += 1
      throw new Error('offline')
    })
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(slimHead(3)) }))
    await until(() => queryAll(m.container, '.lc-psec-skel').length === 0, 'the skeleton never cleared')
    assert.equal(calls, 3)
    assertElementCount(m.container, '.lc-psec-col', 0)
    assertElementText(m.container, '.lc-psec-stat', '7 Tools')
    await m.unmount()
  })

  test('keeps the last painted steps when a newer step cannot be read', async () => {
    const rows = Array.from({ length: 21 }, (_, index) => request(1 + index * 2, {
      step: index + 1,
      user: 300 + index * 10,
      assistant: 400 + index * 20,
      total: 1200 + index * 30,
    }))
    let calls = 0
    vi.stubGlobal('fetch', async (input: unknown) => {
      if (isWatchUrl(input)) return fetchOk(null)
      calls += 1
      if (calls === 1) return fetchOk({ rev: 1, live: true, parts: { recent: { requests: rows, events: [] } } })
      throw new Error('offline')
    })
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(slimHead(rows[20].seq)) }))
    await until(() => queryAll(m.container, '.lc-psec-col').length === 20, 'the first bars never rendered')
    await m.update(h(Section, { sessionId: 's1', useProjection: projectionsOf(slimHead(rows[20].seq + 2)) }))
    await until(() => calls === 4, 'the newer read never exhausted its retries')
    await flush()
    assertElementCount(m.container, '.lc-psec-skel', 0)
    assertElementCount(m.container, '.lc-psec-col', 20)
    assert.equal(queryAll(m.container, '.lc-psec-col')[19].getAttribute('data-seq'), String(rows[20].seq))
    await m.unmount()
  })

  test('drops painted steps on a Session switch or a rewound head until the new read lands', async () => {
    const rows = [request(1), request(3, { step: 2, user: 310, assistant: 410, total: 1220 })]
    let release: ((value: unknown) => void) | undefined
    let calls = 0
    vi.stubGlobal('fetch', (input: unknown) => {
      if (isWatchUrl(input)) return Promise.resolve(fetchOk(null))
      calls += 1
      return new Promise(resolve => { release = resolve })
    })
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(slimHead(3)) }))
    await until(() => release !== undefined, 'the first read never started')
    release?.(fetchOk({ rev: 1, live: true, parts: { recent: { requests: rows, events: [] } } }))
    await until(() => queryAll(m.container, '.lc-psec-col').length === 1, 'the first bars never rendered')

    await m.update(h(Section, { sessionId: 's2', useProjection: projectionsOf(slimHead(3)) }))
    await until(() => calls === 2, 'the switched read never started')
    assertElementCount(m.container, '.lc-psec-col', 0, 'another Session\'s rows never leak')
    assertElementCount(m.container, '.lc-psec-skel', 1)
    release?.(fetchOk({ rev: 1, live: true, parts: { recent: { requests: rows, events: [] } } }))
    await until(() => queryAll(m.container, '.lc-psec-col').length === 1, 'the switched bars never rendered')

    await m.update(h(Section, { sessionId: 's2', useProjection: projectionsOf(slimHead(1)) }))
    await until(() => calls === 3, 'the rewound read never started')
    assertElementCount(m.container, '.lc-psec-col', 0, 'a later tail never paints under a rewound head')
    assertElementCount(m.container, '.lc-psec-skel', 1)
    await m.unmount()
  })

  test('unmounting aborts a pending read and a retry delay without painting', async () => {
    const signals: AbortSignal[] = []
    let release: ((value: unknown) => void) | undefined
    vi.stubGlobal('fetch', (input: unknown, init?: { signal?: AbortSignal }) => {
      if (isWatchUrl(input)) return Promise.resolve(fetchOk(null))
      if (init?.signal !== undefined) signals.push(init.signal)
      return new Promise(resolve => { release = resolve })
    })
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(slimHead(3)) }))
    await until(() => signals.length === 1, 'the series read never started')
    await m.unmount()
    assert.equal(signals[0].aborted, true)
    release?.(fetchOk({ rev: 1, live: true, parts: { recent: { requests: [request(3)], events: [] } } }))
    await flush()

    let calls = 0
    vi.stubGlobal('fetch', async (input: unknown) => {
      if (isWatchUrl(input)) return fetchOk(null)
      calls += 1
      return fetchOk(null)
    })
    const retrying = await mount(h(Section, { sessionId: 's2', useProjection: projectionsOf(slimHead(3)) }))
    await until(() => calls === 1, 'the null read never started')
    await retrying.unmount()
    await new Promise(resolve => setTimeout(resolve, 350))
    assert.equal(calls, 1)
  })

  test('hides without a projection, an unsupported harness, or an empty untouched context', async () => {
    const Section = section()
    const none = await mount(h(Section, { sessionId: 's1', useProjection: () => {} }))
    await flush()
    assertElementCount(none.container, '.lc-psec', 0)
    await none.unmount()

    const unsupported = await mount(h(Section, {
      sessionId: 's1',
      useProjection: projectionsOf(head({ unsupported: { current: '0.1.0', minimum: '0.2.0' } })),
    }))
    await flush()
    assertElementCount(unsupported.container, '.lc-psec', 0)
    await unsupported.unmount()

    const empty: ContextTimeline['current'] = { system: 0, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 0 }
    const untouched = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(head({ current: empty })) }))
    await flush()
    assertElementCount(untouched.container, '.lc-psec', 0)
    await untouched.unmount()

    const noSteps = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(head({ last: undefined })) }))
    await flush()
    assertElementCount(noSteps.container, '.lc-psec', 1)
    assertElementCount(noSteps.container, '.lc-psec-col', 0)
    assertElementCount(noSteps.container, '.lc-psec-skel', 0)
    await noSteps.unmount()
  })

  test('degrades the window and missing counters to zero, and an absent Session to an honest placeholder', async () => {
    const zero: ContextTimeline['current'] = { system: 0, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 0 }
    const Section = section()
    const m = await mount(h(Section, {
      useProjection: projectionsOf(head({
        current: zero,
        last: { seq: 1, total: 0 },
        contextWindow: undefined,
        toolCalls: undefined,
        commandStats: undefined,
        counts: undefined,
      })),
    }))
    await flush()
    assertElementText(m.container, '.lc-psec-figure', '0 tokens (estimated)')
    assertElementCount(m.container, '.lc-psec-pct', 0)
    assertElementText(m.container, '.lc-psec-stat', '0 Tools')
    assertElementTexts(m.container, '.lc-psec-stat', ['0 Tools', '0 Commands', '0 Skills', '— Subagents'])
    assertElementCount(m.container, '.lc-psec-col', 0)
    await click(query(m.container, '.lc-psec-current'))
    await click(query(m.container, '.lc-psec-steps'))
    for (const stat of queryAll(m.container, '.lc-psec-stat')) await click(stat)
    assert.equal(takeContextFocus('s1'), null)
    assert.equal(takeContextViewRequest('s1'), null)
    await m.unmount()
  })

  test('uses the right Sidebar when no Context view tab is mounted, and speaks Chinese', async () => {
    const openTab = vi.fn()
    const ctx = new TestClientCtx({ services: { sidebarRight: { openTab } } })
    const Section = section(ctx, 'zh')
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()), dismissOverlay: () => {} }))
    await flush()
    assertElementText(m.container, '.lc-psec-steps-label', '增量')
    assertElementTexts(m.container, '.lc-psec-stat', ['7 工具', '1 命令', '2 技能', '— 子 Agent'])
    assertElementText(m.container, '.lc-psec-view', '时间线')
    await hover(queryAll(m.container, '.lc-psec-col')[0])
    assertElementText(document.body, '.lc-psec-tip .lc-bar-tip-head', '第 1 轮 · 第 3 步')
    await click(query(m.container, '.lc-psec-steps'))
    assert.deepEqual(openTab.mock.calls, [['dsh-context']])
    assert.equal(takeContextFocus('s1'), null)
    assert.equal(takeContextViewRequest('s1'), 'timeline')
    await m.unmount()
  })

  test('a step click without a Session still opens Context without a focus relay', async () => {
    const tab = tabOf()
    const Section = section(new TestClientCtx({ services: { sessions: new FakeSessions({}) } }))
    const m = await mount(h(Section, { useProjection: projectionsOf(fullHead()) }))
    await flush()
    await click(queryAll(m.container, '.lc-psec-col')[0])
    assert.equal(tab.clicks(), 1)
    assert.equal(takeContextFocus(''), null)
    await m.unmount()
  })

  test('counts this Session’s subagents, opens the Fleet tab, and falls back to the Context sidebar', async () => {
    const face = new FakeSessions({})
    face.state = null
    const openSidebar = vi.fn()
    const ctx = new TestClientCtx({ services: { sessions: face, sidebarRight: { openTab: openSidebar } } })
    const fleet = tabOf('Fleet')
    const context = tabOf()
    const dismiss = vi.fn()
    const Section = section(ctx)
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()), dismissOverlay: dismiss }))
    await flush()
    const stat = (): HTMLElement => queryAll(m.container, '.lc-psec-stat')[3]
    assert.equal(text(stat()), '— Subagents', 'an unreadable list stays unknown')
    await act(async () => { face.setState({}) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    assert.equal(text(stat()), '— Subagents', 'a list without this Session stays unknown')
    await act(async () => {
      face.setState({
        s1: { running: false, updatedAt: 1 },
        kid: { running: false, updatedAt: 2, parentId: 's1', origin: 'subagent' },
        grand: { running: false, updatedAt: 3, parentId: 'kid', origin: 'subagent' },
        blank: { running: false, updatedAt: 4, parentId: 's1', origin: 'subagent', blank: true },
        side: { running: false, updatedAt: 5, parentId: 's1', origin: 'side' },
      })
    })
    await until(() => text(stat()) === '2 Subagents', 'the descendant count never landed')
    await click(stat())
    assert.equal(fleet.clicks(), 1)
    assert.equal(context.clicks(), 0)
    assert.equal(dismiss.mock.calls.length, 1)
    fleet.tab.remove()
    tabs.delete(fleet.tab)
    await click(stat())
    assert.equal(openSidebar.mock.calls.length, 1, 'a folded Fleet tab opens the sidebar network')
    assert.deepEqual(openSidebar.mock.calls[0], ['dsh-context'])
    assert.equal(context.clicks(), 0)
    assert.equal(dismiss.mock.calls.length, 2)
    await m.unmount()
  })

  test('the footer arrow folds the chart, and the choice outlives a remount', async () => {
    localStorage.clear()
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()) }))
    await flush()
    const foldOf = (container: HTMLElement): HTMLElement => query(container, '.lc-psec-fold')
    const foldedOf = (container: HTMLElement): boolean => query(container, '.lc-psec').classList.contains('lc-psec-folded')
    assertElementCount(m.container, '.lc-psec-col', 2)
    assert.deepEqual(queryAll(m.container, '.lc-psec-arrow').map(icon => icon.getAttribute('height')), ['14', '14'], 'the row chevrons use the activity icon size')
    assert.equal(query(foldOf(m.container), 'svg').getAttribute('height'), '14', 'the fold chevron uses the activity icon size')
    assert.equal(foldedOf(m.container), false)
    assert.equal(clippedOf(m.container), false, 'an expanded section never clips its chart tooltip')
    assert.equal(foldOf(m.container).getAttribute('aria-expanded'), 'true')
    assert.equal(foldOf(m.container).getAttribute('title'), 'Collapse')
    await click(foldOf(m.container))
    assert.equal(foldedOf(m.container), true, 'the stylesheet collapses the bar, the composition row, and the chart')
    assert.equal(clippedOf(m.container), true, 'the moving row clips its content to the shrinking box')
    assertElementCount(m.container, '.lc-psec-current', 1, 'the headline stays')
    assertElementCount(m.container, '.lc-psec-stat', 4, 'the buttons stay mounted; only the stylesheet folds their text away')
    assert.equal(foldOf(m.container).getAttribute('aria-expanded'), 'false')
    assert.equal(foldOf(m.container).getAttribute('title'), 'Expand')
    await m.unmount()

    const reopened = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()) }))
    await flush()
    assert.equal(foldOf(reopened.container).getAttribute('aria-expanded'), 'false', 'the choice outlives the unmount')
    assert.equal(foldedOf(reopened.container), true)
    await click(foldOf(reopened.container))
    assert.equal(foldOf(reopened.container).getAttribute('aria-expanded'), 'true')
    assert.equal(foldedOf(reopened.container), false)
    await reopened.unmount()
    localStorage.clear()
  })

  test('the fold motion clips only while the row animates, then releases the chart', async () => {
    localStorage.clear()
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()) }))
    await flush()
    const row = (): HTMLElement => query(m.container, '.lc-psec-collapsible')
    const clipped = (): boolean => clippedOf(m.container)
    const settle = async (target: HTMLElement): Promise<void> => {
      await act(async () => { target.dispatchEvent(new Event('transitionend', { bubbles: true })) })
    }
    await click(query(m.container, '.lc-psec-fold'))
    await settle(row())
    assert.equal(clipped(), true, 'a settled folded row stays clipped so the chart never paints over the headline')
    await click(query(m.container, '.lc-psec-fold'))
    assert.equal(clipped(), true, 'an unfolding row clips until it settles')
    await settle(query(m.container, '.lc-psec-collapsible-body'))
    assert.equal(clipped(), true, 'the content’s own fade never releases the row')
    await settle(row())
    assert.equal(clipped(), false, 'the settled expanded row leaves the chart tooltip unclipped')
    await m.unmount()
    localStorage.clear()
  })

  test('a row that never reports its transition still settles', async () => {
    localStorage.clear()
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()) }))
    await flush()
    await click(query(m.container, '.lc-psec-fold'))
    await click(query(m.container, '.lc-psec-fold'))
    assert.equal(clippedOf(m.container), true, 'the unfolding row clips while it waits to settle')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)) })
    assert.equal(clippedOf(m.container), false, 'the settle window releases the clip without a transitionend')
    await m.unmount()
    localStorage.clear()
  })

  test('floats the step tip beside the Session panel and follows a scroll', async () => {
    const Section = section()
    const m = await mount(h('aside', { 'data-session-panel': 'docked' }, h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()) })))
    await flush()
    const panel = query(m.container, 'aside')
    Object.defineProperty(panel, 'getBoundingClientRect', { configurable: true, value: () => domRect(800, 0, 360, 700) })
    const tip = query(document.body, '.lc-psec-tip')
    Object.defineProperty(tip, 'offsetWidth', { configurable: true, get: () => 200 })
    Object.defineProperty(tip, 'offsetHeight', { configurable: true, get: () => 80 })
    const chart = query(m.container, '.lc-psec-chart')
    Object.defineProperty(chart, 'getBoundingClientRect', { configurable: true, value: () => domRect(820, 300, 336, 68) })
    const col = queryAll(m.container, '.lc-psec-col')[0]
    await hover(col)
    assert.equal(m.container.contains(tip), false, 'the bubble leaves the clipped panel')
    assert.equal(tip.parentElement, document.body)
    assert.equal(tip.style.visibility, '')
    assert.equal(tip.style.left, '592px')
    assert.equal(tip.style.top, '300px')
    Object.defineProperty(panel, 'getBoundingClientRect', { configurable: true, value: () => domRect(900, 0, 360, 700) })
    await act(async () => { window.dispatchEvent(new Event('scroll')) })
    assert.equal(tip.style.left, '692px', 'a scrolled panel keeps the bubble beside its edge')
    await m.unmount()
    assertElementMissing(document.body, '.lc-psec-tip', 'unmounting drops the portal')
  })

  test('keeps the tip above, then below, the hovered bar when the panel leaves no side room', async () => {
    vi.stubGlobal('innerWidth', 390)
    const Section = section()
    const m = await mount(h('aside', { 'data-session-panel': 'overlay' }, h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()) })))
    await flush()
    const panel = query(m.container, 'aside')
    Object.defineProperty(panel, 'getBoundingClientRect', { configurable: true, value: () => domRect(100, 0, 280, 600) })
    const tip = query(document.body, '.lc-psec-tip')
    Object.defineProperty(tip, 'offsetWidth', { configurable: true, get: () => 200 })
    Object.defineProperty(tip, 'offsetHeight', { configurable: true, get: () => 80 })
    const chart = query(m.container, '.lc-psec-chart')
    Object.defineProperty(chart, 'getBoundingClientRect', { configurable: true, value: () => domRect(120, 300, 280, 68) })
    const col = queryAll(m.container, '.lc-psec-col')[0]
    await hover(col)
    assert.equal(tip.style.left, '27px')
    assert.equal(tip.style.top, '212px')
    Object.defineProperty(chart, 'getBoundingClientRect', { configurable: true, value: () => domRect(120, 10, 280, 68) })
    await act(async () => { window.dispatchEvent(new Event('resize')) })
    assert.equal(tip.style.top, '86px', 'a chart without room above drops the bubble below it')
    await m.unmount()
  })

  test('placePanelTip prefers the panel side and degrades through above, below, then the margin', () => {
    const panel = { left: 800, top: 0, width: 360, height: 700, bottom: 700 }
    const box = { width: 200, height: 80 }
    assert.deepEqual(placePanelTip(panel, { left: 820, top: 300, width: 14, height: 52, bottom: 352 }, box, { width: 1200, height: 800 }), { left: 592, top: 286 })
    assert.deepEqual(placePanelTip(panel, { left: 820, top: 300, width: 14, height: 52, bottom: 352 }, box, { width: 1200, height: 800 }, 'start'), { left: 592, top: 300 })
    assert.deepEqual(placePanelTip(panel, { left: 820, top: 2, width: 14, height: 4, bottom: 6 }, box, { width: 1200, height: 800 }), { left: 592, top: 8 }, 'the top edge stays off the viewport margin')
    assert.deepEqual(placePanelTip(panel, { left: 820, top: 790, width: 14, height: 4, bottom: 794 }, box, { width: 1200, height: 800 }), { left: 592, top: 712 }, 'the bottom edge stays off the viewport margin')
    const narrow = { left: 100, top: 0, width: 280, height: 700, bottom: 700 }
    assert.deepEqual(placePanelTip(narrow, { left: 120, top: 300, width: 14, height: 52, bottom: 352 }, box, { width: 390, height: 800 }), { left: 27, top: 212 })
    assert.deepEqual(placePanelTip(narrow, { left: 120, top: 10, width: 14, height: 40, bottom: 50 }, box, { width: 390, height: 800 }), { left: 27, top: 58 })
    assert.deepEqual(placePanelTip(narrow, { left: 120, top: 10, width: 14, height: 40, bottom: 50 }, box, { width: 390, height: 100 }), { left: 27, top: 8 })
    assert.deepEqual(placePanelTip(narrow, { left: 120, top: -200, width: 14, height: 40, bottom: -160 }, box, { width: 390, height: 800 }), { left: 27, top: 8 }, 'a chart scrolled above the viewport keeps the bubble on screen')
    assert.deepEqual(placePanelTip(narrow, { left: 120, top: 2000, width: 14, height: 40, bottom: 2040 }, box, { width: 390, height: 800 }), { left: 27, top: 712 }, 'a chart scrolled below the viewport keeps the bubble on screen')
    assert.deepEqual(placePanelTip(narrow, { left: 120, top: 300, width: 14, height: 52, bottom: 352 }, { width: 400, height: 80 }, { width: 390, height: 800 }), { left: 8, top: 212 }, 'an oversized bubble holds the start margin')
  })

  test('reduced motion unfolds without a clipping window', async () => {
    localStorage.clear()
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()) }))
    await flush()
    await click(query(m.container, '.lc-psec-fold'))
    await click(query(m.container, '.lc-psec-fold'))
    assert.equal(clippedOf(m.container), false, 'a reduced-motion unfold needs no clipping window')
    await m.unmount()
    localStorage.clear()
  })

  test('a blocked storage starts unfolded and still folds for this mount', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('blocked') },
    })
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()) }))
    await flush()
    const fold = (): HTMLElement => query(m.container, '.lc-psec-fold')
    assert.equal(fold().getAttribute('aria-expanded'), 'true')
    await click(fold())
    assert.equal(fold().getAttribute('aria-expanded'), 'false')
    assert.equal(query(m.container, '.lc-psec').classList.contains('lc-psec-folded'), true)
    await m.unmount()
  })

  test('the folded modifier collapses the chart row inside a clipped, animatable box', () => {
    const css = readFileSync(join(process.cwd(), 'src/client/styles/contextPanel.css'), 'utf8')
    assert.match(css, /\.lc-psec-collapsible\s*\{[^}]*grid-template-rows:\s*1fr;/, 'the expanded row is the natural content height')
    assert.match(css, /\.lc-psec-collapsible\s*\{[^}]*transition:\s*grid-template-rows[^}]*margin-top/, 'the row height and its fold gap animate together')
    assert.match(css, /\.lc-psec-folded \.lc-psec-collapsible\s*\{[^}]*grid-template-rows:\s*0fr[^}]*margin-top:\s*-5px;/, 'folding collapses the row and the gap it leaves behind')
    assert.match(css, /\.lc-psec-collapsible-body\s*\{[^}]*min-height:\s*0;/, 'the grid item may shrink under its content')
    assert.match(css, /\.lc-psec-collapsible-clip > \.lc-psec-collapsible-body\s*\{\s*overflow:\s*hidden;/, 'only the motion window clips')
    assert.match(css, /\.lc-psec-folded \.lc-psec-collapsible-body\s*\{[^}]*visibility:\s*hidden;/, 'a folded row leaves the tab order and the accessibility tree at rest')
    assert.match(css, /\.lc-psec-collapsible-body\s*\{[^}]*transition:[^}]*visibility/, 'the row hides only once it settles')
    assert.match(css, /\.lc-psec-foot-fold\s*\{[^}]*grid-template-rows:\s*1fr;[^}]*transition:\s*grid-template-rows/, 'the stats row animates its height')
    assert.match(css, /\.lc-psec-foot-body\s*\{[^}]*min-height:\s*0;/, 'the stats row may shrink under its content')
    assert.match(css, /\.lc-psec-foot-fold-clip\s*\{\s*overflow:\s*hidden;/, 'the stats row clips only while it moves')
    assert.match(css, /\.lc-psec-foot\s*\{[^}]*transition:[^}]*margin-top/, 'the stats row closes its own gap')
    assert.match(css, /\.lc-psec-folded \.lc-psec-foot\s*\{[^}]*margin-top:\s*-5px;/, 'the folded stats row takes no vertical space')
    assert.match(css, /\.lc-psec-folded \.lc-psec-foot-fold\s*\{[^}]*grid-template-rows:\s*0fr;/, 'the folded stats row collapses to zero height')
    assert.match(css, /\.lc-psec-foot-body\s*\{[^}]*transition:[^}]*visibility/, 'the stats row hides only once it settles')
    assert.match(css, /\.lc-psec-folded \.lc-psec-foot-body\s*\{[^}]*visibility:\s*hidden;/, 'a folded section hides its stat text')
    assert.match(css, /\.lc-psec-current\s*\{[^}]*align-items:\s*center;[^}]*min-height:\s*var\(--lc-psec-fold\);/, 'the headline row keeps one height and vertical alignment in both states')
    assert.match(css, /\.lc-psec-current\s*\{[^}]*transition:[^}]*margin-right[^}]*padding-right/, 'the headline row animates its lane width')
    assert.match(css, /\.lc-psec-folded \.lc-psec-current\s*\{[^}]*margin-right:\s*calc\(var\(--lc-psec-fold\) - var\(--lc-psec-rail\)\);/, 'the folded headline stops at the shifted chevron lane')
    assert.match(css, /\.lc-psec-folded \.lc-psec-current\s*\{[^}]*padding-right:\s*calc\(5px \+ var\(--lc-psec-rail\)\);/, 'the folded headline keeps its data where the expanded arrow gap put it')
    assert.match(css, /\.lc-psec-current \.lc-psec-arrow\s*\{[^}]*transition:[^}]*width[^}]*opacity[^}]*margin-left/, 'the headline chevron shrinks and fades during the fold')
    assert.match(css, /\.lc-psec-folded \.lc-psec-current \.lc-psec-arrow\s*\{[^}]*opacity:\s*0;/, 'the folded headline hides its own chevron')
    assert.match(css, /\.lc-psec-fold\s*\{[^}]*transition:[^}]*top[^}]*transform/, 'the fold button glides between the footer and the headline')
    assert.match(css, /\.lc-psec-folded \.lc-psec-fold\s*\{[^}]*top:\s*calc\(-1 \* var\(--lc-psec-fold\)\);[^}]*transform:\s*none;/, 'the folded button sits in the headline chevron lane')
    assert.match(css, /\.lc-psec-folded \.lc-psec-fold svg\s*\{\s*transform:\s*rotate\(180deg\);/, 'the arrow turns over as the row folds')
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.lc-psec-collapsible/, 'reduced motion drops the row transition')
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.lc-psec-foot-fold/, 'reduced motion drops the stats row transition')
  })
  test('the stats row keeps its separators at every width and anchors the fold arrow outside the flow', () => {
    const css = readFileSync(join(process.cwd(), 'src/client/styles/contextPanel.css'), 'utf8')
    const sepRules = [...css.matchAll(/\.lc-psec-sep[^{]*\{([^}]*)\}/g)].map(match => match[1])
    assert.ok(sepRules.length > 0, 'the separators keep a rule of their own')
    for (const body of sepRules) assert.doesNotMatch(body, /display\s*:/, 'no pane width may hide a separator')
    assert.match(css, /\.lc-psec-foot\s*\{[^}]*position:\s*relative/, 'the row is the arrow’s containing block')
    assert.match(css, /\.lc-psec-fold\s*\{[^}]*position:\s*absolute/, 'the arrow never takes a line of its own')
  })

  test('both row chevrons fill the fold button lane and share its right edge', () => {
    const css = readFileSync(join(process.cwd(), 'src/client/styles/contextPanel.css'), 'utf8')
    assert.match(css, /\.lc-psec\s*\{[^}]*--lc-psec-fold:\s*24px;/, 'the section owns one chevron lane width')
    assert.match(css, /\.lc-psec\s*\{[^}]*--lc-psec-rail:\s*4px;/, 'the chevron lane overhangs the content edge to meet the session panel controls')
    assert.match(css, /\.lc-psec-arrow\s*\{[^}]*width:\s*var\(--lc-psec-fold\);/, 'each row chevron fills the lane')
    assert.match(css, /\.lc-psec-arrow\s*\{[^}]*transform:\s*translateX\(var\(--lc-psec-rail\)\);/, 'each row chevron lands on the session panel control column')
    assert.match(css, /\.lc-psec-arrow\s*\{[^}]*height:\s*14px;/, 'the glyph keeps the activity icon height inside the lane')
    assert.match(css, /\.lc-psec-fold\s*\{[^}]*right:\s*calc\(-1 \* var\(--lc-psec-rail\)\);/, 'the fold button shares the same control column')
    assert.match(css, /\.lc-psec-current\s*\{[^}]*margin:\s*0 -4px;\s*padding:\s*2px 4px;/, 'the headline row keeps its four-pixel content inset')
    assert.match(css, /\.lc-psec-steps\s*\{[^}]*margin:\s*0 -4px;\s*padding:\s*2px 4px;/, 'the timeline row keeps its four-pixel content inset')
    assert.match(css, /\.lc-psec-foot\s*\{[^}]*padding:\s*0 calc\(var\(--lc-psec-fold\) \+ 2px\) 0 4px;/, 'the foot reserves the same lane for the fold button')
  })
  test('the floating panel tip keeps a stable width and scoped chrome', () => {
    const css = readFileSync(join(process.cwd(), 'src/client/styles/base.css'), 'utf8')
    assert.match(css, /\.lc-tip\.lc-tip-fixed\s*\{[^}]*[;{]\s*width:\s*min\(240px, calc\(100vw - 16px\)\);/, 'a fixed width stops the bubble resizing per hovered row')
    assert.match(css, /\.lc-tip\.lc-tip-fixed\s*\{[^}]*max-width:\s*min\(240px, calc\(100vw - 16px\)\);/, 'the width stays inside the viewport')
    const panelCss = readFileSync(join(process.cwd(), 'src/client/styles/contextPanel.css'), 'utf8')
    assert.match(panelCss, /\.lc-tip\.lc-psec-tip\.lc-tip-fixed\s*\{[^}]*width:\s*min\(280px, calc\(100vw - 16px\)\);/, 'the step brief outranks the base fixed tip at any import order')
    assert.match(panelCss, /\.lc-tip\.lc-psec-tip\.lc-tip-fixed\s*\{[^}]*max-width:\s*min\(280px, calc\(100vw - 16px\)\);/, 'the wider bubble still stays inside the viewport')
    const tipCss = readFileSync(join(process.cwd(), 'src/client/styles/stackedBar.css'), 'utf8')
    assert.match(tipCss, /\.lc-bar-tip \.lc-bar-tip-head\s*\{[^}]*display:\s*flex;/, 'the flex head stays on bar tips')
    assert.match(tipCss, /\.lc-bar-tip \.lc-bar-tip-note\s*\{[^}]*font-size:\s*11px;/, 'the smaller note stays on bar tips')
    assert.match(tipCss, /\.lc-bar-tip-head > \.lc-bar-tip-dot\s*\{[^}]*align-self:\s*center;/, 'the head dot centers against the baseline-aligned label')
    assert.doesNotMatch(tipCss, /^\.lc-bar-tip-dot\s*\{[^}]*align-self:/m, 'preview dots keep their own alignment')
  })
})
