// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { createElement as h } from 'react'
import { describe, test } from 'vitest'
import { RING_COLOR } from '../../../src/client/categories'
import { Donut } from '../../../src/client/components/donut'
import { makeStatsTokens } from '../../../src/client/components/statsTokens'
import { makeTokenStrip, tokenBandsOf, tokenSliceTipOf, tokenStripReservedOf } from '../../../src/client/components/tokenStrip'
import { tokenSequenceModelOf, type TokenSequenceSlice } from '../../../src/client/tokenSequence'
import {
  makeKit,
  mount,
  query,
  queryAll,
  hover,
  unhover,
  assertElementAttribute,
  assertElementCount,
  assertElementExists,
  assertElementHasClasses,
  assertElementText,
  assertElementTexts,
} from '../helpers/kit'
import { TOKEN_CURRENT, TOKEN_GENERATED, TOKEN_INPUT, TOKEN_NODES, TOKEN_REQUESTS, TOKEN_TURN_NODES, TOKEN_TURN_REQUESTS, TOKEN_USAGE } from '../helpers/tokenFixtures'

const kit = makeKit()
const Strip = makeTokenStrip(kit)
const STRIP = {
  usage: TOKEN_USAGE,
  current: TOKEN_CURRENT,
  breakdown: null,
  generatedReasoning: TOKEN_GENERATED.reasoning,
  generatedAnswerTokens: TOKEN_GENERATED.answers,
  generatedCallTokens: TOKEN_GENERATED.calls,
  nodes: TOKEN_NODES,
  requests: TOKEN_REQUESTS,
}

describe('tokenSliceTipOf', () => {
  test('formats category labels with generated, hint, and step metadata', () => {
    const tip = (slice: TokenSequenceSlice): string => tokenSliceTipOf(kit, slice)
    assert.equal(tip({ key: 'thinking', value: 1234, turn: 1, step: 4 }), 'Reasoning · Turn 1 · Step 4 ≈1.2k')
    assert.equal(tip({ key: 'thinking', value: 50, generated: true, turn: 2, step: 7 }), 'Reasoning · Generated · Turn 2 · Step 7 ≈50')
    assert.equal(tip({ key: 'toolCalls', value: 1000, hint: 'pwsh', generated: true, turn: 1, step: 1 }), 'Tool Calls · Generated · pwsh · Turn 1 · Step 1 ≈1.0k')
    assert.equal(tip({ key: 'system', value: 75 }), 'System Prompt ≈75')
    assert.equal(tip({ key: 'inject', value: 5, hint: 'AGENTS.md' }), 'Injected Context · AGENTS.md ≈5')
    assert.equal(tip({ key: 'answers', value: 5 }), 'Answers ≈5')
    assert.equal(tip({ key: 'user', value: 5, turn: 1 }), 'User Messages ≈5')
    assert.equal(tip({ key: 'user', value: 5, step: 1 }), 'User Messages ≈5')
  })
})

describe('tokenStripReservedOf', () => {
  test('reserves only while pending without a sequence for a session with steps', () => {
    assert.equal(tokenStripReservedOf('loading', false, 3), true)
    assert.equal(tokenStripReservedOf('ready', false, 3), true)
    assert.equal(tokenStripReservedOf('legacy', false, 3), false)
    assert.equal(tokenStripReservedOf('failed', false, 3), false)
    assert.equal(tokenStripReservedOf('loading', true, 3), false)
    assert.equal(tokenStripReservedOf('loading', false, 0), false)
  })
})

describe('tokenBandsOf', () => {
  test('turns slices into colored bands with their tips in order', () => {
    const bands = tokenBandsOf(kit, TOKEN_INPUT)
    const slices = tokenSequenceModelOf(TOKEN_INPUT).slices
    assert.equal(bands.length, slices.length)
    assert.equal(bands[0].key, 'system')
    assert.equal(bands[0].color, RING_COLOR.system)
    assert.ok(bands[0].tip.startsWith('System Prompt '))
    const tool = bands.find(band => band.tip.includes('pwsh'))
    assert.ok(tool !== undefined)
    assert.equal(tool.color, RING_COLOR.toolCalls)
    assert.deepEqual(tokenBandsOf(kit, { ...TOKEN_INPUT, usage: null }), [])
  })
})

describe('TokenStrip — the token sequence band', () => {
  test('packs slices by their share of the billed tokens with axis quartiles and a localized accessible name', async () => {
    const slices = tokenSequenceModelOf(TOKEN_INPUT).slices
    const total = slices.reduce((sum, slice) => sum + slice.value, 0)
    const m = await mount(h(Strip, STRIP))
    assertElementAttribute(m.container, '.lc-tstrip', 'role', 'img')
    assertElementAttribute(m.container, '.lc-tstrip', 'aria-label', kit.t('tokens.strip'))
    const segs = queryAll(m.container, '.lc-tstrip-seg')
    assert.equal(segs.length, slices.length)
    let cursor = 0
    for (const [i, slice] of slices.entries()) {
      const left = (cursor / total) * 100
      cursor += slice.value
      assert.ok(Math.abs(parseFloat(segs[i].style.left) - left) < 1e-6, `left ${slice.key}`)
      assert.ok(Math.abs(parseFloat(segs[i].style.width) - (slice.value / total) * 100) < 1e-6, `width ${slice.key}`)
      assert.equal(segs[i].style.background, RING_COLOR[slice.key])
    }
    const ticks = queryAll(m.container, '.lc-tstrip-tick')
    assert.equal(ticks[0].textContent, '0')
    assert.deepEqual(
      ticks.map(tick => tick.textContent),
      ['0', ...ticks.slice(1).map(tick => kit.fmt((total * parseFloat(tick.style.left)) / 100))],
    )
    assert.ok(ticks[0].className.includes('lc-tstrip-tick-first'))
    assert.ok(ticks[ticks.length - 1].className.includes('lc-tstrip-tick-last'))
    assertElementCount(m.container, '.lc-tstrip-turn', 0)
    await m.unmount()

    const zh = await mount(h(makeTokenStrip(makeKit('zh')), STRIP))
    assertElementAttribute(zh.container, '.lc-tstrip', 'aria-label', makeKit('zh').t('tokens.strip'))
    await zh.unmount()
  })

  test('draws turn-boundary ticks between turns at each non-final turn end', async () => {
    const input = {
      usage: TOKEN_USAGE,
      current: TOKEN_CURRENT,
      breakdown: null,
      generatedReasoning: TOKEN_GENERATED.reasoning,
      generatedAnswerTokens: TOKEN_GENERATED.answers,
      generatedCallTokens: TOKEN_GENERATED.calls,
      nodes: TOKEN_TURN_NODES,
      requests: TOKEN_TURN_REQUESTS,
    }
    const sequence = tokenSequenceModelOf({ ...TOKEN_INPUT, nodes: TOKEN_TURN_NODES, requests: TOKEN_TURN_REQUESTS })
    const total = sequence.slices.reduce((sum, slice) => sum + slice.value, 0)
    assert.equal(sequence.turnEnds.size, 2)
    const m = await mount(h(Strip, input))
    const turns = queryAll(m.container, '.lc-tstrip-turn')
    assert.equal(turns.length, 1)
    assert.equal(turns[0].getAttribute('title'), kit.t('tip.turn1', { t: 1 }))
    const expected = ((sequence.turnEnds.get(1) ?? 0) / total) * 100
    assert.ok(Math.abs(parseFloat(turns[0].style.left) - expected) < 1e-6)
    await m.unmount()
  })

  test('a hovered slice floats its tip and relays its key; leaving the bar clears both', async () => {
    let relayed: string | null = 'unset'
    const m = await mount(
      h(Strip, {
        ...STRIP,
        onHoverKey: key => {
          relayed = key
        },
      }),
    )
    const slices = tokenSequenceModelOf(TOKEN_INPUT).slices
    const targetIndex = slices.findIndex(slice => slice.hint === 'pwsh')
    assert.ok(targetIndex >= 0)
    const segs = queryAll(m.container, '.lc-tstrip-seg')
    await hover(segs[targetIndex])
    assert.equal(relayed, 'toolCalls')
    const tip = query(m.container, '.lc-bar-tip')
    assert.ok(tip.className.includes('lc-bar-tip-on'))
    assert.equal(tip.textContent, tokenSliceTipOf(kit, slices[targetIndex]))
    await unhover(query(m.container, '.lc-tstrip-bar'))
    assert.equal(relayed, null)
    assertElementAttribute(m.container, '.lc-bar-tip', 'class', 'lc-tip lc-bar-tip')

    const inert = await mount(h(Strip, STRIP))
    await hover(queryAll(inert.container, '.lc-tstrip-seg')[0])
    assertElementText(inert.container, '.lc-bar-tip', tokenSliceTipOf(kit, tokenSequenceModelOf(TOKEN_INPUT).slices[0]))
    await unhover(query(inert.container, '.lc-tstrip-bar'))
    await inert.unmount()
    await m.unmount()
  })

  test('an external hover key lights every matching slice and dims the rest without a tip; a ghost key leaves it at rest', async () => {
    const slices = tokenSequenceModelOf(TOKEN_INPUT).slices
    const thinking = slices.filter(slice => slice.key === 'thinking').length
    assert.ok(thinking > 0)
    const m = await mount(h(Strip, { ...STRIP, hoverKey: 'thinking' }))
    assertElementHasClasses(m.container, '.lc-tstrip-bar', ['lc-tstrip-dim'])
    assertElementCount(m.container, '.lc-tstrip-seg-on', thinking)
    assertElementAttribute(m.container, '.lc-bar-tip', 'class', 'lc-tip lc-bar-tip')
    await m.unmount()

    const ghost = await mount(h(Strip, { ...STRIP, hoverKey: 'zz' }))
    assert.ok(!query(ghost.container, '.lc-tstrip-bar').className.includes('lc-tstrip-dim'))
    assertElementCount(ghost.container, '.lc-tstrip-seg-on', 0)
    await ghost.unmount()
  })

  test('reserves the strip while loading and stays absent when settled without data', async () => {
    const pending = await mount(h(Strip, { usage: null, current: TOKEN_CURRENT, breakdown: null, reserve: true }))
    assertElementAttribute(pending.container, '.lc-tstrip', 'aria-hidden', 'true')
    assertElementCount(pending.container, '.lc-tstrip-seg', 0)
    assert.equal(query(pending.container, '.lc-tstrip').children[0].className, 'lc-tstrip-axis')
    assert.equal(query(pending.container, '.lc-tstrip').children[1].className, 'lc-tstrip-wrap')
    await pending.unmount()

    const empty = await mount(h(Strip, { usage: null, current: TOKEN_CURRENT, breakdown: null }))
    assertElementCount(empty.container, '.lc-tstrip', 0)
    await empty.unmount()

    const noNodes = await mount(h(Strip, { usage: TOKEN_USAGE, current: TOKEN_CURRENT, breakdown: null, requests: TOKEN_REQUESTS, reserve: true }))
    assertElementExists(noNodes.container, '.lc-tstrip')
    await noNodes.unmount()
  })
})

describe('StatsTokens — the token strip', () => {
  const StatsTokens = makeStatsTokens(kit, Donut)

  test('the strip and the donut and legend share both hover directions', async () => {
    const m = await mount(h(StatsTokens, STRIP))
    const slices = tokenSequenceModelOf(TOKEN_INPUT).slices
    const index = slices.findIndex(slice => slice.key === 'thinking')
    assert.ok(index >= 0)
    const segs = queryAll(m.container, '.lc-tstrip-seg')
    await hover(segs[index])
    assertElementHasClasses(m.container, '.lc-donut', ['lc-donut-dim'])
    const on = queryAll(m.container, '.lc-tstrip-seg-on')
    assert.ok(on.length >= 1)
    const reasoningRow = queryAll(m.container, '.lc-sl-row').find(row => row.querySelector('.lc-sl-label')?.textContent === 'Reasoning')
    assert.ok(reasoningRow !== undefined)
    assert.ok(reasoningRow.className.includes('lc-sl-row-on'))
    await unhover(query(m.container, '.lc-tstrip-bar'))
    await unhover(query(m.container, '.lc-donut'))
    await unhover(query(m.container, '.lc-sl'))

    await hover(reasoningRow)
    assertElementHasClasses(m.container, '.lc-tstrip-bar', ['lc-tstrip-dim'])
    assert.ok(queryAll(m.container, '.lc-tstrip-seg-on').length >= 1)
    assert.ok(queryAll(m.container, '.lc-tstrip-seg-on').every(seg => seg.style.background === RING_COLOR.thinking))
    assertElementAttribute(m.container, '.lc-bar-tip', 'class', 'lc-tip lc-bar-tip')
    await m.unmount()
  })

  test('the card accepts a reserved frame and the zh locale', async () => {
    const pending = await mount(h(StatsTokens, { ...STRIP, nodes: undefined, requests: undefined, reserve: true }))
    assertElementExists(pending.container, '.lc-tstrip')
    assertElementCount(pending.container, '.lc-tstrip-seg', 0)
    await pending.unmount()

    const zhKit = makeKit('zh')
    const zh = await mount(h(makeStatsTokens(zhKit, Donut), STRIP))
    assertElementAttribute(zh.container, '.lc-tstrip', 'aria-label', zhKit.t('tokens.strip'))
    assertElementTexts(zh.container, '.lc-card-title-text', ['Token 统计'])
    await zh.unmount()
  })
})
