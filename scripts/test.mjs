import {spawn} from 'node:child_process'
import {existsSync, mkdirSync, readFileSync, rmSync} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {supervise} from './proc.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const extraArgs = process.argv.slice(2)

function readThresholds(configPath) {
  const block = readFileSync(configPath, 'utf8').match(/coverageThreshold\s*=\s*\{([^}]*)\}/)?.[1] ?? ''
  const ratio = key => {
    const raw = block.match(new RegExp(`${key}\\s*=\\s*([\\d.]+)`))?.[1]
    if (raw === undefined) return 0
    const value = Number(raw)
    return value <= 1 ? value : value / 100
  }
  return {lines: ratio('lines'), functions: ratio('functions')}
}

function resolveCoverageDir(args) {
  let dir = 'coverage'
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--coverage-dir' && args[i + 1]) dir = args[i + 1]
    else if (args[i].startsWith('--coverage-dir=')) dir = args[i].slice('--coverage-dir='.length)
  }
  return path.resolve(root, dir)
}

function parseLcov(text) {
  const files = []
  let current = null
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('SF:')) {
      current = {file: line.slice(3).replaceAll('\\', '/'), lf: 0, lh: 0, fnf: 0, fnh: 0, uncovered: []}
    } else if (current) {
      if (line.startsWith('LF:')) current.lf = Number(line.slice(3))
      else if (line.startsWith('LH:')) current.lh = Number(line.slice(3))
      else if (line.startsWith('FNF:')) current.fnf = Number(line.slice(4))
      else if (line.startsWith('FNH:')) current.fnh = Number(line.slice(4))
      else if (line.startsWith('DA:')) {
        const [lineNo, hits] = line.slice(3).split(',')
        if (Number(hits) === 0) current.uncovered.push(Number(lineNo))
      } else if (line === 'end_of_record') {
        files.push(current)
        current = null
      }
    }
  }
  return files
}

function formatRanges(numbers) {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b)
  const parts = []
  let start = null
  let prev = null
  const flush = () => {
    if (start !== null) parts.push(start === prev ? `${start}` : `${start}-${prev}`)
  }
  for (const n of sorted) {
    if (start === null || n > prev + 1) {
      flush()
      start = n
    }
    prev = n
  }
  flush()
  return parts.join(',')
}

function reportCoverage(thresholds, lcovFile) {
  if (!existsSync(lcovFile)) return
  const text = readFileSync(lcovFile, 'utf8')
  rmSync(lcovFile, {force: true})
  const files = parseLcov(text).map(entry => ({...entry, lineRatio: entry.lf === 0 ? 1 : entry.lh / entry.lf, funcRatio: entry.fnf === 0 ? 1 : entry.fnh / entry.fnf}))
  if (files.length === 0) return
  const failing = files.filter(entry => entry.lineRatio < thresholds.lines || entry.funcRatio < thresholds.functions)
  const out = []
  if (failing.length === 0) {
    out.push(`Coverage: all files meet thresholds (${files.length} checked)`)
  } else {
    out.push('', `Coverage below threshold (${failing.length} of ${files.length} files):`, '')
    const rows = failing.map(entry => [entry.file, (entry.funcRatio * 100).toFixed(2), (entry.lineRatio * 100).toFixed(2), formatRanges(entry.uncovered)])
    const header = ['File', '% Funcs', '% Lines', 'Uncovered Line #s']
    const widths = header.map((label, i) => Math.max(label.length, ...rows.map(row => row[i].length)))
    const render = cells => cells.map((cell, i) => (i === 3 ? cell : i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join(' | ')
    out.push(render(header))
    out.push(widths.map(width => '-'.repeat(width)).join('-|-'))
    for (const row of rows) out.push(render(row))
  }
  process.stderr.write(`${out.join('\n')}\n`)
}

const thresholds = readThresholds(path.join(root, 'bunfig.toml'))
const lcovFile = path.join(resolveCoverageDir(extraArgs), 'lcov.info')
rmSync(lcovFile, {force: true})

const timingsFile = path.join(root, '.tmp', 'test-timings.json')
const seedTimingsFile = path.join(root, 'tests', 'test-timings.json')
mkdirSync(path.dirname(timingsFile), {recursive: true})
const skipTimingsUpdate = extraArgs.some(arg => (arg.startsWith('-t') && !arg.startsWith('--')) || arg.startsWith('--test-name-pattern') || arg === '--shard' || arg.startsWith('--shard='))
const timingArgs = [`--timings=${timingsFile}`, `--timings=${seedTimingsFile}`, ...(skipTimingsUpdate ? [] : ['--update-timings'])]

const child = spawn(
  process.execPath,
  ['test', '--coverage', '--coverage-reporter=lcov', '--dots', '--parallel', '--isolate=modules', '--parallel-delay=0', '--retry=1', '--timeout', '120000', ...timingArgs, ...extraArgs],
  {cwd: root, stdio: 'inherit', env: process.env},
)
supervise(child)
child.on('exit', () => reportCoverage(thresholds, lcovFile))
