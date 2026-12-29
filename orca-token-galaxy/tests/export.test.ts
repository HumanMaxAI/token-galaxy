import { assert, describe, test } from 'orca/testing'
import { PRODUCT_SUBTITLE, PRODUCT_TITLE } from '../src/brand'
import { aggregateUsage, type AggregateResult, type Granularity, type GroupBy } from '../src/data/aggregate'
import { emptyDataset, importUsageJson, toUsagePoints, type UsagePoint } from '../src/data/import'
import { computeInsightsReport, type InsightPoint } from '../src/data/insights'
import {
  buildGalaxyExportSpec,
  formatGalaxyDateRange,
  galaxyExportFilename,
  GALAXY_EXPORT_SIZES,
  type GalaxyExportInput
} from '../src/export/galaxy-image'
import {
  INSIGHTS_EXPORT_WIDTH_CSS,
  INSIGHTS_SECTION_ORDER,
  countInsightsSections,
  createCanvasInsightsMeasure,
  ellipsizeText,
  estimateInsightsMeasure,
  fitInsightLabelFontSize,
  insightsTotalItems,
  layoutInsightsExport,
  layoutInsightsLegend,
  modelHalfLivesLegendEntries,
  weeklyChampionMarkerCenters,
  weeklyChampionsLegendEntries
} from '../src/export/insights-image'
import {
  DEFAULT_EXPORT_LIMITS,
  formatExportLimits,
  formatMegapixels,
  validateExportDimensions
} from '../src/export/limits'
import {
  createAnchorSaveHandler,
  createOrcaSaveHandler,
  type ExportSaveRequest
} from '../src/export/save'

const TZ = 'Asia/Singapore'

function pointsFromRows(
  rows: Array<{ date: string; agent?: string; model: string; total_tokens: number }>
): UsagePoint[] {
  const byAgent = new Map<string, typeof rows>()
  for (const row of rows) {
    const agent = row.agent ?? 'claude-code'
    const group = byAgent.get(agent) ?? []
    group.push(row)
    byAgent.set(agent, group)
  }
  let dataset = emptyDataset()
  for (const [agent, group] of byAgent) {
    const dates = group.map((row) => row.date).sort()
    const text = JSON.stringify({
      agent,
      timezone: TZ,
      coverage: { from: dates[0], to: dates[dates.length - 1] },
      daily_by_model: group.map((row) => ({
        date: row.date,
        model: row.model,
        total_tokens: row.total_tokens
      }))
    })
    const result = importUsageJson(text, dataset)
    if (!result.ok) assert.fail(result.message)
    dataset = result.dataset
  }
  return toUsagePoints(dataset)
}

function galaxyInput(
  rows: Array<{ date: string; agent?: string; model: string; total_tokens: number }>,
  overrides: Partial<GalaxyExportInput> = {}
): { input: GalaxyExportInput; aggregate: AggregateResult; points: UsagePoint[] } {
  const points = pointsFromRows(rows)
  const granularity: Granularity = overrides.aggregate?.granularity ?? 'month'
  const groupBy: GroupBy = overrides.aggregate?.groupBy ?? 'model'
  const raw = aggregateUsage(points, { granularity, groupBy })
  const aggregate = overrides.aggregate ?? raw
  const input: GalaxyExportInput = {
    size: 'wide',
    showTotal: true,
    mode: 'balanced',
    style: 'galaxy',
    isolatedKey: null,
    showAll: false,
    aggregate,
    points,
    ...overrides
  }
  return { input, aggregate, points }
}

const basicRows = [
  { date: '2026-01-06', agent: 'claude-code', model: 'claude-opus-4-7', total_tokens: 1_500_000 },
  { date: '2026-02-10', agent: 'codex', model: 'gpt-6.1-sol', total_tokens: 1_000_000 },
  { date: '2026-02-10', agent: 'deepseek', model: 'deepseek-flash', total_tokens: 500_000 }
]

function manyModelRows(count: number): Array<{ date: string; model: string; total_tokens: number }> {
  return Array.from({ length: count }, (_, index) => ({
    date: '2026-01-06',
    model: `model-${String(index).padStart(2, '0')}`,
    total_tokens: (count - index) * 1000
  }))
}

const insightPoints: InsightPoint[] = [
  { date: '2026-01-06', model: 'claude-opus-4-7', totalTokens: 60_000_000 },
  { date: '2026-01-07', model: 'gpt-6.1-sol', totalTokens: 40_000_000 },
  { date: '2026-01-08', model: 'deepseek-v4-flash', totalTokens: 30_000_000 },
  { date: '2026-07-10', model: 'claude-opus-4-7', totalTokens: 20_000_000 },
  { date: '2026-07-11', model: 'deepseek-v4-flash', totalTokens: 50_000_000 }
]

function fullInsightsJson(): string {
  const hours = Array.from({ length: 7 }, () => new Array<number>(24).fill(0))
  hours[0][9] = 3
  hours[6][23] = 1
  return JSON.stringify({
    hours,
    tools: [
      { agent: 'Claude Code', input: 1000, cached: 400, output: 100, calls: 10 },
      { agent: 'Codex', input: 500, cached: 250, output: 50, calls: 5 }
    ],
    spend: [
      { month: '2026-01', usd: 1.2, tokens: 500_000 },
      { month: '2026-02', usd: null, tokens: 100_000 },
      { month: '2026-03', usd: 0.3, tokens: 100_000 }
    ]
  })
}

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  )
}

describe('export limits', () => {
  test('default limits accept Wide, Square and Insights sizes', () => {
    assert.equal(validateExportDimensions({ width: 1920, height: 1080 }).ok, true)
    assert.equal(validateExportDimensions({ width: 1080, height: 1080 }).ok, true)
    assert.equal(validateExportDimensions({ width: 2400, height: 3672 }).ok, true)
    assert.equal(validateExportDimensions({ width: 2400, height: 16384 }).ok, true)
  })

  test('edge and area limits fail explicitly without implying a crop', () => {
    const edge = validateExportDimensions({ width: 2400, height: 16385 })
    assert.equal(edge.ok, false)
    if (edge.ok) return
    assert.equal(edge.reason, 'edge')
    assert.ok(edge.message.includes('2400 × 16385 px'))
    assert.ok(edge.message.includes('16,384 px edge limit'))
    assert.ok(edge.message.includes('Nothing was cropped and no PNG was saved.'))

    const area = validateExportDimensions({ width: 8000, height: 8001 })
    assert.equal(area.ok, false)
    if (area.ok) return
    assert.equal(area.reason, 'area')
    assert.ok(area.message.includes('64 MP area limit'))
    assert.ok(area.message.includes('Nothing was cropped'))

    const invalid = validateExportDimensions({ width: 0, height: 100 })
    assert.equal(invalid.ok, false)
    if (invalid.ok) return
    assert.equal(invalid.reason, 'invalid')
  })

  test('custom limits and labels are respected', () => {
    const limits = { maxEdge: 100, maxArea: 1000 }
    const result = validateExportDimensions({ width: 1200, height: 80 }, limits)
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.reason, 'edge')
    assert.ok(result.message.includes('100 px edge limit'))
    assert.equal(formatExportLimits(DEFAULT_EXPORT_LIMITS), 'max 16,384 px edge / 64 MP')
    assert.equal(formatExportLimits(limits), 'max 100 px edge / 0 MP')
    assert.equal(formatMegapixels({ width: 2400, height: 3672 }), '8.8 MP')
  })
})

describe('Galaxy export spec', () => {
  test('Wide and Square have the confirmed pixel sizes and filenames', () => {
    assert.equal(PRODUCT_TITLE, 'Token Galaxy')
    assert.equal(PRODUCT_SUBTITLE, 'My State of AI')
    assert.ok(!PRODUCT_SUBTITLE.endsWith('.'))
    assert.equal(GALAXY_EXPORT_SIZES.wide.width, 1920)
    assert.equal(GALAXY_EXPORT_SIZES.wide.height, 1080)
    assert.equal(GALAXY_EXPORT_SIZES.square.width, 1080)
    assert.equal(GALAXY_EXPORT_SIZES.square.height, 1080)
    assert.equal(galaxyExportFilename('wide'), 'token-galaxy-wide.png')
    assert.equal(galaxyExportFilename('square'), 'token-galaxy-square.png')

    const { input } = galaxyInput(basicRows)
    const wide = buildGalaxyExportSpec(input)
    assert.equal(wide.width, 1920)
    assert.equal(wide.height, 1080)
    assert.equal(wide.filename, 'token-galaxy-wide.png')
    assert.equal(wide.productTitle, PRODUCT_TITLE)
    assert.equal(wide.productSubtitle, PRODUCT_SUBTITLE)

    const square = buildGalaxyExportSpec({ ...input, size: 'square' })
    assert.equal(square.width, 1080)
    assert.equal(square.height, 1080)
    assert.equal(square.filename, 'token-galaxy-square.png')
    assert.equal(square.productTitle, PRODUCT_TITLE)
    assert.equal(square.productSubtitle, PRODUCT_SUBTITLE)
  })

  test('Show total tokens on includes the total; off removes every token total', () => {
    const { input } = galaxyInput(basicRows)
    const wideOn = buildGalaxyExportSpec(input)
    assert.equal(wideOn.title, '3.0M tokens')
    assert.equal(wideOn.subtitle, 'Jan 6 – Feb 10, 2026')
    assert.equal(wideOn.caption, 'Balanced view: band heights are compressed')
    assert.equal(wideOn.captionPlacement, 'top')

    const wideOff = buildGalaxyExportSpec({ ...input, showTotal: false })
    assert.equal(wideOff.title, '3 models')
    assert.equal(wideOff.subtitle, 'Jan 6 – Feb 10, 2026')
    assert.equal(wideOff.productTitle, 'Token Galaxy')
    assert.equal(wideOff.productSubtitle, 'My State of AI')
    const textsOff = [
      wideOff.productTitle,
      wideOff.productSubtitle,
      wideOff.title,
      wideOff.subtitle,
      wideOff.caption ?? '',
      wideOff.moreLabel ?? '',
      ...wideOff.legend.map((entry) => entry.label)
    ].join(' | ')
    assert.ok(!textsOff.includes('3.0M'))
    assert.ok(!textsOff.toLowerCase().includes('tokens'))

    const squareOn = buildGalaxyExportSpec({ ...input, size: 'square' })
    assert.equal(squareOn.title, '3.0M tokens')
    assert.equal(squareOn.subtitle, 'Jan 6 – Feb 10, 2026 · 3 models')
    assert.equal(squareOn.captionPlacement, 'bottom')

    const squareOff = buildGalaxyExportSpec({ ...input, size: 'square', showTotal: false })
    assert.equal(squareOff.title, '3 models')
    assert.equal(squareOff.subtitle, 'Jan 6 – Feb 10, 2026')
    assert.ok(!squareOff.title.includes('3.0M'))
  })

  test('By agent uses the current grouping and counts agents', () => {
    const points = pointsFromRows(basicRows)
    const aggregate = aggregateUsage(points, { granularity: 'month', groupBy: 'agent' })
    const spec = buildGalaxyExportSpec({
      size: 'wide',
      showTotal: false,
      mode: 'balanced',
      style: 'galaxy',
      isolatedKey: null,
      showAll: false,
      aggregate,
      points
    })
    assert.equal(spec.title, '3 agents')
    assert.deepEqual(
      spec.legend.map((entry) => entry.label),
      ['Claude Code', 'Codex', 'DeepSeek Harness']
    )
  })

  test('legend is sorted, limited by size, reports hidden series and honours showAll/isolation', () => {
    const rows = manyModelRows(12)
    const { input } = galaxyInput(rows)
    const wide = buildGalaxyExportSpec(input)
    assert.equal(wide.legend.length, 9)
    assert.equal(wide.hiddenLegendCount, 3)
    assert.equal(wide.moreLabel, '+3 more')
    assert.equal(wide.legend[0].label, 'Model 00')

    const square = buildGalaxyExportSpec({ ...input, size: 'square' })
    assert.equal(square.legend.length, 6)
    assert.equal(square.moreLabel, '+6 more')

    const all = buildGalaxyExportSpec({ ...input, showAll: true })
    assert.equal(all.legend.length, 12)
    assert.equal(all.hiddenLegendCount, 0)
    assert.equal(all.moreLabel, null)

    const isolated = buildGalaxyExportSpec({ ...input, isolatedKey: 'model-00' })
    assert.equal(isolated.legend[0].dimmed, false)
    assert.ok(isolated.legend.slice(1).every((entry) => entry.dimmed))
  })

  test('date ranges, modes and cross-year labels follow the panel helpers', () => {
    const crossYear = [
      { date: '2026-12-20', model: 'claude-opus-4-7', total_tokens: 1_000_000 },
      { date: '2027-01-05', model: 'claude-opus-4-7', total_tokens: 2_000_000 }
    ]
    const points = pointsFromRows(crossYear)
    const aggregate = aggregateUsage(points, { granularity: 'month', groupBy: 'model' })
    assert.equal(formatGalaxyDateRange(aggregate, points), 'Dec 20, 2026 – Jan 5, 2027')
    const base = {
      size: 'wide' as const,
      showTotal: true,
      mode: 'balanced' as const,
      style: 'galaxy' as const,
      isolatedKey: null,
      showAll: false,
      aggregate,
      points
    }
    const balanced = buildGalaxyExportSpec(base)
    assert.equal(balanced.subtitle, 'Dec 20, 2026 – Jan 5, 2027')
    assert.equal(balanced.title, '3.0M tokens')
    assert.equal(
      buildGalaxyExportSpec({ ...base, mode: 'share' }).caption,
      'Share view: each period fills the full band height'
    )
    assert.equal(buildGalaxyExportSpec({ ...base, mode: 'tokens' }).caption, null)
  })
})

describe('Insights export layout', () => {
  test('full data produces all ten sections in exact order at 1200 CSS px @ 2x', () => {
    const report = computeInsightsReport(insightPoints, fullInsightsJson())
    assert.equal(report.hasUsage, true)
    assert.equal(countInsightsSections(report), 10)
    assert.equal(INSIGHTS_SECTION_ORDER.length, 10)
    assert.ok(!(INSIGHTS_SECTION_ORDER as readonly string[]).includes('turnover'))
    const layout = layoutInsightsExport(report, estimateInsightsMeasure)
    assert.equal(layout.cssWidth, INSIGHTS_EXPORT_WIDTH_CSS)
    assert.equal(layout.pixelWidth, 2400)
    assert.equal(layout.scale, 2)
    assert.deepEqual(layout.sections, [...INSIGHTS_SECTION_ORDER])
    assert.equal(layout.title.text, PRODUCT_TITLE)
    assert.equal(layout.title.x, 16)
    assert.equal(layout.title.y, 16 + (15 * 1.4) / 2)
    assert.equal(layout.subtitle.text, PRODUCT_SUBTITLE)
    assert.equal(layout.subtitle.x, 16)
    assert.equal(layout.subtitle.y, 16 + 15 * 1.4 + 1 + (12 * 1.45) / 2)
    assert.equal(layout.grid.x, 16)
    assert.equal(layout.grid.y, 16 + 15 * 1.4 + 1 + 12 * 1.45 + 12)
    assert.equal(layout.grid.width, 1168)
    assert.equal(layout.pixelHeight, Math.ceil(layout.cssHeight) * 2)
    assert.equal(layout.pixelHeight % 2, 0)
  })

  test('grid placement, sizes and heights mirror the panel styles', () => {
    const report = computeInsightsReport(insightPoints, fullInsightsJson())
    const layout = layoutInsightsExport(report, estimateInsightsMeasure)
    const byId = new Map(layout.cards.map((card) => [card.id, card]))
    const totals = byId.get('totals')
    const top = byId.get('top-models')
    const share = byId.get('share-lab')
    const weekly = byId.get('weekly-champions')
    const half = byId.get('model-half-lives')
    const openWeight = byId.get('open-weight')
    const staying = byId.get('staying-power')
    const bill = byId.get('bill')
    const rhythm = byId.get('rhythm')
    const tools = byId.get('tools')
    assert.ok(totals && top && share && weekly && half && openWeight && staying && bill && rhythm && tools)
    assert.equal(byId.has('turnover' as never), false)

    assert.equal(totals.x, 16)
    assert.equal(totals.width, 1168)
    assert.equal(totals.y, 67.4)
    assert.ok(Math.abs(totals.intrinsicHeight - (28 + 22 * 1.25 + 13 * 1.45)) < 0.001)
    assert.equal(totals.height, totals.intrinsicHeight)

    assert.equal(top.x, 16)
    assert.equal(top.width, 1168)
    assert.ok(Math.abs(top.y - 153.75) < 0.001)
    assert.ok(Math.abs(top.intrinsicHeight - (28 + 49.25 + 3 * 21)) < 0.001)

    assert.equal(share.width, 1168)
    assert.ok(Math.abs(share.intrinsicHeight - 295.6) < 0.001)

    assert.equal(weekly.wide, true)
    assert.equal(weekly.x, 16)
    assert.equal(weekly.width, 1168)
    assert.equal(weekly.title, 'Weekly champions')
    assert.equal(weekly.subtitle, 'Jan 5 – Jul 12, 2026 · 27 weeks')
    assert.ok(Math.abs(weekly.y - (share.y + share.height + 12)) < 0.001)
    assert.ok(
      Math.abs(
        weekly.intrinsicHeight -
          (28 + 49.25 + 190 + 5 + 11 * 1.45 + 10 + 12 * 1.45)
      ) < 0.001
    )

    assert.equal(half.wide, true)
    assert.equal(half.x, 16)
    assert.equal(half.width, 1168)
    assert.equal(half.title, 'Model half-lives')
    assert.equal(half.subtitle, 'Weekly token share · Jan 5 – Jul 12, 2026')
    assert.ok(Math.abs(half.y - (weekly.y + weekly.height + 12)) < 0.001)
    assert.ok(
      Math.abs(
        half.intrinsicHeight -
          (28 + 49.25 + 12 * 1.45 + 16 + 3 * 42 + 22)
      ) < 0.001
    )

    assert.equal(openWeight.wide, false)
    assert.equal(openWeight.x, 16)
    assert.equal(openWeight.width, 578)
    assert.equal(staying.wide, false)
    assert.equal(staying.x, 606)
    assert.equal(staying.width, 578)
    assert.equal(openWeight.y, staying.y)
    assert.ok(Math.abs(openWeight.y - (half.y + half.height + 12)) < 0.001)
    assert.equal(openWeight.height, staying.height)
    assert.ok(Math.abs(openWeight.intrinsicHeight - (28 + 49.25 + 170 + 5 + 11 * 1.45)) < 0.001)
    assert.ok(Math.abs(staying.intrinsicHeight - (28 + 49.25 + 3 * 21)) < 0.001)

    assert.equal(bill.wide, false)
    assert.equal(bill.x, 16)
    assert.equal(bill.width, 578)
    assert.ok(Math.abs(bill.y - (openWeight.y + openWeight.height + 12)) < 0.001)
    assert.ok(Math.abs(bill.intrinsicHeight - openWeight.intrinsicHeight) < 0.001)

    assert.equal(rhythm.wide, true)
    assert.equal(rhythm.x, 16)
    assert.equal(rhythm.width, 1168)
    assert.ok(Math.abs(rhythm.y - (bill.y + bill.height + 12)) < 0.001)
    assert.ok(Math.abs(rhythm.intrinsicHeight - 260.6) < 0.001)

    assert.equal(tools.wide, true)
    assert.equal(tools.x, 16)
    assert.equal(tools.width, 1168)
    assert.ok(Math.abs(tools.y - (rhythm.y + rhythm.height + 12)) < 0.001)
    assert.ok(Math.abs(tools.intrinsicHeight - (28 + 49.25 + 23.4 + 2 * 32.4)) < 0.001)

    // New legends include every champion/lab and the one-source key when present.
    const weeklyLegend = weeklyChampionsLegendEntries(report.weeklyChampions!)
    assert.deepEqual(weeklyLegend.map((entry) => entry.label), ['Opus 4.7', 'DeepSeek V4 Flash'])
    assert.ok(weeklyLegend.every((entry) => entry.shape === 'dot'))
    const halfLegend = modelHalfLivesLegendEntries(report.modelHalfLives!)
    assert.deepEqual(halfLegend.map((entry) => entry.label), ['DeepSeek', 'Anthropic', 'OpenAI'])
    assert.ok(halfLegend.every((entry) => entry.shape === 'dot'))

    // No overlaps, all cards inside the padding box, consistent grid gaps.
    for (let i = 0; i < layout.cards.length; i++) {
      const card = layout.cards[i]
      assert.ok(card.x >= 16 && card.x + card.width <= 1184)
      assert.ok(card.y >= 67.4)
      assert.ok(card.y + card.height <= layout.cssHeight - 16 + 0.001)
      for (let j = i + 1; j < layout.cards.length; j++) {
        assert.ok(!rectsOverlap(card, layout.cards[j]), `${card.id} overlaps ${layout.cards[j].id}`)
      }
    }
    assert.equal(staying.x - (openWeight.x + openWeight.width), 12)
    assert.ok(Math.abs(tools.y - (rhythm.y + rhythm.height) - 12) < 0.001)
  })

  test('optional sections are omitted and the grid closes gaps without overlaps', () => {
    const report = computeInsightsReport(insightPoints)
    assert.equal(countInsightsSections(report), 7)
    const layout = layoutInsightsExport(report, estimateInsightsMeasure)
    assert.deepEqual(layout.sections, [
      'totals',
      'top-models',
      'share-lab',
      'weekly-champions',
      'model-half-lives',
      'open-weight',
      'staying-power'
    ])
    const full = layoutInsightsExport(
      computeInsightsReport(insightPoints, fullInsightsJson()),
      estimateInsightsMeasure
    )
    assert.ok(layout.cssHeight < full.cssHeight)
    const staying = layout.cards.find((card) => card.id === 'staying-power')
    const openWeight = layout.cards.find((card) => card.id === 'open-weight')
    const half = layout.cards.find((card) => card.id === 'model-half-lives')
    assert.ok(staying && openWeight && half)
    assert.equal(staying.x, 606)
    assert.equal(openWeight.x, 16)
    assert.equal(openWeight.y, half.y + half.height + 12)
    assert.equal(staying.y, openWeight.y)
    for (let i = 0; i < layout.cards.length; i++) {
      for (let j = i + 1; j < layout.cards.length; j++) {
        assert.ok(!rectsOverlap(layout.cards[i], layout.cards[j]))
      }
    }
  })

  test('new chart legends keep the One source shapes and half-lives expands to 25 rows', () => {
    const gapPoints: InsightPoint[] = [
      { date: '2026-01-05', model: 'gpt-synth-a', totalTokens: 100, agent: 'codex', sourceId: 's1' },
      { date: '2026-01-12', model: 'deepseek-synth-b', totalTokens: 50, agent: 'deepseek', sourceId: 's2' }
    ]
    const gapReport = computeInsightsReport(gapPoints)
    const weeklyLegend = weeklyChampionsLegendEntries(gapReport.weeklyChampions!)
    assert.equal(weeklyLegend[weeklyLegend.length - 1].shape, 'one-source')
    assert.equal(weeklyLegend[weeklyLegend.length - 1].label, 'One source')
    const halfLegend = modelHalfLivesLegendEntries(gapReport.modelHalfLives!)
    assert.equal(halfLegend[halfLegend.length - 1].shape, 'one-source-square')
    assert.equal(halfLegend[halfLegend.length - 1].label, 'One source')
    const gapLayout = layoutInsightsExport(gapReport, estimateInsightsMeasure)
    const gapHalf = gapLayout.cards.find((card) => card.id === 'model-half-lives')
    assert.ok(gapHalf)
    assert.ok(gapHalf!.subtitle?.includes('Weekly token share'))

    const manyPoints: InsightPoint[] = []
    for (let index = 1; index <= 27; index++) {
      manyPoints.push({
        date: '2026-01-05',
        model: `m${String(index).padStart(2, '0')}`,
        totalTokens: index <= 25 ? 100 : 50,
        agent: index % 2 === 0 ? 'codex' : 'deepseek',
        sourceId: index % 2 === 0 ? 's1' : 's2'
      })
    }
    const manyReport = computeInsightsReport(manyPoints)
    assert.equal(manyReport.modelHalfLives?.rows.length, 25)
    assert.equal(manyReport.modelHalfLives?.totalModels, 27)
    const manyLayout = layoutInsightsExport(manyReport, estimateInsightsMeasure)
    const manyHalf = manyLayout.cards.find((card) => card.id === 'model-half-lives')
    assert.ok(manyHalf)
    assert.ok(
      Math.abs(
        manyHalf!.intrinsicHeight -
          (28 + 49.25 + 12 * 1.45 + 16 + 25 * 42 + 22)
      ) < 0.001
    )
    assert.ok(manyLayout.cssHeight > 1200)
  })

  test('half-lives export legend uses Z.ai purple and keeps Kimi in Other', () => {
    const report = computeInsightsReport([
      { date: '2026-05-04', model: 'glm-5.3', totalTokens: 9886 },
      { date: '2026-05-04', model: 'kimi-k2', totalTokens: 114 }
    ])
    assert.ok(report.modelHalfLives)
    assert.deepEqual(
      modelHalfLivesLegendEntries(report.modelHalfLives!).map((entry) => [
        entry.label,
        entry.color,
        entry.shape
      ]),
      [
        ['Z.ai', '#9887ef', 'dot'],
        ['Other', '#7d8190', 'dot']
      ]
    )
    const weekly = report.weeklyChampions
    assert.equal(weekly?.weeks[0].champions[0].shareLabel, '98.9%')
  })

  test('single-source tie weeks place one export marker at each champion bar center', () => {
    const report = computeInsightsReport([
      { date: '2026-04-06', model: 'gpt-tie-a', totalTokens: 50, agent: 'codex', sourceId: 's1' },
      { date: '2026-04-06', model: 'gpt-tie-b', totalTokens: 50, agent: 'codex', sourceId: 's1' },
      { date: '2026-04-13', model: 'deepseek-other', totalTokens: 10, agent: 'deepseek', sourceId: 's2' },
      { date: '2026-04-20', model: 'gpt-tie-a', totalTokens: 0, agent: 'codex', sourceId: 's1' }
    ])
    const weekly = report.weeklyChampions
    assert.ok(weekly)
    if (!weekly) return
    assert.equal(weekly.weeks.length, 3)
    assert.equal(weekly.weeks[0].singleSource, true)
    assert.equal(weekly.weeks[0].champions.length, 2)
    const colX = 30
    const colWidth = 568
    const tieCenters = weeklyChampionMarkerCenters(weekly.weeks[0], colX, colWidth)
    assert.equal(tieCenters.length, 2)
    // Two side-by-side bars with a 2px gap, each centered in its own half.
    assert.ok(Math.abs(tieCenters[0] - (colX + (colWidth - 2) / 4)) < 1e-9)
    assert.ok(Math.abs(tieCenters[1] - (colX + (colWidth + 2) / 2 + (colWidth - 2) / 4)) < 1e-9)
    assert.notEqual(tieCenters[0], tieCenters[1])
    // A single champion keeps one marker at the column center.
    assert.deepEqual(weeklyChampionMarkerCenters(weekly.weeks[1], colX, colWidth), [colX + colWidth / 2])
    // A recorded zero week has no champion bars and keeps one centered marker.
    assert.deepEqual(weeklyChampionMarkerCenters(weekly.weeks[2], colX, colWidth), [colX + colWidth / 2])
  })

  test('totals values, section count and pixel size stay tied to the report', () => {
    const report = computeInsightsReport(insightPoints, fullInsightsJson())
    const items = insightsTotalItems(report)
    assert.deepEqual(
      items.map((item) => item.label),
      ['tokens recorded', 'models used', 'of input read from cache', 'open-weight cost (DeepSeek)']
    )
    assert.equal(items[0].value, '200.0M')
    assert.equal(items[1].value, '3')
    // tools: cached 400 + 250 = 650 of input 1000 + 500 = 1500 => 43.3%
    assert.equal(items[2].value, '43.3%')
    // spend: 1.2 + 0.3; null is ignored, not treated as zero cost data
    assert.equal(items[3].value, '$1.50')
    const layout = layoutInsightsExport(report, estimateInsightsMeasure)
    assert.equal(layout.pixelWidth, 2400)
    assert.ok(layout.pixelHeight >= 2400)
    assert.equal(layout.pixelHeight, Math.ceil(layout.cssHeight) * 2)
  })

  test('legend layout wraps, and long labels ellipsize and shrink instead of overflowing', () => {
    const entries = [
      { label: 'DeepSeek', color: '#00a888' },
      { label: 'Anthropic', color: '#e76624' },
      { label: 'OpenAI', color: '#338ced' },
      { label: 'xAI', color: '#d28e05' },
      { label: 'Cursor', color: '#9887ef' },
      { label: 'Other', color: '#7d8190' }
    ]
    const oneRow = layoutInsightsLegend(entries, 1140, estimateInsightsMeasure)
    assert.equal(oneRow.rows.length, 1)
    assert.ok(Math.abs(oneRow.height - 12 * 1.45) < 0.001)
    const wrapped = layoutInsightsLegend(entries, 200, estimateInsightsMeasure)
    assert.ok(wrapped.rows.length > 1)
    assert.ok(wrapped.height > oneRow.height)
    for (const row of wrapped.rows) {
      for (const item of row.items) {
        assert.ok(item.x + item.width <= 200 + 0.001)
      }
    }

    const long =
      'claude-very-long-model-name-that-would-overflow-the-112px-column-and-more'
    const clipped = ellipsizeText(long, 112, 12, 400, estimateInsightsMeasure)
    assert.ok(clipped.endsWith('…'))
    assert.ok(estimateInsightsMeasure(clipped, 12, 400) <= 112)
    const fit = ellipsizeText('Opus 4.7', 112, 12, 400, estimateInsightsMeasure)
    assert.equal(fit, 'Opus 4.7')

    const big = '1,234.5M'
    const base = 11
    const shrunk = fitInsightLabelFontSize(big, base, 20, 400, estimateInsightsMeasure)
    assert.ok(shrunk < base)
    assert.ok(estimateInsightsMeasure(big, shrunk, 400) <= 20 + 0.2)
    assert.equal(fitInsightLabelFontSize('48%', base, 90, 400, estimateInsightsMeasure), base)
  })

  test('canvas measure helper falls back without a DOM', () => {
    // Node tests have no document; the measure function must still return
    // deterministic positive widths for layout tests.
    const measure = createCanvasInsightsMeasure('system-ui')
    assert.ok(measure('Token Galaxy', 13, 600) > 0)
    assert.equal(measure('', 13, 400), 0)
  })
})

describe('save adapters', () => {
  const request: ExportSaveRequest = {
    suggestedName: 'token-galaxy-wide.png',
    mimeType: 'image/png',
    data: new Uint8Array([137, 80, 78, 71]).buffer
  }

  test('Orca adapter calls files.saveAs with name, mime type and data, and maps saved/cancelled', async () => {
    const calls: Array<{ suggestedName?: string; mimeType?: string; data: ArrayBuffer }> = []
    let status: 'saved' | 'cancelled' = 'saved'
    const handler = createOrcaSaveHandler({
      async saveAs(options) {
        calls.push(options)
        return { status }
      }
    })
    assert.equal(await handler(request), 'saved')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].suggestedName, 'token-galaxy-wide.png')
    assert.equal(calls[0].mimeType, 'image/png')
    assert.equal(calls[0].data.byteLength, 4)

    status = 'cancelled'
    assert.equal(await handler(request), 'cancelled')
  })

  test('Orca adapter rejects explicitly when the host save API is unavailable', async () => {
    const handler = createOrcaSaveHandler(() => undefined)
    try {
      await handler(request)
      assert.fail('expected saveAs to reject')
    } catch (error) {
      const code = (error as { code?: string }).code
      assert.equal(code, 'unavailable')
      assert.ok(error instanceof Error)
      assert.ok(error.message.includes('not available'))
    }
  })

  test('anchor adapter creates a download link and revokes the blob URL', async () => {
    const link = {
      href: '',
      download: '',
      rel: '',
      style: { display: '' } as CSSStyleDeclaration,
      clicks: 0,
      removed: false,
      click() {
        this.clicks += 1
      },
      remove() {
        this.removed = true
      }
    }
    const appended: unknown[] = []
    const fakeDoc = {
      createElement(tag: string) {
        assert.equal(tag, 'a')
        return link
      },
      body: {
        append(node: unknown) {
          appended.push(node)
        }
      }
    } as unknown as Document
    const captured: { blob?: Blob } = {}
    let revoked = ''
    let scheduled = false
    const handler = createAnchorSaveHandler({
      document: fakeDoc,
      createObjectURL(blob) {
        captured.blob = blob
        return 'blob:test-url'
      },
      revokeObjectURL(url) {
        revoked = url
      },
      scheduleRevoke(fn) {
        scheduled = true
        fn()
      }
    })
    assert.equal(await handler(request), 'saved')
    assert.ok(captured.blob)
    assert.equal(captured.blob?.type, 'image/png')
    assert.equal(captured.blob?.size, 4)
    assert.equal(link.href, 'blob:test-url')
    assert.equal(link.download, 'token-galaxy-wide.png')
    assert.equal(link.rel, 'noopener')
    assert.equal(link.style.display, 'none')
    assert.equal(link.clicks, 1)
    assert.equal(link.removed, true)
    assert.equal(appended.length, 1)
    assert.equal(scheduled, true)
    assert.equal(revoked, 'blob:test-url')
  })

  test('anchor adapter fails clearly without a document', async () => {
    const handler = createAnchorSaveHandler({ document: undefined })
    await assert.rejects(handler(request), /cannot download files/i)
  })
})
