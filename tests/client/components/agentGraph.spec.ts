// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement as h, type ReactElement } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { LEAD_HUE, agentForestOf, familyHue, type AgentNode } from '../../../src/client/agentTree'
import { makeAgentGraph } from '../../../src/client/components/agentGraph'
import { makeErrorBoundary } from '../../../src/client/components/errorBoundary'
import { useEscapeClose } from '../../../src/client/components/escapeClose'
import { DICT_EN } from '../../../src/client/i18n'
import { FakeSessions, family, filterFamily, makeView, selfStats, timeline } from '../helpers/agentGraphFixtures'
import { TestClientCtx, asClientCtx } from '../helpers/harness'
import {
  blur,
  click,
  flush,
  focus,
  hover,
  makeKit,
  mount,
  query,
  queryAll,
  text,
  unhover,
  until,
  wheel,
  silenceWindowErrors,
  keydown,
  press,
  textOfElement,
  assertElementCount,
  assertElementText,
  assertElementExists,
  assertElementMissing,
  assertTextIncludesAll,
  assertElementHasClasses,
  assertElementAttribute,
} from '../helpers/kit'

describe('agentGraph', () => {
  const kit = makeKit()

  describe('AgentGraph — degrade arms', () => {
    test('renders nothing without a sessions face or a session id', async () => {
      const noService = makeAgentGraph(asClientCtx(new TestClientCtx()), kit)
      const View = makeView(new FakeSessions(family()))
      for (const [Component, props] of [
        [noService, { sessionId: 's1', self: selfStats() }],
        [makeView({ open: () => {} }), { sessionId: 's1' }],
        [View, { self: selfStats() }],
        [View, { sessionId: '', self: selfStats() }],
      ] as const) {
        const m = await mount(h(Component, props))
        assert.equal(text(m.container), '')
        await m.unmount()
      }
    })
  })

  describe('AgentGraph — the family tree', () => {
    test('renders cards, chips, links, inspector, and the legend', async () => {
      const face = new FakeSessions(family())
      const View = makeView(face)
      const m = await mount(h(View, { sessionId: 'root', self: selfStats() }))

      const cards = queryAll(m.container, '.lc-agent-card')
      assert.equal(cards.length, 3)

      const rendered = text(m.container)
      assertTextIncludesAll(rendered, ['3 agents', '2 running', '2.3k tokens in context'], 'the chips count the family, the running agents, and the context tokens')

      const self = query(m.container, '.lc-agent-card.lc-agent-self')
      assert.equal(self.getAttribute('data-agent'), 'root')
      assert.equal(self.getAttribute('role'), null)
      assert.equal(self.getAttribute('tabindex'), null)
      assertTextIncludesAll(text(self), ['50%', '1.2k'], 'the self card paints its occupancy share and tokens')
      assertElementExists(self, '.lc-agent-self-badge')
      assertElementMissing(query(m.container, '[data-agent="worker"]'), '.lc-agent-self-badge')

      assertElementCount(m.container, 'path.lc-agents-link', 2)
      assertElementCount(m.container, 'path.lc-agents-link-live', 1)
      assertElementCount(m.container, 'path.lc-agents-flow', 1)

      const worker = query(m.container, '[data-agent="worker"]')
      assert.equal(worker.getAttribute('role'), 'button')
      assertTextIncludesAll(text(worker), ['worker-bee', '83%', '150', '42s'], 'the worker card paints its label, occupancy, billed tokens, and duration')
      assertElementText(worker, '.lc-agent-meta-text', '42s · 5 steps')
      assertElementText(self, '.lc-agent-meta-text', '6m27s · 3 steps')
      assert.equal(self.style.width, worker.style.width)
      assert.equal(worker.querySelectorAll('.lc-agent-bar-seg').length, 3)

      const done = query(m.container, '[data-agent="done"]')
      assertElementAttribute(self, '.lc-agent-state', 'data-state', 'ongoing')
      assertElementAttribute(worker, '.lc-agent-state', 'data-state', 'ongoing')
      assertElementAttribute(done, '.lc-agent-state', 'data-state', 'done')
      assert.equal(done.querySelectorAll('.lc-agent-bar-seg').length, 1)
      assert.ok(text(done).includes('—'))
      assertElementText(done, '.lc-agent-meta-text', '9s')
      assertElementText(done, '.lc-agent-meta', '9s95%')

      const inspector = query(m.container, '.lc-agents-inspector')
      assertTextIncludesAll(
        text(inspector),
        ['Main Agent', 'current', '500 / 1.0k · 50%', '3 steps', '1.2k billed', 'User Messages', '≈500 (100%)'],
        'the inspector paints identity, figures, and composition shares',
      )
      assert.ok(!text(inspector).includes(DICT_EN['fleet.open']))

      assertElementCount(m.container, '.lc-agents-legend-item', 9)

      const stage = query(m.container, '.lc-agents-stage')
      assert.equal(wheel(stage, 30, 0), true, 'horizontal swipe canceled at the stage edge')
      assert.equal(wheel(stage, 30, 120), false, 'vertical-dominant gestures stay with the page')

      await m.unmount()
    })

    test('the inspector unpin action stays inert without a session jump', async () => {
      const face = new FakeSessions(family())
      const View = makeView(face)
      const m = await mount(h(View, { sessionId: 'root', self: selfStats(), pinnedId: 'worker' }))
      await click(query(m.container, '.lc-inspector-btn'))
      assert.deepEqual(face.opened, [])
      await m.unmount()
    })

    test('the current card goes green once its own session stops running', async () => {
      const idle = family() as { root: { running: boolean } }
      idle.root.running = false
      const View = makeView(new FakeSessions(idle))
      const m = await mount(h(View, { sessionId: 'root', self: selfStats() }))
      assertElementAttribute(m.container, '.lc-agent-card.lc-agent-self .lc-agent-state', 'data-state', 'done')
      await m.unmount()

      const fresh = await mount(
        h(makeView(new FakeSessions({ root: { displayTitle: 'Main Agent', running: false, updatedAt: 10 } })), { sessionId: 'root', self: { head: null, billed: null, requests: 0 } }),
      )
      assertElementCount(fresh.container, '.lc-agent-state', 0)
      assert.ok(!text(fresh.container).includes('tokens in context'), 'no token data at all hides the totals chip')
      await fresh.unmount()
    })

    test('hover and focus move the inspector, click/Enter opens the session, and an external focusId lights the member card', async () => {
      const face = new FakeSessions(family())
      const View = makeView(face)
      const m = await mount(h(View, { sessionId: 'root', self: selfStats() }))

      const worker = query(m.container, '[data-agent="worker"]')
      await hover(worker)
      const inspector = query(m.container, '.lc-agents-inspector')
      assertTextIncludesAll(
        text(inspector),
        ['worker-bee', 'continuable', '5 steps', '150 billed', '42s', DICT_EN['fleet.open'], 'System Prompt', '≈800 (96%)'],
        'the inspector paints the hovered member with its figures, open affordance, and composition',
      )
      assert.ok(worker.classList.contains('lc-agent-hover'))
      assert.ok(query(m.container, '.lc-agents-canvas').classList.contains('lc-agents-focus'))
      assert.ok(worker.classList.contains('lc-agent-on'))
      assert.ok(query(m.container, '[data-agent="root"]').classList.contains('lc-agent-on'))
      assert.ok(!query(m.container, '[data-agent="done"]').classList.contains('lc-agent-on'))
      const lit = queryAll(m.container, 'g.lc-agents-on')
      assert.equal(lit.length, 1)
      await unhover(worker)
      assert.ok(textOfElement(m.container, '.lc-agents-inspector').includes('Main Agent'))
      assertElementCount(m.container, 'g.lc-agents-on', 0)
      assert.ok(!query(m.container, '.lc-agents-canvas').classList.contains('lc-agents-focus'))

      await hover(query(m.container, '[data-agent="root"]'))
      assertElementCount(m.container, 'g.lc-agents-on', 2)
      await unhover(query(m.container, '[data-agent="root"]'))

      await focus(worker)
      assert.ok(textOfElement(m.container, '.lc-agents-inspector').includes('worker-bee'))
      assertElementCount(m.container, 'g.lc-agents-on', 1)
      await blur(worker)
      assert.ok(textOfElement(m.container, '.lc-agents-inspector').includes('Main Agent'))

      await click(worker)
      assert.deepEqual(face.opened, ['worker'])

      await hover(query(m.container, '[data-agent="done"]'))
      const doneInspector = query(m.container, '.lc-agents-inspector')
      assertTextIncludesAll(text(doneInspector), ['one-shot', '950 / 1.0k · 95%'], 'the done card paints its one-shot identity and figures')
      assertElementMissing(doneInspector, '.lc-agents-inspector-parts')
      await unhover(query(m.container, '[data-agent="done"]'))
      await act(async () => {
        query(m.container, '[data-agent="done"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
      assert.deepEqual(face.opened, ['worker', 'done'])
      await act(async () => {
        query(m.container, '[data-agent="worker"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }))
      })
      assert.deepEqual(face.opened, ['worker', 'done'])
      await click(query(m.container, '[data-agent="root"]'))
      assert.deepEqual(face.opened, ['worker', 'done'])

      await m.unmount()

      const focused = await mount(h(View, { sessionId: 'root', self: selfStats(), focusId: 'done' }))
      const done = query(focused.container, '[data-agent="done"]')
      assert.ok(done.classList.contains('lc-agent-hover'), 'the focused card lights like a pointed-at one')
      assert.ok(done.classList.contains('lc-agent-on'), 'its direct relations light too')
      assert.ok(query(focused.container, '[data-agent="root"]').classList.contains('lc-agent-on'))
      assert.ok(query(focused.container, '.lc-agents-canvas').classList.contains('lc-agents-focus'))
      assertElementCount(focused.container, 'g.lc-agents-on', 1)
      await hover(query(focused.container, '[data-agent="worker"]'))
      assert.ok(!done.classList.contains('lc-agent-hover'), 'the live hover takes the slot')
      await unhover(query(focused.container, '[data-agent="worker"]'))
      assert.ok(done.classList.contains('lc-agent-hover'), 'the resting focus returns after the sweep')
      await focused.unmount()
    })

    test('list updates re-render the tree live, and a tall family offers Show all until expanded', async () => {
      const face = new FakeSessions({ root: { displayTitle: 'Main', running: false, updatedAt: 1 } })
      const View = makeView(face)
      const m = await mount(h(View, { sessionId: 'root', self: selfStats() }))
      assert.ok(text(m.container).includes('No subagents yet'))
      assertElementCount(m.container, '.lc-agent-card', 1)
      assert.ok(!query(m.container, '.lc-agents-stage').className.includes('lc-agents-stage-tall'))

      await act(async () => {
        face.setState({ root: { displayTitle: 'Main', running: false, updatedAt: 1 }, kid: { parentId: 'root', origin: 'subagent', running: true, updatedAt: 2 } })
      })
      await flush()
      assertElementCount(m.container, '.lc-agent-card', 2)
      assert.ok(!text(m.container).includes('No subagents yet'))
      assert.ok(text(m.container).includes('2 agents'))
      assertElementCount(m.container, '.lc-agents-toggle', 0)
      await m.unmount()

      const byId: Record<string, unknown> = { root: { displayTitle: 'Main', running: false, updatedAt: 1 } }
      let parent = 'root'
      for (let i = 0; i < 4; i++) {
        byId[`level${i}`] = { parentId: parent, origin: 'subagent', updatedAt: 10 }
        parent = `level${i}`
      }
      for (let i = 0; i < 45; i++) byId[`kid${i}`] = { parentId: parent, origin: 'subagent', updatedAt: i }
      const TallView = makeView(new FakeSessions(byId))
      const tall = await mount(h(TallView, { sessionId: 'root', self: selfStats() }))
      assertElementCount(tall.container, '.lc-agent-card', 50)
      assert.ok(text(tall.container).includes('50 agents'))
      assertElementHasClasses(tall.container, '.lc-agents-stage', ['lc-agents-stage-tall'])
      assertElementText(tall.container, '.lc-agents-toggle', 'Show all')
      await click(query(tall.container, '.lc-agents-toggle'))
      assertElementHasClasses(tall.container, '.lc-agents-stage', ['lc-agents-stage-all'])
      assertElementText(tall.container, '.lc-agents-toggle', 'Show less')
      await click(query(tall.container, '.lc-agents-toggle'))
      assert.ok(!query(tall.container, '.lc-agents-stage').className.includes('lc-agents-stage-all'))
      assertElementText(tall.container, '.lc-agents-toggle', 'Show all')
      await tall.update(h(TallView, { sessionId: 'other', self: selfStats() }))
      await flush()
      assertElementCount(tall.container, '.lc-agents-toggle', 0)
      await tall.unmount()
    })

    test('stat-less nodes render dashes; zero occupancy draws no bar fill', async () => {
      const View = makeView(
        new FakeSessions({
          root: { displayTitle: 'Main', running: false, updatedAt: 1 },
          bare: { parentId: 'root', origin: 'subagent', updatedAt: 2 },
          zero: { parentId: 'root', origin: 'subagent', updatedAt: 3, projectionValues: { contextPressure: { projectedTokens: 0, contextWindow: 1000 } } },
          longname: { parentId: 'root', origin: 'subagent', updatedAt: 4, projectionValues: { subagent: { mode: 'one-shot', label: 'a-very-long-descriptor-label' } } },
          windowless: { parentId: 'root', origin: 'subagent', updatedAt: 5, projectionValues: { contextPressure: { pressureTokens: 640 }, subagentTiming: { settledMs: 5000 } } },
          flatusage: { parentId: 'root', origin: 'subagent', updatedAt: 6, projectionValues: { tokenUsage: { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
        }),
      )
      const m = await mount(h(View, { sessionId: 'root', self: { head: null, billed: null, requests: 0 } }))

      const bare = query(m.container, '[data-agent="bare"]')
      assert.ok(text(bare).includes('—'))
      assert.equal(bare.querySelectorAll('.lc-agent-bar-seg').length, 0)

      const zero = query(m.container, '[data-agent="zero"]')
      assert.ok(text(zero).includes('0%'))
      assert.equal(zero.querySelectorAll('.lc-agent-bar-seg').length, 0)

      assert.ok(textOfElement(m.container, '[data-agent="longname"]').includes('a-very-long-descriptor-label'))

      await hover(bare)
      const inspector = query(m.container, '.lc-agents-inspector')
      assert.ok(text(inspector).includes('bare'))
      assertElementText(inspector, '.lc-agents-inspector-stats', '—')

      await hover(query(m.container, '[data-agent="windowless"]'))
      assertElementText(m.container, '.lc-agents-inspector-stats', '640 · 5s')
      const windowlessCard = query(m.container, '[data-agent="windowless"]')
      assert.ok(!text(windowlessCard).includes('%'))
      assertElementText(windowlessCard, '.lc-agent-meta', '5s')

      await hover(query(m.container, '[data-agent="flatusage"]'))
      assert.ok(!textOfElement(m.container, '.lc-agents-inspector').includes('billed'))

      assert.ok(textOfElement(m.container, '.lc-agent-card.lc-agent-self').includes('—'))

      await m.unmount()
    })

    const COST_LEDGER = { 'deepseek-official': { 'deepseek-v4-flash': { peak: { uncached: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 500_000 } } } }
    const COST_READ = { usd: 0.9, ready: true }

    test('the headline shows the host cost read; a non-ready read leaves the tokens alone', async () => {
      const rows = family() as { worker: { projectionValues: Record<string, unknown> } }
      rows.worker.projectionValues.contextTimeline = { ...(timeline(800, 5) as Record<string, unknown>), cost: COST_LEDGER, costRead: COST_READ }
      const byId: Record<string, unknown> = {
        ...rows,
        cold: {
          parentId: 'root',
          origin: 'subagent',
          running: false,
          updatedAt: 4,
          projectionValues: { contextTimeline: { ...(timeline(100, 0) as Record<string, unknown>), cost: COST_LEDGER, costRead: COST_READ } },
        },
      }
      const View = makeView(new FakeSessions(byId))
      const m = await mount(h(View, { sessionId: 'root', self: selfStats() }))
      await until(() => textOfElement(m.container, '[data-agent="worker"]').includes('$0.90'), 'worker cost read')
      assert.ok(textOfElement(m.container, '[data-agent="worker"]').includes('150 · $0.90'))
      assert.ok(textOfElement(m.container, '[data-agent="cold"]').includes('1.5M · $0.90'))
      await m.unmount()

      const ViewZh = makeView(new FakeSessions(byId), { locale: 'zh' })
      const mz = await mount(h(ViewZh, { sessionId: 'root', self: selfStats() }))
      await until(() => textOfElement(mz.container, '[data-agent="worker"]').includes('¥6.00'), 'zh cost read')
      assertTextIncludesAll(text(mz.container), ['Agent 网络', '当前', '4 个 Agent'], 'the zh kit localizes the title, the self marker, and the chips')
      await hover(query(mz.container, '[data-agent="worker"]'))
      assert.ok(textOfElement(mz.container, '.lc-agents-inspector').includes('多轮'), 'the zh inspector copy')
      await mz.unmount()

      const bare = new TestClientCtx({ services: { sessions: new FakeSessions(byId), uiWorkspace: { openSession: () => {} } } })
      Object.defineProperty(bare, 'locale', { value: {} })
      const mb = await mount(h(makeAgentGraph(asClientCtx(bare), kit), { sessionId: 'root', self: selfStats() }))
      await until(() => textOfElement(mb.container, '[data-agent="worker"]').includes('$0.90'), 'usd fallback')
      await mb.unmount()

      const pending = family() as { worker: { projectionValues: Record<string, unknown> } }
      pending.worker.projectionValues.contextTimeline = { ...(timeline(800, 5) as Record<string, unknown>), cost: COST_LEDGER, costRead: { usd: null, ready: false } }
      const pendingById: Record<string, unknown> = {
        ...pending,
        cold: {
          parentId: 'root',
          origin: 'subagent',
          running: false,
          updatedAt: 4,
          projectionValues: { contextTimeline: { ...(timeline(100, 0) as Record<string, unknown>), cost: COST_LEDGER, costRead: { usd: null, ready: false } } },
        },
      }
      const mp = await mount(h(makeView(new FakeSessions(pendingById)), { sessionId: 'root', self: selfStats() }))
      await flush()
      assert.ok(textOfElement(mp.container, '[data-agent="worker"]').includes('150'), 'the token figure stays')
      assert.ok(!textOfElement(mp.container, '[data-agent="worker"]').includes('$'), 'a non-ready read hides the money figure')
      assert.ok(textOfElement(mp.container, '[data-agent="cold"]').includes('1.5M'))
      await mp.unmount()
    })
  })

  describe('AgentGraph — running-only filter', () => {
    test('the top-right selector shows full counts for both a family and a solo agent', async () => {
      const face = new FakeSessions(family())
      const View = makeView(face)
      const m = await mount(h(View, { sessionId: 'root', self: selfStats() }))
      const gran = queryAll(m.container, '.lc-agents-tools .lc-gran-btn')
      assert.equal(gran.length, 2)
      assert.equal(gran[0].textContent, 'All3')
      assert.equal(gran[1].textContent, 'Running2')
      assertTextIncludesAll(text(m.container), ['3 agents', '2 running'], 'the header counts the whole family and the running agents')
      await m.unmount()

      const solo = await mount(h(makeView(new FakeSessions({ root: { displayTitle: 'Main Agent', running: true, updatedAt: 10 } })), { sessionId: 'root', self: selfStats() }))
      const soloGran = queryAll(solo.container, '.lc-agents-tools .lc-gran-btn')
      assert.equal(soloGran.length, 2)
      assert.equal(soloGran[0].textContent, 'All1')
      assert.equal(soloGran[1].textContent, 'Running1')
      await solo.unmount()
    })

    test('running-only keeps live nodes with their idle ancestors, dims the ancestors, and All restores every card', async () => {
      const face = new FakeSessions(filterFamily())
      const View = makeView(face)
      const m = await mount(h(View, { sessionId: 'root', self: selfStats() }))
      assertElementCount(m.container, '.lc-agent-card', 4)

      const gran = () => queryAll(m.container, '.lc-agents-tools .lc-gran-btn')
      await click(gran()[1])
      assert.equal(gran()[0].getAttribute('aria-pressed'), 'false')
      assert.equal(gran()[1].getAttribute('aria-pressed'), 'true')
      const cards = queryAll(m.container, '.lc-agent-card')
      assert.deepEqual(
        cards.map(card => card.getAttribute('data-agent')),
        ['root', 'mate', 'mateSub'],
      )
      assert.ok(query(m.container, '[data-agent="mate"]').classList.contains('lc-agent-dimmed'))
      assert.ok(!query(m.container, '[data-agent="root"]').classList.contains('lc-agent-dimmed'))
      assert.ok(!query(m.container, '[data-agent="mateSub"]').classList.contains('lc-agent-dimmed'))
      assertElementCount(m.container, 'path.lc-agents-link', 2)
      assert.ok(text(m.container).includes('4 agents'), 'the chips keep the full family count')

      await click(gran()[0])
      assert.equal(gran()[0].getAttribute('aria-pressed'), 'true')
      assertElementCount(m.container, '.lc-agent-card', 4)
      assertElementCount(m.container, '.lc-agent-dimmed', 0)
      await m.unmount()
    })

    test('running-only with nothing running keeps the current chain and adds the empty hint', async () => {
      const still = family() as { root: { running: boolean }; worker: { running: boolean }; done: { running: boolean } }
      still.root.running = false
      still.worker.running = false
      still.done.running = false
      const face = new FakeSessions(still)
      const View = makeView(face)
      const m = await mount(h(View, { sessionId: 'root', self: selfStats() }))

      await click(queryAll(m.container, '.lc-agents-tools .lc-gran-btn')[1])
      assert.deepEqual(
        queryAll(m.container, '.lc-agent-card').map(card => card.getAttribute('data-agent')),
        ['root'],
      )
      assertElementText(m.container, '.lc-empty.lc-agents-solo', 'No agents running')
      assert.ok(text(m.container).includes('3 agents'))
      await m.unmount()
    })

    test('switching sessions resets the filter to All', async () => {
      const face = new FakeSessions(family())
      const View = makeView(face)
      const m = await mount(h(View, { sessionId: 'root', self: selfStats() }))
      await click(queryAll(m.container, '.lc-agents-tools .lc-gran-btn')[1])
      assertElementCount(m.container, '.lc-agent-card', 2)

      await m.update(h(View, { sessionId: 'worker', self: selfStats() }))
      assertElementCount(m.container, '.lc-agent-card', 3)
      assertElementAttribute(m.container, '.lc-agents-tools .lc-gran-btn', 'aria-pressed', 'true')
      await m.unmount()
    })
  })

  describe('AgentGraph — the Fleet seat', () => {
    const TEAM = { members: [{ id: 'root', name: 'lead', role: 'lead' as const, phase: 'active' as const }], tasks: [] }

    test('the team prop surfaces the chip and a teammate’s roster name; the pin rings both cards; an explicit null wins', async () => {
      const face = new FakeSessions(family())
      const View = makeView(face)
      const team = { ...TEAM, members: [...TEAM.members, { id: 'worker', name: 'architect', role: 'teammate' as const, phase: 'active' as const }] }
      const m = await mount(h(View, { sessionId: 'root', self: selfStats(), team, pinnedId: 'worker', inspector: false, compact: true }))
      assert.ok(query(m.container, '.lc-agents').classList.contains('lc-agents-compact'))
      assert.ok(text(m.container).includes('2 members'))
      assertElementHasClasses(m.container, '[data-agent="worker"]', ['lc-agent-pinned'])
      const worker = query(m.container, '[data-agent="worker"]')
      assert.ok(worker.getAttribute('style')?.includes('--lc-member-hue'))
      assertElementText(worker, '.lc-agent-label', 'architect')
      assertElementText(worker, '.lc-agent-duty', 'worker-bee')
      assertElementText(worker, '.lc-comms-avatar', 'AR', 'the card wears the roster initials')
      const self = query(m.container, '.lc-agent-card.lc-agent-self')
      assert.ok(self.getAttribute('style')?.includes(`--lc-member-hue: ${LEAD_HUE}`))
      assertElementCount(self, '.lc-agent-duty', 0)
      assertElementText(self, '.lc-comms-avatar', 'LE', 'the lead card wears the shared role initials')
      assertElementHasClasses(self, '.lc-comms-avatar', ['lc-comms-avatar-self'], 'the self card rings its avatar')
      const done = query(m.container, '[data-agent="done"]')
      assert.ok(done.getAttribute('style')?.includes('--lc-member-hue'))
      assertElementText(done, '.lc-agent-label', 'done')
      assertElementCount(done, '.lc-agent-duty', 0)
      assertElementCount(m.container, '.lc-inspector', 0, 'the Fleet seat paints the graph alone')
      await m.unmount()

      const m2 = await mount(h(View, { sessionId: 'root', self: selfStats(), team: null }))
      assert.ok(!query(m2.container, '.lc-agents').classList.contains('lc-agents-compact'))
      assert.ok(!text(m2.container).includes('members ·'))
      assertElementExists(m2.container, '.lc-inspector')
      await m2.unmount()
    })

    test('a current teammate and the incoming link keep the roster hue', async () => {
      const face = new FakeSessions(family())
      const View = makeView(face)
      const team = { ...TEAM, members: [...TEAM.members, { id: 'worker', name: 'architect', role: 'teammate' as const, phase: 'active' as const }] }
      const m = await mount(h(View, { sessionId: 'worker', self: selfStats(), team, inspector: false }))
      const worker = query(m.container, '[data-agent="worker"]')
      assert.equal(worker.style.getPropertyValue('--lc-member-hue'), familyHue(1))
      const targetHues = ['worker', 'done'].map(id => query(m.container, `[data-agent="${id}"]`).style.getPropertyValue('--lc-member-hue'))
      assert.deepEqual(
        queryAll(m.container, 'path.lc-agents-link').map(el => el.getAttribute('stroke')),
        targetHues,
      )
      await m.unmount()
    })

    test('a controlled forest and hover stay independent of the internal model', async () => {
      const face = new FakeSessions(family())
      const View = makeView(face)
      const forest = agentForestOf({ byId: family() }, 'root', selfStats())
      const onHover = vi.fn()
      const m = await mount(h(View, { sessionId: 'root', forest, hoverId: 'done', onHover, inspector: false }))
      assertElementHasClasses(m.container, '[data-agent="done"]', ['lc-agent-hover'])
      await hover(query(m.container, '[data-agent="worker"]'))
      expect(onHover).toHaveBeenCalledWith('worker')
      assertElementHasClasses(m.container, '[data-agent="done"]', ['lc-agent-hover'])
      await m.unmount()
      const hidden = await mount(h(View, { sessionId: 'root', forest: null }))
      assert.equal(text(hidden.container), '')
      await hidden.unmount()
    })

    test('select mode highlights instead of jumping, while open mode keeps the jump copy and the inert current card', async () => {
      const face = new FakeSessions(family())
      const View = makeView(face)
      const selected = new Array<string>()
      const m = await mount(
        h(View, {
          sessionId: 'root',
          self: selfStats(),
          team: TEAM,
          pinnedId: 'worker',
          inspector: false,
          onSelect: (id: string) => {
            selected.push(id)
          },
        }),
      )

      assert.ok(text(m.container).includes(DICT_EN['agents.subSelect']))
      const self = query(m.container, '.lc-agent-card.lc-agent-self')
      assert.equal(self.getAttribute('role'), 'button')
      assert.equal(self.getAttribute('aria-pressed'), 'false')
      await click(self)
      const worker = query(m.container, '[data-agent="worker"]')
      assert.equal(worker.getAttribute('aria-pressed'), 'true')
      assertElementAttribute(m.container, '[data-agent="done"]', 'aria-pressed', 'false')
      await click(worker)
      assert.deepEqual([...selected], ['root', 'worker'])
      assert.deepEqual(face.opened, [], 'a pick never jumps')

      await act(async () => {
        query(m.container, '[data-agent="done"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
      await act(async () => {
        query(m.container, '[data-agent="done"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }))
      })
      assert.deepEqual([...selected], ['root', 'worker', 'done'])
      assert.deepEqual(face.opened, [], 'no card corner jump: the boards carry the open buttons')
      await m.unmount()

      const openFace = new FakeSessions(family())
      const open = await mount(h(makeView(openFace), { sessionId: 'root', self: selfStats() }))
      assert.ok(text(open.container).includes(DICT_EN['agents.sub']))
      assertElementAttribute(open.container, '.lc-agent-card.lc-agent-self', 'role', null)
      assertElementAttribute(open.container, '[data-agent="worker"]', 'aria-pressed', null)
      await click(query(open.container, '[data-agent="worker"]'))
      assert.deepEqual(openFace.opened, ['worker'])
      await open.unmount()
    })
  })

  describe('AgentGraph — cold-relative composition fetch', () => {
    afterEach(() => {
      vi.unstubAllGlobals()
    })

    function composedHead(): unknown {
      return {
        ok: true,
        contextWindow: 1000,
        current: { system: 100, tools: 50, user: 200, inject: 50, skill: 0, assistant: 150, tool: 50, total: 600 },
        requests: [],
        events: [],
        nodes: [],
        droppedNodes: 0,
        archive: [],
      }
    }

    function detailValue(head: unknown): Record<string, unknown> {
      return { rev: 1, ...(head !== undefined ? { head } : {}), requests: [], events: [], nodes: [], droppedNodes: 0, archive: [] }
    }

    function detailFetch(options: { reject?: boolean; head?: unknown; nullValue?: boolean; defer?: boolean } = {}) {
      const calls: string[] = []
      let release: ((value: unknown) => void) | undefined
      vi.stubGlobal('fetch', async (url: unknown, init: { body: string }) => {
        const sessionId = (JSON.parse(init?.body) as { sessionId?: unknown }).sessionId
        calls.push(`${String(url)}:${String(sessionId)}`)
        if (options.reject) throw new Error('transport down')
        if (options.defer)
          return await new Promise(resolve => {
            release = resolve
          })
        return { ok: true, status: 200, json: async () => ({ ok: true, value: options.nullValue ? null : detailValue(options.head) }) }
      })
      return { calls, release: (value: unknown) => release?.(value) }
    }

    function makeFetchingView(): { View: ReturnType<typeof makeView>; face: FakeSessions } {
      const face = new FakeSessions(family())
      const ctx = new TestClientCtx({ services: { sessions: face } })
      return { View: makeAgentGraph(asClientCtx(ctx), kit), face }
    }

    test('pressure-only relatives fetch their head and re-render composed', async () => {
      const rpc = detailFetch({ defer: true })
      const { View, face } = makeFetchingView()
      const m = await mount(h(View, { sessionId: 'root', self: selfStats() }))

      assert.deepEqual(rpc.calls, ['api/dsh-context/detail:done'])
      assert.equal(query(m.container, '[data-agent="done"]').querySelectorAll('.lc-agent-bar-seg').length, 1)

      await act(async () => {
        face.setState(family())
      })
      await flush()

      await act(async () => {
        rpc.release({ ok: true, status: 200, json: async () => ({ ok: true, value: detailValue(composedHead()) }) })
      })
      await flush()
      const composed = query(m.container, '[data-agent="done"]')
      assert.equal(composed.querySelectorAll('.lc-agent-bar-seg').length, 6)
      assert.ok(text(composed).includes('95%'), 'the pressure-anchored occupancy never changes')

      await act(async () => {
        face.setState(family())
      })
      await flush()
      assert.deepEqual(rpc.calls, ['api/dsh-context/detail:done'])

      await m.unmount()
      const remounted = await mount(h(View, { sessionId: 'root', self: selfStats() }))
      await flush()
      assert.deepEqual(rpc.calls, ['api/dsh-context/detail:done'], 'the cache never re-fetches')
      const replayed = query(remounted.container, '[data-agent="done"]')
      assert.equal(replayed.querySelectorAll('.lc-agent-bar-seg').length, 6, 'the cached head replays into the fresh instance')
      await remounted.unmount()
    })

    test('a failing fetch degrades to the pressure-only fill and retries only when the family changes', async () => {
      const rpc = detailFetch({ reject: true })
      const { View, face } = makeFetchingView()
      const m = await mount(h(View, { sessionId: 'root', self: selfStats() }))
      await flush()
      assert.deepEqual(rpc.calls, ['api/dsh-context/detail:done'])
      assert.equal(query(m.container, '[data-agent="done"]').querySelectorAll('.lc-agent-bar-seg').length, 1)
      await act(async () => {
        face.setState(family())
      })
      await flush()
      assert.deepEqual(rpc.calls, ['api/dsh-context/detail:done', 'api/dsh-context/detail:done'], 'a rejected read is not cached so the next cold tick retries')
      await m.unmount()
    })

    test('a hostile head, a null value, or an empty id degrades to the pressure-only fill (the empty id without fetching)', async () => {
      for (const options of [{ head: 'garbage' }, { nullValue: true }]) {
        const rpc = detailFetch(options)
        const { View } = makeFetchingView()
        const m = await mount(h(View, { sessionId: 'root', self: selfStats() }))
        await flush()
        assert.deepEqual(rpc.calls, ['api/dsh-context/detail:done'])
        assert.equal(query(m.container, '[data-agent="done"]').querySelectorAll('.lc-agent-bar-seg').length, 1)
        assert.ok(textOfElement(m.container, '[data-agent="done"]').includes('95%'))
        await m.unmount()
      }

      const rpc = detailFetch({ head: composedHead() })
      const face = new FakeSessions({
        root: { displayTitle: 'Main', running: false, updatedAt: 10 },
        '': { parentId: 'root', origin: 'subagent', updatedAt: 2, projectionValues: { contextPressure: { projectedTokens: 400, contextWindow: 1000 } } },
      })
      const ctx = new TestClientCtx({ services: { sessions: face } })
      const View = makeAgentGraph(asClientCtx(ctx), kit)
      const m = await mount(h(View, { sessionId: 'root', self: selfStats() }))
      await flush()
      assert.deepEqual(rpc.calls, [], 'an empty id never opens the detail route')
      assert.equal(query(m.container, '[data-agent=""]').querySelectorAll('.lc-agent-bar-seg').length, 1)
      await m.unmount()
    })

    test('a head with no occupancy anchor still composes from the fold alone', async () => {
      const rpc = detailFetch({ head: composedHead(), defer: true })
      const face = new FakeSessions({
        root: { displayTitle: 'Main', running: false, updatedAt: 10 },
        cold: { parentId: 'root', origin: 'subagent', updatedAt: 2, projectionValues: { subagent: { mode: 'one-shot', label: 'chill' } } },
      })
      const ctx = new TestClientCtx({ services: { sessions: face } })
      const View = makeAgentGraph(asClientCtx(ctx), kit)
      const m = await mount(h(View, { sessionId: 'root', self: selfStats() }))
      assert.equal(query(m.container, '[data-agent="cold"]').querySelectorAll('.lc-agent-bar-seg').length, 0)
      assert.deepEqual(rpc.calls, ['api/dsh-context/detail:cold'])

      await act(async () => {
        rpc.release({ ok: true, status: 200, json: async () => ({ ok: true, value: detailValue(composedHead()) }) })
      })
      await flush()
      const composed = query(m.container, '[data-agent="cold"]')
      assert.equal(composed.querySelectorAll('.lc-agent-bar-seg').length, 6, 'six category segments (no pressure fill)')
      assert.ok(text(composed).includes('60%'), 'the fold total prices against the head window')
      await m.unmount()
    })
  })

  describe('AgentGraph — viewport windowing', () => {
    function chain(count: number): { nodes: AgentNode[]; edges: { from: string; to: string }[] } {
      const nodes: AgentNode[] = []
      const edges: { from: string; to: string }[] = []
      for (let index = 0; index < count; index++) {
        const id = `step-${index}`
        nodes.push({
          id,
          label: id,
          ...(index > 0 ? { parentId: `step-${index - 1}` } : {}),
          depth: index,
          family: 0,
          isCurrent: index === 0,
          running: false,
          completed: true,
          subagent: index > 0,
          updatedAt: index,
          head: null,
          requests: 0,
          billed: null,
          costUsage: null,
          durationMs: null,
          identity: null,
        })
        if (index > 0) edges.push({ from: `step-${index - 1}`, to: id })
      }
      return { nodes, edges }
    }

    test('renders only the cards in the stage band and reveals deeper cards on scroll', async () => {
      const frames: FrameRequestCallback[] = []
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        frames.push(callback)
        return frames.length
      })
      try {
        const { nodes, edges } = chain(70)
        const Graph = makeAgentGraph(asClientCtx(new TestClientCtx()), kit)
        const m = await mount(h(Graph, { forest: { nodes, edges, solo: false }, team: null }))
        assertElementCount(m.container, '.lc-agent-card', 70, 'an unmeasured stage keeps every card')
        const stage = query(m.container, '.lc-agents-stage')
        Object.defineProperty(stage, 'clientHeight', { configurable: true, value: 560 })
        let scrollTop = 0
        Object.defineProperty(stage, 'scrollTop', {
          configurable: true,
          get: () => scrollTop,
          set: (next: number) => {
            scrollTop = next
          },
        })
        await act(async () => {
          stage.dispatchEvent(new Event('scroll'))
        })
        await act(async () => {
          for (const frame of frames.splice(0)) frame(0)
        })
        const visible = queryAll(m.container, '.lc-agent-card').length
        assert.ok(visible < 70, 'the measured stage bounds the cards')
        assertElementExists(m.container, '[data-agent="step-0"]')
        assertElementCount(m.container, '[data-agent="step-60"]', 0)
        scrollTop = 10600
        await act(async () => {
          stage.dispatchEvent(new Event('scroll'))
        })
        await act(async () => {
          for (const frame of frames.splice(0)) frame(0)
        })
        assertElementExists(m.container, '[data-agent="step-60"]', 'a deep card appears after scrolling')
        assertElementCount(m.container, '[data-agent="step-0"]', 0)
        await m.unmount()
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })

  describe('AgentGraph — narrow inspector', () => {
    test('the stacked rule declares border-box sizing', () => {
      const css = readFileSync(join(process.cwd(), 'src/client/styles/agentGraph.css'), 'utf8')
      const stackedRule = css.match(/@container lc-card[^{]*\{[\s\S]*?\.lc-agents-inspector\.lc-inspector\s*\{([^}]*)\}/)
      assert.ok(stackedRule, 'the stacked container block still sizes the inspector')
      assert.match(stackedRule[1], /(?:^|;)\s*width:\s*100%\s*(?=;|$)/)
      assert.match(stackedRule[1], /(?:^|;)\s*box-sizing:\s*border-box\s*(?=;|$)/)
    })
  })
})

describe('errorBoundary', () => {
  const kit = makeKit()
  const ErrorBoundary = makeErrorBoundary(kit.t)

  let consoleSpy: { mockRestore: () => void } | null = null
  let silenceErrors: (() => void) | null = null

  afterEach(() => {
    consoleSpy?.mockRestore()
    consoleSpy = null
    silenceErrors?.()
    silenceErrors = null
  })

  function silenceRenderErrors(): void {
    consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    silenceErrors = silenceWindowErrors()
  }

  describe('ErrorBoundary', () => {
    test('passes children through when nothing throws', async () => {
      const m = await mount(h(ErrorBoundary, {}, h('div', { className: 'healthy' }, 'all good')))
      assert.equal(text(m.container), 'all good')
      await m.unmount()
    })

    test('a render error degrades to the error card; Retry resumes a healthy child', async () => {
      silenceRenderErrors()
      let shouldThrow = true
      function Bomb() {
        if (shouldThrow) throw new Error('kaboom')
        return h('div', { className: 'healthy' }, 'recovered')
      }
      const m = await mount(h(ErrorBoundary, {}, h(Bomb, {})))
      const card = query(m.container, '.lc-error')
      assert.ok(text(card).includes('Failed to read context data:'))
      assertElementText(card, '.lc-error-msg', 'kaboom')
      const retry = query(card, '.lc-error-retry')
      assert.equal(retry.textContent, 'Retry')
      shouldThrow = false
      await click(retry)
      assert.equal(text(m.container), 'recovered')
      await m.unmount()
    })

    test('a non-Error throw is stringified into the card', async () => {
      silenceRenderErrors()
      function Bomb(): never {
        throw 'string failure'
      }
      const m = await mount(h(ErrorBoundary, {}, h(Bomb, {})))
      assertElementText(m.container, '.lc-error-msg', 'string failure')
      await m.unmount()
    })
  })
})

describe('escapeClose', () => {
  function Overlay(props: { active: boolean; onClose: () => void; restore?: boolean }): ReactElement {
    useEscapeClose(props.active, props.onClose, props.restore)
    return h('div', { className: 'overlay' })
  }

  function field(tag: 'input' | 'textarea', marked: boolean, value: string): HTMLInputElement | HTMLTextAreaElement {
    const el = document.createElement(tag)
    if (marked) el.dataset.lcClearable = ''
    el.value = value
    document.body.append(el)
    return el
  }

  describe('useEscapeClose', () => {
    test('Escape yields to a marked field with typed content', async () => {
      const closes: string[] = []
      const m = await mount(h(Overlay, { active: true, onClose: () => closes.push('close') }))
      const markedInput = field('input', true, 'x')
      const filled = await press(markedInput, { key: 'Escape' })
      assert.deepEqual(closes, [], 'the field keeps the key so it can clear itself')
      assert.equal(filled.ev.defaultPrevented, false, 'the field handler owns preventDefault, not the overlay')
      assert.equal(filled.reachedDocument, true)

      markedInput.value = ''
      const empty = await press(markedInput, { key: 'Escape' })
      assert.deepEqual(closes, ['close'], 'an empty field lets the overlay close')
      assert.equal(empty.reachedDocument, false, 'the overlay consumes the close it performs')

      const plainInput = field('input', false, 'x')
      await press(plainInput, { key: 'Escape' })
      assert.equal(closes.length, 2, 'an unmarked field never withholds the overlay close')

      const markedArea = field('textarea', true, 'x')
      await press(markedArea, { key: 'Escape' })
      assert.equal(closes.length, 2, 'a marked textarea with content keeps the key too')

      markedInput.value = 'x'
      const modified = await press(markedInput, { key: 'Escape', shiftKey: true })
      assert.equal(closes.length, 2, 'a modified Escape is not the dismiss gesture')
      assert.equal(modified.reachedDocument, true)

      const composing = await press(markedInput, { key: 'Escape', isComposing: true })
      assert.equal(closes.length, 2, 'composition keeps Escape with the IME')
      assert.equal(composing.ev.defaultPrevented, false, 'the IME default action survives')
      assert.equal(composing.reachedDocument, false, 'the overlay does not let the key leak to the harness')

      await keydown('Escape')
      assert.equal(closes.length, 3, 'a window-level Escape still closes')

      markedInput.remove()
      plainInput.remove()
      markedArea.remove()
      await m.unmount()
    })

    test('only the topmost open layer consumes Escape', async () => {
      const closes: string[] = []
      function Layers(props: { outer: boolean; inner: boolean }): ReactElement {
        useEscapeClose(props.outer, () => closes.push('outer'))
        useEscapeClose(props.inner, () => closes.push('inner'))
        return h('div')
      }
      const m = await mount(h(Layers, { outer: true, inner: true }))
      try {
        await keydown('Escape')
        assert.deepEqual(closes, ['inner'])
        await m.update(h(Layers, { outer: true, inner: false }))
        await keydown('Escape')
        assert.deepEqual(closes, ['inner', 'outer'])
      } finally {
        await m.unmount()
      }
    })

    test('a layer restores the pre-open focus on close unless it opted out', async () => {
      const trigger = document.createElement('button')
      document.body.append(trigger)
      trigger.focus()
      const closes: string[] = []
      const m = await mount(h(Overlay, { active: true, onClose: () => closes.push('close') }))
      try {
        await keydown('Escape')
        assert.deepEqual(closes, ['close'])
        await m.update(h(Overlay, { active: false, onClose: () => closes.push('close') }))
        assert.equal(document.activeElement, trigger, 'the Escape close restores focus')

        await m.update(h(Overlay, { active: true, onClose: () => closes.push('close'), restore: false }))
        const other = field('input', false, '')
        other.focus()
        await m.update(h(Overlay, { active: false, onClose: () => closes.push('close'), restore: false }))
        assert.equal(document.activeElement, other, 'an opted-out layer leaves focus alone')
        other.remove()
      } finally {
        await m.unmount()
        trigger.remove()
      }
    })
  })
})
