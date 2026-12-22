import { afterEach, vi } from 'vitest'
import { resetTimelineDetailStores } from '../../src/client/timelineSource'

afterEach(() => {
  resetTimelineDetailStores()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
