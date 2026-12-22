import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isAlive } from './proc.mjs'
import { statePid } from './tmpState.mjs'

const tmpPath = fileURLToPath(new URL('../.tmp/', import.meta.url))
const stateNames = new Set(['dsh-context-watch.txt', 'dsh-web-url.txt'])

const aliveState = name => {
  const pid = statePid(name)
  return pid !== undefined && isAlive(pid)
}

mkdirSync(tmpPath, { recursive: true })
const targets = []
const kept = []
for (const entry of readdirSync(tmpPath)) {
  if (stateNames.has(entry) && aliveState(entry)) kept.push(entry)
  else targets.push(entry)
}
for (const entry of targets) console.log(`.tmp/${entry}`)
for (const entry of targets) {
  rmSync(join(tmpPath, entry), { recursive: true, force: true })
}
console.log(`Removed ${targets.length} entries from .tmp`)
console.log(`Kept ${kept.join(', ') || 'none'}`)
