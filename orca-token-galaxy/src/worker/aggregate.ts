/**
 * Source-specific de-duplication and daily-by-model aggregation, matching the
 * existing Python collectors for the supported subset (see docs).
 */

import {
  MAX_AUTO_ROWS_PER_SOURCE,
  MAX_RECORD_TOKENS,
  UNKNOWN_MODEL,
  createModelPool,
  isRecordToken,
  safeTokenSum,
  type AutoCounts,
  type AutoRow,
  type AutoSource
} from '../data/auto-usage'
import type {
  ClaudeRecord,
  CodexEvent,
  CodexUsage,
  ParseFileResult
} from './parsers'

export interface FileParseEntry {
  fileKey: string
  result: ParseFileResult
}

export type AggregateResult =
  | { ok: true; rows: AutoRow[] }
  | { ok: false; code: 'limit_reached' | 'internal' }

const CODEX_KEYS = [
  'input_tokens',
  'cached_input_tokens',
  'output_tokens',
  'reasoning_output_tokens',
  'total_tokens'
] as const

function cloneUsage(usage: CodexUsage): Record<string, number> {
  const copy: Record<string, number> = {}
  for (const key of CODEX_KEYS) {
    if (Object.hasOwn(usage, key)) {
      const value = usage[key]
      if (typeof value === 'number') copy[key] = value
    }
  }
  return copy
}

function canonicalUsage(usage: CodexUsage | null): string {
  if (!usage) return ''
  const parts: string[] = []
  for (const key of CODEX_KEYS) {
    if (Object.hasOwn(usage, key)) {
      parts.push(`${key}=${usage[key]}`)
    }
  }
  parts.sort()
  return parts.join(',')
}

function addRow(
  buckets: Map<string, AutoRow>,
  date: string,
  source: AutoSource,
  model: string,
  tokens: number,
  metrics: {
    inputTokens: number
    cachedInputTokens: number
    outputTokens: number
    hourMask: number
  }
): boolean {
  if (tokens === 0) return true
  const key = `${date}\u0000${source}\u0000${model}`
  const existing = buckets.get(key)
  if (!existing) {
    if (buckets.size >= MAX_AUTO_ROWS_PER_SOURCE * 3) return false
    buckets.set(key, {
      date,
      source,
      model,
      totalTokens: tokens,
      inputTokens: metrics.inputTokens,
      cachedInputTokens: metrics.cachedInputTokens,
      outputTokens: metrics.outputTokens,
      calls: 1,
      hourMask: metrics.hourMask
    })
    return true
  }
  const sum = safeTokenSum(existing.totalTokens, tokens)
  if (sum === null) return false
  const inputTokens = safeTokenSum(existing.inputTokens ?? 0, metrics.inputTokens)
  const cachedInputTokens = safeTokenSum(
    existing.cachedInputTokens ?? 0,
    metrics.cachedInputTokens
  )
  const outputTokens = safeTokenSum(existing.outputTokens ?? 0, metrics.outputTokens)
  const calls = safeTokenSum(existing.calls ?? 0, 1)
  if (inputTokens === null || cachedInputTokens === null || outputTokens === null || calls === null) {
    return false
  }
  existing.totalTokens = sum
  existing.inputTokens = inputTokens
  existing.cachedInputTokens = cachedInputTokens
  existing.outputTokens = outputTokens
  existing.calls = calls
  existing.hourMask = (existing.hourMask ?? 0) | metrics.hourMask
  return true
}

function finishRows(
  buckets: Map<string, AutoRow>,
  counts: AutoCounts
): AggregateResult {
  const rows = [...buckets.values()]
  const perSource: Record<string, number> = {
    'claude-code': 0,
    codex: 0,
    deepseek: 0
  }
  for (const row of rows) {
    perSource[row.source] += 1
    if (perSource[row.source] > MAX_AUTO_ROWS_PER_SOURCE) {
      return { ok: false, code: 'limit_reached' }
    }
  }
  rows.sort((left, right) => {
    if (left.date !== right.date) return left.date < right.date ? -1 : 1
    if (left.source !== right.source) return left.source < right.source ? -1 : 1
    if (left.model !== right.model) return left.model < right.model ? -1 : 1
    return 0
  })
  return { ok: true, rows }
}

export function aggregateClaude(
  files: FileParseEntry[],
  counts: AutoCounts
): AggregateResult {
  const best = new Map<string, ClaudeRecord>()
  for (const file of files) {
    const records = file.result.claudeRecords
    if (!records) continue
    for (const record of records) {
      const key = record.key.startsWith('l:') ? `${record.key}@${file.fileKey}` : record.key
      const old = best.get(key)
      if (old) {
        counts.duplicates += 1
        const newTotal = record.totalTokens
        const oldTotal = old.totalTokens
        if (newTotal < oldTotal) continue
        if (newTotal === oldTotal) {
          if (record.outputTokens < old.outputTokens) continue
          if (record.outputTokens === old.outputTokens) {
            if (record.incomplete >= old.incomplete) continue
          }
        }
      }
      best.set(key, record)
    }
  }
  const pool = createModelPool()
  const buckets = new Map<string, AutoRow>()
  for (const record of best.values()) {
    const model = pool.accept(record.model, 'claude-code')
    if (model === UNKNOWN_MODEL) counts.modelsUnknown += 1
    if (
      !addRow(buckets, record.date, 'claude-code', model, record.totalTokens, {
        inputTokens: record.inputTokens,
        cachedInputTokens: record.cachedInputTokens,
        outputTokens: record.outputTokens,
        hourMask: record.hourMask
      })
    ) {
      counts.recordsSkipped += 1
    }
  }
  return finishRows(buckets, counts)
}

export function aggregateCodex(
  files: FileParseEntry[],
  counts: AutoCounts
): AggregateResult {
  interface FileEntry {
    sid: string
    forked: boolean
    forkedFromId: string | null
    events: CodexEvent[]
  }
  interface Session {
    sid: string
    forked: boolean
    forkedFromId: string | null
    events: CodexEvent[]
  }
  const fileEntries: FileEntry[] = []
  const sessionIdsWithEvents = new Set<string>()
  for (const file of files) {
    const state = file.result.codex
    if (!state || state.events.length === 0) continue
    const sid = state.sessionId !== null ? state.sessionId : `file:${file.fileKey}`
    fileEntries.push({
      sid,
      forked: state.forked,
      forkedFromId: state.forkedFromId,
      events: state.events
    })
    sessionIdsWithEvents.add(sid)
  }

  // A malformed or orphan forked file only disqualifies itself; another file
  // with the same session id (for example a continuation split file) must
  // still contribute all of its events.
  const eligible = fileEntries.filter((entry) => {
    if (!entry.forked) return true
    if (entry.forkedFromId === null || entry.forkedFromId.length === 0) return false
    if (entry.forkedFromId === entry.sid) return false
    return sessionIdsWithEvents.has(entry.forkedFromId)
  })

  const sessions = new Map<string, Session>()
  for (const entry of eligible) {
    let session = sessions.get(entry.sid)
    if (!session) {
      session = { sid: entry.sid, forked: false, forkedFromId: null, events: [] }
      sessions.set(entry.sid, session)
    }
    if (entry.forked && entry.forkedFromId !== null) {
      session.forked = true
      if (session.forkedFromId === null) session.forkedFromId = entry.forkedFromId
    }
    for (const event of entry.events) session.events.push(event)
  }

  const ordered = [...sessions.values()].filter((session) => {
    if (!session.forked) return true
    if (session.forkedFromId === null || session.forkedFromId.length === 0) return false
    if (session.forkedFromId === session.sid) return false
    return sessions.has(session.forkedFromId)
  })
  ordered.sort((left, right) => {
    const leftForked = left.forked ? 1 : 0
    const rightForked = right.forked ? 1 : 0
    if (leftForked !== rightForked) return leftForked - rightForked
    const leftMin = left.events.reduce((min, event) => Math.min(min, event.ts), Infinity)
    const rightMin = right.events.reduce((min, event) => Math.min(min, event.ts), Infinity)
    if (leftMin !== rightMin) return leftMin - rightMin
    return left.sid < right.sid ? -1 : left.sid > right.sid ? 1 : 0
  })

  const counted = new Map<string, string>()
  const pool = createModelPool()
  const buckets = new Map<string, AutoRow>()

  for (const session of ordered) {
    const events = [...session.events].sort((left, right) => left.ts - right.ts)
    const seen = new Set<string>()
    let previous: Record<string, number> | null = null
    for (const event of events) {
      const total = event.total ? cloneUsage(event.total) : null
      const last = event.last ? cloneUsage(event.last) : null
      const identity = `${event.ts}|${canonicalUsage(event.total)}|${canonicalUsage(event.last)}`
      if (seen.has(identity)) {
        counts.duplicates += 1
        continue
      }
      seen.add(identity)
      if (total && last) {
        const snapshot = `${canonicalUsage(event.total)}|${canonicalUsage(event.last)}`
        const owner = counted.get(snapshot)
        if (owner === undefined) counted.set(snapshot, session.sid)
        else if (owner !== session.sid && session.forked) {
          counts.duplicates += 1
          previous = { ...total }
          continue
        }
      }
      let delta: Record<string, number>
      if (total !== null) {
        let reset = false
        if (previous !== null) {
          for (const key of ['total_tokens', 'input_tokens', 'output_tokens']) {
            if (Object.hasOwn(total, key) && Object.hasOwn(previous, key)) {
              if (total[key] < previous[key]) reset = true
            }
          }
        }
        if (last && (reset || (previous === null && session.forked))) {
          delta = { ...last }
        } else if (previous === null || reset) {
          delta = { ...total }
        } else {
          delta = {}
          for (const key of Object.keys(total)) {
            if (Object.hasOwn(previous, key) && total[key] >= previous[key]) {
              delta[key] = total[key] - previous[key]
            }
          }
          for (const key of Object.keys(total)) {
            if (!Object.hasOwn(previous, key) && last && Object.hasOwn(last, key)) {
              delta[key] = last[key]
            }
          }
        }
        previous = { ...total }
      } else {
        if (!last) continue
        delta = { ...last }
        if (previous !== null) {
          const next: Record<string, number> = {}
          for (const key of Object.keys(previous)) {
            if (Object.hasOwn(delta, key)) next[key] = previous[key] + delta[key]
          }
          previous = next
        }
      }
      let any = false
      for (const key of Object.keys(delta)) {
        const value = delta[key]
        if (!Number.isSafeInteger(value) || value < 0) {
          counts.recordsSkipped += 1
          any = false
          delta = {}
          break
        }
        if (value > 0) any = true
      }
      if (!any) continue
      const tokens = delta.total_tokens
      if (tokens === undefined) continue
      if (!isRecordToken(tokens) || tokens > MAX_RECORD_TOKENS) {
        counts.recordsSkipped += 1
        continue
      }
      const model = pool.accept(event.model, 'codex')
      if (model === UNKNOWN_MODEL) counts.modelsUnknown += 1
      if (
        !addRow(buckets, event.date, 'codex', model, tokens, {
          inputTokens: delta.input_tokens ?? 0,
          cachedInputTokens: delta.cached_input_tokens ?? 0,
          outputTokens: delta.output_tokens ?? 0,
          hourMask: event.hourMask
        })
      ) {
        counts.recordsSkipped += 1
      }
    }
  }
  return finishRows(buckets, counts)
}

export function aggregateDeepseek(
  files: FileParseEntry[],
  counts: AutoCounts
): AggregateResult {
  const seen = new Set<string>()
  const pool = createModelPool()
  const buckets = new Map<string, AutoRow>()
  for (const file of files) {
    const events = file.result.deepseekEvents
    if (!events) continue
    for (const event of events) {
      if (seen.has(event.dedupKey)) {
        counts.duplicates += 1
        continue
      }
      seen.add(event.dedupKey)
      const model = pool.accept(event.model, 'deepseek')
      if (model === UNKNOWN_MODEL) counts.modelsUnknown += 1
      if (!isRecordToken(event.totalTokens)) {
        counts.recordsSkipped += 1
        continue
      }
      if (
        !addRow(buckets, event.date, 'deepseek', model, event.totalTokens, {
          inputTokens: event.inputTokens,
          cachedInputTokens: event.cachedInputTokens,
          outputTokens: event.outputTokens,
          hourMask: event.hourMask
        })
      ) {
        counts.recordsSkipped += 1
      }
    }
  }
  return finishRows(buckets, counts)
}
