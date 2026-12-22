// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { createElement as h } from 'react'
import { afterEach, describe, test, vi } from 'vitest'
import { makeContextSection } from '../../../src/client/components/contextPanel'
import { takeContextFocusRequest } from '../../../src/client/viewFocus'
import type { ContextTimeline, RequestRecord } from '../../../src/shared/types'
import { isWatchUrl } from '../helpers/fetch'
import { TestClientCtx, asClientCtx } from '../helpers/harness'
import { makeKit, click, hover, mount, query, queryAll, unhover, until, assertElementText } from '../helpers/kit'

const T0 = 1700000000000

afterEach(() => {
  vi.unstubAllGlobals()
})

function request(seq: number): RequestRecord {
  return { seq, turn: 1, step: seq, time: T0 + seq, total: 1200, system: 100, tools: 200, user: 300, inject: 50, skill: 0, assistant: 400, tool: 150 }
}

function slimHead(seq: number): ContextTimeline {
  return {
    ok: true,
    contextWindow: 128000,
    counts: { turns: 1, steps: 25, injects: 0, compactions: 0, prunes: 0, events: 4, modelSwitches: 0, skills: 0 },
    current: { system: 100, tools: 200, user: 300, inject: 50, skill: 0, assistant: 400, tool: 150, total: 1200 },
    requests: [],
    events: [],
    nodes: [],
    droppedNodes: 0,
    archive: [],
    last: { seq, total: 1200 },
  }
}

function section() {
  return makeContextSection(asClientCtx(new TestClientCtx()), makeKit('en'))
}

function fetchOk(value: unknown): { ok: boolean; json: () => Promise<unknown> } {
  return { ok: true, json: async () => ({ ok: true, value }) }
}

describe('contextPanel timeline plugin flags', () => {
  test('timeline task milestones from the recent facts feed render panel flags, tips, and jumps', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => request(2 * (i + 1)))
    const events = [
      { seq: 11, time: T0, kind: 'timeline-tree-create' as const, name: 'Plan' },
      { seq: 23, time: T0, kind: 'timeline-task-add' as const, count: 2, items: ['A', 'B'] },
      { seq: 35, time: T0, kind: 'timeline-task-blocked' as const, count: 1, items: ['Stuck'], detail: 'Need key' },
      { seq: 47, time: T0, kind: 'timeline-task-done' as const, count: 1, items: ['Done'], progressFrom: 0.2, progressTo: 0.5 },
    ]
    vi.stubGlobal('fetch', async (input: unknown) => (isWatchUrl(input) ? fetchOk(null) : fetchOk({ rev: 1, live: true, parts: { recent: { requests: rows, events } } })))
    const dismiss = vi.fn()
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: key => (key === 'contextTimeline' ? slimHead(50) : undefined), dismissOverlay: dismiss }))
    await until(() => queryAll(m.container, '.lc-psec-flag').length === 4, 'the timeline flags never rendered')
    const flags = queryAll(m.container, '.lc-psec-flag')
    assert.deepEqual(
      flags.map(flag => flag.getAttribute('data-target-seq')),
      ['12', '24', '36', '48'],
    )
    assert.deepEqual(
      flags.map(flag => flag.getAttribute('data-kind')),
      ['timeline-tree-create', 'timeline-task-add', 'timeline-task-blocked', 'timeline-task-done'],
    )
    assert.deepEqual(
      flags.map(flag => flag.getAttribute('aria-label')),
      [
        'T1 S12. Task tree created · Plan. Click to open this step',
        'T1 S24. Task added · ×2. A, B. Click to open this step',
        'T1 S36. Task blocked · Stuck. Need key. Click to open this step',
        'T1 S48. Task done · 20% → 50% · Done. Click to open this step',
      ],
    )
    assert.deepEqual(
      flags.map(flag => query(flag, '.lc-ms-flag').style.getPropertyValue('--lc-ms-c')),
      ['var(--color-blue-500)', 'var(--color-indigo-500)', 'var(--dsw-alias-state-warn-primary)', 'var(--dsw-alias-state-success-primary)'],
    )
    assert.ok(flags.every(flag => query(flag, '.lc-ms-flag svg') instanceof SVGElement))

    await hover(flags[1])
    const tip = query(document.body, '.lc-psec-tip')
    assertElementText(tip, '.lc-bar-tip-fig', 'Task added · ×2')
    assertElementText(tip, '.lc-bar-tip-note', 'A, B\nClick to open this step')
    await unhover(flags[1])

    await click(flags[3])
    assert.deepEqual(takeContextFocusRequest('s1'), { seq: 48, mode: 'step', timelineMode: 'delta', overview: false })
    assert.equal(dismiss.mock.calls.length, 1)
    await m.unmount()
  })
})
