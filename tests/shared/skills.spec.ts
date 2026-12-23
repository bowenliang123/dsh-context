import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { catalogSourceMetaOf, skillInfoOfValue } from '../../src/shared/skills'

describe('shared skills wire helpers', () => {
  describe('skillInfoOfValue', () => {
    test('rejects non-records and missing names and defaults bare entries', () => {
      assert.equal(skillInfoOfValue(null), null)
      assert.equal(skillInfoOfValue('skill'), null)
      assert.equal(skillInfoOfValue([]), null)
      assert.equal(skillInfoOfValue({ name: '' }), null)
      assert.equal(skillInfoOfValue({ name: 7 }), null)
      assert.deepEqual(skillInfoOfValue({ name: 'bare', description: 1 }), { name: 'bare', description: '' })
    })

    test('carries proved routing metadata and invocation flags without truncating whenToUse', () => {
      assert.deepEqual(
        skillInfoOfValue({
          name: 'code-review',
          description: 'Review code',
          path: '/repo/.agents/skills/code-review/SKILL.md',
          source: 'project-dsh',
          whenToUse: 'Use on diffs',
          provider: 'filesystem',
          invocation: { modelInvocable: true, userInvocable: false },
        }),
        {
          name: 'code-review',
          description: 'Review code',
          path: '/repo/.agents/skills/code-review/SKILL.md',
          source: 'project-dsh',
          whenToUse: 'Use on diffs',
          provider: 'filesystem',
          modelInvocable: true,
          userInvocable: false,
        },
      )
      assert.deepEqual(skillInfoOfValue({ name: 'edge', description: 'Edge', path: '', source: '', whenToUse: '', provider: '', invocation: { modelInvocable: 'yes', userInvocable: null } }), {
        name: 'edge',
        description: 'Edge',
      })
      assert.equal(skillInfoOfValue({ name: 'no-inv', invocation: 'bad' })?.modelInvocable, undefined)
      const long = skillInfoOfValue({ name: 'long', whenToUse: 'x'.repeat(1100) })
      assert.equal(long?.whenToUse?.length, 1100)
    })
  })

  describe('catalogSourceMetaOf', () => {
    test('ignores non-catalog sources and keeps source metadata optional', () => {
      assert.equal(catalogSourceMetaOf(undefined), undefined)
      assert.equal(catalogSourceMetaOf({ kind: 'plugin' }), undefined)
      assert.deepEqual(catalogSourceMetaOf({ kind: 'skill-catalog' }), {})
      assert.deepEqual(catalogSourceMetaOf({ kind: 'skill-catalog', entries: 'bad', update: false, incomplete: 1 }), {})
    })

    test('keeps published entries complete and exact, dedupes only identical names, and records flags', () => {
      const longName = 'n'.repeat(125)
      const longDesc = 'z'.repeat(1100)
      const meta = catalogSourceMetaOf({
        kind: 'skill-catalog',
        entries: [
          null,
          'bad',
          { name: '' },
          { name: 4 },
          { name: 'plain' },
          { name: 'plain', description: 'duplicate ignored' },
          { name: 'full', description: 'd' },
          { name: longName, description: longDesc },
        ],
        update: true,
        incomplete: true,
      })
      assert.deepEqual(meta?.catalog?.slice(0, 2), [
        { name: 'plain', description: '' },
        { name: 'full', description: 'd' },
      ])
      assert.equal(meta?.catalog?.length, 3)
      assert.equal(meta?.catalog?.[2].name, longName)
      assert.equal(meta?.catalog?.[2].description, longDesc)
      assert.equal(meta?.catalogUpdate, true)
      assert.equal(meta?.catalogIncomplete, true)

      const many = catalogSourceMetaOf({ kind: 'skill-catalog', entries: Array.from({ length: 520 }, (_, i) => ({ name: `s${i}`, description: `d${i}` })) })
      assert.equal(many?.catalog?.length, 520)
      assert.equal(many?.catalog?.[519].name, 's519')
      assert.deepEqual(catalogSourceMetaOf({ kind: 'skill-catalog', entries: [] }), { catalog: [] })
    })
  })
})
