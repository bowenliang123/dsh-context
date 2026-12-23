// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { IconAgentPresetOutlineRegular, IconApiOutlineRegular, IconCompareSplitOutlineRegular, IconSparkleRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, test } from 'vitest'
import { makeStatsContext, type StatsEventKind } from '../../../src/client/components/statsContext'
import { DICT_EN } from '../../../src/client/i18n'
import { nameColorOf } from '../../../src/client/nameColor'
import type { SessionCostUsage } from '../../../src/shared/types'
import { assertElementAttribute, assertElementCount, assertElementText, assertElementTexts, assertTextIncludesAll, textsOfElements, click, flush, mount, query, queryAll, text } from '../helpers/kit'
import {
  chipsOf,
  COST,
  costCellsOf,
  costTipOf,
  FACE_FLASH,
  FACE_GLM,
  kit,
  NO_COUNTS,
  NO_FILES,
  OWN_READ,
  StatsContext,
  StatsContextZh,
  stubLane,
  SUB_READ,
  visibleChipsOf,
} from './statsContextHarness'

describe('StatsContext', () => {
  type StatsProps = Parameters<typeof StatsContext>[0]

  test('each lane folds its chip tail at the measured width and spells out every chip when wide', async () => {
    const lanes: { selector: string; props: Partial<StatsProps>; cases: (readonly [number, string[]])[] }[] = [
      {
        selector: '.lc-ledger-out-chips',
        props: {
          tools: [
            ['read', 8],
            ['bash', 3],
            ['grep', 2],
          ],
        },
        cases: [
          [260, ['read8', 'bash3', '+1 more']],
          [320, ['read8', 'bash3', 'grep2']],
          [900, ['read8', 'bash3', 'grep2']],
        ],
      },
      {
        selector: '.lc-ledger-in-body2',
        props: {
          commands: {
            runs: 9,
            top: [
              ['python3', 3],
              ['git', 2],
              ['grep', 2],
              ['node', 1],
              ['npm', 1],
            ],
          },
        },
        cases: [
          [260, ['python33', 'git2', '+3 more']],
          [900, ['python33', 'git2', 'grep2', 'node1', 'npm1']],
        ],
      },
    ]
    for (const lane of lanes) {
      for (const [rowWidth, expected] of lane.cases) {
        const restore = stubLane(100, 40, rowWidth)
        try {
          const m = await mount(h(StatsContext, { counts: NO_COUNTS, files: NO_FILES, tools: [], locale: 'en', ...lane.props }))
          await flush()
          assert.deepEqual(chipsOf(query(m.container, lane.selector)), expected)
          await m.unmount()
        } finally {
          restore()
        }
      }
    }
  })

  test('a changed tally re-fits the row to the same run', async () => {
    const restore = stubLane(100, 40, 260)
    try {
      const m = await mount(
        h(StatsContext, {
          counts: NO_COUNTS,
          files: NO_FILES,
          locale: 'en',
          tools: [
            ['read', 8],
            ['bash', 3],
            ['grep', 2],
          ],
        }),
      )
      await flush()
      assert.deepEqual(chipsOf(query(m.container, '.lc-ledger-out-chips')), ['read8', 'bash3', '+1 more'])
      await m.update(
        h(StatsContext, {
          counts: NO_COUNTS,
          files: NO_FILES,
          locale: 'en',
          tools: [
            ['read', 8],
            ['edit', 3],
            ['glob', 2],
          ],
        }),
      )
      assert.deepEqual(chipsOf(query(m.container, '.lc-ledger-out-chips')), ['read8', 'edit3', '+1 more'])
      await m.unmount()
    } finally {
      restore()
    }
  })

  test('the ledger paints the two lanes, the KPI row with its events tile, and the Team costs', async () => {
    const m = await mount(
      h(StatsContext, {
        counts: { turns: 3, steps: 4, injects: 3, compactions: 2, prunes: 1, skills: 2 },
        humanInputs: 7,
        answers: 3,
        toolCalls: 12,
        files: { reads: 9, writes: 2, searches: 4, images: 1 },
        tools: [
          ['read', 8],
          ['bash', 3],
          ['grep', 2],
          ['edit', 1],
          ['glob', 1],
        ],
        commands: { runs: 626, top: [['python3', 212]] },
        cost: COST,
        costRead: OWN_READ,
        locale: 'en',
      }),
    )
    await flush()
    assertElementTexts(m.container, '.lc-ledger-total', ['23', '12', '626', '1.0M/$0.30'])
    assert.deepEqual(chipsOf(query(m.container, '.lc-ledger-in-body2')), ['python3212'])
    assert.deepEqual(chipsOf(query(m.container, '.lc-ledger-in-chips')), ['User?7', 'Read9', 'Write2', 'Search4', 'Image1'])
    assert.deepEqual(chipsOf(query(m.container, '.lc-ledger-out-chips')), ['read8', 'bash3', 'grep2', 'edit1', 'glob1'])
    const inertCmdChip = query(m.container, '.lc-ledger-in-body2 .lc-ledger-chip')
    assert.equal(inertCmdChip.getAttribute('role'), null, 'the command chip stays inert without the relay')
    assert.equal(inertCmdChip.getAttribute('title'), 'python3', 'the name rides the native title')
    assertElementCount(m.container, '.lc-ledger-out-body2 > .lc-strip-cell', 2, 'Current Agent and Subagents each hold one cost row')
    assertElementCount(m.container, '.lc-ledger-out-body2 .lc-ledger-chip', 0, 'the cost rows replace the roster chips')
    const core = query(m.container, '.lc-core')
    assert.deepEqual(
      queryAll(core, '.lc-core-kv:not(.lc-core-kv-events)').map(el => (el.querySelector('b')?.textContent ?? '') + (el.querySelector('i')?.textContent ?? '')),
      ['3Turns', '4Steps', '2Skill Loads', '3Answers'],
    )
    assertElementCount(m.container, '.lc-core-kv-events .lc-kind', 3)
    assertElementCount(m.container, '.lc-core-kv-events .lc-kind.lc-ledger-chip-dim', 0)
    assert.deepEqual(costCellsOf(m.container), ['Fleet?1.0M/$0.30', 'Current Agent?1.0M/$0.30', 'Subagents × 0?—/—'])
    const subCell = queryAll(m.container, '.lc-ledger-out-body2 > .lc-strip-cell')[1]
    assertElementCount(subCell, '.lc-strip-pair b', 0, 'a zero-count subagent row renders its placeholder pair as plain text')
    assertElementCount(m.container, '.lc-ledger-team-count', 0, 'a zero count stays plain label text')
    assertElementText(m.container, '.lc-card-title .lc-stats-slogan', 'Open-sourcing Context, see the beauty of Harness.', 'the title row ends with the slogan')
    await m.unmount()
  })

  test('separates PTC program runs from actual tool totals and flags unrecoverable inner calls visibly', async () => {
    const clean = await mount(
      h(StatsContext, {
        counts: NO_COUNTS,
        files: NO_FILES,
        toolCalls: 98,
        ptcRuns: 32,
        ptcInnerCalls: 98,
        tools: [
          ['read', 51],
          ['grep', 36],
          ['glob', 9],
          ['fl_bash', 2],
        ],
        locale: 'en',
      }),
    )
    await flush()
    assertElementText(clean.container, '.lc-ledger-out-head .lc-ledger-total', '98')
    assertElementText(clean.container, '.lc-ledger-out-head .lc-ledger-note', '32 program runs, 98 inner tool calls')
    assertElementCount(clean.container, '.lc-ledger-note-warn', 0)
    assert.deepEqual(chipsOf(query(clean.container, '.lc-ledger-out-chips')), ['read51', 'grep36', 'glob9', 'fl_bash2'])
    await clean.unmount()

    const incompleteOnly = await mount(h(StatsContext, { counts: NO_COUNTS, files: NO_FILES, toolCalls: 32, ptcRuns: 0, ptcIncomplete: true, tools: [['run_code', 32]], locale: 'en' }))
    await flush()
    assertElementText(incompleteOnly.container, '.lc-ledger-out-head .lc-ledger-total', '32')
    assertElementText(incompleteOnly.container, '.lc-ledger-note-warn', 'Inner tool calls are not fully recorded in this log and cannot be fully reconstructed')
    assertElementCount(incompleteOnly.container, '.lc-ledger-note > span', 1)
    await incompleteOnly.unmount()

    const both = await mount(h(StatsContextZh, { counts: NO_COUNTS, files: NO_FILES, toolCalls: 10, ptcRuns: 2, ptcInnerCalls: 10, ptcIncomplete: true, tools: [['read', 10]], locale: 'zh' }))
    await flush()
    assertElementTexts(both.container, '.lc-ledger-note > span', ['2 次程序运行，内部 10 次工具调用', '内层工具派发记录不全，无法完整还原内层工具统计'])
    await both.unmount()

    const plain = await mount(h(StatsContext, { counts: NO_COUNTS, files: NO_FILES, toolCalls: 3, tools: [['read', 3]], locale: 'en' }))
    await flush()
    assertElementCount(plain.container, '.lc-ledger-note', 0)
    await plain.unmount()
  })

  test('absent counters and cost degrade to zeros and dimmed chips', async () => {
    const m = await mount(h(StatsContext, { counts: NO_COUNTS, files: NO_FILES, tools: [], locale: 'en' }))
    await flush()
    assertElementTexts(m.container, '.lc-ledger-total', ['0', '0', '0', '0/—'])
    assert.deepEqual(chipsOf(query(m.container, '.lc-ledger-in-chips')), ['User?0', 'Read0', 'Write0'], 'search/image chips only when they happened')
    assert.deepEqual(chipsOf(query(m.container, '.lc-ledger-out-chips')), ['+0 more'], 'an empty tool lane keeps the zero chip, so the lane still reads as a figure')
    assert.deepEqual(chipsOf(query(m.container, '.lc-ledger-in-body2')), [DICT_EN['stats.laneEmpty']], 'an empty command lane keeps its own empty chip')
    assertElementCount(m.container, '.lc-ledger-in-body2 .lc-ledger-chip-more', 0, 'no command overflow control appears without extra programs')
    assertElementCount(m.container, '.lc-ledger-in-chips .lc-ledger-chip-dim', 3, 'every zero chip dims')
    assert.deepEqual(costCellsOf(m.container), ['Fleet?0/—', 'Current Agent?0/—', 'Subagents × 0?—/—'])
    assertElementCount(m.container, '.lc-core-kv-events .lc-kind.lc-ledger-chip-dim', 3, 'the zero event kinds dim too')
    await m.unmount()

    const tallied = await mount(
      h(StatsContext, {
        counts: NO_COUNTS,
        files: NO_FILES,
        tools: [
          ['read', 8],
          ['bash', 3],
        ],
        locale: 'en',
      }),
    )
    await flush()
    assert.deepEqual(textsOfElements(tallied.container, '.lc-ledger-total')[1], '11')
    assert.deepEqual(chipsOf(query(tallied.container, '.lc-ledger-out-chips')), ['read8', 'bash3'], 'two tools chip out, with no zero chip after them')
    await tallied.unmount()
  })

  test('the cost bubble lists the host price faces with their billed rates', async () => {
    const m = await mount(h(StatsContext, { counts: NO_COUNTS, files: NO_FILES, tools: [], cost: COST, costRead: OWN_READ, locale: 'en' }))
    await flush()
    const tips = textsOfElements(m.container, '.lc-stat-tip')
    assert.equal(tips.length, 4, 'the user chip plus the three team-cost tips')
    assert.ok(tips.includes(DICT_EN['stats.userTip']), 'the user chip tip explains its tally')
    const costTip = costTipOf(m.container, 'team')
    for (const part of [
      'every descendant subagent session',
      'billed total',
      'Per-1M-token rates:',
      'Priced as listed on models.dev for deepseek · deepseek-v4-flash.',
      'Cache input $0.00',
      'Uncached input $0.15',
      'Cache write $0.15',
      'Output $0.60',
      'peak windows',
      'off-peak rates',
      'twice the listed rate',
    ])
      assert.ok(costTip.includes(part), `the team tip carries: ${part}`)
    assert.ok(!costTip.includes('|'), 'no peak|off pairs — the footnotes carry the scheme')
    const ownTip = costTipOf(m.container, 'own')
    assertTextIncludesAll(
      ownTip,
      ['current agent session alone', 'Per-1M-token rates:', 'for deepseek · deepseek-v4-flash.'],
      'the own tip scopes the figure to the session itself and carries its billed rate',
    )
    const links = queryAll(m.container, 'a.lc-strip-link')
    assert.equal(links.length, 1, 'the family figure is the only link')
    assert.equal(links[0].getAttribute('href'), 'https://models.dev/providers/deepseek/')
    assert.equal(links[0].getAttribute('target'), '_blank')
    assert.ok(links[0].textContent.includes('$0.30'), 'the link keeps the pair body')
    await m.unmount()

    const split: SessionCostUsage = {
      'deepseek-official': { 'deepseek-v4-flash': { peak: { uncached: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 0 }, off: { uncached: 2_000_000, cacheRead: 0, cacheWrite: 0, output: 0 } } },
    }
    const splitMount = await mount(h(StatsContext, { counts: NO_COUNTS, files: NO_FILES, tools: [], cost: split, costRead: { usd: 0.6, ready: true, faces: [FACE_FLASH] }, locale: 'en' }))
    await flush()
    assert.deepEqual(costCellsOf(splitMount.container)[0], 'Fleet?3.0M/$0.60')
    const splitTip = costTipOf(splitMount.container, 'team')
    assertTextIncludesAll(splitTip, ['Cache input $0.00', 'Uncached input $0.15', 'peak windows'], 'the table lists each host rate once, with the peak-window footnote explaining the split')
    assert.ok(!splitTip.includes('|'))
    await splitMount.unmount()
  })

  test('a non-DeepSeek session never sees DeepSeek-specific notes', async () => {
    const m = await mount(
      h(StatsContext, {
        counts: NO_COUNTS,
        files: NO_FILES,
        tools: [],
        cost: { 'zai-coding-cn': { 'glm-5.3-flash': { peak: { uncached: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 0 } } } },
        costRead: { usd: 0.15, ready: true, faces: [FACE_GLM] },
        locale: 'en',
      }),
    )
    await flush()
    const costTip = costTipOf(m.container, 'team')
    assertTextIncludesAll(costTip, ['Priced as listed on models.dev for zhipuai · glm-5.3-flash.', 'Uncached input $0.07'], 'the tip names its own registry face and rate')
    assert.ok(!costTip.includes('DeepSeek') && !costTip.includes('Cache write'), 'the DeepSeek scheme note and the cache-write row stay out of other providers’ bubbles')
    await m.unmount()
  })

  test('a multi-provider scope keeps the family figure unlinked and names each resolved registry face', async () => {
    const two: SessionCostUsage = {
      'deepseek-official': { 'deepseek-v4-flash': { peak: { uncached: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 0 } } },
      'zai-coding-cn': { 'glm-5.3-flash': { peak: { uncached: 2_000_000, cacheRead: 0, cacheWrite: 0, output: 0 } } },
    }
    const m = await mount(h(StatsContext, { counts: NO_COUNTS, files: NO_FILES, tools: [], cost: two, costRead: { usd: 0.45, ready: true, faces: [FACE_FLASH, FACE_GLM] }, locale: 'en' }))
    await flush()
    assertElementCount(m.container, 'a.lc-strip-link', 0, 'two providers name their faces in the tooltip instead')
    const costTip = costTipOf(m.container, 'team')
    assertTextIncludesAll(costTip, ['for deepseek · deepseek-v4-flash.', 'for zhipuai · glm-5.3-flash.'], 'both provider faces are named in the family tooltip')
    assert.deepEqual(costCellsOf(m.container)[0], 'Fleet?3.0M/$0.45')
    await m.unmount()
  })

  test('the zh locale localizes the card and prices the cost in CNY at 1 CNY = 0.15 USD', async () => {
    const m = await mount(
      h(StatsContextZh, {
        counts: { turns: 1, steps: 1, injects: 0, compactions: 1, prunes: 0, skills: 5 },
        answers: 4,
        files: { reads: 2, writes: 1, searches: 0, images: 0 },
        tools: [['read', 2]],
        cost: COST,
        costRead: OWN_READ,
        locale: 'zh',
      }),
    )
    await flush()
    assert.ok(text(m.container).includes('上下文统计'))
    assertElementText(m.container, '.lc-card-title .lc-stats-slogan', '以Context开源，洞察Harness之美。')
    assertElementTexts(m.container, '.lc-ledger-label', ['输入输出', '工具调用', '命令执行', '编队'])
    assertElementTexts(m.container, '.lc-ledger-total', ['3', '2', '0', '1.0M/¥2.00'])
    assert.deepEqual(chipsOf(query(m.container, '.lc-ledger-in-chips')), ['用户?0', '读取2', '写入1'])
    assert.deepEqual(chipsOf(query(m.container, '.lc-ledger-out-chips')), ['read2'])
    const core = query(m.container, '.lc-core')
    assert.deepEqual(
      queryAll(core, '.lc-core-kv:not(.lc-core-kv-events)').map(el => (el.querySelector('b')?.textContent ?? '') + (el.querySelector('i')?.textContent ?? '')),
      ['1轮次', '1步数', '5技能加载', '4模型回复'],
    )
    const costTip = costTipOf(m.container, 'team')
    for (const part of [
      '含当前智能体及所有层级的子智能体',
      '每百万 Token 价格',
      '挂牌价为谷时价',
      '2 倍计费',
      '按 deepseek · deepseek-v4-flash 在 models.dev 的刊登价格如上。',
      '人民币按 1 元 = 0.15 美元换算。',
      '缓存输入 ¥0.02',
      '未缓存输入 ¥1.00',
      '缓存写入 ¥1.00',
      '输出 ¥4.00',
    ])
      assert.ok(costTip.includes(part), `the zh team tip carries: ${part}`)
    await m.unmount()
  })

  test('each stats section label uses its approved native icon', async () => {
    const m = await mount(h(StatsContext, { counts: NO_COUNTS, files: NO_FILES, tools: [], cost: COST, costRead: OWN_READ, locale: 'en', onTeamClick: () => {} }))
    await flush()
    const expected = [IconCompareSplitOutlineRegular, IconSparkleRegular, IconApiOutlineRegular, IconAgentPresetOutlineRegular].map(Icon => {
      const markup = renderToStaticMarkup(h(Icon, { size: 12, className: 'lc-pi-labelicon' }))
      return markup.slice(markup.indexOf('>') + 1, markup.lastIndexOf('</svg>'))
    })
    const icons = queryAll<SVGElement>(m.container, '.lc-ledger-head .lc-ledger-label svg')
    assert.deepEqual(
      icons.map(icon => icon.innerHTML),
      expected,
    )
    assert.ok(icons.every(icon => icon.getAttribute('aria-hidden') === 'true'))
    await m.unmount()
  })

  test('the lower lanes show commands, family costs, and jump command and tool chips', async () => {
    const SUB: SessionCostUsage = { 'zai-coding-cn': { 'glm-5.3-flash': { peak: { uncached: 2_000_000, cacheRead: 0, cacheWrite: 0, output: 0 } } } }
    const picks: string[] = []
    const toolPicks: string[] = []
    const programs = [
      ['python3', 212],
      ['git', 88],
      ['grep', 40],
      ['node', 20],
      ['npm', 10],
    ] as const
    const Stats = makeStatsContext(kit, () => ({ usage: SUB, count: 5, costRead: SUB_READ }))
    const m = await mount(
      h(Stats, {
        counts: NO_COUNTS,
        files: NO_FILES,
        tools: [['read', 8]],
        commands: { runs: 626, top: programs },
        cost: COST,
        costRead: OWN_READ,
        locale: 'en',
        onToolPick: tool => {
          toolPicks.push(tool)
        },
        onCommandPick: program => {
          picks.push(program)
        },
      }),
    )
    await flush()
    assertElementTexts(m.container, '.lc-ledger-total', ['0', '8', '626', '3.0M/$0.45'])
    assert.deepEqual(
      chipsOf(query(m.container, '.lc-ledger-in-body2')),
      programs.map(([name, n]) => name + String(n)),
      'every program fits the unmeasured row',
    )
    assertElementCount(m.container, '.lc-ledger-out-body2 .lc-ledger-chip', 0, 'no roster chips remain below Team')
    assert.deepEqual(costCellsOf(m.container), ['Fleet?3.0M/$0.45', 'Current Agent?1.0M/$0.30', 'Subagents × 5?2.0M/$0.15'])
    const subCell = queryAll(m.container, '.lc-ledger-out-body2 > .lc-strip-cell')[1]
    assertElementTexts(subCell, '.lc-strip-pair b', ['2.0M', '$0.15'], 'a counted subagent row bolds both figures')
    assertElementText(m.container, '.lc-ledger-team-count', '× 5', 'a positive count bolds as its own figure')
    const cmdChips = visibleChipsOf(query(m.container, '.lc-ledger-in-body2'))
    assert.equal(cmdChips[0].getAttribute('title'), DICT_EN['stats.commandJump'])
    assert.deepEqual(
      cmdChips.map(el => [el.querySelector('.lc-ledger-chip-label')?.textContent, el.querySelector('i')?.style.background]),
      programs.map(([name]) => [name, nameColorOf(name)]),
      'programs keep the shared name-hash color',
    )
    await click(cmdChips[2])
    cmdChips[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    assert.deepEqual(picks, ['grep', 'git'])
    const toolChips = queryAll(m.container, '.lc-ledger-out-chips .lc-ledger-chip')
    assert.equal(toolChips[0].getAttribute('title'), DICT_EN['stats.toolJump'])
    await click(toolChips[0])
    toolChips[0].dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    toolChips[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }))
    assert.deepEqual(toolPicks, ['read', 'read'])
    await m.unmount()
  })

  test('a ready read without a usd figure dashes the cost without claiming an outage; a non-ready read notes the outage', async () => {
    const ready = await mount(h(StatsContext, { counts: NO_COUNTS, files: NO_FILES, tools: [], cost: COST, costRead: { usd: null, ready: true }, locale: 'en' }))
    await flush()
    assert.deepEqual(costCellsOf(ready.container)[0], 'Fleet?1.0M/—')
    assert.ok(!text(ready.container).includes('unavailable'), 'a usd-less ready read is not an outage')
    await ready.unmount()

    const failed = await mount(h(StatsContext, { counts: NO_COUNTS, files: NO_FILES, tools: [], cost: COST, costRead: { usd: null, ready: false }, locale: 'en' }))
    await flush()
    assert.deepEqual(costCellsOf(failed.container)[0], 'Fleet?1.0M/—')
    const costTip = costTipOf(failed.container, 'team')
    assert.ok(costTip.includes('unavailable'))
    assert.ok(!costTip.includes('Per-1M-token rates'))
    await failed.unmount()
  })

  test('an unpriced model names the miss; an inferred family price says it is a reference estimate', async () => {
    const unpriced = await mount(
      h(StatsContext, {
        counts: NO_COUNTS,
        files: NO_FILES,
        tools: [],
        cost: { 'future-provider': { 'mystery-model': { peak: { uncached: 1, cacheRead: 0, cacheWrite: 0, output: 0 } } } },
        costRead: { usd: null, ready: true, misses: [{ provider: 'future-provider', model: 'mystery-model', reason: 'model-unknown' }] },
        locale: 'en',
      }),
    )
    await flush()
    assert.ok(costCellsOf(unpriced.container)[0].startsWith('Fleet?1/—'))
    assert.ok(costTipOf(unpriced.container, 'team').includes('Not priced: future-provider / mystery-model'))
    assert.ok(!costTipOf(unpriced.container, 'team').includes('unavailable'), 'a ready catalog with one unknown model is not an outage')
    await unpriced.unmount()

    const inferred = await mount(
      h(StatsContext, {
        counts: NO_COUNTS,
        files: NO_FILES,
        tools: [],
        cost: { 'future-provider': { 'deepseek-v4-flash': { peak: { uncached: 1, cacheRead: 0, cacheWrite: 0, output: 0 } } } },
        costRead: { usd: 0.0000015, ready: true, faces: [{ ...FACE_FLASH, priceProvider: 'deepseek', priceModel: 'deepseek-flash', via: 'deepseek-family', confidence: 'low', deepseekPeak: true }] },
        locale: 'en',
      }),
    )
    await flush()
    assert.ok(costCellsOf(inferred.container)[0].startsWith('Fleet?1/$'))
    const inferredTip = costTipOf(inferred.container, 'team')
    assert.ok(inferredTip.includes('reference estimate'))
    assert.ok(inferredTip.includes('peak windows'))
    assert.ok(inferredTip.includes('Priced as listed on models.dev for deepseek · deepseek-flash.'))
    await inferred.unmount()
  })

  test('an ambiguous host face names the disagreement instead of an outage', async () => {
    const m = await mount(
      h(StatsContext, {
        counts: NO_COUNTS,
        files: NO_FILES,
        tools: [],
        cost: { gateway: { x: { peak: { uncached: 1, cacheRead: 0, cacheWrite: 0, output: 0 } } } },
        costRead: { usd: null, ready: true, misses: [{ provider: 'gateway', model: 'x', reason: 'ambiguous', candidates: 2 }] },
        locale: 'en',
      }),
    )
    await flush()
    const costTip = costTipOf(m.container, 'team')
    assert.ok(costTip.includes('has 2 models.dev entries with different rates'))
    assert.ok(!costTip.includes('unavailable'), 'an ambiguous catalog face is not an outage')
    await m.unmount()
  })

  test('a hostile cost branch is skipped by the tooltip rows, not fatal', async () => {
    const hostile = {
      junk: 5,
      'zai-coding-cn': { 'glm-5.3-flash': { peak: { uncached: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 0 }, off: { uncached: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 0 } } },
    } as unknown as SessionCostUsage
    const m = await mount(h(StatsContext, { counts: NO_COUNTS, files: NO_FILES, tools: [], cost: hostile, costRead: { usd: 0.15, ready: true, faces: [FACE_GLM] }, locale: 'en' }))
    await flush()
    const costTip = costTipOf(m.container, 'team')
    assert.ok(costTip.includes('glm-5.3-flash'))
    assert.ok(!costTip.includes('junk') && !costTip.includes('|'), 'the hostile branch leaves no junk or peak|off pairs')
    assert.deepEqual(costCellsOf(m.container)[0], 'Fleet?2.0M/$0.15')
    await m.unmount()
  })

  test('the Fleet section hands its jump to the caller; the price link stays out of it', async () => {
    let opened = 0
    const m = await mount(
      h(StatsContext, {
        counts: NO_COUNTS,
        files: NO_FILES,
        tools: [],
        cost: COST,
        costRead: OWN_READ,
        locale: 'en',
        onTeamClick: () => {
          opened += 1
        },
      }),
    )
    await flush()
    const head = query(m.container, '.lc-ledger-team-head')
    assert.equal(head.getAttribute('role'), null, 'the header is not a button wrapping the provider link')
    const open = query(m.container, 'button.lc-ledger-team-open')
    await click(open)
    assert.equal(opened, 1)
    await click(head)
    assert.equal(opened, 2, 'the header body opens the view too')
    await click(query(m.container, 'a.lc-strip-link'))
    assert.equal(opened, 2, 'the provider link keeps its own activation')
    await click(open)
    assert.equal(opened, 3)
    const rows = queryAll(m.container, '.lc-ledger-out-body2 > .lc-strip-cell')
    assert.deepEqual(
      rows.map(el => el.tagName),
      ['BUTTON', 'BUTTON'],
      'each split row is a Fleet jump',
    )
    await click(rows[0])
    assert.equal(opened, 4)
    await click(rows[1])
    assert.equal(opened, 5)
    await m.unmount()
  })

  test('without the relay the Fleet section, hinge figures, and chips stay inert', async () => {
    const m = await mount(h(StatsContext, { counts: NO_COUNTS, answers: 1, humanInputs: 1, files: NO_FILES, tools: [], cost: COST, locale: 'en' }))
    await flush()
    const cost = query(m.container, '.lc-ledger-team-head')
    assert.equal(cost.getAttribute('role'), null)
    assert.equal(cost.getAttribute('tabindex'), null)
    assertElementCount(m.container, '.lc-ledger-team-open', 0, 'no dead button without the view relay')
    assertElementCount(m.container, '.lc-ledger-out-body2 button', 0, 'the split rows stay figures too')
    await click(cost)
    const commands = query(m.container, '.lc-ledger-in-head2')
    assert.equal(commands.getAttribute('role'), null)
    assert.equal(commands.getAttribute('tabindex'), null)
    assert.equal(commands.getAttribute('title'), null)
    assert.ok(!commands.className.includes('lc-ledger-cost-row-btn'), 'no hover link without the relay')
    const cells = queryAll(m.container, '.lc-core-kv')
    assert.ok(cells.every(c => c.getAttribute('role') === null && !c.className.includes('lc-core-kv-btn')))
    const events = queryAll(m.container, '.lc-core-kv-event')
    assert.ok(events.every(e => e.getAttribute('role') === null && !e.className.includes('lc-core-kv-event-btn')))
    const tile = query(m.container, '.lc-core-kv-events')
    assert.ok(!tile.className.includes('lc-core-kv-events-btn'), 'no hover affordance without the relay')
    assert.equal(tile.getAttribute('role'), null)
    assertElementAttribute(tile, 'i', 'role', null, 'the label carries no dead wire')
    const chips = queryAll(m.container, '.lc-ledger-chip')
    assert.ok(chips.every(c => c.getAttribute('role') === null && !c.className.includes('lc-ledger-chip-btn')))
    await m.unmount()
  })

  test('the events tile reveals the card as a whole, and each kind narrows it on click and keyboard', async () => {
    const opened: (StatsEventKind | null)[] = []
    const m = await mount(
      h(StatsContext, {
        counts: { turns: 1, steps: 2, injects: 3, compactions: 2, prunes: 1, skills: 0 },
        files: NO_FILES,
        tools: [],
        locale: 'en',
        onEventsClick: kind => {
          opened.push(kind)
        },
      }),
    )
    await flush()
    const tile = query(m.container, '.lc-core-kv-events')
    assert.ok(tile.className.includes('lc-core-kv-events-btn'), 'the tile body reads as one jump')
    assert.equal(tile.getAttribute('role'), null, 'the tile keeps the pills’ semantics; the label carries the wire')
    const label = query(tile, '.lc-core-kv-events-open')
    assert.equal(label.getAttribute('role'), 'button')
    assert.equal(label.getAttribute('title'), DICT_EN['stats.eventsJump'])
    await click(tile)
    assert.deepEqual(opened, [null], 'the tile body reveals the card without narrowing its lens')
    await click(label)
    assert.deepEqual(opened, [null, null], 'the label fires once, not through the tile too')
    label.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    assert.deepEqual(opened, [null, null, null])

    const entries = queryAll(m.container, '.lc-core-kv-event-btn')
    assertElementCount(m.container, '.lc-core-kv-sep', 2, 'the slash separators hold the three kinds apart')
    assert.deepEqual(
      entries.map(el => el.getAttribute('data-kind')),
      ['inject', 'compaction', 'prune'],
    )
    assert.equal(entries[0].getAttribute('title'), DICT_EN['stats.eventsKindJump'].replace('{kind}', 'Inject'))
    await click(entries[0])
    assert.deepEqual(opened, [null, null, null, 'inject'], 'a pill jump stays single')
    entries[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    assert.deepEqual(opened, [null, null, null, 'inject', 'prune'])
    entries[1].dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    assert.deepEqual(opened, [null, null, null, 'inject', 'prune', 'compaction'])
    entries[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }))
    assert.deepEqual(opened, [null, null, null, 'inject', 'prune', 'compaction'])
    await m.unmount()
  })

  test('the hinge figures fire their jump on click and keyboard', async () => {
    const calls: string[] = []
    const m = await mount(
      h(StatsContext, {
        counts: NO_COUNTS,
        answers: 1,
        files: NO_FILES,
        tools: [],
        locale: 'en',
        onJump: j => {
          calls.push(j)
        },
      }),
    )
    await flush()
    const cells = queryAll(m.container, '.lc-core-kv-btn')
    assert.equal(cells.length, 4)
    assert.equal(cells[0].getAttribute('role'), 'button')
    assert.equal(cells[0].getAttribute('title'), DICT_EN['stats.sessionJump'])
    assert.equal(cells[1].getAttribute('title'), DICT_EN['stats.sessionJump'])
    await click(cells[0])
    assert.deepEqual(calls, ['turns'])
    await click(cells[1])
    assert.deepEqual(calls, ['turns', 'steps'])
    assert.equal(cells[2].getAttribute('title'), DICT_EN['stats.skillsJump'])
    await click(cells[2])
    assert.deepEqual(calls, ['turns', 'steps', 'skills'])
    cells[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    assert.deepEqual(calls, ['turns', 'steps', 'skills', 'answers'])
    cells[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }))
    assert.deepEqual(calls, ['turns', 'steps', 'skills', 'answers'])
    await m.unmount()
  })

  test('the I/O chips fire their jumps on click and keyboard, and the band wedges pick the same jump', async () => {
    const calls: string[] = []
    const m = await mount(
      h(StatsContext, {
        counts: NO_COUNTS,
        humanInputs: 2,
        files: { reads: 18, writes: 13, searches: 4, images: 9 },
        tools: [],
        locale: 'en',
        onJump: j => {
          calls.push(j)
        },
      }),
    )
    await flush()
    const chips = queryAll(m.container, '.lc-ledger-in-chips .lc-ledger-chip')
    assert.deepEqual(
      chips.map(el => el.getAttribute('title')),
      [null, DICT_EN['stats.filesJump'], DICT_EN['stats.filesJump'], DICT_EN['stats.filesJump'], DICT_EN['stats.filesJump']],
    )
    assert.ok(text(chips[0]).includes(DICT_EN['stats.userTip']), 'the metric bubble stays')
    assert.ok(
      chips.every(el => el.getAttribute('role') === 'button'),
      'every chip jumps',
    )
    await click(chips[0])
    await click(chips[1])
    assert.deepEqual(calls, ['inputs', 'read'])
    chips[3].dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    assert.deepEqual(calls, ['inputs', 'read', 'search'])
    chips[4].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    assert.deepEqual(calls, ['inputs', 'read', 'search', 'image'])
    chips[4].dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }))
    assert.deepEqual(calls, ['inputs', 'read', 'search', 'image'])
    await m.unmount()
  })
})
