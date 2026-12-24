// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement as h } from 'react'
import { describe, test } from 'vitest'
import { Donut } from '../../../src/client/components/donut'
import { makeStatsTiming } from '../../../src/client/components/statsTiming'
import { makeStatsTokens } from '../../../src/client/components/statsTokens'
import { type TimingSpan, type TimingTotals, type ContextBreakdown, type Snapshot, type TokenUsage } from '../../../src/shared/types'
import {
  assertElementHasClasses,
  assertElementCount,
  assertElementExists,
  assertElementText,
  assertElementTexts,
  textsOfElements,
  makeKit,
  mount,
  query,
  queryAll,
  text,
  hover,
  unhover,
} from '../helpers/kit'
import { SPANS, TURN_REQUESTS, rowOf, timeOf } from './statsFixtures'

describe('statsTiming', () => {
  const kit = makeKit()
  const StatsTiming = makeStatsTiming(kit, Donut)

  const TIMING: TimingTotals = {
    wallMs: 600_000,
    ttftMs: 100_000,
    genMs: 140_000,
    calls: 10,
    toolsMs: 300_000,
    toolCalls: 25,
    tools: { bash: { calls: 15, ms: 200_000 }, read: { calls: 8, ms: 80_000 } },
  }

  function rowOf(container: HTMLElement, i: number): { pct: string; label: string; count: string; dim: boolean } {
    const row = queryAll(container, '.lc-sl-row')[i]
    return {
      pct: row.querySelector('.lc-sl-pct')?.textContent ?? '',
      label: row.querySelector('.lc-sl-label')?.textContent ?? '',
      count: row.querySelector('.lc-sl-sub')?.textContent ?? '',
      dim: row.className.includes('lc-sl-row-dim'),
    }
  }

  function pctSum(container: HTMLElement): number {
    return queryAll(container, '.lc-sl-pct').reduce((sum, n) => sum + Number.parseFloat(n.textContent ?? '0'), 0)
  }

  describe('StatsTiming', () => {
    test('absent timing keeps the zero slot layout; a zero-with-live-call timing renders every slot dimmed', async () => {
      for (const timing of [null, { wallMs: 0, ttftMs: 0, genMs: 0, calls: 0, toolsMs: 0, toolCalls: 0, tools: {} }] as const) {
        const m = await mount(h(StatsTiming, { timing }))
        assert.ok(!text(m.container).includes('No timing data yet'), 'the zero layout replaces the empty claim')
        assertElementCount(m.container, '.lc-sl-row', 4, 'every timing slot stays laid out at zero')
        assert.ok(queryAll(m.container, '.lc-sl-row').every(r => r.className.includes('lc-sl-row-dim')))
        assertElementText(m.container, '.lc-donut-center b', '—')
        assertElementCount(m.container, '.lc-tstrip', 0, 'a settled session paints no strip frame')
        await m.unmount()
      }
      const awaiting = await mount(h(StatsTiming, { timing: null, reserve: true }))
      assertElementExists(awaiting.container, '.lc-tstrip', 'the pending card reserves the strip height')
      assertElementCount(awaiting.container, '.lc-tstrip-seg', 0)
      assertElementTexts(awaiting.container, '.lc-sl-sub', ['—', '—', '—', '—'], 'unknown counts stay dashes')
      await awaiting.unmount()
      const zero = await mount(h(StatsTiming, { timing: { wallMs: 0, ttftMs: 0, genMs: 0, calls: 2, toolsMs: 0, toolCalls: 0, tools: {} } }))
      assertElementTexts(zero.container, '.lc-sl-label', ['TTFT', 'LLM Gen', 'Tool runs', 'Overhead'])
      assert.ok(queryAll(zero.container, '.lc-sl-row').every(r => r.className.includes('lc-sl-row-dim')))
      assertElementText(zero.container, '.lc-donut-center b', '—')
      await zero.unmount()
    })

    test('the donut center shows the wall total; rows lead with shares', async () => {
      const m = await mount(h(StatsTiming, { timing: TIMING }))
      assert.ok(text(m.container).includes('Timing Stats'))
      assertElementText(m.container, '.lc-donut-center b', '10m0s')
      assertElementText(m.container, '.lc-donut-center span', 'Active Time')
      assert.deepEqual(rowOf(m.container, 0), { pct: '16.7%', label: 'TTFT', count: '1m40s · 10 calls', dim: false })
      assert.deepEqual(rowOf(m.container, 1), { pct: '23.3%', label: 'LLM Gen', count: '2m20s', dim: false })
      assert.deepEqual(rowOf(m.container, 2), { pct: '50.0%', label: 'Tool runs', count: '5m0s · 25 runs', dim: false })
      assert.deepEqual(rowOf(m.container, 3), { pct: '10.0%', label: 'Overhead', count: '1m0s', dim: false })
      assert.ok(Math.abs(pctSum(m.container) - 100) < 0.05, `rows must sum to 100%: ${pctSum(m.container)}`)
      assertElementCount(m.container, '.lc-donut circle', 4)
      assertElementCount(m.container, '.lc-sl-row', 4)
      await m.unmount()

      const zh = await mount(h(makeStatsTiming(makeKit('zh'), Donut), { timing: TIMING }))
      assert.ok(text(zh.container).includes('耗时统计'))
      await zh.unmount()
    })

    test('linked hover highlights cross-card without strip tips or center changes; non-pop cards skip pop styling', async () => {
      const linked = await mount(h(StatsTiming, { timing: TIMING, spans: SPANS, linkKey: 'reasoning' }))
      const card = query(linked.container, '.lc-stat-pop')
      assert.equal(card.getAttribute('data-link'), '1')
      assertElementText(card, '.lc-donut-center b', '10m0s')
      assertElementHasClasses(card, '.lc-tstrip-bar', ['lc-tstrip-dim'])
      assert.ok(queryAll(card, '.lc-tstrip-seg-on').length > 0)
      assert.ok(!query(card, '.lc-bar-tip').className.includes('lc-bar-tip-on'))
      await linked.unmount()

      const idle = await mount(h(StatsTiming, { timing: TIMING, spans: SPANS, linkKey: 'reasoning', popHover: false }))
      assert.equal(idle.container.querySelector('.lc-stat-pop'), null)
      assert.equal(query(idle.container, '.lc-card').getAttribute('data-link'), null)
      assert.ok(!query(idle.container, '.lc-bar-tip').className.includes('lc-bar-tip-on'))
      await idle.unmount()

      const row = await mount(h(StatsTiming, { timing: TIMING, spans: SPANS }))
      await hover(queryAll(row.container, '.lc-sl-row')[0])
      assert.equal(query(row.container, '.lc-stat-pop').getAttribute('data-link'), null)
      assertElementHasClasses(row.container, '.lc-tstrip-bar', ['lc-tstrip-dim'])
      assert.ok(!query(row.container, '.lc-bar-tip').className.includes('lc-bar-tip-on'))
      await unhover(query(row.container, '.lc-sl'))
      await row.unmount()
    })

    test('parallel tool overlap: the busy union prices once; the per-call sum never inflates the share', async () => {
      const timing: TimingTotals = { wallMs: 100_000, ttftMs: 25_000, genMs: 35_000, calls: 2, toolsMs: 200_000, toolBusyMs: 40_000, toolCalls: 9, tools: { bash: { calls: 9, ms: 200_000 } } }
      const m = await mount(h(StatsTiming, { timing }))
      assert.deepEqual(rowOf(m.container, 2), { pct: '40.0%', label: 'Tool runs', count: '40.0s · 9 runs', dim: false })
      assert.deepEqual(rowOf(m.container, 3), { pct: '0.0%', label: 'Overhead', count: '—', dim: true })
      assert.ok(Math.abs(pctSum(m.container) - 100) < 0.05, `rows must sum to 100%: ${pctSum(m.container)}`)
      const rows = queryAll(m.container, '.lc-sl-row')
      const tip = rows[2].getAttribute('title') ?? ''
      assert.ok(tip.includes('3m20s'), `the overlapped per-call sum stays discoverable: ${tip}`)
      await hover(rows[2])
      assert.ok(rows[2].className.includes('lc-sl-row-on'))
      assertElementHasClasses(m.container, '.lc-donut', ['lc-donut-dim'])
      assert.ok((queryAll(m.container, '.lc-donut-seg')[2]?.getAttribute('class') ?? '').includes('lc-donut-seg-on'))
      await hover(rows[3])
      assert.ok(rows[3].className.includes('lc-sl-row-on'))
      assert.ok(!query(m.container, '.lc-donut').className.includes('lc-donut-dim'))
      await m.unmount()
    })

    test('a pre-field row clamps only its ring and displays the per-call tool sum', async () => {
      const timing: TimingTotals = { wallMs: 100_000, ttftMs: 25_000, genMs: 35_000, calls: 2, toolsMs: 200_000, toolCalls: 9, tools: { bash: { calls: 9, ms: 200_000 } } }
      const m = await mount(h(StatsTiming, { timing }))
      assert.deepEqual(rowOf(m.container, 2), { pct: '40.0%', label: 'Tool runs', count: '3m20s · 9 runs', dim: false })
      assert.deepEqual(rowOf(m.container, 3), { pct: '0.0%', label: 'Overhead', count: '—', dim: true })
      await m.unmount()
    })

    test('a hostile no-wall timing keeps the measured slices beside the idle slots', async () => {
      const timing: TimingTotals = { wallMs: 0, ttftMs: 5_000, genMs: 0, calls: 3, toolsMs: 0, toolCalls: 1, tools: { bash: { calls: 1, ms: 0 } } }
      const m = await mount(h(StatsTiming, { timing }))
      assertElementText(m.container, '.lc-donut-center b', '—')
      assertElementCount(m.container, '.lc-sl-row', 4)
      assert.deepEqual(rowOf(m.container, 0), { pct: '—', label: 'TTFT', count: '5.0s · 3 calls', dim: false })
      assert.deepEqual(rowOf(m.container, 1), { pct: '—', label: 'LLM Gen', count: '—', dim: true })
      assert.deepEqual(rowOf(m.container, 2), { pct: '—', label: 'Tool runs', count: '1 runs', dim: true })
      assert.deepEqual(rowOf(m.container, 3), { pct: '—', label: 'Overhead', count: '—', dim: true })
      await m.unmount()
    })

    test('zero slices stay visible and dimmed; every category keeps its slot', async () => {
      const timing: TimingTotals = { wallMs: 532, ttftMs: 480, genMs: 52, reasoningMs: 0, textMs: 52, toolArgMs: 0, calls: 1, toolsMs: 0, toolCalls: 0, tools: {} }
      const m = await mount(h(StatsTiming, { timing }))
      const labels = textsOfElements(m.container, '.lc-sl-label')
      assert.deepEqual(labels, ['TTFT', 'Reasoning', 'Answers', 'Tool args', 'Tool runs', 'Overhead'])
      assertElementCount(m.container, '.lc-donut-seg', 2)
      assert.deepEqual(rowOf(m.container, 1), { pct: '0.0%', label: 'Reasoning', count: '—', dim: true })
      assert.deepEqual(rowOf(m.container, 2), { pct: '9.8%', label: 'Answers', count: '52ms', dim: false })
      assert.deepEqual(rowOf(m.container, 4), { pct: '0.0%', label: 'Tool runs', count: '0 runs', dim: true })
      assert.deepEqual(rowOf(m.container, 5), { pct: '0.0%', label: 'Overhead', count: '—', dim: true })
      await m.unmount()
    })

    test('idle time prices out of the shares and the center, and the overhead slot absorbs the remainder', async () => {
      const timing: TimingTotals = { ...TIMING, idleMs: 200_000 }
      const m = await mount(h(StatsTiming, { timing }))
      assertElementText(m.container, '.lc-donut-center b', '6m40s')
      assert.deepEqual(rowOf(m.container, 0), { pct: '25.0%', label: 'TTFT', count: '1m40s · 10 calls', dim: false })
      assert.deepEqual(rowOf(m.container, 1), { pct: '35.0%', label: 'LLM Gen', count: '2m20s', dim: false })
      assert.deepEqual(rowOf(m.container, 2), { pct: '40.0%', label: 'Tool runs', count: '5m0s · 25 runs', dim: false })
      assert.deepEqual(rowOf(m.container, 3), { pct: '0.0%', label: 'Overhead', count: '—', dim: true })
      assert.ok(Math.abs(pctSum(m.container) - 100) < 0.05, `rows must sum to 100%: ${pctSum(m.container)}`)
      await m.unmount()
    })
  })

  describe('StatsTiming — the generation split', () => {
    const SPLIT: TimingTotals = {
      wallMs: 600_000,
      ttftMs: 100_000,
      genMs: 140_000,
      reasoningMs: 90_000,
      textMs: 30_000,
      toolArgMs: 20_000,
      calls: 10,
      toolsMs: 300_000,
      toolCalls: 25,
      tools: { bash: { calls: 15, ms: 200_000 } },
    }

    test('the model slice expands into thinking / answer / tool args', async () => {
      const m = await mount(h(StatsTiming, { timing: SPLIT }))
      assertElementCount(m.container, '.lc-sl-row', 6)
      assert.deepEqual(rowOf(m.container, 0), { pct: '16.7%', label: 'TTFT', count: '1m40s · 10 calls', dim: false })
      assert.deepEqual(rowOf(m.container, 1), { pct: '15.0%', label: 'Reasoning', count: '1m30s', dim: false })
      assert.deepEqual(rowOf(m.container, 2), { pct: '5.0%', label: 'Answers', count: '30.0s', dim: false })
      assert.deepEqual(rowOf(m.container, 3), { pct: '3.3%', label: 'Tool args', count: '20.0s', dim: false })
      assert.deepEqual(rowOf(m.container, 4), { pct: '50.0%', label: 'Tool runs', count: '5m0s · 25 runs', dim: false })
      assert.deepEqual(rowOf(m.container, 5), { pct: '10.0%', label: 'Overhead', count: '1m0s', dim: false })
      assertElementCount(m.container, '.lc-donut circle', 6)
      await m.unmount()
    })

    test('decode slices never borrow call counts; their own block tallies qualify them; absent tallies render duration alone', async () => {
      const borrowed = await mount(h(StatsTiming, { timing: { ...SPLIT, calls: 236, toolCalls: 302 } }))
      const sub = (i: number): string => queryAll(borrowed.container, '.lc-sl-sub')[i]?.textContent ?? ''
      assert.equal(sub(0), '1m40s · 236 calls', 'TTFT keeps its per-call count')
      for (const i of [1, 2, 3])
        assert.deepEqual(
          ['236 calls', '302'].filter(token => sub(i).includes(token)),
          [],
          `decode row ${i} must not borrow a call or tool count: ${sub(i)}`,
        )
      assert.equal(sub(4), '5m0s · 302 runs', 'tools keep their own per-run count')
      await borrowed.unmount()

      const folded = await mount(h(StatsTiming, { timing: { ...SPLIT, reasoningBlocks: 14, textBlocks: 5, toolArgBlocks: 26 } }))
      assert.deepEqual(rowOf(folded.container, 1), { pct: '15.0%', label: 'Reasoning', count: '1m30s · 14 blocks', dim: false })
      assert.deepEqual(rowOf(folded.container, 2), { pct: '5.0%', label: 'Answers', count: '30.0s · 5 blocks', dim: false })
      assert.deepEqual(rowOf(folded.container, 3), { pct: '3.3%', label: 'Tool args', count: '20.0s · 26 blocks', dim: false })
      await folded.unmount()

      for (const counts of [{ reasoningBlocks: 0 }, {}]) {
        const m = await mount(h(StatsTiming, { timing: { ...SPLIT, ...counts } }))
        assert.equal(rowOf(m.container, 1).count, '1m30s', JSON.stringify(counts))
        await m.unmount()
      }
    })

    test('a hostile bucket total exceeding the generation window clamps only the shares, never the measured figures', async () => {
      const timing: TimingTotals = { ...SPLIT, reasoningMs: 400_000, textMs: 100_000, toolArgMs: 0 }
      const m = await mount(h(StatsTiming, { timing }))
      assert.deepEqual(rowOf(m.container, 0), { pct: '16.7%', label: 'TTFT', count: '1m40s · 10 calls', dim: false })
      assert.deepEqual(rowOf(m.container, 1), { pct: '23.3%', label: 'Reasoning', count: '6m40s', dim: false })
      assert.deepEqual(rowOf(m.container, 2), { pct: '0.0%', label: 'Answers', count: '1m40s', dim: false })
      assert.deepEqual(rowOf(m.container, 3), { pct: '0.0%', label: 'Tool args', count: '—', dim: true })
      assert.deepEqual(rowOf(m.container, 4), { pct: '50.0%', label: 'Tool runs', count: '5m0s · 25 runs', dim: false })
      assert.deepEqual(rowOf(m.container, 5), { pct: '10.0%', label: 'Overhead', count: '1m0s', dim: false })
      assert.ok(Math.abs(pctSum(m.container) - 100) < 0.05, `rows must sum to 100%: ${pctSum(m.container)}`)
      await m.unmount()
    })
  })

  describe('StatsTiming — the throughput figure', () => {
    const paired: TimingTotals = { ...TIMING, speedTokens: 12_345, speedMs: 42_720 }

    test('the output-speed figure: paired renders tok/s (one decimal under 10), unpaired or hostile renders none', async () => {
      const m = await mount(h(StatsTiming, { timing: paired }))
      const rate = query(m.container, '.lc-card-rate')
      assert.equal(rate?.textContent, 'TPS 289 tok/s', '12345 tokens over 42.72s')
      assert.ok(rate?.getAttribute('title')?.includes('Output speed (TPS)'))
      await m.unmount()

      const slow = await mount(h(StatsTiming, { timing: { ...TIMING, speedTokens: 26, speedMs: 10_000 } }))
      assertElementText(slow.container, '.lc-card-rate', 'TPS 2.6 tok/s')
      await slow.unmount()

      for (const timing of [
        TIMING,
        { ...TIMING, speedTokens: 500, speedMs: 0 },
        { ...TIMING, speedTokens: Number.NaN, speedMs: 1_000 },
        { ...TIMING, speedTokens: -5, speedMs: 1_000 },
      ] as TimingTotals[]) {
        const bare = await mount(h(StatsTiming, { timing }))
        assertElementCount(bare.container, '.lc-card-rate', 0, JSON.stringify(timing.speedTokens))
        await bare.unmount()
      }
    })
  })

  describe('StatsTiming — the session-time strip', () => {
    const SPLIT: TimingTotals = {
      wallMs: 600_000,
      ttftMs: 100_000,
      genMs: 140_000,
      reasoningMs: 90_000,
      textMs: 30_000,
      toolArgMs: 20_000,
      calls: 10,
      toolsMs: 300_000,
      toolCalls: 25,
      tools: { bash: { calls: 15, ms: 200_000 } },
    }
    test('an absent or empty spans collection keeps the strip frame while pending and drops it once settled', async () => {
      const collections: (TimingSpan[] | undefined)[] = [undefined, []]
      for (const spans of collections) {
        const settled = await mount(h(StatsTiming, { timing: TIMING, spans }))
        assertElementCount(settled.container, '.lc-sl-row', 4, 'the rows still render')
        assertElementCount(settled.container, '.lc-tstrip', 0, 'a settled read paints no frame')
        await settled.unmount()
        const pending = await mount(h(StatsTiming, { timing: TIMING, spans, reserve: true }))
        assertElementCount(pending.container, '.lc-tstrip', 1, 'the frame reserves the strip height')
        assertElementCount(pending.container, '.lc-tstrip-seg', 0)
        await pending.unmount()
      }
    })

    test('the strip/donut/legend hover link works in both directions: a band lights its arc and row, a row lights the spans without a tip', async () => {
      const m = await mount(h(StatsTiming, { timing: SPLIT, spans: SPANS }))
      const segs = queryAll(m.container, '.lc-tstrip-seg')
      await hover(segs[3])
      const tip = query(m.container, '.lc-bar-tip')
      assert.ok(tip.className.includes('lc-bar-tip-on'))
      assert.equal(tip.textContent, `Tool runs 15.0s · ${timeOf(26_000)}`)
      assert.ok(segs[3].className.includes('lc-tstrip-seg-on'))
      assertElementHasClasses(m.container, '.lc-donut', ['lc-donut-dim'])
      assert.ok((queryAll(m.container, '.lc-donut-seg')[4]?.getAttribute('class') ?? '').includes('lc-donut-seg-on'))
      assert.ok(queryAll(m.container, '.lc-sl-row')[4].className.includes('lc-sl-row-on'))
      await m.unmount()

      const mirror = await mount(h(StatsTiming, { timing: SPLIT, spans: SPANS }))
      const rows = queryAll(mirror.container, '.lc-sl-row')
      await hover(rows[1])
      assertElementHasClasses(mirror.container, '.lc-tstrip-bar', ['lc-tstrip-dim'])
      const on = queryAll(mirror.container, '.lc-tstrip-seg-on')
      assert.equal(on.length, 1)
      assert.equal(on[0], queryAll(mirror.container, '.lc-tstrip-seg')[1])
      assert.equal(query(mirror.container, '.lc-bar-tip').getAttribute('class'), 'lc-tip lc-bar-tip')
      await mirror.unmount()
    })

    test('the strip fuses to the card bottom: its readout leads the band and the footer bleeds through the card padding', async () => {
      const m = await mount(h(StatsTiming, { timing: TIMING, spans: SPANS }))
      const card = query(m.container, '.lc-timing-card')
      assert.ok(card.className.includes('lc-card'), 'the timing card is a card')
      const strip = query(card, '.lc-tstrip')
      assert.equal(strip.children[0].className, 'lc-tstrip-axis')
      assert.equal(strip.children[1].className, 'lc-tstrip-wrap')
      await m.unmount()

      const pending = await mount(h(StatsTiming, { timing: null, reserve: true }))
      const reserved = query(pending.container, '.lc-tstrip')
      assert.equal(reserved.children[0].className, 'lc-tstrip-axis')
      assert.equal(reserved.children[1].className, 'lc-tstrip-wrap')
      await pending.unmount()

      const css = readFileSync(join(process.cwd(), 'src/client/styles/stats.css'), 'utf8')
      assert.match(css, /\.lc-col-donut:has\(> \.lc-tstrip\)\s*\{\s*padding-bottom:\s*0;/, 'the strip owns the card bottom')
      assert.match(css, /body:not\(\[data-ds-dark-theme\]\) \.lc-root \.lc-col-donut:has\(> \.lc-tstrip\)\s*\{\s*padding-bottom:\s*0;/, 'the light card keeps the same flush edge')
      assert.match(css, /\.lc-tstrip\s*\{[^}]*margin:\s*4px -8px 0;/, 'the footer bleeds through the horizontal padding with a tight gap above')
      assert.match(css, /\.lc-tstrip-bar\s*\{[^}]*height:\s*8px;/, 'the composition band stays a thin 8px edge')
      assert.match(
        css,
        /\.lc-stat-pop \.lc-tstrip-bar\s*\{[^}]*clip-path:\s*inset\(-12px 0px 0px 0px round 4px 4px 9px 9px\)/,
        'strip pop clips bottom corners to the card curve while leaving 12px upward room',
      )
      assert.match(css, /body:not\(\[data-ds-dark-theme\]\) \.lc-stat-pop \.lc-tstrip-bar\s*\{[^}]*round 4px 4px 11px 11px/, 'light strip pop keeps the light card bottom radius')
      assert.match(css, /\.lc-stat-pop \.lc-tstrip-axis\s*\{[^}]*z-index:\s*1;/, 'strip axis and turn ticks stack above the expanded bar hit box')
      assert.match(
        css,
        /\.lc-stat-pop \.lc-tstrip-dim \.lc-tstrip-seg-on\s*\{[^}]*height:\s*10px;[^}]*border-radius:\s*2px 2px 0 0;/,
        'the pop-up strip bands rise to a shared 10px height with soft top corners',
      )
      assert.match(css, /\.lc-stat-pop \.lc-tstrip-dim \.lc-tstrip-gradient-hot\s*\{[^}]*height:\s*10px;/, 'dense gradient strips rise to the same 10px height')
      assert.match(css, /\.lc-stat-pop \.lc-tstrip-seg\s*\{[^}]*height 0\.25s var\(--ds-ease-in-out/, 'strip bar height animates with an ease-in-out curve')
      assert.match(css, /\.lc-stat-pop \.lc-tstrip-gradient\s*\{[^}]*height 0\.25s var\(--ds-ease-in-out/, 'dense strip height animates with the same ease-in-out curve')
      assert.match(css, /@keyframes lc-stat-pop-bar-in\s*\{\s*from\s*\{\s*height:\s*8px;\s*\}\s*to\s*\{\s*height:\s*10px;\s*\}\s*\}/, 'dense hot layer animates from 8px to 10px')
      assert.match(css, /\.lc-stat-pop \.lc-tstrip-dim \.lc-tstrip-gradient-base\s*\{[^}]*opacity:\s*0\.22;/, 'dense gradient base dims to the same 0.22')
      assert.doesNotMatch(css, /\.lc-stat-pop[^\n{]*data-link="1"[^\n{]*\.lc-tstrip-seg-on\s*\{[^}]*height:/, 'cross-linked cards share the exact same strip bar height')
      assert.ok(!css.includes('\n\n'), 'stats.css keeps one rule per line with no blank lines')
      assert.doesNotMatch(css, /\.lc-tstrip-turnband|\.lc-tstrip-turnnum/, 'no visible turn numerals are rendered')
      assert.doesNotMatch(css, /\.lc-tstrip-tick::before/, 'the quartile labels no longer own notches')
    })

    test('requests turn metadata reaches the strip as boundary ticks', async () => {
      const m = await mount(h(StatsTiming, { timing: TIMING, spans: SPANS, requests: TURN_REQUESTS }))
      assertElementCount(m.container, '.lc-tstrip-turn', 2)
      await m.unmount()
    })
  })
})

describe('statsTokens', () => {
  const kit = makeKit()
  const StatsTokens = makeStatsTokens(kit, Donut)

  const CURRENT: Snapshot['current'] = { system: 200, tools: 100, user: 300, inject: 100, skill: 0, assistant: 200, tool: 100, total: 1000 }
  const USAGE: TokenUsage = { uncachedInputTokens: 300, outputTokens: 50, cacheReadTokens: 100, cacheWriteTokens: 0 }

  describe('StatsTokens', () => {
    test('the donut center is the chat line total; rows split it by composition', async () => {
      const m = await mount(h(StatsTokens, { usage: USAGE, current: CURRENT, breakdown: null }))
      assertElementText(m.container, '.lc-donut-center b', '450')
      assertElementText(m.container, '.lc-donut-center span', 'Usage')
      assertElementCount(m.container, '.lc-sl-row', 5)
      const expected = [
        { pct: '17.8%', label: 'System Prompt', count: '≈80' },
        { pct: '8.9%', label: 'Tool Schemas', count: '≈40' },
        { pct: '26.7%', label: 'User Messages', count: '≈120' },
        { pct: '8.9%', label: 'Injected Context', count: '≈40' },
        { pct: '37.8%', label: 'Tool Calls', count: '≈170' },
      ]
      expected.forEach((row, i) => {
        assert.deepEqual(rowOf(m.container, i), row)
      })
      await m.unmount()

      const zh = await mount(h(makeStatsTokens(makeKit('zh'), Donut), { usage: USAGE, current: CURRENT, breakdown: null }))
      assertElementText(zh.container, '.lc-card-title-text', 'Token 统计')
      await zh.unmount()

      const sparse: Snapshot['current'] = { system: 100, tools: 0, user: 300, inject: 0, skill: 0, assistant: 0, tool: 0, total: 400 }
      const sparseMount = await mount(h(StatsTokens, { usage: USAGE, current: sparse, breakdown: null }))
      assertElementCount(sparseMount.container, '.lc-sl-row', 3)
      assert.deepEqual(rowOf(sparseMount.container, 0), { pct: '22.2%', label: 'System Prompt', count: '≈100' })
      assert.deepEqual(rowOf(sparseMount.container, 1), { pct: '66.7%', label: 'User Messages', count: '≈300' })
      assert.deepEqual(rowOf(sparseMount.container, 2), { pct: '11.1%', label: 'Tool Calls', count: '≈50' })
      await sparseMount.unmount()
    })

    test('the Tool Calls and Answers rows explain their scope in the tooltip', async () => {
      const toolTip =
        'What Tool Calls counts:\n• Call names and arguments, replayed in the prompt and generated in the output\n• Tool results: everything the tools returned\nExcludes model replies and reasoning; tool schemas are counted separately.'
      const answersTip = 'What Answers counts:\n• Reply prose replayed in the prompt\n• Reply prose generated in the output\nExcludes reasoning, tool-call arguments, and tool results.'
      const zhToolTip = '工具调用统计的内容：\n• 调用名称与参数：提示词中重放的 + 输出中生成的\n• 工具结果：工具返回的全部内容\n不含模型回复正文与模型思考；工具定义单独统计。'
      const zhAnswersTip = '模型回复统计的内容：\n• 提示词中重放的模型回复正文\n• 输出中生成的模型回复正文\n不含模型思考、工具调用参数与工具结果。'
      const withAnswers: Snapshot['current'] = { ...CURRENT, assistantAnswerTokens: 50 }

      for (const [kitFor, labels, tips, answerRow] of [
        [kit, ['Tool Calls', 'Answers'], [toolTip, answersTip], { pct: '28.9%', label: 'Answers', count: '≈130' }],
        [makeKit('zh'), ['工具调用', '模型回复'], [zhToolTip, zhAnswersTip], { pct: '28.9%', label: '模型回复', count: '≈130' }],
      ] as [ReturnType<typeof makeKit>, string[], string[], { pct: string; label: string; count: string }][]) {
        const Tokens = makeStatsTokens(kitFor, Donut)
        const m = await mount(h(Tokens, { usage: USAGE, current: withAnswers, breakdown: null, generatedAnswerTokens: 10 }))
        const rows = queryAll(m.container, '.lc-sl-row')
        for (const [i, label] of labels.entries()) {
          const row = rows.find(r => r.querySelector('.lc-sl-label')?.textContent === label)
          assert.equal(row?.getAttribute('title'), tips[i])
          assert.equal(row?.querySelector('.lc-sl-label')?.getAttribute('title'), tips[i])
        }
        assert.deepEqual(rowOf(m.container, 5), answerRow)
        await m.unmount()
      }
    })

    test('the thinking slice splits the assistant bucket and the generated output, in both locales', async () => {
      const current: Snapshot['current'] = { system: 100, tools: 0, user: 0, inject: 0, skill: 0, assistant: 100, assistantReasoning: 60, assistantCallTokens: 40, tool: 0, total: 200 }
      const usage: TokenUsage = { uncachedInputTokens: 200, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 }
      const m = await mount(h(StatsTokens, { usage, current, breakdown: null, generatedReasoning: 40, generatedCallTokens: 60 }))
      assertElementText(m.container, '.lc-donut-center b', '300')
      assert.deepEqual(rowOf(m.container, 1), { pct: '33.3%', label: 'Tool Calls', count: '≈100' })
      assert.deepEqual(rowOf(m.container, 2), { pct: '33.3%', label: 'Reasoning', count: '≈100' })
      await m.unmount()

      const zh = await mount(h(makeStatsTokens(makeKit('zh'), Donut), { usage, current, breakdown: null, generatedReasoning: 40, generatedCallTokens: 60 }))
      assert.deepEqual(rowOf(zh.container, 2), { pct: '33.3%', label: '模型思考', count: '≈100' })
      await zh.unmount()
    })

    test('a delivered breakdown drives the prompt-side split ratios', async () => {
      const current: Snapshot['current'] = { system: 0, tools: 0, user: 150, inject: 0, skill: 0, assistant: 150, tool: 0, total: 300 }
      const breakdown: ContextBreakdown = { systemTokens: 100, toolsTokens: 100, messageTokens: 200 }
      const usage: TokenUsage = { uncachedInputTokens: 800, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0 }
      const m = await mount(h(StatsTokens, { usage, current, breakdown }))
      assertElementText(m.container, '.lc-donut-center b', '840')
      assert.deepEqual(rowOf(m.container, 0), { pct: '23.8%', label: 'System Prompt', count: '≈200' })
      assert.deepEqual(rowOf(m.container, 1), { pct: '23.8%', label: 'Tool Schemas', count: '≈200' })
      assert.deepEqual(rowOf(m.container, 2), { pct: '23.8%', label: 'User Messages', count: '≈200' })
      assert.deepEqual(rowOf(m.container, 3), { pct: '28.6%', label: 'Tool Calls', count: '≈240' })
      assertElementCount(m.container, '.lc-sl-row', 4)
      await m.unmount()
    })

    test('hovering a legend row lights its donut segment and the row itself', async () => {
      const m = await mount(h(StatsTokens, { usage: USAGE, current: CURRENT, breakdown: null }))
      const rows = queryAll(m.container, '.lc-sl-row')
      await hover(rows[0])
      assertElementHasClasses(m.container, '.lc-donut', ['lc-donut-dim'])
      assert.ok((queryAll(m.container, '.lc-donut-seg')[0]?.getAttribute('class') ?? '').includes('lc-donut-seg-on'))
      assert.ok(rows[0].className.includes('lc-sl-row-on'))
      await unhover(rows[0])
      assert.ok(!query(m.container, '.lc-donut').className.includes('lc-donut-dim'))
      assert.ok(!rows[0].className.includes('lc-sl-row-on'))
      await m.unmount()
    })

    test('null or zero usage degrades to the matching center and zero rows with dash shares', async () => {
      const zero: TokenUsage = { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
      for (const [usage, center] of [
        [null, '—'],
        [zero, '0'],
      ] as [TokenUsage | null, string][]) {
        const m = await mount(h(StatsTokens, { usage, current: CURRENT, breakdown: null }))
        assertElementText(m.container, '.lc-donut-center b', center)
        assertElementText(m.container, '.lc-donut-center span', 'Usage')
        assertElementCount(m.container, '.lc-sl-row', 8)
        for (const row of queryAll(m.container, '.lc-sl-row')) assert.equal(row.querySelector('.lc-sl-pct')?.textContent, '—')
        const counts = textsOfElements(m.container, '.lc-sl-sub')
        assert.deepEqual(counts, ['≈0', '≈0', '≈0', '≈0', '≈0', '≈0', '≈0', '≈0'])
        assertElementExists(m.container, '.lc-donut-track', 'an all-zero ring draws the neutral track')
        await m.unmount()
      }
    })
  })

  describe('StatsTokens — the cache-hit corner figure', () => {
    test('a billed session shows its cache-hit share; an unbilled or unreported session renders no figure', async () => {
      const m = await mount(h(StatsTokens, { usage: USAGE, current: CURRENT, breakdown: null }))
      const rate = query(m.container, '.lc-card-rate')
      assert.equal(rate?.textContent, 'Cache Hit 25.00%', '100 reads over the 400 billed')
      assert.ok(rate?.getAttribute('title')?.includes('Cumulative cache-read share'))
      await m.unmount()

      const zero: TokenUsage = { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
      for (const usage of [null, zero] as (TokenUsage | null)[]) {
        const bare = await mount(h(StatsTokens, { usage, current: CURRENT, breakdown: null }))
        assertElementCount(bare.container, '.lc-card-rate', 0, JSON.stringify(usage))
        await bare.unmount()
      }
    })
  })
})
