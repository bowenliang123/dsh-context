import { getHeapStatistics } from 'node:v8'

export interface HeapReading {
  used: number
  limit: number
}

export interface ColdRunOptions {
  priority?: 'foreground' | 'background'
  signal?: AbortSignal
  waitTimeoutMs?: number
  runTimeoutMs?: number
}

export type ColdRunResult<T> = { kind: 'value'; value: T } | { kind: 'busy'; reason: 'queue' | 'heap' | 'timeout'; stage?: 'wait' | 'run' } | { kind: 'aborted' } | { kind: 'error'; error: unknown }

export interface ColdReadOptions {
  priority?: 'foreground' | 'background'
}

export interface ColdReadGate {
  admit<T>(read: () => Promise<T>, options?: ColdReadOptions): Promise<T | undefined>
  run<T>(read: (signal: AbortSignal) => Promise<T>, options?: ColdRunOptions): Promise<ColdRunResult<T>>
}

export interface ColdReadGateOptions {
  maxConcurrent?: number
  maxForegroundWaiting?: number
  maxBackgroundWaiting?: number
  legacyMaxWaiting?: number
  maxTotalWaiting?: number
  runForegroundBoost?: boolean
  maxConsecutiveRunFg?: number
}

interface BaseJob {
  phase: 'queued' | 'running' | 'done'
  priority: 'foreground' | 'background'
  read: (signal: AbortSignal) => Promise<unknown>
  controller: AbortController
  callerSettled: boolean
  externalAborted: boolean
  timedOut: boolean
  waitTimer?: ReturnType<typeof setTimeout>
  runTimer?: ReturnType<typeof setTimeout>
  resolve: (value: unknown) => void
}

interface LegacyJob extends BaseJob {
  mode: 'legacy'
  reject: (error: unknown) => void
}

interface RunJob extends BaseJob {
  mode: 'run'
  runTimeoutMs?: number
  externalSignal?: AbortSignal
  onAbort?: () => void
}

type ColdJob = LegacyJob | RunJob

const HIGH_WATER = 2 / 3

export function v8HeapReading(): HeapReading {
  const stats = getHeapStatistics()
  return { used: stats.used_heap_size, limit: stats.heap_size_limit }
}

export function heapHasHeadroom(reading: () => HeapReading): boolean {
  try {
    const { used, limit } = reading()
    if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) return true
    return used < limit * HIGH_WATER
  } catch {
    return true
  }
}

function positiveInt(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? Math.max(1, Math.floor(value)) : fallback
}

function nonNegativeInt(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback
}

function timeoutMsOrUndefined(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined
}

function burstLimitOf(value: number | undefined): number {
  if (value === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY
  return positiveInt(value, 4)
}

export function makeColdReadGate(reading: () => HeapReading = v8HeapReading, options: ColdReadGateOptions = {}): ColdReadGate {
  const maxConcurrent = positiveInt(options.maxConcurrent, 1)
  const maxForegroundWaiting = nonNegativeInt(options.maxForegroundWaiting, 128)
  const maxBackgroundWaiting = nonNegativeInt(options.maxBackgroundWaiting, 64)
  const legacyMaxWaiting = nonNegativeInt(options.legacyMaxWaiting, 64)
  const maxTotalWaiting = nonNegativeInt(options.maxTotalWaiting, 256)
  const runForegroundBoost = options.runForegroundBoost ?? true
  const maxConsecutiveRunFg = burstLimitOf(options.maxConsecutiveRunFg)

  const queue: ColdJob[] = []
  let runningCount = 0
  let legacyWaiting = 0
  let runFgWaiting = 0
  let runBgWaiting = 0
  let consecutiveRunFg = 0

  const cleanupCaller = (job: ColdJob): void => {
    if (job.mode !== 'run') return
    if (job.runTimer !== undefined) {
      clearTimeout(job.runTimer)
      job.runTimer = undefined
    }
    if (job.onAbort !== undefined && job.externalSignal !== undefined) {
      job.externalSignal.removeEventListener('abort', job.onAbort)
      job.onAbort = undefined
    }
  }

  const resolveCaller = (job: ColdJob, value: unknown): void => {
    if (job.callerSettled) return
    job.callerSettled = true
    cleanupCaller(job)
    job.resolve(value)
  }

  const rejectCaller = (job: LegacyJob, error: unknown): void => {
    if (job.callerSettled) return
    job.callerSettled = true
    cleanupCaller(job)
    job.reject(error)
  }

  const leaveQueue = (job: ColdJob, nextPhase: 'running' | 'done'): boolean => {
    if (job.phase !== 'queued') return false
    const idx = queue.indexOf(job)
    if (idx < 0) return false
    queue.splice(idx, 1)
    job.phase = nextPhase
    if (job.mode === 'legacy') legacyWaiting -= 1
    else if (job.priority === 'foreground') runFgWaiting -= 1
    else runBgWaiting -= 1
    if (job.waitTimer !== undefined) {
      clearTimeout(job.waitTimer)
      job.waitTimer = undefined
    }
    return true
  }

  const executeJob = async (job: ColdJob): Promise<void> => {
    try {
      const value = await job.read(job.controller.signal)
      if (job.mode === 'legacy') resolveCaller(job, value)
      else if (job.externalAborted) resolveCaller(job, { kind: 'aborted' })
      else if (job.timedOut) resolveCaller(job, { kind: 'busy', reason: 'timeout' })
      else resolveCaller(job, { kind: 'value', value })
    } catch (error) {
      if (job.mode === 'legacy') rejectCaller(job, error)
      else if (job.externalAborted) resolveCaller(job, { kind: 'aborted' })
      else if (job.timedOut) resolveCaller(job, { kind: 'busy', reason: 'timeout' })
      else resolveCaller(job, { kind: 'error', error })
    } finally {
      if (job.phase === 'running') job.phase = 'done'
      cleanupCaller(job)
      runningCount -= 1
      pump()
    }
  }

  const pump = (): void => {
    while (runningCount < maxConcurrent) {
      if (queue.length === 0) return
      let runFgIdx = -1
      let legacyFgIdx = -1
      let firstFgIdx = -1
      for (let i = 0; i < queue.length; i++) {
        const item = queue[i]
        if (item.priority !== 'background') {
          if (firstFgIdx === -1) firstFgIdx = i
          if (item.mode === 'run') {
            if (runFgIdx === -1) runFgIdx = i
          } else if (legacyFgIdx === -1) {
            legacyFgIdx = i
          }
        }
      }
      let idx: number
      if (!runForegroundBoost) {
        idx = firstFgIdx >= 0 ? firstFgIdx : 0
      } else if (runFgIdx >= 0 && (legacyFgIdx < 0 || consecutiveRunFg < maxConsecutiveRunFg)) {
        idx = runFgIdx
      } else if (legacyFgIdx >= 0) {
        idx = legacyFgIdx
      } else {
        idx = 0
      }
      const job = queue[idx]
      leaveQueue(job, 'running')
      if (!heapHasHeadroom(reading)) {
        job.phase = 'done'
        resolveCaller(job, job.mode === 'legacy' ? undefined : { kind: 'busy', reason: 'heap' })
        continue
      }
      if (job.callerSettled) {
        job.phase = 'done'
        cleanupCaller(job)
        continue
      }
      runningCount += 1
      if (job.mode === 'run' && job.priority === 'foreground') {
        consecutiveRunFg += 1
      } else {
        consecutiveRunFg = 0
      }
      if (job.mode === 'run' && job.runTimeoutMs !== undefined) {
        const runMs = job.runTimeoutMs
        job.runTimer = setTimeout(() => {
          job.runTimer = undefined
          if (job.callerSettled) return
          job.timedOut = true
          job.controller.abort()
          resolveCaller(job, { kind: 'busy', reason: 'timeout', stage: 'run' })
        }, runMs)
        ;(job.runTimer as { unref?: () => void }).unref?.()
      }
      void executeJob(job)
    }
  }

  return {
    admit<T>(read: () => Promise<T>, options: ColdReadOptions = {}): Promise<T | undefined> {
      return new Promise<T | undefined>((resolve, reject) => {
        if (queue.length >= maxTotalWaiting || legacyWaiting >= legacyMaxWaiting) {
          resolve(undefined)
          return
        }
        const job: LegacyJob = {
          mode: 'legacy',
          phase: 'queued',
          priority: options.priority ?? 'foreground',
          read,
          controller: new AbortController(),
          callerSettled: false,
          externalAborted: false,
          timedOut: false,
          resolve: value => {
            resolve(value as T | undefined)
          },
          reject,
        }
        queue.push(job)
        legacyWaiting += 1
        pump()
      })
    },
    run<T>(read: (signal: AbortSignal) => Promise<T>, options: ColdRunOptions = {}): Promise<ColdRunResult<T>> {
      const priority = options.priority ?? 'foreground'
      const externalSignal = options.signal
      if (externalSignal?.aborted === true) return Promise.resolve({ kind: 'aborted' })
      if (queue.length >= maxTotalWaiting) return Promise.resolve({ kind: 'busy', reason: 'queue' })
      if (priority === 'foreground') {
        if (runFgWaiting >= maxForegroundWaiting) return Promise.resolve({ kind: 'busy', reason: 'queue' })
      } else if (runBgWaiting >= maxBackgroundWaiting) return Promise.resolve({ kind: 'busy', reason: 'queue' })

      return new Promise<ColdRunResult<T>>(resolve => {
        const runTimeoutMs = timeoutMsOrUndefined(options.runTimeoutMs)
        const waitTimeoutMs = timeoutMsOrUndefined(options.waitTimeoutMs)
        const job: RunJob = {
          mode: 'run',
          phase: 'queued',
          priority,
          read,
          controller: new AbortController(),
          callerSettled: false,
          externalAborted: false,
          timedOut: false,
          runTimeoutMs,
          ...(externalSignal === undefined ? {} : { externalSignal }),
          resolve: value => {
            resolve(value as ColdRunResult<T>)
          },
        }
        queue.push(job)
        if (priority === 'foreground') runFgWaiting += 1
        else runBgWaiting += 1
        const onAbort = (): void => {
          if (job.phase === 'queued') {
            if (leaveQueue(job, 'done')) resolveCaller(job, { kind: 'aborted' })
          } else if (job.phase === 'running') {
            job.externalAborted = true
            job.controller.abort()
            resolveCaller(job, { kind: 'aborted' })
          }
        }
        job.onAbort = onAbort
        if (externalSignal !== undefined) externalSignal.addEventListener('abort', onAbort, { once: true })
        if (waitTimeoutMs !== undefined) {
          job.waitTimer = setTimeout(() => {
            if (leaveQueue(job, 'done')) resolveCaller(job, { kind: 'busy', reason: 'timeout', stage: 'wait' })
          }, waitTimeoutMs)
          ;(job.waitTimer as { unref?: () => void }).unref?.()
        }
        pump()
      })
    },
  }
}
