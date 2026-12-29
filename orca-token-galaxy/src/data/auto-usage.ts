/**
 * Pure data rules shared by the trusted-worker collector and (later) the panel.
 *
 * Only daily token totals by source and model are kept:
 *   date, source, model, totalTokens
 * plus the fixed time zone, last update time, version and numeric counts.
 * No paths, file names, session IDs, message IDs or hashes live here.
 */

export type AutoSource = 'claude-code' | 'codex' | 'deepseek'

export const AUTO_SOURCES: readonly AutoSource[] = ['claude-code', 'codex', 'deepseek']

export const AUTO_FORMAT_VERSION = 1
export const AUTO_INDEX_KEY = 'token-galaxy.auto.index.v1'
export const AUTO_SHARD_PREFIX = 'token-galaxy.auto.shard.v1'
export const MANUAL_DATASET_KEY = 'token-galaxy.dataset.v1'
export const MANUAL_INSIGHTS_KEY = 'token-galaxy.insights.v1'

export const MAX_SHARD_BYTES = 200 * 1024
export const MAX_SHARDS = 512
export const MAX_AUTO_ROWS_PER_SOURCE = 20_000
export const MAX_MODEL_NAMES = 200
export const MAX_MODEL_NAME_LENGTH = 100
export const MAX_RECORD_TOKENS = 10_000_000_000
export const MIN_DATE = '2020-01-01'
export const UNKNOWN_MODEL = 'unknown'

export const MODEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/

export const AUTO_COUNT_KEYS = [
  'rootsFound',
  'rootsMissing',
  'rootsSkipped',
  'filesFound',
  'filesRead',
  'filesCached',
  'filesSkipped',
  'filesUnreadable',
  'filesOversized',
  'linesSkipped',
  'recordsSkipped',
  'duplicates',
  'modelsUnknown',
  'sourcesAborted'
] as const

export type AutoCountKey = typeof AUTO_COUNT_KEYS[number]
export type AutoCounts = Record<AutoCountKey, number>

export interface AutoRow {
  date: string
  source: AutoSource
  model: string
  totalTokens: number
  /** Extended aggregate metrics; legacy stored rows may omit them. */
  inputTokens?: number
  cachedInputTokens?: number
  outputTokens?: number
  calls?: number
  /** Local-hour bitmask (bit 0..23) of hours with activity for this row. */
  hourMask?: number
}

export const MAX_HOUR_MASK = 0xffffff

export interface AutoIndex {
  formatVersion: 1
  generation: number
  shardCount: number
  timezone: string
  updatedAt: number
  counts: AutoCounts
}

export interface AutoStoredState {
  index: AutoIndex
  rows: AutoRow[]
}

export interface AutoStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
  keys(): Promise<string[]>
}

export interface ManualSourceLike {
  agent: string
  rows: ReadonlyArray<{ date: string; model: string; totalTokens: number }>
}

export interface MergedUsageRow {
  date: string
  source: string
  model: string
  totalTokens: number
}

export type AutoResultCode =
  | 'invalid_request'
  | 'not_found'
  | 'permission_denied'
  | 'limit_reached'
  | 'unreadable'
  | 'storage_failed'
  | 'storage_invalid'
  | 'unsupported'
  | 'cancelled'
  | 'internal'

export interface AutoStoreSuccess {
  ok: true
  index: AutoIndex
}

export interface AutoStoreFailure {
  ok: false
  code: AutoResultCode
}

export type AutoStoreResult = AutoStoreSuccess | AutoStoreFailure

export interface AutoReadSuccess {
  ok: true
  state: AutoStoredState | null
}

export interface AutoReadFailure {
  ok: false
  code: AutoResultCode
}

export type AutoReadResult = AutoReadSuccess | AutoReadFailure

export function emptyCounts(): AutoCounts {
  const counts: Record<string, number> = {}
  for (const key of AUTO_COUNT_KEYS) counts[key] = 0
  return counts as AutoCounts
}

export function cloneCounts(counts: AutoCounts): AutoCounts {
  const copy: Record<string, number> = {}
  for (const key of AUTO_COUNT_KEYS) copy[key] = counts[key]
  return copy as AutoCounts
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === null || proto === Object.getPrototypeOf({})
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function isAutoSource(value: unknown): value is AutoSource {
  return value === 'claude-code' || value === 'codex' || value === 'deepseek'
}

export function sourceCodeFor(source: AutoSource): number {
  if (source === 'claude-code') return 0
  if (source === 'codex') return 1
  return 2
}

export function sourceFromCode(code: unknown): AutoSource | null {
  if (code === 0) return 'claude-code'
  if (code === 1) return 'codex'
  if (code === 2) return 'deepseek'
  return null
}

/* ------------------------------------------------------------------ */
/* Validation and time helpers                                         */
/* ------------------------------------------------------------------ */

const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|z|([+-])(\d{2}):?(\d{2}))$/
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

const dateFormatters = new Map<string, Intl.DateTimeFormat>()
const offsetCache = new Map<string, number>()

export function isValidTimezone(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const zone = value.trim()
  if (zone.length === 0 || zone.length > 100 || zone !== value) return false
  for (let index = 0; index < zone.length; index++) {
    const code = zone.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) return false
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(0)
    return true
  } catch {
    return false
  }
}

function formatterFor(timezone: string): Intl.DateTimeFormat | null {
  const cached = dateFormatters.get(timezone)
  if (cached) return cached
  if (!isValidTimezone(timezone)) return null
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    })
    dateFormatters.set(timezone, formatter)
    return formatter
  } catch {
    return null
  }
}

export function isValidCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 10) return false
  const match = DATE_RE.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1970 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false
  }
  const time = Date.UTC(year, month - 1, day)
  const check = new Date(time)
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  )
}

export function isValidStoredDate(value: unknown): value is string {
  return isValidCalendarDate(value) && value >= MIN_DATE
}

export function parseIsoTimestamp(value: unknown): number | null {
  if (typeof value !== 'string' || value.length > 64) return null
  const fast = parseIsoTimestampFast(value)
  if (fast !== undefined) return fast
  const match = ISO_TIMESTAMP_RE.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  if (year < 1970 || year > 9999) return null
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  if (hour > 23 || minute > 59 || second > 59) return null
  const millis = match[7] ? Number((match[7] + '000').slice(0, 3)) : 0
  const base = Date.UTC(year, month - 1, day, hour, minute, second, millis)
  if (!Number.isFinite(base)) return null
  const check = new Date(base)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null
  }
  if (match[8] === 'Z' || match[8] === 'z') return base
  const sign = match[9] === '-' ? -1 : 1
  const offsetHours = Number(match[10])
  const offsetMinutes = Number(match[11])
  if (offsetHours > 14 || offsetMinutes > 59) return null
  const offset = sign * (offsetHours * 60 + offsetMinutes) * 60_000
  const instant = base - offset
  return Number.isSafeInteger(instant) && Math.abs(instant) <= 8.64e15 ? instant : null
}

function isDigitCode(code: number): boolean {
  return code >= 48 && code <= 57
}

function parseIsoTimestampFast(value: string): number | null | undefined {
  const length = value.length
  if (length !== 20 && length !== 25) return undefined
  if (
    value.charCodeAt(4) !== 45 ||
    value.charCodeAt(7) !== 45 ||
    value.charCodeAt(10) !== 84 ||
    value.charCodeAt(13) !== 58 ||
    value.charCodeAt(16) !== 58
  ) {
    return undefined
  }
  const digits = [
    0, 1, 2, 3, 5, 6, 8, 9, 11, 12, 14, 15, 17, 18
  ]
  for (const index of digits) {
    if (!isDigitCode(value.charCodeAt(index))) return null
  }
  const year =
    (value.charCodeAt(0) - 48) * 1000 +
    (value.charCodeAt(1) - 48) * 100 +
    (value.charCodeAt(2) - 48) * 10 +
    (value.charCodeAt(3) - 48)
  const month = (value.charCodeAt(5) - 48) * 10 + (value.charCodeAt(6) - 48)
  const day = (value.charCodeAt(8) - 48) * 10 + (value.charCodeAt(9) - 48)
  const hour = (value.charCodeAt(11) - 48) * 10 + (value.charCodeAt(12) - 48)
  const minute = (value.charCodeAt(14) - 48) * 10 + (value.charCodeAt(15) - 48)
  const second = (value.charCodeAt(17) - 48) * 10 + (value.charCodeAt(18) - 48)
  if (year < 1970 || year > 9999 || month < 1 || month > 12) return null
  if (day < 1 || day > daysInMonth(year, month)) return null
  if (hour > 23 || minute > 59 || second > 59) return null
  let offsetMs = 0
  if (length === 25) {
    const sign = value.charCodeAt(19)
    if (sign === 90 || sign === 122) return undefined
    if (sign !== 43 && sign !== 45) return null
    if (value.charCodeAt(22) !== 58) return null
    for (const index of [20, 21, 23, 24]) {
      if (!isDigitCode(value.charCodeAt(index))) return null
    }
    const offsetHours = (value.charCodeAt(20) - 48) * 10 + (value.charCodeAt(21) - 48)
    const offsetMinutes = (value.charCodeAt(23) - 48) * 10 + (value.charCodeAt(24) - 48)
    if (offsetHours > 14 || offsetMinutes > 59) return null
    offsetMs = (sign === 45 ? -1 : 1) * (offsetHours * 60 + offsetMinutes) * 60_000
  } else {
    const sign = value.charCodeAt(19)
    if (sign !== 90 && sign !== 122) return undefined
  }
  const base = Date.UTC(year, month - 1, day, hour, minute, second, 0)
  const instant = base - offsetMs
  return Number.isSafeInteger(instant) && Math.abs(instant) <= 8.64e15 ? instant : null
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
    return leap ? 29 : 28
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30
  return 31
}

export function parseEpochMs(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (!Number.isSafeInteger(value)) return null
  if (Math.abs(value) > 8.64e15) return null
  return value
}

export function formatLocalDate(ms: number, timezone: string): string | null {
  const local = localDateInstance(ms, timezone)
  if (!local) return null
  try {
    const year = String(local.getUTCFullYear()).padStart(4, '0')
    const month = String(local.getUTCMonth() + 1).padStart(2, '0')
    const day = String(local.getUTCDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  } catch {
    return null
  }
}

const scratchDate = new Date(0)
let lastOffsetZone = ''
let lastOffsetBucket = 0
let lastOffset = 0

function pad2(value: number): string {
  return value < 10 ? `0${value}` : `${value}`
}

export function formatLocalDateHour(ms: number, timezone: string): string | null {
  if (!Number.isFinite(ms)) return null
  if (!formatterFor(timezone)) return null
  const bucketStart = Math.floor(ms / 900_000) * 900_000
  let offset: number | undefined
  if (timezone === lastOffsetZone && bucketStart === lastOffsetBucket) {
    offset = lastOffset
  } else {
    offset = offsetForBucket(bucketStart, timezone)
    if (offset === undefined) return null
    lastOffsetZone = timezone
    lastOffsetBucket = bucketStart
    lastOffset = offset
  }
  scratchDate.setTime(ms + offset)
  const year = scratchDate.getUTCFullYear()
  const month = scratchDate.getUTCMonth() + 1
  const day = scratchDate.getUTCDate()
  const hour = scratchDate.getUTCHours()
  return `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}`
}

function offsetForBucket(bucketStart: number, timezone: string): number | undefined {
  const formatter = formatterFor(timezone)
  if (!formatter) return undefined
  const cacheKey = `${timezone}\u0000${bucketStart}`
  const cached = offsetCache.get(cacheKey)
  if (cached !== undefined) return cached
  try {
    const parts = formatter.formatToParts(new Date(bucketStart))
    let year = ''
    let month = ''
    let day = ''
    let hour = ''
    let minute = ''
    let second = ''
    for (const part of parts) {
      if (part.type === 'year') year = part.value
      else if (part.type === 'month') month = part.value
      else if (part.type === 'day') day = part.value
      else if (part.type === 'hour') hour = part.value
      else if (part.type === 'minute') minute = part.value
      else if (part.type === 'second') second = part.value
    }
    const localMs = Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second)
    )
    if (!Number.isFinite(localMs)) return undefined
    const value = localMs - bucketStart
    if (offsetCache.size > 20_000) offsetCache.clear()
    offsetCache.set(cacheKey, value)
    return value
  } catch {
    return undefined
  }
}

export function localHour(ms: number, timezone: string): number | null {
  const local = localDateInstance(ms, timezone)
  if (!local) return null
  try {
    return local.getUTCHours()
  } catch {
    return null
  }
}

function localDateInstance(ms: number, timezone: string): Date | null {
  if (!Number.isFinite(ms)) return null
  if (!formatterFor(timezone)) return null
  const bucketStart = Math.floor(ms / 900_000) * 900_000
  let offset: number | undefined
  if (timezone === lastOffsetZone && bucketStart === lastOffsetBucket) {
    offset = lastOffset
  } else {
    offset = offsetForBucket(bucketStart, timezone)
    if (offset === undefined) return null
    lastOffsetZone = timezone
    lastOffsetBucket = bucketStart
    lastOffset = offset
  }
  return new Date(ms + offset)
}

function addDays(isoDate: string, days: number): string | null {
  if (!isValidCalendarDate(isoDate)) return null
  const match = DATE_RE.exec(isoDate)
  if (!match) return null
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days)
  if (!Number.isFinite(time)) return null
  const date = new Date(time)
  const year = date.getUTCFullYear()
  if (year < 1970 || year > 9999) return null
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function isFreshDate(date: string, nowMs: number, timezone: string): boolean {
  if (!isValidCalendarDate(date)) return false
  if (date < MIN_DATE) return false
  const today = formatLocalDate(nowMs, timezone)
  if (today === null) return false
  const tomorrow = addDays(today, 1)
  if (tomorrow === null) return false
  return date <= tomorrow
}

export function freshDateLimit(nowMs: number, timezone: string): string {
  const today = formatLocalDate(nowMs, timezone)
  if (today === null) return MIN_DATE
  return addDays(today, 1) ?? today
}

/* ------------------------------------------------------------------ */
/* Token and model rules                                               */
/* ------------------------------------------------------------------ */

export function isRecordToken(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_RECORD_TOKENS
  )
}

export function safeTokenSum(left: number, right: number): number | null {
  if (!isNonNegativeSafeInteger(left) || !isNonNegativeSafeInteger(right)) return null
  const sum = left + right
  return Number.isSafeInteger(sum) ? sum : null
}

export function isValidStoredToken(value: unknown): value is number {
  return isNonNegativeSafeInteger(value)
}

export function normalizeModelName(raw: unknown, source: AutoSource): string {
  if (typeof raw !== 'string' || raw.length === 0) return UNKNOWN_MODEL
  if (source === 'deepseek') {
    if (raw.length > MAX_MODEL_NAME_LENGTH * 2 + 1) return UNKNOWN_MODEL
    if (raw.includes('\\')) return UNKNOWN_MODEL
    if (raw.startsWith('/') || raw.startsWith('~') || raw.startsWith('.')) return UNKNOWN_MODEL
    if (/^[A-Za-z]:/.test(raw)) return UNKNOWN_MODEL
    if (raw.toLowerCase().startsWith('arn:')) return UNKNOWN_MODEL
    const parts = raw.split('/')
    if (parts.length > 2) return UNKNOWN_MODEL
    if (parts.length === 1) return MODEL_NAME_RE.test(raw) ? raw : UNKNOWN_MODEL
    const organization = parts[0]
    const name = parts[1]
    if (!MODEL_NAME_RE.test(organization) || !MODEL_NAME_RE.test(name)) return UNKNOWN_MODEL
    return name
  }
  if (raw.length > MAX_MODEL_NAME_LENGTH) return UNKNOWN_MODEL
  return MODEL_NAME_RE.test(raw) ? raw : UNKNOWN_MODEL
}

/**
 * Keeps at most MAX_MODEL_NAMES distinct names per source (including
 * `unknown`) and folds every later name into `unknown`.
 */
export function createModelPool(maxNames: number = MAX_MODEL_NAMES): {
  accept(raw: unknown, source: AutoSource): string
} {
  const names = new Set<string>([UNKNOWN_MODEL])
  return {
    accept(raw: unknown, source: AutoSource): string {
      const candidate = normalizeModelName(raw, source)
      if (candidate === UNKNOWN_MODEL) return UNKNOWN_MODEL
      if (names.has(candidate)) return candidate
      if (names.size >= maxNames) return UNKNOWN_MODEL
      names.add(candidate)
      return candidate
    }
  }
}

/* ------------------------------------------------------------------ */
/* Storage keys, shards and validation                                 */
/* ------------------------------------------------------------------ */

export function autoShardKey(generation: number, shard: number): string {
  return `${AUTO_SHARD_PREFIX}.${generation}.${shard}`
}

export function isAutoShardKey(key: string): boolean {
  if (!key.startsWith(`${AUTO_SHARD_PREFIX}.`)) return false
  const rest = key.slice(AUTO_SHARD_PREFIX.length + 1)
  return /^\d+\.\d+$/.test(rest)
}

export function isAutoKey(key: string): boolean {
  return key === AUTO_INDEX_KEY || isAutoShardKey(key)
}

/** Index first, then shards, so a crash mid-clear cannot leave a dangling index. */
export function autoKeysInDeleteOrder(keys: readonly string[]): string[] {
  const index: string[] = []
  const shards: string[] = []
  for (const key of keys) {
    if (key === AUTO_INDEX_KEY) index.push(key)
    else if (isAutoShardKey(key)) shards.push(key)
  }
  return [...index, ...shards]
}

function parseCounts(value: unknown): AutoCounts | null {
  if (!isPlainObject(value)) return null
  const keys = Object.keys(value)
  if (keys.length !== AUTO_COUNT_KEYS.length) return null
  const counts: Record<string, number> = {}
  for (const key of AUTO_COUNT_KEYS) {
    if (!Object.hasOwn(value, key)) return null
    const entry = value[key]
    if (!isNonNegativeSafeInteger(entry)) return null
    counts[key] = entry
  }
  return counts as AutoCounts
}

export function parseAutoIndex(value: unknown): AutoIndex | null {
  if (!isPlainObject(value)) return null
  const keys = Object.keys(value)
  if (keys.length !== 6) return null
  if (value.formatVersion !== AUTO_FORMAT_VERSION) return null
  if (!isNonNegativeSafeInteger(value.generation) || value.generation < 1) return null
  if (
    !isNonNegativeSafeInteger(value.shardCount) ||
    value.shardCount > MAX_SHARDS
  ) {
    return null
  }
  if (!isValidTimezone(value.timezone)) return null
  if (!isNonNegativeSafeInteger(value.updatedAt)) return null
  const counts = parseCounts(value.counts)
  if (!counts) return null
  return {
    formatVersion: AUTO_FORMAT_VERSION,
    generation: value.generation,
    shardCount: value.shardCount,
    timezone: value.timezone,
    updatedAt: value.updatedAt,
    counts
  }
}

function parseStoredShardRows(value: unknown): AutoRow[] | null {
  if (!isPlainObject(value)) return null
  const keys = Object.keys(value)
  if (keys.length !== 2) return null
  if (value.formatVersion !== AUTO_FORMAT_VERSION) return null
  const rawRows = value.rows
  if (!Array.isArray(rawRows)) return null
  const rows: AutoRow[] = []
  for (const raw of rawRows) {
    if (!Array.isArray(raw) || (raw.length !== 4 && raw.length !== 9)) return null
    const date = raw[0]
    const source = sourceFromCode(raw[1])
    const model = raw[2]
    const tokens = raw[3]
    if (!isValidStoredDate(date) || !source) return null
    if (typeof model !== 'string' || !MODEL_NAME_RE.test(model)) return null
    if (!isValidStoredToken(tokens)) return null
    const row: AutoRow = { date, source, model, totalTokens: tokens }
    if (raw.length === 9) {
      const inputTokens = raw[4]
      const cachedInputTokens = raw[5]
      const outputTokens = raw[6]
      const calls = raw[7]
      const hourMask = raw[8]
      if (
        !isValidStoredToken(inputTokens) ||
        !isValidStoredToken(cachedInputTokens) ||
        !isValidStoredToken(outputTokens) ||
        !isValidStoredToken(calls) ||
        !isValidStoredToken(hourMask) ||
        hourMask > MAX_HOUR_MASK
      ) {
        return null
      }
      row.inputTokens = inputTokens
      row.cachedInputTokens = cachedInputTokens
      row.outputTokens = outputTokens
      row.calls = calls
      row.hourMask = hourMask
    }
    rows.push(row)
  }
  return rows
}

export function rowHasExtendedMetrics(row: AutoRow): boolean {
  return (
    row.inputTokens !== undefined &&
    row.cachedInputTokens !== undefined &&
    row.outputTokens !== undefined &&
    row.calls !== undefined &&
    row.hourMask !== undefined
  )
}

export function validateAutoRows(rows: AutoRow[]): boolean {
  if (!Array.isArray(rows)) return false
  const perSource: Record<string, number> = {}
  for (const source of AUTO_SOURCES) perSource[source] = 0
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return false
    if (!isValidStoredDate(row.date)) return false
    if (!isAutoSource(row.source)) return false
    if (typeof row.model !== 'string' || !MODEL_NAME_RE.test(row.model)) return false
    if (!isValidStoredToken(row.totalTokens)) return false
    const extendedFields = [
      row.inputTokens,
      row.cachedInputTokens,
      row.outputTokens,
      row.calls,
      row.hourMask
    ]
    const present = extendedFields.filter((value) => value !== undefined).length
    if (present !== 0 && present !== extendedFields.length) return false
    if (present > 0) {
      if (
        !isValidStoredToken(row.inputTokens) ||
        !isValidStoredToken(row.cachedInputTokens) ||
        !isValidStoredToken(row.outputTokens) ||
        !isValidStoredToken(row.calls) ||
        !isValidStoredToken(row.hourMask) ||
        (row.hourMask as number) > MAX_HOUR_MASK
      ) {
        return false
      }
    }
    perSource[row.source] += 1
    if (perSource[row.source] > MAX_AUTO_ROWS_PER_SOURCE) return false
  }
  return true
}

export function buildAutoShards(rows: AutoRow[]): { ok: true; shards: Array<Record<string, unknown>> } | { ok: false; code: AutoResultCode } {
  if (!validateAutoRows(rows)) return { ok: false, code: 'internal' }
  const sorted = [...rows].sort((left, right) => {
    if (left.date !== right.date) return left.date < right.date ? -1 : 1
    if (left.source !== right.source) return left.source < right.source ? -1 : 1
    if (left.model !== right.model) return left.model < right.model ? -1 : 1
    return 0
  })
  const header = '{"formatVersion":1,"rows":['
  const footer = ']}'
  const shards: Array<Record<string, unknown>> = []
  let current: unknown[][] = []
  let currentBytes = header.length + footer.length
  const flush = (): void => {
    if (current.length > 0) {
      shards.push({ formatVersion: AUTO_FORMAT_VERSION, rows: current })
      current = []
      currentBytes = header.length + footer.length
    }
  }
  for (const row of sorted) {
    const tuple: unknown[] = [row.date, sourceCodeFor(row.source), row.model, row.totalTokens]
    if (rowHasExtendedMetrics(row)) {
      tuple.push(
        row.inputTokens,
        row.cachedInputTokens,
        row.outputTokens,
        row.calls,
        row.hourMask
      )
    }
    const encoded = JSON.stringify(tuple)
    const extra = encoded.length + (current.length > 0 ? 1 : 0)
    if (current.length > 0 && currentBytes + extra > MAX_SHARD_BYTES) flush()
    if (header.length + encoded.length + footer.length > MAX_SHARD_BYTES) {
      return { ok: false, code: 'limit_reached' }
    }
    current.push(tuple)
    currentBytes += encoded.length + (current.length > 1 ? 1 : 0)
    if (shards.length + 1 > MAX_SHARDS) return { ok: false, code: 'limit_reached' }
  }
  flush()
  if (shards.length > MAX_SHARDS) return { ok: false, code: 'limit_reached' }
  for (const shard of shards) {
    if (JSON.stringify(shard).length > MAX_SHARD_BYTES) return { ok: false, code: 'internal' }
  }
  return { ok: true, shards }
}

export async function readAutoState(storage: Pick<AutoStorage, 'get'>): Promise<AutoReadResult> {
  let rawIndex: unknown
  try {
    rawIndex = await storage.get(AUTO_INDEX_KEY)
  } catch {
    return { ok: false, code: 'storage_failed' }
  }
  if (rawIndex === null || rawIndex === undefined) return { ok: true, state: null }
  const index = parseAutoIndex(rawIndex)
  if (!index) return { ok: false, code: 'storage_invalid' }
  const rows: AutoRow[] = []
  for (let shard = 0; shard < index.shardCount; shard++) {
    let rawShard: unknown
    try {
      rawShard = await storage.get(autoShardKey(index.generation, shard))
    } catch {
      return { ok: false, code: 'storage_failed' }
    }
    if (rawShard === null || rawShard === undefined) {
      return { ok: false, code: 'storage_invalid' }
    }
    const parsed = parseStoredShardRows(rawShard)
    if (!parsed) return { ok: false, code: 'storage_invalid' }
    rows.push(...parsed)
  }
  if (!validateAutoRows(rows)) return { ok: false, code: 'storage_invalid' }
  return { ok: true, state: { index, rows } }
}

async function deleteKeys(
  storage: Pick<AutoStorage, 'delete'>,
  keys: string[]
): Promise<void> {
  for (const key of keys) {
    try {
      await storage.delete(key)
    } catch {
      // Best effort cleanup; the index still never points at a partial generation.
    }
  }
}

export async function writeAutoState(
  storage: AutoStorage,
  options: {
    rows: AutoRow[]
    timezone: string
    updatedAt: number
    counts: AutoCounts
    previous: AutoIndex | null
  }
): Promise<AutoStoreResult> {
  if (!isValidTimezone(options.timezone)) return { ok: false, code: 'internal' }
  if (!isNonNegativeSafeInteger(options.updatedAt)) return { ok: false, code: 'internal' }
  const built = buildAutoShards(options.rows)
  if (!built.ok) return built
  const previous = options.previous
  const generation = previous ? previous.generation + 1 : 1
  if (!Number.isSafeInteger(generation) || generation < 1) {
    return { ok: false, code: 'limit_reached' }
  }
  const written: string[] = []
  for (let shard = 0; shard < built.shards.length; shard++) {
    const key = autoShardKey(generation, shard)
    try {
      await storage.set(key, built.shards[shard])
      written.push(key)
    } catch {
      await deleteKeys(storage, written)
      return { ok: false, code: 'storage_failed' }
    }
  }
  const index: AutoIndex = {
    formatVersion: AUTO_FORMAT_VERSION,
    generation,
    shardCount: built.shards.length,
    timezone: options.timezone,
    updatedAt: options.updatedAt,
    counts: cloneCounts(options.counts)
  }
  try {
    await storage.set(AUTO_INDEX_KEY, index)
  } catch {
    await deleteKeys(storage, written)
    if (previous) {
      try {
        await storage.set(AUTO_INDEX_KEY, previous)
      } catch {
        // Best effort restore of the previous index.
      }
    } else {
      try {
        await storage.delete(AUTO_INDEX_KEY)
      } catch {
        // Best effort cleanup of an unindexed generation.
      }
    }
    return { ok: false, code: 'storage_failed' }
  }
  const oldKeys: string[] = []
  if (previous) {
    for (let shard = 0; shard < previous.shardCount; shard++) {
      oldKeys.push(autoShardKey(previous.generation, shard))
    }
  }
  await deleteKeys(storage, oldKeys)
  try {
    const allKeys = await storage.keys()
    const keep = new Set<string>(written)
    const stale: string[] = []
    for (const key of allKeys) {
      if (isAutoShardKey(key) && !keep.has(key)) stale.push(key)
    }
    await deleteKeys(storage, stale)
  } catch {
    // Orphan shard cleanup is best effort; clear removes every auto key later.
  }
  return { ok: true, index }
}

export async function clearAutoKeys(
  storage: Pick<AutoStorage, 'keys' | 'delete'>
): Promise<{ ok: true; index: null } | { ok: false; code: AutoResultCode }> {
  let keys: string[]
  try {
    keys = await storage.keys()
  } catch {
    return { ok: false, code: 'storage_failed' }
  }
  let failed = false
  for (const key of autoKeysInDeleteOrder(keys)) {
    try {
      await storage.delete(key)
    } catch {
      failed = true
    }
  }
  if (failed) return { ok: false, code: 'storage_failed' }
  return { ok: true, index: null }
}

/* ------------------------------------------------------------------ */
/* Merging                                                             */
/* ------------------------------------------------------------------ */

/**
 * Auto history never shrinks: for the same date, source and model the larger
 * value wins, and dates/sources no longer found in current files stay saved.
 */
export function mergeAutoRows(previous: AutoRow[], current: AutoRow[]): AutoRow[] {
  const map = new Map<string, AutoRow>()
  const add = (row: AutoRow): void => {
    const key = `${row.date}\u0000${row.source}\u0000${row.model}`
    const existing = map.get(key)
    if (!existing) {
      map.set(key, { ...row })
      return
    }
    if (row.totalTokens > existing.totalTokens) {
      map.set(key, { ...row })
      return
    }
    if (row.totalTokens === existing.totalTokens && rowHasExtendedMetrics(row)) {
      map.set(key, { ...row })
    }
  }
  for (const row of previous) add(row)
  for (const row of current) add(row)
  return [...map.values()].sort((left, right) => {
    if (left.date !== right.date) return left.date < right.date ? -1 : 1
    if (left.source !== right.source) return left.source < right.source ? -1 : 1
    if (left.model !== right.model) return left.model < right.model ? -1 : 1
    return 0
  })
}

function groupKey(date: string, source: string): string {
  return `${date}\u0000${source}`
}

/**
 * Same source and day keeps exactly one side: the larger total. Totals are
 * never added together.
 */
export function mergeAutoWithManual(
  autoRows: AutoRow[],
  manualSources: ManualSourceLike[]
): MergedUsageRow[] {
  interface Group {
    total: number
    rows: MergedUsageRow[]
  }
  const autoGroups = new Map<string, Group>()
  const manualGroups = new Map<string, Group>()
  const push = (map: Map<string, Group>, key: string, row: MergedUsageRow): void => {
    const group = map.get(key)
    if (group) {
      const sum = safeTokenSum(group.total, row.totalTokens)
      if (sum === null) return
      group.total = sum
      group.rows.push(row)
    } else {
      map.set(key, { total: row.totalTokens, rows: [row] })
    }
  }
  for (const row of autoRows) {
    push(autoGroups, groupKey(row.date, row.source), {
      date: row.date,
      source: row.source,
      model: row.model,
      totalTokens: row.totalTokens
    })
  }
  for (const source of manualSources) {
    for (const row of source.rows) {
      push(manualGroups, groupKey(row.date, source.agent), {
        date: row.date,
        source: source.agent,
        model: row.model,
        totalTokens: row.totalTokens
      })
    }
  }
  const keys = new Set<string>()
  for (const key of autoGroups.keys()) keys.add(key)
  for (const key of manualGroups.keys()) keys.add(key)
  const merged: MergedUsageRow[] = []
  for (const key of keys) {
    const auto = autoGroups.get(key)
    const manual = manualGroups.get(key)
    if (auto && manual) {
      const chosen = auto.total >= manual.total ? auto : manual
      merged.push(...chosen.rows)
    } else if (auto) {
      merged.push(...auto.rows)
    } else if (manual) {
      merged.push(...manual.rows)
    }
  }
  return merged.sort((left, right) => {
    if (left.date !== right.date) return left.date < right.date ? -1 : 1
    if (left.source !== right.source) return left.source < right.source ? -1 : 1
    if (left.model !== right.model) return left.model < right.model ? -1 : 1
    return 0
  })
}

/**
 * Returns the subset of automatic rows whose source+day wins over manual
 * data (ties keep the automatic day). Used for automatic-only Insights
 * aggregates so the same source/day is never counted twice.
 */
export function selectAutoRowsForDisplay(
  autoRows: AutoRow[],
  manualSources: ManualSourceLike[]
): AutoRow[] {
  const autoTotals = new Map<string, number>()
  const manualTotals = new Map<string, number>()
  for (const row of autoRows) {
    const key = groupKey(row.date, row.source)
    const next = safeTokenSum(autoTotals.get(key) ?? 0, row.totalTokens)
    if (next !== null) autoTotals.set(key, next)
  }
  for (const source of manualSources) {
    for (const row of source.rows) {
      const key = groupKey(row.date, source.agent)
      const next = safeTokenSum(manualTotals.get(key) ?? 0, row.totalTokens)
      if (next !== null) manualTotals.set(key, next)
    }
  }
  return autoRows.filter((row) => {
    const key = groupKey(row.date, row.source)
    const autoTotal = autoTotals.get(key) ?? 0
    const manualTotal = manualTotals.get(key)
    return manualTotal === undefined || autoTotal >= manualTotal
  })
}

export function totalTokensOf(rows: ReadonlyArray<{ totalTokens: number }>): number {
  let total = 0
  for (const row of rows) {
    const next = safeTokenSum(total, row.totalTokens)
    if (next === null) return Number.MAX_SAFE_INTEGER
    total = next
  }
  return total
}
