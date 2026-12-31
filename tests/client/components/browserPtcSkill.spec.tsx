// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {createElement as h} from 'react'
import {describe, test, vi} from 'vitest'
import {ptcSkillModelOf, ptcSkillSeqsOf, ptcSkillTrailingOf} from '../../../src/client/components/browserPtcSkills'
import type {ConversationNodeLike} from '../../../src/client/seats'
import type {SurfaceNode} from '../../../src/shared/types'
import {skillContentBlock} from '../../skillFixtures'
import {click, flush, mount, query, queryAll, surfaceNode, textOfElement, textsOfElements} from '../helpers/kit'
import {Browser, catRow, elemRows, filterStat, kit, props, req, tl, typeToolSearch} from './browserHarness'

async function ensureOpen(row: HTMLElement): Promise<void> {
  if (row.getAttribute('aria-expanded') !== 'true') await click(row)
}

describe('ContextBrowser PTC-loaded skills in skill category', () => {
  test('renders PTC skills locally with run_code chip, exact slice body, toolbar sum matching rows, and catalog Loaded badge without any fetch', async () => {
    const sliceText = 'Review slice instructions in model context only.'
    const catalogNode = surfaceNode({
      seq: 1,
      cat: 'skill',
      form: 'catalog',
      name: 'skill-catalog',
      tokens: 300,
      catalog: [
        {name: 'code-review', description: 'Review catalog desc'},
        {name: 'unused-skill', description: 'Unused desc'},
      ],
    })
    const toolNode = surfaceNode({seq: 10, cat: 'tool', tool: 'run_code', tokens: 800, ptcSkills: [{name: 'code-review', seq: 8, tokens: 200, text: sliceText, partial: true}]})
    const data = tl({current: {system: 0, tools: 0, user: 0, inject: 0, skill: 300, assistant: 0, tool: 800, total: 1100}, nodes: [catalogNode, toolNode]})
    const fetchContent = vi.fn(async (_seq: number): Promise<ConversationNodeLike | null> => null)
    const catalogConv: ConversationNodeLike = {kind: 'user', seq: 1, content: [{type: 'text', text: 'catalog raw'}]}
    const m = await mount(h(Browser, props({data, convNodes: [catalogConv], fetchContent, session: 's-ptc'})))

    const skillHeader = catRow(m, 'skill')
    assert.equal(textOfElement(skillHeader, '.lc-br-cat-count'), '2 Items')
    assert.equal(textOfElement(skillHeader, '.lc-br-tokens'), '≈300', 'collapsed category tokens stay partition skill tokens matching StackedBar and current context')
    assert.equal(fetchContent.mock.calls.length, 0)

    await click(skillHeader)
    await flush()

    const rows = elemRows(m)
    assert.equal(rows.length, 2)
    assert.equal(textOfElement(rows[0], '.lc-br-preview'), 'code-review')
    assert.equal(textOfElement(rows[0], '.lc-br-tag'), 'Skill Load')
    assert.equal(filterStat(m), '×2 ≈500', 'toolbar tokens equal sum of visible row token badges (200 + 300), not surface-only breakdown.skill')
    const tagTexts = textsOfElements(rows[0], '.lc-br-tag')
    assert.deepEqual(tagTexts, ['Skill Load', 'run_code · Partial'])
    assert.equal(textOfElement(rows[0], '.lc-br-tokens'), '≈200')

    await ensureOpen(rows[1])
    await flush()
    const catalogBody = query(m.container, '.lc-br-elem-on')
    const badges = queryAll(catalogBody, '.lc-sk-cat-row').map(r => (r.querySelector('.lc-sk-cat-on') !== null ? 'loaded' : 'none'))
    assert.deepEqual(textsOfElements(catalogBody, '.lc-sk-cat-name'), ['code-review', 'unused-skill'])
    assert.deepEqual(badges, ['loaded', 'none'], 'PTC-loaded skill marked Loaded Skill in catalog; unloaded skill is not')

    await ensureOpen(elemRows(m)[0])
    await flush()
    assert.equal(elemRows(m)[0].getAttribute('aria-expanded'), 'true')
    const ptcBody = query(m.container, '.lc-br-elem-on')
    assert.equal(textOfElement(ptcBody, '.lc-sk-name'), 'code-review')
    assert.ok(textOfElement(ptcBody, '.lc-ts-desc-md').includes('Review slice instructions in model context only.'), 'renders exact matched context span from ref.text without RPC')
    assert.ok(!textOfElement(ptcBody, '.lc-ts-desc-md').includes('Review catalog desc'))

    await typeToolSearch(m, 'code-review')
    assert.equal(elemRows(m).length, 2, 'query matching both rows keeps toolbar sum equal to sum of all row tokens')
    assert.equal(filterStat(m), '×2 ≈500')

    await typeToolSearch(m, 'Review catalog desc')
    assert.equal(elemRows(m).length, 0, 'hidden catalog description is not an invisible filter target')
    await typeToolSearch(m, 'Skill Catalog')
    assert.equal(elemRows(m).length, 1, 'query matching only catalog row shows 1 row')
    assert.equal(filterStat(m), '×1 ≈300', 'filtered toolbar tokens sum only matched rows badges')
    await typeToolSearch(m, '')
    assert.equal(fetchContent.mock.calls.length, 0, 'all rendering and filtering completed with zero content RPCs')
    await m.unmount()
  })

  test('full bare instructions without partial flag render clean markdown via SkillBody and auto-open when single item', async () => {
    const instructions = 'Complete skill instructions without XML envelope.'
    const toolNode = surfaceNode({seq: 20, cat: 'tool', tool: 'run_code', tokens: 500, ptcSkills: [{name: 'tdd', seq: 15, tokens: 60, text: instructions}]})
    const data = tl({current: {system: 0, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 500, total: 500}, nodes: [toolNode]})
    const m = await mount(h(Browser, props({data, convNodes: [], session: 's-bare'})))
    assert.equal(textOfElement(catRow(m, 'skill'), '.lc-br-cat-count'), '1 Items')
    await click(catRow(m, 'skill'))
    await flush()
    assert.equal(elemRows(m)[0].getAttribute('aria-expanded'), 'true', 'single PTC skill auto-opens when category expanded')
    const openBody = query(m.container, '.lc-br-elem-on')
    assert.equal(textOfElement(openBody, '.lc-sk-name'), 'tdd')
    assert.ok(textOfElement(openBody, '.lc-ts-desc-md').includes('Complete skill instructions without XML envelope.'))
    assert.ok(!textOfElement(openBody, '.lc-ts-desc-md').includes('<skill_content'))
    assert.deepEqual(textsOfElements(elemRows(m)[0], '.lc-br-tag'), ['Skill Load', 'run_code'], 'non-partial load has no Partial chip')
    await m.unmount()
  })

  test('selecting a historical request step includes archived PTC carriers present at that step from local ref.text', async () => {
    const oldTool = surfaceNode({
      seq: 5,
      cat: 'tool',
      tool: 'run_code',
      tokens: 100,
      ptcSkills: [{name: 'tdd', seq: 4, tokens: 50, text: skillContentBlock('tdd', 'HISTORIC-TDD-SPAN', '/skills/hist-tdd')}],
      gone: 12,
    })
    const laterTool = surfaceNode({seq: 30, cat: 'tool', tool: 'run_code', tokens: 100, ptcSkills: [{name: 'later', seq: 28, tokens: 50, text: 'LATER'}]})
    const data = tl({
      current: {system: 0, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 200, total: 200},
      nodes: [laterTool],
      archive: [oldTool],
      requests: [req({seq: 10, time: 1000, turn: 1, step: 1, tool: 100, total: 100})],
    })
    const m = await mount(h(Browser, props({data, convNodes: [], pinSeq: 10})))
    await click(catRow(m, 'skill'))
    await flush()
    const rows = elemRows(m)
    assert.equal(rows.length, 1)
    assert.equal(textOfElement(rows[0], '.lc-br-preview'), 'tdd')
    const openBox = query(m.container, '.lc-br-elem-on')
    assert.ok(textOfElement(openBox, '.lc-ts-desc-md').includes('HISTORIC-TDD-SPAN'))
    assert.ok(textOfElement(openBox, '.lc-sk-meta').includes('/skills/hist-tdd'))
    await m.unmount()
  })

  test('delta mode and DNA mode keep PTC inner rows out of surface partition views and counts', async () => {
    const catalogNode = surfaceNode({seq: 3, cat: 'skill', skill: 'old-skill', tokens: 50})
    const toolNode = surfaceNode({seq: 15, cat: 'tool', tool: 'run_code', tokens: 200, ptcSkills: [{name: 'ptc-s', seq: 12, tokens: 80, text: 'PTC-S'}]})
    const data = tl({
      current: {system: 0, tools: 0, user: 0, inject: 0, skill: 50, assistant: 0, tool: 200, total: 250},
      nodes: [catalogNode, toolNode],
      requests: [req({seq: 10, time: 1000, turn: 1, step: 1, tool: 100, total: 100}), req({seq: 25, time: 2000, turn: 1, step: 2, tool: 200, skill: 50, total: 250})],
    })
    const delta = await mount(h(Browser, props({data, delta: true, onDeltaChange: () => {}, session: 's-delta'})))
    await flush()
    assert.equal(textOfElement(catRow(delta, 'skill'), '.lc-br-cat-count'), '0 Items')
    assert.ok(catRow(delta, 'skill').closest('.lc-br-cat')?.className.includes('lc-br-cat-empty'))
    await delta.unmount()

    const dna = await mount(h(Browser, props({data, dna: true, onDnaChange: () => {}, session: 's-dna'})))
    await flush()
    assert.equal(elemRows(dna).length, 2, 'DNA flat list has the two surface nodes and no inner PTC row')
    assert.ok(!dna.container.textContent?.includes('ptc-s'))
    await dna.unmount()
  })
})

describe('browserPtcSkills pure helpers', () => {
  test('ptcSkillModelOf validates refs, dedupes seqs, builds local convs without overwriting outerConvs, and computes catNodes/fullTokens per enabled', () => {
    const outerExisting: ConversationNodeLike = {kind: 'tool-result', seq: 10, content: [{type: 'text', text: 'outer existing'}]}
    const outerConvs = new Map<number, ConversationNodeLike>([[10, outerExisting]])
    const baseNodes = [surfaceNode({seq: 1, cat: 'skill', tokens: 30})]
    const badRefs = [
      null,
      {name: '', seq: 1, tokens: 1, text: 'x'},
      {name: 'no-text', seq: 2, tokens: 1, text: ''},
      {name: 'bad-seq', seq: -1, tokens: 1, text: 'x'},
      {name: 'float-tok', seq: 3, tokens: 1.5, text: 'x'},
    ] as unknown as SurfaceNode['ptcSkills']
    const viewNodes: SurfaceNode[] = [
      surfaceNode({
        seq: 40,
        cat: 'tool',
        tool: 'cua_run_code',
        time: 77,
        ptcSkills: [{name: 'b', seq: 25, tokens: 20, text: 'text-b', partial: true}, {name: 'a', seq: 10, tokens: 10, text: 'text-a'}, ...(badRefs ?? [])],
      }),
      surfaceNode({seq: 50, cat: 'tool', ptcSkills: [{name: 'dup', seq: 10, tokens: 5, text: 'dup'}]}),
      surfaceNode({seq: 60, cat: 'skill', skill: 'native-skill', ptcSkills: [{name: 'ignored', seq: 55, tokens: 5, text: 'x'}]}),
      surfaceNode({seq: 61, cat: 'skill', skill: 'err-skill', err: true}),
      surfaceNode({seq: 62, cat: 'skill'}),
    ]
    const model = ptcSkillModelOf(viewNodes, baseNodes, outerConvs, true)
    assert.deepEqual(
      model.catNodes.map(n => [n.seq, n.skill, n.cat, n.tool, n.time]),
      [
        [1, undefined, 'skill', undefined, undefined],
        [10, 'a', 'skill', 'cua_run_code', 77],
        [25, 'b', 'skill', 'cua_run_code', 77],
      ],
    )
    assert.equal(model.rowConvs.get(10), outerExisting, 'existing outerConvs entry with same seq is never overwritten')
    assert.deepEqual((model.rowConvs.get(25)?.content?.[0] as {text?: string})?.text, 'text-b', 'local conv content carries ref.text directly')
    assert.equal(model.viaTools.get(10), 'cua_run_code')
    assert.deepEqual([...model.partialSeqs], [25])
    assert.deepEqual([...model.loadedSkillNames].sort(), ['a', 'b', 'dup', 'native-skill'])
    assert.equal(model.fullTokens, 60)

    const disabled = ptcSkillModelOf(viewNodes, baseNodes, outerConvs, false)
    assert.deepEqual(
      disabled.catNodes.map(n => n.seq),
      [1],
    )
    assert.equal(disabled.fullTokens, undefined)
    const noPtc = ptcSkillModelOf([surfaceNode({seq: 1, cat: 'tool'})], baseNodes, outerConvs, true)
    assert.deepEqual(noPtc.catNodes, baseNodes)
    assert.equal(noPtc.fullTokens, undefined)
    assert.equal(noPtc.rowConvs, outerConvs)
  })

  test('ptcSkillSeqsOf scans nodes and archive with shared ref guard and ptcSkillTrailingOf renders chips with tooltip', async () => {
    const seqs = ptcSkillSeqsOf(
      [surfaceNode({seq: 1, cat: 'tool', ptcSkills: [{name: 'a', seq: 9, tokens: 1, text: 'x'}]}), surfaceNode({seq: 2, cat: 'skill', ptcSkills: [{name: 'b', seq: 10, tokens: 1, text: 'x'}]})],
      [surfaceNode({seq: 3, cat: 'tool', ptcSkills: [{name: 'c', seq: 11, tokens: 1, text: 'y'}]})],
    )
    assert.deepEqual(
      [...seqs].sort((a, b) => a - b),
      [9, 11],
    )

    const viaTools = new Map([[5, 'run_code']])
    const partialSeqs = new Set([5])
    const m1 = await mount(h('div', null, ptcSkillTrailingOf(kit.t, surfaceNode({seq: 5, cat: 'skill'}), viaTools, partialSeqs)))
    assert.deepEqual(textsOfElements(m1.container, '.lc-br-tag'), ['run_code · Partial'])
    assert.ok(query(m1.container, '.lc-br-tag').className.includes('lc-br-tool-plugin'))
    assert.ok(query(m1.container, '.lc-br-tag').title.includes('run_code'))
    await m1.unmount()

    const m2 = await mount(h('div', null, ptcSkillTrailingOf(kit.t, surfaceNode({seq: 5, cat: 'skill'}), viaTools, new Set())))
    assert.deepEqual(textsOfElements(m2.container, '.lc-br-tag'), ['run_code'])
    await m2.unmount()

    assert.equal(ptcSkillTrailingOf(kit.t, surfaceNode({seq: 6, cat: 'skill'}), viaTools, partialSeqs), undefined)
  })
})
