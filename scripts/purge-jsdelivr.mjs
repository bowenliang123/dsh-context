import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2).filter(arg => arg !== '--')

if (args.length === 0) {
  console.error('usage: pnpm jsdelivr:purge <path>...')
  process.exit(1)
}

const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const repository = typeof manifest.repository === 'string' ? manifest.repository : (manifest.repository?.url ?? '')
const repoMatch = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/u.exec(repository)
if (!repoMatch) {
  console.error(`cannot resolve a GitHub repository from package.json repository: ${repository || '(missing)'}`)
  process.exit(1)
}
const [, owner, repo] = repoMatch
const ref = 'main'

let failed = false
for (const arg of args) {
  const absolute = path.resolve(root, arg)
  const relative = path.relative(root, absolute)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    console.error(`outside the repository: ${arg}`)
    failed = true
    continue
  }
  let isFile = false
  try {
    isFile = statSync(absolute, { throwIfNoEntry: false })?.isFile() === true
  } catch {}
  if (!isFile) {
    console.error(`not a file: ${arg}`)
    failed = true
    continue
  }
  const file = relative.split(path.sep).join('/')
  const endpoint = `https://purge.jsdelivr.net/gh/${owner}/${repo}@${ref}/${file.split('/').map(encodeURIComponent).join('/')}`
  let response
  try {
    response = await fetch(endpoint, { headers: { accept: 'application/json' } })
  } catch (error) {
    console.error(`purge failed for ${file}: ${error.message}`)
    failed = true
    continue
  }
  let text = ''
  try {
    text = await response.text()
  } catch (error) {
    console.error(`purge failed for ${file}: ${error.message}`)
    failed = true
    continue
  }
  let payload
  try {
    payload = JSON.parse(text)
  } catch {}
  const result = Object.values(payload?.paths ?? {})[0]
  const providers = Object.entries(result?.providers ?? {})
  const cleared = response.ok && payload?.status === 'finished' && providers.length > 0 && providers.every(([, ok]) => ok === true)
  if (cleared) {
    console.log(`purged ${file} (${providers.map(([provider, ok]) => `${provider}=${ok}`).join(', ')})`)
  } else {
    console.error(`purge failed for ${file}: HTTP ${response.status}${payload?.status ? `, status ${payload.status}` : ''}${result?.throttled ? ', throttled' : ''}`)
    if (!payload) console.error(text)
    failed = true
  }
}
if (failed) process.exit(1)
