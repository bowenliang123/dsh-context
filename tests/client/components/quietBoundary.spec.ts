// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { createElement as h } from 'react'
import { afterEach, test, vi } from 'vitest'
import { QuietBoundary } from '../../../src/client/components/quietBoundary'
import { mount, silenceWindowErrors, text } from '../helpers/kit'

afterEach(() => {
  vi.restoreAllMocks()
})

test('renders its children and hides a render crash', async () => {
  const ok = await mount(h(QuietBoundary, null, h('span', null, 'ok')))
  assert.equal(text(ok.container), 'ok')
  await ok.unmount()

  vi.spyOn(console, 'error').mockImplementation(() => {})
  const restoreWindow = silenceWindowErrors()
  function Boom(): never {
    throw new Error('boom')
  }
  const crashed = await mount(h(QuietBoundary, null, h(Boom)))
  assert.equal(text(crashed.container), '')
  await crashed.unmount()
  restoreWindow()
})
