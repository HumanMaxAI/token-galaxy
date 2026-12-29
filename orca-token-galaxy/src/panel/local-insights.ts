/**
 * Automatic-data Insights extras: aggregate stored daily rows into the same
 * hours grid and per-tool summary shape the Python scripts produce. Only
 * summary numbers live in storage; no individual records or identifiers do.
 */

import {
  AUTO_SOURCES,
  isAutoSource,
  selectAutoRowsForDisplay,
  type AutoRow,
  type AutoSource
} from '../data/auto-usage'
import {
  parseInsightsExtra,
  type SpendInsight,
  type ToolInsight
} from '../data/insights'

export interface AutoInsightsExtras {
  hours: number[][] | null
  tools: ToolInsight[] | null
}

export interface ManualInsightsSource {
  agent: string
  rows: ReadonlyArray<{ date: string; model: string; totalTokens: number }>
}

const TOOL_LABELS: Record<AutoSource, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  deepseek: 'DeepSeek Harness'
}

function weekdayOfDate(date: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const ms = Date.UTC(year, month - 1, day)
  if (!Number.isFinite(ms)) return null
  const check = new Date(ms)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null
  }
  return (check.getUTCDay() + 6) % 7
}

function addSafe(current: number, value: number): number | null {
  if (!Number.isSafeInteger(value) || value < 0) return current
  const sum = current + value
  return Number.isSafeInteger(sum) ? sum : null
}

/**
 * Builds the automatic-only hours grid and tool rows from the automatic rows
 * selected for display (manual-winning source+days are excluded so the same
 * day is never counted twice).
 */
export function buildAutoInsightsExtras(
  autoRows: ReadonlyArray<AutoRow>,
  manualSources: ReadonlyArray<ManualInsightsSource>
): AutoInsightsExtras {
  const selected = selectAutoRowsForDisplay([...autoRows], [...manualSources])
  const bySource = new Map<
    AutoSource,
    { input: number; cached: number; output: number; calls: number }
  >()
  const dateMasks = new Map<string, number>()
  for (const row of selected) {
    if (
      row.inputTokens === undefined ||
      row.cachedInputTokens === undefined ||
      row.outputTokens === undefined ||
      row.calls === undefined
    ) {
      continue
    }
    const entry = bySource.get(row.source) ?? {
      input: 0,
      cached: 0,
      output: 0,
      calls: 0
    }
    const input = addSafe(entry.input, row.inputTokens)
    const cached = addSafe(entry.cached, row.cachedInputTokens)
    const output = addSafe(entry.output, row.outputTokens)
    const calls = addSafe(entry.calls, row.calls)
    if (input === null || cached === null || output === null || calls === null) {
      continue
    }
    entry.input = input
    entry.cached = cached
    entry.output = output
    entry.calls = calls
    bySource.set(row.source, entry)
    if (row.hourMask !== undefined) {
      dateMasks.set(row.date, (dateMasks.get(row.date) ?? 0) | row.hourMask)
    }
  }

  let hasHours = false
  const hours = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0))
  for (const [date, mask] of dateMasks) {
    if (mask === 0) continue
    const weekday = weekdayOfDate(date)
    if (weekday === null) continue
    for (let hour = 0; hour < 24; hour += 1) {
      if ((mask & (1 << hour)) !== 0) {
        hours[weekday][hour] += 1
        hasHours = true
      }
    }
  }

  const tools: ToolInsight[] = []
  for (const source of AUTO_SOURCES) {
    if (!isAutoSource(source)) continue
    const entry = bySource.get(source)
    if (!entry) continue
    if (entry.input <= 0 || entry.calls <= 0) continue
    tools.push({
      agent: TOOL_LABELS[source],
      input: entry.input,
      cached: entry.cached,
      output: entry.output,
      calls: entry.calls
    })
  }

  return {
    hours: hasHours ? hours : null,
    tools: tools.length > 0 ? tools : null
  }
}

function mergeHours(
  manual: number[][] | null,
  auto: number[][] | null
): number[][] | null {
  if (!manual) return auto
  if (!auto) return manual
  // Never add automatic and manual hour counts together (the manual legacy
  // snapshot has no per-day identity to de-duplicate); keep the larger count
  // per weekday/hour cell instead.
  return manual.map((row, weekday) =>
    row.map((value, hour) => Math.max(value, auto[weekday][hour]))
  )
}

function mergeTools(
  manual: ToolInsight[] | null,
  auto: ToolInsight[] | null
): ToolInsight[] | null {
  if (!auto) return manual
  if (!manual) return auto
  const byAgent = new Map<string, ToolInsight>()
  const order: string[] = []
  for (const tool of auto) {
    byAgent.set(tool.agent, tool)
    order.push(tool.agent)
  }
  for (const tool of manual) {
    const existing = byAgent.get(tool.agent)
    if (!existing) {
      byAgent.set(tool.agent, tool)
      order.push(tool.agent)
      continue
    }
    // Same source in both snapshots: take the larger summary row, never sum.
    const chosen =
      tool.input > existing.input ||
      (tool.input === existing.input && tool.calls > existing.calls)
        ? tool
        : existing
    byAgent.set(tool.agent, chosen)
  }
  return order.map((agent) => byAgent.get(agent) as ToolInsight)
}

/**
 * Builds the optional Insights JSON shown in the panel. Automatic data adds
 * hours/tools; spend always comes only from the manual Insights snapshot.
 */
export function buildDisplayInsights(
  manualInsightsRaw: string | null | undefined,
  autoRows: ReadonlyArray<AutoRow> | null | undefined,
  manualSources: ReadonlyArray<ManualInsightsSource>
): string | null {
  if (!autoRows || autoRows.length === 0) return manualInsightsRaw ?? null
  const auto = buildAutoInsightsExtras(autoRows, manualSources)
  const manual = parseInsightsExtra(manualInsightsRaw ?? null)
  const hours = mergeHours(manual.hours, auto.hours)
  const tools = mergeTools(manual.tools, auto.tools)
  const spend: SpendInsight[] | null = manual.spend
  if (!hours && !tools && !spend) return null
  const payload: Record<string, unknown> = {}
  if (hours) payload.hours = hours
  if (tools) payload.tools = tools
  if (spend) payload.spend = spend
  return JSON.stringify(payload)
}
