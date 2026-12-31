// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {afterEach, beforeEach, describe, test, vi} from 'vitest'
import {resetInvalidations} from '../../../src/client/invalidation'
import {RING_COLOR} from '../../../src/shared/categories'
import {assertElementHasClasses, blur, focus, hover, pinRect, query, queryAll, unhover} from '../helpers/kit'
import {panelSummaryRaw as summaryRaw, panelSummaryValue as summaryValueFor, pinCurrentSession, stubPanelRoutes} from '../overview.fixtures'
import {makeCtx, openPanel} from './overviewPanelHarness'

beforeEach(() => {
  pinCurrentSession('a')
})

afterEach(async () => {
  resetInvalidations()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  localStorage.clear()
  await new Promise(resolve => setTimeout(resolve, 1))
})

describe('OverviewPanel stats hover link', () => {
  test('overview cards relay pointer hover across cards and keep keyboard focus local', async () => {
    stubPanelRoutes({
      summary: body => ({
        ...summaryValueFor(body),
        summary: summaryRaw({
          tokenParts: [
            {key: 'system', value: 200},
            {key: 'tools', value: 150},
            {key: 'toolCalls', value: 250},
            {key: 'thinking', value: 200},
            {key: 'answers', value: 100},
          ],
          timing: {wallMs: 100_000, ttftMs: 10_000, genMs: 60_000, reasoningMs: 30_000, textMs: 20_000, toolArgMs: 10_000, calls: 4, toolsMs: 20_000, toolBusyMs: 20_000, toolCalls: 6, tools: {}},
        }),
      }),
    })
    const {m} = await openPanel(makeCtx())
    try {
      const [tokenCard, timingCard] = queryAll(m.container, '.lc-ov-stats > .lc-card')
      assert.ok(tokenCard !== undefined && timingCard !== undefined)
      const rowOf = (card: HTMLElement, label: string): HTMLElement => {
        const row = queryAll(card, '.lc-sl-row').find(r => r.querySelector('.lc-sl-label')?.textContent === label)
        assert.ok(row !== undefined, label)
        return row
      }
      const on = (card: HTMLElement, label: string): boolean => rowOf(card, label).classList.contains('lc-sl-row-on')

      await hover(rowOf(tokenCard, 'Reasoning'))
      assert.equal(tokenCard.getAttribute('data-link'), null)
      assert.equal(timingCard.getAttribute('data-link'), '1')
      assert.ok(on(timingCard, 'Reasoning'), 'token reasoning links timing reasoning')
      assertElementHasClasses(timingCard, '.lc-donut', ['lc-donut-dim'])
      await unhover(query(tokenCard, '.lc-sl'))
      assert.equal(timingCard.getAttribute('data-link'), null)
      assert.ok(!on(timingCard, 'Reasoning'))

      await hover(rowOf(tokenCard, 'Reasoning'))
      await hover(query(tokenCard, '.lc-sl'))
      assert.equal(timingCard.getAttribute('data-link'), null, 'moving into token list blank space clears the linked card')
      assert.ok(!on(timingCard, 'Reasoning'))
      assert.ok(!query(timingCard, '.lc-donut').className.includes('lc-donut-dim'))

      await hover(rowOf(timingCard, 'Tool runs'))
      await hover(query(timingCard, '.lc-sl'))
      assert.equal(tokenCard.getAttribute('data-link'), null, 'moving into timing list blank space clears the linked card')
      assert.ok(!on(tokenCard, 'Tool Calls'))

      const thinkingArc = queryAll<SVGCircleElement>(tokenCard, '.lc-donut-seg').find(arc => arc.style.stroke === RING_COLOR.thinking)
      assert.ok(thinkingArc !== undefined)
      pinRect(query(tokenCard, '.lc-donut'), 96, 96)
      const thinkMidPct = ((200 + 150 + 250 + 100) / 900) * 100
      const thinkAngle = (thinkMidPct / 100) * Math.PI * 2
      const thinkR = 15.9155 * (96 / 42)
      await hover(thinkingArc, {clientX: 48 + thinkR * Math.sin(thinkAngle), clientY: 48 - thinkR * Math.cos(thinkAngle)})
      assert.ok(on(timingCard, 'Reasoning'), 'token donut arc hover links timing reasoning')
      await unhover(query(tokenCard, '.lc-donut'))
      assert.ok(!on(timingCard, 'Reasoning'))

      await hover(rowOf(timingCard, 'Tool runs'))
      assert.equal(tokenCard.getAttribute('data-link'), '1')
      assert.ok(on(tokenCard, 'Tool Calls'), 'timing tool runs links token tool calls')
      assert.ok(!on(tokenCard, 'Tool Schemas'), 'token tool schemas stay out of the link')
      await unhover(query(timingCard, '.lc-sl'))
      assert.equal(tokenCard.getAttribute('data-link'), null)

      await hover(rowOf(tokenCard, 'Tool Schemas'))
      assert.ok(!on(timingCard, 'Tool runs'), 'token tool schemas do not link timing tool runs')
      assert.ok(!query(timingCard, '.lc-donut').className.includes('lc-donut-dim'))
      await unhover(query(tokenCard, '.lc-sl'))

      await focus(rowOf(tokenCard, 'Reasoning'))
      assert.ok(on(tokenCard, 'Reasoning'), 'keyboard focus keeps the local highlight')
      assert.ok(!on(timingCard, 'Reasoning'), 'keyboard focus stays off the cross-card link')
      await blur(rowOf(tokenCard, 'Reasoning'))
      assert.ok(!on(tokenCard, 'Reasoning'))
    } finally {
      await m.unmount()
    }
  })
})
