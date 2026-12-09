import { vi } from 'vitest'
import { valueReply } from '../helpers/fetch'

export function stubVersion(latest: string): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(() => Promise.resolve(valueReply({ ready: true, failed: false, checkedAt: 1, current: '1.0.0', latest })))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}
