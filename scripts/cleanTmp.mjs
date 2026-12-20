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
let removed = 0
const kept = []
for (const entry of readdirSync(tmpPath)) {
  if (stateNames.has(entry) && aliveState(entry)) {
    kept.push(entry)
    continue
  }
  rmSync(join(tmpPath, entry), { recursive: true, force: true })
  removed += 1
}
console.log(`removed ${removed} entries from .tmp; kept ${kept.join(', ') || 'none'}`)
