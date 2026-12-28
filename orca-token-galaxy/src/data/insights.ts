/**
 * Pure, Orca-independent calculations for the Insights page.
 *
 * The first six blocks (totals, top models, share by lab, model turnover,
 * open-weight share, staying power) are derived from the imported usage
 * points. The three
 * optional blocks (open-weight cost, weekly rhythm, tool comparison) come from
 * the optional `insights` JSON string in `src/panel/default-data.ts` and are
 * validated independently: a broken or wrong-shaped section is simply absent
 * and never affects the blocks that can still be computed.
 */

import { formatTokens } from '../render/format'

export type LabKey = 'DeepSeek' | 'Anthropic' | 'OpenAI' | 'xAI' | 'Cursor' | 'Other'

export const LAB_ORDER: readonly LabKey[] = [
  'DeepSeek',
  'Anthropic',
  'OpenAI',
  'xAI',
  'Cursor',
  'Other'
]

/** A company always keeps the same color in Insights. */
export const LAB_COLORS: Readonly<Record<LabKey, string>> = {
  DeepSeek: '#00a888',
  Anthropic: '#e76624',
  OpenAI: '#338ced',
  xAI: '#d28e05',
  Cursor: '#9887ef',
  Other: '#7d8190'
}

export const QUARTER_COLORS: Readonly<Record<string, string>> = {
  Q4: '#9dc8f7',
  Q3: '#519ced',
  Q2: '#2370cd',
  Q1: '#1757ac'
}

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
  turnover: MonthlyStackChart | null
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
  if (/^deepseek/.test(value)) return 'DeepSeek'
  if (/^grok/.test(value)) return 'xAI'
  if (/^(cursor|composer|github_bugbot)/.test(value)) return 'Cursor'
  return 'Other'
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

function quarterKey(date: string): string {
  const year = date.slice(0, 4)
  const month = Number(date.slice(5, 7))
  const quarter = Math.floor((month - 1) / 3) + 1
  return `${year}-Q${quarter}`
}

function quarterIndex(year: number, quarter: number): number {
  return year * 4 + (quarter - 1)
}

function quarterFromIndex(index: number): { year: number; quarter: number } {
  const year = Math.floor(index / 4)
  const quarter = (index % 4) + 1
  return { year, quarter }
}

function quarterSeries(months: ReadonlyArray<string>, multiYear: boolean): MonthlyStackSeries[] {
  const sorted = [...months].sort()
  if (sorted.length === 0) return []
  const minMonth = sorted[0]
  const maxMonth = sorted[sorted.length - 1]
  const minYear = Number(minMonth.slice(0, 4))
  const maxYear = Number(maxMonth.slice(0, 4))
  const minQuarter = Math.floor((Number(minMonth.slice(5, 7)) - 1) / 3) + 1
  const maxQuarter = Math.floor((Number(maxMonth.slice(5, 7)) - 1) / 3) + 1
  const firstIndex = quarterIndex(minYear, minQuarter)
  const lastIndex = quarterIndex(maxYear, maxQuarter)
  const series: MonthlyStackSeries[] = []

  if (!multiYear) {
    // Match the prototype's fixed Q4, Q3, Q2, Q1 legend for single-year data.
    for (let quarter = 4; quarter >= 1; quarter--) {
      const key = `${minYear}-Q${quarter}`
      series.push({
        key,
        label: `Q${quarter}`,
        color: QUARTER_COLORS[`Q${quarter}`]
      })
    }
    return series
  }

  for (let index = lastIndex; index >= firstIndex; index--) {
    const { year, quarter } = quarterFromIndex(index)
    const quarterName = `Q${quarter}`
    series.push({
      key: `${year}-${quarterName}`,
      label: `${quarterName} ${year}`,
      color: QUARTER_COLORS[quarterName]
    })
  }
  return series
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

function buildTurnover(rows: ReadonlyArray<InsightRow>, months: ReadonlyArray<string>, multiYear: boolean): MonthlyStackChart {
  const firstDateByModel = new Map<string, string>()
  for (const row of rows) {
    const previous = firstDateByModel.get(row.model)
    if (previous === undefined || row.date < previous) firstDateByModel.set(row.model, row.date)
  }
  const series = quarterSeries(months, multiYear)
  return buildStackChart(
    rows,
    months,
    multiYear,
    series,
    (row) => {
      const firstDate = firstDateByModel.get(row.model) ?? row.date
      return quarterKey(firstDate)
    }
  )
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
  insightsRaw?: unknown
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
      turnover: null,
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
    turnover: buildTurnover(rows, months, multiYear),
    openWeight: buildOpenWeight(rows, months, multiYear),
    stayingPower: buildStayingPower(rows),
    bill: buildBill(parsed.spend, multiYear),
    rhythm: buildRhythm(parsed.hours),
    tools: parsed.tools
  }
}
