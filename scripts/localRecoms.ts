import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {recomsOfPayload, type Recom} from '../src/shared/recoms'
import {watchLog} from './watchLog.mjs'

export const LOCAL_RECOMS_ENV = 'DSH_CONTEXT_RECOMS_FILE'

export function localRecomsPath(root: string, env: Record<string, string | undefined>): string {
  const configured = env[LOCAL_RECOMS_ENV]?.trim()
  return resolve(root, configured ? configured : 'data/recoms.json')
}

export function readLocalRecoms(filePath: string): Recom[] {
  let payload: unknown
  try {
    payload = JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''))
  } catch (error) {
    watchLog('warn', `cannot read local recoms from ${filePath}: ${error instanceof Error ? error.message : String(error)}`)
    return []
  }
  const entries = Array.isArray(payload) ? payload : [payload]
  const recoms = recomsOfPayload(entries)
  if (recoms.length === 0) watchLog('warn', `local recoms ${filePath} has no valid entries; expected one entry object or a non-empty array`)
  else if (recoms.length !== entries.length) watchLog('warn', `local recoms ${filePath}: skipped ${entries.length - recoms.length} invalid entries`)
  return recoms
}
