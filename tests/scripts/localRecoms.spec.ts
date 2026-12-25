import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, test, vi } from 'vitest'
import { LOCAL_RECOMS_ENV, localRecomsPath, readLocalRecoms } from '../../scripts/localRecoms'
import { DEFAULT_RECOM } from '../../src/shared/recoms'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const tempParent = join(root, '.tmp')

describe('local recoms build input', () => {
  const dirs: string[] = []

  function tempDir(): string {
    mkdirSync(tempParent, { recursive: true })
    const dir = mkdtempSync(join(tempParent, '20261225-1850-local-recoms-'))
    dirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  test('resolves the default data file, relative overrides, and absolute overrides', () => {
    assert.equal(localRecomsPath('/repo', {}), resolve('/repo', 'data/recoms.json'))
    assert.equal(localRecomsPath('/repo', { [LOCAL_RECOMS_ENV]: '   ' }), resolve('/repo', 'data/recoms.json'))
    assert.equal(localRecomsPath('/repo', { [LOCAL_RECOMS_ENV]: ' .tmp/my-recoms.json ' }), resolve('/repo', '.tmp/my-recoms.json'))
    const absolute = resolve('/elsewhere/custom.json')
    assert.equal(localRecomsPath('/repo', { [LOCAL_RECOMS_ENV]: absolute }), absolute)
  })

  test('reads a valid entry array, a single entry object, and filters invalid entries with warnings', () => {
    const dir = tempDir()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const first = { ...DEFAULT_RECOM, id: 'one' }
    const second = { ...DEFAULT_RECOM, id: 'two' }

    const arrayFile = join(dir, 'array.json')
    writeFileSync(arrayFile, JSON.stringify([first, second]))
    assert.deepEqual(readLocalRecoms(arrayFile), [first, second])
    assert.equal(warn.mock.calls.length, 0)

    const objectFile = join(dir, 'single.json')
    writeFileSync(objectFile, JSON.stringify(first))
    assert.deepEqual(readLocalRecoms(objectFile), [first])
    assert.equal(warn.mock.calls.length, 0)

    const bomFile = join(dir, 'bom.json')
    writeFileSync(bomFile, `\uFEFF${JSON.stringify([first])}`)
    assert.deepEqual(readLocalRecoms(bomFile), [first])
    assert.equal(warn.mock.calls.length, 0)

    const mixedFile = join(dir, 'mixed.json')
    writeFileSync(mixedFile, JSON.stringify([first, { id: 'broken' }, second]))
    assert.deepEqual(readLocalRecoms(mixedFile), [first, second])
    assert.equal(warn.mock.calls.length, 1)
    assert.ok(String(warn.mock.calls[0]?.[0]).includes('skipped 1 invalid entries'))
  })

  test('returns an empty pool and warns for empty, invalid, malformed, or missing files', () => {
    const dir = tempDir()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const files: [string, string][] = [
      ['empty.json', '[]'],
      ['null.json', 'null'],
      ['primitive.json', '42'],
      ['all-invalid.json', '[{"id":"x"}]'],
      ['broken.json', '{'],
    ]
    for (const [name, body] of files) {
      const path = join(dir, name)
      writeFileSync(path, body)
      assert.deepEqual(readLocalRecoms(path), [], name)
    }
    assert.deepEqual(readLocalRecoms(join(dir, 'missing.json')), [])
    assert.equal(warn.mock.calls.length, files.length + 1)
  })
})
