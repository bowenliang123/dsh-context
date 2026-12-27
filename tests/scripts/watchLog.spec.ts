import assert from 'node:assert/strict'
import {afterEach, describe, test, vi} from 'vitest'
import {formatBytes, paint, watchLog} from '../../scripts/watchLog.mjs'

const savedNoColor = process.env.NO_COLOR
const savedForceColor = process.env.FORCE_COLOR
const savedTerm = process.env.TERM

function resetEnv(): void {
  if (savedNoColor === undefined) delete process.env.NO_COLOR
  else process.env.NO_COLOR = savedNoColor
  if (savedForceColor === undefined) delete process.env.FORCE_COLOR
  else process.env.FORCE_COLOR = savedForceColor
  if (savedTerm === undefined) delete process.env.TERM
  else process.env.TERM = savedTerm
}

describe('watch log formatting', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    resetEnv()
  })

  test('prefixes each console level with the watch tag and local HH:mm:ss time', () => {
    vi.useFakeTimers({toFake: ['Date']})
    vi.setSystemTime(new Date(2026, 11, 27, 9, 5, 7))
    delete process.env.FORCE_COLOR
    process.env.NO_COLOR = '1'
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    watchLog('log', 'initial: host 1ms')
    watchLog('warn', 'slow build')
    watchLog('error', 'build failed: boom')

    assert.deepEqual(log.mock.calls, [['[watch] 09:05:07 initial: host 1ms']])
    assert.deepEqual(warn.mock.calls, [['[watch] 09:05:07 slow build']])
    assert.deepEqual(error.mock.calls, [['[watch] 09:05:07 build failed: boom']])
  })

  test('colors the prefix and level tone only when color is enabled', () => {
    vi.useFakeTimers({toFake: ['Date']})
    vi.setSystemTime(new Date(2026, 11, 27, 9, 5, 7))
    delete process.env.NO_COLOR
    process.env.FORCE_COLOR = '1'
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    watchLog('log', `${paint('initial:', 'green')} host`)
    watchLog('warn', 'slow build')
    watchLog('error', 'build failed: boom')

    assert.deepEqual(log.mock.calls, [['\x1b[36m[watch]\x1b[0m \x1b[2m09:05:07\x1b[0m \x1b[32minitial:\x1b[0m host']])
    assert.deepEqual(warn.mock.calls, [['\x1b[33m[watch]\x1b[0m \x1b[2m09:05:07\x1b[0m \x1b[33mslow build\x1b[0m']])
    assert.deepEqual(error.mock.calls, [['\x1b[31m[watch]\x1b[0m \x1b[2m09:05:07\x1b[0m \x1b[31mbuild failed: boom\x1b[0m']])
  })

  test('formats artifact sizes in bytes, KB, and MB', () => {
    assert.equal(formatBytes(512), '512 B')
    assert.equal(formatBytes(1536), '1.5 KB')
    assert.equal(formatBytes(1024 * 1024), '1.00 MB')
    assert.equal(formatBytes(2.2 * 1024 * 1024), '2.20 MB')
  })

  test('gates color on the destination stream TTY and TERM', () => {
    delete process.env.NO_COLOR
    delete process.env.FORCE_COLOR
    process.env.TERM = 'xterm-256color'
    assert.equal(paint('host', 'green', {isTTY: false}), 'host')
    assert.equal(paint('host', 'green', {isTTY: true}), '\x1b[32mhost\x1b[0m')
    process.env.TERM = 'dumb'
    assert.equal(paint('host', 'green', {isTTY: true}), 'host')
  })
})
