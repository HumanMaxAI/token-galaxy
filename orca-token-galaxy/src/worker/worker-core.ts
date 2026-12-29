/**
 * Trusted-worker backend: refresh plus clear, single-flight concurrency,
 * fixed status/count results, and no error text or paths in any response.
 */

import type { OrcaWorkerApi } from 'orca/worker'
import {
  MANUAL_DATASET_KEY,
  MANUAL_INSIGHTS_KEY,
  autoKeysInDeleteOrder,
  clearAutoKeys,
  emptyCounts,
  isPlainObject,
  isValidTimezone,
  mergeAutoRows,
  readAutoState,
  writeAutoState,
  type AutoCounts,
  type AutoIndex,
  type AutoResultCode,
  type AutoRow,
  type AutoSource,
  type AutoStorage
} from '../data/auto-usage'
import {
  collectAutoUsage,
  type CachedFile,
  type SourceAggregateMemo,
  type SourceStatus
} from './collect'
import type { FsHooks } from './fs-access'
import { DEFAULT_LIMITS, type ReaderLimits } from './limits'

export type RefreshStatus =
  | 'ok'
  | 'no_records'
  | 'partial'
  | 'invalid_request'
  | 'cancelled'
  | 'limit_reached'
  | 'storage_failed'
  | 'storage_invalid'
  | 'unsupported'
  | 'internal'

export interface RefreshResult {
  status: RefreshStatus
  counts: AutoCounts
  sources: Record<AutoSource, SourceStatus> | null
}

export interface ClearResult {
  ok: boolean
  code?: AutoResultCode
}

export interface UsageBackendOptions {
  home: string
  timezone?: () => string
  platform?: string
  uid?: bigint | null
  limits?: Partial<ReaderLimits>
  hooks?: FsHooks
  now?: () => number
}

export interface UsageBackend {
  handleRefresh(input: unknown, signal?: AbortSignal | null): Promise<RefreshResult>
  handleClear(input: unknown): Promise<ClearResult>
  clearAllUsage(): Promise<ClearResult>
  cancelActive(): void
}

interface ActiveRun {
  promise: Promise<RefreshResult>
  cancel: () => void
  signals: Set<AbortSignal>
  unconditional: number
  hadSignal: boolean
  cleanup: Array<() => void>
  cancelled: boolean
}

export function systemTimezone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (isValidTimezone(zone)) return zone
  } catch {
    // Fall through to UTC.
  }
  return 'UTC'
}

function isValidRefreshInput(input: unknown): boolean {
  if (input === undefined) return true
  if (!isPlainObject(input)) return false
  return Object.keys(input).length === 0
}

function resultFor(
  status: RefreshStatus,
  counts: AutoCounts,
  sources: Record<AutoSource, SourceStatus> | null
): RefreshResult {
  return { status, counts, sources }
}

export function createUsageBackend(
  storage: AutoStorage,
  options: UsageBackendOptions
): UsageBackend {
  if (!options || typeof options.home !== 'string' || options.home.length === 0) {
    throw new Error('home_required')
  }
  const limits: ReaderLimits = { ...DEFAULT_LIMITS, ...(options.limits ?? {}) }
  const now = options.now ?? (() => Date.now())
  const platform = options.platform ?? process.platform
  const uid =
    options.uid !== undefined
      ? options.uid
      : typeof process.getuid === 'function'
        ? BigInt(process.getuid())
        : null
  const cache = new Map<string, CachedFile>()
  const sourceMemo = new Map<AutoSource, SourceAggregateMemo>()
  let active: ActiveRun | null = null
  let clearing = 0
  let clearInFlight: Promise<ClearResult> | null = null

  const attach = (run: ActiveRun, signal: AbortSignal | null | undefined): Promise<RefreshResult> => {
    if (!signal) {
      run.unconditional += 1
      return run.promise
    }
    if (signal.aborted) {
      return Promise.resolve(resultFor('cancelled', emptyCounts(), null))
    }
    run.hadSignal = true
    run.signals.add(signal)
    const onAbort = (): void => {
      run.signals.delete(signal)
      if (run.hadSignal && run.signals.size === 0 && run.unconditional === 0) {
        run.cancel()
      }
    }
    signal.addEventListener('abort', onAbort, { once: true })
    run.cleanup.push(() => {
      signal.removeEventListener('abort', onAbort)
    })
    return run.promise
  }

  const startRun = (): ActiveRun => {
    let cancelState = { cancelled: false }
    const promise = (async (): Promise<RefreshResult> => {
      try {
        if (platform === 'win32') {
          return resultFor('unsupported', emptyCounts(), null)
        }
        const existing = await readAutoState(storage)
        if (!existing.ok) {
          return resultFor(existing.code as RefreshStatus, emptyCounts(), null)
        }
        let previousIndex: AutoIndex | null = null
        let previousRows: AutoRow[] = []
        let timezone: string
        if (existing.state) {
          previousIndex = existing.state.index
          previousRows = existing.state.rows
          timezone = existing.state.index.timezone
        } else {
          const proposed = options.timezone ? options.timezone() : systemTimezone()
          timezone = isValidTimezone(proposed) ? proposed : 'UTC'
        }
        const startNow = now()
        const collected = await collectAutoUsage({
          home: options.home,
          timezone,
          nowMs: startNow,
          clockNow: now,
          uid,
          limits,
          hooks: options.hooks,
          isCancelled: () => cancelState.cancelled,
          cache,
          sourceMemo
        })
        if (!collected.ok) {
          if (collected.code === 'cancelled') {
            return resultFor('cancelled', collected.counts, collected.sources)
          }
          if (collected.code === 'limit_reached') {
            return resultFor('limit_reached', collected.counts, collected.sources)
          }
          if (collected.code === 'unsupported') {
            return resultFor('unsupported', collected.counts, collected.sources)
          }
          if (collected.code === 'storage_invalid') {
            return resultFor('storage_invalid', collected.counts, collected.sources)
          }
          return resultFor('internal', collected.counts, collected.sources)
        }
        if (cancelState.cancelled || clearing > 0) {
          return resultFor('cancelled', collected.counts, collected.sources)
        }
        if (!collected.allSourcesFinished && !collected.completedWithFiles) {
          // Nothing was fully read and saved this round (e.g. a very short
          // timeout hit on the first source): keep storage byte-for-byte
          // unchanged while retaining already parsed files in memory cache.
          return resultFor('partial', collected.counts, collected.sources)
        }
        const mergedRows = mergeAutoRows(previousRows, collected.rows)
        const written = await writeAutoState(storage, {
          rows: mergedRows,
          timezone,
          updatedAt: startNow,
          counts: collected.counts,
          previous: previousIndex
        })
        if (!written.ok) {
          return resultFor(
            written.code === 'storage_failed' ? 'storage_failed' : 'internal',
            collected.counts,
            collected.sources
          )
        }
        let status: RefreshStatus = 'ok'
        if (mergedRows.length === 0) status = 'no_records'
        else if (
          collected.sources['claude-code'] === 'partial' ||
          collected.sources.codex === 'partial' ||
          collected.sources.deepseek === 'partial' ||
          collected.sources['claude-code'] === 'unreadable' ||
          collected.sources.codex === 'unreadable' ||
          collected.sources.deepseek === 'unreadable'
        ) {
          status = 'partial'
        }
        return resultFor(status, collected.counts, collected.sources)
      } catch {
        return resultFor('internal', emptyCounts(), null)
      }
    })()
    const run: ActiveRun = {
      promise: Promise.resolve(resultFor('internal', emptyCounts(), null)),
      cancel: () => {
        cancelState.cancelled = true
      },
      signals: new Set<AbortSignal>(),
      unconditional: 0,
      hadSignal: false,
      cleanup: [],
      cancelled: false
    }
    const wrapped = promise.then((result) => {
      for (const cleanup of run.cleanup) {
        try {
          cleanup()
        } catch {
          // Listeners are best effort.
        }
      }
      if (active === run) active = null
      return result
    })
    run.promise = wrapped
    active = run
    return run
  }

  const handleRefresh = async (
    input: unknown,
    signal?: AbortSignal | null
  ): Promise<RefreshResult> => {
    if (!isValidRefreshInput(input)) {
      return resultFor('invalid_request', emptyCounts(), null)
    }
    if (clearing > 0) {
      return resultFor('cancelled', emptyCounts(), null)
    }
    if (active) return attach(active, signal)
    if (signal && signal.aborted) {
      return resultFor('cancelled', emptyCounts(), null)
    }
    const run = startRun()
    return attach(run, signal)
  }

  const cancelActive = (): void => {
    if (active) active.cancel()
  }

  const performClear = async (): Promise<ClearResult> => {
    clearing += 1
    try {
      while (active) {
        const run = active
        run.cancel()
        try {
          await run.promise
        } catch {
          // The refresh always maps errors to a result.
        }
        if (active === run) break
      }
      cache.clear()
      sourceMemo.clear()
      let keys: string[]
      try {
        keys = await storage.keys()
      } catch {
        return { ok: false, code: 'storage_failed' }
      }
      const ordered = [
        ...autoKeysInDeleteOrder(keys),
        ...keys.filter((key) => key === MANUAL_DATASET_KEY || key === MANUAL_INSIGHTS_KEY)
      ]
      let failed = false
      for (const key of ordered) {
        try {
          await storage.delete(key)
        } catch {
          failed = true
        }
      }
      const autoClear = await clearAutoKeys(storage)
      if (!autoClear.ok) failed = true
      return failed ? { ok: false, code: 'storage_failed' } : { ok: true }
    } finally {
      clearing -= 1
    }
  }

  // One clear deletes the saved keys. A second clear started while that delete
  // is still running shares the same result, so it cannot remove part of a
  // refresh that begins after the first clear has already finished.
  const clearAllUsage = (): Promise<ClearResult> => {
    if (clearInFlight) return clearInFlight
    const run = performClear()
    clearInFlight = run
    return run.finally(() => {
      if (clearInFlight === run) clearInFlight = null
    })
  }

  const handleClear = (input: unknown): Promise<ClearResult> => {
    if (!isValidRefreshInput(input)) {
      return Promise.resolve({ ok: false, code: 'invalid_request' })
    }
    return clearAllUsage()
  }

  return { handleRefresh, handleClear, clearAllUsage, cancelActive }
}

export function createUsageWorker(
  orca: OrcaWorkerApi,
  options: UsageBackendOptions & { storage?: AutoStorage }
): { backend: UsageBackend; register: () => void } {
  const storage: AutoStorage = options.storage ?? createOrcaStorage(orca)
  const backend = createUsageBackend(storage, options)
  return {
    backend,
    register: () => {
      orca.panels.handle('usage.refresh', async (input, context) => {
        const signal = context && context.signal ? context.signal : null
        return backend.handleRefresh(input, signal)
      })
      orca.panels.handle('usage.clear', async (input) => {
        return backend.handleClear(input)
      })
    }
  }
}

export function createOrcaStorage(orca: OrcaWorkerApi): AutoStorage {
  return {
    get: (key) => orca.storage.get(key),
    set: (key, value) => orca.storage.set(key, value as never),
    delete: (key) => orca.storage.delete(key),
    keys: () => orca.storage.keys()
  }
}
