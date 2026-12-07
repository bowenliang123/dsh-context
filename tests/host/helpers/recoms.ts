import { setRecomFetcher } from '../../../src/host/recoms'
import { DEFAULT_RECOM } from '../../../src/shared/recoms'

export function stubRecoms(): void {
  setRecomFetcher(async () => new Response(JSON.stringify([DEFAULT_RECOM]), {
    headers: { 'content-type': 'application/json' },
  }))
}
