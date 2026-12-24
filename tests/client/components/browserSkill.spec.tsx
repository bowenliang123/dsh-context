// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { createElement as h } from 'react'
import { describe, test, vi } from 'vitest'
import { makeSkillDetails } from '../../../src/client/components/browserSkill'
import type { DetailLabels } from '../../../src/client/components/browserToolCard'
import { makeRichText } from '../../../src/client/components/richText'
import type { ConversationNodeLike } from '../../../src/client/services'
import type { CatalogDescriptionIndex } from '../../../src/client/skillView'
import type { SkillInfo, SurfaceNode } from '../../../src/shared/types'
import { click, flush, mount, query, queryAll, surfaceNode, text, textOfElement, textsOfElements, typeText } from '../helpers/kit'
import { Browser, catRow, elemRows, kit, props, tl, typeToolSearch } from './browserHarness'

const rich = makeRichText(kit)
const { SkillBody, SkillCatalogBody } = makeSkillDetails(kit, rich)

const labels: DetailLabels = {
  thinking: 'Thinking',
  answer: 'Answer',
  content: 'Content',
  result: 'Result',
  summary: 'Summary',
  other: 'Other',
  lines: n => `${n} lines`,
  callState: (err, exit) => h('span', { className: err ? 'test-call-err' : 'test-call-ok' }, err ? `failed ${exit ?? 1}` : 'ok'),
}

const NO_INDEX: CatalogDescriptionIndex = new Map()

function skillPayload(name: string, resource: string, body: string): string {
  return [
    `<skill_content name="${name}">`,
    '<skill_resources>',
    resource,
    'Resolve relative paths mentioned by this skill against the base directory before using them.',
    '</skill_resources>',
    '',
    '<skill_instructions>',
    body,
    '</skill_instructions>',
    '</skill_content>',
  ].join('\n')
}

function toolConv(seq: number, name: string, text: string, isError = false): ConversationNodeLike {
  return { kind: 'tool-result', seq, call: { name: 'skill', argsRaw: JSON.stringify({ name }) }, content: [{ type: 'text', text }], isError }
}

function bodyText(container: HTMLElement): string {
  return container.textContent ?? ''
}

describe('browserSkill components', () => {
  test('parsed tool skill renders hero, description, auxiliary meta and clean Markdown without arg or XML wrappers', async () => {
    const raw = skillPayload('pdf', 'Base directory for this skill: /skills/pdf on host "remote-1"', '# PDF Guide\n\nExtract **tables** safely.')
    const node = surfaceNode({ seq: 5, cat: 'skill', tool: 'skill', skill: 'pdf', tokens: 100 })
    const info: SkillInfo = { name: 'pdf', description: 'Live PDF desc', whenToUse: 'Use for PDF forms', path: '/skills/pdf/SKILL.md', source: 'project-dsh', provider: 'filesystem' }
    const catalogIndex = new Map([['pdf', [{ seq: 1, description: 'Historical PDF description' }]]])
    const m = await mount(h(SkillBody, { node, conv: toolConv(5, 'pdf', raw), info: { ...info, modelInvocable: false, userInvocable: true }, catalogIndex, labels, hint: 'missing' }))
    const container = m.container
    assert.equal(textOfElement(container, '.lc-sk-name'), 'pdf')
    assert.deepEqual(textsOfElements(container, '.lc-sk-chip'), ['User-invocable only'])
    assert.equal(container.querySelector('.test-call-ok'), null)
    assert.deepEqual(textsOfElements(container, '.lc-sk-k'), ['Description', 'When to use', 'Path'])
    assert.equal(textsOfElements(container, '.lc-sk-v')[0], 'Historical PDF description')
    const metaText = textOfElement(container, '.lc-sk-meta')
    assert.ok(metaText.includes('Use for PDF forms'))
    assert.ok(metaText.includes('/skills/pdf · remote-1'))
    assert.deepEqual(textsOfElements(container, '.lc-sk-src-chip'), ['Source project-dsh', 'Provider filesystem'])
    assert.equal(query(container, '.lc-sk-top').lastElementChild?.className, 'lc-sk-src-chips')
    assert.ok(!metaText.includes('Source'))
    assert.equal(container.querySelector('.lc-sk-path-link'), null, 'path stays plain text when no sidebar preview opener is available')
    assert.equal(queryAll(container, '.lc-sk-meta .lc-rich-copy').length, 1)
    assert.ok(textOfElement(container, '.lc-sk-top').includes('project-dsh'), 'top-right chip shows raw source value')

    assert.ok(textOfElement(container, '.lc-ts-card-head b').includes('Skill Content'))
    assert.ok(textOfElement(container, '.lc-ts-desc-md').includes('PDF Guide'))
    assert.equal(queryAll(container, '.lc-ts-arg-row').length, 0)
    assert.ok(!textOfElement(container, '.lc-ts-desc-md').includes('<skill_content'))

    const toggle = query<HTMLButtonElement>(container, '.lc-ts-json-toggle')
    assert.equal(toggle.getAttribute('aria-expanded'), 'false')
    assert.equal(container.querySelector('.lc-ts-json pre'), null)
    await click(toggle)
    assert.equal(toggle.getAttribute('aria-expanded'), 'true')
    assert.equal(text(query(container, '.lc-ts-json pre')), raw)
    await click(toggle)
    assert.equal(toggle.getAttribute('aria-expanded'), 'false')
    assert.equal(container.querySelector('.lc-ts-json pre'), null)
    const matrix = [
      [{ modelInvocable: true, userInvocable: false }, ['Model-invocable only']],
      [{ modelInvocable: false, userInvocable: false }, []],
      [{ modelInvocable: false }, []],
    ] as const
    let caseIndex = 0
    for (const [flags, expected] of matrix) {
      caseIndex += 1
      await m.update(h(SkillBody, { key: `policy-${caseIndex}`, node, conv: toolConv(5, 'pdf', raw), info: { ...info, ...flags }, catalogIndex, labels, hint: 'missing' }))
      assert.deepEqual(textsOfElements(m.container, '.lc-sk-chip'), [...expected])
    }
    await m.unmount()
  })

  test('path row shows full SKILL.md path as a hover-underline button that opens preview while copying still works beside it', async () => {
    const raw = skillPayload('pdf', 'Base directory for this skill: /skills/pdf', 'body')
    const info: SkillInfo = { name: 'pdf', description: '', path: '/skills/pdf/SKILL.md' }
    const node = surfaceNode({ seq: 50, cat: 'skill', tool: 'skill', skill: 'pdf', tokens: 10 })
    const previewSpy = vi.fn<(path: string) => boolean>(() => true)
    const externalSpy = vi.fn<(path: string) => void>()
    const m = await mount(h(SkillBody, { node, conv: toolConv(50, 'pdf', raw), info, catalogIndex: NO_INDEX, previewPath: previewSpy, openExternalPath: externalSpy, labels, hint: 'h' }))
    const btn = query<HTMLButtonElement>(m.container, '.lc-sk-path-link')
    assert.equal(text(btn), '/skills/pdf/SKILL.md')
    assert.equal(btn.title, '/skills/pdf/SKILL.md')
    assert.ok(btn.className.includes('lc-sk-mono'))
    assert.equal(queryAll(m.container, '.lc-sk-meta .lc-rich-copy').length, 1)
    await click(btn)
    assert.deepEqual(
      previewSpy.mock.calls.map(c => c[0]),
      ['/skills/pdf/SKILL.md'],
    )
    assert.equal(externalSpy.mock.calls.length, 0)

    previewSpy.mockReturnValueOnce(false)
    await click(query(m.container, '.lc-sk-path-link'))
    assert.equal(externalSpy.mock.calls.length, 1)
    assert.equal(externalSpy.mock.calls[0]?.[0], '/skills/pdf/SKILL.md')

    externalSpy.mockClear()
    await m.update(h(SkillBody, { key: 'ext-only', node, conv: toolConv(50, 'pdf', raw), info, catalogIndex: NO_INDEX, openExternalPath: externalSpy, labels, hint: 'h' }))
    await click(query(m.container, '.lc-sk-path-link'))
    assert.equal(externalSpy.mock.calls.length, 1)
    await m.unmount()

    const fallback = await mount(
      h(SkillBody, {
        node: surfaceNode({ seq: 51, cat: 'skill', skill: 'plain-skill', tokens: 5 }),
        conv: { kind: 'user', seq: 51, content: [{ type: 'text', text: 'plain body' }] },
        info: { name: 'plain-skill', description: '', path: '/skills/plain/SKILL.md' },
        catalogIndex: NO_INDEX,
        previewPath: previewSpy,
        labels,
        hint: 'h',
      }),
    )
    await click(query<HTMLButtonElement>(fallback.container, '.lc-sk-path-link'))
    await fallback.unmount()

    const noHandlers = await mount(h(SkillBody, { node, conv: toolConv(50, 'pdf', raw), info, catalogIndex: NO_INDEX, labels, hint: 'h' }))
    assert.equal(noHandlers.container.querySelector('.lc-sk-path-link'), null)
    assert.ok(textOfElement(noHandlers.container, '.lc-sk-meta').includes('/skills/pdf/SKILL.md'))
    await noHandlers.unmount()
  })

  test('user-invoked parsed skill supports URL resource base, live-only description and no invocation status', async () => {
    const raw = skillPayload('remote-pdf', 'Base URL for this skill: https://example.test/skills/remote-pdf', 'Remote body')
    const node = surfaceNode({ seq: 6, cat: 'skill', skill: 'remote-pdf', tokens: 20 })
    const info: SkillInfo = { name: 'remote-pdf', description: 'Live remote description' }
    const m = await mount(h(SkillBody, { node, conv: { kind: 'user', seq: 6, content: [{ type: 'text', text: raw }] }, info, catalogIndex: NO_INDEX, labels, hint: 'h' }))
    assert.deepEqual(textsOfElements(m.container, '.lc-sk-chip'), [])
    assert.equal(m.container.querySelector('.test-call-ok'), null)
    assert.equal(textsOfElements(m.container, '.lc-sk-k')[0], 'Description')
    assert.equal(textsOfElements(m.container, '.lc-sk-v')[0], 'Live remote description')
    assert.ok(textOfElement(m.container, '.lc-sk-meta').includes('https://example.test/skills/remote-pdf'))
    assert.equal(m.container.querySelector('.lc-sk-src-chips'), null)
    assert.equal(textOfElement(m.container, '.lc-ts-card-head b'), 'Skill Content')
    await m.unmount()
  })

  test('unparsed skill payloads degrade to labelled text sections with meta-only heroes and error states', async () => {
    const node = surfaceNode({ seq: 7, cat: 'skill', tool: 'skill', skill: 'missing-skill', err: true, tokens: 10 })
    const info: SkillInfo = { name: 'missing-skill', description: '', path: '/skills/missing/SKILL.md', source: 'custom', provider: '' }
    const m = await mount(h(SkillBody, { node, conv: toolConv(7, 'missing-skill', 'Error: skill unavailable', true), info, catalogIndex: NO_INDEX, labels, hint: 'hint text' }))
    assert.equal(textOfElement(m.container, '.lc-sk-name'), 'missing-skill')
    assert.equal(m.container.querySelector('.test-call-err'), null)
    assert.equal(textOfElement(m.container, '.lc-ts-card-head b'), 'Result')
    assert.ok(textOfElement(m.container, '.lc-ts-desc-md').includes('Error: skill unavailable'))
    assert.ok(textOfElement(m.container, '.lc-sk-meta').includes('/skills/missing/SKILL.md'))
    assert.deepEqual(textsOfElements(m.container, '.lc-sk-src-chip'), ['Source custom'])
    assert.equal(m.container.querySelector('.lc-ts-json-toggle'), null)
    await m.unmount()

    const providerOnly = await mount(
      h(SkillBody, {
        node,
        conv: toolConv(7, 'missing-skill', 'Error: skill unavailable', true),
        info: { name: 'missing-skill', description: '', provider: 'dsh-office' },
        catalogIndex: NO_INDEX,
        labels,
        hint: 'hint text',
      }),
    )
    assert.deepEqual(textsOfElements(providerOnly.container, '.lc-sk-src-chip'), ['Provider dsh-office'])
    await providerOnly.unmount()

    const plain = await mount(
      h(SkillBody, {
        node: surfaceNode({ seq: 8, cat: 'skill', skill: 'user-skill', tokens: 5 }),
        conv: { kind: 'user', seq: 8, content: [{ type: 'text', text: 'plain instructions body' }] },
        info: undefined,
        catalogIndex: NO_INDEX,
        labels,
        hint: 'hint text',
      }),
    )
    assert.equal(textOfElement(plain.container, '.lc-ts-card-head b'), 'Skill Content')
    assert.deepEqual(textsOfElements(plain.container, '.lc-sk-chip'), [])
    assert.equal(plain.container.querySelector('.lc-sk-meta'), null)
    await plain.unmount()

    const empty = await mount(h(SkillBody, { node: surfaceNode({ seq: 9, cat: 'skill', tokens: 1 }), conv: undefined, info: undefined, catalogIndex: NO_INDEX, labels, hint: 'nothing loaded here' }))
    assert.equal(textOfElement(empty.container, '.lc-sk-name'), '')
    assert.equal(empty.container.querySelector('.lc-sk-k'), null)
    assert.equal(textOfElement(empty.container, '.lc-br-note'), 'nothing loaded here')
    await empty.unmount()
  })

  test('nameless skill_content falls back to the surface skill name and omits an empty instructions card', async () => {
    const raw = '<skill_content></skill_content>'
    const m = await mount(
      h(SkillBody, {
        node: surfaceNode({ seq: 10, cat: 'skill', skill: 'fallback-name', tokens: 5 }),
        conv: { kind: 'user', seq: 10, content: [{ type: 'text', text: raw }] },
        info: undefined,
        catalogIndex: NO_INDEX,
        labels,
        hint: 'h',
      }),
    )
    assert.equal(textOfElement(m.container, '.lc-sk-name'), 'fallback-name')
    assert.equal(m.container.querySelector('.lc-ts-desc-md'), null)
    assert.ok(m.container.querySelector('.lc-ts-json-toggle') !== null)
    await m.unmount()

    const innerOnly = await mount(
      h(SkillBody, {
        node: surfaceNode({ seq: 11, cat: 'skill', tokens: 5 }),
        conv: { kind: 'user', seq: 11, content: [{ type: 'text', text: '<skill_content name="inner-name">inner body</skill_content>' }] },
        info: undefined,
        catalogIndex: NO_INDEX,
        labels,
        hint: 'h',
      }),
    )
    assert.equal(textOfElement(innerOnly.container, '.lc-sk-name'), 'inner-name')
    await innerOnly.unmount()
  })

  test('catalog body lists entries with in-context markers, filters by name or description, and switches to raw text and back', async () => {
    const node = surfaceNode({
      seq: 20,
      cat: 'skill',
      form: 'catalog',
      catalog: [
        { name: 'alpha', description: 'Alpha description' },
        { name: 'beta', description: 'Beta description' },
      ],
      catalogIncomplete: true,
      tokens: 50,
    })
    const m = await mount(h(SkillCatalogBody, { node, conv: { kind: 'user', seq: 20, content: [{ type: 'text', text: 'RAW CATALOG TEXT' }] }, loaded: new Set(['alpha']), hint: 'hint' }))
    assert.equal(textOfElement(m.container, '.lc-ts-card-head b'), 'Skill Catalog')
    assert.equal(textOfElement(m.container, '.lc-sk-chip-warn'), 'Incomplete discovery')
    assert.equal(textOfElement(m.container, '.lc-ts-card-meta'), '2 skills')
    assert.deepEqual(textsOfElements(m.container, '.lc-sk-cat-name'), ['alpha', 'beta'])
    assert.deepEqual(textsOfElements(m.container, '.lc-sk-cat-desc'), ['Alpha description', 'Beta description'])
    assert.deepEqual(textsOfElements(m.container, '.lc-sk-cat-on'), ['Loaded Skill'])
    assert.ok(bodyText(m.container).includes('Only names and descriptions enter context'))
    const viewButtons = queryAll<HTMLButtonElement>(m.container, '.lc-ts-card-head .lc-gran-btn')
    assert.deepEqual(textsOfElements(m.container, '.lc-ts-card-head .lc-gran-btn'), ['Raw', 'Catalog'])
    assert.deepEqual(
      viewButtons.map(b => b.getAttribute('aria-pressed')),
      ['false', 'true'],
    )
    assert.equal(m.container.querySelector('.lc-ts-json-toggle'), null)

    const input = query<HTMLInputElement>(m.container, '.lc-sk-cat-search')
    assert.equal(input.placeholder, 'Filter skills by name or description…')
    await typeText(input, '  ALPHA  ')
    assert.deepEqual(textsOfElements(m.container, '.lc-sk-cat-name'), ['alpha'])
    assert.equal(textOfElement(m.container, '.lc-ts-card-meta'), '1 / 2 skills')

    await typeText(input, 'beta DESCRIPTION')
    assert.deepEqual(textsOfElements(m.container, '.lc-sk-cat-name'), ['beta'])
    assert.deepEqual(textsOfElements(m.container, '.lc-sk-cat-desc'), ['Beta description'])

    await typeText(input, 'gamma')
    assert.equal(queryAll(m.container, '.lc-sk-cat-row').length, 0)
    assert.equal(textOfElement(m.container, '.lc-sk-empty'), 'No matching skills')
    assert.equal(textOfElement(m.container, '.lc-ts-card-meta'), '0 / 2 skills')

    await click(viewButtons[0])
    assert.equal(queryAll(m.container, '.lc-sk-cat-row').length, 0)
    assert.equal(m.container.querySelector('.lc-sk-cat-search'), null)
    assert.equal(text(query(m.container, '.lc-ts-card > pre.lc-ts-desc-body')), 'RAW CATALOG TEXT')
    assert.deepEqual(
      viewButtons.map(b => b.getAttribute('aria-pressed')),
      ['true', 'false'],
    )

    await click(viewButtons[1])
    assert.equal(m.container.querySelector('.lc-ts-card > pre.lc-ts-desc-body'), null)
    assert.deepEqual(
      viewButtons.map(b => b.getAttribute('aria-pressed')),
      ['false', 'true'],
    )
    assert.equal(textOfElement(m.container, '.lc-sk-empty'), 'No matching skills')

    await click(query<HTMLButtonElement>(m.container, '.lc-searchbox-x'))
    assert.deepEqual(textsOfElements(m.container, '.lc-sk-cat-name'), ['alpha', 'beta'])
    assert.equal(textOfElement(m.container, '.lc-ts-card-meta'), '2 skills')
    await m.unmount()
  })

  test('catalog body handles empty, update and pre-upgrade fallback shapes cleanly', async () => {
    const empty = await mount(
      h(SkillCatalogBody, {
        node: surfaceNode({ seq: 21, cat: 'skill', form: 'catalog', catalogUpdate: true, catalog: [], tokens: 5 }),
        conv: undefined,
        loaded: new Set<string>(),
        hint: 'empty hint',
      }),
    )
    assert.equal(textOfElement(empty.container, '.lc-ts-card-head b'), 'Catalog Update')
    assert.equal(empty.container.querySelector('.lc-sk-chip-warn'), null)
    assert.equal(empty.container.querySelector('.lc-sk-cat-search'), null)
    assert.equal(textOfElement(empty.container, '.lc-sk-empty'), 'No skills in this catalog')
    assert.ok(empty.container.querySelector('.lc-sk-cat-note') !== null)
    await empty.unmount()

    const legacy = await mount(
      h(SkillCatalogBody, {
        node: surfaceNode({ seq: 22, cat: 'skill', form: 'catalog', text: 'digest text', tokens: 5 }),
        conv: { kind: 'user', seq: 22, content: [{ type: 'text', text: 'full <system-reminder>catalog</system-reminder> text' }] },
        loaded: new Set<string>(),
        hint: 'fallback hint',
      }),
    )
    assert.deepEqual(textOfElement(legacy.container, '.lc-ts-card-head b'), 'Skill Catalog')
    assert.equal(legacy.container.querySelector('.lc-sk-cat-note'), null)
    assert.deepEqual(textsOfElements(legacy.container, '.lc-ts-card-head b'), ['Skill Catalog', 'Raw text'])
    assert.equal(text(query(legacy.container, '.lc-ts-desc-body')), 'full <system-reminder>catalog</system-reminder> text')
    assert.equal(legacy.container.querySelector('.lc-ts-json-toggle'), null)
    await legacy.unmount()

    const missing = await mount(
      h(SkillCatalogBody, { node: surfaceNode({ seq: 23, cat: 'skill', form: 'catalog', tokens: 5 }), conv: undefined, loaded: new Set<string>(), hint: 'catalog missing body' }),
    )
    assert.equal(textOfElement(missing.container, '.lc-br-note'), 'catalog missing body')
    await missing.unmount()
  })

  test('catalog body keeps structured entries visible while showing retry hint instead of an 80-char node.text preview until full raw text arrives', async () => {
    const node = surfaceNode({
      seq: 24,
      cat: 'skill',
      form: 'catalog',
      text: '<system-reminder> A skill is a reusable set of task-specific instru',
      catalog: [{ name: 'alpha', description: 'Alpha description' }],
      tokens: 50,
    })
    const retryHint = h('button', { type: 'button', className: 'test-retry-btn' }, 'retry now')
    const m = await mount(h(SkillCatalogBody, { node, conv: undefined, loaded: new Set<string>(), hint: retryHint }))
    assert.equal(queryAll(m.container, '.lc-sk-cat-row').length, 1)
    assert.ok(m.container.querySelector('.test-retry-btn') !== null)
    assert.equal(m.container.querySelector('.lc-gran-btn'), null)
    assert.equal(m.container.querySelector('.lc-ts-json-toggle'), null)
    assert.ok(!bodyText(m.container).includes('reusable set of task-specific'))

    await m.update(h(SkillCatalogBody, { key: 'loaded', node, conv: { kind: 'user', seq: 24, content: [{ type: 'text', text: 'FULL CATALOG RAW' }] }, loaded: new Set<string>(), hint: retryHint }))
    assert.equal(m.container.querySelector('.test-retry-btn'), null)
    const viewButtons = queryAll<HTMLButtonElement>(m.container, '.lc-ts-card-head .lc-gran-btn')
    assert.equal(viewButtons.length, 2)
    await click(viewButtons[0])
    assert.equal(text(query(m.container, '.lc-ts-card > pre.lc-ts-desc-body')), 'FULL CATALOG RAW')
    await click(viewButtons[1])
    assert.equal(queryAll(m.container, '.lc-sk-cat-row').length, 1)
    await m.unmount()
  })
})

describe('ContextBrowser skill category integration', () => {
  test('loads live metadata only when skills are visible, keeps rows compact, renders skill and catalog bodies, and filters cleanly', async () => {
    const crRaw = skillPayload('code-review', 'Base directory for this skill: /skills/code-review', '# Code Review\n\nStandards and spec.')
    const pdfRaw = skillPayload('pdf', 'Base directory for this skill: /skills/pdf', 'PDF instructions body')
    const nodes: SurfaceNode[] = [
      surfaceNode({
        seq: 1,
        cat: 'skill',
        form: 'catalog',
        name: 'skill-catalog',
        tokens: 300,
        catalog: [
          { name: 'code-review', description: 'Historical review description' },
          { name: 'pdf', description: 'PDF description' },
          { name: 'unused-skill', description: 'Not loaded' },
        ],
      }),
      surfaceNode({ seq: 2, cat: 'skill', tool: 'skill', skill: 'code-review', tokens: 200 }),
      surfaceNode({ seq: 3, cat: 'skill', skill: 'pdf', tokens: 150 }),
      surfaceNode({ seq: 4, cat: 'skill', tokens: 10, text: '' }),
    ]
    const convNodes: ConversationNodeLike[] = [
      toolConv(2, 'code-review', crRaw),
      { kind: 'user', seq: 3, content: [{ type: 'text', text: pdfRaw }] },
      { kind: 'user', seq: 1, content: [{ type: 'text', text: '<available_skills>raw</available_skills>' }] },
    ]
    const calls: [string | undefined, string | undefined][] = []
    const fetchSkills = async (cwd: string | undefined, sessionId: string | undefined): Promise<ReadonlyMap<string, SkillInfo> | null> => {
      calls.push([cwd, sessionId])
      return new Map([['code-review', { name: 'code-review', description: 'Live review description', source: 'project-dsh', provider: 'filesystem', path: '/skills/code-review/SKILL.md' }]])
    }
    const data = tl({ current: { system: 0, tools: 0, user: 0, inject: 0, skill: 660, assistant: 0, tool: 0, total: 660 }, nodes })
    const previewCalls: string[] = []
    const previewPath = vi.fn((path: string): boolean => {
      previewCalls.push(path)
      return true
    })
    const m = await mount(h(Browser, props({ data, convNodes, fetchSkills, previewPath, session: 'session-1', workspace: '/repo' })))

    assert.equal(calls.length, 0, 'skill catalog metadata is not fetched before the skill category is opened')
    await click(catRow(m, 'skill'))
    assert.deepEqual(calls, [['/repo', 'session-1']])
    await flush()

    const tags = elemRows(m).map(r => textOfElement(r, '.lc-br-tag'))
    const previews = elemRows(m).map(r => textOfElement(r, '.lc-br-preview'))
    assert.deepEqual(tags, ['Context Injection', 'User Invoked', 'Skill Load', 'Skill Catalog'])
    assert.deepEqual(previews, ['Context Injection', 'pdf', 'code-review', '3 skills'])
    assert.ok(!bodyText(m.container).includes('Historical review description'), 'descriptions stay inside expanded details')

    await click(elemRows(m)[2])
    await flush()
    const openSkill = query(m.container, '.lc-br-elem-on')
    assert.equal(textOfElement(openSkill, '.lc-sk-name'), 'code-review')
    assert.equal(textsOfElements(openSkill, '.lc-sk-k')[0], 'Description')
    assert.equal(textsOfElements(openSkill, '.lc-sk-v')[0], 'Historical review description')
    assert.ok(textOfElement(openSkill, '.lc-sk-meta').includes('/skills/code-review/SKILL.md'))
    await click(query<HTMLButtonElement>(openSkill, '.lc-sk-path-link'))
    assert.deepEqual(previewCalls, ['/skills/code-review/SKILL.md'])
    assert.deepEqual(textsOfElements(openSkill, '.lc-sk-src-chip'), ['Source project-dsh', 'Provider filesystem'])
    assert.equal(queryAll(openSkill, '.lc-ts-arg-row').length, 0)
    assert.ok(textOfElement(openSkill, '.lc-ts-desc-md').includes('Standards and spec.'))
    assert.equal(calls.length, 1, 'expanding a row reuses the loaded catalog metadata')

    await click(elemRows(m)[2])
    await click(elemRows(m)[3])
    await flush()
    const openCatalog = query(m.container, '.lc-br-elem-on')
    assert.equal(queryAll(openCatalog, '.lc-sk-cat-row').length, 3)
    assert.deepEqual(textsOfElements(openCatalog, '.lc-sk-cat-on'), ['Loaded Skill', 'Loaded Skill'])
    await typeText(query<HTMLInputElement>(openCatalog, '.lc-sk-cat-search'), 'Historical review')
    assert.deepEqual(textsOfElements(openCatalog, '.lc-sk-cat-name'), ['code-review'])
    assert.equal(textOfElement(openCatalog, '.lc-ts-card-meta'), '1 / 3 skills')
    await click(queryAll<HTMLButtonElement>(openCatalog, '.lc-ts-card-head .lc-gran-btn')[0])
    assert.equal(text(query(openCatalog, '.lc-ts-card > pre.lc-ts-desc-body')), '<available_skills>raw</available_skills>')
    await click(queryAll<HTMLButtonElement>(openCatalog, '.lc-ts-card-head .lc-gran-btn')[1])
    assert.deepEqual(textsOfElements(openCatalog, '.lc-sk-cat-name'), ['code-review'])
    await click(query<HTMLButtonElement>(openCatalog, '.lc-searchbox-x'))
    assert.equal(queryAll(openCatalog, '.lc-sk-cat-row').length, 3)

    await typeToolSearch(m, 'code-review')
    assert.equal(elemRows(m).length, 2, 'skill name filter matches the load row and the catalog listing that name')
    await typeToolSearch(m, 'Historical review')
    assert.equal(elemRows(m).length, 0, 'hidden descriptions are not invisible filter targets on collapsed rows')
    await typeToolSearch(m, '')
    await m.unmount()
  })

  test('catalog fetch cleanup drops late results after closing, and DNA mode fetches immediately with graceful null fallback', async () => {
    const nodes = [surfaceNode({ seq: 2, cat: 'skill', tool: 'skill', skill: 'late-skill', tokens: 20 })]
    const data = tl({ current: { system: 0, tools: 0, user: 0, inject: 0, skill: 20, assistant: 0, tool: 0, total: 20 }, nodes })
    let release: ((value: ReadonlyMap<string, SkillInfo> | null) => void) | undefined
    const fetchSkills = () =>
      new Promise<ReadonlyMap<string, SkillInfo> | null>(resolve => {
        release = resolve
      })
    const m = await mount(h(Browser, props({ data, fetchSkills, session: 's-late' })))
    await click(catRow(m, 'skill'))
    await click(catRow(m, 'skill'))
    release?.(new Map([['late-skill', { name: 'late-skill', description: 'late' }]]))
    await flush()
    assert.equal(m.container.querySelector('.lc-sk-name'), null)
    await m.unmount()

    const dnaCalls: unknown[] = []
    const dnaFetch = async (...args: [string | undefined, string | undefined]): Promise<null> => {
      dnaCalls.push(args)
      return null
    }
    const dna = await mount(h(Browser, props({ data, dna: true, onDnaChange: () => {}, fetchSkills: dnaFetch })))
    await flush()
    assert.equal(dnaCalls.length, 1, 'DNA flat mode shows skill rows immediately and triggers the catalog read')
    const skillRow = elemRows(dna).find(r => textOfElement(r, '.lc-br-preview') === 'late-skill')
    assert.ok(skillRow !== undefined)
    assert.equal(textOfElement(skillRow, '.lc-br-preview'), 'late-skill')
    await click(skillRow)
    await flush()
    assert.equal(textOfElement(dna.container, '.lc-sk-name'), 'late-skill')
    await dna.unmount()
  })

  test('failed skill tool results stay in tool category with error marker but name the attempted skill on the right', async () => {
    const data = tl({
      current: { system: 0, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 30, total: 30 },
      nodes: [surfaceNode({ seq: 10, cat: 'tool', tool: 'skill', err: true, tokens: 30 })],
    })
    const convNodes: ConversationNodeLike[] = [
      { kind: 'tool-result', seq: 10, call: { name: 'skill', argsRaw: '{"name":"ghost-skill"}' }, content: [{ type: 'text', text: 'Unknown skill ghost-skill' }], isError: true },
    ]
    const m = await mount(h(Browser, props({ data, convNodes })))
    await click(catRow(m, 'tool'))
    const row = elemRows(m)[0]
    assert.equal(textOfElement(row, '.lc-br-tag'), 'skill')
    assert.equal(textOfElement(row, '.lc-br-preview'), 'ghost-skill')
    assert.ok(row.querySelector('.lc-br-err-dot') !== null)
    if (row.getAttribute('aria-expanded') !== 'true') await click(row)
    assert.ok(textOfElement(m.container, '.lc-br-elem-on').includes('Unknown skill ghost-skill'))
    await m.unmount()
  })
})
