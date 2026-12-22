// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { createElement as h, act } from 'react'
import { describe, test, vi } from 'vitest'
import { headersOf } from '../../../src/client/services'
import { type ContextHeaders, type HeaderEpochContent } from '../../../src/shared/types'
import { assertElementCount, assertElementTexts, assertTextIncludesAll, click, flush, mount, query, queryAll, text, textOfElement, typeText } from '../helpers/kit'
import { Browser, catRow, elemRows, kit, pickStep, props, req, tl, withEpochContent, silenceFetchWarn } from './browserHarness'

describe('browserHeaderEpochs', () => {
  describe('ContextBrowser header epochs', () => {
    const HEADERS: ContextHeaders = {
      headers: [
        { seq: 15, time: 1500, systemTokens: 8, tools: [{ name: 'old', tokens: 1 }] },
        { seq: 35, time: 3500, systemTokens: 12, tools: [{ name: 'fresh', tokens: 9 }] },
      ],
    }
    const CONTENTS: Record<number, HeaderEpochContent> = {
      15: { system: 'SYS A', tools: [{ name: 'old', schema: {} }] },
      35: { system: 'SYS B\nsecond line', tools: [{ name: 'fresh', description: 'fresh tool', schema: {} }] },
    }
    const lazy = withEpochContent(HEADERS, CONTENTS)

    test('system category opens the continuous prompt; rich switch toggles raw/markdown', async () => {
      const data = tl({ current: { system: 30, tools: 9, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 39 } })
      const m = await mount(h(Browser, props({ data, ...lazy })))
      await click(catRow(m, 'system'))
      await flush()
      const body = query(m.container, '.lc-br-body')
      assertTextIncludesAll(text(body), ['SYS B', 'second line'], 'the newest epoch’s complete prompt shows on the live surface')
      assert.ok(catRow(m, 'system').className.includes('lc-br-cat-open'))
      assertElementCount(m.container, '.lc-sys-document', 1)
      assert.ok(queryAll(m.container, '.lc-ts-desc-md').length >= 1, 'markdown view by default')
      const rawBtn = queryAll(body, '.lc-gran-btn').find(button => text(button) === 'Raw')!
      assert.equal(text(rawBtn), 'Raw')
      await click(rawBtn)
      assertElementTexts(m.container, '.lc-sys-text', ['SYS B\nsecond line'])
      await click(queryAll(body, '.lc-gran-btn').find(button => text(button) === 'Markdown')!)
      assert.ok(queryAll(m.container, '.lc-ts-desc-md').length >= 1, 'markdown restored')
      await click(catRow(m, 'system'))
      assertElementCount(m.container, '.lc-br-body', 0)
      assert.ok(!catRow(m, 'system').className.includes('lc-br-cat-open'))
      await m.unmount()
    })

    test('an epoch fetches once and the content stays cached across steps, each step reading the epoch in force at its seq', async () => {
      const data = tl({
        current: { system: 30, tools: 9, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 39 },
        requests: [req({ seq: 20, turn: 1, step: 0 }), req({ seq: 40, turn: 1, step: 1 })],
      })
      let calls = 0
      const counting = {
        ...lazy,
        fetchHeader: (seq: number) => {
          calls += 1
          return lazy.fetchHeader(seq)
        },
      }
      const m = await mount(h(Browser, props({ data, ...counting })))
      await click(catRow(m, 'system'))
      await flush()
      assert.ok(textOfElement(m.container, '.lc-br-body').includes('SYS B'))
      assert.equal(calls, 1)
      await pickStep(m, '20')
      await click(catRow(m, 'system'))
      await flush()
      assert.ok(textOfElement(m.container, '.lc-br-body').includes('SYS A'))
      assert.equal(calls, 2)
      await pickStep(m, 'live')
      await click(catRow(m, 'system'))
      await flush()
      assert.ok(textOfElement(m.container, '.lc-br-body').includes('SYS B'))
      assert.equal(calls, 2)
      await m.unmount()
    })

    test('a failed epoch fetch auto-retries and the retried read renders', async () => {
      silenceFetchWarn()
      vi.useFakeTimers()
      try {
        const data = tl({ current: { system: 30, tools: 9, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 39 } })
        const pendings: Array<{ resolve: (v: HeaderEpochContent | null) => void; reject: (e: unknown) => void }> = []
        const deferred: () => Promise<HeaderEpochContent | null> = () =>
          new Promise((resolve, reject) => {
            pendings.push({ resolve, reject })
          })
        const m = await mount(h(Browser, props({ data, headers: HEADERS, fetchHeader: deferred })))
        await click(catRow(m, 'system'))
        await flush()
        assert.ok(textOfElement(m.container, '.lc-br-body').includes('Loading'), 'the fetch is in flight')
        await act(async () => {
          pendings[0].reject(new Error('down'))
        })
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1_100)
        })
        await flush()
        assert.equal(pendings.length, 2, 'the bounded retry refetches without user action')
        await act(async () => {
          pendings[1].resolve(CONTENTS[35])
        })
        await flush()
        assert.ok(textOfElement(m.container, '.lc-br-body').includes('SYS B'), 'the retried read renders')
        await m.unmount()
      } finally {
        vi.useRealTimers()
      }
    })

    test('a stale epoch fetch resolves and rejects ignored once another epoch takes over', async () => {
      silenceFetchWarn()
      const data = tl({
        current: { system: 30, tools: 9, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 39 },
        requests: [req({ seq: 20, turn: 1, step: 0 }), req({ seq: 40, turn: 1, step: 1 })],
      })
      const pendings: Array<{ resolve: (v: HeaderEpochContent | null) => void; reject: (e: unknown) => void }> = []
      const deferred = (): Promise<HeaderEpochContent | null> =>
        new Promise((resolve, reject) => {
          pendings.push({ resolve, reject })
        })
      const m = await mount(h(Browser, props({ data, headers: HEADERS, fetchHeader: deferred })))
      await click(catRow(m, 'system'))
      await flush()
      await pickStep(m, '20')
      await click(catRow(m, 'system'))
      await flush()
      assert.equal(pendings.length, 2)
      await act(async () => {
        pendings[0].reject(new Error('stale'))
      })
      await flush()
      assert.ok(!text(m.container).includes('Load failed'))
      assert.ok(textOfElement(m.container, '.lc-br-body').includes('Loading'))
      await act(async () => {
        pendings[1].resolve(CONTENTS[15])
      })
      await flush()
      assert.ok(textOfElement(m.container, '.lc-br-body').includes('SYS A'))
      await pickStep(m, 'live')
      await click(catRow(m, 'system'))
      await flush()
      assert.equal(pendings.length, 3)
      await pickStep(m, '20')
      await click(catRow(m, 'system'))
      await flush()
      assert.equal(pendings.length, 3, 'epoch 15 is cached')
      assert.ok(textOfElement(m.container, '.lc-br-body').includes('SYS A'))
      await act(async () => {
        pendings[2].resolve(CONTENTS[35])
      })
      await flush()
      assert.ok(!text(m.container).includes('SYS B'), 'the stale content is ignored')
      await m.unmount()
    })

    test('an epoch missing from the durable log degrades to the not-in-log note', async () => {
      const data = tl({ current: { system: 30, tools: 9, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 39 } })
      const m = await mount(h(Browser, props({ data, headers: HEADERS, fetchHeader: () => Promise.resolve(null) })))
      await click(catRow(m, 'system'))
      await flush()
      assert.ok(textOfElement(m.container, '.lc-br-body').includes('not in the session log'))
      await click(catRow(m, 'tools'))
      await flush()
      assert.ok(text(queryAll(m.container, '.lc-br-body')[0]).includes('not in the session log'))
      await m.unmount()
    })

    test('a host without the history face, or an absent headers projection, degrades to the metadata-only note', async () => {
      const data = tl({ current: { system: 30, tools: 9, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 39 } })
      const m = await mount(h(Browser, props({ data, headers: HEADERS })))
      await click(catRow(m, 'system'))
      assert.ok(textOfElement(m.container, '.lc-br-body').includes('token estimates only'))
      await click(catRow(m, 'tools'))
      assert.equal(elemRows(m).length, 1, 'metadata rows still render')
      assert.ok(textOfElement(m.container, '.lc-br-content').includes('token estimates only'))
      await m.unmount()

      const absent = await mount(h(Browser, props({ data, headers: null })))
      await click(catRow(absent, 'system'))
      assert.ok(textOfElement(absent.container, '.lc-br-body').includes('older plugin build'))
      await click(catRow(absent, 'tools'))
      assert.ok(text(queryAll(absent.container, '.lc-br-body')[0]).includes('older plugin build'))
      await absent.unmount()
    })

    test('an epoch outside retention degrades to the no-epoch note', async () => {
      const data = tl({ current: { system: 30, tools: 9, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 39 }, requests: [req({ seq: 10, turn: 1, step: 0 })] })
      const m = await mount(h(Browser, props({ data, ...lazy })))
      await pickStep(m, '10')
      await click(catRow(m, 'system'))
      assert.ok(textOfElement(m.container, '.lc-br-body').includes('outside retention'))
      await click(catRow(m, 'tools'))
      assert.ok(text(queryAll(m.container, '.lc-br-body')[0]).includes('outside retention'))
      await m.unmount()
    })

    test('an epoch without a system prompt keeps the system category shut, including a step before the system node', async () => {
      const headers: ContextHeaders = { headers: [{ seq: 1, time: 1, tools: [{ name: 'x', tokens: 1 }] }] }
      const data = tl({ current: { system: 0, tools: 1, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 1 } })
      const m = await mount(h(Browser, props({ data, ...withEpochContent(headers, { 1: { tools: [] } }) })))
      assert.ok(text(catRow(m, 'system')).includes('0 Items'))
      await click(catRow(m, 'system'))
      assertElementCount(m.container, '.lc-br-body', 0, 'no prompt, no body')
      await m.unmount()

      const scopedHeaders: ContextHeaders = { headers: [{ seq: 3, time: 300, tools: [] }] }
      const scoped = tl({
        current: { system: 30, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 30 },
        requests: [req({ seq: 5, turn: 1, step: 0, system: 0, tools: 0, user: 5, total: 5 })],
        systems: [{ seq: 7, time: 700, tokens: 30 }],
      })
      const before = await mount(h(Browser, props({ data: scoped, headers: scopedHeaders })))
      await pickStep(before, '5')
      assert.ok(text(catRow(before, 'system')).includes('0 Items'))
      await click(catRow(before, 'system'))
      assertElementCount(before.container, '.lc-br-body', 0, 'no prompt yet at this step')
      await before.unmount()
    })

    test('a legacy content-bearing epoch (pre-#37 wire) still counts the system prompt', async () => {
      const legacy = {
        headers: [{ seq: 12, time: 1_000, system: 'You are an AI agent.\n', tools: [{ name: 'bash', tokens: 815, description: 'run', schema: { type: 'object' } }] }],
      } as unknown as ContextHeaders
      const data = tl({ current: { system: 9, tools: 815, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 824 } })
      const m = await mount(h(Browser, props({ data, headers: headersOf(legacy) })))
      assert.ok(text(catRow(m, 'system')).includes(kit.t('browser.items', { n: 1 })))
      await m.unmount()
    })

    test('a fetched epoch or resolved prompt event without system text explains its absence', async () => {
      const headers: ContextHeaders = { headers: [{ seq: 3, time: 3, systemTokens: 0, tools: [] }] }
      const data = tl({ current: { system: 0, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 0 } })
      const m = await mount(h(Browser, props({ data, headers, fetchHeader: () => Promise.resolve({ tools: [] }) })))
      await click(catRow(m, 'system'))
      await flush()
      assert.ok(textOfElement(m.container, '.lc-br-body').includes('carried no system prompt'))
      await m.unmount()

      const systems = tl({ current: { system: 30, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 30 }, systems: [{ seq: 7, time: 700, tokens: 30 }] })
      const blank = await mount(h(Browser, props({ data: systems, fetchHeader: () => Promise.resolve({ tools: [] }) })))
      await click(catRow(blank, 'system'))
      await flush()
      assert.ok(textOfElement(blank.container, '.lc-br-body').includes('carried no system prompt'))
      await blank.unmount()
    })

    test('a system prompt rides the timeline systems list, fetched from its own event seq', async () => {
      const headers: ContextHeaders = { headers: [{ seq: 15, time: 1500, tools: [{ name: 'x', tokens: 1 }] }] }
      const data = tl({ current: { system: 30, tools: 1, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 31 }, systems: [{ seq: 7, time: 700, tokens: 30 }] })
      const asked: number[] = []
      const fetchHeader = (seq: number): Promise<HeaderEpochContent> => {
        asked.push(seq)
        return Promise.resolve(seq === 7 ? { system: 'THE PROMPT', tools: [] } : { tools: [] })
      }
      const m = await mount(h(Browser, props({ data, headers, fetchHeader })))
      assert.ok(text(catRow(m, 'system')).includes(kit.t('browser.items', { n: 1 })))
      await click(catRow(m, 'system'))
      await flush()
      assert.deepEqual(asked, [7], 'the prompt is fetched from the system node, not the header epoch')
      assert.ok(textOfElement(m.container, '.lc-br-body').includes('THE PROMPT'))
      await m.unmount()
    })

    test('every surviving system version is an opaque block with its own text', async () => {
      const data = tl({
        current: { system: 60, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 60 },
        systems: [
          { seq: 3, time: 300, tokens: 10 },
          { seq: 8, time: 800, tokens: 20 },
          { seq: 12, time: 1200, tokens: 30 },
        ],
      })
      const asked: number[] = []
      const fetchHeader = (seq: number): Promise<HeaderEpochContent> => {
        asked.push(seq)
        const prompt = seq === 3 ? 'OLD' : seq === 8 ? 'MIDDLE' : 'LATEST'
        return Promise.resolve({ system: prompt, tools: [] })
      }
      const m = await mount(h(Browser, props({ data, fetchHeader })))
      assertTextIncludesAll(text(catRow(m, 'system')), [kit.t('browser.items', { n: 3 }), '≈60'])
      await click(catRow(m, 'system'))
      await flush()
      const body = query(m.container, '.lc-br-body')
      const blocks = queryAll(body, '[data-search]')
      assert.equal(blocks.length, 3)
      assertTextIncludesAll(text(body), ['OLD', 'MIDDLE', 'LATEST'])
      assert.ok(textOfElement(body, '.lc-br-filter-stat').includes('×3'))
      assert.deepEqual(asked, [3, 8, 12], 'all surviving system contents are fetched for the continuous prompt')

      await typeText(query<HTMLInputElement>(body, 'input'), 'OLD')
      assertElementCount(body, '[data-search]:not([hidden])', 1)
      assert.deepEqual(asked, [3, 8, 12], 'filtering an older block reuses the already fetched content')
      assert.ok(text(body).includes('OLD'))
      await m.unmount()
    })
  })
})
