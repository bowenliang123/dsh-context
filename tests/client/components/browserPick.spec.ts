// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h, useState, type ReactElement } from 'react'
import { describe, test, vi } from 'vitest'
import type { StepPickOption } from '../../../src/client/components/browserHelpers'
import { StepPick } from '../../../src/client/components/browserPick'
import {
  ControlledResizeObserver,
  click,
  fireScroll,
  hover,
  keydown,
  mount,
  press,
  query,
  text,
  typeText,
  type Mounted,
  assertElementCount,
  assertElementMissing,
  textsOfElements,
  assertElementText,
} from '../helpers/kit'

const OPTIONS = [
  { value: 'live', label: 'Live' },
  { value: '20', label: 'T2 · S0' },
  { value: '10', label: 'T1 · S0' },
]

function searchOptions(queryText: string): StepPickOption[] {
  const q = queryText.trim().toLowerCase()
  return OPTIONS.filter(option => `${option.label} ${option.value}`.toLowerCase().includes(q))
}

function Harness(props: { initial?: string; onChange?: (next: string) => void }): ReactElement {
  const [value, setValue] = useState(props.initial ?? 'live')
  return h(StepPick, {
    value,
    options: OPTIONS,
    search: { filter: searchOptions, placeholder: 'Filter steps…', emptyLabel: 'No matching steps', clearLabel: 'Clear input' },
    ariaLabel: 'Pick a step',
    onChange: next => {
      setValue(next)
      props.onChange?.(next)
    },
  })
}

const METRICS = [
  { value: 'duration', label: 'Duration', title: 'Duration tip' },
  { value: 'tps', label: 'Throughput' },
  { value: 'none', label: 'None' },
]

function NoSearchHarness(props: { onChange?: (next: string) => void }): ReactElement {
  const [value, setValue] = useState('duration')
  return h(StepPick, {
    value,
    options: METRICS,
    ariaLabel: 'Timeline metric',
    onChange: next => {
      setValue(next)
      props.onChange?.(next)
    },
  })
}

function trigger(m: Mounted): HTMLButtonElement {
  return query<HTMLButtonElement>(m.container, '.lc-br-pick')
}

function search(): HTMLInputElement {
  return query<HTMLInputElement>(document.body, '.lc-br-pick-search')
}

function list(): HTMLElement {
  return query(document.body, '.lc-br-pick-list')
}

function option(value: string): HTMLElement {
  return query(document.body, `.lc-br-pick-opt[data-value="${value}"]`)
}

function labels(): string[] {
  return textsOfElements(document.body, '.lc-br-pick-opt')
}

describe('StepPick', () => {
  test('opens a searchable list, marks the current step, and picks a row', async () => {
    const changed: string[] = []
    const m = await mount(
      h(Harness, {
        onChange: next => {
          changed.push(next)
        },
      }),
    )
    try {
      assert.equal(trigger(m).dataset.value, 'live')
      assert.equal(text(trigger(m)), 'Live')
      assert.equal(trigger(m).getAttribute('aria-label'), 'Pick a step: Live')
      assert.equal(trigger(m).getAttribute('aria-controls'), null)
      await click(trigger(m))
      assert.equal(trigger(m).getAttribute('aria-expanded'), 'true')
      assert.equal(trigger(m).getAttribute('aria-controls'), list().id)
      const panel = query(document.body, '.lc-br-pick-pop')
      assert.equal(m.container.contains(panel), false, 'the panel portals out of the control')
      assert.equal(document.activeElement, search(), 'the filter takes the keyboard on open')
      assert.deepEqual(labels(), ['Live', 'T2 · S0', 'T1 · S0'])
      const selected = option('live')
      assert.equal(selected.getAttribute('aria-selected'), 'true')
      assert.equal(selected.getAttribute('tabindex'), '-1')
      assert.equal(search().getAttribute('role'), 'combobox')
      assert.equal(search().getAttribute('aria-expanded'), 'true')
      assert.equal(search().getAttribute('aria-controls'), list().id)
      assert.equal(search().getAttribute('aria-activedescendant'), selected.id)
      await click(option('20'))
      assert.deepEqual(changed, ['20'])
      assert.equal(trigger(m).dataset.value, '20')
      assertElementMissing(document.body, '.lc-br-pick-list')
      assert.equal(document.activeElement, trigger(m), 'the pick hands focus back to the trigger')
    } finally {
      await m.unmount()
    }
  })

  test('the trigger opens from the arrow keys and ignores other keys', async () => {
    const m = await mount(h(Harness, {}))
    try {
      await keydown('Escape', trigger(m))
      assert.equal(trigger(m).getAttribute('aria-expanded'), 'false')
      await keydown('ArrowDown', trigger(m))
      assert.equal(trigger(m).getAttribute('aria-expanded'), 'true')
      await keydown('Escape', search())
      await keydown('ArrowUp', trigger(m))
      assert.equal(trigger(m).getAttribute('aria-expanded'), 'true')
    } finally {
      await m.unmount()
    }
  })

  test('an open popover repositions on resize and disconnects on close', async () => {
    vi.stubGlobal('ResizeObserver', ControlledResizeObserver)
    ControlledResizeObserver.reset()
    const m = await mount(h(Harness, {}))
    try {
      await click(trigger(m))
      const panel = query(document.body, '.lc-br-pick-pop')
      const observer = ControlledResizeObserver.all.find(entry => entry.targets.includes(panel))
      assert.ok(observer !== undefined)
      const rect = { left: 100, right: 900, top: 700, bottom: 720, width: 800, height: 20, x: 100, y: 700, toJSON: () => ({}) }
      trigger(m).getBoundingClientRect = () => rect
      Object.defineProperty(panel, 'offsetWidth', { configurable: true, value: 200 })
      Object.defineProperty(panel, 'offsetHeight', { configurable: true, value: 100 })
      await act(async () => {
        observer.callback([], observer)
      })
      assert.equal(panel.style.left, '700px')
      assert.equal(panel.style.top, '594px')
      await keydown('Escape', search())
      assert.equal(observer.targets.length, 0)
    } finally {
      await m.unmount()
      vi.unstubAllGlobals()
    }
  })

  test('filters by label or seq, clears on the first Escape, and closes on the second', async () => {
    const m = await mount(h(Harness, {}))
    try {
      await click(trigger(m))
      await typeText(search(), 'T2')
      assert.deepEqual(labels(), ['T2 · S0'])
      await typeText(search(), '20')
      assert.deepEqual(labels(), ['T2 · S0'], 'the seq itself matches too')
      await typeText(search(), 'zzz')
      assert.deepEqual(labels(), [])
      assertElementText(document.body, '.lc-br-pick-empty', 'No matching steps')
      await keydown('Escape', search())
      assert.equal(search().value, '', 'the first Escape clears the filter')
      assertElementCount(document.body, '.lc-br-pick-opt', 3)
      await keydown('Escape', search())
      assert.equal(trigger(m).getAttribute('aria-expanded'), 'false')
      assert.equal(document.activeElement, trigger(m))
    } finally {
      await m.unmount()
    }
  })

  test('walks the highlighted row with the arrow keys and settles it with Enter', async () => {
    const changed: string[] = []
    const m = await mount(
      h(Harness, {
        onChange: next => {
          changed.push(next)
        },
      }),
    )
    try {
      await click(trigger(m))
      await keydown('ArrowUp', search())
      assert.ok(option('10').className.includes('lc-br-pick-opt-on'), 'ArrowUp wraps to the last row')
      await keydown('ArrowDown', search())
      assert.ok(option('live').className.includes('lc-br-pick-opt-on'), 'ArrowDown wraps to the first row')
      await keydown('ArrowDown', search())
      await keydown('Enter', search())
      assert.deepEqual(changed, ['20'])
      assert.equal(trigger(m).dataset.value, '20')
    } finally {
      await m.unmount()
    }
  })

  test('an empty filter ignores the arrow keys and Enter, and Tab leaves the list', async () => {
    const changed: string[] = []
    const m = await mount(
      h(Harness, {
        onChange: next => {
          changed.push(next)
        },
      }),
    )
    try {
      await click(trigger(m))
      await typeText(search(), 'zzz')
      await keydown('ArrowDown', search())
      await keydown('ArrowUp', search())
      await keydown('Enter', search())
      assert.deepEqual(changed, [], 'nothing to settle in an empty list')
      const tab = await press(search(), { key: 'Tab' })
      assert.equal(tab.reachedDocument, true, 'Tab keeps its native traversal')
      assert.equal(trigger(m).getAttribute('aria-expanded'), 'false')
    } finally {
      await m.unmount()
    }
  })

  test('dismisses on an outside press, toggles from the trigger, and ignores a non-node target', async () => {
    const m = await mount(h(Harness, {}))
    try {
      await click(trigger(m))
      await act(async () => {
        trigger(m).dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      })
      assert.equal(trigger(m).getAttribute('aria-expanded'), 'true', 'a press inside the control keeps it open')
      await act(async () => {
        option('live').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      })
      assert.equal(trigger(m).getAttribute('aria-expanded'), 'true', 'a press inside the panel keeps it open')
      await click(trigger(m))
      assert.equal(trigger(m).getAttribute('aria-expanded'), 'false', 'a second trigger click closes')
      await click(trigger(m))
      window.dispatchEvent(new MouseEvent('pointerdown'))
      assert.equal(trigger(m).getAttribute('aria-expanded'), 'true', 'a window target is not an outside press')
      await act(async () => {
        document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      })
      assert.equal(trigger(m).getAttribute('aria-expanded'), 'false')
    } finally {
      await m.unmount()
    }
  })

  test('a viewport resize closes the list', async () => {
    const m = await mount(h(Harness, {}))
    try {
      await click(trigger(m))
      await act(async () => {
        window.dispatchEvent(new Event('resize'))
      })
      assert.equal(trigger(m).getAttribute('aria-expanded'), 'false')
    } finally {
      await m.unmount()
    }
  })

  test('a scroll inside the panel keeps the list open; a scroll outside closes it', async () => {
    const m = await mount(h(Harness, {}))
    try {
      await click(trigger(m))
      await fireScroll(list())
      assert.equal(trigger(m).getAttribute('aria-expanded'), 'true', 'the list scrolls under its own panel')
      await fireScroll(m.container)
      assert.equal(trigger(m).getAttribute('aria-expanded'), 'false')
    } finally {
      await m.unmount()
    }
  })

  test('without a search field the list takes the keyboard and settles with Enter', async () => {
    const changed: string[] = []
    const m = await mount(
      h(NoSearchHarness, {
        onChange: next => {
          changed.push(next)
        },
      }),
    )
    try {
      assert.equal(trigger(m).getAttribute('title'), 'Duration tip')
      assert.equal(trigger(m).getAttribute('aria-controls'), null)
      await click(trigger(m))
      assertElementMissing(document.body, '.lc-br-pick-search')
      assert.equal(trigger(m).getAttribute('aria-controls'), list().id)
      assert.equal(document.activeElement, list(), 'the list holds the keyboard')
      assert.equal(list().getAttribute('tabindex'), '-1')
      assert.equal(list().getAttribute('aria-activedescendant'), option('duration').id)
      await keydown('ArrowDown', list())
      assert.ok(option('tps').className.includes('lc-br-pick-opt-on'))
      await keydown('Enter', list())
      assert.deepEqual(changed, ['tps'])
      assert.equal(trigger(m).dataset.value, 'tps')
      assertElementMissing(document.body, '.lc-br-pick-list')
      assert.equal(document.activeElement, trigger(m), 'the pick hands focus back to the trigger')

      await keydown('ArrowUp', trigger(m))
      await keydown('Escape', list())
      assert.equal(trigger(m).getAttribute('aria-expanded'), 'false')
      assert.equal(document.activeElement, trigger(m))
    } finally {
      await m.unmount()
    }
  })

  test('hover moves the highlight, a value outside the window still shows, and rows scroll into view', async () => {
    const scroll = vi.fn()
    const original = Reflect.get(Element.prototype, 'scrollIntoView')
    const m = await mount(h(Harness, { initial: '99' }))
    try {
      Element.prototype.scrollIntoView = scroll
      assert.equal(text(trigger(m)), '99', 'a value outside the window still shows')
      await click(trigger(m))
      assert.ok(scroll.mock.calls.length > 0, 'the list scrolls the highlighted row into view')
      await hover(option('10'))
      assert.ok(option('10').className.includes('lc-br-pick-opt-on'))
    } finally {
      await m.unmount()
      Element.prototype.scrollIntoView = original
    }
  })
})
