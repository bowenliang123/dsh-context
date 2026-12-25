// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { createElement as h } from 'react'
import { afterEach, describe, test, vi } from 'vitest'
import { makeRecomCard } from '../../scripts/watchRecomCard'
import { DEFAULT_RECOM, type Recom } from '../../src/shared/recoms'
import { TestClientCtx, asClientCtx } from '../client/helpers/harness'
import { assertElementExists, assertElementMissing, assertElementText, assertTextIncludesAll, makeKit, mount } from '../client/helpers/kit'

describe('watch recom card source', () => {
  const entry = (id: string, name: string): Recom => ({
    ...DEFAULT_RECOM,
    id,
    name,
    slogan: { en: `${name} slogan`, zh: `${name} 标语` },
    promotion: { en: `${name} promo`, zh: `${name} 推广` },
    tooltip: { en: `${name} tip`, zh: `${name} 提示` },
  })

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__DSH_CTX_LOCAL_RECOMS__
    vi.unstubAllGlobals()
  })

  function card() {
    return makeRecomCard(makeKit('zh'), asClientCtx(new TestClientCtx({ locale: 'zh' })))
  }

  test('renders the first validated local entry synchronously without fetching or degrading', async () => {
    const globals = globalThis as Record<string, unknown>
    globals.__DSH_CTX_LOCAL_RECOMS__ = [entry('one', 'First Local'), entry('two', 'Second Local')]
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const WatchCard = card()
    const m = await mount(h(WatchCard))
    assertElementText(m.container, '.lc-recom-brand', 'First Local')
    assertTextIncludesAll(m.container.textContent ?? '', ['First Local 标语', 'First Local 推广', 'First Local 提示'])
    assertElementMissing(m.container, '.lc-recom-degraded')
    await m.unmount()
    assert.equal(fetchSpy.mock.calls.length, 0)
  })

  test('renders the degraded default for an empty local pool', async () => {
    ;(globalThis as Record<string, unknown>).__DSH_CTX_LOCAL_RECOMS__ = []
    const WatchCard = card()
    const m = await mount(h(WatchCard))
    assertElementText(m.container, '.lc-recom-brand', DEFAULT_RECOM.name)
    assertElementExists(m.container, '.lc-recom-degraded')
    await m.unmount()
  })
})
