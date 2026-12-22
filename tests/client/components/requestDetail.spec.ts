// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { createElement as h } from 'react'
import { describe, test } from 'vitest'
import { makeRequestDetail } from '../../../src/client/components/requestDetail'
import { makeLegend, makeStackedBar } from '../../../src/client/components/stackedBar'
import { type ConversationNodeLike } from '../../../src/client/services'
import { type StepBrief } from '../../../src/shared/brief'
import { type RequestRecord, type ContextEventRecord, type SurfaceNode } from '../../../src/shared/types'
import {
  assertElementAttribute,
  assertElementCount,
  assertElementText,
  assertTextIncludesAll,
  textOfElement,
  textsOfElements,
  click,
  makeKit,
  mount,
  query,
  queryAll,
  surfaceNode,
  text,
} from '../helpers/kit'

describe('requestDetail', () => {
  const kit = makeKit()
  const RequestDetail = makeRequestDetail(kit, makeStackedBar(kit), makeLegend(kit))

  function req(over: Partial<RequestRecord>): RequestRecord {
    return { time: 1_700_000_000_000, seq: 10, turn: 1, step: 1, system: 100, tools: 200, user: 300, inject: 50, assistant: 400, tool: 250, total: 1300, ...over }
  }

  const FULL = { system: 100, tools: 200, user: 300, inject: 50, assistant: 400, tool: 250, total: 1300 }

  const CHIP_ANATOMY = ['', 'lc-chip-label', 'lc-chip-nums']
  const anatomy = (container: HTMLElement): string[][] => queryAll(container, '.lc-legend .lc-chip').map(c => Array.from(c.children).map(el => el.className.split(' ')[0]))

  describe('RequestDetail header', () => {
    test('null request renders nothing', async () => {
      const m = await mount(h(RequestDetail, { request: null }))
      assert.equal(m.container.innerHTML, '')
      await m.unmount()
    })

    test('step detail: title, time, usage chips, per-category chips', async () => {
      const m = await mount(h(RequestDetail, { request: req({ prompt: 1000, output: 120, cacheRead: 500, tps: 60.5, activeMs: 45_200 }) }))
      const head = textOfElement(m.container, '.lc-detail-head')
      assert.ok(head.includes('Turn 1 · Step 1 of 1'), 'no stepsOf getter degrades to a 1-step turn')
      assert.ok(!head.includes('Last Step') && !head.includes('Delta'), 'a cumulative single-step request carries no last-step or delta tag')
      assertTextIncludesAll(
        head,
        ['Actual 1.0k', 'Output 120', 'Cache 50.00%', 'Throughput 60.5 tok/s'],
        'the usage chips price the prompt, the output, the cache share truncated to two decimals, and the rate to one',
      )
      const rate = queryAll(m.container, '.lc-detail-head .lc-detail-metric').find(el => text(el).startsWith('Throughput'))
      assert.ok(rate?.getAttribute('title')?.includes('Output tokens ÷ generation time'), 'the chip explains its figure')
      assert.ok(head.includes('Duration 45.2s'), 'the step duration in the shared formatter')
      const duration = queryAll(m.container, '.lc-detail-head .lc-detail-metric').find(el => text(el).startsWith('Duration'))
      assert.ok(duration?.getAttribute('title')?.includes('Step start to end'), 'the duration chip names its step window')
      const ms = await mount(h(RequestDetail, { request: req({}), stepsOf: turn => (turn === 1 ? 7 : 1) }))
      assert.ok(textOfElement(ms.container, '.lc-detail-head').includes('Turn 1 · Step 1 of 7'))
      await ms.unmount()
      const chips = queryAll(m.container, '.lc-legend .lc-chip')
      assert.equal(chips.length, 7)
      assertTextIncludesAll(text(chips[0]), ['System Prompt', '≈100'], 'the chip names the category and its raw count')
      const pcts = textsOfElements(m.container, '.lc-chip-nums em')
      assert.equal(pcts[0], '8%', 'the share rides the used total: 100 of 1300')
      assert.deepEqual(
        anatomy(m.container),
        Array.from({ length: 7 }, () => CHIP_ANATOMY),
      )
      await m.unmount()
    })

    test('usage chips drop out when the figures are absent; cache falls back to a dash when nothing was billed', async () => {
      const m = await mount(h(RequestDetail, { request: req({}) }))
      const head = textOfElement(m.container, '.lc-detail-head')
      assert.deepEqual(
        ['Actual', 'Output', 'Cache', 'Throughput'].filter(token => head.includes(token)),
        [],
        'no usage → no usage chip',
      )
      await m.unmount()

      const m2 = await mount(h(RequestDetail, { request: req({ prompt: 0, cacheRead: 0 }) }))
      const head2 = textOfElement(m2.container, '.lc-detail-head')
      assert.ok(head2.includes('Cache —%'), 'prompt 0 → cacheHitPercent null → dash')
      assert.deepEqual(
        ['Output', 'Throughput'].filter(token => head2.includes(token)),
        [],
        'no output or throughput chip without a generated count or rate',
      )
      await m2.unmount()

      const m3 = await mount(h(RequestDetail, { request: req({ output: 120, tps: Number.NaN }) }))
      assert.ok(!textOfElement(m3.container, '.lc-detail-head').includes('Throughput'), 'a non-finite rate degrades to no chip')
      await m3.unmount()

      const m5 = await mount(h(RequestDetail, { request: req({ output: 120, tps: 2_000 }) }))
      assert.ok(!textOfElement(m5.container, '.lc-detail-head').includes('Throughput'), 'an implausible rate degrades to no chip')
      await m5.unmount()

      const m4 = await mount(h(RequestDetail, { request: req({ activeMs: 0 }) }))
      assert.ok(!textOfElement(m4.container, '.lc-detail-head').includes('Duration'), 'a zero-length step shows no duration')
      await m4.unmount()
    })

    test('turn aggregate shows the step count and the last-step tag; stepCount 1 stays a step', async () => {
      const m = await mount(h(RequestDetail, { request: req({ turn: 2, stepCount: 3, output: 120, tps: 60.5, activeMs: 90_000 }) }))
      const head = textOfElement(m.container, '.lc-detail-head')
      assertTextIncludesAll(head, ['Turn 2 · 3 steps', 'Last Step'], 'the aggregate row counts the steps and tags the last one')
      assert.ok(head.includes('Throughput 60.5 tok/s'), "the aggregate row keeps the last step's rate")
      assert.ok(!head.includes('Duration'), 'the aggregate row mixes last-step figures only, so no step duration')
      await m.unmount()

      const m2 = await mount(h(RequestDetail, { request: req({ turn: 2, step: 4, stepCount: 1 }) }))
      const head2 = textOfElement(m2.container, '.lc-detail-head')
      assert.ok(head2.includes('Turn 2 · Step 4'))
      assert.ok(!head2.includes('Last Step'))
      await m2.unmount()

      const bare: RequestRecord = { time: 1_700_000_000_000, seq: 3, system: 1, tools: 1, user: 1, inject: 0, assistant: 1, tool: 0, total: 4 }
      const m3 = await mount(h(RequestDetail, { request: bare }))
      assert.ok(textOfElement(m3.container, '.lc-detail-head').includes('Turn 0 · Step 0'))
      await m3.unmount()
      const m4 = await mount(h(RequestDetail, { request: { ...bare, stepCount: 2 } }))
      assert.ok(textOfElement(m4.container, '.lc-detail-head').includes('Turn 0 · 2 steps'))
      await m4.unmount()
    })

    test('boundary marker shows where the event happened; in-flight markers hide', async () => {
      const marker: ContextEventRecord = { seq: 9, time: 1_699_999_999_000, kind: 'compaction', count: 3, fromTurn: 2, fromStep: 3, turn: 2, step: 4 }
      const m = await mount(h(RequestDetail, { request: req({}), marker }))
      const chip = query(m.container, '.lc-detail-marker')
      assert.ok(text(chip).includes('✂ T2 S3→4'))
      assert.equal(chip.getAttribute('title'), 'Context compacted (summary replaced 3 messages)')
      await m.unmount()

      const m4 = await mount(h(RequestDetail, { request: req({}), marker: { seq: 9, time: 1, kind: 'prune' } }))
      assertElementCount(m4.container, '.lc-detail-marker', 0)
      await m4.unmount()

      const m5 = await mount(h(RequestDetail, { request: req({}), marker: null }))
      assertElementCount(m5.container, '.lc-detail-marker', 0)
      await m5.unmount()
    })
  })

  describe('RequestDetail delta mode', () => {
    test('signed deltas vs the previous record: net chip, signed chips, no usage chips', async () => {
      const request = req({ system: 150, tools: 200, user: 250, inject: 0, assistant: 300, tool: 350, total: 1250, prompt: 900, tps: 60.5, activeMs: 45_200 })
      const prev = req({ ...FULL, inject: 0 })
      const m = await mount(h(RequestDetail, { request, prev }))
      const head = textOfElement(m.container, '.lc-detail-head')
      assert.ok(head.includes('Delta'), 'delta tag shown')
      assert.deepEqual(
        ['Actual', 'Throughput', 'Duration'].filter(token => head.includes(token)),
        [],
        'delta mode drops the usage chips',
      )
      const metric = query(m.container, '.lc-detail-metric')
      assert.ok(text(metric).includes('Δ 0'))
      assert.ok(!metric.className.includes('lc-detail-metric-up') && !metric.className.includes('lc-detail-metric-down'), 'a zero delta is neutral')
      const figs = queryAll(m.container, '.lc-chip-nums')
      assert.ok(text(figs[0]).includes('+50'))
      assert.ok(figs[0].className.includes('lc-chip-nums-up'))
      assert.ok(text(figs[2]).includes('-50'))
      assert.ok(figs[2].className.includes('lc-chip-nums-down'))
      assert.ok(!figs[1].className.includes('lc-chip-nums-up'), 'zero delta is neutral')
      assertElementCount(m.container, '.lc-chip-nums em', 0, 'a signed change carries no share')
      assert.deepEqual(
        anatomy(m.container),
        Array.from({ length: 7 }, () => CHIP_ANATOMY),
        'delta chips carry no diverging bar',
      )
      await m.unmount()
    })

    test('delta with prev null reads against zeros (all up); shrink-only deltas go down', async () => {
      const m = await mount(h(RequestDetail, { request: req({}), prev: null }))
      const metric = query(m.container, '.lc-detail-metric')
      assert.ok(metric.className.includes('lc-detail-metric-up'))
      assert.ok(text(metric).includes('Δ +1.3k'))
      assertElementCount(m.container, '.lc-chip-nums-down', 0)
      assertElementCount(m.container, '.lc-chip-nums-up', 6, 'every non-zero category reads up')
      await m.unmount()

      const m2 = await mount(h(RequestDetail, { request: req({ system: 0, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0, total: 0 }), prev: req({ ...FULL }) }))
      const metric2 = query(m2.container, '.lc-detail-metric')
      assert.ok(metric2.className.includes('lc-detail-metric-down'))
      assert.ok(text(metric2).includes('Δ -1.3k'))
      assertElementCount(m2.container, '.lc-chip-nums-up', 0)
      assertElementCount(m2.container, '.lc-chip-nums-down', 6)
      await m2.unmount()

      const zero = await mount(h(RequestDetail, { request: req({ system: 0, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0, total: 0 }) }))
      const zeroFigs = textsOfElements(zero.container, '.lc-chip-nums')
      assert.equal(zeroFigs.length, 7)
      assert.ok(zeroFigs.every(f => f === '≈0'))
      assertElementCount(zero.container, '.lc-chip-nums em', 0)
      await zero.unmount()
    })
  })

  describe('RequestDetail composition bar hover-link', () => {
    test('the mirrored hoverKey dims the bar, lights the matching segment and chip; the tip stays off', async () => {
      const m = await mount(h(RequestDetail, { request: req({}), hoverKey: 'tools' }))
      const bar = query(m.container, '.lc-stacked')
      assert.ok(bar.className.includes('lc-stacked-dim'), 'a mirrored hover dims the bar')
      const segs = queryAll(m.container, '.lc-stacked-seg')
      assert.equal(segs.length, 6, 'all six categories render')
      assert.ok(segs[1].className.includes('lc-stacked-seg-on'), 'exactly the tools segment (CATS order) lights')
      assert.ok(segs.filter(s => s.className.includes('lc-stacked-seg-on')).length === 1)
      const chips = queryAll(m.container, '.lc-legend .lc-chip')
      assert.ok(chips[1].className.includes('lc-chip-on'), 'the tools chip lights too')
      assert.ok(chips.filter(c => c.className.includes('lc-chip-on')).length === 1)
      assertElementCount(m.container, '.lc-bar-tip', 0, 'a mirrored hover floats no tooltip')

      const m2 = await mount(h(RequestDetail, { request: req({}) }))
      assertElementAttribute(m2.container, '.lc-stacked', 'class', 'lc-stacked')
      assertElementCount(m2.container, '.lc-chip-on', 0)
      assertElementCount(m2.container, '.lc-bar-tip', 0)
      await m2.unmount()
      await m.unmount()

      const delta = await mount(h(RequestDetail, { request: req({}), prev: req({ ...FULL }), hoverKey: 'user' }))
      const deltaChips = queryAll(delta.container, '.lc-legend .lc-chip')
      assert.ok(deltaChips[2].className.includes('lc-chip-on'), 'the user chip lights in delta mode')
      assert.ok(deltaChips.filter(c => c.className.includes('lc-chip-on')).length === 1)
      await delta.unmount()
    })
  })

  describe('RequestDetail brief section', () => {
    const convOk: ConversationNodeLike = { kind: 'tool-result', seq: 21, call: { name: 'bash', argsRaw: '{"description":"list files"}' }, content: [{ type: 'text', text: 'a.txt' }] }

    test('the brief lane is constant: an absent brief reserves its height, not collapse', async () => {
      const m = await mount(h(RequestDetail, { request: req({}), brief: null }))
      assertElementCount(m.container, '.lc-brief', 1, 'the lane always renders')
      assertElementCount(m.container, '.lc-brief-row', 1, 'only the always-present In row placeholder')
      await m.unmount()
    })

    test('opener, inputs with overflow, and reply rows render with tags and previews', async () => {
      const brief: StepBrief = {
        opener: surfaceNode({ seq: 1, cat: 'user', text: 'please refactor this' }),
        inputs: [
          surfaceNode({ seq: 21, cat: 'tool', tool: 'bash' }),
          surfaceNode({ seq: 22, cat: 'inject', form: 'snapshot', text: 'state v2' }),
          surfaceNode({ seq: 23, cat: 'user', text: 'extra note', imgs: 3 }),
          surfaceNode({ seq: 24, cat: 'inject', form: 'notice' }),
        ],
        response: surfaceNode({ seq: 25, cat: 'assistant', calls: ['bash', 'write'], text: 'done' }),
      }
      const m = await mount(h(RequestDetail, { request: req({}), brief, convOf: seq => (seq === 21 ? convOk : undefined) }))
      const rows = queryAll(m.container, '.lc-brief-row')
      assert.equal(rows.length, 3)
      assertTextIncludesAll(text(rows[0]), ['please refactor this', 'User'], 'the opener row carries the user text under its tag')
      const chips = queryAll(rows[1], '.lc-brief-chip')
      assert.equal(chips.length, 3, 'inputs capped at MAX_CHIPS')
      assert.ok(text(rows[1]).includes('+1'), 'overflow pill counts the hidden inputs')
      assertTextIncludesAll(text(chips[0]), ['bash', 'list files'], 'tool chip: name tag + call summary')
      assertTextIncludesAll(text(chips[1]), ['State Snapshot', 'Snapshot: state v2'])
      assert.ok(text(chips[2]).includes('Image ×3'), 'user chip counts attachments')
      assert.equal(rows[0].tagName, 'DIV')
      assert.ok(!chips[0].className.includes('lc-brief-chip-link'))
      const replyChip = query(rows[2], '.lc-brief-chip')
      assert.ok(replyChip.className.includes('lc-brief-chip-grow'))
      assertTextIncludesAll(text(replyChip), ['bash › write', 'done'], 'the reply chip carries the join and its text')
      assertElementCount(m.container, '.lc-brief-tip', 3)
      assert.equal(chips[0].getAttribute('title'), 'bash · list files')
      await m.unmount()
    })

    test('tool and reply chips display workspace-rooted path summaries relative to the workspace', async () => {
      const ws = 'C:\\Users\\Administrator\\dev\\dsh-context'
      const read: ConversationNodeLike = { kind: 'tool-result', seq: 21, call: { name: 'read', argsRaw: JSON.stringify({ file_path: `${ws}\\src\\a.ts` }) } }
      const write: ConversationNodeLike = { kind: 'assistant', seq: 25, blocks: [{ kind: 'tool-call', name: 'write', argsRaw: JSON.stringify({ file_path: `${ws}\\.tmp\\out.md` }) }] }
      const brief: StepBrief = { inputs: [surfaceNode({ seq: 21, cat: 'tool', tool: 'read' })], response: surfaceNode({ seq: 25, cat: 'assistant', calls: ['write'] }) }
      const m = await mount(h(RequestDetail, { request: req({}), brief, convOf: seq => (seq === 21 ? read : write), workspace: ws }))
      const rows = queryAll(m.container, '.lc-brief-row')
      assertTextIncludesAll(text(queryAll(rows[0], '.lc-brief-chip')[0]), ['read', 'src\\a.ts'])
      assertTextIncludesAll(text(query(rows[1], '.lc-brief-chip')), ['write', '.tmp\\out.md'])
      await m.unmount()
    })

    test('locate linkage: row clicks locate their node; chip clicks locate their own node only', async () => {
      const calls: { seq: number; isResponse: boolean }[] = []
      const onLocate = (n: SurfaceNode, isResponse: boolean): void => {
        calls.push({ seq: n.seq, isResponse })
      }
      const brief: StepBrief = {
        opener: surfaceNode({ seq: 1, cat: 'user', text: 'open' }),
        inputs: [surfaceNode({ seq: 21, cat: 'tool', tool: 'bash', err: true }), surfaceNode({ seq: 22, cat: 'inject', form: 'catalog', text: 'tools changed' })],
        response: surfaceNode({ seq: 25, cat: 'assistant', text: 'reply text' }),
      }
      const m = await mount(h(RequestDetail, { request: req({}), brief, onLocate, convOf: seq => (seq === 21 ? convOk : undefined) }))
      const rows = queryAll(m.container, '.lc-brief-row')
      assert.equal(rows[0].tagName, 'BUTTON', 'rows become buttons when locate is wired')
      assertElementCount(rows[1], '.lc-br-err-dot', 1)
      const chip = queryAll(rows[1], '.lc-brief-chip')[1]
      assert.ok(chip.className.includes('lc-brief-chip-link'))
      await click(chip)
      assert.deepEqual(calls, [{ seq: 22, isResponse: false }], 'stopPropagation keeps the row handler out')
      await click(rows[1])
      assert.deepEqual(calls[1], { seq: 21, isResponse: false })
      await click(rows[2])
      assert.deepEqual(calls[2], { seq: 25, isResponse: true })
      const replyChip = query(rows[2], '.lc-brief-chip')
      assert.ok((replyChip.getAttribute('title') ?? '').includes('Reveal in Context Browser'))
      await click(rows[0])
      assert.deepEqual(calls[3], { seq: 1, isResponse: false })
      await m.unmount()
    })

    test('chipParts cascade: tool/assistant/inject/user kinds and the skill-inject fallback', async () => {
      const inputs: SurfaceNode[] = [
        surfaceNode({ seq: 30, cat: 'skill', skill: 'code-review', tool: 'skill' }),
        surfaceNode({ seq: 31, cat: 'tool', tool: 'read' }),
        surfaceNode({ seq: 32, cat: 'tool' }),
        surfaceNode({ seq: 33, cat: 'assistant', calls: ['bash'], text: 'looking' }),
        surfaceNode({ seq: 34, cat: 'assistant', calls: ['write'] }),
        surfaceNode({ seq: 35, cat: 'assistant' }),
        surfaceNode({ seq: 36, cat: 'assistant', calls: [] }),
        surfaceNode({ seq: 37, cat: 'inject', form: 'relay', text: 'from agent' }),
        surfaceNode({ seq: 38, cat: 'inject', text: 'plain' }),
        surfaceNode({ seq: 39, cat: 'user', imgs: 1 }),
        surfaceNode({ seq: 40, cat: 'user', text: 'hi' }),
      ]
      const convs: Record<number, ConversationNodeLike> = {
        30: { kind: 'tool-result', seq: 30, call: { name: 'bash', argsRaw: '{"description":"load skill"}' } },
        34: { kind: 'assistant', seq: 34, blocks: [{ kind: 'tool-call', name: 'write', argsRaw: '{"file_path":"a.ts"}' }] },
        35: { kind: 'assistant', seq: 35, blocks: [{ kind: 'tool-call', name: 'read', argsRaw: '{}' }] },
        44: { kind: 'assistant', seq: 44, blocks: [{ kind: 'tool-call', name: 'write', argsRaw: '{"file_path":"a.ts"}' }] },
      }
      const render = async (list: SurfaceNode[]) => {
        const m = await mount(h(RequestDetail, { request: req({}), brief: { inputs: list }, convOf: seq => convs[seq] }))
        return m
      }
      const chipText = (m: Awaited<ReturnType<typeof render>>, i: number) => text(queryAll(m.container, '.lc-brief-chip')[i])

      const m1 = await render(inputs.slice(0, 3))
      assertTextIncludesAll(chipText(m1, 0), ['Skill · code-review', 'load skill'])
      assert.equal(chipText(m1, 1), 'read', 'tool name tag without a join leaves no text')
      assert.equal(chipText(m1, 2), 'Tool Result', 'untagged tool falls back to the placeholder text')
      await m1.unmount()

      const m2 = await render(inputs.slice(3, 6))
      assertTextIncludesAll(chipText(m2, 0), ['bash', 'looking'])
      assertTextIncludesAll(chipText(m2, 1), ['write', 'a.ts'], 'block summary through the join')
      assert.equal(chipText(m2, 2), 'read', 'breadcrumb from the join, no preview text')
      await m2.unmount()

      const m3 = await render(inputs.slice(6, 9))
      assert.equal(chipText(m3, 0), '(empty reply)')
      assertTextIncludesAll(chipText(m3, 1), ['Agent Relay', 'from agent'])
      assertTextIncludesAll(chipText(m3, 2), ['Context Injection', 'plain'])
      await m3.unmount()

      const m4 = await render(inputs.slice(9))
      assert.equal(chipText(m4, 0), 'Image', 'single image: no count suffix')
      assert.equal(chipText(m4, 1), 'hi')
      await m4.unmount()

      const m5 = await render([surfaceNode({ seq: 41, cat: 'skill', skill: 'ponytail' })])
      assert.equal(chipText(m5, 0), 'Skill · ponytail', 'a text-less skill row tags the name')
      await m5.unmount()
      const m6 = await render([surfaceNode({ seq: 42, cat: 'skill', skill: 'ponytail', text: 'notes inside' })])
      assertTextIncludesAll(chipText(m6, 0), ['Skill · ponytail', 'notes inside'])
      await m6.unmount()

      const m7 = await render([surfaceNode({ seq: 43, cat: 'mystery' as never, text: 'survivor' })])
      assert.equal(chipText(m7, 0), 'survivor', 'hostile cat renders its text plainly')
      await m7.unmount()
      const m8 = await render([surfaceNode({ seq: 44, cat: 'mystery' as never, calls: ['bash', 'read'] })])
      assert.equal(chipText(m8, 0), '', 'hostile cat with no text renders an inert chip')
      await m8.unmount()

      const m11 = await render([surfaceNode({ seq: 47, cat: 'skill', skill: 'grilling', tool: 'skill' })])
      assert.equal(chipText(m11, 0), 'Skill · grilling')
      await m11.unmount()
      const m11b = await render([surfaceNode({ seq: 471, cat: 'skill', form: 'catalog' }), surfaceNode({ seq: 472, cat: 'skill' })])
      assert.equal(chipText(m11b, 0), 'Catalog Update')
      assert.equal(chipText(m11b, 1), 'Context Injection')
      await m11b.unmount()
      const m12 = await render([surfaceNode({ seq: 48, cat: 'inject', form: 'notice' })])
      assert.equal(chipText(m12, 0), 'Notice')
      await m12.unmount()
    })

    test('the In row always renders: muted empty state when nothing entered, chips otherwise', async () => {
      const calls: { seq: number; isResponse: boolean }[] = []
      const onLocate = (n: SurfaceNode, isResponse: boolean): void => {
        calls.push({ seq: n.seq, isResponse })
      }
      const brief: StepBrief = { opener: surfaceNode({ seq: 1, cat: 'user' }), inputs: [] }
      const m = await mount(h(RequestDetail, { request: req({}), brief, onLocate }))
      const rows = queryAll(m.container, '.lc-brief-row')
      assert.equal(rows.length, 2, 'the opener row plus the ALWAYS-present In row')
      assertElementCount(rows[0], '.lc-brief-fact', 0, 'no fact tag on a plain user opener')
      assertElementCount(rows[0], '.lc-brief-text', 0, 'no text span without preview')
      assert.ok(text(rows[1]).includes('(nothing new)'), 'the empty In row carries the placeholder')
      assertElementCount(rows[1], '.lc-brief-chip', 0, 'empty state carries no chips')
      await click(rows[1])
      assert.deepEqual(calls, [], 'a row without a node stays inert even with locate wired')
      await m.unmount()

      const m2 = await mount(h(RequestDetail, { request: req({}), brief: { inputs: [surfaceNode({ seq: 5, cat: 'user', text: 'just input' })] } }))
      const rows2 = queryAll(m2.container, '.lc-brief-row')
      assert.equal(rows2.length, 1)
      assert.ok(text(rows2[0]).includes('In'), 'the single row is the inputs row')
      assertElementCount(m2.container, '.lc-brief-more', 0, 'no overflow pill at the cap')
      await m2.unmount()

      const m3 = await mount(h(RequestDetail, { request: req({}), brief: { opener: surfaceNode({ seq: 7, cat: 'user', text: 'see attached', imgs: 2 }), inputs: [] } }))
      assertElementText(m3.container, '.lc-brief-fact', 'Image ×2')
      assert.ok(textOfElement(m3.container, '.lc-brief-text').includes('see attached'))
      await m3.unmount()
    })
  })
})
