#!/usr/bin/env bun
import {execFileSync} from 'node:child_process'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import type {Context} from '@deepseek-ai/cordis'
import {reserveGeometry} from '../src/client/reserve'
import {createReserveSource} from '../src/host/reservePolicy'
import {BASELINES} from '../tests/baselines'

interface CompactConfigModule {
  resolveConfig: (config?: Record<string, unknown>) => Record<string, unknown>
  resolveTargetPolicy: (config: Record<string, unknown>, target: {provider: string; model: string}) => Record<string, unknown>
  resolveCompactSpec: (policy: Record<string, unknown>, contextWindow: number, reservedCompletionTokens: number) => {thresholdTokens: number}
}

const DSH_REPO = process.env.DSH_REPO || join(homedir(), 'dev', 'deepseek-harness')
const extraTags = process.argv.slice(2)
const targetsToRun = extraTags.length > 0 ? extraTags.map(tag => ({tag, version: tag.replace(/^dsh-v/, '')})) : BASELINES.map(b => ({tag: b.tag, version: b.version}))

let seed = 987654321
function rnd(): number {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return seed
}

const windows = [...new Set([32_768, 32_769, 40_000, 65_536, 65_537, 68_000, 100_000, 128_000, 200_000, 327_680, 500_000, 1_048_576, ...Array.from({length: 500}, () => 20_000 + (rnd() % 1_980_001))])]
const outputs: (number | undefined)[] = [undefined, 0, 4_096, 8_192, 16_384, 32_768, 65_536, 256_000, 500_000, 8192.5]
const routes = [
  {provider: 'p1', model: 'm1'},
  {provider: 'p1', model: 'm2'},
  {provider: 'p1', model: 'm3'},
  {provider: 'p1', model: 'm4'},
  {provider: 'deepseek', model: 'deepseek-chat'},
]

const now = new Date()
const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`
const tmpRoot = fileURLToPath(new URL('../.tmp/', import.meta.url))
mkdirSync(tmpRoot, {recursive: true})
const dir = mkdtempSync(join(tmpRoot, `${stamp}-diff-reserve-`))
let cleaned = false
const cleanup = (): void => {
  if (cleaned) return
  cleaned = true
  rmSync(dir, {recursive: true, force: true})
}
process.on('exit', cleanup)
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    cleanup()
    process.exit(1)
  })
}
let allTotal = 0
let allMismatch = 0
try {
  for (const {tag, version} of targetsToRun) {
    const tagDir = join(dir, tag)
    mkdirSync(tagDir, {recursive: true})
    writeFileSync(join(tagDir, 'deep-freeze.ts'), 'export const deepFreeze = (value: unknown): unknown => value\n')
    const cfgSrc = execFileSync('git', ['-C', DSH_REPO, 'show', `${tag}:packages/compaction/compaction-basic/src/config.ts`], {encoding: 'utf8'}).replace(
      "from '@deepseek-ai/dsh-util-values'",
      "from './deep-freeze.ts'",
    )
    writeFileSync(join(tagDir, 'config.ts'), cfgSrc)
    try {
      writeFileSync(
        join(tagDir, 'output-cap.ts'),
        execFileSync('git', ['-C', DSH_REPO, 'show', `${tag}:packages/compaction/compaction-basic/src/output-cap.ts`], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}),
      )
    } catch {
      writeFileSync(join(tagDir, 'output-cap.ts'), 'export {}\n')
    }
    const mod = (await import(pathToFileURL(join(tagDir, 'config.ts')).href)) as CompactConfigModule
    const defaults = mod.resolveConfig({})
    const hasMinSummary = Object.hasOwn(defaults, 'minSummaryTokens')
    const hasRetainTail = Object.hasOwn(defaults, 'retainTail')

    const rawConfigs: Record<string, unknown>[] = [
      {},
      {thresholdRatio: 0.75, headroomTokens: 40_000},
      {thresholdRatio: 0.95, headroomTokens: 1_000, minSummaryTokens: 8_000},
      {thresholdRatio: 0.95, headroomTokens: 1_000, minSummaryTokens: 800, maxTokens: 40_000},
      {headroomTokens: 40_000},
      {maxTokens: 30_000},
      {thresholdRatio: 0.5, headroomTokens: 60_000},
      {summarizationProvider: 'p', summarizationModel: 'm'},
      {modelPolicies: [{provider: 'p1', model: 'm1', thresholdRatio: 0.7, headroomTokens: 1_000, minSummaryTokens: 2_000, maxTokens: 4_096}]},
      {modelPolicies: [{provider: 'p1', model: 'm2', thresholdRatio: 0.95, headroomTokens: 1_000, minSummaryTokens: 20_000, maxTokens: 21_000}]},
      {modelPolicies: [{provider: 'p1', model: 'm4', retainTokens: 5_000}]},
      {retainRatio: 0.05},
      {retainTokens: 5_000, modelPolicies: [{provider: 'p1', model: 'm1', retainRatio: 0.02}]},
      {retainRatio: 0.02, modelPolicies: [{provider: 'p1', model: 'm1', retainTokens: 3_000}]},
      {retainTokens: 5_000, modelPolicies: [{provider: 'p1', model: 'm2', retainRatio: 0.5}]},
      {auto: false},
      {auto: false, thresholdRatio: 0.85, headroomTokens: 20_000},
    ]
    const configs = rawConfigs.map(c => {
      const copy: Record<string, unknown> = {...c}
      if (!hasMinSummary) {
        delete copy.minSummaryTokens
        if (Array.isArray(copy.modelPolicies)) {
          copy.modelPolicies = copy.modelPolicies.map(m => {
            const mm = {...(m as Record<string, unknown>)}
            delete mm.minSummaryTokens
            return mm
          })
        }
      }
      return copy
    })
    if (hasRetainTail) {
      configs.push(
        {retainTail: true},
        {retainTail: true, headroomTokens: 60_000},
        {retainTail: true, retainRatio: 0.05},
        {retainTail: true, retainTokens: 5_000},
        {retainTail: true, modelPolicies: [{provider: 'p1', model: 'm3', retainTail: true, retainTokens: 3_000}]},
      )
    }

    let total = 0
    let mismatches = 0
    const samples: string[] = []
    for (const c of configs) {
      let cfg: Record<string, unknown>
      try {
        cfg = mod.resolveConfig(c)
      } catch {
        continue
      }
      const hostSource = createReserveSource({get: (name: string) => (name === 'compaction' ? {compactIfNeeded: () => {}, config: cfg} : undefined)} as unknown as Context, () => version)
      for (const t of routes) {
        const op = mod.resolveTargetPolicy(cfg, t)
        for (const w of windows) {
          for (const o of outputs) {
            total++
            const reserved = o !== undefined && o > 0 ? o : 0
            let officialThreshold: number | null = null
            if (cfg.auto !== false) {
              try {
                officialThreshold = mod.resolveCompactSpec(op, w, reserved).thresholdTokens
              } catch {
                officialThreshold = null
              }
            }
            const got = reserveGeometry(w, o, hostSource.read(t.provider, t.model))
            const bad = (officialThreshold === null) !== (got === undefined) || (officialThreshold !== null && got !== undefined && got.threshold !== officialThreshold)
            if (bad) {
              mismatches++
              if (samples.length < 5)
                samples.push(
                  `config=${JSON.stringify(c)} target=${t.provider}/${t.model} W=${w} O=${String(o)} official=${String(officialThreshold)} plugin=${got ? String(got.threshold) : 'undefined'}`,
                )
            }
          }
        }
      }
    }
    allTotal += total
    allMismatch += mismatches
    if (total === 0) throw new Error(`${tag}: 0 tuples evaluated`)
    console.log(`${tag} (${version}) total=${total} mismatch=${mismatches}${samples.length > 0 ? ` samples=${JSON.stringify(samples)}` : ''}`)
  }
} finally {
  cleanup()
}
console.log(`TOTAL=${allTotal} MISMATCH=${allMismatch}`)
process.exit(allMismatch === 0 ? 0 : 1)
