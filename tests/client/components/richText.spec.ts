// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h } from 'react'
import { afterEach, describe, test, vi } from 'vitest'
import { jsonOf, makeRichText, markMatches, type RichMode } from '../../../src/client/components/richText'
import { assertElementCount, assertElementExists, assertElementText, assertElementTexts, textsOfElements, click, hover, makeKit, mount, query, queryAll, typeText, until } from '../helpers/kit'

describe('richText', () => {
  const kit = makeKit()
  const { RichText, RichSwitch, useRichMode } = makeRichText(kit)

  const SAMPLE = '# Title\n\nsome **bold** text'
  const JSON_SAMPLE = '{"name": "dsh", "meta": {"tags": ["a", "b"], "ver": 2}}'

  function rawText(container: ParentNode): string {
    return textsOfElements(container, '.lc-ts-line').join('\n')
  }

  function Harness(props: { text: string }) {
    const [mode, setMode, json] = useRichMode(props.text)
    return h('div', {}, h(RichSwitch, { mode, json, onPick: setMode }), h(RichText, { text: props.text, mode }))
  }

  describe('RichText', () => {
    test('md mode renders real markdown through the shared MarkdownText', async () => {
      const m = await mount(h(RichText, { text: SAMPLE, mode: 'md' }))
      const box = query(m.container, '.lc-ts-desc-md')
      assertElementText(box, 'h1', 'Title')
      assertElementText(box, 'strong', 'bold')
      await m.unmount()
    })

    test('raw mode renders one numbered line span per source line, dropping only a trailing newline row', async () => {
      const m = await mount(h(RichText, { text: SAMPLE, mode: 'raw' }))
      assert.equal(rawText(m.container), SAMPLE)
      assertElementCount(m.container, '.lc-ts-line', 3)
      assertElementCount(m.container, 'h1', 0)
      await m.unmount()

      const trailing = await mount(h(RichText, { text: 'a\n\nb\n', mode: 'raw' }))
      assertElementTexts(trailing.container, '.lc-ts-line', ['a', '', 'b'])
      await trailing.unmount()

      const empty = await mount(h(RichText, { text: '', mode: 'raw' }))
      assertElementTexts(empty.container, '.lc-ts-line', [''])
      await empty.unmount()
    })

    test('json mode renders the tree two levels deep and restores the previously focused element', async () => {
      const outside = document.createElement('button')
      document.body.appendChild(outside)
      outside.focus()
      const m = await mount(h(RichText, { text: JSON_SAMPLE, mode: 'json' }))
      const tree = query(m.container, '.lc-ts-desc-json [role=tree]')
      assert.equal(tree.getAttribute('aria-label'), 'JSON Content')
      const rows = queryAll(m.container, '[role=treeitem]')
      assert.equal(rows.length, 4)
      assert.match(rows.map(r => r.textContent).join('|'), /tags/)
      assert.equal(document.activeElement, outside, 'the second-level auto-open never steals focus')
      await hover(rows[0])
      const copy = query(m.container, '[data-json-copy-button]')
      assert.equal(copy.getAttribute('title'), 'Copy value; right-click for copy options')
      outside.remove()
      await m.unmount()
    })

    test('json mode caps the second-level auto-open at 100 nodes', async () => {
      const wide = JSON.stringify(Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`k${i}`, { v: i }])))
      const m = await mount(h(RichText, { text: wide, mode: 'json' }))
      const open = queryAll(m.container, '[data-json-expander][aria-expanded=true]')
      assert.equal(open.length, 100)
      await m.unmount()
    })

    test('a data swap keeps a still-keyed node expanded without re-toggling it', async () => {
      const m = await mount(h(RichText, { text: '{"a": {"x": 1}}', mode: 'json' }))
      assertElementCount(m.container, '[role=treeitem]', 2)
      await m.update(h(RichText, { text: '{"a": {"y": 2}}', mode: 'json' }))
      const rows = queryAll(m.container, '[role=treeitem]')
      assert.equal(rows.length, 2, 'the swap did not collapse or double-toggle the keyed node')
      assert.match(rows[1].textContent ?? '', /y/)
      await m.unmount()
    })

    test('json mode on a text that no longer parses degrades to markdown', async () => {
      const m = await mount(h(RichText, { text: '{not json', mode: 'json' }))
      assertElementExists(m.container, '.lc-ts-desc-md')
      assertElementCount(m.container, '[role=tree]', 0)
      await m.unmount()
    })
  })

  describe('jsonOf', () => {
    test('parses whole-text objects and arrays; rejects non-bracket leads, broken payloads, and trailing garbage', () => {
      assert.deepEqual(jsonOf('{"a": 1}'), { a: 1 })
      assert.deepEqual(jsonOf('  [1, "x"]\n'), [1, 'x'])
      assert.deepEqual(jsonOf('{}'), {})
      assert.equal(jsonOf('plain text'), null)
      assert.equal(jsonOf('"quoted"'), null)
      assert.equal(jsonOf('{not json'), null)
      assert.equal(jsonOf('{"a": 1} extra'), null)
    })
  })

  describe('RichSwitch', () => {
    test('two segments with titles; the active mode carries the on class; clicks report the pick', async () => {
      const picks: RichMode[] = []
      const m = await mount(h(RichSwitch, { mode: 'md', onPick: m2 => picks.push(m2) }))
      const buttons = queryAll(m.container, '.lc-gran-btn')
      assert.equal(buttons.length, 2)
      assert.equal(buttons[0].textContent, 'Raw')
      assert.equal(buttons[0].getAttribute('title'), 'View Raw Text')
      assert.ok(!buttons[0].className.includes('lc-gran-on'))
      assert.equal(buttons[1].textContent, 'Markdown')
      assert.equal(buttons[1].getAttribute('title'), 'View as Markdown')
      assert.ok(buttons[1].className.includes('lc-gran-on'))
      await click(buttons[0])
      await click(buttons[1])
      assert.deepEqual(picks, ['raw', 'md'])
      await m.unmount()

      const json = await mount(h(RichSwitch, { mode: 'json', json: true, onPick: () => {} }))
      const jsonButtons = queryAll(json.container, '.lc-gran-btn')
      assert.deepEqual(
        jsonButtons.map(b => b.textContent),
        ['Raw', 'JSON'],
      )
      assert.equal(jsonButtons[1].getAttribute('title'), 'View as JSON Tree')
      assert.ok(jsonButtons[1].className.includes('lc-gran-on'))
      await json.unmount()
    })
  })

  describe('useRichMode', () => {
    test('defaults to markdown and flips to raw via the switch', async () => {
      const m = await mount(h(Harness, { text: SAMPLE }))
      assertElementExists(m.container, '.lc-ts-desc-md')
      const buttons = queryAll(m.container, '.lc-gran-btn')
      await click(buttons[0])
      assert.equal(rawText(m.container), SAMPLE)
      await click(queryAll(m.container, '.lc-gran-btn')[1])
      assertElementText(m.container, '.lc-ts-desc-md h1', 'Title')
      await m.unmount()
    })

    test('a JSON body opens on the tree, markdown unoffered; raw stays one click away', async () => {
      const m = await mount(h(Harness, { text: JSON_SAMPLE }))
      assertElementExists(m.container, '.lc-ts-desc-json [role=tree]')
      const buttons = queryAll(m.container, '.lc-gran-btn')
      assert.deepEqual(
        buttons.map(b => b.textContent),
        ['Raw', 'JSON'],
      )
      await click(buttons[0])
      assert.equal(rawText(m.container), JSON_SAMPLE)
      await click(queryAll(m.container, '.lc-gran-btn')[1])
      assertElementExists(m.container, '.lc-ts-desc-json [role=tree]')
      await m.unmount()
    })

    test('a stale json pick falls back to markdown when the body stops parsing', async () => {
      const m = await mount(h(Harness, { text: JSON_SAMPLE }))
      assertElementExists(m.container, '.lc-ts-desc-json')
      await m.update(h(Harness, { text: SAMPLE }))
      assertElementExists(m.container, '.lc-ts-desc-md', 'the explicit json pick did not survive a non-JSON body')
      assertElementTexts(m.container, '.lc-gran-btn', ['Raw', 'Markdown'])
      await m.unmount()
    })
  })

  describe('RichCopy', () => {
    const { RichCopy } = makeRichText(kit)

    function stubClipboard(writeText: (text: string) => Promise<void>): void {
      Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText } })
    }

    afterEach(() => {
      vi.useRealTimers()
      Reflect.deleteProperty(window.navigator, 'clipboard')
    })

    test('an accepted write flips to the check glyph, ignores a repeat click, then resets', async () => {
      vi.useFakeTimers()
      const writes: string[] = []
      stubClipboard(async text => {
        writes.push(text)
      })
      const m = await mount(h(RichCopy, { text: SAMPLE }))
      const button = query(m.container, '.lc-rich-copy')
      assert.ok(!button.className.includes('lc-rich-copy-on'))
      assert.equal(button.getAttribute('title'), 'Copy Raw Text')
      await click(button)
      assert.deepEqual(writes, [SAMPLE], 'the exact source text reached the clipboard host')
      assert.ok(button.className.includes('lc-rich-copy-on'))
      assert.equal(button.getAttribute('title'), 'Copied')
      await click(button)
      assert.deepEqual(writes, [SAMPLE])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1200)
      })
      assert.ok(!button.className.includes('lc-rich-copy-on'))
      assert.equal(button.getAttribute('title'), 'Copy Raw Text')
      await m.unmount()
    })

    test('a rejected host write claims no success (no clipboard in jsdom)', async () => {
      const m = await mount(h(RichCopy, { text: SAMPLE }))
      const button = query(m.container, '.lc-rich-copy')
      await click(button)
      assert.ok(!button.className.includes('lc-rich-copy-on'))
      assert.equal(button.getAttribute('title'), 'Copy Raw Text')
      await m.unmount()
    })

    test('a write settling after unmount schedules no reset timer', async () => {
      vi.useFakeTimers()
      let resolveWrite: (() => void) | undefined
      stubClipboard(
        () =>
          new Promise<void>(resolve => {
            resolveWrite = resolve
          }),
      )
      const m = await mount(h(RichCopy, { text: SAMPLE }))
      await click(query(m.container, '.lc-rich-copy'))
      await m.unmount()
      await act(async () => {
        resolveWrite?.()
        await Promise.resolve()
      })
      assert.equal(vi.getTimerCount(), 0)
    })
  })

  describe('markMatches', () => {
    test('an empty query is a no-op with a safe restore', () => {
      const root = document.createElement('div')
      root.textContent = 'plain'
      const found = markMatches(root, '', 0)
      assert.equal(found.count, 0)
      assert.equal(found.capped, false)
      found.restore()
      assert.equal(root.textContent, 'plain')
    })

    test('maps folded offsets back onto original characters and supports no-scroll marking', () => {
      const root = document.createElement('div')
      root.textContent = 'x İX'
      document.body.appendChild(root)
      const found = markMatches(root, 'x', 1)
      assert.equal(found.count, 2)
      assert.deepEqual(
        Array.from(root.querySelectorAll('mark'), mark => mark.textContent),
        ['x', 'X'],
      )
      assert.ok(root.querySelectorAll('mark')[1].classList.contains('lc-find-mark-on'))
      found.restore()
      assert.equal(root.textContent, 'x İX')
      const quiet = markMatches(root, 'İ', 0, undefined, false)
      assert.equal(quiet.count, 1)
      assert.deepEqual(
        Array.from(root.querySelectorAll('mark'), mark => mark.textContent),
        ['İ'],
      )
      quiet.restore()
      root.remove()
    })

    test('restores original text only while marked nodes keep the expected prefix', () => {
      const normal = document.createElement('div')
      normal.textContent = 'alpha beta'
      document.body.appendChild(normal)
      const plain = markMatches(normal, 'alpha', 0)
      plain.restore(new Set([document.createElement('div')]))
      assert.equal(normal.textContent, 'alpha beta')
      assert.equal(normal.querySelectorAll('mark').length, 0)
      normal.remove()

      const changed = document.createElement('div')
      changed.textContent = 'alpha beta'
      document.body.appendChild(changed)
      const changedNode = changed.firstChild as Text
      const skipped = markMatches(changed, 'alpha', 0)
      skipped.restore(new Set([changedNode]))
      assert.equal(changedNode.data, '')
      assert.equal(changed.querySelectorAll('mark').length, 0)
      changed.remove()

      const mutated = document.createElement('div')
      mutated.textContent = 'alpha beta'
      document.body.appendChild(mutated)
      const mutatedNode = mutated.firstChild as Text
      const changedData = markMatches(mutated, 'alpha', 0)
      mutatedNode.data = 'changed'
      changedData.restore()
      assert.equal(mutatedNode.data, 'changed')
      assert.equal(mutated.querySelectorAll('mark').length, 0)
      mutated.remove()

      const detached = document.createElement('div')
      detached.textContent = 'alpha beta'
      const detachedNode = detached.firstChild as Text
      const gone = markMatches(detached, 'alpha', 0)
      gone.restore()
      assert.equal(detachedNode.data, '')
      assert.equal(detached.querySelectorAll('mark').length, 0)
    })
  })

  describe('useRichFind', () => {
    const { useRichFind } = makeRichText(kit)

    afterEach(() => {
      vi.useRealTimers()
    })

    function FindHarness(props: { text: string; mode?: RichMode }) {
      const find = useRichFind(props.text, props.mode ?? 'raw')
      return h('div', {}, find.button, find.bar, h('div', { key: find.bodyKey, ref: find.bodyRef }, h(RichText, { text: props.text, mode: props.mode ?? 'raw' })))
    }

    async function openFind(container: HTMLElement): Promise<HTMLInputElement> {
      await click(query(container, '.lc-find-btn'))
      return query<HTMLInputElement>(container, '.lc-find-input')
    }

    async function settle(): Promise<void> {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150)
      })
    }

    function barButtons(container: HTMLElement): HTMLElement[] {
      return queryAll(query(container, '.lc-find'), '.lc-find-btn')
    }

    test('the toggle opens the bar with the input focused; the close button folds it back', async () => {
      const m = await mount(h(FindHarness, { text: SAMPLE }))
      const toggle = query(m.container, '.lc-find-btn')
      assert.equal(toggle.getAttribute('title'), 'Find in Text')
      assertElementCount(m.container, '.lc-find', 0)
      await click(toggle)
      const input = query<HTMLInputElement>(m.container, '.lc-find-input')
      assert.equal(document.activeElement, input, 'the input takes focus on open')
      assert.equal(input.placeholder, 'Find…')
      assert.ok(toggle.className.includes('lc-find-btn-on'))
      const close = barButtons(m.container)[2]
      assert.equal(close.getAttribute('title'), 'Close Find')
      await click(close)
      assertElementCount(m.container, '.lc-find', 0)
      assert.ok(!query(m.container, '.lc-find-btn').className.includes('lc-find-btn-on'))
      await m.unmount()
    })

    test('a settled query highlights case-insensitive matches and counts the active one', async () => {
      vi.useFakeTimers()
      const m = await mount(h(FindHarness, { text: 'Alpha beta ALPHA other' }))
      const input = await openFind(m.container)
      await typeText(input, 'alpha')
      assertElementCount(m.container, '.lc-find-mark', 0, 'no scan before the debounce settles')
      await settle()
      const marks = queryAll(m.container, '.lc-find-mark')
      assert.deepEqual(
        marks.map(x => x.textContent),
        ['Alpha', 'ALPHA'],
      )
      assertElementText(m.container, '.lc-find-count', '1/2')
      assert.ok(marks[0].className.includes('lc-find-mark-on'))
      assertElementCount(m.container, '.lc-find-mark-on', 1)
      await m.unmount()

      const rapid = await mount(h(FindHarness, { text: 'alpha alphabet beta' }))
      const rapidInput = await openFind(rapid.container)
      await typeText(rapidInput, 'a')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50)
      })
      await typeText(rapidInput, 'al')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50)
      })
      assertElementCount(rapid.container, '.lc-find-mark', 0, 'keystrokes inside the window never scanned')
      await typeText(rapidInput, 'alp')
      await settle()
      assertElementTexts(rapid.container, '.lc-find-mark', ['alp', 'alp'])
      await rapid.unmount()
    })

    test('Enter and Shift+Enter cycle the active match with wraparound; the chevrons do the same', async () => {
      vi.useFakeTimers()
      const m = await mount(h(FindHarness, { text: 'one two one two one' }))
      const input = await openFind(m.container)
      await typeText(input, 'one')
      await settle()
      assertElementText(m.container, '.lc-find-count', '1/3')
      const enter = (shift: boolean) =>
        act(async () => {
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: shift, bubbles: true, cancelable: true }))
        })
      await enter(false)
      assertElementText(m.container, '.lc-find-count', '2/3')
      await enter(false)
      await enter(false)
      assertElementText(m.container, '.lc-find-count', '1/3', 'Enter wraps past the last match')
      await enter(true)
      assertElementText(m.container, '.lc-find-count', '3/3', 'Shift+Enter walks backwards')
      const [prev, next] = barButtons(m.container)
      assert.equal(prev.getAttribute('title'), 'Previous Match')
      assert.equal(next.getAttribute('title'), 'Next Match')
      await click(next)
      assertElementText(m.container, '.lc-find-count', '1/3')
      await click(prev)
      assertElementText(m.container, '.lc-find-count', '3/3')
      assert.ok(queryAll(m.container, '.lc-find-mark')[2].className.includes('lc-find-mark-on'))
      await m.unmount()
    })

    test('Escape clears the query and marks first, then folds the bar; the body text is byte-identical afterwards', async () => {
      vi.useFakeTimers()
      const source = 'Alpha beta ALPHA other'
      const m = await mount(h(FindHarness, { text: source }))
      const input = await openFind(m.container)
      await typeText(input, 'alpha')
      await settle()
      assertElementCount(m.container, '.lc-find-mark', 2)
      assert.equal(rawText(m.container), source, 'marks never alter the copyable source text')
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', shiftKey: true, bubbles: true, cancelable: true }))
      })
      assert.equal(input.value, 'alpha', 'a modified Escape does not clear')
      assertElementCount(m.container, '.lc-find', 1, 'nor does it fold the bar')
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      assert.equal(input.value, '', 'the typed query is cleared first')
      assertElementCount(m.container, '.lc-find', 1, 'the bar stays open for a fresh query')
      assertElementCount(m.container, '.lc-find-mark', 0)
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      assertElementCount(m.container, '.lc-find', 0, 'an empty field folds the bar')
      assert.equal(rawText(m.container), source, 'the restore rebuilt the exact original text nodes')
      await m.unmount()
    })

    test('a match spanning two text nodes is marked across both, and the restore rebuilds them', async () => {
      vi.useFakeTimers()
      const Body = () => h('div', {}, h('span', { style: { color: 'red' } }, 'alpha '), h('span', {}, 'beta gamma'))
      function SplitHarness() {
        const find = useRichFind('alpha beta gamma', 'raw')
        return h('div', {}, find.button, find.bar, h('div', { key: find.bodyKey, ref: find.bodyRef, className: 'split-body' }, h(Body, {})))
      }
      const m = await mount(h(SplitHarness, {}))
      const input = await openFind(m.container)
      await typeText(input, 'alpha beta')
      await settle()
      const marks = queryAll(m.container, '.lc-find-mark')
      assert.deepEqual(
        marks.map(x => x.textContent),
        ['alpha ', 'beta'],
        'one mark per text node the match covers',
      )
      assertElementText(m.container, '.lc-find-count', '1/1', 'the pieces count as one match')
      assert.ok(
        marks.every(mark => mark.className.includes('lc-find-mark-on')),
        'every piece of the active match carries the active tone',
      )
      await typeText(input, '')
      const body = query(m.container, '.split-body')
      assertElementCount(body, '.lc-find-mark', 0)
      assertElementTexts(body, 'span', ['alpha ', 'beta gamma'], 'the split nodes are back in one piece each')
      await m.unmount()
    })

    test('deleting the whole query clears the marks at once, without the debounce', async () => {
      vi.useFakeTimers()
      const m = await mount(h(FindHarness, { text: 'alpha beta' }))
      const input = await openFind(m.container)
      await typeText(input, 'alpha')
      await settle()
      assertElementCount(m.container, '.lc-find-mark', 1)
      await typeText(input, '')
      assertElementCount(m.container, '.lc-find-mark', 0, 'an empty query applies immediately')
      assertElementCount(m.container, '.lc-find-count', 0)
      await m.unmount()
    })

    test('zero matches shows 0/0 and disables the chevrons; stray keys and Enter are harmless', async () => {
      vi.useFakeTimers()
      const m = await mount(h(FindHarness, { text: 'alpha beta' }))
      const input = await openFind(m.container)
      await typeText(input, 'zzz')
      await settle()
      assertElementText(m.container, '.lc-find-count', '0/0')
      const [prev, next] = barButtons(m.container)
      assert.ok((prev as HTMLButtonElement).disabled)
      assert.ok((next as HTMLButtonElement).disabled)
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }))
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
      assertElementText(m.container, '.lc-find-count', '0/0')
      await m.unmount()
    })

    test('a body swap under a live lens clamps the active index onto the shorter match list', async () => {
      vi.useFakeTimers()
      const m = await mount(h(FindHarness, { text: 'one one one' }))
      const input = await openFind(m.container)
      await typeText(input, 'one')
      await settle()
      const [, next] = barButtons(m.container)
      await click(next)
      await click(next)
      assertElementText(m.container, '.lc-find-count', '3/3')
      await m.update(h(FindHarness, { text: 'one two' }))
      assertElementText(m.container, '.lc-find-count', '1/1', 'the active match fell back onto the last survivor')
      assertElementCount(m.container, '.lc-find-mark-on', 1)
      assert.equal(rawText(m.container), 'one two', 'the new body renders its exact source')
      await m.unmount()
    })

    test('matches beyond the cap stop at 500 rendered marks and the counter admits it', async () => {
      vi.useFakeTimers()
      const m = await mount(h(FindHarness, { text: Array(600).fill('x').join(' ') }))
      const input = await openFind(m.container)
      await typeText(input, 'x')
      await settle()
      assertElementCount(m.container, '.lc-find-mark', 500)
      assertElementText(m.container, '.lc-find-count', '1/500+')
      await m.unmount()
    })

    test('markdown mode marks the rendered body too', async () => {
      vi.useFakeTimers()
      const m = await mount(h(FindHarness, { text: SAMPLE, mode: 'md' }))
      const input = await openFind(m.container)
      await typeText(input, 'bold')
      await settle()
      const marks = queryAll(query(m.container, '.lc-ts-desc-md'), '.lc-find-mark')
      assert.deepEqual(
        marks.map(x => x.textContent),
        ['bold'],
      )
      assertElementText(m.container, '.lc-find-count', '1/1')
      await m.unmount()
    })

    test('markdown search skips code block chrome and hidden labels', async () => {
      vi.useFakeTimers()
      const m = await mount(h(FindHarness, { text: 'Copy this\n\n```txt\nCopy code\n```', mode: 'md' }))
      const input = await openFind(m.container)
      await typeText(input, 'Copy')
      await settle()
      await until(() => queryAll(m.container, 'mark.lc-find-mark').length === 2, 'only prompt text is marked')
      assertElementText(m.container, '.lc-find-count', '1/2')
      assert.equal(query(m.container, '[data-code-block-banner]').querySelector('mark'), null)
      await m.unmount()
    })
  })
})
