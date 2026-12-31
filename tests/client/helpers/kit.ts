import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {act, type ReactElement, type ReactNode} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach} from 'vitest'
import {DICTS, type Translate} from '../../../src/client/i18n'
import {makeViewKit, type ViewKit} from '../../../src/client/viewkit'
import {systemOf, type Assembled} from '../../../src/shared/assemble'
import type {SurfaceNode} from '../../../src/shared/types'
export {assertArrayIncludesAll, assertTextIncludesAll} from '../../assertions'

export function assembled(over: Partial<Assembled> = {}, live = true): Assembled {
  const base: Assembled = {live, header: null, system: null, systems: [], nodes: [], missingLive: 0, approximate: false, ...over}
  if (base.systems.length === 0 && base.system !== null) return {...base, systems: [base.system]}
  if (base.system === null && base.systems.length > 0) return {...base, system: systemOf(base.systems)}
  return base
}

export function surfaceNode(over: Partial<SurfaceNode> & {seq: number}): SurfaceNode {
  return {cat: 'user', tokens: 5, ...over}
}

export function surfaceNodeAt(seq: number, over: Partial<SurfaceNode> = {}): SurfaceNode {
  return {seq, cat: 'user', tokens: 1, ...over}
}

const THEME_COLORS = new Set([...readFileSync(new URL('../../../src/client/styles/tailwind.css', import.meta.url), 'utf8').matchAll(/(--color-[a-z0-9-]+)\s*:/g)].map(m => m[1]))

export function assertThemeColor(color: string): void {
  const refs = [...color.matchAll(/var\((--color-[a-z0-9-]+)\)/g)].map(m => m[1])
  assert.ok(refs.length > 0, `expected a --color-* variable reference, got "${color}"`)
  for (const ref of refs) assert.ok(THEME_COLORS.has(ref), `undefined theme color ${ref} in "${color}"`)
}

const HOST_COMMON_LABELS: Record<string, Record<string, string>> = {
  en: {'codeBlock.title': 'Code block', 'codeBlock.wrap': 'Wrap lines', 'codeBlock.unwrap': 'Do not wrap lines'},
  zh: {'codeBlock.title': '代码块', 'codeBlock.wrap': '自动换行', 'codeBlock.unwrap': '取消自动换行'},
}

export function makeTranslate(active = 'en', dicts: Record<string, Record<string, string>> = DICTS): Translate {
  return (key, params) => {
    let s = dicts[active]?.[key] ?? dicts.en[key] ?? HOST_COMMON_LABELS[active]?.[key] ?? HOST_COMMON_LABELS.en[key] ?? key
    if (params) for (const k in params) s = s.replace(`{${k}}`, String(params[k]))
    return s
  }
}

export function makeKit(active = 'en'): ViewKit {
  return makeViewKit(makeTranslate(active))
}

export interface Mounted {
  container: HTMLElement
  root: Root
  update(el: ReactElement): Promise<void>
  unmount(): Promise<void>
}

const mounted = new Set<Mounted>()

export async function cleanupMounts(): Promise<void> {
  for (const m of [...mounted]) await m.unmount()
}

afterEach(cleanupMounts)

const restorers: (() => void)[] = []

afterEach(() => {
  while (restorers.length > 0) restorers.pop()?.()
})

export async function mount(el: ReactElement): Promise<Mounted> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(el)
  })
  const handle: Mounted = {
    container,
    root,
    async update(next) {
      await act(async () => {
        root.render(next)
      })
    },
    async unmount() {
      await act(async () => {
        root.unmount()
      })
      container.remove()
      mounted.delete(handle)
    },
  }
  mounted.add(handle)
  return handle
}

export function pinScroll(el: HTMLElement, initial = 0): void {
  let value = initial
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => value,
    set: (next: number) => {
      value = next
    },
  })
}

export async function flush(): Promise<void> {
  await act(async () => {})
}

export async function settle(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

export async function fireScroll(el: HTMLElement): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new Event('scroll'))
  })
}

export async function until(fn: () => boolean, message: string, attempts = 400): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    await act(async () => {
      if (fn()) return
      await new Promise(resolve => setTimeout(resolve, 5))
    })
    if (fn()) return
  }
  throw new Error(message)
}

export function silenceWindowErrors(): () => void {
  const onError = (e: Event) => {
    e.preventDefault()
  }
  window.addEventListener('error', onError)
  return () => {
    window.removeEventListener('error', onError)
  }
}

export function text(container: HTMLElement): string {
  return container.textContent ?? ''
}

function slotText(tip: HTMLElement, selector: string): string | null {
  return tip.querySelector<HTMLElement>(selector)?.textContent ?? null
}

export function tipRows(tip: HTMLElement): (string | null)[] {
  return ['.lc-bar-tip-head', '.lc-bar-tip-fig', '.lc-bar-tip-note'].map(selector => slotText(tip, selector))
}

export function statRows(tip: HTMLElement): (string | null)[] {
  return ['.lc-bar-tip-head', '.lc-bar-tip-stat-fig', '.lc-bar-tip-stat-sub'].map(selector => slotText(tip, selector))
}

export function query<T extends Element = HTMLElement>(container: ParentNode, selector: string): T {
  const el = container.querySelector<T>(selector)
  if (el === null) throw new Error(`element not found: ${selector}`)
  return el
}

export function queryAll<T extends Element = HTMLElement>(container: ParentNode, selector: string): T[] {
  return [...container.querySelectorAll<T>(selector)]
}

export function textOfElement(container: ParentNode, selector: string): string {
  return text(query(container, selector))
}

export function textsOfElements(container: ParentNode, selector: string): string[] {
  return queryAll(container, selector).map(el => text(el))
}

export function assertElementCount(container: ParentNode, selector: string, count: number, message?: string): void {
  assert.equal(queryAll(container, selector).length, count, message ?? `${selector} count`)
}

export function assertElementText(container: ParentNode, selector: string, expected: string, message?: string): void {
  assert.equal(textOfElement(container, selector), expected, message ?? `${selector} text`)
}

export function assertElementTexts(container: ParentNode, selector: string, expected: readonly string[], message?: string): void {
  assert.deepEqual(textsOfElements(container, selector), expected, message ?? `${selector} texts`)
}

export function assertElementExists(container: ParentNode, selector: string, message?: string): void {
  assert.ok(container.querySelector(selector) !== null, message ?? `missing ${selector}`)
}

export function assertElementMissing(container: ParentNode, selector: string, message?: string): void {
  assert.equal(container.querySelector(selector), null, message ?? `unexpected ${selector}`)
}

export function assertElementHasClasses(container: ParentNode, selector: string, expected: readonly string[], message?: string): void {
  const classList = query(container, selector).classList
  assert.deepEqual(
    expected.filter(name => !classList.contains(name)),
    [],
    message ?? `${selector} classes: ${classList.value}`,
  )
}

export function assertElementAttribute(container: ParentNode, selector: string, name: string, expected: string | null, message?: string): void {
  assert.equal(query(container, selector).getAttribute(name), expected, message ?? `${selector} @${name}`)
}

export function pinRect(el: Element, width: number, height = 0): void {
  Object.defineProperty(el, 'getBoundingClientRect', {configurable: true, value: () => ({left: 0, top: 0, width, height, right: width, bottom: height})})
}

export function domRect(left: number, top: number, width: number, height: number): DOMRect {
  return {left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({})}
}

export async function click(el: HTMLElement): Promise<void> {
  await act(async () => {
    el.click()
  })
}

export async function typeText(el: HTMLTextAreaElement | HTMLInputElement, text: string): Promise<void> {
  await act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, text)
    el.dispatchEvent(new Event('input', {bubbles: true}))
  })
}

export async function hover(el: Element, init?: MouseEventInit): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('mouseover', {bubbles: true, ...init}))
  })
}

export async function unhover(el: Element): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('mouseout', {bubbles: true}))
  })
}

export async function focus(el: Element): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new FocusEvent('focusin', {bubbles: true}))
  })
}

export async function blur(el: Element): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new FocusEvent('focusout', {bubbles: true}))
  })
}

export async function keydown(key: string, target: HTMLElement | Window = window): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true}))
  })
}

export async function press(target: HTMLElement, init: KeyboardEventInit): Promise<{ev: KeyboardEvent; reachedDocument: boolean}> {
  let reachedDocument = false
  const listener = (): void => {
    reachedDocument = true
  }
  document.addEventListener('keydown', listener)
  const ev = new KeyboardEvent('keydown', {bubbles: true, cancelable: true, ...init})
  try {
    await act(async () => {
      target.dispatchEvent(ev)
    })
  } finally {
    document.removeEventListener('keydown', listener)
  }
  return {ev, reachedDocument}
}

export function wheel(el: Element, deltaX: number, deltaY: number, init: WheelEventInit = {}): boolean {
  const event = new WheelEvent('wheel', {bubbles: true, cancelable: true, ...init, deltaX, deltaY})
  el.dispatchEvent(event)
  return event.defaultPrevented
}

export class ControlledResizeObserver {
  static all: ControlledResizeObserver[] = []
  readonly targets: Element[] = []

  constructor(readonly callback: ResizeObserverCallback) {
    ControlledResizeObserver.all.push(this)
  }

  static reset(): void {
    ControlledResizeObserver.all = []
  }

  static rowObserver(matches: (target: Element) => boolean = target => (target as HTMLElement).dataset?.row !== undefined): ControlledResizeObserver {
    const found = ControlledResizeObserver.all.find(entry => entry.targets.some(matches))
    if (found === undefined) throw new Error('no row observer')
    return found
  }

  observe(target: Element): void {
    this.targets.push(target)
  }

  unobserve(target: Element): void {
    const at = this.targets.indexOf(target)
    if (at >= 0) this.targets.splice(at, 1)
  }

  disconnect(): void {
    this.targets.length = 0
  }

  settle(height: number, target: Element | undefined = this.targets[0], border = true, inlineSize = 400): void {
    this.callback([{target, ...(border ? {borderBoxSize: [{blockSize: height, inlineSize}]} : {}), contentRect: {height}} as unknown as ResizeObserverEntry], this)
  }
}

export function stubResizeObserverCallbacks(): (() => void)[] {
  const callbacks: (() => void)[] = []
  const holder = globalThis as {ResizeObserver?: unknown}
  const saved = holder.ResizeObserver
  holder.ResizeObserver = class {
    constructor(callback: () => void) {
      callbacks.push(callback)
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  restorers.push(() => {
    holder.ResizeObserver = saved
  })
  return callbacks
}

export type {ReactElement, ReactNode}
