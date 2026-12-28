import { assert, describe, test } from 'orca/testing'
import {
  LAB_COLORS,
  computeInsightsReport,
  formatShareLabel,
  isOpenWeightModel,
  labForModel,
  parseInsightsExtra,
  prettifyStayingModel,
  type InsightPoint
} from '../src/data/insights'
import {
  DEFAULT_BUNDLE_STORAGE_KEY,
  INSIGHTS_STORAGE_KEY,
  applyDefaultBundle,
  clearPanelData,
  initialModel,
  loadPanelModel,
  type PanelStorage
} from '../src/panel/controller'

const TZ = 'Asia/Singapore'

function points(
  rows: Array<[string, string, number]>
): InsightPoint[] {
  return rows.map(([date, model, totalTokens]) => ({ date, model, totalTokens }))
}

function validHours(): number[][] {
  const hours = Array.from({ length: 7 }, () => new Array<number>(24).fill(0))
  hours[0][9] = 3
  hours[6][23] = 1
  return hours
}

function validInsights(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    hours: validHours(),
    tools: [
      { agent: 'claude-code', input: 1000, cached: 400, output: 100, calls: 10 },
      { agent: 'codex', input: 500, cached: 250, output: 50, calls: 5 }
    ],
    spend: [
      { month: '2026-01', usd: 1.2, tokens: 500000 },
      { month: '2026-02', usd: 0.3, tokens: 100000 }
    ],
    ...overrides
  })
}

const examplePoints = points([
  ['2026-01-10', 'claude-opus-4-5', 60],
  ['2026-01-11', 'cursor-auto', 40],
  ['2026-07-10', 'deepseek-flash', 90],
  ['2026-07-11', 'claude-opus-4-5', 10]
])

describe('insights model classification and formatting', () => {
  test('labs map consistently and always keep the same color', () => {
    assert.equal(labForModel('claude-opus-4-5'), 'Anthropic')
    assert.equal(labForModel('claude-sonnet-4-6'), 'Anthropic')
    assert.equal(labForModel('gpt-6.1-sol'), 'OpenAI')
    assert.equal(labForModel('codex-auto-review'), 'OpenAI')
    assert.equal(labForModel('deepseek-flash'), 'DeepSeek')
    assert.equal(labForModel('grok-4.7'), 'xAI')
    assert.equal(labForModel('cursor-auto'), 'Cursor')
    assert.equal(labForModel('composer-1'), 'Cursor')
    assert.equal(labForModel('github_bugbot'), 'Cursor')
    assert.equal(labForModel('mystery-model'), 'Other')
    assert.equal(LAB_COLORS.DeepSeek, '#00a888')
    assert.equal(LAB_COLORS.Anthropic, '#e76624')
    assert.equal(LAB_COLORS.OpenAI, '#338ced')
  })

  test('open-weight models and staying-power names follow the prototype', () => {
    assert.equal(isOpenWeightModel('deepseek-flash'), true)
    assert.equal(isOpenWeightModel('glm-4'), true)
    assert.equal(isOpenWeightModel('kimi-k2'), true)
    assert.equal(isOpenWeightModel('claude-opus-4-5'), false)
    assert.equal(isOpenWeightModel('gpt-6.1-sol'), false)
    assert.equal(prettifyStayingModel('claude-opus-4-5'), 'Opus 4.5')
    assert.equal(prettifyStayingModel('deepseek-flash'), 'DeepSeek Flash')
    assert.equal(prettifyStayingModel('gpt-6.1-sol'), 'GPT 6.1 Sol')
  })
})

describe('insights dataset blocks', () => {
  test('the task example gives the expected shares, open-weight share and turnover', () => {
    const report = computeInsightsReport(examplePoints)
    assert.equal(report.hasUsage, true)
    assert.equal(report.totals?.totalTokens, 200)
    assert.equal(report.totals?.modelsUsed, 3)
    assert.equal(report.totals?.cacheShare, null)
    assert.equal(report.totals?.billUsd, null)
    assert.equal(report.bill, null)
    assert.equal(report.rhythm, null)
    assert.equal(report.tools, null)

    const share = report.shareByLab
    assert.ok(share)
    if (!share) return
    assert.deepEqual(share.labels, ['Jan', 'Jul'])
    assert.deepEqual(
      share.bars[0].segments.map((segment) => [segment.key, segment.share]),
      [
        ['Anthropic', 0.6],
        ['Cursor', 0.4]
      ]
    )
    assert.deepEqual(
      share.bars[1].segments.map((segment) => [segment.key, segment.share]),
      [
        ['DeepSeek', 0.9],
        ['Anthropic', 0.1]
      ]
    )
    assert.equal(share.series.find((series) => series.key === 'Anthropic')?.color, '#e76624')

    const open = report.openWeight
    assert.ok(open)
    if (!open) return
    assert.equal(open.points[0].share, 0)
    assert.equal(open.points[0].openTokens, 0)
    assert.equal(open.points[0].valueLabel, '')
    assert.equal(open.points[1].share, 0.9)
    assert.equal(open.points[1].valueLabel, '90%')
    assert.ok(open.points[1].tooltip.includes('Jul\n90%'))

    const turnover = report.turnover
    assert.ok(turnover)
    if (!turnover) return
    assert.deepEqual(turnover.series.map((series) => series.label), ['Q4', 'Q3', 'Q2', 'Q1'])
    assert.deepEqual(
      turnover.bars[1].segments.map((segment) => [segment.label, segment.share]),
      [
        ['Q3', 0.9],
        ['Q1', 0.1]
      ]
    )
  })

  test('missing months are not invented and staying power counts >=1% weeks', () => {
    const report = computeInsightsReport(examplePoints)
    assert.deepEqual(report.shareByLab?.months, ['2026-01', '2026-07'])
    const staying = report.stayingPower
    assert.ok(staying)
    if (!staying) return
    assert.equal(staying.activeWeeks, 2)
    assert.deepEqual(
      staying.models.map((entry) => [entry.model, entry.weeks]),
      [
        ['claude-opus-4-5', 2],
        ['cursor-auto', 1],
        ['deepseek-flash', 1]
      ]
    )
    assert.equal(staying.models[0].label, 'Opus 4.5')
    assert.ok(staying.models[0].tooltip.includes('first used 2026-01-10'))

    const threshold = computeInsightsReport(
      points([
        ['2026-01-05', 'model-a', 100],
        ['2026-01-12', 'model-a', 99],
        ['2026-01-12', 'model-b', 1],
        ['2026-01-19', 'model-a', 1],
        ['2026-01-19', 'model-b', 1000]
      ])
    )
    assert.equal(threshold.stayingPower?.activeWeeks, 3)
    assert.deepEqual(
      threshold.stayingPower?.models.map((entry) => [entry.model, entry.weeks]),
      [
        ['model-a', 2],
        ['model-b', 2]
      ]
    )
  })

  test('cross-year months and quarters keep the year and never merge', () => {
    const report = computeInsightsReport(
      points([
        ['2026-01-05', 'claude-opus-4-5', 60],
        ['2026-01-06', 'gpt-6.1-sol', 40],
        ['2027-01-05', 'deepseek-flash', 90],
        ['2027-01-06', 'claude-opus-4-5', 10]
      ])
    )
    assert.deepEqual(report.shareByLab?.labels, ['Jan 2026', 'Jan 2027'])
    assert.deepEqual(report.openWeight?.labels, ['Jan 2026', 'Jan 2027'])
    const turnover = report.turnover
    assert.ok(turnover)
    if (!turnover) return
    const labels = turnover.series.map((series) => series.label)
    assert.ok(labels.includes('Q1 2026'))
    assert.ok(labels.includes('Q1 2027'))
    assert.notEqual(
      turnover.series.find((series) => series.label === 'Q1 2026')?.key,
      turnover.series.find((series) => series.label === 'Q1 2027')?.key
    )
    assert.deepEqual(
      turnover.bars[1].segments.map((segment) => [segment.label, segment.share]),
      [
        ['Q1 2027', 0.9],
        ['Q1 2026', 0.1]
      ]
    )
  })

  test('no positive rows produces no computed blocks', () => {
    const report = computeInsightsReport(points([['2026-01-01', 'claude-opus-4-5', 0]]))
    assert.equal(report.hasUsage, false)
    assert.equal(report.totals, null)
    assert.equal(report.topModels, null)
    assert.equal(report.shareByLab, null)
    assert.equal(report.turnover, null)
    assert.equal(report.openWeight, null)
    assert.equal(report.stayingPower, null)
  })

  test('top models merges tools, orders by tokens then name and shows the task example', () => {
    const toolPoints: Array<InsightPoint & { agent: string }> = [
      { date: '2026-01-09', model: 'gpt-5.5', totalTokens: 30, agent: 'codex' },
      { date: '2026-01-10', model: 'claude-opus-4-8', totalTokens: 40, agent: 'claude-code' },
      { date: '2026-01-15', model: 'gpt-5.5', totalTokens: 20, agent: 'cursor' }
    ]
    const report = computeInsightsReport(toolPoints)
    const top = report.topModels
    assert.ok(top)
    if (!top) return
    assert.equal(top.totalModels, 2)
    assert.equal(top.shownModels, 2)
    assert.equal(top.subtitle, 'All 2 models, 100% of all tokens')
    assert.deepEqual(
      top.models.map((entry) => [
        entry.model,
        entry.label,
        entry.tokens,
        entry.shareLabel,
        entry.firstUsed,
        entry.width
      ]),
      [
        ['gpt-5.5', 'GPT 5.5', 50, '56%', '2026-01-09', 1],
        ['claude-opus-4-8', 'Opus 4.8', 40, '44%', '2026-01-10', 0.8]
      ]
    )
    assert.equal(top.models[0].tokensLabel, '<0.001M')
    assert.ok(top.models[0].tooltip.includes('gpt-5.5\n50 tokens · 56% · first used 2026-01-09'))
  })

  test('top models calls exactly ten models all models', () => {
    const rows: Array<[string, string, number]> = []
    for (let index = 1; index <= 10; index++) {
      rows.push(['2026-01-01', `m${index}`, index * 10])
    }
    const top = computeInsightsReport(points(rows)).topModels
    assert.equal(top?.subtitle, 'All 10 models, 100% of all tokens')
    assert.equal(top?.models.length, 10)
  })

  test('top models caps at 10, uses all models as denominator, and breaks ties by name', () => {
    const report = computeInsightsReport(
      points([
        ['2026-01-01', 'm01', 5],
        ['2026-01-02', 'm02', 5],
        ['2026-01-03', 'm03', 50],
        ['2026-01-04', 'm05', 70],
        ['2026-01-05', 'm04', 70],
        ['2026-01-06', 'm06', 60],
        ['2026-01-07', 'm07', 80],
        ['2026-01-08', 'm08', 90],
        ['2026-01-09', 'm09', 100],
        ['2026-01-10', 'm10', 120],
        ['2026-01-11', 'm11', 150],
        ['2026-01-12', 'm12', 200]
      ])
    )
    const top = report.topModels
    assert.ok(top)
    if (!top) return
    assert.equal(top.totalModels, 12)
    assert.equal(top.shownModels, 10)
    assert.equal(top.coverageShare, 0.99)
    assert.equal(top.subtitle, '10 of 12 models, 99% of all tokens')
    assert.deepEqual(
      top.models.map((entry) => entry.model),
      ['m12', 'm11', 'm10', 'm09', 'm08', 'm07', 'm04', 'm05', 'm06', 'm03']
    )
    assert.equal(top.models[0].width, 1)
    assert.equal(top.models[1].width, 150 / 200)
    assert.equal(top.models[9].tokensLabel, '<0.001M')
  })

  test('top models omits zero-token models and labels single, shared and tiny shares', () => {
    assert.equal(formatShareLabel(0.009), '<1%')
    assert.equal(formatShareLabel(0.01), '1.0%')

    const few = computeInsightsReport(
      points([
        ['2026-01-01', 'claude-opus-4-5', 60],
        ['2026-01-02', 'gpt-6.1-sol', 40],
        ['2026-01-03', 'deepseek-flash', 0]
      ])
    )
    assert.equal(few.topModels?.subtitle, 'All 2 models, 100% of all tokens')
    assert.deepEqual(
      few.topModels?.models.map((entry) => [entry.model, entry.tokensLabel, entry.shareLabel]),
      [
        ['claude-opus-4-5', '<0.001M', '60%'],
        ['gpt-6.1-sol', '<0.001M', '40%']
      ]
    )

    const single = computeInsightsReport(points([['2026-01-01', 'only-model', 1000000]]))
    assert.equal(single.topModels?.subtitle, '1 model, 100% of all tokens')
    assert.equal(single.topModels?.models[0].tokensLabel, '1.0M')

    const tiny = computeInsightsReport(
      points([
        ['2026-01-01', 'big-model', 1000000],
        ['2026-01-02', 'tiny-model', 1]
      ])
    )
    const tinyEntry = tiny.topModels?.models.find((entry) => entry.model === 'tiny-model')
    assert.equal(tinyEntry?.shareLabel, '<1%')
    assert.ok(tinyEntry?.tooltip.includes('tiny-model\n1 tokens · <1% · first used 2026-01-02'))

    const empty = computeInsightsReport([])
    assert.equal(empty.topModels, null)
  })
})

describe('optional insights field', () => {
  test('valid sections are validated independently and feed totals, bill, rhythm and tools', () => {
    const report = computeInsightsReport(examplePoints, validInsights())
    assert.equal(report.totals?.cacheShare, 650 / 1500)
    assert.equal(report.totals?.billUsd, 1.5)
    const rhythm = report.rhythm
    assert.ok(rhythm)
    if (!rhythm) return
    assert.equal(rhythm.maxDays, 3)
    assert.equal(rhythm.hours[0][9], 3)
    assert.equal(rhythm.weekdays[0], 'Mon')
    assert.equal(report.tools?.length, 2)
    const bill = report.bill
    assert.ok(bill)
    if (!bill) return
    assert.deepEqual(bill.labels, ['Jan', 'Feb'])
    assert.equal(bill.points[0].valueLabel, '$1.2')
    assert.ok(bill.points[0].tooltip.includes('$1.20 · 0.5M'))
    assert.ok(bill.points[0].tooltip.includes('$2.4000 per 1M tokens'))
    assert.equal(bill.points[1].valueLabel, '$0.3')
  })

  test('broken JSON hides all optional blocks without throwing', () => {
    const parsed = parseInsightsExtra('{bad')
    assert.deepEqual(parsed, { hours: null, tools: null, spend: null })
    const report = computeInsightsReport(examplePoints, '{bad')
    assert.ok(report.totals)
    assert.ok(report.shareByLab)
    assert.ok(report.turnover)
    assert.ok(report.openWeight)
    assert.ok(report.stayingPower)
    assert.equal(report.bill, null)
    assert.equal(report.rhythm, null)
    assert.equal(report.tools, null)
  })

  test('a wrong-shaped hours section hides only the rhythm block', () => {
    const sixRows = { hours: validHours().slice(0, 6) }
    const parsed = parseInsightsExtra(validInsights(sixRows))
    assert.equal(parsed.hours, null)
    assert.ok(parsed.tools)
    assert.ok(parsed.spend)
    const report = computeInsightsReport(examplePoints, validInsights(sixRows))
    assert.equal(report.rhythm, null)
    assert.ok(report.tools)
    assert.ok(report.bill)
    assert.ok(report.shareByLab)

    const shortRow = validHours()
    shortRow[2] = shortRow[2].slice(0, 23)
    const parsedShort = parseInsightsExtra(validInsights({ hours: shortRow }))
    assert.equal(parsedShort.hours, null)
    assert.ok(parsedShort.tools)

    const negative = validHours()
    negative[0][0] = -1
    assert.equal(parseInsightsExtra(validInsights({ hours: negative })).hours, null)
  })

  test('all-zero hours and malformed tools or spend are omitted, not shown as zero', () => {
    const zeroHours = Array.from({ length: 7 }, () => new Array<number>(24).fill(0))
    const zeroReport = computeInsightsReport(examplePoints, validInsights({ hours: zeroHours }))
    assert.equal(zeroReport.rhythm, null)
    assert.ok(zeroReport.bill)

    assert.equal(parseInsightsExtra(validInsights({ tools: [] })).tools, null)
    assert.equal(
      parseInsightsExtra(
        validInsights({ tools: [{ agent: 'x', input: 1, cached: 0, output: 1, calls: 0 }] })
      ).tools,
      null
    )
    assert.equal(
      parseInsightsExtra(validInsights({ spend: [{ month: '2026-13', usd: 1, tokens: 1 }] }))
        .spend,
      null
    )
    const badTools = computeInsightsReport(examplePoints, validInsights({ tools: [] }))
    assert.equal(badTools.tools, null)
    assert.equal(badTools.totals?.cacheShare, null)
    assert.ok(badTools.bill)
  })

  test('a month without cost data keeps its place as unknown and a real zero stays zero', () => {
    const spendWithMarch = (usd: number | null): string =>
      validInsights({
        spend: [
          { month: '2026-01', usd: 1.25, tokens: 1000 },
          { month: '2026-02', usd: 2.5, tokens: 2000 },
          { month: '2026-03', usd, tokens: 500 }
        ]
      })
    const missing = computeInsightsReport(examplePoints, spendWithMarch(null))
    assert.equal(missing.totals?.billUsd, 3.75)
    assert.deepEqual(missing.bill?.labels, ['Jan', 'Feb', 'Mar'])
    assert.equal(missing.bill?.maxUsd, 2.5)
    assert.equal(missing.bill?.points[2].usd, null)
    assert.equal(missing.bill?.points[2].valueLabel, '—')
    assert.equal(missing.bill?.points[2].tooltip, 'Mar\nNo cost data')

    const zero = computeInsightsReport(examplePoints, spendWithMarch(0))
    assert.equal(zero.totals?.billUsd, 3.75)
    assert.equal(zero.bill?.points[2].usd, 0)
    assert.equal(zero.bill?.points[2].valueLabel, '$0.0')
    assert.equal(zero.bill?.points[2].tooltip, 'Mar\n$0.00 · <0.001M\n$0.0000 per 1M tokens')
    assert.deepEqual(missing.bill?.points.slice(0, 2), zero.bill?.points.slice(0, 2))
  })

  test('spend with no known cost in any month hides the block and the total', () => {
    const report = computeInsightsReport(
      examplePoints,
      validInsights({ spend: [{ month: '2026-01', usd: null, tokens: 100 }] })
    )
    assert.equal(report.bill, null)
    assert.equal(report.totals?.billUsd, null)
    assert.equal(
      parseInsightsExtra(validInsights({ spend: [{ month: '2026-01', tokens: 100 }] })).spend,
      null
    )
  })

  test('Open-weight cost labels include the year when spend crosses years', () => {
    const report = computeInsightsReport(
      examplePoints,
      validInsights({
        spend: [
          { month: '2026-01', usd: 1, tokens: 100 },
          { month: '2027-01', usd: 2, tokens: 200 }
        ]
      })
    )
    assert.deepEqual(report.bill?.labels, ['Jan 2026', 'Jan 2027'])
    assert.equal(report.bill?.points[0].tooltip.split('\n')[0], 'Jan 2026')
  })
})

describe('default bundle insights persistence', () => {
  class FakeStorage implements PanelStorage {
    data = new Map<string, unknown>()
    async get(key: string): Promise<unknown> {
      return this.data.has(key) ? this.data.get(key) : null
    }
    async set(key: string, value: unknown): Promise<void> {
      this.data.set(key, value)
    }
    async delete(key: string): Promise<void> {
      this.data.delete(key)
    }
  }

  test('bundle insights are saved, reloaded, and removed when data is cleared', async () => {
    const storage = new FakeStorage()
    const usage = JSON.stringify({
      agent: 'claude-code',
      timezone: TZ,
      coverage: { from: '2026-01-10', to: '2026-01-10' },
      daily_by_model: [{ date: '2026-01-10', model: 'claude-opus-4-5', total_tokens: 60 }]
    })
    const insights = validInsights()
    const bundle = { id: 'bundle-insights', files: [usage], insights }
    const applied = await applyDefaultBundle(initialModel(), storage, bundle)
    assert.equal(applied.applied, true)
    assert.equal(applied.model.insights, insights)
    assert.equal(storage.data.get(DEFAULT_BUNDLE_STORAGE_KEY), 'bundle-insights')
    assert.equal(storage.data.get(INSIGHTS_STORAGE_KEY), insights)

    const reopened = await loadPanelModel(storage)
    assert.equal(reopened.insights, insights)
    assert.equal(reopened.dataset.sources.length, 1)

    const cleared = await clearPanelData(reopened, storage)
    assert.equal(cleared.ok, true)
    assert.equal(cleared.model.insights, null)
    assert.equal(storage.data.has(INSIGHTS_STORAGE_KEY), false)

    const reopenedAfterClear = await loadPanelModel(storage)
    assert.equal(reopenedAfterClear.dataset.sources.length, 0)
    assert.equal(reopenedAfterClear.insights, null)
    const again = await applyDefaultBundle(reopenedAfterClear, storage, bundle)
    assert.equal(again.applied, false)
    assert.equal(again.model.insights, null)
    assert.equal(again.model.dataset.sources.length, 0)
  })
})
