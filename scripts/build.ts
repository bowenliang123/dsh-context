import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { isBuiltin } from 'node:module'
import { basename, dirname, join, relative, resolve as resolvePath, sep } from 'node:path'
import { compile as compileTailwind } from '@tailwindcss/node'
import { Scanner } from '@tailwindcss/oxide'
import type { BunPlugin } from 'bun'
import { transform } from 'lightningcss'

interface PkgMeta {
  name: string
  version: string
  description: string
  author: string
  license: string
  homepage: string
  dsh?: { client?: { external?: string[] } }
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  repository?: { url?: string }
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
  dtsMs: number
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

const IMPORT_SPECIFIER = /\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g
const DECLARE_MODULE_NAME = /\bdeclare\s+module\s+['"]([^'"]+)['"]/g
const requestedClientExternals = new Set([...PLATFORM_MODULES, ...(pkg.dsh?.client?.external ?? [])])
const productionDeps = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {})])
const escapeSpecifier = (name: string): string => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const productionPatterns = [...productionDeps].map(name => new RegExp(`^${escapeSpecifier(name)}(/|$)`))
const isProductionDependency = (specifier: string): boolean => productionPatterns.some(pattern => pattern.test(specifier))
const NODE_ENV = process.env.NODE_ENV ?? 'production'
const WATCH = process.argv.includes('--watch')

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
    const run = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return { commit: run('rev-parse', '--short=12', 'HEAD'), branch: run('branch', '--show-current'), date: run('show', '-s', '--format=%cI', 'HEAD'), dirty: run('status', '--porcelain') !== '' }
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
  return ['/**', ...lines, ' */', ''].join('\n')
}

function writeAtomic(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, content, 'utf8')
    renameSync(tmp, filePath)
  } catch (error) {
    rmSync(tmp, { force: true })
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

function assertBuildSucceeded(success: boolean, logs: ReadonlyArray<{ readonly message: unknown }>, label: string): void {
  if (success) return
  throw new Error(`${label} failed:\n${logs.map(entry => String(entry.message)).join('\n')}`)
}

function hostExternalPlugin(): BunPlugin {
  return {
    name: 'dsh-host-deps',
    setup(build) {
      build.onResolve({ filter: /.*/ }, args => {
        const specifier = args.path
        if (isBuiltin(specifier) || isProductionDependency(specifier)) return { path: specifier, external: true }
        if (isBarePackage(specifier) && !HOST_ONLY_BUNDLE.test(specifier)) {
          throw new Error(`host bundle deps: "${specifier}" is neither a production dependency, a Node builtin, nor allowlisted inline @deepseek-ai/dsh-util-workspace-path`)
        }
      })
    },
  }
}

async function buildHostJs(): Promise<{ ms: number; bytes: number }> {
  const t0 = performance.now()
  const result = await Bun.build({
    entrypoints: [join(root, 'src/host/index.ts')],
    target: 'node',
    format: 'esm',
    minify: !WATCH,
    sourcemap: 'none',
    env: 'disable',
    define: { 'process.env.NODE_ENV': JSON.stringify(NODE_ENV) },
    plugins: [hostExternalPlugin()],
  })
  assertBuildSucceeded(result.success, result.logs, 'host bundle')
  const entry = result.outputs.find(output => output.kind === 'entry-point')
  if (entry === undefined) throw new Error('host bundle produced no entry-point output')
  const code = artifactBanner() + (await entry.text())
  writeAtomic(join(libDir, 'index.js'), code)
  return { ms: performance.now() - t0, bytes: Buffer.byteLength(code) }
}

function externalModuleNames(text: string): string[] {
  const found = new Set<string>()
  for (const pattern of [IMPORT_SPECIFIER, DECLARE_MODULE_NAME]) {
    for (const match of text.matchAll(pattern)) {
      const specifier = match[1]
      if (isBarePackage(specifier) && !isProductionDependency(specifier) && !isBuiltin(specifier)) found.add(specifier)
    }
  }
  return [...found]
}

function devTypeModuleBody(specifier: string): string {
  const resolved = Bun.resolveSync(specifier, root)
  const dtsPath = resolved.endsWith('.d.ts') ? resolved : resolved.replace(/\.[cm]?js$/, '.d.ts')
  if (!existsSync(dtsPath)) throw new Error(`devDependency type "${specifier}" has no .d.ts declaration beside ${resolved}`)
  const raw = readFileSync(dtsPath, 'utf8')
  const withoutComments = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*$/gm, '')
  if (withoutComments.match(IMPORT_SPECIFIER) !== null || /^\s*import\b/m.test(withoutComments)) {
    throw new Error(`devDependency type "${specifier}" imports other modules and cannot be emitted as a self-contained local declaration module`)
  }
  const body = withoutComments.replace(/^\s*export\s*\{\s*\}\s*;?\s*$/gm, '').trim()
  if (body === '' || !/\bexport\b/.test(body)) throw new Error(`devDependency type "${specifier}" has no exported type declarations to inline`)
  return body
}

async function buildHostDts(): Promise<{ ms: number; files: number }> {
  const t0 = performance.now()
  const result = await Bun.build({
    entrypoints: [join(root, 'src/host/index.ts')],
    root: 'src',
    target: 'node',
    format: 'esm',
    dts: true,
    minify: false,
    sourcemap: 'none',
    env: 'disable',
    plugins: [hostExternalPlugin()],
  })
  assertBuildSucceeded(result.success, result.logs, 'host declarations')

  const typesDir = join(libDir, 'types')
  const entries: Array<{ dest: string; text: string }> = []
  const leaked = new Set<string>()
  for (const artifact of result.outputs) {
    if (artifact.kind !== 'declaration') continue
    const rel = artifact.path.split(sep).join('/').replace(/^\.\//, '')
    const text = await artifact.text()
    entries.push({ dest: join(typesDir, rel), text })
    for (const spec of externalModuleNames(text)) leaked.add(spec)
  }

  const shimFileBySpec = new Map<string, string>()
  for (const [index, spec] of [...leaked].sort().entries()) {
    const shimFile = join(typesDir, `_dev-types-${index}.d.ts`)
    shimFileBySpec.set(spec, shimFile)
    writeAtomic(shimFile, `${devTypeModuleBody(spec)}\n`)
  }

  const relativeImport = (fromDir: string, spec: string): string | undefined => {
    const shimFile = shimFileBySpec.get(spec)
    if (shimFile === undefined) return undefined
    const rel = relative(fromDir, shimFile)
      .split(sep)
      .join('/')
      .replace(/\.d\.ts$/, '.js')
    return rel.startsWith('.') ? rel : `./${rel}`
  }
  let files = 0
  for (const entry of entries) {
    const fromDir = dirname(entry.dest)
    const rewritten = entry.text
      .replace(/(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"]+)\2/g, (full, prefix: string, quote: string, spec: string) => {
        const target = relativeImport(fromDir, spec)
        return target === undefined ? full : `${prefix}${quote}${target}${quote}`
      })
      .replace(/(\bdeclare\s+module\s+)(['"])([^'"]+)\2/g, (full, prefix: string, quote: string, spec: string) => {
        const target = relativeImport(fromDir, spec)
        return target === undefined ? full : `${prefix}${quote}${target}${quote}`
      })
    writeAtomic(entry.dest, rewritten)
    files++
  }
  return { ms: performance.now() - t0, files }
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
  return compiler.build(new Scanner({ sources: compiler.sources }).scan())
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

async function buildClient(): Promise<{ ms: number; bytes: number; sheets: number }> {
  const t0 = performance.now()
  const styles = new Map<string, string>()
  const clientPlugin: BunPlugin = {
    name: 'dsh-client-bun',
    setup(build) {
      build.onResolve({ filter: /\.svg\?raw$/ }, args => ({ path: filePathOf(args.path.slice(0, -'?raw'.length), args.resolveDir, args.importer), namespace: SVG_NS }))
      build.onLoad({ filter: /.*/, namespace: SVG_NS }, args => ({ contents: `export default ${JSON.stringify(readFileSync(args.path, 'utf8').trim().replace(/>\s+</g, '><'))};`, loader: 'js' }))

      build.onResolve({ filter: /\.css\?inline$/ }, args => ({ path: filePathOf(args.path.slice(0, -'?inline'.length), args.resolveDir, args.importer), namespace: CSS_NS_INLINE }))
      build.onLoad({ filter: /.*/, namespace: CSS_NS_INLINE }, args => {
        const { code } = transform({ filename: args.path, code: readFileSync(args.path), minify: true })
        return { contents: `export default ${JSON.stringify(code.toString())};`, loader: 'js' }
      })

      build.onResolve({ filter: /\.module\.css$/ }, args => ({ path: filePathOf(args.path, args.resolveDir, args.importer), namespace: CSS_NS_MODULE, sideEffects: true }))
      build.onLoad({ filter: /.*/, namespace: CSS_NS_MODULE }, args => {
        const fileId = args.path
        const { code, exports: cssExports } = transform({ filename: fileId, code: readFileSync(fileId), cssModules: { pattern: '[hash]_[local]' }, minify: true })
        const classMap: Record<string, string> = {}
        for (const [local, exp] of Object.entries(cssExports ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) classMap[local] = exp.name
        const css = code.toString()
        const relPath = relative(root, fileId).split(sep).join('/')
        styles.set(relPath, css)
        return { contents: cssModuleContents(relPath, css, classMap), loader: 'js' }
      })

      build.onResolve({ filter: /\.css$/ }, args => ({ path: filePathOf(args.path, args.resolveDir, args.importer), namespace: CSS_NS_GLOBAL, sideEffects: true }))
      build.onLoad({ filter: /.*/, namespace: CSS_NS_GLOBAL }, async args => {
        const fileId = args.path
        const raw = readFileSync(fileId)
        const bytes = basename(fileId) === TAILWIND_ENTRY ? Buffer.from(await compileTailwindSheet(fileId, raw.toString())) : raw
        const { code } = transform({ filename: fileId, code: bytes, minify: true })
        const css = code.toString()
        const relPath = relative(root, fileId).split(sep).join('/')
        styles.set(relPath, css)
        return { contents: cssModuleContents(relPath, css), loader: 'js' }
      })

      build.onResolve({ filter: /^@deepseek-ai\// }, args => {
        const specifier = args.path
        if (!requestedClientExternals.has(specifier) && !INLINE_SAFE.test(specifier) && !VENDORED_LIBRARY.test(specifier) && !GENERATED_REMOTE.test(specifier)) {
          throw new Error(
            `client bundle purity: "${specifier}" is not in the default client externals or ${pkg.name}'s dsh.client.external, an inline-safe wire layer, or a generated /remote contribution — cross-plugin value imports are forbidden`,
          )
        }
      })
      build.onResolve({ filter: /.*/ }, args => {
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
      'import.meta.env': JSON.stringify({ MODE: NODE_ENV }),
      __DSH_CTX_VERSION__: JSON.stringify(pkg.version),
      __DSH_CTX_REPO__: JSON.stringify((pkg.repository?.url ?? '').replace(/^git\+/, '').replace(/\.git$/, '')),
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
  return { ms: performance.now() - t0, bytes: Buffer.byteLength(wrapped), sheets: styles.size }
}

async function buildOnce(withDeclarations: boolean): Promise<BuildTimings> {
  const t0 = performance.now()
  const hostJs = await buildHostJs()
  const client = await buildClient()
  let dtsMs = 0
  if (withDeclarations) {
    const dts = await buildHostDts()
    dtsMs = dts.ms
  }
  return { hostJsMs: hostJs.ms, clientMs: client.ms, dtsMs, hostBytes: hostJs.bytes, clientBytes: client.bytes, sheets: client.sheets, totalMs: performance.now() - t0 }
}

async function runWatch(): Promise<void> {
  await buildOnce(false).then(stats => {
    Bun.gc(true)
    console.log(`[watch] initial build: host ${Math.round(stats.hostJsMs)}ms, client ${Math.round(stats.clientMs)}ms (${stats.sheets} sheets), total ${Math.round(stats.totalMs)}ms`)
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
    let hostMs = 0
    let clientMs = 0
    try {
      if (batch.has('host')) hostMs = (await buildHostJs()).ms
      if (batch.has('client')) clientMs = (await buildClient()).ms
      Bun.gc(true)
      console.log(`[watch] rebuilt ${[...batch].sort().join('+')}: host ${Math.round(hostMs)}ms, client ${Math.round(clientMs)}ms, total ${Math.round(performance.now() - t0)}ms`)
    } catch (error) {
      console.error('[watch] build failed:', error instanceof Error ? error.message : String(error))
    } finally {
      running = false
      syncExtraWatchers()
      if (pendingTargets.size > 0 && timer === undefined) scheduleCycle()
    }
  }

  const watchers: FSWatcher[] = [
    watch(srcDir, { recursive: true }, (_event, filename) => {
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
  syncExtraWatchers()
  const closeAll = (): void => {
    if (timer !== undefined) clearTimeout(timer)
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
  mkdirSync(libDir, { recursive: true })
  if (WATCH) {
    rmSync(join(libDir, 'index.d.ts'), { force: true })
    await runWatch()
    return
  }
  rmSync(libDir, { recursive: true, force: true })
  mkdirSync(libDir, { recursive: true })
  const stats = await buildOnce(true)
  console.log(
    `built lib/ with bun build in ${Math.round(stats.totalMs)}ms (host ${stats.hostBytes}B in ${Math.round(stats.hostJsMs)}ms + dts ${Math.round(stats.dtsMs)}ms, client ${stats.clientBytes}B in ${Math.round(stats.clientMs)}ms, ${stats.sheets} stylesheets)`,
  )
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
