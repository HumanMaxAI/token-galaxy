/**
 * Validation, normalization, de-duplication and conflict handling for user-selected
 * Codex / Claude Code usage summary JSON.
 *
 * Only the fields needed for drawing are retained: date, agent, model, total_tokens,
 * coverage and timezone (plus the source fingerprint). Everything else in the input
 * (provider, session ids, diagnostics, notes, ...) is ignored.
 */

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024
export const MAX_DAILY_ROWS = 20_000
export const MAX_NAME_LENGTH = 200

export interface SourceRange {
  from: string
  to: string
}

export interface UsageRow {
  date: string
  model: string
  totalTokens: number
}

export interface UsageSource {
  sourceId: string
  agent: string
  timezone: string
  coverage: SourceRange
  rows: UsageRow[]
}

/** The minimal point model from the design document. */
export interface UsagePoint {
  date: string
  agent: string
  model: string
  totalTokens: number
  sourceId: string
}

export interface GalaxyDataset {
  formatVersion: 1
  sources: UsageSource[]
}

export type ImportErrorCode =
  | 'too_large'
  | 'invalid_json'
  | 'invalid_root'
  | 'summary_only'
  | 'missing_daily_series'
  | 'invalid_daily_by_model'
  | 'too_many_rows'
  | 'invalid_date'
  | 'invalid_coverage'
  | 'date_outside_coverage'
  | 'invalid_timezone'
  | 'invalid_agent'
  | 'agent_required'
  | 'invalid_model'
  | 'unsafe_model'
  | 'invalid_total_tokens'
  | 'total_overflow'
  | 'timezone_conflict'
  | 'overlap_conflict'
  | 'storage_failed'

export interface ImportFailure {
  ok: false
  code: ImportErrorCode
  message: string
  details?: Record<string, string | number>
}

export interface ImportSuccess {
  ok: true
  status: 'added' | 'replaced' | 'duplicate'
  dataset: GalaxyDataset
  source: UsageSource
  replacedSourceIds: string[]
  message: string
}

export interface ParseSuccess {
  ok: true
  source: UsageSource
}

export type ParseResult = ParseSuccess | ImportFailure
export type ImportResult = ImportSuccess | ImportFailure

export interface ParseOptions {
  /** Explicit agent chosen by the user when the file has no top-level agent. */
  agent?: string | null
  maxBytes?: number
  maxRows?: number
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** True for a real calendar date in YYYY-MM-DD form. */
export function isValidDateString(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = DATE_RE.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1970 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return false
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  date.setUTCHours(0, 0, 0, 0)
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

/** True for an IANA timezone name accepted by the runtime's Intl implementation. */
export function isValidTimeZone(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const zone = value.trim()
  if (!zone || zone.length > 100) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(0)
    return true
  } catch {
    return false
  }
}

function hasControlChars(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(value)
}

function normalizeName(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_NAME_LENGTH) return null
  if (hasControlChars(trimmed)) return null
  if (trimmed.includes('<') || trimmed.includes('>')) return null
  return trimmed
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function truncateForMessage(value: unknown): string {
  let text: string
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value)
  } catch {
    text = String(value)
  }
  if (text === undefined) text = String(value)
  return text.length > 80 ? `${text.slice(0, 77)}...` : text
}

function failure(
  code: ImportErrorCode,
  message: string,
  details?: Record<string, string | number>
): ImportFailure {
  return details ? { ok: false, code, message, details } : { ok: false, code, message }
}

export function emptyDataset(): GalaxyDataset {
  return { formatVersion: 1, sources: [] }
}

function fnv1a64(text: string): string {
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  const bytes = new TextEncoder().encode(text)
  for (const byte of bytes) {
    hash ^= BigInt(byte)
    hash = (hash * prime) & mask
  }
  return hash.toString(16).padStart(16, '0')
}

/** Stable fingerprint of the retained, normalized source content. */
export function fingerprintSource(input: Omit<UsageSource, 'sourceId'>): string {
  const rows = input.rows
    .map((row) => `${row.date}|${row.model}|${row.totalTokens}`)
    .join(';')
  const canonical = [
    'v1',
    input.agent,
    input.timezone,
    input.coverage.from,
    input.coverage.to,
    rows
  ].join('\n')
  return `src_${fnv1a64(canonical)}`
}

function parseAgent(raw: unknown): { kind: 'missing' } | { kind: 'value'; value: string } | { kind: 'invalid' } {
  if (raw === undefined || raw === null) return { kind: 'missing' }
  if (typeof raw !== 'string') return { kind: 'invalid' }
  if (!raw.trim()) return { kind: 'missing' }
  const normalized = normalizeName(raw)
  if (normalized === null) return { kind: 'invalid' }
  return { kind: 'value', value: normalized }
}

function parseModel(raw: unknown): string | null {
  if (raw === undefined || raw === null) return 'Unknown'
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return 'Unknown'
  if (trimmed.length > MAX_NAME_LENGTH) return null
  if (hasControlChars(trimmed)) return null
  if (trimmed.includes('<') || trimmed.includes('>')) return null
  return trimmed
}

export function parseUsageJson(text: string, options: ParseOptions = {}): ParseResult {
  if (typeof text !== 'string') {
    return failure('invalid_json', 'The input is not text.')
  }
  const maxBytes = options.maxBytes ?? MAX_IMPORT_BYTES
  const maxRows = options.maxRows ?? MAX_DAILY_ROWS
  const bytes = new TextEncoder().encode(text).byteLength
  if (bytes > maxBytes) {
    return failure(
      'too_large',
      `The input is ${bytes} bytes; the limit is ${maxBytes} bytes. Existing data was not changed.`,
      { bytes, limit: maxBytes }
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return failure('invalid_json', 'The input is not valid JSON. Existing data was not changed.')
  }
  if (!isPlainObject(parsed)) {
    return failure('invalid_root', 'The JSON root must be an object. Existing data was not changed.')
  }
  return parseUsageObject(parsed, options)
}

function parseUsageObject(
  object: Record<string, unknown>,
  options: ParseOptions
): ParseResult {
  const maxRows = options.maxRows ?? MAX_DAILY_ROWS

  const timezoneRaw = object.timezone
  if (!isValidTimeZone(timezoneRaw)) {
    return failure('invalid_timezone', 'The timezone field is missing or is not a valid IANA timezone.')
  }
  const timezone = timezoneRaw.trim()

  const coverageRaw = object.coverage
  if (!isPlainObject(coverageRaw)) {
    return failure('invalid_coverage', 'The coverage field must be an object with from and to dates.')
  }
  const from = coverageRaw.from
  const to = coverageRaw.to
  if (!isValidDateString(from) || !isValidDateString(to)) {
    return failure('invalid_coverage', 'coverage.from and coverage.to must be valid YYYY-MM-DD dates.')
  }
  if (from > to) {
    return failure('invalid_coverage', 'coverage.from must not be after coverage.to.')
  }
  const coverage: SourceRange = { from, to }

  const fileAgent = parseAgent(object.agent)
  if (fileAgent.kind === 'invalid') {
    return failure('invalid_agent', 'The agent field must be a short plain-text name.')
  }
  let agent: string
  if (fileAgent.kind === 'value') {
    agent = fileAgent.value
  } else {
    const chosen = parseAgent(options.agent)
    if (chosen.kind === 'invalid') {
      return failure('invalid_agent', 'The selected agent name must be a short plain-text name.')
    }
    if (chosen.kind === 'missing') {
      return failure(
        'agent_required',
        'This file has no agent field. Select an agent explicitly before importing; the agent is not guessed from model names.'
      )
    }
    agent = chosen.value
  }

  const dailyRaw = object.daily_by_model
  const hasSummary = object.summary !== undefined && object.summary !== null
  if (dailyRaw === undefined || dailyRaw === null) {
    if (hasSummary) {
      return failure(
        'summary_only',
        'This file only has a summary and no daily_by_model series; no daily distribution can be inferred.'
      )
    }
    return failure('missing_daily_series', 'The required daily_by_model array is missing.')
  }
  if (!Array.isArray(dailyRaw)) {
    return failure('invalid_daily_by_model', 'daily_by_model must be an array.')
  }
  if (dailyRaw.length === 0) {
    if (hasSummary) {
      return failure(
        'summary_only',
        'This file only has a summary and an empty daily_by_model array; no daily distribution can be inferred.'
      )
    }
    return failure('missing_daily_series', 'daily_by_model is empty; a complete daily series is required.')
  }
  if (dailyRaw.length > maxRows) {
    return failure(
      'too_many_rows',
      `daily_by_model has ${dailyRaw.length} rows; the limit is ${maxRows}.`,
      { rows: dailyRaw.length, limit: maxRows }
    )
  }

  const combined = new Map<string, UsageRow>()
  for (let index = 0; index < dailyRaw.length; index++) {
    const rowRaw = dailyRaw[index]
    if (!isPlainObject(rowRaw)) {
      return failure('invalid_daily_by_model', `daily_by_model row ${index} is not an object.`)
    }
    const date = rowRaw.date
    if (!isValidDateString(date)) {
      return failure(
        'invalid_date',
        `daily_by_model row ${index} has an invalid date: ${truncateForMessage(date)}.`,
        { row: index }
      )
    }
    if (date < coverage.from || date > coverage.to) {
      return failure(
        'date_outside_coverage',
        `daily_by_model row ${index} (${date}) is outside coverage ${coverage.from}..${coverage.to}.`,
        { row: index }
      )
    }
    const model = parseModel(rowRaw.model)
    if (model === null) {
      const rawModel = rowRaw.model
      if (typeof rawModel === 'string' && (rawModel.includes('<') || rawModel.includes('>'))) {
        return failure(
          'unsafe_model',
          `daily_by_model row ${index} has a model name containing HTML markup; it was rejected.`,
          { row: index }
        )
      }
      return failure('invalid_model', `daily_by_model row ${index} has an invalid model name.`, {
        row: index
      })
    }
    const tokens = rowRaw.total_tokens
    if (!isNonNegativeSafeInteger(tokens)) {
      return failure(
        'invalid_total_tokens',
        `daily_by_model row ${index} must have total_tokens as a non-negative safe integer.`,
        { row: index }
      )
    }
    const key = `${date}\u0000${model}`
    const previous = combined.get(key)
    if (previous) {
      const sum = previous.totalTokens + tokens
      if (!Number.isSafeInteger(sum)) {
        return failure('total_overflow', 'The summed token count exceeds the safe integer range.')
      }
      previous.totalTokens = sum
    } else {
      combined.set(key, { date, model, totalTokens: tokens })
    }
  }

  const rows = [...combined.values()].sort((left, right) => {
    if (left.date !== right.date) return left.date < right.date ? -1 : 1
    if (left.model !== right.model) return left.model < right.model ? -1 : 1
    return 0
  })
  let total = 0
  for (const row of rows) {
    total += row.totalTokens
    if (!Number.isSafeInteger(total)) {
      return failure('total_overflow', 'The source token total exceeds the safe integer range.')
    }
  }

  const withoutId: Omit<UsageSource, 'sourceId'> = { agent, timezone, coverage, rows }
  const source: UsageSource = { sourceId: fingerprintSource(withoutId), ...withoutId }
  return { ok: true, source }
}

function rangesOverlap(left: SourceRange, right: SourceRange): boolean {
  return left.from <= right.to && right.from <= left.to
}

/**
 * Applies a parsed source to a dataset.
 *
 * - The exact same content is a no-op (duplicate).
 * - A new export for the same agent that fully covers an existing source's range
 *   replaces that source instead of adding to it.
 * - Partial overlaps, a narrower export inside an existing range, or a different
 *   timezone are conflicts: the import is refused and the dataset is unchanged.
 */
export function importSource(dataset: GalaxyDataset, source: UsageSource): ImportResult {
  const existing = dataset.sources.find((item) => item.sourceId === source.sourceId)
  if (existing) {
    return {
      ok: true,
      status: 'duplicate',
      dataset,
      source: existing,
      replacedSourceIds: [],
      message: `This exact ${source.agent} export is already imported; nothing changed.`
    }
  }

  const differentTimezone = dataset.sources.find((item) => item.timezone !== source.timezone)
  if (differentTimezone) {
    return failure(
      'timezone_conflict',
      `Timezone conflict: existing ${differentTimezone.agent} data uses ${differentTimezone.timezone}, but this file uses ${source.timezone}. All imported dates must use the same timezone; existing data was not changed.`,
      { existing: differentTimezone.timezone, incoming: source.timezone }
    )
  }

  const overlapping = dataset.sources.filter(
    (item) => item.agent === source.agent && rangesOverlap(item.coverage, source.coverage)
  )
  const replaced: UsageSource[] = []
  for (const old of overlapping) {
    const coversOld =
      source.coverage.from <= old.coverage.from && source.coverage.to >= old.coverage.to
    if (!coversOld) {
      return failure(
        'overlap_conflict',
        `Date overlap conflict for ${source.agent}: new range ${source.coverage.from}..${source.coverage.to} overlaps existing range ${old.coverage.from}..${old.coverage.to}, but the new range does not fully cover the old range. The newer export cannot be determined, so existing data was not changed.`,
        {
          agent: source.agent,
          incomingFrom: source.coverage.from,
          incomingTo: source.coverage.to,
          existingFrom: old.coverage.from,
          existingTo: old.coverage.to
        }
      )
    }
    replaced.push(old)
  }

  const replacedSourceIds = replaced.map((item) => item.sourceId)
  let sources: UsageSource[]
  if (replacedSourceIds.length > 0) {
    const firstIndex = dataset.sources.findIndex((item) => replacedSourceIds.includes(item.sourceId))
    sources = dataset.sources.filter((item) => !replacedSourceIds.includes(item.sourceId))
    sources.splice(Math.min(firstIndex, sources.length), 0, source)
  } else {
    sources = [...dataset.sources, source]
  }
  const next: GalaxyDataset = { formatVersion: 1, sources }
  const status = replacedSourceIds.length > 0 ? 'replaced' : 'added'
  const message =
    status === 'replaced'
      ? `Replaced ${replacedSourceIds.length} older ${source.agent} source(s) with the new ${source.coverage.from}..${source.coverage.to} snapshot.`
      : `Imported ${source.agent} data for ${source.coverage.from}..${source.coverage.to}.`
  return {
    ok: true,
    status,
    dataset: next,
    source,
    replacedSourceIds,
    message
  }
}

export function importUsageJson(
  text: string,
  dataset: GalaxyDataset,
  options: ParseOptions = {}
): ImportResult {
  const parsed = parseUsageJson(text, options)
  if (!parsed.ok) return parsed
  return importSource(dataset, parsed.source)
}

export function sourceTotalTokens(source: UsageSource): number {
  let total = 0
  for (const row of source.rows) total += row.totalTokens
  return total
}

export function datasetTotalTokens(dataset: GalaxyDataset): number {
  let total = 0
  for (const source of dataset.sources) total += sourceTotalTokens(source)
  return total
}

export function datasetTimezones(dataset: GalaxyDataset): string[] {
  const zones = new Set<string>()
  for (const source of dataset.sources) zones.add(source.timezone)
  return [...zones].sort()
}

export function toUsagePoints(dataset: GalaxyDataset): UsagePoint[] {
  const points: UsagePoint[] = []
  for (const source of dataset.sources) {
    for (const row of source.rows) {
      points.push({
        date: row.date,
        agent: source.agent,
        model: row.model,
        totalTokens: row.totalTokens,
        sourceId: source.sourceId
      })
    }
  }
  return points
}

/** Validates a value loaded from plugin storage. Returns null when it is not a known dataset. */
export function validateDataset(value: unknown): GalaxyDataset | null {
  if (!isPlainObject(value)) return null
  if (value.formatVersion !== 1) return null
  if (!Array.isArray(value.sources)) return null
  if (value.sources.length > 1000) return null
  const sources: UsageSource[] = []
  const ids = new Set<string>()
  for (const rawSource of value.sources) {
    if (!isPlainObject(rawSource)) return null
    if (typeof rawSource.sourceId !== 'string') return null
    if (typeof rawSource.agent !== 'string') return null
    const agent = normalizeName(rawSource.agent)
    if (agent === null) return null
    if (!isValidTimeZone(rawSource.timezone)) return null
    const timezone = rawSource.timezone.trim()
    if (!isPlainObject(rawSource.coverage)) return null
    const from = rawSource.coverage.from
    const to = rawSource.coverage.to
    if (!isValidDateString(from) || !isValidDateString(to) || from > to) return null
    if (!Array.isArray(rawSource.rows) || rawSource.rows.length === 0) return null
    if (rawSource.rows.length > MAX_DAILY_ROWS) return null
    const rows: UsageRow[] = []
    for (const rawRow of rawSource.rows) {
      if (!isPlainObject(rawRow)) return null
      if (!isValidDateString(rawRow.date) || rawRow.date < from || rawRow.date > to) return null
      if (typeof rawRow.model !== 'string' || normalizeName(rawRow.model) === null) return null
      if (!isNonNegativeSafeInteger(rawRow.totalTokens)) return null
      rows.push({
        date: rawRow.date,
        model: rawRow.model.trim(),
        totalTokens: rawRow.totalTokens
      })
    }
    const expectedId = fingerprintSource({ agent, timezone, coverage: { from, to }, rows })
    if (rawSource.sourceId !== expectedId) return null
    if (ids.has(expectedId)) return null
    ids.add(expectedId)
    sources.push({
      sourceId: expectedId,
      agent,
      timezone,
      coverage: { from, to },
      rows
    })
  }
  return { formatVersion: 1, sources }
}
