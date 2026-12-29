/**
 * Plain-text labels and number formatting shared by the chart and the panel.
 * Every value returned here is rendered with `textContent`; model and agent
 * names are never interpreted as HTML.
 */

import type { ValueMode } from '../data/geometry'

export const MONTH_NAMES = [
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
] as const

const DAY_MS = 86_400_000

export function formatTokens(value: number): string {
  if (!(value > 0)) return '0M'
  if (value < 1000) return '<0.001M'
  const millions = value / 1e6
  if (value >= 1e6) {
    const rounded = Math.round(millions * 10) / 10
    return `${rounded.toLocaleString('en-US', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1
    })}M`
  }
  const rounded = Math.round(millions * 1000) / 1000
  if (rounded >= 1) {
    return `${rounded.toLocaleString('en-US', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1
    })}M`
  }
  return `${rounded.toFixed(3).replace(/\.?0+$/, '')}M`
}

function utcStart(date: string): number {
  return Date.parse(`${date}T00:00:00Z`)
}

/** "Nov 30" in UTC, matching the design prototype. */
export function formatDay(date: string): string {
  const value = new Date(utcStart(date))
  return `${MONTH_NAMES[value.getUTCMonth()]} ${value.getUTCDate()}`
}

/** "Nov 30, 2026" in UTC, used whenever a date needs its year. */
export function formatDayWithYear(date: string): string {
  const value = new Date(utcStart(date))
  return `${MONTH_NAMES[value.getUTCMonth()]} ${value.getUTCDate()}, ${value.getUTCFullYear()}`
}

export function spansCalendarYears(minDate: string, maxDate: string): boolean {
  return minDate.slice(0, 4) !== maxDate.slice(0, 4)
}

/** "Dec 2026" for a YYYY-MM key. */
export function formatMonthYear(monthKey: string): string {
  const [year, month] = monthKey.split('-').map(Number)
  return `${MONTH_NAMES[month - 1]} ${year}`
}

/** Bucket name used in tooltips: "Dec 2026" or "Nov 30 – Dec 6". */
export function formatBucketName(
  bucket: { key: string; start: string; end: string },
  granularity: 'week' | 'month',
  spansYears?: boolean
): string {
  if (granularity === 'month') return formatMonthYear(bucket.key)
  const includeYears = spansYears ?? spansCalendarYears(bucket.start, bucket.end)
  if (includeYears) {
    return `${formatDayWithYear(bucket.start)} – ${formatDayWithYear(bucket.end)}`
  }
  return `${formatDay(bucket.start)} – ${formatDay(bucket.end)}`
}

/**
 * Design prototype model label formatter:
 * "claude-sonnet-4-6" -> "Sonnet 4.6", "gpt-6.1-sol" -> "GPT-6.1 Sol".
 */
export function prettifyModelName(model: string): string {
  return model
    .replace(/-\d{8}$/, '')
    .replace(/^claude-/, '')
    .replace(/^gpt-/, 'GPT~')
    .replace(/^deepseek/i, 'DeepSeek')
    .replace(/(\d)-(\d)/, '$1.$2')
    .split('-')
    .map((part) => (part.length > 0 ? part[0].toUpperCase() + part.slice(1) : part))
    .join(' ')
    .replace('~', '-')
    .replace(/ V(\d)/, ' V$1')
}

/** Display names for the agents the design prototype names explicitly. */
export function displayAgentName(agent: string): string {
  const key = agent.trim().toLowerCase()
  if (key === 'claude-code' || key === 'claude code') return 'Claude Code'
  if (key === 'codex') return 'Codex'
  if (key === 'deepseek' || key === 'deepseek harness') return 'DeepSeek Harness'
  if (key === 'opencode') return 'OpenCode'
  if (key === 'agy' || key === 'antigravity' || key === 'antigravity cli') return 'Antigravity'
  if (key === 'gemini-cli' || key === 'gemini cli') return 'Gemini CLI'
  if (key === 'cursor') return 'Cursor'
  return agent
}

export function displaySeriesName(groupBy: 'model' | 'agent', key: string): string {
  return groupBy === 'model' ? prettifyModelName(key) : displayAgentName(key)
}

export function formatSummary(options: {
  totalTokens: number
  minDate: string
  maxDate: string
  emptyBuckets: number
  bucketCount: number
  granularity: 'week' | 'month'
  mode?: ValueMode
}): string {
  const emptySuffix =
    options.emptyBuckets > 0
      ? ` · ${options.emptyBuckets} of ${options.bucketCount} ${
          options.granularity === 'month' ? 'months' : 'weeks'
        } have no records`
      : ''
  const balancedPrefix =
    options.mode === 'balanced'
      ? 'Balanced: heights are compressed, hover for real numbers · '
      : ''
  const range = spansCalendarYears(options.minDate, options.maxDate)
    ? `${formatDayWithYear(options.minDate)} – ${formatDayWithYear(options.maxDate)}`
    : `${formatDay(options.minDate)} – ${formatDay(options.maxDate)}, ${options.maxDate.slice(0, 4)}`
  return `${balancedPrefix}${formatTokens(options.totalTokens)} tokens · ${range}${emptySuffix}`
}

export function addDaysToDate(date: string, days: number): string {
  const value = new Date(utcStart(date) + days * DAY_MS)
  const year = String(value.getUTCFullYear()).padStart(4, '0')
  const month = String(value.getUTCMonth() + 1).padStart(2, '0')
  const day = String(value.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function utcDateMs(date: string): number {
  return utcStart(date)
}

export { DAY_MS }
