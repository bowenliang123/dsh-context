import { createElement as h } from 'react'
import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { RING_COLOR } from '../../../src/client/categories'
import { makeTokenStrip, tokenBandsOf, tokenSliceTipOf } from '../../../src/client/components/tokenStrip'
import { tokenSequenceOf, type TokenSequenceSlice } from '../../../src/client/tokenSequence'
import { makeViewKit } from '../../../src/client/viewkit'
import { assertElementAttribute, assertElementCount, assertElementText, fireMove, makeKit, makeTranslate, mount, query, queryAll, pinRect, unhover } from '../helpers/kit'
import { TOKEN_CURRENT, TOKEN_GENERATED, TOKEN_INPUT, TOKEN_NODES, TOKEN_REQUESTS, TOKEN_USAGE } from '../helpers/tokenFixtures'

const kit = makeKit()
const Strip = makeTokenStrip(kit)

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

describe('tokenBandsOf', () => {
  test('turns slices into colored Dune bands with their tips in order', () => {
    const bands = tokenBandsOf(kit, TOKEN_INPUT)
    const slices = tokenSequenceOf(TOKEN_INPUT)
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

describe('TokenStrip — Dune', () => {
  test('draws the Dune strip and surfaces the sequence slice under the pointer', async () => {
    let relayed: string | null = 'unset'
    const m = await mount(h(Strip, {
      usage: TOKEN_USAGE, current: TOKEN_CURRENT, breakdown: null,
      generatedReasoning: TOKEN_GENERATED.reasoning, generatedAnswerTokens: TOKEN_GENERATED.answers, generatedCallTokens: TOKEN_GENERATED.calls,
      nodes: TOKEN_NODES, requests: TOKEN_REQUESTS, onHoverKey: (key) => { relayed = key },
    }))
    assertElementAttribute(m.container, '.lc-dune', 'aria-label', kit.t('tokens.strip'))
    assert.ok(queryAll(m.container, '.lc-dune-col').length > 0)
    const slices = tokenSequenceOf(TOKEN_INPUT)
    const targetIndex = slices.findIndex(slice => slice.hint === 'pwsh')
    assert.ok(targetIndex >= 0)
    const values = slices.map(slice => slice.value)
    const total = values.reduce((sum, value) => sum + value, 0)
    const before = values.slice(0, targetIndex).reduce((sum, value) => sum + value, 0)
    const center = (before + values[targetIndex] / 2) / total * 100
    const plot = query(m.container, '.lc-dune-plot')
    pinRect(plot, 1000, 32)
    await fireMove(plot, center * 10)
    assertElementText(m.container, '.lc-bar-tip', tokenSliceTipOf(kit, slices[targetIndex]))
    assert.ok(query(m.container, '.lc-bar-tip').className.includes('lc-bar-tip-on'))
    assert.equal(relayed, 'toolCalls')
    await unhover(plot)
    assertElementAttribute(m.container, '.lc-bar-tip', 'class', 'lc-tip lc-bar-tip')
    assert.equal(relayed, null)
    await m.unmount()

    const focused = await mount(h(Strip, {
      usage: TOKEN_USAGE, current: TOKEN_CURRENT, breakdown: null, nodes: TOKEN_NODES, requests: TOKEN_REQUESTS, hoverKey: 'thinking',
    }))
    assertElementAttribute(focused.container, '.lc-dune', 'class', 'lc-dune lc-dune-hover')
    assert.ok(queryAll(focused.container, '.lc-dune-col-on').length > 0)
    assertElementCount(focused.container, '.lc-bar-tip-on', 0)
    await focused.unmount()
  })

  test('re-translates cached tooltips when the locale changes', async () => {
    const translators = { en: makeTranslate('en'), zh: makeTranslate('zh') }
    let active: 'en' | 'zh' = 'en'
    const dynamicKit = makeViewKit((key, params) => translators[active](key, params))
    const DynamicStrip = makeTokenStrip(dynamicKit)
    const props = {
      usage: TOKEN_USAGE, current: TOKEN_CURRENT, breakdown: null,
      generatedReasoning: TOKEN_GENERATED.reasoning, generatedAnswerTokens: TOKEN_GENERATED.answers, generatedCallTokens: TOKEN_GENERATED.calls,
      nodes: TOKEN_NODES, requests: TOKEN_REQUESTS, locale: 'en',
    }
    const slices = tokenSequenceOf(TOKEN_INPUT)
    const targetIndex = slices.findIndex(slice => slice.generated === true && slice.key === 'thinking')
    assert.ok(targetIndex >= 0)
    const values = slices.map(slice => slice.value)
    const total = values.reduce((sum, value) => sum + value, 0)
    const before = values.slice(0, targetIndex).reduce((sum, value) => sum + value, 0)
    const center = (before + values[targetIndex] / 2) / total * 100
    const m = await mount(h(DynamicStrip, props))
    const plot = query(m.container, '.lc-dune-plot')
    pinRect(plot, 1000, 32)
    await fireMove(plot, center * 10)
    assertElementText(m.container, '.lc-bar-tip', tokenSliceTipOf(makeKit('en'), slices[targetIndex]))
    active = 'zh'
    await m.update(h(DynamicStrip, { ...props, locale: 'zh' }))
    assertElementText(m.container, '.lc-bar-tip', tokenSliceTipOf(makeKit('zh'), slices[targetIndex]))
    await m.unmount()
  })

  test('reserves the strip while loading and stays absent when settled without data', async () => {
    const pending = await mount(h(Strip, {
      usage: TOKEN_USAGE, current: TOKEN_CURRENT, breakdown: null, requests: TOKEN_REQUESTS, reserve: true,
    }))
    assertElementAttribute(pending.container, '.lc-dune', 'aria-hidden', 'true')
    assertElementCount(pending.container, '.lc-dune-col', 0)
    await pending.unmount()

    const empty = await mount(h(Strip, {
      usage: TOKEN_USAGE, current: TOKEN_CURRENT, breakdown: null, requests: TOKEN_REQUESTS,
    }))
    assertElementCount(empty.container, '.lc-dune', 0)
    await empty.unmount()
  })
})
