import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const tmpPath = fileURLToPath(new URL('../.tmp/', import.meta.url))
const keep = new Set(['dsh-context-watch.txt', 'dsh-web-url.txt'])

mkdirSync(tmpPath, { recursive: true })
let removed = 0
for (const entry of readdirSync(tmpPath)) {
  if (keep.has(entry)) continue
  rmSync(join(tmpPath, entry), { recursive: true, force: true })
  removed += 1
}
console.log(`removed ${removed} entries from .tmp; kept ${[...keep].join(', ')}`)
