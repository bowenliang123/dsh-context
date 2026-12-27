import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {ancestorPids, findPids, supervise, terminatePids} from './proc.mjs'
import {cleanStateOnSignal, removeState, stateHeader, writeState} from './tmpState.mjs'
import {watchLog} from './watchLog.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const buildEntry = path.join(root, 'scripts', 'build.ts')

if (!existsSync(buildEntry)) {
  watchLog('error', 'scripts/build.ts is missing')
  process.exit(1)
}

const stateName = 'dsh-context-watch.txt'
const separator = '[\\\\/]'
const trimmedRoot = root.replace(/[\\/]+$/, '')
const rootParts = trimmedRoot
  .split(/[\\/]+/)
  .filter(Boolean)
  .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
const rootPattern = `${trimmedRoot.startsWith('/') && rootParts.length > 0 ? separator : ''}${rootParts.join(separator)}`
const pattern = `${rootPattern}${separator}scripts${separator}build\\.ts"? --watch`

let stale = []
try {
  const ownPids = ancestorPids()
  stale = findPids(pattern).filter(pid => !ownPids.has(pid))
} catch (error) {
  watchLog('warn', `could not scan for stale watch instances: ${error.message}`)
}
for (const pid of stale) watchLog('log', `killing stale watch (pid ${pid})`)
await terminatePids(stale)
removeState(stateName)

const startedAt = new Date()
const child = spawn(process.execPath, [buildEntry, '--watch'], {cwd: root, stdio: 'inherit'})
const watcherPid = child.pid
if (watcherPid !== undefined) writeState(stateName, stateHeader(watcherPid, startedAt))
const cleanup = cleanStateOnSignal(stateName, watcherPid)
child.on('exit', cleanup)
supervise(child)
