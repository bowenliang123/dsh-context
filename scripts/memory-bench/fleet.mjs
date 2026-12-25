import assert from 'node:assert/strict'
import { execFile as execFileCallback, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { option } from './options.mjs'

const execFile = promisify(execFileCallback)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  if (sorted.length === 0) return 0
  return sorted.length % 2 === 1 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
}
const round1 = n => Math.round(n * 10) / 10

const cliPath = path.resolve(option('dsh-cli', path.join(process.env.DSH_BENCH_DSH_ROOT ?? '../deepseek-harness', 'apps/cli/lib/bin.js')))
const pluginDir = path.resolve(option('plugin', '.'))
const sessionsRoot = path.resolve(option('sessions-root', ''))
const targetsPath = path.resolve(option('targets', ''))
const siblingsMapPath = option('siblings-map', '')
const outPath = path.resolve(option('out', '.tmp/memory-bench-fleet/summary.json'))
const pairs = Number(option('pairs', '7'))
const rootDir = path.dirname(outPath)

if (!fs.existsSync(cliPath)) throw new Error(`missing dsh cli at ${cliPath}; pass --dsh-cli or DSH_BENCH_DSH_ROOT`)
if (!fs.existsSync(sessionsRoot)) throw new Error(`missing sessions corpus at ${sessionsRoot}; pass --sessions-root`)
if (!fs.existsSync(targetsPath)) throw new Error(`missing targets json at ${targetsPath}; pass --targets`)

const nmScopeDir = path.resolve(option('base-modules', path.resolve(path.dirname(fs.realpathSync(cliPath)), '../../..')))
const basePkgs = ['dsh-base', 'dsh-web-app'].map(name => {
  const p = path.join(nmScopeDir, '@deepseek-ai', name)
  if (!fs.existsSync(p)) throw new Error(`missing base bundle ${p}; pass --base-modules <node_modules>`)
  return p
})

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const offlineHref = pathToFileURL(path.join(repoRoot, 'scripts/memory-bench/offline.mjs')).href

const copyPlugin = (src, dst) => {
  fs.mkdirSync(dst, { recursive: true })
  for (const entry of ['package.json', 'cordis.patch.yml', 'icon.svg', 'lib', 'locale']) {
    const from = path.join(src, entry)
    if (fs.existsSync(from)) fs.cpSync(from, path.join(dst, entry), { recursive: true })
  }
  const pluginNm = path.join(dst, 'node_modules')
  fs.mkdirSync(path.join(pluginNm, '@deepseek-ai'), { recursive: true })
  for (const dep of ['zod', '@deepseek-ai/schemastery', '@deepseek-ai/dsh-session']) {
    const from = path.join(repoRoot, 'node_modules', dep)
    const to = path.join(pluginNm, dep)
    if (fs.existsSync(from) && !fs.existsSync(to)) fs.symlinkSync(from, to, 'dir')
  }
}

async function readRssMiB(pid) {
  try {
    const { stdout } = await execFile('ps', ['-o', 'rss=', '-p', String(pid)])
    const kb = Number(String(stdout).trim())
    return Number.isFinite(kb) && kb > 0 ? kb / 1024 : 0
  } catch {
    return 0
  }
}

function startRssSampler(pid) {
  let peak = 0
  let busy = false
  const timer = setInterval(() => {
    if (busy) return
    busy = true
    execFile('ps', ['-o', 'rss=', '-p', String(pid)], (err, stdout) => {
      busy = false
      if (err) return
      const kb = Number(String(stdout).trim())
      if (Number.isFinite(kb) && kb / 1024 > peak) peak = kb / 1024
    })
  }, 25)
  return { stop: () => clearInterval(timer), peak: () => peak }
}

function startProbe(post) {
  const samples = []
  let stopped = false
  let chain = Promise.resolve()
  const timer = setInterval(() => {
    if (stopped) return
    const t0 = performance.now()
    chain = chain.then(async () => {
      if (stopped) return
      try {
        await post('api/dsh-context/fleet-series', { ids: [] })
        samples.push(performance.now() - t0)
      } catch {}
    })
  }, 150)
  return {
    async stop() {
      stopped = true
      clearInterval(timer)
      await chain
      return { count: samples.length, medianMs: round1(median(samples)), maxMs: round1(samples.length === 0 ? 0 : Math.max(...samples)) }
    },
  }
}

async function postJson(base, cookie, route, body) {
  const r = await fetch(`${base}/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie, origin: base }, body: JSON.stringify(body) })
  const json = await r.json().catch(() => null)
  return { status: r.status, json }
}

async function readHistoryRows(post, id, part) {
  const collected = []
  let cursor
  let rev
  for (let pageIndex = 0; pageIndex < 10_000; pageIndex++) {
    const body = { sessionId: id, part, limit: 1000 }
    if (cursor?.beforeSeq !== undefined) body.beforeSeq = cursor.beforeSeq
    if (cursor?.beforeIndex !== undefined) body.beforeIndex = cursor.beforeIndex
    const { status, json } = await post('api/dsh-context/history', body)
    const value = json?.value
    if (status !== 200 || json?.ok !== true || value === null || typeof value !== 'object' || !Array.isArray(value.rows)) {
      throw new Error(`history failed for ${id}: status=${status} ok=${String(json?.ok)}`)
    }
    if (rev === undefined) rev = value.rev
    if (value.rev !== rev) throw new Error(`history rev changed for ${id}`)
    collected.push(...value.rows)
    const beforeSeq = typeof value.beforeSeq === 'number' ? value.beforeSeq : undefined
    const beforeIndex = typeof value.beforeIndex === 'number' ? value.beforeIndex : undefined
    if ((beforeSeq === undefined && beforeIndex === undefined) || value.rows.length === 0) return collected
    if (cursor !== undefined && cursor.beforeSeq === beforeSeq && cursor.beforeIndex === beforeIndex) throw new Error('history cursor stalled')
    cursor = { beforeSeq, beforeIndex }
  }
  throw new Error('history pages overflow')
}

async function readLegacySeriesForMember(post, id) {
  const { status, json } = await post('api/dsh-context/facts', { sessionId: id, parts: ['series'] })
  const series = json?.value?.parts?.series
  if (status === 200 && json?.ok === true && Array.isArray(series)) {
    return series.map(r => [r.time, r.total])
  }
  const rows = await readHistoryRows(post, id, 'requests')
  return rows.map(r => [r.time, r.total])
}

async function readLegacyActivityForMember(post, id) {
  const rows = await readHistoryRows(post, id, 'spans')
  return rows.map(r => [r.start, r.end])
}

async function runLegacyAttempt(post, ids, siblings) {
  const t0 = performance.now()
  let firstFailureMs = null
  const track = p =>
    p
      .then(
        () => true,
        () => false,
      )
      .then(ok => {
        if (!ok && firstFailureMs === null) firstFailureMs = round1(performance.now() - t0)
        return ok
      })
  const seriesPs = ids.map(id => track(readLegacySeriesForMember(post, id)))
  const spansPs = ids.map(id => track(readLegacyActivityForMember(post, id)))
  const sibPs = siblings.map(id =>
    readHistoryRows(post, id, 'spans').then(
      () => true,
      () => false,
    ),
  )
  const results = await Promise.all([...seriesPs, ...spansPs])
  const allSettledMs = round1(performance.now() - t0)
  let seriesFailed = 0
  let spansFailed = 0
  for (let i = 0; i < ids.length; i++) {
    if (!results[i]) seriesFailed++
    if (!results[ids.length + i]) spansFailed++
  }
  const sibResults = await Promise.all(sibPs)
  return { cardOk: seriesFailed === 0 && spansFailed === 0, seriesFailed, spansFailed, firstFailureMs, allSettledMs, siblingFailed: sibResults.filter(ok => !ok).length }
}

async function runLegacyScenario(post, ids, siblings) {
  const t0 = performance.now()
  for (let attempt = 1; attempt <= 8; attempt++) {
    const r = await runLegacyAttempt(post, ids, attempt === 1 ? siblings : [])
    if (r.cardOk) return { first: r, converged: true, attempts: attempt, totalMs: round1(performance.now() - t0) }
    await sleep(500)
  }
  const last = await runLegacyAttempt(post, ids, [])
  return { first: last, converged: last.cardOk, attempts: 9, totalMs: round1(performance.now() - t0) }
}

async function runNewRound(post, ids) {
  const t0 = performance.now()
  const collected = new Map()
  let pending = [...ids]
  let requests = 0
  let waves = 0
  while (pending.length > 0 && performance.now() - t0 < 30_000) {
    waves++
    const slice = pending.slice(0, 64_000)
    const chunks = []
    for (let c = 0; c < slice.length; c += 64) chunks.push(slice.slice(c, c + 64))
    let nextIdx = 0
    let minRetryMs = 400
    const worker = async () => {
      while (nextIdx < chunks.length) {
        const chunk = chunks[nextIdx++]
        requests++
        const { status, json } = await post('api/dsh-context/fleet-series', { ids: chunk })
        if (status !== 200 || json?.ok !== true || json.value === null || typeof json.value !== 'object') throw new Error(`fleet-series HTTP/envelope failure status=${status}`)
        for (const [id, m] of Object.entries(json.value.members || {})) collected.set(id, m)
        for (const info of Object.values(json.value.missing || {})) {
          if (info !== null && typeof info === 'object' && typeof info.retryAfterMs === 'number' && info.retryAfterMs < minRetryMs) minRetryMs = info.retryAfterMs
        }
      }
    }
    await Promise.all([worker(), worker()])
    pending = pending.filter(id => !collected.has(id))
    if (pending.length > 0) await sleep(Math.max(150, Math.min(5_000, minRetryMs)))
  }
  const wallMs = round1(performance.now() - t0)
  return { converged: collected.size === ids.length, wallMs, waves, requests, members: collected }
}

function startServerProcess(runDir) {
  const home = path.join(runDir, 'home')
  const storagesRoot = path.join(runDir, 'storages')
  const profileDir = path.join(home, 'profiles/web')
  const profileNm = path.join(profileDir, 'node_modules')
  fs.mkdirSync(path.join(profileNm, '@deepseek-ai'), { recursive: true })
  fs.symlinkSync(basePkgs[0], path.join(profileNm, '@deepseek-ai/dsh-base'), 'dir')
  fs.symlinkSync(basePkgs[1], path.join(profileNm, '@deepseek-ai/dsh-web-app'), 'dir')
  copyPlugin(pluginDir, path.join(profileNm, 'dsh-context'))
  fs.writeFileSync(
    path.join(profileDir, 'package.json'),
    `${JSON.stringify({ name: 'dsh-profile-web', private: true, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-context'] } } }, null, 2)}\n`,
  )
  fs.mkdirSync(storagesRoot, { recursive: true })
  const patchPath = path.join(runDir, 'fleet-bench.patch.yml')
  fs.writeFileSync(
    patchPath,
    [
      '- id: session-persistence-jsonl',
      '  config:',
      `    root: ${JSON.stringify(sessionsRoot)}`,
      '    compression: zstd',
      '- id: storage-json',
      '  config:',
      `    root: ${JSON.stringify(storagesRoot)}`,
      '- id: deepseek-account',
      '  disabled: true',
      '- id: llm-deepseek-account',
      '  disabled: true',
      '',
    ].join('\n'),
  )
  const workDir = path.join(runDir, 'work')
  fs.mkdirSync(workDir, { recursive: true })
  const child = spawn(process.execPath, ['--import', offlineHref, cliPath, '--profile', 'web', '--patch', patchPath, '--no-open', '--port', '0'], {
    cwd: workDir,
    env: { ...process.env, DSH_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  child.stdout.on('data', d => {
    log += d.toString()
  })
  child.stderr.on('data', d => {
    log += d.toString()
  })
  const ready = new Promise((resolveReady, rejectReady) => {
    const timer = setTimeout(() => rejectReady(new Error(`server start timeout:\n${log.slice(-3000)}`)), 90_000)
    child.stdout.on('data', () => {
      const m = log.match(/dsh web: (https?:\/\/\S+)/)
      if (m) {
        clearTimeout(timer)
        resolveReady(m[1])
      }
    })
    child.once('exit', code => {
      clearTimeout(timer)
      rejectReady(new Error(`server exited ${code}:\n${log.slice(-3000)}`))
    })
  })
  return { child, ready }
}

async function openServer(runDir) {
  const proc = startServerProcess(runDir)
  try {
    const url = await proc.ready
    const authResp = await fetch(url, { redirect: 'manual' })
    const setCookies = authResp.headers.getSetCookie ? authResp.headers.getSetCookie() : []
    const cookie = setCookies.map(c => c.split(';')[0]).join('; ')
    if (!cookie) throw new Error('server did not issue auth cookie')
    const base = new URL(url).origin
    const post = (route, body) => postJson(base, cookie, route, body)
    return {
      pid: proc.child.pid,
      post,
      close: async () => {
        if (proc.child.exitCode === null) {
          proc.child.kill('SIGTERM')
          await Promise.race([
            new Promise(r => proc.child.once('exit', r)),
            new Promise(r =>
              setTimeout(() => {
                if (proc.child.exitCode === null) proc.child.kill('SIGKILL')
                r()
              }, 8000),
            ),
          ])
        }
        fs.rmSync(runDir, { recursive: true, force: true })
      },
    }
  } catch (err) {
    if (proc.child.exitCode === null) proc.child.kill('SIGKILL')
    fs.rmSync(runDir, { recursive: true, force: true })
    throw err
  }
}

async function measureOne(mode, runDir, ids, siblings, groundTruthS) {
  const srv = await openServer(runDir)
  try {
    await sleep(2_500)
    const idleBefore = await readRssMiB(srv.pid)
    const sampler = startRssSampler(srv.pid)
    const probe = startProbe(srv.post)
    let result
    try {
      if (mode === 'legacy') {
        result = await runLegacyScenario(srv.post, ids, siblings)
      } else {
        result = await runNewRound(srv.post, ids)
        if (result.converged) {
          for (const [id, expectedS] of groundTruthS) {
            if (!ids.includes(id)) continue
            const member = result.members.get(id)
            assert.ok(member !== undefined, `missing converged member ${id}`)
            assert.deepEqual(member.s, expectedS, `series tuples match sequential /history ground truth for ${id}`)
          }
        }
      }
      await sleep(3_000)
    } finally {
      const probeStats = await probe.stop()
      sampler.stop()
      const peakSampler = sampler.peak()
      const idleAfter = await readRssMiB(srv.pid)
      result.mem = {
        idleBeforeMiB: round1(idleBefore),
        peakRssMiB: round1(Math.max(peakSampler, idleBefore, idleAfter)),
        idleAfterMiB: round1(idleAfter),
        peakDeltaMiB: round1(Math.max(peakSampler, idleBefore) - idleBefore),
        residentDeltaMiB: round1(idleAfter - idleBefore),
      }
      result.probe = probeStats
    }
    return result
  } finally {
    await srv.close()
  }
}

function summarizeRuns(mode, runs) {
  const numStats = pick => {
    const vals = runs.map(pick)
    return { median: round1(median(vals)), min: round1(Math.min(...vals)), max: round1(Math.max(...vals)) }
  }
  if (mode === 'legacy') {
    return {
      runs: runs.length,
      firstAttemptCardOk: runs.filter(r => r.first.cardOk).length,
      firstAttemptSeriesFailedMedian: numStats(r => r.first.seriesFailed).median,
      firstAttemptSpansFailedMedian: numStats(r => r.first.spansFailed).median,
      firstFailureMsMedian: median(runs.map(r => r.first.firstFailureMs ?? r.first.allSettledMs)),
      firstAttemptSettledMs: numStats(r => r.first.allSettledMs),
      autoRetryConverged: runs.filter(r => r.converged).length,
      autoRetryAttemptsMedian: numStats(r => r.attempts).median,
      autoRetryTotalMs: numStats(r => r.totalMs),
      peakDeltaMiB: numStats(r => r.mem.peakDeltaMiB),
      residentDeltaMiB: numStats(r => r.mem.residentDeltaMiB),
      probeMaxMs: numStats(r => r.probe.maxMs),
      probeMedianMs: numStats(r => r.probe.medianMs),
    }
  }
  return {
    runs: runs.length,
    converged: runs.filter(r => r.converged).length,
    wallMs: numStats(r => r.wallMs),
    wavesMedian: numStats(r => r.waves).median,
    requestsMedian: numStats(r => r.requests).median,
    peakDeltaMiB: numStats(r => r.mem.peakDeltaMiB),
    residentDeltaMiB: numStats(r => r.mem.residentDeltaMiB),
    probeMaxMs: numStats(r => r.probe.maxMs),
    probeMedianMs: numStats(r => r.probe.medianMs),
  }
}

const families = JSON.parse(fs.readFileSync(targetsPath, 'utf8'))
const siblingsMap = siblingsMapPath ? JSON.parse(fs.readFileSync(siblingsMapPath, 'utf8')) : {}
const familyNames = Object.keys(families)

const truthServer = await openServer(path.join(rootDir, 'truth-server'))
const groundTruthS = new Map()
try {
  const allIds = [...new Set(familyNames.flatMap(k => families[k]))]
  for (const id of allIds) {
    const rows = await readHistoryRows(truthServer.post, id, 'requests')
    groundTruthS.set(
      id,
      rows.map(r => [r.time, r.total]),
    )
  }
} finally {
  await truthServer.close()
}
console.log(`ground truth loaded for ${groundTruthS.size} sessions via sequential cold /history`)

const summary = { pairs, sessionsRoot, cliPath, families: {} }
for (const name of familyNames) {
  const ids = families[name]
  const siblings = siblingsMap[name] || []
  const legacyRuns = []
  const newRuns = []
  for (let p = 0; p < pairs; p++) {
    const legacyFirst = p % 2 === 0
    const runOne = async mode => {
      const r = await measureOne(mode, path.join(rootDir, `run-${name}-${mode}-p${p}`), ids, siblings, groundTruthS)
      if (mode === 'legacy') legacyRuns.push(r)
      else newRuns.push(r)
      console.log(
        `run family=${name} pair=${p} mode=${mode}`,
        JSON.stringify(r.mem ? { mem: r.mem, probe: r.probe, ok: mode === 'legacy' ? r.first.cardOk : r.converged, ms: mode === 'legacy' ? r.first.allSettledMs : r.wallMs } : r),
      )
    }
    if (legacyFirst) {
      await runOne('legacy')
      await runOne('new')
    } else {
      await runOne('new')
      await runOne('legacy')
    }
  }
  summary.families[name] = { count: ids.length, siblings: siblings.length, legacy: summarizeRuns('legacy', legacyRuns), fleetSeries: summarizeRuns('new', newRuns) }
}

fs.mkdirSync(path.dirname(outPath), { recursive: true })
fs.writeFileSync(outPath, `${JSON.stringify(summary, null, 2)}\n`)
console.log('BENCH SUMMARY:', JSON.stringify(summary.families))
