import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { skillOriginLabel } from '../../src/client/labels'
import type { ConversationNodeLike } from '../../src/client/seats'
import {
  catalogDescriptionAt,
  isSkillCatalogNode,
  parseSkillBlock,
  skillCallNameOf,
  skillCatalogIndexOf,
  skillDescriptionOf,
  skillMetaRowsOf,
  skillRawTextOf,
  skillRowMetaOf,
} from '../../src/client/skillView'
import type { SkillInfo, SurfaceNode } from '../../src/shared/types'
import { makeTranslate } from './helpers/kit'

const t = makeTranslate('en')
const tZh = makeTranslate('zh')

function canonicalBlock(opts: { name?: string; resource?: string; body?: string; crlf?: boolean } = {}): string {
  const sep = opts.crlf === true ? '\r\n' : '\n'
  const nameAttr = opts.name === undefined ? '' : ` name="${opts.name}"`
  const lines = [
    `<skill_content${nameAttr}>`,
    '<skill_resources>',
    opts.resource ?? 'Base directory for this skill: /skills/demo',
    '</skill_resources>',
    '',
    '<skill_instructions>',
    opts.body ?? '# Demo\n\nSteps &amp; <tags>',
    '</skill_instructions>',
    '</skill_content>',
  ]
  return lines.join(sep)
}

describe('skillView pure helpers', () => {
  test('parseSkillBlock extracts canonical resource base and verbatim instructions without XML wrappers', () => {
    const raw = canonicalBlock({
      name: 'pdf&amp;doc&quot;1',
      resource: 'Base directory for this skill: /base &amp; dir on host "host\\"a\\""\nResolve relative paths.',
      body: 'Line 1\r\n<script>& raw',
      crlf: true,
    })
    const parsed = parseSkillBlock(raw)
    assert.equal(parsed?.name, 'pdf&doc"1')
    assert.deepEqual(parsed?.resource, { kind: 'dir', value: '/base & dir', host: 'host"a"' })
    assert.equal(parsed?.instructions, 'Line 1\r\n<script>& raw')
  })

  test('parseSkillBlock parses JSON-escaped host strings exactly and tolerates malformed escapes', () => {
    const good = parseSkillBlock(canonicalBlock({ resource: 'Base directory for this skill: /p on host "a\\nb\\u0041"' }))
    assert.deepEqual(good?.resource, { kind: 'dir', value: '/p', host: 'a\nbA' })
    const bad = parseSkillBlock(canonicalBlock({ resource: 'Base directory for this skill: /p on host "\\q"' }))
    assert.deepEqual(bad?.resource, { kind: 'dir', value: '/p' })
    const emptyHost = parseSkillBlock(canonicalBlock({ resource: 'Base directory for this skill: /p on host ""' }))
    assert.deepEqual(emptyHost?.resource, { kind: 'dir', value: '/p' })
  })

  test('parseSkillBlock handles LF newline stripping, dir without host, and entity decoding', () => {
    const parsed = parseSkillBlock(canonicalBlock({ name: 'a', resource: 'Base directory for this skill: C:\\a &amp; b', body: 'body' }))
    assert.deepEqual(parsed, { name: 'a', resource: { kind: 'dir', value: 'C:\\a & b' }, instructions: 'body' })
    assert.equal(parseSkillBlock('x\ny'), null)
  })

  test('parseSkillBlock parses url, text, quoted and unquoted provider resource hints plus unknown hints', () => {
    const wrap = (res: string, body = 'B'): string =>
      `<skill_content name="s"><skill_resources>\n${res}\nLoad on demand.\n</skill_resources><skill_instructions>${body}</skill_instructions></skill_content>`
    assert.deepEqual(parseSkillBlock(wrap('Base URL for this skill: https://x.test/a?b=1&amp;c=2'))?.resource, { kind: 'url', value: 'https://x.test/a?b=1&c=2' })
    assert.deepEqual(parseSkillBlock(wrap('Resources for this skill: Embedded &lt;docs&gt;'))?.resource, { kind: 'text', value: 'Embedded <docs>' })
    assert.deepEqual(parseSkillBlock(wrap('Resources for this skill are managed by provider "office".'))?.resource, { kind: 'provider', value: 'office' })
    assert.deepEqual(parseSkillBlock(wrap('Resources for this skill are managed by provider custom-provider'))?.resource, { kind: 'provider', value: 'custom-provider' })
    assert.deepEqual(parseSkillBlock(wrap('Resources for this skill are managed by provider "'))?.resource, { kind: 'provider', value: '"' })
    assert.deepEqual(parseSkillBlock(wrap('Custom resource note\nsecond line'))?.resource, { kind: 'text', value: 'Custom resource note second line Load on demand.' })
    assert.deepEqual(parseSkillBlock('<skill_content name="s"><skill_resources></skill_resources><skill_instructions>B</skill_instructions></skill_content>')?.resource, { kind: 'text', value: '' })
  })

  test('parseSkillBlock keeps literal resource and instruction closing tags inside verbatim instructions intact', () => {
    const body = 'Example:\n<skill_resources>\nexample\n</skill_resources>\n</skill_instructions>\nKeep going.'
    const parsed = parseSkillBlock(canonicalBlock({ name: 'meta-skill', resource: 'Base directory for this skill: /skills/meta', body }))
    assert.deepEqual(parsed?.resource, { kind: 'dir', value: '/skills/meta' })
    assert.equal(parsed?.instructions, body)
  })

  test('parseSkillBlock handles legacy unwrapped bodies, missing names, malformed and empty blocks', () => {
    assert.deepEqual(parseSkillBlock('<skill_content name="pdf">instructions</skill_content>'), { name: 'pdf', instructions: 'instructions' })
    assert.deepEqual(parseSkillBlock('<skill_content>\nraw body\n</skill_content>'), { name: '', instructions: 'raw body' })
    assert.equal(parseSkillBlock('plain failure text'), null)
    assert.equal(parseSkillBlock('<skill_content name="x">unclosed'), null)
    assert.deepEqual(parseSkillBlock('<skill_content></skill_content>'), { name: '', instructions: '' })
    assert.deepEqual(parseSkillBlock('<skill_content><skill_resources>note</skill_resources><skill_instructions>unclosed</skill_content>'), {
      name: '',
      resource: { kind: 'text', value: 'note' },
      instructions: '<skill_instructions>unclosed',
    })
  })

  test('skillRawTextOf reads full conversation text only and never falls back to an 80-char node preview', () => {
    const convContent: ConversationNodeLike = { kind: 'user', seq: 1, content: [null, { type: 'text', text: 'a' }, { kind: 'text', text: 'b' }, { type: 'image' }] }
    assert.equal(skillRawTextOf(convContent), 'a\nb')
    const convBlocks: ConversationNodeLike = { kind: 'user', seq: 1, content: [], blocks: [{ kind: 'text', text: 'block text' }] }
    assert.equal(skillRawTextOf(convBlocks), 'block text')
    const convEmpty: ConversationNodeLike = { kind: 'user', seq: 1, content: undefined, blocks: undefined }
    assert.equal(skillRawTextOf(convEmpty), '')
    assert.equal(skillRawTextOf({ kind: 'user', seq: 1, content: [] }), '')
    assert.equal(skillRawTextOf(undefined), '')
  })

  test('skillCallNameOf reads the attempted skill argument safely', () => {
    assert.equal(skillCallNameOf({ kind: 'tool-result', seq: 1, call: { name: 'skill', argsRaw: '{"name":"ghost-pdf"}' } }), 'ghost-pdf')
    assert.equal(skillCallNameOf({ kind: 'tool-result', seq: 1, call: { name: 'skill', argsRaw: '{"name":42}' } }), '')
    assert.equal(skillCallNameOf({ kind: 'tool-result', seq: 1, call: { name: 'skill', argsRaw: '{bad' } }), '')
    assert.equal(skillCallNameOf({ kind: 'tool-result', seq: 1, call: null }), '')
    assert.equal(skillCallNameOf(undefined), '')
  })

  test('isSkillCatalogNode and skillOriginLabel classify rows and sources', () => {
    assert.equal(isSkillCatalogNode({ seq: 1, cat: 'skill', tokens: 1, catalog: [] }), true)
    assert.equal(isSkillCatalogNode({ seq: 1, cat: 'skill', tokens: 1, form: 'catalog' }), true)
    assert.equal(isSkillCatalogNode({ seq: 1, cat: 'skill', tokens: 1, form: 'catalog', skill: 'x' }), false)
    assert.equal(isSkillCatalogNode({ seq: 1, cat: 'user', tokens: 1, form: 'catalog' }), false)
    assert.equal(skillOriginLabel(t, undefined), '')
    assert.equal(skillOriginLabel(t, ''), '')
    assert.equal(skillOriginLabel(t, 'project-dsh'), 'Project')
    assert.equal(skillOriginLabel(t, 'project-agents'), 'Project')
    assert.equal(skillOriginLabel(t, 'user-dsh'), 'User')
    assert.equal(skillOriginLabel(t, 'user-agents'), 'User')
    assert.equal(skillOriginLabel(t, 'bundled'), 'Built-in')
    assert.equal(skillOriginLabel(t, 'custom'), 'Custom')
    assert.equal(skillOriginLabel(t, 'runtime'), 'Runtime')
    assert.equal(skillOriginLabel(t, 'feishu'), 'feishu')
  })

  test('skillCatalogIndexOf sorts snapshots by seq, dedupes within a catalog, and catalogDescriptionAt resolves only known past snapshots', () => {
    const index = skillCatalogIndexOf([
      { seq: 1, cat: 'user', tokens: 1 },
      { seq: 3, cat: 'skill', tokens: 1, form: 'catalog' },
      {
        seq: 30,
        cat: 'skill',
        tokens: 1,
        catalog: [
          { name: 'a', description: 'late A' },
          { name: 'b', description: 'only B' },
        ],
      },
      {
        seq: 10,
        cat: 'skill',
        tokens: 1,
        catalog: [
          { name: 'a', description: 'early A' },
          { name: 'a', description: 'duplicate A' },
        ],
      },
      { seq: 20, cat: 'skill', tokens: 1, catalog: [{ name: 'a', description: 'mid A' }] },
    ])
    assert.deepEqual(index.get('a'), [
      { seq: 10, description: 'early A' },
      { seq: 20, description: 'mid A' },
      { seq: 30, description: 'late A' },
    ])
    assert.equal(catalogDescriptionAt(undefined, 'a', 15), '')
    assert.equal(catalogDescriptionAt(new Map([['empty', []]]), 'empty', 15), '')
    assert.equal(catalogDescriptionAt(index, 'a', 5), '')
    assert.equal(catalogDescriptionAt(index, 'a', 15), 'early A')
    assert.equal(catalogDescriptionAt(index, 'a', 25), 'mid A')
    assert.equal(catalogDescriptionAt(index, 'a', 35), 'late A')

    const info: SkillInfo = { name: 'a', description: 'live A' }
    assert.equal(skillDescriptionOf(index, info, 'a', 25), 'mid A')
    assert.equal(skillDescriptionOf(index, info, 'a', 5), 'live A')
    assert.equal(skillDescriptionOf(index, info, 'missing', 25), 'live A')
    assert.equal(skillDescriptionOf(index, info, 'empty', 25), 'live A')
    assert.equal(skillDescriptionOf(undefined, undefined, 'missing', 25), '')
  })

  test('skillMetaRowsOf builds only non-duplicated auxiliary rows across resource kinds', () => {
    const info: SkillInfo = { name: 'a', description: 'desc', whenToUse: 'Use for tests', path: '/skills/a/SKILL.md', provider: 'filesystem' }
    const rows = skillMetaRowsOf(t, { info, origin: 'Project', description: 'desc', resource: { kind: 'dir', value: '/skills/a', host: 'remote-1' } })
    assert.deepEqual(rows, [
      { label: 'Description', value: 'desc', mono: false },
      { label: 'When to use', value: 'Use for tests', mono: false },
      { label: 'Path', value: '/skills/a · remote-1', mono: true, copy: '/skills/a' },
      { label: 'Source', value: 'Project · filesystem', mono: false },
    ])
    const noHostDir = skillMetaRowsOf(t, { info: { ...info, whenToUse: 'desc' }, origin: 'Project', description: 'desc', resource: { kind: 'dir', value: '/skills/a' } })
    assert.equal(
      noHostDir.some(r => r.label === 'When to use'),
      false,
    )
    assert.equal(noHostDir.filter(r => r.label === 'Path').length, 1)
    assert.deepEqual(noHostDir[0], { label: 'Description', value: 'desc', mono: false })
    assert.deepEqual(noHostDir[1], { label: 'Path', value: '/skills/a/SKILL.md', mono: true, copy: '/skills/a/SKILL.md', openPath: '/skills/a/SKILL.md' })

    const flatRows = skillMetaRowsOf(t, { info: { name: 'f', description: '', path: '/root/flat-skill.md' }, origin: '', description: '', resource: { kind: 'dir', value: '/root' } })
    assert.deepEqual(flatRows, [{ label: 'Path', value: '/root/flat-skill.md', mono: true, copy: '/root/flat-skill.md', openPath: '/root/flat-skill.md' }])

    const fallbackPosix = skillMetaRowsOf(t, { info: undefined, origin: '', description: '', resource: { kind: 'dir', value: '/skills/a/' } })
    assert.deepEqual(fallbackPosix, [{ label: 'Path', value: '/skills/a/', mono: true, copy: '/skills/a/' }])
    const fallbackWin = skillMetaRowsOf(t, { info: { name: 'w', description: '', path: 'C:\\other\\SKILL.md' }, origin: '', description: '', resource: { kind: 'dir', value: 'C:\\skills\\pdf' } })
    assert.deepEqual(fallbackWin, [{ label: 'Path', value: 'C:\\skills\\pdf', mono: true, copy: 'C:\\skills\\pdf' }])
    const winMatch = skillMetaRowsOf(t, { info: { name: 'w', description: '', path: 'C:\\SKILLS\\A\\SKILL.MD' }, origin: '', description: '', resource: { kind: 'dir', value: 'c:/skills/a/' } })
    assert.deepEqual(winMatch, [{ label: 'Path', value: 'C:\\SKILLS\\A\\SKILL.MD', mono: true, copy: 'C:\\SKILLS\\A\\SKILL.MD', openPath: 'C:\\SKILLS\\A\\SKILL.MD' }])
    const posixCaseMismatch = skillMetaRowsOf(t, { info: { name: 'w', description: '', path: '/SKILLS/A/SKILL.md' }, origin: '', description: '', resource: { kind: 'dir', value: '/skills/a' } })
    assert.deepEqual(posixCaseMismatch, [{ label: 'Path', value: '/skills/a', mono: true, copy: '/skills/a' }])
    const rootMatch = skillMetaRowsOf(t, { info: { name: 'w', description: '', path: '/SKILL.md' }, origin: '', description: '', resource: { kind: 'dir', value: '/' } })
    assert.deepEqual(rootMatch, [{ label: 'Path', value: '/SKILL.md', mono: true, copy: '/SKILL.md', openPath: '/SKILL.md' }])
    const relNoSlash = skillMetaRowsOf(t, { info: { name: 'w', description: '', path: 'SKILL.md' }, origin: '', description: '', resource: { kind: 'dir', value: 'relative-dir' } })
    assert.deepEqual(relNoSlash, [{ label: 'Path', value: 'relative-dir', mono: true, copy: 'relative-dir' }])

    const urlRows = skillMetaRowsOf(t, { info, origin: '', description: 'desc', resource: { kind: 'url', value: 'https://s.test' } })
    assert.deepEqual(
      urlRows.map(r => r.label),
      ['Description', 'When to use', 'Base URL', 'Path', 'Source'],
    )
    assert.deepEqual(urlRows[2], { label: 'Base URL', value: 'https://s.test', mono: true, copy: 'https://s.test' })
    assert.deepEqual(urlRows[3], { label: 'Path', value: '/skills/a/SKILL.md', mono: true, copy: '/skills/a/SKILL.md', openPath: '/skills/a/SKILL.md' })

    const textRows = skillMetaRowsOf(t, { info: undefined, origin: '', description: '', resource: { kind: 'text', value: 'inline docs' } })
    assert.deepEqual(textRows, [{ label: 'Resources', value: 'inline docs', mono: false }])

    const provRows = skillMetaRowsOf(t, { info: { name: 'p', description: '' }, origin: '', description: '', resource: { kind: 'provider', value: 'office' } })
    assert.deepEqual(provRows, [{ label: 'Resources', value: 'Managed by provider office', mono: false }])

    assert.deepEqual(skillMetaRowsOf(t, { info: { name: 'bare', description: '' }, origin: '', description: '', resource: undefined }), [])
    assert.deepEqual(skillMetaRowsOf(t, { info: undefined, origin: '', description: '', resource: undefined }), [])
    assert.deepEqual(skillMetaRowsOf(t, { info: undefined, origin: '', description: 'only desc', resource: undefined }), [{ label: 'Description', value: 'only desc', mono: false }])
    assert.deepEqual(skillMetaRowsOf(tZh, { info: undefined, origin: '', description: '中文描述', resource: undefined }), [{ label: '描述', value: '中文描述', mono: false }])
    assert.deepEqual(skillMetaRowsOf(tZh, { info: { name: 'w', description: '', path: '/skills/zh/SKILL.md' }, origin: '', description: '', resource: { kind: 'dir', value: '/skills/zh' } }), [
      { label: '路径', value: '/skills/zh/SKILL.md', mono: true, copy: '/skills/zh/SKILL.md', openPath: '/skills/zh/SKILL.md' },
    ])
  })

  test('skillRowMetaOf puts the event label in the tag, the skill name on the right, and a count on known catalog rows', () => {
    assert.deepEqual(skillRowMetaOf(t, { seq: 1, cat: 'skill', tokens: 1, tool: 'skill', skill: 'code-review' }), { tag: 'Skill load', preview: 'code-review', searchText: '' })
    assert.deepEqual(skillRowMetaOf(t, { seq: 1, cat: 'skill', tokens: 1, skill: 'pdf' }), { tag: 'User invoked', preview: 'pdf', searchText: '' })
    const catalog: SurfaceNode = {
      seq: 2,
      cat: 'skill',
      tokens: 1,
      form: 'catalog',
      name: 'skill-catalog',
      catalogUpdate: true,
      catalog: [
        { name: 'a', description: 'hidden description' },
        { name: 'b', description: 'other description' },
      ],
    }
    assert.deepEqual(skillRowMetaOf(t, catalog), { tag: 'Catalog Update', preview: '2 skills', searchText: 'a b' })
    assert.deepEqual(skillRowMetaOf(t, { ...catalog, catalogUpdate: false }), { tag: 'Skill catalog', preview: '2 skills', searchText: 'a b' })
    assert.deepEqual(skillRowMetaOf(t, { seq: 3, cat: 'skill', tokens: 1, form: 'catalog', text: 'digest body' }), { tag: 'Skill catalog', preview: 'skill-catalog', searchText: '' })
    assert.deepEqual(skillRowMetaOf(t, { seq: 4, cat: 'skill', tokens: 1, form: 'context', text: 'note' }), { tag: 'Context Injection', preview: 'note', searchText: 'note' })
    assert.deepEqual(skillRowMetaOf(t, { seq: 5, cat: 'skill', tokens: 1, text: '<system-reminder>x' }), { tag: 'Context Injection', preview: 'Context Injection', searchText: '<system-reminder>x' })
  })
})
