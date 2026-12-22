// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { createElement as h, useState, act } from 'react'
import { describe, test, afterAll, beforeAll, vi } from 'vitest'
import { type CatFocus, type ContextBrowserProps } from '../../../src/client/components/browser'
import { type ConversationNodeLike } from '../../../src/client/services'
import { type ContextHeaders } from '../../../src/shared/types'
import {
  ControlledResizeObserver,
  assertElementCount,
  assertElementExists,
  assertTextIncludesAll,
  click,
  flush,
  hover,
  mount,
  query,
  queryAll,
  statRows,
  surfaceNode,
  text,
  textOfElement,
  unhover,
  type Mounted,
  settle,
  until,
  assertElementHasClasses,
  assertElementAttribute,
} from '../helpers/kit'
import { restoreLayout, stubClientSizes, stubResizeObserver } from '../helpers/layout'
import { Browser, catRow, filterStat, kit, props, req, tl, typeToolSearch, withEpochContent, pickStep, pickValue, pickLabels, pickFind } from './browserHarness'

describe('browserDna', () => {
  describe('ContextBrowser DNA mode and the open-category bar pin', () => {
    const dnaHeaders: ContextHeaders = {
      headers: [
        {
          seq: 1,
          time: 1000,
          systemTokens: 100,
          tools: [
            { name: 'bash', tokens: 50 },
            { name: 'write', tokens: 25 },
          ],
        },
      ],
    }
    const dnaData = tl({
      current: { system: 100, tools: 75, user: 20, inject: 10, skill: 0, assistant: 40, tool: 30, total: 275 },
      requests: [req({ seq: 20, turn: 1, step: 0, system: 100, tools: 75, user: 20, inject: 0, assistant: 40, tool: 30, total: 265 })],
      nodes: [
        surfaceNode({ seq: 2, tokens: 20, time: 2000, text: 'hi' }),
        surfaceNode({ seq: 3, cat: 'tool', tokens: 30, time: 3000, tool: 'bash' }),
        surfaceNode({ seq: 4, cat: 'assistant', tokens: 40 }),
        surfaceNode({ seq: 5, cat: 'inject', tokens: 10, form: 'notice' }),
      ],
    })

    function dnaButton(m: Mounted): HTMLElement {
      return query(m.container, '.lc-br-dna-ctl .lc-gran-btn')
    }

    function bands(m: Mounted): HTMLElement[] {
      return queryAll(m.container, '.lc-stacked-seg')
    }

    function flatRows(m: Mounted): HTMLElement[] {
      return queryAll(m.container, '.lc-br-flat > .lc-br-elem')
    }

    function flatRow(m: Mounted, label: string): HTMLElement {
      const row = flatRows(m).find(el => text(el).includes(label))
      assert.ok(row !== undefined, `flat row "${label}" not found`)
      return query(row, '.lc-br-elem-row')
    }

    function regionByHead(m: Mounted, label: string): HTMLElement {
      const region = queryAll(m.container, '.lc-map-cat').find(r => queryAll(r, '.lc-map-cat-label').some(l => l.textContent === label))
      assert.ok(region !== undefined, `a map region headed "${label}"`)
      return region
    }

    test('the DNA toggle is parent-linked when both props arrive; a lone prop is ignored', async () => {
      const m = await mount(h(Browser, props({ data: dnaData, headers: dnaHeaders, dna: true, onDnaChange: () => {} })))
      assert.equal(bands(m).length, 7)
      assert.ok(dnaButton(m).className.includes('lc-gran-on'))
      await m.update(h(Browser, props({ data: dnaData, headers: dnaHeaders, dna: true })))
      assert.equal(bands(m).length, 6, 'unlinked: the local toggle is off')
      const calls: boolean[] = []
      await m.update(
        h(
          Browser,
          props({
            data: dnaData,
            headers: dnaHeaders,
            dna: true,
            onDnaChange: on => {
              calls.push(on)
            },
          }),
        ),
      )
      await click(dnaButton(m))
      assert.deepEqual(calls, [false])
      assert.equal(bands(m).length, 7, 'still on until the parent re-renders the prop')
      await m.unmount()
    })

    test('DNA mode lists every system version as its own row, newest first', async () => {
      const data = tl({
        current: { system: 30, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 30 },
        systems: [
          { seq: 2, time: 2, tokens: 10 },
          { seq: 3, time: 3, tokens: 20 },
        ],
      })
      const m = await mount(h(Browser, props({ data, dna: true, onDnaChange: () => {} })))
      const rows = flatRows(m).filter(row => text(row).includes('System Prompt'))
      assert.equal(rows.length, 2)
      assert.deepEqual(
        rows.map(row => textOfElement(row, '.lc-br-tokens')),
        ['≈20', '≈10'],
      )
      assert.ok(text(rows[0]).includes('v2'))
      assert.ok(text(rows[1]).includes('v1'))
      await m.unmount()
    })

    test('the toggle redraws the composition bar as one band per item, in prompt order', async () => {
      const m = await mount(h(Browser, props({ data: dnaData, headers: dnaHeaders })))
      const normal = bands(m).map(seg => seg.style.width)
      assert.deepEqual(
        normal,
        [100, 75, 20, 10, 40, 30].map(v => `${(v / 275) * 100}%`),
      )
      assert.ok(!bands(m)[0].className.includes('lc-stacked-seg-pick'))
      assert.ok(!query(m.container, '.lc-br-bar').className.includes('lc-br-bar-dna'))
      assertElementCount(m.container, '.lc-bar-tip', 0)

      const btn = dnaButton(m)
      assert.equal(text(btn), 'DNA Mode')
      assertElementAttribute(m.container, '.lc-br-dna-ctl', 'title', kit.t('browser.dnaTip'))
      await click(btn)
      const segs = bands(m)
      assert.deepEqual(
        segs.map(seg => seg.style.width),
        [100, 50, 25, 20, 30, 40, 10].map(v => `${(v / 275) * 100}%`),
      )
      assert.ok(segs.every(seg => seg.className.includes('lc-stacked-seg-pick')))
      assertElementHasClasses(m.container, '.lc-br-bar', ['lc-br-bar-dna'])
      assertElementCount(m.container, '.lc-bar-tip', 1, 'the per-item tooltip slot mounts')
      assert.ok(btn.className.includes('lc-gran-on'))

      await click(btn)
      assert.equal(bands(m).length, 6, 'toggling off restores the category composition')
      assert.ok(!btn.className.includes('lc-gran-on'))
      await m.unmount()
    })

    test("band hover floats the per-item tooltip locally; a mirrored category key lights that category's bands", async () => {
      const hovers: (string | null)[] = []
      const wired = (hoverKey: string | null) =>
        h(
          Browser,
          props({
            data: dnaData,
            headers: dnaHeaders,
            hoverKey,
            onHoverKey: k => {
              hovers.push(k)
            },
          }),
        )
      const m = await mount(wired(null))
      await click(dnaButton(m))

      await hover(bands(m)[3])
      const tip = query(m.container, '.lc-bar-tip')
      assert.ok(tip.className.includes('lc-bar-tip-on'))
      assert.deepEqual(statRows(tip), [`User Messages · ${kit.fmtTime(2000)}`, '≈20', '7% of used context'])
      assert.deepEqual(hovers, [], 'DNA hovers stay on the bar — the overview keeps showing the live category composition')
      assert.ok(bands(m)[3].className.includes('lc-stacked-seg-on'))
      assertElementHasClasses(m.container, '.lc-stacked', ['lc-stacked-dim'])
      await hover(bands(m)[5])
      assert.deepEqual(statRows(tip), ['Assistant Messages', '≈40', '15% of used context'])
      await unhover(query(m.container, '.lc-stacked'))
      assert.ok(!tip.className.includes('lc-bar-tip-on'))

      await m.update(wired('tool'))
      assert.deepEqual(
        bands(m).map(seg => seg.className.includes('lc-stacked-seg-on')),
        [false, false, false, false, true, false, false],
      )
      assert.ok(!query(m.container, '.lc-bar-tip').className.includes('lc-bar-tip-on'))
      await m.update(wired('free'))
      assert.ok(
        bands(m).every(seg => !seg.className.includes('lc-stacked-seg-on')),
        "the overview's free key lights nothing here",
      )
      await m.unmount()
    })

    test('band labels: skill tag, nameless tool result, formless injection; a header-less surface shows message bands only', async () => {
      const data = tl({
        current: { system: 0, tools: 0, user: 0, inject: 40, skill: 0, assistant: 0, tool: 20, total: 60 },
        nodes: [surfaceNode({ seq: 1, cat: 'inject', tokens: 10, skill: 'code' }), surfaceNode({ seq: 2, cat: 'tool', tokens: 20 }), surfaceNode({ seq: 3, cat: 'inject', tokens: 30 })],
      })
      const m = await mount(h(Browser, props({ data, headers: null })))
      await click(dnaButton(m))
      assert.equal(bands(m).length, 3)
      const tip = query(m.container, '.lc-bar-tip')
      await hover(bands(m)[0])
      assert.deepEqual(statRows(tip), ['Skill · code', '≈10', '17% of used context'])
      await hover(bands(m)[1])
      assert.deepEqual(statRows(tip), ['?', '≈20', '33% of used context'])
      await hover(bands(m)[2])
      assert.deepEqual(statRows(tip), ['Context Injection', '≈30', '50% of used context'])
      await m.unmount()
    })

    test('clicking a band opens its exact row in the flat feed, revealed within the card only; a stale filter is cleared', async () => {
      const scrolls: unknown[] = []
      const orig = Reflect.get(Element.prototype, 'scrollIntoView')
      Element.prototype.scrollIntoView = function (this: Element, arg?: unknown) {
        scrolls.push(arg)
      }
      try {
        const m = await mount(h(Browser, props({ data: dnaData, headers: dnaHeaders })))
        await click(dnaButton(m))
        await click(bands(m)[4])
        const onRows = queryAll(m.container, '.lc-br-elem-on')
        assert.equal(onRows.length, 1)
        assert.ok(text(onRows[0]).includes('bash'))
        assert.deepEqual(scrolls, [], 'the pick reveals inside the card — never a scrollIntoView that could drag the page')

        await typeToolSearch(m, 'zzz')
        assert.ok(textOfElement(m.container, '.lc-br-flat').includes('No rows match'))
        await click(bands(m)[3])
        assert.equal(query<HTMLInputElement>(m.container, '.lc-br-tool-search').value, '')
        assertElementCount(m.container, '.lc-br-elem-on', 1)
        assert.ok(textOfElement(m.container, '.lc-br-elem-on').includes('hi'))

        await click(bands(m)[1])
        assert.ok(textOfElement(m.container, '.lc-br-content').includes('token estimates only'))
        assert.ok(flatRow(m, 'Tool Schemas').closest('.lc-br-elem')?.className.includes('lc-br-elem-on'))
        await click(flatRow(m, 'Tool Schemas'))
        assertElementCount(m.container, '.lc-br-content', 0, 'the group closes with the schema row open')

        await click(bands(m)[0])
        assert.ok(textOfElement(m.container, '.lc-br-flat').includes('token estimates only'))
        await m.unmount()
      } finally {
        Element.prototype.scrollIntoView = orig
      }
    })

    test('the DNA feed lays every item out in reverse reading order: newest message on top, header groups last', async () => {
      const m = await mount(h(Browser, props({ data: dnaData, headers: dnaHeaders })))
      await click(dnaButton(m))
      assertElementExists(m.container, '.lc-br-flat')
      assertElementCount(m.container, '.lc-br-cat-row', 0, 'the accordion yields to the feed')
      const labels = flatRows(m).map(r => text(r))
      assertTextIncludesAll(labels[0], ['#4', 'Injected Context', 'Notice'])
      assertTextIncludesAll(labels[1], ['#3', 'Assistant Messages'])
      assertTextIncludesAll(labels[2], ['#2', 'bash'])
      assertTextIncludesAll(labels[3], ['#1', 'User Messages', 'hi'])
      assertTextIncludesAll(labels[4], ['Tool Schemas', '2 Items', '≈75'])
      assertTextIncludesAll(labels[5], ['System Prompt', '≈100'])

      await click(flatRow(m, 'Tool Schemas'))
      const toolRows = queryAll(m.container, '.lc-br-content .lc-br-elem-row')
      assert.equal(toolRows.length, 2)
      assert.ok(text(toolRows[0]).includes('bash') && text(toolRows[1]).includes('write'))
      assert.ok(flatRow(m, 'Tool Schemas').closest('.lc-br-elem')?.className.includes('lc-br-elem-on'))
      await click(flatRow(m, 'System Prompt'))
      assert.ok(textOfElement(m.container, '.lc-br-flat').includes('token estimates only'))
      await m.unmount()
    })

    test('the DNA feed text lens filters message rows, the tools group, and the system row', async () => {
      const m = await mount(h(Browser, props({ data: dnaData, headers: dnaHeaders })))
      await click(dnaButton(m))
      assert.equal(filterStat(m), '×6 ≈275')
      await typeToolSearch(m, 'bash')
      const rows = flatRows(m)
      assert.equal(rows.length, 2, 'the matching tool result and the tools group stay')
      assert.ok(text(rows[0]).includes('#2') && text(rows[1]).includes('Tool Schemas'))
      assert.equal(filterStat(m), '×2 ≈105')
      await typeToolSearch(m, 'zzz')
      assert.equal(filterStat(m), '×0 ≈0')
      assert.ok(textOfElement(m.container, '.lc-br-flat').includes('No rows match'))
      await typeToolSearch(m, '')
      assert.equal(flatRows(m).length, 6)
      assert.equal(filterStat(m), '×6 ≈275')
      await m.unmount()

      const pluginHeaders: ContextHeaders = {
        headers: [
          {
            seq: 1,
            time: 1000,
            systemTokens: 100,
            tools: [
              { name: 'bash', tokens: 50, plugin: 'dsh-shell' },
              { name: 'write', tokens: 25 },
            ],
          },
        ],
      }
      const plugin = await mount(h(Browser, props({ data: dnaData, headers: pluginHeaders })))
      await click(dnaButton(plugin))
      await typeToolSearch(plugin, 'dsh-shell')
      const pluginRows = flatRows(plugin)
      assert.equal(pluginRows.length, 1, 'the tools group stays on a plugin-only match')
      assert.ok(text(pluginRows[0]).includes('Tool Schemas'))
      assert.equal(filterStat(plugin), '×1 ≈75')
      await plugin.unmount()
    })

    test('the flat system row degrades inside itself when the epoch carries no prompt text', async () => {
      const served = withEpochContent(dnaHeaders, { 1: { tools: [{ name: 'bash', description: 'run' }] } })
      const m = await mount(h(Browser, props({ data: dnaData, ...served })))
      await click(dnaButton(m))
      await click(flatRow(m, 'System Prompt'))
      assert.ok(textOfElement(m.container, '.lc-br-flat').includes('carried no system prompt'))
      await m.unmount()
    })

    test('the DNA feed lens scans the served system prompt text, not just its preview', async () => {
      const served = withEpochContent(dnaHeaders, { 1: { system: 'You are an agent. DEEPSECRET clause.', tools: [{ name: 'bash', description: 'run' }] } })
      const m = await mount(h(Browser, props({ data: dnaData, ...served })))
      await click(dnaButton(m))
      await click(flatRow(m, 'System Prompt'))
      await flush()
      await typeToolSearch(m, 'deepsecret')
      const rows = flatRows(m)
      assert.equal(rows.length, 1, 'only the system row stays: the term sits past the 80-char preview')
      assert.ok(text(rows[0]).includes('System Prompt'))
      await m.unmount()
    })

    test('a category jump (catFocus) leaves the DNA feed for the accordion and opens that category', async () => {
      const Harness = () => {
        const [dna, setDna] = useState(true)
        const [focus, setFocus] = useState<CatFocus | null>({ cat: 'user' })
        return h(
          Browser,
          props({
            data: dnaData,
            headers: dnaHeaders,
            dna,
            onDnaChange: setDna,
            catFocus: focus,
            onCatFocusHandled: () => {
              setFocus(null)
            },
          }),
        )
      }
      const m = await mount(h(Harness))
      assert.ok(!dnaButton(m).className.includes('lc-gran-on'), 'the jump drops DNA mode')
      assertElementExists(m.container, '.lc-br-cats')
      assert.ok(textOfElement(m.container, '.lc-br-body').includes('hi'), 'the user category opened')
      await m.unmount()
    })

    test("the block map's category picks land on the feed's group rows; message categories have none to open", async () => {
      const m = await mount(h(Browser, props({ data: dnaData, headers: dnaHeaders })))
      await click(dnaButton(m))
      await click(query(m.container, '.lc-br-map-btn'))
      await click(query(regionByHead(m, 'Tool Schemas'), '.lc-map-cat-head'))
      assert.ok(flatRow(m, 'Tool Schemas').closest('.lc-br-elem')?.className.includes('lc-br-elem-on'))
      await click(query(regionByHead(m, 'User Messages'), '.lc-map-cat-head'))
      assertElementCount(m.container, '.lc-br-content', 1)
      await click(query(regionByHead(m, 'System Prompt'), '.lc-map-cat-head'))
      assert.ok(flatRow(m, 'System Prompt').closest('.lc-br-elem')?.className.includes('lc-br-elem-on'))
      await m.unmount()
    })

    test('DNA feed rows and bands echo both ways: a row lights its band, a band echoes onto its row, groups included', async () => {
      const m = await mount(h(Browser, props({ data: dnaData, headers: dnaHeaders })))
      await click(dnaButton(m))
      await hover(flatRows(m)[2].querySelector('.lc-br-elem-row')!)
      let on = bands(m).map(seg => seg.className.includes('lc-stacked-seg-on'))
      assert.deepEqual(on, [false, false, false, false, true, false, false], 'row #2 is the 5th band (n3)')
      assertElementHasClasses(m.container, '.lc-bar-tip', ['lc-bar-tip-on'])
      await unhover(flatRows(m)[2].querySelector('.lc-br-elem-row')!)
      assert.ok(bands(m).every(seg => !seg.className.includes('lc-stacked-seg-on')))
      await hover(flatRow(m, 'Tool Schemas'))
      on = bands(m).map(seg => seg.className.includes('lc-stacked-seg-on'))
      assert.deepEqual(on, [false, true, true, false, false, false, false])
      assert.ok(!query(m.container, '.lc-bar-tip').className.includes('lc-bar-tip-on'))
      await unhover(flatRow(m, 'Tool Schemas'))
      await hover(flatRow(m, 'System Prompt'))
      assert.deepEqual(
        bands(m).map(seg => seg.className.includes('lc-stacked-seg-on')),
        [true, false, false, false, false, false, false],
      )
      await unhover(flatRow(m, 'System Prompt'))
      assert.ok(bands(m).every(seg => !seg.className.includes('lc-stacked-seg-on')))

      await hover(bands(m)[4])
      assert.ok(flatRows(m)[2].className.includes('lc-br-elem-echo'))
      assert.ok(flatRows(m).every((r, i) => i === 2 || !r.className.includes('lc-br-elem-echo')))
      await unhover(bands(m)[4])
      assert.ok(flatRows(m).every(r => !r.className.includes('lc-br-elem-echo')))
      await hover(bands(m)[1])
      assert.ok(flatRow(m, 'Tool Schemas').closest('.lc-br-elem')?.className.includes('lc-br-elem-echo'))
      await unhover(bands(m)[1])
      await hover(bands(m)[0])
      assert.ok(flatRow(m, 'System Prompt').closest('.lc-br-elem')?.className.includes('lc-br-elem-echo'))
      await m.unmount()
    })

    test('a tiny item stays a hoverable filament (the minBand floor) while the tooltip reports the true share', async () => {
      const data = tl({
        current: { system: 0, tools: 0, user: 2, inject: 0, skill: 0, assistant: 998, tool: 0, total: 1000 },
        nodes: [surfaceNode({ seq: 1, tokens: 2, text: 'ok' }), surfaceNode({ seq: 2, cat: 'assistant', tokens: 998 })],
      })
      const m = await mount(h(Browser, props({ data, headers: null })))
      await click(dnaButton(m))
      const segs = bands(m)
      assert.equal(segs.length, 2)
      assert.equal(segs[0].style.width, '0.35%')
      assert.ok(Math.abs(parseFloat(segs[1].style.width) - 99.65) < 0.001)
      await hover(segs[0])
      assert.deepEqual(statRows(query(m.container, '.lc-bar-tip')), ['User Messages', '≈2', '0% of used context'])
      await click(dnaButton(m))
      assert.deepEqual(
        bands(m).map(seg => seg.style.width),
        ['0.2%', '99.8%'],
      )
      await m.unmount()
    })

    test('category mode: the open category stays lit; a pointer hover overrides the pin and the pin resumes on leave', async () => {
      const Harness = (p2: Omit<ContextBrowserProps, 'hoverKey' | 'onHoverKey'>) => {
        const [hoverKey, setHoverKey] = useState<string | null>(null)
        return h(Browser, props({ ...p2, hoverKey, onHoverKey: setHoverKey }))
      }
      const m = await mount(h(Harness, { data: dnaData, headers: dnaHeaders }))
      const stack = query(m.container, '.lc-stacked')
      assert.ok(!stack.className.includes('lc-stacked-dim'), 'nothing pinned while no category is open')
      await click(catRow(m, 'assistant'))
      assert.deepEqual(
        bands(m).map(seg => seg.className.includes('lc-stacked-seg-on')),
        [false, false, false, false, true, false],
      )
      assert.ok(stack.className.includes('lc-stacked-dim'))
      assertElementCount(m.container, '.lc-bar-tip', 0, 'category mode mounts no tooltip slot — the pin floats nothing')
      await hover(bands(m)[0])
      assert.deepEqual(
        bands(m).map(seg => seg.className.includes('lc-stacked-seg-on')),
        [true, false, false, false, false, false],
      )
      await unhover(stack)
      assert.deepEqual(
        bands(m).map(seg => seg.className.includes('lc-stacked-seg-on')),
        [false, false, false, false, true, false],
      )
      await click(catRow(m, 'assistant'))
      assert.ok(!stack.className.includes('lc-stacked-dim'))
      assert.ok(bands(m).every(seg => !seg.className.includes('lc-stacked-seg-on')))
      await m.unmount()
    })

    test('DNA mode: the open tools group lights all its bands as a group (no tooltip); a band hover overrides, the pin resumes', async () => {
      const m = await mount(h(Browser, props({ data: dnaData, headers: dnaHeaders })))
      await click(dnaButton(m))
      await click(flatRow(m, 'Tool Schemas'))
      const stack = query(m.container, '.lc-stacked')
      assert.deepEqual(
        bands(m).map(seg => seg.className.includes('lc-stacked-seg-on')),
        [false, true, true, false, false, false, false],
      )
      assert.ok(stack.className.includes('lc-stacked-dim'))
      assert.ok(!query(m.container, '.lc-bar-tip').className.includes('lc-bar-tip-on'), 'the group pin exact-matches no band — no tooltip')
      await hover(bands(m)[4])
      assertElementHasClasses(m.container, '.lc-bar-tip', ['lc-bar-tip-on'])
      assert.deepEqual(
        bands(m).map(seg => seg.className.includes('lc-stacked-seg-on')),
        [false, false, false, false, true, false, false],
      )
      await unhover(stack)
      assert.deepEqual(
        bands(m).map(seg => seg.className.includes('lc-stacked-seg-on')),
        [false, true, true, false, false, false, false],
      )
      await click(flatRow(m, 'Tool Schemas'))
      assert.ok(bands(m).every(seg => !seg.className.includes('lc-stacked-seg-on')))
      assert.ok(!stack.className.includes('lc-stacked-dim'))
      await m.unmount()
    })

    test('a push dropping the hovered band does not dim the bar with nothing lit; the pin resumes underneath', async () => {
      const m = await mount(h(Browser, props({ data: dnaData, headers: dnaHeaders })))
      await click(dnaButton(m))
      await hover(bands(m)[3])
      assert.ok(bands(m)[3].className.includes('lc-stacked-seg-on'))
      assertElementHasClasses(m.container, '.lc-stacked', ['lc-stacked-dim'])
      const pushed = tl({ current: { ...dnaData.current, user: 0, total: 255 }, requests: dnaData.requests, nodes: dnaData.nodes.filter(n => n.seq !== 2) })
      await m.update(h(Browser, props({ data: pushed, headers: dnaHeaders })))
      assert.ok(!query(m.container, '.lc-stacked').className.includes('lc-stacked-dim'))
      assert.ok(bands(m).every(seg => !seg.className.includes('lc-stacked-seg-on')))
      assert.ok(!query(m.container, '.lc-bar-tip').className.includes('lc-bar-tip-on'), 'the dead key floats no tooltip either')
      await click(bands(m)[4])
      assert.deepEqual(
        bands(m).map(seg => seg.className.includes('lc-stacked-seg-on')),
        [false, false, false, false, true, false],
      )
      await hover(bands(m)[3])
      assert.deepEqual(
        bands(m).map(seg => seg.className.includes('lc-stacked-seg-on')),
        [false, false, false, true, false, false],
      )
      await m.unmount()
    })

    test('the pin drops while the previewed step holds nothing for the open category', async () => {
      const wired = (previewSeq: number | null) => h(Browser, props({ data: dnaData, headers: dnaHeaders, previewSeq, onHoverKey: () => {} }))
      const m = await mount(wired(null))
      await click(catRow(m, 'inject'))
      assert.ok(bands(m)[3].className.includes('lc-stacked-seg-on'), 'inject pins lit on the live surface')
      await m.update(wired(20))
      assert.ok(bands(m).every(seg => !seg.className.includes('lc-stacked-seg-on')))
      assert.ok(!query(m.container, '.lc-stacked').className.includes('lc-stacked-dim'))
      await m.update(wired(null))
      assert.ok(bands(m)[3].className.includes('lc-stacked-seg-on'), 'back on the live surface the pin returns')
      await m.unmount()
    })
  })
})

describe('browserDnaWindow', () => {
  const ESTIMATE = 30

  beforeAll(() => {
    stubResizeObserver()
    stubClientSizes({ 'lc-br-scroll': { width: 500, height: 400 } })
  })

  afterAll(() => {
    vi.unstubAllGlobals()
    restoreLayout()
  })

  const NODES = Array.from({ length: 2_000 }, (_, i) => surfaceNode({ seq: i + 1, tokens: 10, time: 1_000 + i, cat: 'tool', tool: 'bash' }))

  const HEADERS: ContextHeaders = { headers: [{ seq: 0, time: 0, systemTokens: 100, tools: [{ name: 'bash', tokens: 50 }] }] }

  function data() {
    return tl({ current: { system: 0, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 20_000, total: 20_000 }, requests: [], nodes: NODES })
  }

  function toolHeaders(count: number): ContextHeaders {
    return { headers: [{ seq: 0, time: 0, systemTokens: 0, tools: Array.from({ length: count }, (_, i) => ({ name: `tool-${String(i).padStart(3, '0')}`, tokens: 10 })) }] }
  }

  function dnaRows(m: Awaited<ReturnType<typeof mount>>): HTMLElement[] {
    return queryAll(m.container, '.lc-br-flat > [data-lc-key]')
  }

  function focusedKey(): string | null {
    const active = document.activeElement
    if (!(active instanceof Element)) return null
    return active.closest<HTMLElement>('[data-lc-key]')?.dataset.lcKey ?? null
  }

  describe('ContextBrowser windowing', () => {
    test('the DNA feed stays DOM-bounded in wide and closed states and follows the scroll', async () => {
      const m = await mount(h(Browser, props({ data: data(), headers: HEADERS, dna: true, onDnaChange: () => {} })))
      try {
        const rows = queryAll(m.container, '.lc-br-elem')
        assert.ok(rows.length < 2_000, `windowed rows (${rows.length})`)
        assert.ok(rows.length > 10, 'a window wide enough to scroll through')
        assert.ok(dnaRows(m).length < 2_000)
        const pads = queryAll(m.container, '.lc-row-pad')
        assert.equal(pads.length, 1, 'only the tail spacer is present at the head')
        assert.ok(Number.parseFloat(pads[0].style.height) > 0)
        assert.ok(queryAll(m.container, '.lc-stacked-seg').length >= 2_000, 'the composition bar keeps every item')
        const scroller = query(m.container, '.lc-br-scroll')
        scroller.scrollTop = 6_000
        await act(async () => {
          scroller.dispatchEvent(new Event('scroll'))
        })
        await until(() => queryAll(m.container, '.lc-row-pad').length === 2, 'a top pad appears after scrolling')
        assert.ok(queryAll(m.container, '.lc-br-elem').length < 2_000, 'scrolled window stays bounded')
        assert.ok(!dnaRows(m).some(row => row.dataset.lcKey === 'n2000'), 'the newest rows leave the window')
        await m.unmount()
      } finally {
        await m.unmount()
      }
    })

    test('the DNA feed keeps windowing on a narrow pane and with rows of mixed measured heights', async () => {
      stubClientSizes({ 'lc-br-scroll': { width: 300, height: 400 } })
      vi.stubGlobal('ResizeObserver', ControlledResizeObserver)
      ControlledResizeObserver.reset()
      try {
        const m = await mount(h(Browser, props({ data: data(), headers: HEADERS, dna: true, onDnaChange: () => {} })))
        const observer = ControlledResizeObserver.rowObserver(target => target.classList.contains('lc-br-elem'))
        for (const target of [...observer.targets]) {
          const index = dnaRows(m).findIndex(row => row === target)
          await act(async () => {
            observer.settle(ESTIMATE + (index % 4 === 0 ? 60 : 0), target, true, 500)
          })
        }
        assert.ok(queryAll(m.container, '.lc-br-elem').length < 2_000, 'mixed heights stay windowed')
        assert.ok(queryAll(m.container, '.lc-row-pad').length <= 2)
        const first = query(m.container, '.lc-br-elem-row')
        await act(async () => {
          first.click()
        })
        assertElementCount(m.container, '.lc-br-content', 1, 'the row expands')
        assert.ok(queryAll(m.container, '.lc-br-elem').length < 2_000, 'an expanded row keeps the window')
        await m.unmount()
      } finally {
        vi.unstubAllGlobals()
        stubClientSizes({ 'lc-br-scroll': { width: 500, height: 400 } })
      }
    })

    test('hovering a composition band scrolls the window to its off-screen row', async () => {
      const m = await mount(h(Browser, props({ data: data(), headers: null, dna: true, onDnaChange: () => {} })))
      try {
        await until(() => queryAll(m.container, '.lc-br-flat > [data-lc-key]').length < 2_000, 'feed windowed')
        const segs = queryAll(m.container, '.lc-br-bar .lc-stacked-seg')
        assert.ok(segs.length > 0)
        await act(async () => {
          segs[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
        })
        await until(() => queryAll(m.container, '[data-lc-key="n1"]').length === 1, 'off-window echoed row mounted')
        assert.ok(query(m.container, '.lc-br-scroll').scrollTop > 0)
        await m.unmount()
      } finally {
        await m.unmount()
      }
    })

    test('a non-DNA category list is windowed and its header counts the full model', async () => {
      const m = await mount(h(Browser, props({ data: data(), headers: HEADERS })))
      try {
        const categories = queryAll(m.container, '.lc-br-cat-row')
        assert.equal(categories[6].getAttribute('aria-expanded'), 'false')
        await act(async () => {
          categories[6].click()
        })
        assert.equal(categories[6].getAttribute('aria-expanded'), 'true')
        assert.ok((categories[6].getAttribute('aria-controls') ?? '').length > 0)
        assert.ok(text(m.container).includes(kit.fmt(2_000)), 'the category header keeps the full count')
        const rows = queryAll(m.container, '.lc-br-elem')
        assert.ok(rows.length < 2_000, `category rows are windowed (${rows.length})`)
        assert.ok(rows.length > 8)
        assert.ok(queryAll(m.container, '.lc-row-pad').length >= 1)
        const firstRow = query(m.container, '.lc-br-elem-row')
        assert.equal(firstRow.getAttribute('aria-expanded'), 'false')
        await act(async () => {
          firstRow.click()
        })
        assertElementAttribute(m.container, '.lc-br-elem-row', 'aria-expanded', 'true')
        assert.ok(queryAll(m.container, '.lc-br-elem').length < 2_000, 'opening a row keeps the window')
        await m.unmount()
      } finally {
        await m.unmount()
      }
    })

    test('a node focus request reveals its flat row', async () => {
      const m = await mount(h(Browser, props({ data: data(), headers: null, dna: true, onDnaChange: () => {} })))
      try {
        await m.update(h(Browser, props({ data: data(), headers: null, dna: true, onDnaChange: () => {}, nodeFocus: { step: 'live', key: 'n1', cat: 'tool' }, onNodeFocusHandled: () => {} })))
        await until(() => queryAll(m.container, '[data-lc-key="n1"]').length === 1, 'the focused row mounts')
        await settle(80)
        assert.ok(query(m.container, '.lc-br-scroll').scrollTop > 0)
      } finally {
        await m.unmount()
      }
    })

    test('an absent node focus request settles without revealing a row', async () => {
      const m = await mount(h(Browser, props({ data: data(), headers: null, dna: true, onDnaChange: () => {} })))
      try {
        await m.update(h(Browser, props({ data: data(), headers: null, dna: true, onDnaChange: () => {}, nodeFocus: { step: 'live', key: 'n999999', cat: 'tool' }, onNodeFocusHandled: () => {} })))
        await settle(200)
        assert.ok(queryAll(m.container, '.lc-br-flat > [data-lc-key]').length < 2_000)
      } finally {
        await m.unmount()
      }
    })

    test('a long tool list is windowed, measured, and keyboard-reachable from first to last row', async () => {
      const m = await mount(h(Browser, props({ data: tl({}), headers: toolHeaders(500) })))
      try {
        await act(async () => {
          catRow(m, 'tools').click()
        })
        await until(() => queryAll(m.container, '.lc-br-elem-row').length > 8, 'the tool list renders')
        assert.ok(queryAll(m.container, '.lc-br-elem').length < 500, 'tool rows are windowed')
        const first = query(m.container, '.lc-br-elem-row')
        await act(async () => {
          first.focus()
          first.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
        })
        await until(() => focusedKey() === 'tool:tool-499', 'End reaches and focuses the last tool')
        await act(async () => {
          document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
        })
        await until(() => focusedKey() === 'tool:tool-000', 'Home returns focus to the first tool')
        assert.ok(queryAll(m.container, '.lc-br-elem').length < 500)
        await m.unmount()
      } finally {
        await m.unmount()
      }
    })

    test('expanding a windowed category keeps the scroll position on its first leading measurement', async () => {
      const proto = HTMLElement.prototype
      const saved = Object.getOwnPropertyDescriptor(proto, 'getBoundingClientRect')!
      const rect = (top: number, height: number): DOMRect => ({ top, y: top, bottom: top + height, left: 0, x: 0, right: 500, width: 500, height, toJSON: () => ({}) })
      let m: Mounted | null = null
      try {
        m = await mount(h(Browser, props({ data: tl({}), headers: toolHeaders(500) })))
        const scroller = query(m.container, '.lc-br-scroll')
        Object.defineProperty(proto, 'getBoundingClientRect', {
          configurable: true,
          value(this: HTMLElement): DOMRect {
            if (this.classList.contains('lc-br-scroll')) return rect(0, 400)
            if (this.classList.contains('lc-br-rows')) return rect(128 - scroller.scrollTop, 20)
            return (saved.value as (this: Element) => DOMRect).call(this)
          },
        })
        scroller.scrollTop = 90
        await act(async () => {
          catRow(m!, 'tools').click()
        })
        await until(() => queryAll(m!.container, '.lc-br-elem-row').length > 8, 'the tool list renders')
        assert.equal(scroller.scrollTop, 90, 'the first leading measurement is not a list shift')
        await m.unmount()
      } finally {
        await m?.unmount()
        Object.defineProperty(proto, 'getBoundingClientRect', saved)
      }
    })

    test('DNA rows keep one roving tab stop and End/Home reach the last and first message', async () => {
      const m = await mount(h(Browser, props({ data: data(), headers: null, dna: true, onDnaChange: () => {} })))
      try {
        await until(() => queryAll(m.container, '.lc-br-flat > [data-lc-key]').length < 2_000, 'feed windowed')
        const stops = queryAll(m.container, '.lc-br-elem-row').filter(row => row.tabIndex === 0)
        assert.equal(stops.length, 1, 'one tab stop for the flat feed')
        await act(async () => {
          stops[0].focus()
          stops[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
        })
        await until(() => focusedKey() === 'n1', 'End reaches and focuses the oldest message')
        await act(async () => {
          document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
        })
        await until(() => focusedKey() === 'n2000', 'Home returns focus to the newest message')
        await m.unmount()
      } finally {
        await m.unmount()
      }
    })
  })
})

describe('browserFocus', () => {
  describe('ContextBrowser focus bridges', () => {
    const headers: ContextHeaders = {
      headers: [
        {
          seq: 1,
          time: 1,
          systemTokens: 3,
          tools: [
            { name: 'beta', tokens: 50 },
            { name: 'alpha', tokens: 10 },
          ],
        },
      ],
    }
    const data = tl({
      current: { system: 10, tools: 60, user: 10, inject: 0, skill: 0, assistant: 0, tool: 0, total: 80 },
      requests: [req({ seq: 10, turn: 1, step: 0, total: 80 }), req({ seq: 20, turn: 1, step: 1, total: 80 })],
      nodes: [surfaceNode({ seq: 1, tokens: 5, text: 'focusable' }), surfaceNode({ seq: 11, cat: 'assistant', tokens: 5, text: 'answer' })],
    })
    const convNodes: ConversationNodeLike[] = [{ kind: 'user', seq: 1, content: [{ type: 'text', text: 'focusable' }] }]

    test('nodeFocus selects the step, opens the node, reveals it within the card only, and clears', async () => {
      const scrolls: unknown[] = []
      const orig = Reflect.get(Element.prototype, 'scrollIntoView')
      Element.prototype.scrollIntoView = function (this: Element, arg?: unknown) {
        scrolls.push(arg)
      }
      try {
        let handled = 0
        const m = await mount(h(Browser, props({ data, headers, convNodes })))
        await m.update(
          h(
            Browser,
            props({
              data,
              headers,
              convNodes,
              nodeFocus: { step: 'live', key: 'n1', cat: 'user' },
              onNodeFocusHandled: () => {
                handled += 1
              },
            }),
          ),
        )
        assert.equal(handled, 1)
        const onRows = queryAll(m.container, '.lc-br-elem-on')
        assert.equal(onRows.length, 1)
        assert.ok(text(onRows[0]).includes('focusable'))
        assert.deepEqual(scrolls, [], 'the open row reveals inside the card — never a scrollIntoView that could drag the page')
        await m.update(
          h(
            Browser,
            props({
              data,
              headers,
              convNodes,
              nodeFocus: { step: 20, key: 'n1', cat: 'user' },
              onNodeFocusHandled: () => {
                handled += 1
              },
            }),
          ),
        )
        assert.ok(textOfElement(m.container, '.lc-br-meta').includes('Turn 1 · Step 1'))
        assert.equal(handled, 2)
        await m.update(h(Browser, props({ data, headers, convNodes, nodeFocus: { step: 'live', key: 'n999', cat: 'user' } })))
        assertElementCount(m.container, '.lc-br-elem-on', 0)
        await m.unmount()
      } finally {
        Element.prototype.scrollIntoView = orig
      }
    })

    test('pinSeq selects the pinned step and unpinning returns to live (accordion resets)', async () => {
      const m = await mount(h(Browser, props({ data, headers })))
      await click(catRow(m, 'user'))
      assertElementCount(m.container, '.lc-br-body', 1)
      await m.update(h(Browser, props({ data, headers, pinSeq: 10 })))
      assert.ok(textOfElement(m.container, '.lc-br-meta').includes('Turn 1 · Step 0'))
      assertElementCount(m.container, '.lc-br-body', 0, 'pinning resets the accordion')
      assert.equal(pickValue(m), '10')
      await m.update(h(Browser, props({ data, headers, pinSeq: null })))
      assert.ok(textOfElement(m.container, '.lc-br-meta').includes('Live · Next Request'))
      await m.unmount()
    })
  })

  describe('ContextBrowser open-category reporting', () => {
    test('toggling categories and step picks report the open category outward', async () => {
      const data = tl({
        requests: [req({ seq: 10, turn: 1, step: 0 }), req({ seq: 20, turn: 2, step: 0 })],
        nodes: [surfaceNode({ seq: 1, cat: 'user', text: 'hi' }), surfaceNode({ seq: 2, cat: 'user', text: 'again' }), surfaceNode({ seq: 3, cat: 'tool', tokens: 30, tool: 'bash', text: 'out' })],
      })
      const opens: (string | null)[] = []
      const onOpenCat = (c: string | null): void => {
        opens.push(c)
      }
      const m = await mount(h(Browser, props({ data, onOpenCat })))
      assert.deepEqual(opens, [null], 'the mount-time pin pass reports the closed accordion')
      await click(catRow(m, 'user'))
      assert.deepEqual(opens, [null, 'user'])
      await click(catRow(m, 'user'))
      assert.deepEqual(opens, [null, 'user', null])
      await click(catRow(m, 'tool'))
      assert.deepEqual(opens, [null, 'user', null, 'tool'])
      await pickStep(m, '20')
      assert.deepEqual(opens, [null, 'user', null, 'tool', null], 'a step pick closes the open category')
      await m.unmount()

      const data2 = tl({ requests: [req({ seq: 10, turn: 1, step: 0 })], nodes: [surfaceNode({ seq: 1, cat: 'user', text: 'hi' })] })
      const opens2: (string | null)[] = []
      const onOpenCat2 = (c: string | null): void => {
        opens2.push(c)
      }
      const m2 = await mount(h(Browser, props({ data: data2, onOpenCat: onOpenCat2 })))
      await m2.update(h(Browser, props({ data: data2, onOpenCat: onOpenCat2, pinSeq: 10 })))
      assert.deepEqual(opens2, [null, null], 'pinning resets the accordion')
      await m2.update(h(Browser, props({ data: data2, onOpenCat: onOpenCat2, pinSeq: 10, nodeFocus: { step: 'live', key: 'n1', cat: 'tool' }, onNodeFocusHandled: () => {} })))
      assert.deepEqual(opens2, [null, null, 'tool'], 'the reveal opens the node category')
      await m2.unmount()
    })

    test('catFocus opens the named category on the live surface, picking the kind chip', async () => {
      const data = tl({
        requests: [req({ seq: 10, turn: 1, step: 0 })],
        nodes: [
          surfaceNode({ seq: 1, cat: 'skill', tokens: 5, skill: 'pdf', text: 'instructions' }),
          surfaceNode({ seq: 2, cat: 'assistant', tokens: 5, text: 'an answer' }),
          surfaceNode({ seq: 3, cat: 'assistant', tokens: 5, calls: ['bash'] }),
        ],
      })
      const opens: (string | null)[] = []
      const onOpenCat = (c: string | null): void => {
        opens.push(c)
      }
      let handled = 0
      const m = await mount(h(Browser, props({ data, onOpenCat })))
      await m.update(
        h(
          Browser,
          props({
            data,
            onOpenCat,
            catFocus: { cat: 'assistant', kind: 'answer' },
            onCatFocusHandled: () => {
              handled += 1
            },
          }),
        ),
      )
      assert.equal(handled, 1)
      assert.deepEqual(opens, [null, 'assistant'])
      assert.ok(catRow(m, 'assistant').className.includes('lc-br-cat-open'))
      const assistantCat = catRow(m, 'assistant').parentElement as HTMLElement
      const chips = queryAll(assistantCat, '.lc-gran-btn')
      const answerChip = chips.find(b => text(b).includes('Answer'))
      assert.ok(answerChip?.className.includes('lc-gran-on'), 'the answer chip is picked')
      const shownRows = queryAll(assistantCat, '.lc-br-elem')
      assert.equal(shownRows.length, 1, 'only the textual reply survives the answer filter')
      assert.ok(text(shownRows[0]).includes('an answer'))
      await m.update(
        h(
          Browser,
          props({
            data,
            onOpenCat,
            catFocus: { cat: 'skill' },
            onCatFocusHandled: () => {
              handled += 1
            },
          }),
        ),
      )
      assert.equal(handled, 2)
      assert.deepEqual(opens, [null, 'assistant', 'skill'])
      assert.ok(catRow(m, 'skill').className.includes('lc-br-cat-open'))
      assert.ok(!catRow(m, 'assistant').className.includes('lc-br-cat-open'), 'the previous category closed')
      await m.unmount()
    })
  })

  describe('ContextBrowser step picker bounds', () => {
    test('a long session caps the option list to the newest steps and follows an older selection', async () => {
      const requests = Array.from({ length: 600 }, (_, i) => req({ seq: i + 1, turn: i + 1, step: 0 }))
      const data = tl({ requests, nodes: [surfaceNode({ seq: 1, tokens: 5 })] })
      const m = await mount(h(Browser, props({ data, headers: null })))
      try {
        let options = await pickLabels(m)
        assert.equal(options.length, 501, 'live view lists the live option plus the newest 500 steps')
        await m.update(h(Browser, props({ data, headers: null, pinSeq: 40 })))
        options = await pickLabels(m)
        assert.equal(options.length, 501, 'an old selection re-anchors the option window around it')
        assert.equal(pickValue(m), '40', 'the pinned old step stays selectable in the windowed list')
        assert.ok(
          options.some(label => label.includes('T260')),
          'the window centers on the pinned step',
        )
        await m.update(h(Browser, props({ data, headers: null, pinSeq: null })))
        options = await pickLabels(m)
        assert.equal(pickValue(m), 'live')
        assert.equal(options.length, 501, 'the live view lists the live option plus the newest 500 steps')
        assert.deepEqual(await pickFind(m, 'T1 · S0'), ['T1 · S0'], 'the filter reaches a step outside the window')
        assert.deepEqual(await pickFind(m, 'Live'), ['Live'], 'the live row is searchable too')
        assert.equal((await pickFind(m, 'T')).length, 500, 'the full search still caps its matches')
      } finally {
        await m.unmount()
      }
    })

    test('a session at or below the cap lists every step', async () => {
      const requests = Array.from({ length: 500 }, (_, i) => req({ seq: i + 1, turn: i + 1, step: 0 }))
      const data = tl({ requests, nodes: [surfaceNode({ seq: 1, tokens: 5 })] })
      const m = await mount(h(Browser, props({ data, headers: null })))
      try {
        const options = await pickLabels(m)
        assert.equal(options.length, 501)
        assert.ok(options.some(label => label.includes('T1 ·')))
      } finally {
        await m.unmount()
      }
    })
  })
})
