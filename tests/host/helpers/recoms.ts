import {setRecomFetcher} from '../../../src/host/recoms'

export function stubRecoms(): void {
  setRecomFetcher(async () => new Response(null, {status: 503}))
}
