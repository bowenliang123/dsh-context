// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { StrictMode, createElement as h } from 'react'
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
    const globals = globalThis as Record<string, unknown>
    delete globals.__DSH_CTX_LOCAL_RECOMS__
    delete globals.__dshContextWatchRecomCursor__
    vi.unstubAllGlobals()
  })

  function card() {
    return makeRecomCard(makeKit('zh'), asClientCtx(new TestClientCtx({ locale: 'zh' })))
  }

  async function expectBrand(WatchCard: ReturnType<typeof card>, expected: string): Promise<void> {
    const m = await mount(h(WatchCard))
    assertElementText(m.container, '.lc-recom-brand', expected)
    await m.unmount()
  }

  test('rotates through local entries on each mount and wraps around without fetching or rotating on re-render', async () => {
    ;(globalThis as Record<string, unknown>).__DSH_CTX_LOCAL_RECOMS__ = [entry('one', 'First Local'), entry('two', 'Second Local'), entry('three', 'Third Local')]
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const WatchCard = card()
    const names = ['First Local', 'Second Local', 'Third Local', 'First Local']

    for (let i = 0; i < names.length; i++) {
      const m = await mount(h(WatchCard))
      assertElementText(m.container, '.lc-recom-brand', names[i])
      assertTextIncludesAll(m.container.textContent ?? '', [`${names[i]} 标语`, `${names[i]} 推广`, `${names[i]} 提示`])
      assertElementMissing(m.container, '.lc-recom-degraded')
      if (i === 0) {
        await m.update(h(WatchCard))
        assertElementText(m.container, '.lc-recom-brand', 'First Local')
      }
      await m.unmount()
    }
    assert.equal(fetchSpy.mock.calls.length, 0)
  })

  test('keeps the currently shown entry in place when its content is edited, then rotates on the next unchanged mount', async () => {
    const globals = globalThis as Record<string, unknown>
    const first = entry('one', 'First Local')
    const second = entry('two', 'Second Local')
    globals.__DSH_CTX_LOCAL_RECOMS__ = [first, second]
    await expectBrand(card(), 'First Local')

    const editedFirst = { ...first, name: 'First Local Edited', slogan: { ...first.slogan, zh: '原地刷新的新标语' } }
    globals.__DSH_CTX_LOCAL_RECOMS__ = [editedFirst, second]
    const AfterEdit = card()
    const edited = await mount(h(AfterEdit))
    assertElementText(edited.container, '.lc-recom-brand', 'First Local Edited')
    assertElementText(edited.container, '.lc-recom-slogan', '原地刷新的新标语')
    await edited.unmount()

    await expectBrand(AfterEdit, 'Second Local')
  })

  test('rotates positionally across entries that share a duplicate id without oscillating', async () => {
    const globals = globalThis as Record<string, unknown>
    const dupA = { ...entry('dup', 'First Duplicate'), id: 'dup' }
    const dupB = { ...entry('dup', 'Second Duplicate'), id: 'dup' }
    globals.__DSH_CTX_LOCAL_RECOMS__ = [entry('b', 'Leading Entry'), dupA, dupB]
    const WatchCard = card()

    for (const name of ['Leading Entry', 'First Duplicate', 'Second Duplicate', 'Leading Entry', 'First Duplicate']) {
      await expectBrand(WatchCard, name)
    }

    const editedDupA = { ...dupA, slogan: { ...dupA.slogan, zh: '重复 id 第一条新文案' } }
    globals.__DSH_CTX_LOCAL_RECOMS__ = [entry('b', 'Leading Entry'), editedDupA, dupB]
    const EditedDup = card()
    const m = await mount(h(EditedDup))
    assertElementText(m.container, '.lc-recom-brand', 'First Duplicate')
    assertElementText(m.container, '.lc-recom-slogan', '重复 id 第一条新文案')
    await m.unmount()
  })

  test('falls back to the first local entry when the previously shown position is beyond the narrowed pool', async () => {
    const globals = globalThis as Record<string, unknown>
    globals.__DSH_CTX_LOCAL_RECOMS__ = [entry('one', 'First Local'), entry('two', 'Second Local')]
    await expectBrand(card(), 'First Local')
    await expectBrand(card(), 'Second Local')

    globals.__DSH_CTX_LOCAL_RECOMS__ = [entry('three', 'Third Local')]
    await expectBrand(card(), 'Third Local')
  })

  test('does not advance the cursor for uncommitted StrictMode double renders and resets to the first entry after an empty degraded pool', async () => {
    const globals = globalThis as Record<string, unknown>
    globals.__DSH_CTX_LOCAL_RECOMS__ = [entry('one', 'First Local'), entry('two', 'Second Local'), entry('three', 'Third Local')]
    const WatchCard = card()
    const firstStrict = await mount(h(StrictMode, null, h(WatchCard)))
    assertElementText(firstStrict.container, '.lc-recom-brand', 'First Local')
    await firstStrict.unmount()

    await expectBrand(WatchCard, 'Second Local')
    globals.__DSH_CTX_LOCAL_RECOMS__ = []
    await expectBrand(card(), DEFAULT_RECOM.name)

    globals.__DSH_CTX_LOCAL_RECOMS__ = [entry('one', 'First Local'), entry('two', 'Second Local'), entry('three', 'Third Local')]
    await expectBrand(card(), 'First Local')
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
