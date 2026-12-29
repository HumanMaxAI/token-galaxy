/**
 * Per-line parsers for Claude Code, Codex and DeepSeek Harness records.
 *
 * Every line is JSON.parse'd first, then validated field by field. No regex
 * extracts token counts from raw lines, no parser keeps conversation text,
 * and every data error only increments a counter.
 */

import {
  MIN_DATE,
  MAX_RECORD_TOKENS,
  formatLocalDateHour,
  isPlainObject,
  isRecordToken,
  normalizeModelName,
  parseEpochMs,
  parseIsoTimestamp,
  safeTokenSum,
  type AutoSource
} from '../data/auto-usage'

export interface ParseContext {
  timezone: string
  nowMs: number
  maxDate: string
}

export interface ParseFileResult {
  kind: 'claude' | 'codex' | 'deepseek'
  linesSkipped: number
  recordsSkipped: number
  claudeRecords?: ClaudeRecord[]
  codex?: CodexFileState
  deepseekEvents?: DeepseekEvent[]
}

export interface ClaudeRecord {
  key: string
  date: string
  model: string
  totalTokens: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  incomplete: number
  hourMask: number
}

export interface CodexUsage {
  input_tokens?: number
  cached_input_tokens?: number
  output_tokens?: number
  reasoning_output_tokens?: number
  total_tokens?: number
}

export interface CodexEvent {
  ts: number
  date: string
  model: string
  total: CodexUsage | null
  last: CodexUsage | null
  hourMask: number
}

export interface CodexFileState {
  sessionId: string | null
  forked: boolean
  forkedFromId: string | null
  sessionMetaSeen: boolean
  model: string
  events: CodexEvent[]
}

export interface DeepseekEvent {
  dedupKey: string
  date: string
  model: string
  totalTokens: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  hourMask: number
}

const CODEX_FIELDS = [
  'input_tokens',
  'cached_input_tokens',
  'output_tokens',
  'reasoning_output_tokens',
  'total_tokens'
] as const

function isTruthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false
  if (value === 0 || value === '') return false
  return true
}

/* ------------------------------------------------------------------ */
/* Claude Code                                                         */
/* ------------------------------------------------------------------ */

export function createClaudeFileResult(): ParseFileResult {
  return { kind: 'claude', linesSkipped: 0, recordsSkipped: 0, claudeRecords: [] }
}

function parseClaudeUsage(
  rawUsage: unknown
): {
  ok: true
  total: number
  input: number
  cached: number
  output: number
  incomplete: number
} | { ok: false } | null {
  if (!isPlainObject(rawUsage)) return { ok: false }
  const hasInput = Object.hasOwn(rawUsage, 'input_tokens')
  const hasRead = Object.hasOwn(rawUsage, 'cache_read_input_tokens')
  const hasWrite = Object.hasOwn(rawUsage, 'cache_creation_input_tokens')
  const hasOutput = Object.hasOwn(rawUsage, 'output_tokens')
  const rawInputValue = hasInput ? rawUsage.input_tokens : 0
  const rawReadValue = hasRead ? rawUsage.cache_read_input_tokens : 0
  const rawWriteValue = hasWrite ? rawUsage.cache_creation_input_tokens : 0
  const rawOutputValue = hasOutput ? rawUsage.output_tokens : 0
  if (
    !isRecordToken(rawInputValue) ||
    !isRecordToken(rawReadValue) ||
    !isRecordToken(rawWriteValue) ||
    !isRecordToken(rawOutputValue)
  ) {
    return { ok: false }
  }
  if (
    !hasInput &&
    !hasRead &&
    !hasWrite &&
    !hasOutput &&
    !Object.hasOwn(rawUsage, 'cache_creation')
  ) {
    return null
  }
  let write = rawWriteValue
  let writeMissing = !hasWrite
  if (Object.hasOwn(rawUsage, 'cache_creation')) {
    const nested = rawUsage.cache_creation
    if (isPlainObject(nested)) {
      let nestedTotal = 0
      for (const key of ['ephemeral_5m_input_tokens', 'ephemeral_1h_input_tokens']) {
        if (!Object.hasOwn(nested, key)) continue
        const value = nested[key]
        if (!isRecordToken(value)) return { ok: false }
        const next = safeTokenSum(nestedTotal, value)
        if (next === null) return { ok: false }
        nestedTotal = next
      }
      if (nestedTotal > write) {
        write = nestedTotal
        writeMissing = false
      }
    }
  }
  const input = safeTokenSum(safeTokenSum(rawInputValue, rawReadValue) ?? -1, write)
  if (input === null || input < 0) return { ok: false }
  const total = safeTokenSum(input, rawOutputValue)
  if (total === null || total > MAX_RECORD_TOKENS) return { ok: false }
  const incomplete = !hasInput || !hasRead || writeMissing || !hasOutput ? 1 : 0
  return {
    ok: true,
    total,
    input,
    cached: rawReadValue,
    output: rawOutputValue,
    incomplete
  }
}

export function parseClaudeLine(
  result: ParseFileResult,
  text: string,
  lineNumber: number,
  context: ParseContext
): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    result.linesSkipped += 1
    return
  }
  if (!isPlainObject(parsed)) {
    result.recordsSkipped += 1
    return
  }
  if (parsed.type !== 'assistant') return
  const message = parsed.message
  if (!isPlainObject(message)) {
    result.recordsSkipped += 1
    return
  }
  if (!Object.hasOwn(message, 'usage')) {
    result.recordsSkipped += 1
    return
  }
  const usage = parseClaudeUsage(message.usage)
  if (usage === null) {
    result.recordsSkipped += 1
    return
  }
  if (!usage.ok) {
    result.recordsSkipped += 1
    return
  }
  if (usage.total === 0) return
  const rawTimestamp = isTruthy(parsed.timestamp) ? parsed.timestamp : message.timestamp
  const ts = parseIsoTimestamp(rawTimestamp)
  if (ts === null) {
    result.recordsSkipped += 1
    return
  }
  const stamp = formatLocalDateHour(ts, context.timezone)
  if (stamp === null) {
    result.recordsSkipped += 1
    return
  }
  const date = stamp.slice(0, 10)
  if (date < MIN_DATE || date > context.maxDate) {
    result.recordsSkipped += 1
    return
  }
  const hour = (stamp.charCodeAt(11) - 48) * 10 + (stamp.charCodeAt(12) - 48)
  const model = normalizeModelName(message.model, 'claude-code')
  const messageId = message.id
  const requestId = isTruthy(parsed.requestId) ? parsed.requestId : message.request_id
  let key: string
  if (typeof messageId === 'string' && messageId.length > 0) {
    key = `m:${messageId}`
  } else if (typeof requestId === 'string' && requestId.length > 0) {
    key = `r:${requestId}`
  } else {
    key = `l:${lineNumber}`
  }
  const records = result.claudeRecords
  if (!records) return
  records.push({
    key,
    date,
    model,
    totalTokens: usage.total,
    inputTokens: usage.input,
    cachedInputTokens: usage.cached,
    outputTokens: usage.output,
    incomplete: usage.incomplete,
    hourMask: 1 << hour
  })
}

/* ------------------------------------------------------------------ */
/* Codex                                                               */
/* ------------------------------------------------------------------ */

export function createCodexFileResult(): ParseFileResult {
  return {
    kind: 'codex',
    linesSkipped: 0,
    recordsSkipped: 0,
    codex: {
      sessionId: null,
      forked: false,
      forkedFromId: null,
      sessionMetaSeen: false,
      model: 'unknown',
      events: []
    }
  }
}

function parseCodexUsage(
  raw: unknown
): { ok: true; usage: CodexUsage | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, usage: null }
  if (!isPlainObject(raw)) return { ok: false }
  const usage: Record<string, number> = {}
  for (const field of CODEX_FIELDS) {
    if (!Object.hasOwn(raw, field)) continue
    const value = raw[field]
    if (!isRecordToken(value)) return { ok: false }
    usage[field] = value
  }
  if (Object.keys(usage).length === 0) return { ok: true, usage: null }
  if (
    !Object.hasOwn(usage, 'total_tokens') &&
    Object.hasOwn(usage, 'input_tokens') &&
    Object.hasOwn(usage, 'output_tokens')
  ) {
    const total = safeTokenSum(usage.input_tokens, usage.output_tokens)
    if (total === null || total > MAX_RECORD_TOKENS) return { ok: false }
    usage.total_tokens = total
  }
  return { ok: true, usage: usage as CodexUsage }
}

export function parseCodexLine(
  result: ParseFileResult,
  text: string,
  _lineNumber: number,
  context: ParseContext
): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    result.linesSkipped += 1
    return
  }
  if (!isPlainObject(parsed)) {
    result.recordsSkipped += 1
    return
  }
  const payload = parsed.payload
  if (!isPlainObject(payload)) return
  const state = result.codex
  if (!state) return
  const kind = parsed.type
  if (kind === 'session_meta') {
    // Only the first session_meta line in a file owns its session identity
    // and fork metadata. Subagent rollouts may replay the parent's
    // session_meta as a later line; it must not reassign this file.
    if (!state.sessionMetaSeen) {
      state.sessionMetaSeen = true
      if (typeof payload.id === 'string') state.sessionId = payload.id
      if (Object.hasOwn(payload, 'model')) {
        state.model = normalizeModelName(payload.model, 'codex')
      }
      if (isTruthy(payload.forked_from_id)) {
        state.forked = true
        state.forkedFromId =
          typeof payload.forked_from_id === 'string' && payload.forked_from_id.length > 0
            ? payload.forked_from_id
            : ''
      }
    }
  } else if (kind === 'turn_context') {
    if (Object.hasOwn(payload, 'model')) {
      state.model = normalizeModelName(payload.model, 'codex')
    }
  }
  if (kind !== 'event_msg' || payload.type !== 'token_count') return
  const info = payload.info
  if (!isPlainObject(info)) return
  let totalParsed: { ok: true; usage: CodexUsage | null } | { ok: false }
  let lastParsed: { ok: true; usage: CodexUsage | null } | { ok: false }
  try {
    totalParsed = parseCodexUsage(info.total_token_usage)
    lastParsed = parseCodexUsage(info.last_token_usage)
  } catch {
    result.recordsSkipped += 1
    return
  }
  if (!totalParsed.ok || !lastParsed.ok) {
    result.recordsSkipped += 1
    return
  }
  const total = totalParsed.usage
  const last = lastParsed.usage
  if (!total && !last) return
  const ts = parseIsoTimestamp(parsed.timestamp)
  if (ts === null) {
    result.recordsSkipped += 1
    return
  }
  const stamp = formatLocalDateHour(ts, context.timezone)
  if (stamp === null) {
    result.recordsSkipped += 1
    return
  }
  const date = stamp.slice(0, 10)
  if (date < MIN_DATE || date > context.maxDate) {
    result.recordsSkipped += 1
    return
  }
  const hour = (stamp.charCodeAt(11) - 48) * 10 + (stamp.charCodeAt(12) - 48)
  state.events.push({ ts, date, model: state.model, total, last, hourMask: 1 << hour })
}

/* ------------------------------------------------------------------ */
/* DeepSeek Harness                                                    */
/* ------------------------------------------------------------------ */

export function createDeepseekFileResult(): ParseFileResult {
  return {
    kind: 'deepseek',
    linesSkipped: 0,
    recordsSkipped: 0,
    deepseekEvents: []
  }
}

export function parseDeepseekLine(
  result: ParseFileResult,
  text: string,
  _lineNumber: number,
  context: ParseContext
): void {
  if (text.length === 0) return
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    result.linesSkipped += 1
    return
  }
  if (!isPlainObject(parsed)) {
    result.recordsSkipped += 1
    return
  }
  const data = parsed.data
  if (!isPlainObject(data)) return
  if (!Object.hasOwn(data, 'usage')) return
  const usage = data.usage
  if (!isPlainObject(usage)) {
    result.recordsSkipped += 1
    return
  }
  if (Object.hasOwn(data, 'message')) {
    const message = data.message
    if (message !== null && message !== undefined && !isPlainObject(message)) {
      result.recordsSkipped += 1
      return
    }
  }
  const message = isPlainObject(data.message) ? data.message : null
  const source = message && Object.hasOwn(message, 'source') ? message.source : undefined
  if (source !== undefined && source !== null && !isPlainObject(source)) {
    result.recordsSkipped += 1
    return
  }
  const freshValue = Object.hasOwn(usage, 'inputTokens') ? usage.inputTokens : 0
  const readValue = Object.hasOwn(usage, 'cacheReadTokens') ? usage.cacheReadTokens : 0
  const writeValue = Object.hasOwn(usage, 'cacheWriteTokens') ? usage.cacheWriteTokens : 0
  const outputValue = Object.hasOwn(usage, 'outputTokens') ? usage.outputTokens : 0
  const totalValue = Object.hasOwn(usage, 'totalTokens') ? usage.totalTokens : 0
  if (
    !isRecordToken(freshValue) ||
    !isRecordToken(readValue) ||
    !isRecordToken(writeValue) ||
    !isRecordToken(outputValue) ||
    !isRecordToken(totalValue)
  ) {
    result.recordsSkipped += 1
    return
  }
  let total = totalValue
  if (total === 0) {
    let sum = 0
    for (const value of [freshValue, readValue, writeValue, outputValue]) {
      const next = safeTokenSum(sum, value)
      if (next === null) {
        result.recordsSkipped += 1
        return
      }
      sum = next
    }
    total = sum
  }
  if (total <= 0 || !isRecordToken(total)) return
  const when = parseEpochMs(parsed.time)
  if (when === null) {
    result.recordsSkipped += 1
    return
  }
  const stamp = formatLocalDateHour(when, context.timezone)
  if (stamp === null) {
    result.recordsSkipped += 1
    return
  }
  const date = stamp.slice(0, 10)
  if (date < MIN_DATE || date > context.maxDate) {
    result.recordsSkipped += 1
    return
  }
  const hour = (stamp.charCodeAt(11) - 48) * 10 + (stamp.charCodeAt(12) - 48)
  const sourceModel = source && Object.hasOwn(source, 'model') ? source.model : undefined
  const dataModel = Object.hasOwn(data, 'model') ? data.model : undefined
  const rawModel = isTruthy(sourceModel) ? sourceModel : dataModel
  const model = normalizeModelName(rawModel, 'deepseek')
  const event: DeepseekEvent = {
    dedupKey: `${when}\u0000${model}\u0000${freshValue}\u0000${readValue}\u0000${writeValue}\u0000${outputValue}`,
    date,
    model,
    totalTokens: total,
    inputTokens:
      safeTokenSum(safeTokenSum(freshValue, readValue) ?? 0, writeValue) ?? 0,
    cachedInputTokens: readValue,
    outputTokens: outputValue,
    hourMask: 1 << hour
  }
  const events = result.deepseekEvents
  if (events) events.push(event)
}

export function parsedRecordCount(result: ParseFileResult): number {
  if (result.kind === 'claude') return result.claudeRecords ? result.claudeRecords.length : 0
  if (result.kind === 'codex') return result.codex ? result.codex.events.length : 0
  return result.deepseekEvents ? result.deepseekEvents.length : 0
}

export function releaseParsedRecords(result: ParseFileResult): void {
  if (result.claudeRecords) result.claudeRecords.length = 0
  if (result.codex) result.codex.events.length = 0
  if (result.deepseekEvents) result.deepseekEvents.length = 0
}

export function parserFor(kind: AutoSource): {
  create: () => ParseFileResult
  parse: (result: ParseFileResult, text: string, lineNumber: number, context: ParseContext) => void
} {
  if (kind === 'claude-code') {
    return { create: createClaudeFileResult, parse: parseClaudeLine }
  }
  if (kind === 'codex') {
    return { create: createCodexFileResult, parse: parseCodexLine }
  }
  return { create: createDeepseekFileResult, parse: parseDeepseekLine }
}
