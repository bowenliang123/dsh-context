import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'

export async function withTempHome<T>(prefix: string, body: (home: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join('.tmp', prefix))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    return await body(home)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
}
