import assert from 'node:assert/strict'
import {readdirSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {describe, test} from 'vitest'
import {BASELINES} from '../baselines'
import * as staging from './staging'

const reasons = staging.skipReasons()
if (reasons.length > 0) {
  if (process.env.CI) throw new Error(`[compat] matrix cannot run: ${reasons.join('; ')}`)
  console.warn(`[compat] matrix skipped — ${reasons.join('; ')}`)
}

const matrixDir = join(staging.REPO, 'tests', 'compat', 'matrix')

describe('compat matrix — the per-baseline fold vocabularies', () => {
  test('every event family the fold switches on is declared by the baselines', () => {
    const folded = staging.foldEventTypesFromSource()
    const declared = new Set(BASELINES.flatMap(b => b.foldEventTypes))
    assert.deepEqual(
      folded.filter(type => !declared.has(type)),
      [],
      'a fold case no baseline declares',
    )
  })

  test('every baseline has its dedicated parallel spec file and no stale matrix spec remains', () => {
    const files = readdirSync(matrixDir)
      .filter(name => name.endsWith('.spec.ts'))
      .sort()
    const expected = BASELINES.map(baseline => `${baseline.id}.spec.ts`).sort()
    assert.deepEqual(files, expected)
    for (const baseline of BASELINES) {
      const source = readFileSync(join(matrixDir, `${baseline.id}.spec.ts`), 'utf8')
      assert.ok(source.includes(`describeCompatBaseline('${baseline.id}')`), `${baseline.id}.spec.ts registers its own baseline`)
    }
  })
})

describe.skipIf(staging.artifactsMissing())('compat matrix — bundle requires vs the declared module tables', () => {
  test.each(BASELINES)('$id: the declared table answers every bundle require', baseline => {
    assert.deepEqual(
      staging.bundleRequires().filter(spec => !baseline.client.platformModules.includes(spec)),
      [],
    )
  })
})
