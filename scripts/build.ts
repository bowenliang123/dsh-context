import {execFileSync} from 'node:child_process'
import {existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, watch, writeFileSync, type FSWatcher} from 'node:fs'
import {isBuiltin} from 'node:module'
import {basename, dirname, join, relative, resolve as resolvePath, sep} from 'node:path'
import {compile as compileTailwind} from '@tailwindcss/node'
import {Scanner} from '@tailwindcss/oxide'
import type {BunPlugin} from 'bun'
import {transform} from 'lightningcss'
import {localRecomsPath, readLocalRecoms} from './localRecoms'
import {formatBytes, paint, watchLog} from './watchLog.mjs'

interface PkgMeta {
  name: string
  version: string
  description: string
  author: string
  license: string
  homepage: string
  dsh?: {client?: {external?: string[]}}
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  repository?: {url?: string}
}

interface GitState {
  commit: string
  branch: string
  date: string
  dirty: boolean
}

interface BuildTimings {
  hostJsMs: number
  clientMs: number
  hostBytes: number
  clientBytes: number
  sheets: number
  totalMs: number
}

const root = process.cwd()
const libDir = join(root, 'lib')
const srcDir = join(root, 'src')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as PkgMeta

const PLATFORM_MODULES = ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives']
const INLINE_SAFE = /^@deepseek-ai\/dsh-(host-apiproxy|file-reference|session|llm|tools|brand|util-workspace-path)(\/|$)/
const VENDORED_LIBRARY = /^@deepseek-ai\/(cosmokit|schemastery)(\/|$)/
const GENERATED_REMOTE = /^@deepseek-ai\/dsh-[a-z0-9]+(?:-[a-z0-9]+)*\/remote$/
const CLIENT_ONLY_BUNDLE = new Set(['simple-icons', 'diff'])
const HOST_ONLY_BUNDLE = /^@deepseek-ai\/dsh-util-workspace-path(\/|$)/
const TAILWIND_ENTRY = 'tailwind.css'

const CSS_NS_MODULE = 'dsh-css-module'
const CSS_NS_GLOBAL = 'dsh-css-global'
const CSS_NS_INLINE = 'dsh-css-inline'
const CSS_NAMESPACES = [CSS_NS_MODULE, CSS_NS_GLOBAL, CSS_NS_INLINE]
const SVG_NS = 'dsh-svg-raw'

const requestedClientExternals = new Set([...PLATFORM_MODULES, ...(pkg.dsh?.client?.external ?? [])])
const productionDeps = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {})])
const escapeSpecifier = (name: string): string => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const productionPatterns = [...productionDeps].map(name => new RegExp(`^${escapeSpecifier(name)}(/|$)`))
const isProductionDependency = (specifier: string): boolean => productionPatterns.some(pattern => pattern.test(specifier))
const NODE_ENV = process.env.NODE_ENV ?? 'production'
const WATCH = process.argv.includes('--watch')
const localRecomsFile = WATCH ? localRecomsPath(root, process.env) : null

function localIsoNow(): string {
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  const offsetMinutes = -now.getTimezoneOffset()
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const offset = `${sign}${pad(Math.floor(Math.abs(offsetMinutes) / 60))}:${pad(Math.abs(offsetMinutes) % 60)}`
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}${offset}`
}

function readGitState(): GitState | undefined {
  try {
    const run = (...args: string[]): string => execFileSync('git', args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim()
    return {commit: run('rev-parse', '--short=12', 'HEAD'), branch: run('branch', '--show-current'), date: run('show', '-s', '--format=%cI', 'HEAD'), dirty: run('status', '--porcelain') !== ''}
  } catch {
    return undefined
  }
}

function artifactBanner(): string {
  const git = readGitState()
  const lines = [` * ${pkg.name} v${pkg.version}`, ` * ${pkg.description}`, ` * @author ${pkg.author}`, ` * @license ${pkg.license}`, ` * @homepage ${pkg.homepage}`, ` * @built ${localIsoNow()}`]
  if (git !== undefined) {
    lines.push(` * @commit ${git.commit}${git.dirty ? ' (dirty working tree)' : ''}${git.branch === '' ? '' : ` on ${git.branch}`}`)
    lines.push(` * @commit-date ${git.date}`)
  }
  if (WATCH) lines.push(` * @watcher-pid ${process.pid}`)
  return ['/**', ...lines, ' */', ''].join('\n')
}

function writeAtomic(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), {recursive: true})
  const tmp = `${filePath}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, content, 'utf8')
    renameSync(tmp, filePath)
  } catch (error) {
    rmSync(tmp, {force: true})
    throw error
  }
}

function isBarePackage(specifier: string): boolean {
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('\\') || specifier.startsWith('node:')) return false
  if (/^[A-Za-z]:[\\/]/.test(specifier)) return false
  return true
}

function packageNameOf(specifier: string): string {
  if (specifier.startsWith('@')) return specifier.split('/').slice(0, 2).join('/')
  return specifier.split('/')[0]
}

function assertBuildSucceeded(success: boolean, logs: ReadonlyArray<{readonly message: unknown}>, label: string): void {
  if (success) return
  throw new Error(`${label} failed:\n${logs.map(entry => String(entry.message)).join('\n')}`)
}

function hostExternalPlugin(): BunPlugin {
  return {
    name: 'dsh-host-deps',
    setup(build) {
      build.onResolve({filter: /.*/}, args => {
        const specifier = args.path
        if (isBuiltin(specifier) || isProductionDependency(specifier)) return {path: specifier, external: true}
        if (isBarePackage(specifier) && !HOST_ONLY_BUNDLE.test(specifier)) {
          throw new Error(`host bundle deps: "${specifier}" is neither a production dependency, a Node builtin, nor allowlisted inline @deepseek-ai/dsh-util-workspace-path`)
        }
      })
    },
  }
}

async function buildHostJs(): Promise<{ms: number; bytes: number}> {
  const t0 = performance.now()
  const result = await Bun.build({
    entrypoints: [join(root, 'src/host/index.ts')],
    target: 'node',
    format: 'esm',
    minify: !WATCH,
    sourcemap: 'none',
    env: 'disable',
    define: {'process.env.NODE_ENV': JSON.stringify(NODE_ENV)},
    plugins: [hostExternalPlugin()],
  })
  assertBuildSucceeded(result.success, result.logs, 'host bundle')
  const entry = result.outputs.find(output => output.kind === 'entry-point')
  if (entry === undefined) throw new Error('host bundle produced no entry-point output')
  const code = artifactBanner() + (await entry.text())
  writeAtomic(join(libDir, 'index.js'), code)
  return {ms: performance.now() - t0, bytes: Buffer.byteLength(code)}
}

function filePathOf(specifier: string, resolveDir: string, importer: string): string {
  return resolvePath(resolveDir !== '' ? resolveDir : dirname(importer), specifier)
}

function cssModuleContents(relPath: string, css: string, classMap?: Record<string, string>): string {
  const registryPath = join(root, 'src/client/styleSheets.ts')
  const lines = [
    `import { registerStyleSheet } from ${JSON.stringify(registryPath)};`,
    `registerStyleSheet(${JSON.stringify(relPath)}, ${JSON.stringify(css)});`,
    classMap === undefined ? 'export {};' : `export default ${JSON.stringify(classMap)};`,
  ]
  return lines.join('\n')
}

const tailwindDeps = new Set<string>()

async function compileTailwindSheet(fileId: string, source: string): Promise<string> {
  const compiler = await compileTailwind(source, {
    base: dirname(fileId),
    onDependency: file => {
      tailwindDeps.add(file)
    },
  })
  return compiler.build(new Scanner({sources: compiler.sources}).scan())
}

function orderedStylePaths(metafileInputs: string[], styles: Map<string, string>): string[] {
  const absToRel = new Map<string, string>()
  for (const relPath of styles.keys()) absToRel.set(join(root, relPath), relPath)
  const ordered: string[] = []
  const seen = new Set<string>()
  for (const rawKey of metafileInputs) {
    let key = rawKey
    for (const ns of CSS_NAMESPACES) {
      if (key.startsWith(`${ns}:`)) {
        key = key.slice(ns.length + 1)
        break
      }
    }
    const rel = absToRel.get(key)
    if (rel !== undefined && !seen.has(rel)) {
      seen.add(rel)
      ordered.push(rel)
    }
  }
  for (const relPath of [...styles.keys()].sort()) {
    if (!seen.has(relPath)) ordered.push(relPath)
  }
  return ordered
}

function metafileInputKeys(metafile: Bun.BuildMetafile | undefined): string[] {
  if (metafile === undefined) return []
  return Object.keys(Object.values(metafile.outputs)[0].inputs)
}

async function buildClient(): Promise<{ms: number; bytes: number; sheets: number}> {
  const t0 = performance.now()
  const styles = new Map<string, string>()
  const clientPlugin: BunPlugin = {
    name: 'dsh-client-bun',
    setup(build) {
      if (localRecomsFile !== null) {
        const remoteModule = join(root, 'src/client/components/recomCard')
        const localModule = join(root, 'scripts/watchRecomCard.ts')
        build.onResolve({filter: /recomCard(?:\.tsx)?$/}, args => (filePathOf(args.path, args.resolveDir, args.importer).replace(/\.tsx$/, '') === remoteModule ? {path: localModule} : undefined))
      }

      build.onResolve({filter: /\.svg\?raw$/}, args => ({path: filePathOf(args.path.slice(0, -'?raw'.length), args.resolveDir, args.importer), namespace: SVG_NS}))
      build.onLoad({filter: /.*/, namespace: SVG_NS}, args => ({contents: `export default ${JSON.stringify(readFileSync(args.path, 'utf8').trim().replace(/>\s+</g, '><'))};`, loader: 'js'}))

      build.onResolve({filter: /\.css\?inline$/}, args => ({path: filePathOf(args.path.slice(0, -'?inline'.length), args.resolveDir, args.importer), namespace: CSS_NS_INLINE}))
      build.onLoad({filter: /.*/, namespace: CSS_NS_INLINE}, args => {
        const {code} = transform({filename: args.path, code: readFileSync(args.path), minify: true})
        return {contents: `export default ${JSON.stringify(code.toString())};`, loader: 'js'}
      })

      build.onResolve({filter: /\.module\.css$/}, args => ({path: filePathOf(args.path, args.resolveDir, args.importer), namespace: CSS_NS_MODULE, sideEffects: true}))
      build.onLoad({filter: /.*/, namespace: CSS_NS_MODULE}, args => {
        const fileId = args.path
        const {code, exports: cssExports} = transform({filename: fileId, code: readFileSync(fileId), cssModules: {pattern: '[hash]_[local]'}, minify: true})
        const classMap: Record<string, string> = {}
        for (const [local, exp] of Object.entries(cssExports ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) classMap[local] = exp.name
        const css = code.toString()
        const relPath = relative(root, fileId).split(sep).join('/')
        styles.set(relPath, css)
        return {contents: cssModuleContents(relPath, css, classMap), loader: 'js'}
      })

      build.onResolve({filter: /\.css$/}, args => ({path: filePathOf(args.path, args.resolveDir, args.importer), namespace: CSS_NS_GLOBAL, sideEffects: true}))
      build.onLoad({filter: /.*/, namespace: CSS_NS_GLOBAL}, async args => {
        const fileId = args.path
        const raw = readFileSync(fileId)
        const bytes = basename(fileId) === TAILWIND_ENTRY ? Buffer.from(await compileTailwindSheet(fileId, raw.toString())) : raw
        const {code} = transform({filename: fileId, code: bytes, minify: true})
        const css = code.toString()
        const relPath = relative(root, fileId).split(sep).join('/')
        styles.set(relPath, css)
        return {contents: cssModuleContents(relPath, css), loader: 'js'}
      })

      build.onResolve({filter: /^@deepseek-ai\//}, args => {
        const specifier = args.path
        if (!requestedClientExternals.has(specifier) && !INLINE_SAFE.test(specifier) && !VENDORED_LIBRARY.test(specifier) && !GENERATED_REMOTE.test(specifier)) {
          throw new Error(
            `client bundle purity: "${specifier}" is not in the default client externals or ${pkg.name}'s dsh.client.external, an inline-safe wire layer, or a generated /remote contribution — cross-plugin value imports are forbidden`,
          )
        }
      })
      build.onResolve({filter: /.*/}, args => {
        const specifier = args.path
        if (!specifier.startsWith('@deepseek-ai/') && isBarePackage(specifier) && !requestedClientExternals.has(specifier) && !CLIENT_ONLY_BUNDLE.has(packageNameOf(specifier))) {
          throw new Error(`client bundle deps: "${specifier}" is not an allowlisted bundled dependency or a module-table external`)
        }
      })
    },
  }

  const result = await Bun.build({
    entrypoints: [join(root, 'src/client/index.ts')],
    target: 'browser',
    format: 'cjs',
    splitting: false,
    minify: !WATCH,
    sourcemap: 'none',
    env: 'disable',
    metafile: true,
    define: {
      'process.env.NODE_ENV': JSON.stringify(NODE_ENV),
      'import.meta.env.MODE': JSON.stringify(NODE_ENV),
      'import.meta.env': JSON.stringify({MODE: NODE_ENV}),
      __DSH_CTX_VERSION__: JSON.stringify(pkg.version),
      __DSH_CTX_REPO__: JSON.stringify((pkg.repository?.url ?? '').replace(/^git\+/, '').replace(/\.git$/, '')),
      ...(localRecomsFile === null ? {} : {__DSH_CTX_LOCAL_RECOMS__: JSON.stringify(readLocalRecoms(localRecomsFile))}),
    },
    external: [...requestedClientExternals],
    plugins: [clientPlugin],
  })
  assertBuildSucceeded(result.success, result.logs, 'client bundle')
  const entry = result.outputs.find(output => output.kind === 'entry-point')
  if (entry === undefined) throw new Error('client bundle produced no entry-point output')
  const body = await entry.text()

  const entries = orderedStylePaths(metafileInputKeys(result.metafile), styles)
    .map(path => `${JSON.stringify(path)}: { text: () => ${JSON.stringify(styles.get(path) ?? '')} }`)
    .join(',')
  const meta = entries === '' ? '' : `, meta: () => ({ stylesheets: {${entries}} })`
  const wrapped = `${artifactBanner()}window.__ModuleLoader__.load({ id: ${JSON.stringify(pkg.name)}, factory: (require) => {\nvar module = { exports: {} }; var exports = module.exports;\n${body}\nreturn module.exports; }${meta} });\n`
  writeAtomic(join(libDir, 'client.js'), wrapped)
  return {ms: performance.now() - t0, bytes: Buffer.byteLength(wrapped), sheets: styles.size}
}

async function buildOnce(): Promise<BuildTimings> {
  const t0 = performance.now()
  const hostJs = await buildHostJs()
  const client = await buildClient()
  return {hostJsMs: hostJs.ms, clientMs: client.ms, hostBytes: hostJs.bytes, clientBytes: client.bytes, sheets: client.sheets, totalMs: performance.now() - t0}
}

function formatBuildPart(label: string, ms: number, details: string[] = []): string {
  const timing = `${paint(label, 'bold')} ${paint(`${Math.round(ms)}ms`, 'yellow')}`
  return details.length === 0 ? timing : `${timing} ${paint(`(${details.join(', ')})`, 'dim')}`
}

function logBuildFailure(error: unknown): void {
  watchLog('error', `build failed: ${error instanceof Error ? error.message : String(error)}`)
}

async function runWatch(): Promise<void> {
  await buildOnce()
    .then(stats => {
      Bun.gc(true)
      const host = formatBuildPart('host', stats.hostJsMs, [formatBytes(stats.hostBytes)])
      const client = formatBuildPart('client', stats.clientMs, [formatBytes(stats.clientBytes), `${stats.sheets} sheets`])
      watchLog('log', `${paint('initial:', 'green')} ${host}, ${client}, ${formatBuildPart('total', stats.totalMs)}`)
    })
    .catch((error: unknown) => {
      logBuildFailure(error)
      process.exit(1)
    })

  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  const pendingTargets = new Set<'host' | 'client'>()
  const extraWatchers = new Map<string, FSWatcher>()

  function scheduleCycle(): void {
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      void runCycle()
    }, 30)
  }

  function markDirty(...targets: Array<'host' | 'client'>): void {
    for (const target of targets) pendingTargets.add(target)
    scheduleCycle()
  }

  function syncExtraWatchers(): void {
    for (const dep of tailwindDeps) {
      if (dep.startsWith(`${srcDir}${sep}`) || extraWatchers.has(dep) || !existsSync(dep)) continue
      extraWatchers.set(
        dep,
        watch(dep, () => {
          markDirty('host', 'client')
        }),
      )
    }
  }

  async function runCycle(): Promise<void> {
    if (running) return
    running = true
    const batch = new Set(pendingTargets)
    pendingTargets.clear()
    const t0 = performance.now()
    let host: {ms: number; bytes: number} | undefined
    let client: {ms: number; bytes: number} | undefined
    try {
      if (batch.has('host')) host = await buildHostJs()
      if (batch.has('client')) client = await buildClient()
      Bun.gc(true)
      const parts: string[] = []
      if (host !== undefined) parts.push(formatBuildPart('host', host.ms, [formatBytes(host.bytes)]))
      if (client !== undefined) parts.push(formatBuildPart('client', client.ms, [formatBytes(client.bytes)]))
      parts.push(formatBuildPart('total', performance.now() - t0))
      watchLog('log', `${paint('rebuild:', 'cyan')} ${parts.join(', ')}`)
    } catch (error) {
      logBuildFailure(error)
    } finally {
      running = false
      syncExtraWatchers()
      if (pendingTargets.size > 0 && timer === undefined) scheduleCycle()
    }
  }

  const watchers: FSWatcher[] = [
    watch(srcDir, {recursive: true}, (_event, filename) => {
      if (filename === null) {
        markDirty('host', 'client')
        return
      }
      if (filename.endsWith('.tmp')) return
      const top = filename.split(/[\\/]/)[0]
      if (top === 'host') markDirty('host')
      else if (top === 'client') markDirty('client')
      else markDirty('host', 'client')
    }),
    watch(root, (_event, filename) => {
      if (filename === 'package.json') markDirty('host', 'client')
    }),
  ]
  let localDirWatcher: FSWatcher | null = null
  let localDirIno: number | null = null
  let localDirTimer: ReturnType<typeof setInterval> | null = null
  const closeLocalDirWatcher = (): void => {
    if (localDirWatcher === null) return
    try {
      localDirWatcher.close()
    } catch {}
    localDirWatcher = null
    localDirIno = null
  }
  const syncLocalDirWatcher = (catchUp: boolean): void => {
    if (localRecomsFile === null) return
    const dir = dirname(localRecomsFile)
    const name = basename(localRecomsFile)
    const dirStat = statSync(dir, {throwIfNoEntry: false})
    if (localDirWatcher !== null) {
      if (dirStat?.ino === localDirIno) return
      closeLocalDirWatcher()
    }
    if (dirStat === undefined) return
    try {
      const next = watch(dir, (_event, filename) => {
        if (filename === null || filename === name) markDirty('client')
      })
      next.on('error', () => {
        if (localDirWatcher === next) closeLocalDirWatcher()
      })
      localDirWatcher = next
      localDirIno = dirStat.ino
      if (catchUp) markDirty('client')
      watchLog('log', `${paint('local recoms source:', 'bold')} ${localRecomsFile}`)
    } catch {}
  }
  if (localRecomsFile !== null) {
    syncLocalDirWatcher(false)
    localDirTimer = setInterval(() => {
      syncLocalDirWatcher(true)
    }, 1000)
    localDirTimer.unref()
  }
  syncExtraWatchers()
  const closeAll = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    if (localDirTimer !== null) clearInterval(localDirTimer)
    closeLocalDirWatcher()
    for (const w of [...watchers, ...extraWatchers.values()]) {
      try {
        w.close()
      } catch {}
    }
  }
  const shutdown = (): void => {
    try {
      closeAll()
    } finally {
      process.exit(0)
    }
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

async function main(): Promise<void> {
  mkdirSync(libDir, {recursive: true})
  if (WATCH) {
    await runWatch()
    return
  }
  rmSync(libDir, {recursive: true, force: true})
  mkdirSync(libDir, {recursive: true})
  const stats = await buildOnce()
  console.log(
    `built lib/ with bun build in ${Math.round(stats.totalMs)}ms (host ${stats.hostBytes}B in ${Math.round(stats.hostJsMs)}ms, client ${stats.clientBytes}B in ${Math.round(stats.clientMs)}ms, ${stats.sheets} stylesheets)`,
  )
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
