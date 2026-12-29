/**
 * One full refresh: discover fixed files, stream them with limits, keep an
 * in-memory incremental cache, and aggregate daily tokens and summaries by
 * source and model.
 *
 * Explicit cancellation (panel closed / clear data) aborts the whole refresh
 * without writing. A per-source or whole-refresh budget limit aborts only the
 * unfinished source: fully read sources are still returned and saved, while
 * files already read stay in the in-memory cache so the next refresh continues
 * incrementally.
 */

import {
  MAX_AUTO_ROWS_PER_SOURCE,
  emptyCounts,
  freshDateLimit,
  type AutoCounts,
  type AutoResultCode,
  type AutoRow,
  type AutoSource
} from '../data/auto-usage'
import {
  aggregateClaude,
  aggregateCodex,
  aggregateDeepseek,
  type AggregateResult,
  type FileParseEntry
} from './aggregate'
import { discoverFiles, emptySourceDiscoveryMap, type DiscoveryResult } from './discover'
import {
  fstatFile,
  isWithinRoot,
  lstatPath,
  openReadOnlyFile,
  realpathPath,
  type FsHooks
} from './fs-access'
import { readLinesFromHandle } from './line-reader'
import type { ReaderLimits } from './limits'
import { parsedRecordCount, parserFor, releaseParsedRecords, type ParseFileResult } from './parsers'

export type SourceStatus = 'ok' | 'missing' | 'partial' | 'unreadable' | 'aborted'

export interface CachedFile {
  identity: string
  result: ParseFileResult
}

export interface SourceAggregateMemo {
  signature: string
  rows: AutoRow[]
  duplicates: number
  recordsSkipped: number
  modelsUnknown: number
}

export interface CollectOptions {
  home: string
  timezone: string
  nowMs: number
  clockNow: () => number
  uid: bigint | null
  limits: ReaderLimits
  hooks?: FsHooks
  isCancelled: () => boolean
  cache: Map<string, CachedFile>
  sourceMemo?: Map<AutoSource, SourceAggregateMemo>
}

export interface CollectSuccess {
  ok: true
  code: 'ok'
  counts: AutoCounts
  sources: Record<AutoSource, SourceStatus>
  rows: AutoRow[]
  allSourcesFinished: boolean
  completedSources: AutoSource[]
  completedWithFiles: boolean
}

export interface CollectFailure {
  ok: false
  code: AutoResultCode
  counts: AutoCounts
  sources: Record<AutoSource, SourceStatus>
  rows: AutoRow[]
}

export type CollectResult = CollectSuccess | CollectFailure

const ALL_SOURCES: readonly AutoSource[] = ['claude-code', 'codex', 'deepseek']

function sourceStatusFromDiscovery(
  discovery: DiscoveryResult,
  source: AutoSource,
  abortedSource: boolean
): SourceStatus {
  if (abortedSource) return 'unreadable'
  const state = discovery.sources[source]
  if (state.aborted) return 'unreadable'
  if (state.foundRoots === 0) {
    return state.missingRoots > 0 ? 'missing' : 'unreadable'
  }
  if (state.unreadable > 0) return 'partial'
  return 'ok'
}

export async function collectAutoUsage(options: CollectOptions): Promise<CollectResult> {
  const { home, timezone, nowMs, clockNow, uid, limits, hooks, isCancelled, cache } =
    options
  const sourceMemo = options.sourceMemo ?? new Map<AutoSource, SourceAggregateMemo>()
  const counts = emptyCounts()
  const sources = emptySourceDiscoveryMap()
  const statuses: Record<AutoSource, SourceStatus> = {
    'claude-code': 'missing',
    codex: 'missing',
    deepseek: 'missing'
  }
  const entriesBySource: Record<AutoSource, FileParseEntry[]> = {
    'claude-code': [],
    codex: [],
    deepseek: []
  }
  const completedSources: AutoSource[] = []
  const collectedRows: AutoRow[] = []
  const deadlineAt = clockNow() + limits.maxRefreshMs
  const overDeadline = (): boolean => clockNow() > deadlineAt
  const maxDate = freshDateLimit(nowMs, timezone)
  let allSourcesFinished = true
  let budgetExhausted = false

  const failure = (code: AutoResultCode): CollectFailure => {
    if (code === 'limit_reached') {
      for (const source of ALL_SOURCES) {
        if (statuses[source] === 'ok' || statuses[source] === 'partial') {
          statuses[source] = 'unreadable'
        }
      }
    }
    return { ok: false, code, counts, sources: statuses, rows: [] }
  }

  const discovery = await discoverFiles({
    home,
    limits,
    uid,
    hooks,
    isCancelled
  })
  counts.rootsFound = discovery.rootsFound
  counts.rootsMissing = discovery.rootsMissing
  counts.rootsSkipped = discovery.rootsSkipped
  for (const source of ALL_SOURCES) {
    sources[source] = discovery.sources[source]
    statuses[source] = sourceStatusFromDiscovery(discovery, source, false)
  }
  counts.filesFound = discovery.candidates.length
  for (const source of ALL_SOURCES) {
    counts.filesSkipped += sources[source].skipped
    counts.filesUnreadable += sources[source].unreadable
  }
  if (!discovery.ok) {
    if (isCancelled() || discovery.code === 'cancelled') {
      return failure('cancelled')
    }
    return failure('internal')
  }

  const candidatesBySource: Record<AutoSource, typeof discovery.candidates> = {
    'claude-code': [],
    codex: [],
    deepseek: []
  }
  for (const candidate of discovery.candidates) {
    candidatesBySource[candidate.source].push(candidate)
  }

  const seenInodes = new Set<string>()
  const seenCacheKeys = new Set<string>()
  const budget = {
    decompressedBytes: 0,
    deadlineAt,
    clockNow,
    isCancelled
  }

  const markUnfinished = (source: AutoSource): void => {
    statuses[source] = 'unreadable'
    allSourcesFinished = false
    counts.sourcesAborted += 1
  }

  // Process sources in a fixed order so a time limit leaves already finished
  // sources saved while later sources are marked unreadable.
  for (const source of ALL_SOURCES) {
    if (isCancelled()) return failure('cancelled')
    if (sources[source].aborted) {
      markUnfinished(source)
      continue
    }
    const candidates = candidatesBySource[source]
    if (budgetExhausted && candidates.length > 0) {
      markUnfinished(source)
      continue
    }
    let sourceFinished = true
    let recordLimited = false
    let sourceRecords = 0
    for (const candidate of candidates) {
      if (isCancelled()) return failure('cancelled')
      const lstat = candidate.lstat
      const inodeKey = `${lstat.dev}:${lstat.ino}`
      if (seenInodes.has(inodeKey)) {
        counts.filesSkipped += 1
        continue
      }
      seenInodes.add(inodeKey)
      const identity = `${lstat.dev}:${lstat.ino}:${lstat.size}:${lstat.mtimeNs}:${lstat.ctimeNs}`
      const cacheKey = `${candidate.source}:${lstat.dev}:${lstat.ino}`
      const cached = cache.get(cacheKey)
      if (cached && cached.identity === identity) {
        seenCacheKeys.add(cacheKey)
        counts.filesCached += 1
        sourceRecords += parsedRecordCount(cached.result)
        if (sourceRecords > limits.maxRecordsPerSource) {
          recordLimited = true
          sourceFinished = false
          break
        }
        entriesBySource[source].push({
          fileKey: inodeKey,
          result: cached.result
        })
        continue
      }

      if (overDeadline()) {
        sourceFinished = false
        break
      }
      const opened = await openReadOnlyFile(candidate.path, hooks)
      if (!opened.ok) {
        counts.filesUnreadable += 1
        sources[source].unreadable += 1
        continue
      }
      const handle = opened.handle
      try {
        const fstat = await fstatFile(handle)
        if (!fstat) {
          counts.filesUnreadable += 1
          sources[source].unreadable += 1
          continue
        }
        if (!fstat.isFile()) {
          counts.filesSkipped += 1
          continue
        }
        if (fstat.dev !== lstat.dev || fstat.ino !== lstat.ino) {
          counts.filesSkipped += 1
          continue
        }
        const resolved = await realpathPath(candidate.path)
        if (!resolved.ok || !isWithinRoot(candidate.rootReal, resolved.path)) {
          counts.filesSkipped += 1
          continue
        }
        const realStat = await lstatPath(resolved.path, hooks)
        if (
          !realStat.ok ||
          realStat.stats.dev !== fstat.dev ||
          realStat.stats.ino !== fstat.ino ||
          !realStat.stats.isFile()
        ) {
          counts.filesSkipped += 1
          continue
        }

        const parser = parserFor(candidate.source)
        const result = parser.create()
        let stopForRecords = false
        const read = await readLinesFromHandle({
          handle,
          size: fstat.size,
          compressed: candidate.compressed,
          limits,
          budget,
          onLine: (text, lineNumber) => {
            const before = parsedRecordCount(result)
            parser.parse(result, text, lineNumber, { timezone, nowMs, maxDate })
            sourceRecords += parsedRecordCount(result) - before
            if (sourceRecords > limits.maxRecordsPerSource) stopForRecords = true
          },
          onOversizedLine: () => {
            counts.linesSkipped += 1
          },
          shouldStop: () => stopForRecords
        })
        if (!read.ok) {
          if (read.code === 'cancelled') return failure('cancelled')
          if (read.code === 'record_limit') {
            releaseParsedRecords(result)
            recordLimited = true
            sourceFinished = false
            break
          }
          if (read.code === 'limit_reached') {
            budgetExhausted = true
            sourceFinished = false
            break
          }
          if (read.code === 'unsupported') return failure('unsupported')
          if (read.code === 'file_too_large') {
            counts.filesOversized += 1
            counts.filesSkipped += 1
            continue
          }
          counts.filesUnreadable += 1
          sources[source].unreadable += 1
          continue
        }
        counts.linesSkipped += result.linesSkipped
        counts.recordsSkipped += result.recordsSkipped
        counts.filesRead += 1
        cache.set(cacheKey, { identity, result })
        seenCacheKeys.add(cacheKey)
        entriesBySource[source].push({ fileKey: inodeKey, result })
      } finally {
        try {
          await handle.close()
        } catch {
          // The stream may already have closed the handle.
        }
      }
    }

    if (!sourceFinished) {
      if (recordLimited) {
        statuses[source] = 'partial'
        allSourcesFinished = false
      } else {
        markUnfinished(source)
      }
      if (isCancelled()) return failure('cancelled')
      continue
    }

    const sourceState = discovery.sources[source]
    const signature =
      candidates
        .map(
          (candidate) =>
            `${candidate.lstat.dev}:${candidate.lstat.ino}:${candidate.lstat.size}:${candidate.lstat.mtimeNs}:${candidate.lstat.ctimeNs}`
        )
        .join(';') +
      '|' +
      entriesBySource[source].map((entry) => entry.fileKey).join(';') +
      '|' +
      String(sourceState.skipped) +
      '|' +
      String(sourceState.unreadable)
    const memo = sourceMemo.get(source)
    if (memo && memo.signature === signature) {
      collectedRows.push(...memo.rows)
      counts.duplicates += memo.duplicates
      counts.recordsSkipped += memo.recordsSkipped
      counts.modelsUnknown += memo.modelsUnknown
      statuses[source] = sourceStatusFromDiscovery(discovery, source, false)
      completedSources.push(source)
      continue
    }

    const beforeDuplicates = counts.duplicates
    const beforeRecordsSkipped = counts.recordsSkipped
    const beforeModelsUnknown = counts.modelsUnknown
    let aggregate: AggregateResult
    if (source === 'claude-code') {
      aggregate = aggregateClaude(entriesBySource[source], counts)
    } else if (source === 'codex') {
      aggregate = aggregateCodex(entriesBySource[source], counts)
    } else {
      aggregate = aggregateDeepseek(entriesBySource[source], counts)
    }
    if (!aggregate.ok) {
      if (aggregate.code === 'limit_reached') {
        markUnfinished(source)
        continue
      }
      return failure('internal')
    }
    const perSource = aggregate.rows.length
    if (perSource > MAX_AUTO_ROWS_PER_SOURCE) {
      markUnfinished(source)
      continue
    }
    collectedRows.push(...aggregate.rows)
    sourceMemo.set(source, {
      signature,
      rows: aggregate.rows,
      duplicates: counts.duplicates - beforeDuplicates,
      recordsSkipped: counts.recordsSkipped - beforeRecordsSkipped,
      modelsUnknown: counts.modelsUnknown - beforeModelsUnknown
    })
    statuses[source] = sourceStatusFromDiscovery(discovery, source, false)
    completedSources.push(source)
  }

  if (isCancelled()) return failure('cancelled')

  if (allSourcesFinished) {
    for (const key of [...cache.keys()]) {
      if (!seenCacheKeys.has(key)) cache.delete(key)
    }
  }

  const completedWithFiles = completedSources.some(
    (source) => discovery.sources[source].files > 0
  )
  return {
    ok: true,
    code: 'ok',
    counts,
    sources: statuses,
    rows: collectedRows,
    allSourcesFinished,
    completedSources,
    completedWithFiles
  }
}
