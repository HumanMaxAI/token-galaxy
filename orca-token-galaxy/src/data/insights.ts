/**
 * Pure, Orca-independent calculations for the Insights page.
 *
 * The core blocks (totals, top models, share by lab, weekly champions, model
 * half-lives, open-weight share, staying power) are derived from the imported
 * usage points and dataset sources. The optional blocks (open-weight cost,
 * weekly rhythm, tool comparison) come from the optional `insights` JSON
 * string in `src/panel/default-data.ts` and are validated independently: a
 * broken or wrong-shaped section is simply absent and never affects the
 * blocks that can still be computed.
 */

import {
  DAY_MS,
  addDaysToDate,
  displayAgentName,
  formatDay,
  formatDayWithYear,
  formatTokens,
  spansCalendarYears
} from '../render/format'

export type LabKey = 'DeepSeek' | 'Anthropic' | 'OpenAI' | 'Google' | 'xAI' | 'Cursor' | 'Other'

export const LAB_ORDER: readonly LabKey[] = [
  'DeepSeek',
  'Anthropic',
  'OpenAI',
  'Google',
  'xAI',
  'Cursor',
  'Other'
]

/** A company always keeps the same color in Insights. */
export const LAB_COLORS: Readonly<Record<LabKey, string>> = {
  DeepSeek: '#00a888',
  Anthropic: '#e76624',
  OpenAI: '#338ced',
  Google: '#45b8c9',
  xAI: '#d28e05',
  Cursor: '#9887ef',
  Other: '#7d8190'
}

/** Vendors shown by the Model half-lives legend and row colors. */
export type HalfLifeVendorKey = LabKey | 'Z.ai'

/** Half-lives adds Z.ai (GLM) while other charts keep the existing lab set. */
export const HALF_LIFE_VENDOR_ORDER: readonly HalfLifeVendorKey[] = [
  'DeepSeek',
  'Anthropic',
  'OpenAI',
  'Google',
  'Z.ai',
  'xAI',
  'Cursor',
  'Other'
]

export const HALF_LIFE_VENDOR_COLORS: Readonly<Record<HalfLifeVendorKey, string>> = {
  ...LAB_COLORS,
  'Z.ai': '#9887ef'
}

/** Deterministic per-model colors for the Weekly champions bars/legend. */
export const CHAMPION_PALETTE: readonly string[] = [
  '#00a888',
  '#338ced',
  '#9887ef',
  '#e76624',
  '#d28e05',
  '#7d8190',
  '#9dc8f7',
  '#e05a8a',
  '#45b8c9',
  '#b6d5f8',
  '#8fbf6a',
  '#d67ab1'
]

/** One-source marker/shade colors from the confirmed design. */
export const ONE_SOURCE_COLOR = '#1b202b'
export const ONE_SOURCE_BORDER = '#434956'

export const RHYTHM_RAMP: readonly string[] = [
  '#12151e',
  '#0e3d7e',
  '#1757ac',
  '#2370cd',
  '#338ced',
  '#6aabf1',
  '#b6d5f8'
]

export const WEEKDAY_LABELS: readonly string[] = [
  'Mon',
  'Tue',
  'Wed',
  'Thu',
  'Fri',
  'Sat',
  'Sun'
]

export interface InsightPoint {
  date: string
  model: string
  totalTokens: number
  /** Agent/tool that produced the row, when available from the dataset. */
  agent?: string
  /** Deduplication key of the exported source, when available. */
  sourceId?: string
}

/** Minimal source metadata accepted from a Galaxy dataset. */
export interface InsightSourceMeta {
  sourceId: string
  agent: string
  coverage?: { from: string; to: string }
}

export interface InsightRow {
  date: string
  model: string
  tokens: number
}

export interface MonthlyStackSegment {
  key: string
  label: string
  color: string
  tokens: number
  share: number
}

export interface MonthlyStackBar {
  month: string
  label: string
  totalTokens: number
  segments: MonthlyStackSegment[]
}

export interface MonthlyStackSeries {
  key: string
  label: string
  color: string
}

export interface MonthlyStackChart {
  months: string[]
  labels: string[]
  series: MonthlyStackSeries[]
  bars: MonthlyStackBar[]
}

export interface OpenWeightPoint {
  month: string
  label: string
  totalTokens: number
  openTokens: number
  share: number
  valueLabel: string
  tooltip: string
}

export interface OpenWeightChart {
  months: string[]
  labels: string[]
  points: OpenWeightPoint[]
}

export interface StayingPowerEntry {
  model: string
  label: string
  weeks: number
  firstUsed: string
  width: number
  tooltip: string
}

export interface StayingPowerData {
  activeWeeks: number
  maxWeeks: number
  models: StayingPowerEntry[]
}

export interface TopModelEntry {
  model: string
  label: string
  tokens: number
  share: number
  shareLabel: string
  tokensLabel: string
  firstUsed: string
  width: number
  tooltip: string
}

export interface TopModelsData {
  totalModels: number
  shownModels: number
  coverageShare: number
  subtitle: string
  models: TopModelEntry[]
}

export interface ToolInsight {
  agent: string
  input: number
  cached: number
  output: number
  calls: number
}

export interface SpendInsight {
  month: string
  /** USD charged, or null when the export has no cost data for the month. */
  usd: number | null
  tokens: number
}

export interface BillPoint {
  month: string
  label: string
  /** Null means unknown (no cost data); 0 is a real zero. */
  usd: number | null
  tokens: number
  valueLabel: string
  tooltip: string
}

export interface DeepSeekBillData {
  months: string[]
  labels: string[]
  maxUsd: number
  points: BillPoint[]
}

export interface WeeklyRhythmData {
  hours: number[][]
  maxDays: number
  ramp: readonly string[]
  weekdays: readonly string[]
}

export interface WeeklyChampionEntry {
  model: string
  label: string
  color: string
  tokens: number
  share: number
  shareLabel: string
  tooltip: string
}

export interface WeeklyChampionSeriesEntry {
  model: string
  label: string
  color: string
  weeks: number
  tokens: number
}

export interface WeekSourceCoverage {
  sourceKey: string
  sourceId: string
  label: string
  days: number
  active: boolean
}

export interface WeeklyChampionsWeek {
  key: string
  start: string
  end: string
  recorded: boolean
  totalTokens: number
  /** True for a recorded week whose recorded tokens sum to zero. */
  zero: boolean
  singleSource: boolean
  missingSources: string[]
  sourceNote: string
  sources: WeekSourceCoverage[]
  /** Present models for a week with a positive total; empty for empty/zero weeks. */
  champions: WeeklyChampionEntry[]
  /** Tooltip for an empty or recorded-zero week (no champion). */
  emptyTooltip: string
}

export interface WeeklyChampionsData {
  weeks: WeeklyChampionsWeek[]
  /** Champion models in legend order with their assigned bars color. */
  series: WeeklyChampionSeriesEntry[]
  weekCount: number
  activeWeeks: number
  singleSourceWeeks: number
  rangeLabel: string
  subtitle: string
  /** One entry per week; empty strings are non-tick columns. */
  axisLabels: string[]
  showOneSourceLegend: boolean
}

export interface HalfLifeLabEntry {
  key: HalfLifeVendorKey
  label: string
  color: string
}

export interface HalfLifeAxisTick {
  label: string
  /** Position along the true calendar timeline, 0..1. */
  position: number
}

export interface ModelHalfLifeRow {
  model: string
  label: string
  lab: HalfLifeVendorKey
  color: string
  totalTokens: number
  firstUsed: string
  /** Index of the highest weekly share (first occurrence), for initial keyboard focus. */
  peakWeek: number
  /** Weekly share fractions; null means missing (no recorded row that week). */
  values: Array<number | null>
}

export interface ModelHalfLivesWeek {
  key: string
  start: string
  end: string
  recorded: boolean
  totalTokens: number
  zero: boolean
  singleSource: boolean
  missingSources: string[]
  sourceNote: string
  sources: WeekSourceCoverage[]
}

export interface ModelHalfLivesData {
  weeks: ModelHalfLivesWeek[]
  rows: ModelHalfLifeRow[]
  labs: HalfLifeLabEntry[]
  totalModels: number
  shownModels: number
  singleSourceWeeks: number
  showOneSourceLegend: boolean
  rangeLabel: string
  subtitle: string
  axisTicks: HalfLifeAxisTick[]
}

export interface InsightsTotals {
  totalTokens: number
  modelsUsed: number
  /** Fraction of input read from cache, or null when tool data is absent. */
  cacheShare: number | null
  /** Sum of the USD bill, or null when spend data is absent. */
  billUsd: number | null
}

export interface ParsedInsights {
  hours: number[][] | null
  tools: ToolInsight[] | null
  spend: SpendInsight[] | null
}

export interface InsightsReport {
  hasUsage: boolean
  totals: InsightsTotals | null
  topModels: TopModelsData | null
  shareByLab: MonthlyStackChart | null
  weeklyChampions: WeeklyChampionsData | null
  modelHalfLives: ModelHalfLivesData | null
  openWeight: OpenWeightChart | null
  stayingPower: StayingPowerData | null
  bill: DeepSeekBillData | null
  rhythm: WeeklyRhythmData | null
  tools: ToolInsight[] | null
}

const DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}/
const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
]

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

export function labForModel(model: string): LabKey {
  const value = model.trim().toLowerCase()
  if (/^claude/.test(value)) return 'Anthropic'
  if (/^(gpt|codex)/.test(value)) return 'OpenAI'
  if (/^gemini/.test(value)) return 'Google'
  if (/^deepseek/.test(value)) return 'DeepSeek'
  if (/^grok/.test(value)) return 'xAI'
  if (/^(cursor|composer|github_bugbot)/.test(value)) return 'Cursor'
  return 'Other'
}

/** Half-lives vendor mapping: GLM belongs to Z.ai; Kimi stays in Other. */
export function halfLifeVendorForModel(model: string): HalfLifeVendorKey {
  const value = model.trim().toLowerCase()
  if (/^(glm|zhipu)/.test(value)) return 'Z.ai'
  return labForModel(model)
}

export function isOpenWeightModel(model: string): boolean {
  return /^(deepseek|glm|kimi)/.test(model.trim().toLowerCase())
}

/** Percentage formatter from the Insights prototype. */
export function formatPercent(fraction: number): string {
  if (!Number.isFinite(fraction)) return '0%'
  const decimals = fraction > 0 && fraction < 0.1 ? 1 : 0
  return `${(fraction * 100).toFixed(decimals)}%`
}

/** Share label that shows tiny non-zero shares as "<1%". */
export function formatShareLabel(fraction: number): string {
  if (!Number.isFinite(fraction)) return '0%'
  if (fraction > 0 && fraction < 0.01) return '<1%'
  return formatPercent(fraction)
}

/** Model label formatter from the Insights prototype's Staying power block. */
export function prettifyStayingModel(model: string): string {
  return model
    .replace(/^claude-/, '')
    .replace(/^deepseek-/, 'DeepSeek ')
    .replace(/^gpt-/, 'GPT-')
    .replace(/-(\d)-(\d)$/, ' $1.$2')
    .replace(/([a-z\d])-(?=[a-z\d])/gi, '$1 ')
    .replace(/(^| )([a-z])/g, (_match, lead: string, letter: string) => lead + letter.toUpperCase())
}

function monthLabel(monthKey: string, includeYear: boolean): string {
  const year = Number(monthKey.slice(0, 4))
  const monthIndex = Number(monthKey.slice(5, 7)) - 1
  const short = MONTH_NAMES[monthIndex] ?? monthKey
  return includeYear ? `${short} ${year}` : short
}

function normalizeRows(points: ReadonlyArray<InsightPoint>): InsightRow[] {
  const rows: InsightRow[] = []
  for (const point of points) {
    if (!point || typeof point.date !== 'string' || !DATE_PREFIX_RE.test(point.date)) continue
    if (!(typeof point.totalTokens === 'number' && Number.isFinite(point.totalTokens))) continue
    if (point.totalTokens <= 0) continue
    const model = typeof point.model === 'string' ? point.model : ''
    rows.push({ date: point.date.slice(0, 10), model, tokens: point.totalTokens })
  }
  return rows
}

function monthsOfRows(rows: ReadonlyArray<InsightRow>): string[] {
  const months = new Set<string>()
  for (const row of rows) months.add(row.date.slice(0, 7))
  return [...months].sort()
}

function hasMultipleYears(months: ReadonlyArray<string>): boolean {
  const years = new Set<string>()
  for (const month of months) years.add(month.slice(0, 4))
  return years.size > 1
}

function buildStackChart(
  rows: ReadonlyArray<InsightRow>,
  months: ReadonlyArray<string>,
  multiYear: boolean,
  series: ReadonlyArray<MonthlyStackSeries>,
  keyForRow: (row: InsightRow) => string
): MonthlyStackChart {
  const tokensByMonth = new Map<string, Map<string, number>>()
  for (const row of rows) {
    const month = row.date.slice(0, 7)
    let groups = tokensByMonth.get(month)
    if (!groups) {
      groups = new Map<string, number>()
      tokensByMonth.set(month, groups)
    }
    const key = keyForRow(row)
    groups.set(key, (groups.get(key) ?? 0) + row.tokens)
  }
  const labels = months.map((month) => monthLabel(month, multiYear))
  const bars: MonthlyStackBar[] = months.map((month, index) => {
    const groups = tokensByMonth.get(month) ?? new Map<string, number>()
    let totalTokens = 0
    for (const value of groups.values()) totalTokens += value
    const segments: MonthlyStackSegment[] = []
    for (const item of series) {
      const tokens = groups.get(item.key) ?? 0
      if (tokens <= 0 || totalTokens <= 0) continue
      segments.push({
        key: item.key,
        label: item.label,
        color: item.color,
        tokens,
        share: tokens / totalTokens
      })
    }
    return {
      month,
      label: labels[index],
      totalTokens,
      segments
    }
  })
  return { months: [...months], labels, series: [...series], bars }
}

function buildShareByLab(rows: ReadonlyArray<InsightRow>, months: ReadonlyArray<string>, multiYear: boolean): MonthlyStackChart {
  const series: MonthlyStackSeries[] = LAB_ORDER.map((lab) => ({
    key: lab,
    label: lab,
    color: LAB_COLORS[lab]
  }))
  return buildStackChart(rows, months, multiYear, series, (row) => labForModel(row.model))
}

function buildOpenWeight(rows: ReadonlyArray<InsightRow>, months: ReadonlyArray<string>, multiYear: boolean): OpenWeightChart {
  const totals = new Map<string, { total: number; open: number }>()
  for (const month of months) totals.set(month, { total: 0, open: 0 })
  for (const row of rows) {
    const month = row.date.slice(0, 7)
    const entry = totals.get(month)
    if (!entry) continue
    entry.total += row.tokens
    if (isOpenWeightModel(row.model)) entry.open += row.tokens
  }
  const labels = months.map((month) => monthLabel(month, multiYear))
  const points: OpenWeightPoint[] = months.map((month, index) => {
    const entry = totals.get(month) ?? { total: 0, open: 0 }
    const share = entry.total > 0 ? entry.open / entry.total : 0
    const label = labels[index]
    const valueLabel = share > 0 ? (share < 0.01 ? '<1%' : formatPercent(share)) : ''
    return {
      month,
      label,
      totalTokens: entry.total,
      openTokens: entry.open,
      share,
      valueLabel,
      tooltip: `${label}\n${formatPercent(share)} · ${formatTokens(entry.open)}`
    }
  })
  return { months: [...months], labels, points }
}

function mondayOfDate(date: string): string {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() - ((value.getUTCDay() + 6) % 7))
  return value.toISOString().slice(0, 10)
}

function buildStayingPower(rows: ReadonlyArray<InsightRow>): StayingPowerData {
  const firstDateByModel = new Map<string, string>()
  const weeks = new Map<string, Map<string, number>>()
  for (const row of rows) {
    const previous = firstDateByModel.get(row.model)
    if (previous === undefined || row.date < previous) firstDateByModel.set(row.model, row.date)
    const weekKey = mondayOfDate(row.date)
    let week = weeks.get(weekKey)
    if (!week) {
      week = new Map<string, number>()
      weeks.set(weekKey, week)
    }
    week.set(row.model, (week.get(row.model) ?? 0) + row.tokens)
  }
  const counts = new Map<string, number>()
  for (const week of weeks.values()) {
    let total = 0
    for (const value of week.values()) total += value
    if (total <= 0) continue
    for (const [model, tokens] of week) {
      if (tokens / total >= 0.01) counts.set(model, (counts.get(model) ?? 0) + 1)
    }
  }
  const ordered = [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 10)
  const maxWeeks = ordered[0]?.[1] ?? 1
  const models: StayingPowerEntry[] = ordered.map(([model, weekCount]) => ({
    model,
    label: prettifyStayingModel(model),
    weeks: weekCount,
    firstUsed: firstDateByModel.get(model) ?? '',
    width: weekCount / maxWeeks,
    tooltip: `${model}\n${weekCount} weeks · first used ${firstDateByModel.get(model) ?? ''}`
  }))
  return {
    activeWeeks: weeks.size,
    maxWeeks,
    models
  }
}

function buildTopModels(rows: ReadonlyArray<InsightRow>): TopModelsData | null {
  const byModel = new Map<string, { tokens: number; firstUsed: string }>()
  let totalTokens = 0
  for (const row of rows) {
    totalTokens += row.tokens
    const entry = byModel.get(row.model)
    if (!entry) {
      byModel.set(row.model, { tokens: row.tokens, firstUsed: row.date })
    } else {
      entry.tokens += row.tokens
      if (row.date < entry.firstUsed) entry.firstUsed = row.date
    }
  }
  if (!(totalTokens > 0) || byModel.size === 0) return null

  const ordered = [...byModel.entries()].sort(
    (left, right) =>
      right[1].tokens - left[1].tokens || left[0].localeCompare(right[0])
  )
  const top = ordered.slice(0, 10)
  const maxTokens = top[0][1].tokens
  let shownTokens = 0
  for (const [, entry] of top) shownTokens += entry.tokens
  const totalModels = byModel.size
  const coverageShare = shownTokens / totalTokens
  const countLabel =
    totalModels === 1
      ? '1 model'
      : totalModels <= 10
        ? `All ${totalModels} models`
        : `${top.length} of ${totalModels} models`
  const models: TopModelEntry[] = top.map(([model, entry]) => {
    const share = entry.tokens / totalTokens
    const shareLabel = formatShareLabel(share)
    return {
      model,
      label: prettifyStayingModel(model),
      tokens: entry.tokens,
      share,
      shareLabel,
      tokensLabel: formatTokens(entry.tokens),
      firstUsed: entry.firstUsed,
      width: entry.tokens / maxTokens,
      tooltip: `${model}\n${entry.tokens.toLocaleString('en-US')} tokens · ${shareLabel} · first used ${entry.firstUsed}`
    }
  })
  return {
    totalModels,
    shownModels: models.length,
    coverageShare,
    subtitle: `${countLabel}, ${formatShareLabel(coverageShare)} of all tokens`,
    models
  }
}

type SourceKind = 'agent' | 'source' | 'single'

interface WeeklyRow {
  date: string
  model: string
  tokens: number
  sourceKey: string
  sourceLabel: string
  sourceId: string
}

interface WeekRecordInternal {
  key: string
  start: string
  end: string
  recorded: boolean
  totalTokens: number
  zero: boolean
  singleSource: boolean
  missingSources: string[]
  sourceNote: string
  modelTokens: Map<string, number>
  modelPresent: Set<string>
  sources: WeekSourceCoverage[]
}

interface WeeklyAggregate {
  weeks: WeekRecordInternal[]
  rows: WeeklyRow[]
  rangeStart: string
  rangeEnd: string
  multiYear: boolean
  rangeLabel: string
  sourceLabels: Map<string, string>
  sourceIds: Map<string, string>
  availableSourceKeys: string[]
}

function utcMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`)
}

function formatWeekRange(rangeStart: string, rangeEnd: string): string {
  if (spansCalendarYears(rangeStart, rangeEnd)) {
    return `${formatDayWithYear(rangeStart)} – ${formatDayWithYear(rangeEnd)}`
  }
  return `${formatDay(rangeStart)} – ${formatDay(rangeEnd)}, ${rangeEnd.slice(0, 4)}`
}

function sourceKeyFor(
  point: InsightPoint,
  sourceIdToAgent: Map<string, string>
): { key: string; label: string; sourceId: string; kind: SourceKind } {
  const sourceId = typeof point.sourceId === 'string' ? point.sourceId.trim() : ''
  const rawAgent =
    typeof point.agent === 'string' && point.agent.trim()
      ? point.agent.trim()
      : (sourceId ? sourceIdToAgent.get(sourceId) ?? '' : '')
  if (rawAgent) {
    return {
      key: `agent:${rawAgent}`,
      label: displayAgentName(rawAgent),
      sourceId,
      kind: 'agent'
    }
  }
  if (sourceId) {
    return { key: `source:${sourceId}`, label: sourceId, sourceId, kind: 'source' }
  }
  return { key: 'single', label: 'Source', sourceId: '', kind: 'single' }
}

function normalizeWeeklyRows(
  points: ReadonlyArray<InsightPoint>,
  sources?: ReadonlyArray<InsightSourceMeta>
): { rows: WeeklyRow[]; sourceLabels: Map<string, string>; sourceIds: Map<string, string> } {
  const sourceIdToAgent = new Map<string, string>()
  if (sources) {
    for (const source of sources) {
      if (!source || typeof source.sourceId !== 'string' || typeof source.agent !== 'string') {
        continue
      }
      const id = source.sourceId.trim()
      const agent = source.agent.trim()
      if (id && agent) sourceIdToAgent.set(id, agent)
    }
  }
  const rows: WeeklyRow[] = []
  const sourceLabels = new Map<string, string>()
  const sourceIds = new Map<string, string>()
  for (const point of points) {
    if (!point || typeof point.date !== 'string' || !DATE_PREFIX_RE.test(point.date)) continue
    if (!(typeof point.totalTokens === 'number' && Number.isFinite(point.totalTokens))) continue
    if (point.totalTokens < 0) continue
    const model = typeof point.model === 'string' ? point.model : ''
    const date = point.date.slice(0, 10)
    const source = sourceKeyFor(point, sourceIdToAgent)
    sourceLabels.set(source.key, source.label)
    if (source.sourceId && source.kind === 'source') {
      sourceIds.set(source.key, source.sourceId)
    }
    rows.push({
      date,
      model,
      tokens: point.totalTokens,
      sourceKey: source.key,
      sourceLabel: source.label,
      sourceId: source.sourceId
    })
  }
  return { rows, sourceLabels, sourceIds }
}

function buildWeeklyAggregate(
  points: ReadonlyArray<InsightPoint>,
  sources?: ReadonlyArray<InsightSourceMeta>
): WeeklyAggregate | null {
  const normalized = normalizeWeeklyRows(points, sources)
  const rows = normalized.rows
  if (rows.length === 0) return null

  let minDate = rows[0].date
  let maxDate = rows[0].date
  for (const row of rows) {
    if (row.date < minDate) minDate = row.date
    if (row.date > maxDate) maxDate = row.date
  }
  const rangeStart = mondayOfDate(minDate)
  const rangeEnd = addDaysToDate(mondayOfDate(maxDate), 6)
  const multiYear = spansCalendarYears(rangeStart, rangeEnd)
  const rangeLabel = formatWeekRange(rangeStart, rangeEnd)

  const sourceLabels = normalized.sourceLabels
  const sourceIds = normalized.sourceIds
  const availableSourceKeys = [...sourceLabels.keys()].sort((left, right) => {
    const byLabel = (sourceLabels.get(left) ?? left).localeCompare(sourceLabels.get(right) ?? right)
    if (byLabel !== 0) return byLabel
    return left.localeCompare(right)
  })

  const rowsByWeek = new Map<string, WeeklyRow[]>()
  for (const row of rows) {
    const weekKey = mondayOfDate(row.date)
    const list = rowsByWeek.get(weekKey)
    if (list) list.push(row)
    else rowsByWeek.set(weekKey, [row])
  }

  const weeks: WeekRecordInternal[] = []
  const lastMs = utcMs(mondayOfDate(maxDate))
  for (let cursor = utcMs(rangeStart); cursor <= lastMs; cursor += 7 * DAY_MS) {
    const start = new Date(cursor).toISOString().slice(0, 10)
    const end = addDaysToDate(start, 6)
    const weekRows = rowsByWeek.get(start) ?? []
    const modelTokens = new Map<string, number>()
    const modelPresent = new Set<string>()
    const sourceDates = new Map<string, Set<string>>()
    let totalTokens = 0
    for (const row of weekRows) {
      totalTokens += row.tokens
      modelTokens.set(row.model, (modelTokens.get(row.model) ?? 0) + row.tokens)
      modelPresent.add(row.model)
      let dates = sourceDates.get(row.sourceKey)
      if (!dates) {
        dates = new Set<string>()
        sourceDates.set(row.sourceKey, dates)
      }
      dates.add(row.date)
    }
    const recorded = weekRows.length > 0
    const sourcesForWeek: WeekSourceCoverage[] = availableSourceKeys.map((sourceKey) => {
      const days = sourceDates.get(sourceKey)?.size ?? 0
      return {
        sourceKey,
        sourceId: sourceIds.get(sourceKey) ?? '',
        label: sourceLabels.get(sourceKey) ?? sourceKey,
        days,
        active: days > 0
      }
    })
    const active = sourcesForWeek.filter((source) => source.active)
    const missing = sourcesForWeek.filter((source) => !source.active)
    const singleSource = availableSourceKeys.length > 1 && active.length === 1
    const missingSources = missing.map((source) => source.label)
    let sourceNote = ''
    if (availableSourceKeys.length > 1) {
      if (!recorded) {
        sourceNote = 'No records'
      } else if (singleSource) {
        const only = active[0]
        const dayPart = only.days === 1 ? ' · 1 day' : ''
        sourceNote = `${only.label} only${dayPart} · No ${missingSources.join(', ')} records`
      } else if (missingSources.length > 0) {
        sourceNote = `No ${missingSources.join(', ')} records`
      } else {
        const partial = sourcesForWeek.some((source) => source.days < 7)
        if (partial) {
          sourceNote = `Days recorded · ${sourcesForWeek
            .map((source) => `${source.label} ${Math.min(7, source.days)}/7`)
            .join(' · ')}`
        }
      }
    }
    weeks.push({
      key: start,
      start,
      end,
      recorded,
      totalTokens,
      zero: recorded && totalTokens === 0,
      singleSource,
      missingSources,
      sourceNote,
      modelTokens,
      modelPresent,
      sources: sourcesForWeek
    })
  }

  return {
    weeks,
    rows,
    rangeStart,
    rangeEnd,
    multiYear,
    rangeLabel,
    sourceLabels,
    sourceIds,
    availableSourceKeys
  }
}

/** Share label for Weekly champions bars, matching the reference one-decimal style. */
export function formatChampionShare(fraction: number): string {
  if (!Number.isFinite(fraction) || fraction <= 0) return '0%'
  if (fraction >= 1) return '100%'
  const percent = Math.round(fraction * 1000) / 10
  return `${percent.toFixed(1).replace(/\.0$/, '')}%`
}

/** Share label for Model half-lives cells/tooltips, matching the reference two-decimal style. */
export function formatHalfLifeShare(fraction: number | null): string {
  if (fraction === null || !Number.isFinite(fraction)) return 'No data'
  if (fraction <= 0) return '0%'
  if (fraction < 0.0001) return '<0.01%'
  return `${(fraction * 100).toFixed(2)}%`
}

function weeklyAxisLabels(weeks: WeekRecordInternal[], multiYear: boolean): string[] {
  const labels = weeks.map(() => '')
  if (weeks.length === 0) return labels
  const step =
    multiYear && weeks.length > 12
      ? Math.max(2, Math.ceil(weeks.length / 12))
      : Math.max(1, Math.ceil(weeks.length / 16))
  let previousYear = ''
  for (let index = 0; index < weeks.length; index += step) {
    const week = weeks[index]
    const year = week.start.slice(0, 4)
    const includeYear = multiYear && (index === 0 || year !== previousYear)
    labels[index] = includeYear ? formatDayWithYear(week.start) : formatDay(week.start)
    previousYear = year
  }
  return labels
}

function weekDateLabel(start: string): string {
  return `Week of ${formatDayWithYear(start)}`
}

function buildWeeklyChampions(aggregate: WeeklyAggregate): WeeklyChampionsData {
  const overallTokens = new Map<string, number>()
  const firstUsed = new Map<string, string>()
  for (const row of aggregate.rows) {
    overallTokens.set(row.model, (overallTokens.get(row.model) ?? 0) + row.tokens)
    const previous = firstUsed.get(row.model)
    if (previous === undefined || row.date < previous) firstUsed.set(row.model, row.date)
  }

  interface RawChampion {
    model: string
    tokens: number
    share: number
  }
  const rawByWeek: Array<RawChampion[] | null> = aggregate.weeks.map((week) => {
    if (!week.recorded || week.totalTokens <= 0) return null
    let maxTokens = 0
    for (const tokens of week.modelTokens.values()) {
      if (tokens > maxTokens) maxTokens = tokens
    }
    if (maxTokens <= 0) return null
    const champions: RawChampion[] = []
    for (const [model, tokens] of week.modelTokens) {
      if (tokens !== maxTokens) continue
      champions.push({ model, tokens, share: tokens / week.totalTokens })
    }
    champions.sort((left, right) => left.model.localeCompare(right.model))
    return champions.length > 0 ? champions : null
  })

  const championWeeks = new Map<string, number>()
  rawByWeek.forEach((champions) => {
    if (!champions) return
    for (const champion of champions) {
      championWeeks.set(champion.model, (championWeeks.get(champion.model) ?? 0) + 1)
    }
  })
  const seriesModels = [...championWeeks.keys()].sort(
    (left, right) =>
      (championWeeks.get(right) ?? 0) - (championWeeks.get(left) ?? 0) ||
      (overallTokens.get(right) ?? 0) - (overallTokens.get(left) ?? 0) ||
      (firstUsed.get(left) ?? '').localeCompare(firstUsed.get(right) ?? '') ||
      left.localeCompare(right)
  )
  const colors = new Map<string, string>()
  const series: WeeklyChampionSeriesEntry[] = seriesModels.map((model, index) => {
    const color = CHAMPION_PALETTE[index % CHAMPION_PALETTE.length]
    colors.set(model, color)
    return {
      model,
      label: prettifyStayingModel(model),
      color,
      weeks: championWeeks.get(model) ?? 0,
      tokens: overallTokens.get(model) ?? 0
    }
  })

  const weeks: WeeklyChampionsWeek[] = aggregate.weeks.map((week, index) => {
    const raw = rawByWeek[index]
    const dateLabel = weekDateLabel(week.start)
    const noteSuffix = week.sourceNote ? `\n${week.sourceNote}` : ''
    if (!week.recorded) {
      return {
        key: week.key,
        start: week.start,
        end: week.end,
        recorded: false,
        totalTokens: 0,
        zero: false,
        singleSource: false,
        missingSources: [...week.missingSources],
        sourceNote: week.sourceNote,
        sources: week.sources.map((source) => ({ ...source })),
        champions: [],
        emptyTooltip: `${dateLabel}\nNo records`
      }
    }
    if (!raw) {
      return {
        key: week.key,
        start: week.start,
        end: week.end,
        recorded: true,
        totalTokens: week.totalTokens,
        zero: true,
        singleSource: week.singleSource,
        missingSources: [...week.missingSources],
        sourceNote: week.sourceNote,
        sources: week.sources.map((source) => ({ ...source })),
        champions: [],
        emptyTooltip: `${dateLabel}\n0% · recorded zero${noteSuffix}`
      }
    }
    const champions: WeeklyChampionEntry[] = raw.map((champion) => {
      const label = prettifyStayingModel(champion.model)
      const shareLabel = formatChampionShare(champion.share)
      return {
        model: champion.model,
        label,
        color: colors.get(champion.model) ?? CHAMPION_PALETTE[0],
        tokens: champion.tokens,
        share: champion.share,
        shareLabel,
        tooltip: `${label}\n${dateLabel}\n${shareLabel}${noteSuffix}`
      }
    })
    return {
      key: week.key,
      start: week.start,
      end: week.end,
      recorded: true,
      totalTokens: week.totalTokens,
      zero: false,
      singleSource: week.singleSource,
      missingSources: [...week.missingSources],
      sourceNote: week.sourceNote,
      sources: week.sources.map((source) => ({ ...source })),
      champions,
      emptyTooltip: `${dateLabel}\nNo champion`
    }
  })

  const singleSourceWeeks = aggregate.weeks.filter((week) => week.singleSource).length
  return {
    weeks,
    series,
    weekCount: weeks.length,
    activeWeeks: aggregate.weeks.filter((week) => week.recorded).length,
    singleSourceWeeks,
    rangeLabel: aggregate.rangeLabel,
    subtitle: `${aggregate.rangeLabel} · ${weeks.length} ${weeks.length === 1 ? 'week' : 'weeks'}`,
    axisLabels: weeklyAxisLabels(aggregate.weeks, aggregate.multiYear),
    showOneSourceLegend: singleSourceWeeks > 0
  }
}

function halfLifeAxisTicks(
  rangeStart: string,
  rangeEnd: string,
  multiYear: boolean
): HalfLifeAxisTick[] {
  const startMs = utcMs(rangeStart)
  const endMs = utcMs(rangeEnd)
  const totalDays = Math.round((endMs - startMs) / DAY_MS) + 1
  if (!(totalDays > 0)) return []
  const ticks: HalfLifeAxisTick[] = []
  const start = new Date(startMs)
  const end = new Date(endMs)
  let year = start.getUTCFullYear()
  let month = start.getUTCMonth()
  const endYear = end.getUTCFullYear()
  const endMonth = end.getUTCMonth()
  while (year < endYear || (year === endYear && month <= endMonth)) {
    const monthStart = Date.UTC(year, month, 1)
    if (monthStart >= startMs && monthStart <= endMs) {
      const diffDays = Math.round((monthStart - startMs) / DAY_MS)
      const short = MONTH_NAMES[month] ?? String(month + 1)
      ticks.push({
        label: multiYear ? `${short} ${year}` : short,
        position: diffDays / totalDays
      })
    }
    month += 1
    if (month > 11) {
      month = 0
      year += 1
    }
  }
  if (ticks.length === 0) {
    const startDate = new Date(startMs)
    const short = MONTH_NAMES[startDate.getUTCMonth()] ?? String(startDate.getUTCMonth() + 1)
    ticks.push({
      label: multiYear ? `${short} ${startDate.getUTCFullYear()}` : short,
      position: 0
    })
  }
  return ticks
}

function buildModelHalfLives(aggregate: WeeklyAggregate): ModelHalfLivesData {
  const stats = new Map<string, { tokens: number; firstUsed: string }>()
  for (const row of aggregate.rows) {
    const entry = stats.get(row.model)
    if (!entry) {
      stats.set(row.model, { tokens: row.tokens, firstUsed: row.date })
    } else {
      entry.tokens += row.tokens
      if (row.date < entry.firstUsed) entry.firstUsed = row.date
    }
  }
  const candidates = [...stats.entries()].filter(([, entry]) => entry.tokens > 0)
  candidates.sort(
    (left, right) =>
      right[1].tokens - left[1].tokens ||
      left[1].firstUsed.localeCompare(right[1].firstUsed) ||
      left[0].localeCompare(right[0])
  )
  const selected = candidates.slice(0, 25)
  selected.sort(
    (left, right) =>
      left[1].firstUsed.localeCompare(right[1].firstUsed) ||
      right[1].tokens - left[1].tokens ||
      left[0].localeCompare(right[0])
  )
  const labSet = new Set<HalfLifeVendorKey>()
  const rows: ModelHalfLifeRow[] = selected.map(([model, entry]) => {
    const lab = halfLifeVendorForModel(model)
    labSet.add(lab)
    const values: Array<number | null> = aggregate.weeks.map((week) => {
      if (!week.modelPresent.has(model)) return null
      if (week.totalTokens <= 0) return 0
      return (week.modelTokens.get(model) ?? 0) / week.totalTokens
    })
    let peakWeek = 0
    let peakValue = -Infinity
    for (let index = 0; index < values.length; index++) {
      const value = values[index]
      if (value === null) continue
      if (value > peakValue) {
        peakValue = value
        peakWeek = index
      }
    }
    return {
      model,
      label: prettifyStayingModel(model),
      lab,
      color: HALF_LIFE_VENDOR_COLORS[lab],
      totalTokens: entry.tokens,
      firstUsed: entry.firstUsed,
      peakWeek,
      values
    }
  })
  const labs: HalfLifeLabEntry[] = HALF_LIFE_VENDOR_ORDER.filter((lab) =>
    labSet.has(lab)
  ).map((lab) => ({
    key: lab,
    label: lab,
    color: HALF_LIFE_VENDOR_COLORS[lab]
  }))
  const weeks: ModelHalfLivesWeek[] = aggregate.weeks.map((week) => ({
    key: week.key,
    start: week.start,
    end: week.end,
    recorded: week.recorded,
    totalTokens: week.totalTokens,
    zero: week.zero,
    singleSource: week.singleSource,
    missingSources: [...week.missingSources],
    sourceNote: week.sourceNote,
    sources: week.sources.map((source) => ({ ...source }))
  }))
  const singleSourceWeeks = aggregate.weeks.filter((week) => week.singleSource).length
  return {
    weeks,
    rows,
    labs,
    totalModels: candidates.length,
    shownModels: rows.length,
    singleSourceWeeks,
    showOneSourceLegend: singleSourceWeeks > 0,
    rangeLabel: aggregate.rangeLabel,
    subtitle: `Weekly token share · ${aggregate.rangeLabel}`,
    axisTicks: halfLifeAxisTicks(aggregate.rangeStart, aggregate.rangeEnd, aggregate.multiYear)
  }
}

function parseHours(value: unknown): number[][] | null {
  if (!Array.isArray(value) || value.length !== 7) return null
  const rows: number[][] = []
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== 24) return null
    const parsed: number[] = []
    for (const item of row) {
      if (!isFiniteNonNegative(item)) return null
      parsed.push(item)
    }
    rows.push(parsed)
  }
  return rows
}

function parseTools(value: unknown): ToolInsight[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const tools: ToolInsight[] = []
  for (const item of value) {
    if (!isPlainObject(item)) return null
    const agent = item.agent
    const input = item.input
    const cached = item.cached
    const output = item.output
    const calls = item.calls
    if (typeof agent !== 'string' || agent.length === 0) return null
    if (
      !isFiniteNonNegative(input) ||
      !isFiniteNonNegative(cached) ||
      !isFiniteNonNegative(output) ||
      !isFiniteNonNegative(calls)
    ) {
      return null
    }
    // The table divides by calls and input; refuse impossible rows instead of
    // rendering NaN or Infinity.
    if (calls <= 0 || input <= 0) return null
    tools.push({ agent, input, cached, output, calls })
  }
  return tools
}

function parseSpend(value: unknown): SpendInsight[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const spend: SpendInsight[] = []
  for (const item of value) {
    if (!isPlainObject(item)) return null
    const month = item.month
    const usd = item.usd
    const tokens = item.tokens
    if (typeof month !== 'string' || !MONTH_KEY_RE.test(month)) return null
    if (usd !== null && !isFiniteNonNegative(usd)) return null
    if (!isFiniteNonNegative(tokens)) return null
    spend.push({ month, usd, tokens })
  }
  return spend.some((item) => item.usd !== null) ? spend : null
}

/** Parses the optional `insights` field section by section without throwing. */
export function parseInsightsExtra(raw: unknown): ParsedInsights {
  const empty: ParsedInsights = { hours: null, tools: null, spend: null }
  let data: unknown = raw
  if (typeof raw === 'string') {
    if (!raw.trim()) return empty
    try {
      data = JSON.parse(raw) as unknown
    } catch {
      return empty
    }
  }
  if (!isPlainObject(data)) return empty
  return {
    hours: parseHours(data.hours),
    tools: parseTools(data.tools),
    spend: parseSpend(data.spend)
  }
}

function buildRhythm(hours: number[][] | null): WeeklyRhythmData | null {
  if (!hours) return null
  let maxDays = 0
  for (const row of hours) {
    for (const value of row) {
      if (value > maxDays) maxDays = value
    }
  }
  if (!(maxDays > 0)) return null
  return {
    hours,
    maxDays,
    ramp: RHYTHM_RAMP,
    weekdays: WEEKDAY_LABELS
  }
}

function buildBill(
  spend: ReadonlyArray<SpendInsight> | null,
  datasetMultiYear: boolean
): DeepSeekBillData | null {
  if (!spend || spend.length === 0) return null
  const sorted = [...spend].sort((left, right) =>
    left.month < right.month ? -1 : left.month > right.month ? 1 : 0
  )
  const months = sorted.map((item) => item.month)
  const multiYear = datasetMultiYear || hasMultipleYears(months)
  const labels = months.map((month) => monthLabel(month, multiYear))
  let maxUsd = 1
  for (const item of sorted) {
    if (item.usd !== null && item.usd > maxUsd) maxUsd = item.usd
  }
  const points: BillPoint[] = sorted.map((item, index) => {
    const label = labels[index]
    if (item.usd === null) {
      return {
        month: item.month,
        label,
        usd: null,
        tokens: item.tokens,
        valueLabel: '—',
        tooltip: `${label}\nNo cost data`
      }
    }
    const rateLine =
      item.tokens > 0
        ? `\n$${((item.usd / item.tokens) * 1e6).toFixed(4)} per 1M tokens`
        : ''
    return {
      month: item.month,
      label,
      usd: item.usd,
      tokens: item.tokens,
      valueLabel: `$${item.usd.toFixed(item.usd < 10 ? 1 : 0)}`,
      tooltip: `${label}\n$${item.usd.toFixed(2)} · ${formatTokens(item.tokens)}${rateLine}`
    }
  })
  return { months, labels, maxUsd, points }
}

/**
 * Builds every Insights block that has data. Missing or invalid optional
 * sections stay null so the UI can omit only those blocks.
 */
export function computeInsightsReport(
  points: ReadonlyArray<InsightPoint>,
  insightsRaw?: unknown,
  sources?: ReadonlyArray<InsightSourceMeta>
): InsightsReport {
  const parsed = parseInsightsExtra(insightsRaw)
  const rows = normalizeRows(points)
  const hasUsage = rows.length > 0

  if (!hasUsage) {
    return {
      hasUsage: false,
      totals: null,
      topModels: null,
      shareByLab: null,
      weeklyChampions: null,
      modelHalfLives: null,
      openWeight: null,
      stayingPower: null,
      bill: null,
      rhythm: null,
      tools: null
    }
  }

  const months = monthsOfRows(rows)
  const multiYear = hasMultipleYears(months)
  let totalTokens = 0
  const models = new Set<string>()
  for (const row of rows) {
    totalTokens += row.tokens
    models.add(row.model)
  }

  let cacheShare: number | null = null
  if (parsed.tools) {
    let totalInput = 0
    let totalCached = 0
    for (const tool of parsed.tools) {
      totalInput += tool.input
      totalCached += tool.cached
    }
    cacheShare = totalInput > 0 ? totalCached / totalInput : null
  }

  let billUsd: number | null = null
  if (parsed.spend) {
    let total = 0
    for (const item of parsed.spend) total += item.usd ?? 0
    billUsd = total
  }

  const weekly = buildWeeklyAggregate(points, sources)
  return {
    hasUsage: true,
    totals: {
      totalTokens,
      modelsUsed: models.size,
      cacheShare,
      billUsd
    },
    topModels: buildTopModels(rows),
    shareByLab: buildShareByLab(rows, months, multiYear),
    weeklyChampions: weekly ? buildWeeklyChampions(weekly) : null,
    modelHalfLives: weekly ? buildModelHalfLives(weekly) : null,
    openWeight: buildOpenWeight(rows, months, multiYear),
    stayingPower: buildStayingPower(rows),
    bill: buildBill(parsed.spend, multiYear),
    rhythm: buildRhythm(parsed.hours),
    tools: parsed.tools
  }
}
