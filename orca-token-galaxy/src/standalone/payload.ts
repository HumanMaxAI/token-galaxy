import {
  MAX_DAILY_ROWS,
  emptyDataset,
  isValidDateString,
  isValidTimeZone,
  type GalaxyDataset,
  type UsageRow,
  type UsageSource
} from '../data/import'

export interface StandalonePayload {
  dataset: GalaxyDataset
  insights: string | null
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Validates the embedded page dataset without the plugin import chooser.
 *
 * Unlike the plugin importer, this accepts model names containing `<` or `>`
 * because the standalone page only ever renders them with `textContent` or
 * canvas `fillText`. The HTML builder separately escapes the JSON script
 * payload, so markup in a model name stays plain text.
 */
export function parseDataset(raw: unknown): GalaxyDataset {
  if (!isObject(raw) || raw.formatVersion !== 1 || !Array.isArray(raw.sources)) {
    return emptyDataset()
  }
  const sources: UsageSource[] = []
  raw.sources.forEach((rawSource, index) => {
    if (!isObject(rawSource)) return
    const agent = typeof rawSource.agent === 'string' ? rawSource.agent.trim() : ''
    if (!agent) return
    if (!isValidTimeZone(rawSource.timezone)) return
    const timezone = rawSource.timezone.trim()
    const coverageRaw = rawSource.coverage
    if (!isObject(coverageRaw)) return
    if (!isValidDateString(coverageRaw.from) || !isValidDateString(coverageRaw.to)) return
    const from = coverageRaw.from
    const to = coverageRaw.to
    if (from > to) return
    if (
      !Array.isArray(rawSource.rows) ||
      rawSource.rows.length === 0 ||
      rawSource.rows.length > MAX_DAILY_ROWS
    ) {
      return
    }
    const rows: UsageRow[] = []
    for (const rawRow of rawSource.rows) {
      if (!isObject(rawRow)) return
      if (!isValidDateString(rawRow.date) || rawRow.date < from || rawRow.date > to) return
      if (typeof rawRow.model !== 'string') return
      const tokens = rawRow.totalTokens
      if (typeof tokens !== 'number' || !Number.isSafeInteger(tokens) || tokens < 0) return
      rows.push({
        date: rawRow.date,
        model: rawRow.model.trim() || 'Unknown',
        totalTokens: tokens
      })
    }
    const sourceId =
      typeof rawSource.sourceId === 'string' && rawSource.sourceId
        ? rawSource.sourceId
        : `standalone-${index}`
    sources.push({
      sourceId,
      agent,
      timezone,
      coverage: { from, to },
      rows
    })
  })
  return { formatVersion: 1, sources }
}

export function parseStandalonePayload(text: string): StandalonePayload {
  let dataset: GalaxyDataset = emptyDataset()
  let insights: string | null = null
  try {
    const raw = JSON.parse(text) as unknown
    if (isObject(raw)) {
      dataset = parseDataset(raw.dataset)
      if (raw.insights !== undefined && raw.insights !== null) {
        const serialized = JSON.stringify(raw.insights)
        if (typeof serialized === 'string') insights = serialized
      }
    }
  } catch {
    // Invalid embedded data renders the same empty state as missing data.
  }
  return { dataset, insights }
}
