// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'vitest'
import type { ClientCtx } from '../../src/client/dshFaces'
import { installFallbackStyles, registerStyleSheet } from '../../src/client/styleSheets'

function ctxReturningModules(face: unknown): ClientCtx {
  return { get: (name: string) => (name === 'modules' ? face : undefined) } as unknown as ClientCtx
}

function countTags(tagId: string): number {
  return document.head.querySelectorAll(`style[data-plugin="dsh-context"][data-plugin-css="${tagId}"]`).length
}

describe('client fallback styles', () => {
  beforeEach(() => {
    document.head.innerHTML = ''
  })

  test('defers entirely to a host exposing DocumentStyles module tracking', () => {
    registerStyleSheet('test-native.css', '.native-a{color:red}')
    const calls: string[] = []
    const ctx = {
      get(name: string) {
        calls.push(name)
        return { subscribeModules: () => () => {}, activeRecords: () => [] }
      },
    } as unknown as ClientCtx
    installFallbackStyles(ctx)
    assert.deepEqual(calls, ['modules'])
    assert.equal(document.head.querySelectorAll('style').length, 0)
    assert.equal(countTags('dsh-context/test-native.css'), 0, 'native DocumentStyles host gets no fallback tags')
  })

  test('injects plugin-tagged minified sheets when modules service or faces are absent, idempotently', () => {
    const idA = 'dsh-context/test-fallback-a.css'
    const idB = 'dsh-context/test-fallback-b.css'
    registerStyleSheet('test-fallback-a.css', '.fb-a{color:red}')
    registerStyleSheet('test-fallback-b.css', '.fb-b{color:blue}')

    installFallbackStyles(ctxReturningModules(undefined))
    assert.equal(countTags(idA), 1)
    assert.equal(countTags(idB), 1)
    const tagA = document.head.querySelector<HTMLStyleElement>(`style[data-plugin-css="${idA}"]`)
    assert.ok(tagA)
    assert.equal(tagA.textContent, '.fb-a{color:red}')

    installFallbackStyles(ctxReturningModules(null))
    installFallbackStyles(ctxReturningModules({ subscribeModules: () => () => {} }))
    installFallbackStyles(ctxReturningModules({ subscribeModules: 'not-fn', activeRecords: () => [] }))
    assert.equal(countTags(idA), 1, 'partial or absent faces never duplicate tags')
    assert.equal(countTags(idB), 1)
  })

  test('falls back when ctx.get throws and updates changed text without duplicating same-id tags', () => {
    const throwingCtx = {
      get() {
        throw new Error('cannot get property "modules" without inject')
      },
    } as unknown as ClientCtx
    installFallbackStyles(throwingCtx)

    const foreign = document.createElement('style')
    foreign.setAttribute('data-plugin', 'other-plugin')
    foreign.setAttribute('data-plugin-css', 'dsh-context/test-shared.css')
    document.head.appendChild(foreign)
    const untagged = document.createElement('style')
    document.head.appendChild(untagged)

    const tagId = 'dsh-context/test-shared.css'
    registerStyleSheet('test-shared.css', '.shared{color:red}')
    registerStyleSheet('test-shared.css', '.shared{color:green}')
    installFallbackStyles(throwingCtx)
    installFallbackStyles(throwingCtx)

    const ours = [...document.head.querySelectorAll<HTMLStyleElement>('style[data-plugin="dsh-context"][data-plugin-css]')].filter(tag => tag.getAttribute('data-plugin-css') === tagId)
    assert.equal(ours.length, 1, 'same-id entries from repeated registrations produce one plugin tag')
    assert.equal(ours[0]?.textContent, '.shared{color:green}')
    assert.equal(foreign.textContent, '', 'another package style tag is untouched')
  })

  test('refreshes stale textContent on an existing plugin tag', () => {
    const tagId = 'dsh-context/test-refresh.css'
    const stale = document.createElement('style')
    stale.dataset.plugin = 'dsh-context'
    stale.dataset.pluginCss = tagId
    stale.textContent = '.old{opacity:1}'
    document.head.appendChild(stale)

    registerStyleSheet('test-refresh.css', '.fresh{opacity:.5}')
    installFallbackStyles(ctxReturningModules(undefined))
    assert.equal(stale.textContent, '.fresh{opacity:.5}')
    assert.equal(document.head.querySelectorAll(`style[data-plugin-css="${tagId}"]`).length, 1)
  })
})
