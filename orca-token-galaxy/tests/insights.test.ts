import { assert, describe, test } from 'orca/testing'
import {
  HALF_LIFE_VENDOR_COLORS,
  LAB_COLORS,
  computeInsightsReport,
  formatChampionShare,
  formatHalfLifeShare,
  formatShareLabel,
  halfLifeVendorForModel,
  isOpenWeightModel,
  labForModel,
  parseInsightsExtra,
  prettifyStayingModel,
  type InsightPoint,
  type InsightSourceMeta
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
    assert.equal(labForModel('gemini-4-neon-high'), 'Google')
    assert.equal(labForModel('deepseek-flash'), 'DeepSeek')
    assert.equal(labForModel('grok-4.7'), 'xAI')
    assert.equal(labForModel('cursor-auto'), 'Cursor')
    assert.equal(labForModel('composer-1'), 'Cursor')
    assert.equal(labForModel('github_bugbot'), 'Cursor')
    assert.equal(labForModel('mystery-model'), 'Other')
    assert.equal(LAB_COLORS.DeepSeek, '#00a888')
    assert.equal(LAB_COLORS.Anthropic, '#e76624')
    assert.equal(LAB_COLORS.OpenAI, '#338ced')
    assert.equal(LAB_COLORS.Google, '#45b8c9')
    // Half-lives adds Z.ai for GLM while Kimi stays Other; other charts keep labs.
    assert.equal(halfLifeVendorForModel('glm-5.3'), 'Z.ai')
    assert.equal(halfLifeVendorForModel('GLM-5'), 'Z.ai')
    assert.equal(halfLifeVendorForModel('kimi-k2'), 'Other')
    assert.equal(HALF_LIFE_VENDOR_COLORS['Z.ai'], '#9887ef')
    assert.equal(HALF_LIFE_VENDOR_COLORS.Other, '#7d8190')
    assert.equal(labForModel('glm-5.3'), 'Other')
    assert.equal(labForModel('kimi-k2'), 'Other')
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
  test('the task example gives the expected shares and open-weight share', () => {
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

    assert.equal((report as unknown as Record<string, unknown>).turnover, undefined)
    assert.ok(report.weeklyChampions)
    assert.ok(report.modelHalfLives)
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

  test('cross-year months keep the year and never merge', () => {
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
  })

  test('no positive rows produces no computed blocks', () => {
    const report = computeInsightsReport(points([['2026-01-01', 'claude-opus-4-5', 0]]))
    assert.equal(report.hasUsage, false)
    assert.equal(report.totals, null)
    assert.equal(report.topModels, null)
    assert.equal(report.shareByLab, null)
    assert.equal(report.weeklyChampions, null)
    assert.equal(report.modelHalfLives, null)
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

describe('weekly champions and model half-lives', () => {
  function sourced(
    rows: Array<{ date: string; model: string; tokens: number; agent: string; sourceId: string }>
  ): InsightPoint[] {
    return rows.map((row) => ({
      date: row.date,
      model: row.model,
      totalTokens: row.tokens,
      agent: row.agent,
      sourceId: row.sourceId
    }))
  }

  const sourceMeta: InsightSourceMeta[] = [
    { sourceId: 'src-codex', agent: 'codex' },
    { sourceId: 'src-deepseek', agent: 'deepseek' }
  ]

  test('cross-year ties share 40% each and hidden models stay in the denominator', () => {
    const report = computeInsightsReport(
      sourced([
        { date: '2026-12-29', model: 'model-a', tokens: 15, agent: 'codex', sourceId: 'src-codex' },
        { date: '2027-01-02', model: 'model-a', tokens: 25, agent: 'codex', sourceId: 'src-codex' },
        { date: '2026-12-30', model: 'model-b', tokens: 40, agent: 'deepseek', sourceId: 'src-deepseek' },
        { date: '2027-01-03', model: 'model-rest', tokens: 20, agent: 'deepseek', sourceId: 'src-deepseek' }
      ]),
      undefined,
      sourceMeta
    )
    const weekly = report.weeklyChampions
    assert.ok(weekly)
    if (!weekly) return
    assert.equal(weekly.weekCount, 1)
    assert.equal(weekly.weeks[0].key, '2026-12-28')
    assert.equal(weekly.weeks[0].start, '2026-12-28')
    assert.equal(weekly.weeks[0].end, '2027-01-03')
    assert.equal(weekly.weeks[0].totalTokens, 100)
    assert.deepEqual(
      weekly.weeks[0].champions.map((entry) => [entry.model, entry.tokens, entry.share, entry.shareLabel]),
      [
        ['model-a', 40, 0.4, '40%'],
        ['model-b', 40, 0.4, '40%']
      ]
    )
    assert.deepEqual(weekly.series.map((entry) => entry.model), ['model-a', 'model-b'])
    assert.deepEqual(weekly.axisLabels, ['Dec 28, 2026'])
    assert.equal(weekly.rangeLabel, 'Dec 28, 2026 – Jan 3, 2027')
    assert.equal(weekly.subtitle, 'Dec 28, 2026 – Jan 3, 2027 · 1 week')
    assert.equal(weekly.weeks[0].singleSource, false)
    assert.equal(weekly.showOneSourceLegend, false)
    assert.equal(weekly.series.some((entry) => entry.model === 'model-rest'), false)
    assert.ok(weekly.weeks[0].champions[0].tooltip.includes('Week of Dec 28, 2026'))
    assert.ok(weekly.weeks[0].champions[0].tooltip.includes('40%'))

    const half = report.modelHalfLives
    assert.ok(half)
    if (!half) return
    assert.equal(half.weeks.length, 1)
    assert.equal(half.weeks[0].key, '2026-12-28')
    assert.equal(half.weeks[0].start, '2026-12-28')
    assert.equal(half.weeks[0].end, '2027-01-03')
    assert.deepEqual(half.rows.map((row) => row.model), ['model-a', 'model-b', 'model-rest'])
    assert.deepEqual(half.rows[0].values, [0.4])
    assert.deepEqual(half.rows[1].values, [0.4])
    assert.deepEqual(half.rows[2].values, [0.2])
    assert.equal(half.rows[0].firstUsed, '2026-12-29')
    assert.equal(half.rows[1].firstUsed, '2026-12-30')
    assert.equal(half.rows[2].firstUsed, '2027-01-03')
    assert.equal(half.totalModels, 3)
    assert.equal(half.shownModels, 3)
    assert.equal(half.subtitle, 'Weekly token share · Dec 28, 2026 – Jan 3, 2027')
    assert.deepEqual(half.axisTicks, [{ label: 'Jan 2027', position: 4 / 7 }])
  })

  test('half-lives selects top 25 by interval usage, orders by first appearance, hides the rest from rows only', () => {
    const rows: Array<{ date: string; model: string; tokens: number; agent: string; sourceId: string }> = []
    for (let index = 1; index <= 27; index++) {
      rows.push({
        date: '2026-01-05',
        model: `m${String(index).padStart(2, '0')}`,
        tokens: index <= 25 ? 100 : 50,
        agent: 'codex',
        sourceId: 'src-codex'
      })
    }
    const report = computeInsightsReport(sourced(rows), undefined, sourceMeta)
    const half = report.modelHalfLives
    assert.ok(half)
    if (!half) return
    assert.equal(half.totalModels, 27)
    assert.equal(half.shownModels, 25)
    assert.equal(half.rows.length, 25)
    assert.equal(half.rows.some((row) => row.model === 'm26' || row.model === 'm27'), false)
    // 25 * 100 shown + 2 * 50 hidden = 2600; hidden models remain in the denominator.
    assert.ok(Math.abs((half.rows[0].values[0] ?? 0) - 100 / 2600) < 1e-12)
    const shownShare = half.rows.reduce((sum, row) => sum + (row.values[0] ?? 0), 0)
    assert.ok(Math.abs(shownShare - 2500 / 2600) < 1e-12)
    const weekly = report.weeklyChampions
    assert.ok(weekly)
    if (!weekly) return
    assert.equal(weekly.weeks[0].champions.length, 25)
    assert.ok(
      Math.abs((weekly.weeks[0].champions[0].share) - 100 / 2600) < 1e-12
    )
    assert.equal(weekly.weeks[0].champions.some((entry) => entry.model === 'm26'), false)

    const ordered = computeInsightsReport(
      sourced([
        { date: '2026-01-05', model: 'model-a', tokens: 100, agent: 'codex', sourceId: 'src-codex' },
        { date: '2026-01-05', model: 'model-b', tokens: 200, agent: 'codex', sourceId: 'src-codex' },
        { date: '2026-01-12', model: 'model-c', tokens: 1000, agent: 'codex', sourceId: 'src-codex' }
      ]),
      undefined,
      sourceMeta
    )
    assert.deepEqual(
      ordered.modelHalfLives?.rows.map((row) => row.model),
      ['model-b', 'model-a', 'model-c']
    )
    assert.deepEqual(ordered.modelHalfLives?.rows[0].values, [200 / 300, null])
    assert.deepEqual(ordered.modelHalfLives?.rows[1].values, [100 / 300, null])
    assert.deepEqual(ordered.modelHalfLives?.rows[2].values, [null, 1])
  })

  test('empty weeks, recorded zeros and missing model-weeks stay distinct; single sources are marked', () => {
    const report = computeInsightsReport(
      sourced([
        { date: '2026-01-05', model: 'model-a', tokens: 70, agent: 'codex', sourceId: 'src-codex' },
        { date: '2026-01-06', model: 'model-b', tokens: 30, agent: 'deepseek', sourceId: 'src-deepseek' },
        { date: '2026-01-12', model: 'model-a', tokens: 0, agent: 'codex', sourceId: 'src-codex' },
        { date: '2026-01-26', model: 'model-b', tokens: 50, agent: 'deepseek', sourceId: 'src-deepseek' }
      ]),
      undefined,
      sourceMeta
    )
    const weekly = report.weeklyChampions
    assert.ok(weekly)
    if (!weekly) return
    assert.equal(weekly.weekCount, 4)
    assert.deepEqual(
      weekly.weeks.map((week) => [week.key, week.recorded, week.zero, week.totalTokens]),
      [
        ['2026-01-05', true, false, 100],
        ['2026-01-12', true, true, 0],
        ['2026-01-19', false, false, 0],
        ['2026-01-26', true, false, 50]
      ]
    )
    assert.equal(weekly.weeks[0].champions.length, 1)
    assert.equal(weekly.weeks[0].champions[0].model, 'model-a')
    assert.equal(weekly.weeks[0].champions[0].share, 0.7)
    assert.equal(weekly.weeks[1].champions.length, 0)
    assert.ok(weekly.weeks[1].emptyTooltip.includes('0% · recorded zero'))
    assert.equal(weekly.weeks[2].emptyTooltip, 'Week of Jan 19, 2026\nNo records')
    assert.ok(weekly.weeks[3].champions[0].tooltip.includes('100%'))

    assert.equal(weekly.weeks[1].singleSource, true)
    assert.equal(weekly.weeks[1].sourceNote, 'Codex only · 1 day · No DeepSeek Harness records')
    assert.deepEqual(weekly.weeks[1].missingSources, ['DeepSeek Harness'])
    assert.equal(weekly.weeks[2].singleSource, false)
    assert.equal(weekly.weeks[2].sourceNote, 'No records')
    assert.equal(weekly.weeks[3].singleSource, true)
    assert.equal(weekly.weeks[3].sourceNote, 'DeepSeek Harness only · 1 day · No Codex records')
    assert.equal(weekly.singleSourceWeeks, 2)
    assert.equal(weekly.showOneSourceLegend, true)
    assert.equal(weekly.weeks[0].sourceNote, 'Days recorded · Codex 1/7 · DeepSeek Harness 1/7')
    assert.deepEqual(weekly.axisLabels, ['Jan 5', 'Jan 12', 'Jan 19', 'Jan 26'])

    const half = report.modelHalfLives
    assert.ok(half)
    if (!half) return
    assert.deepEqual(half.rows.map((row) => row.model), ['model-a', 'model-b'])
    assert.deepEqual(half.rows[0].values, [0.7, 0, null, null])
    assert.deepEqual(half.rows[1].values, [0.3, null, null, 1])
    // The recorded zero (0) and the missing empty/model weeks (null) are distinct.
    assert.equal(half.rows[0].values[1], 0)
    assert.equal(half.rows[0].values[2], null)
    assert.equal(half.rows[1].values[1], null)
    assert.equal(half.weeks[1].zero, true)
    assert.equal(half.weeks[2].recorded, false)
    assert.equal(half.weeks[1].sourceNote, 'Codex only · 1 day · No DeepSeek Harness records')
    assert.equal(half.showOneSourceLegend, true)
    assert.equal(half.singleSourceWeeks, 2)
    assert.deepEqual(half.labs.map((lab) => lab.label), ['Other'])
    assert.equal(half.rows[0].peakWeek, 0)
    assert.equal(half.rows[1].peakWeek, 3)
  })

  test('all rows share the true calendar week axis and the same weekly share scale, never peak-aligned', () => {
    const report = computeInsightsReport(
      sourced([
        { date: '2026-01-05', model: 'model-x', tokens: 90, agent: 'codex', sourceId: 'src-codex' },
        { date: '2026-01-05', model: 'model-y', tokens: 10, agent: 'codex', sourceId: 'src-codex' },
        { date: '2026-01-12', model: 'model-y', tokens: 50, agent: 'codex', sourceId: 'src-codex' },
        { date: '2026-01-12', model: 'model-z', tokens: 50, agent: 'codex', sourceId: 'src-codex' },
        { date: '2026-01-19', model: 'model-x', tokens: 100, agent: 'codex', sourceId: 'src-codex' },
        { date: '2026-01-19', model: 'model-y', tokens: 0, agent: 'codex', sourceId: 'src-codex' }
      ]),
      undefined,
      sourceMeta
    )
    const half = report.modelHalfLives
    assert.ok(half)
    if (!half) return
    assert.equal(half.weeks.length, 3)
    assert.deepEqual(half.weeks.map((week) => week.key), ['2026-01-05', '2026-01-12', '2026-01-19'])
    assert.deepEqual(half.rows.map((row) => row.model), ['model-x', 'model-y', 'model-z'])
    assert.deepEqual(half.rows[0].values, [0.9, null, 1])
    assert.deepEqual(half.rows[1].values, [0.1, 0.5, 0])
    assert.deepEqual(half.rows[2].values, [null, 0.5, null])
    assert.equal(half.rows[0].peakWeek, 2)
    assert.equal(half.rows[1].peakWeek, 1)
    assert.equal(half.rows[2].peakWeek, 1)
    // Same width and scale: x's 90% is 0.9 on the shared 0..1 scale, not a compressed peak.
    assert.equal(half.rows[0].values[0], 0.9)
    assert.equal(half.rows[1].values[0], 0.1)
  })

  test('multiple exports for one agent count once as one source and share one timeline', () => {
    const points: InsightPoint[] = [
      { date: '2026-01-05', model: 'model-a', totalTokens: 30, agent: 'codex', sourceId: 'src-codex-1' },
      { date: '2026-01-13', model: 'model-a', totalTokens: 70, agent: 'codex', sourceId: 'src-codex-2' },
      { date: '2026-01-06', model: 'model-b', totalTokens: 50, agent: 'deepseek', sourceId: 'src-ds' }
    ]
    const meta: InsightSourceMeta[] = [
      { sourceId: 'src-codex-1', agent: 'codex' },
      { sourceId: 'src-codex-2', agent: 'codex' },
      { sourceId: 'src-ds', agent: 'deepseek' }
    ]
    const report = computeInsightsReport(points, undefined, meta)
    const weekly = report.weeklyChampions
    assert.ok(weekly)
    if (!weekly) return
    assert.equal(weekly.weekCount, 2)
    assert.equal(weekly.weeks[0].sources.length, 2)
    assert.equal(weekly.weeks[0].sources.find((source) => source.label === 'Codex')?.days, 1)
    assert.equal(weekly.weeks[1].singleSource, true)
    assert.equal(weekly.weeks[1].sourceNote, 'Codex only · 1 day · No DeepSeek Harness records')
    assert.equal(weekly.weeks[1].totalTokens, 70)
    assert.equal(weekly.weeks[0].champions[0].model, 'model-b')
    assert.equal(weekly.weeks[0].champions[0].share, 50 / 80)
  })

  test('new share formatters match the reference and old turnover data is gone', () => {
    assert.equal(formatChampionShare(0.4), '40%')
    assert.equal(formatChampionShare(0.9886), '98.9%')
    assert.equal(formatChampionShare(0.989), '98.9%')
    assert.equal(formatChampionShare(1), '100%')
    assert.equal(formatChampionShare(0), '0%')
    assert.equal(formatHalfLifeShare(0.4), '40.00%')
    assert.equal(formatHalfLifeShare(1), '100.00%')
    assert.equal(formatHalfLifeShare(0), '0%')
    assert.equal(formatHalfLifeShare(0.00005), '<0.01%')
    assert.equal(formatHalfLifeShare(null), 'No data')
  })
})

describe('half-lives vendor mapping and weekly champion labels', () => {
  test('GLM uses Z.ai #9887ef in half-lives only, Kimi stays Other, and 98.86% rounds to 98.9%', () => {
    const report = computeInsightsReport(
      points([
        ['2026-05-04', 'glm-5.3', 9886],
        ['2026-05-04', 'kimi-k2', 114]
      ])
    )
    const weekly = report.weeklyChampions
    assert.ok(weekly)
    if (!weekly) return
    assert.equal(weekly.weeks[0].champions.length, 1)
    assert.equal(weekly.weeks[0].champions[0].model, 'glm-5.3')
    assert.ok(Math.abs(weekly.weeks[0].champions[0].share - 0.9886) < 1e-12)
    assert.equal(weekly.weeks[0].champions[0].shareLabel, '98.9%')

    const half = report.modelHalfLives
    assert.ok(half)
    if (!half) return
    const glmRow = half.rows.find((row) => row.model === 'glm-5.3')
    const kimiRow = half.rows.find((row) => row.model === 'kimi-k2')
    assert.ok(glmRow && kimiRow)
    if (!glmRow || !kimiRow) return
    assert.equal(glmRow.lab, 'Z.ai')
    assert.equal(glmRow.color, '#9887ef')
    assert.equal(kimiRow.lab, 'Other')
    assert.equal(kimiRow.color, '#7d8190')
    assert.deepEqual(
      half.labs.map((lab) => [lab.key, lab.label, lab.color]),
      [
        ['Z.ai', 'Z.ai', '#9887ef'],
        ['Other', 'Other', '#7d8190']
      ]
    )

    // Share by lab keeps the existing grouping/colors: both models stay Other.
    const share = report.shareByLab
    assert.ok(share)
    if (!share) return
    assert.deepEqual(
      share.bars[0].segments.map((segment) => [segment.key, segment.label, segment.color, segment.share]),
      [['Other', 'Other', '#7d8190', 1]]
    )
    assert.equal(share.series.some((series) => series.label === 'Z.ai'), false)
  })

  test('40% tie labels stay 40% while non-integer shares keep one decimal', () => {
    assert.equal(formatChampionShare(0.4), '40%')
    assert.equal(formatChampionShare(0.9886), '98.9%')
    const report = computeInsightsReport(
      points([
        ['2026-05-04', 'gpt-tie-a', 40],
        ['2026-05-04', 'gpt-tie-b', 40],
        ['2026-05-04', 'claude-tie-rest', 20]
      ])
    )
    const champions = report.weeklyChampions?.weeks[0].champions
    assert.ok(champions)
    assert.deepEqual(
      champions?.map((entry) => [entry.model, entry.shareLabel]),
      [
        ['gpt-tie-a', '40%'],
        ['gpt-tie-b', '40%']
      ]
    )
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
    assert.ok(report.weeklyChampions)
    assert.ok(report.modelHalfLives)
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
