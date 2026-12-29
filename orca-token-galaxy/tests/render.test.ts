import { assert, describe, test } from 'orca/testing'
import { aggregateUsage, type AggregateResult } from '../src/data/aggregate'
import { buildBandGeometry, type BandGeometry } from '../src/data/geometry'
import { emptyDataset, importUsageJson, toUsagePoints } from '../src/data/import'
import {
  DESIGN_COLORS,
  classicRgb,
  cssRgb,
  fallbackColor,
  seriesColor
} from '../src/render/colors'
import {
  DAY_MS,
  MONTH_NAMES,
  displayAgentName,
  formatBucketName,
  formatSummary,
  formatTokens,
  prettifyModelName,
  utcDateMs
} from '../src/render/format'
import {
  estimateBandLabelWidth,
  placeAxisLabels,
  placeBandLabels
} from '../src/render/labels'
import { orderSeriesForRender } from '../src/render/order'
import {
  bucketCenterPixel,
  findSeriesAtPoint,
  keyboardSelection,
  placeTooltip,
  tooltipContent
} from '../src/render/tooltip'

const TZ = 'Asia/Singapore'

function datasetFrom(
  rows: Array<{ date: string; agent?: string; model: string; total_tokens: number }>
) {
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
  return dataset
}

function samplePoints() {
  return toUsagePoints(
    datasetFrom([
      { date: '2026-04-05', agent: 'claude-code', model: 'claude-sonnet-4-6', total_tokens: 120 },
      { date: '2026-04-20', agent: 'codex', model: 'gpt-6.1-sol', total_tokens: 80 },
      { date: '2026-05-11', agent: 'claude-code', model: 'claude-opus-4-7', total_tokens: 160 },
      { date: '2026-05-25', agent: 'codex', model: 'gpt-6.2-sol', total_tokens: 90 },
      { date: '2026-07-08', agent: 'claude-code', model: 'claude-sonnet-4-6', total_tokens: 140 }
    ])
  )
}

function aggregateFromRows(
  rows: Array<{ date: string; agent?: string; model: string; total_tokens: number }>,
  granularity: 'week' | 'month'
): AggregateResult {
  const points = toUsagePoints(datasetFrom(rows))
  return aggregateUsage(points, { granularity, groupBy: 'model' })
}

/** Verbatim v0.2.1 single-year axis layout, used to prove unchanged output. */
function legacyAxisLabels(
  aggregate: AggregateResult,
  stageWidth: number,
  granularity: 'week' | 'month'
): Array<{ text: string; left: number }> {
  const buckets = aggregate.buckets
  const count = buckets.length
  if (count === 0 || stageWidth <= 0) return []
  const firstDay = new Date(utcDateMs(buckets[0].start))
  const endExclusive = utcDateMs(buckets[count - 1].end) + DAY_MS
  let tick = Date.UTC(
    firstDay.getUTCFullYear(),
    firstDay.getUTCMonth() +
      (granularity === 'month' || firstDay.getUTCDate() === 1 ? 0 : 1),
    1
  )
  const labels: Array<{ text: string; left: number }> = []
  let last = -99
  while (tick < endExclusive) {
    const date = new Date(tick)
    const next = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
    const bucketIndex = buckets.findIndex(
      (bucket) =>
        tick >= utcDateMs(bucket.start) && tick < utcDateMs(bucket.end) + DAY_MS
    )
    if (bucketIndex >= 0) {
      const bucketStart = utcDateMs(buckets[bucketIndex].start)
      const bucketEndExclusive = utcDateMs(buckets[bucketIndex].end) + DAY_MS
      const fraction =
        granularity === 'month'
          ? bucketIndex + 0.5
          : bucketIndex + (tick - bucketStart) / (bucketEndExclusive - bucketStart)
      const px = (fraction / count) * stageWidth
      if (px - last > 38 && px > 14 && px < stageWidth - 14) {
        labels.push({ text: MONTH_NAMES[date.getUTCMonth()], left: px })
        last = px
      }
    }
    tick = next
  }
  return labels
}

interface LabelBandSpec {
  key: string
  totalTokens: number
  /** CSS-pixel band edges as a function of CSS x. */
  upper: (x: number) => number
  lower: (x: number) => number
}

function labelScene(
  bands: LabelBandSpec[],
  stageWidth: number,
  options: { dpr?: number; height?: number; groupBy?: 'model' | 'agent' } = {}
): { aggregate: AggregateResult; geometry: BandGeometry } {
  const dpr = options.dpr ?? 1
  const height = options.height ?? 300
  const deviceWidth = Math.max(1, Math.ceil(stageWidth * dpr))
  const deviceHeight = Math.max(1, Math.ceil(height * dpr))
  const upper = bands.map((band) => {
    const values = new Float64Array(deviceWidth)
    for (let x = 0; x < deviceWidth; x++) values[x] = band.upper(x / dpr) * dpr
    return values
  })
  const lower = bands.map((band) => {
    const values = new Float64Array(deviceWidth)
    for (let x = 0; x < deviceWidth; x++) values[x] = band.lower(x / dpr) * dpr
    return values
  })
  const geometry: BandGeometry = {
    mode: 'tokens',
    width: deviceWidth,
    height: deviceHeight,
    top: 0,
    bottom: 0,
    plotTop: 0,
    plotBottom: deviceHeight,
    room: deviceHeight,
    bucketCount: 1,
    seriesCount: bands.length,
    maxBucketTotal: bands.reduce((max, band) => Math.max(max, band.totalTokens), 0),
    runs: [],
    centerThickness: bands.map((band) => new Float64Array([band.totalTokens])),
    upper,
    lower,
    thickness: bands.map((_, index) =>
      Float64Array.from(upper[index], (value, x) => lower[index][x] - value)
    ),
    centerline: new Float64Array(deviceWidth)
  }
  const aggregate: AggregateResult = {
    granularity: 'month',
    groupBy: options.groupBy ?? 'agent',
    buckets: [],
    series: bands.map((band) => ({
      key: band.key,
      name: band.key,
      tokens: [band.totalTokens],
      totalTokens: band.totalTokens
    })),
    maxBucketTotal: geometry.maxBucketTotal,
    shares: []
  }
  return { aggregate, geometry }
}

describe('render colors', () => {
  test('design models and agents keep the exact prototype colors', () => {
    assert.deepEqual(seriesColor('model', 'claude-sonnet-4-6'), DESIGN_COLORS['claude-sonnet-4-6'])
    assert.deepEqual(seriesColor('model', 'claude-sonnet-4-6'), [0.8, 0.68, 0.56])
    assert.deepEqual(seriesColor('model', 'claude-opus-4-7'), [0.95, 0.66, 0.38])
    assert.deepEqual(seriesColor('agent', 'claude-code'), [0.96, 0.45, 0.16])
    assert.deepEqual(seriesColor('agent', 'codex'), [0.32, 0.5, 0.98])
    const deepseekAgent = seriesColor('agent', 'deepseek')
    assert.ok(deepseekAgent[1] > deepseekAgent[0] && deepseekAgent[1] > deepseekAgent[2])
    assert.deepEqual(deepseekAgent, seriesColor('agent', 'DeepSeek Harness'))
    const opencodeAgent = seriesColor('agent', 'opencode')
    assert.deepEqual(opencodeAgent, seriesColor('agent', 'OpenCode'))
    assert.deepEqual(opencodeAgent, DESIGN_COLORS.OpenCode)
    const agyAgent = seriesColor('agent', 'agy')
    assert.deepEqual(agyAgent, seriesColor('agent', 'Antigravity'))
    assert.deepEqual(agyAgent, DESIGN_COLORS.Antigravity)
    const geminiCliAgent = seriesColor('agent', 'gemini-cli')
    assert.deepEqual(geminiCliAgent, seriesColor('agent', 'Gemini CLI'))
    assert.deepEqual(geminiCliAgent, DESIGN_COLORS['Gemini CLI'])
    const cursorAgent = seriesColor('agent', 'cursor')
    assert.deepEqual(cursorAgent, seriesColor('agent', 'Cursor'))
    assert.ok(cursorAgent[2] > cursorAgent[0] && cursorAgent[0] > cursorAgent[1])
    assert.notDeepEqual(cursorAgent, seriesColor('agent', 'codex'))
    assert.notDeepEqual(cursorAgent, deepseekAgent)
    assert.equal(classicRgb([1, 0.5, 0]), 'rgb(225,112,0)')
    assert.equal(cssRgb([1, 0.5, 0]), 'rgb(255,127,0)')
  })

  test('models absent from the design get stable, distinguishable colors', () => {
    const first = fallbackColor('custom-alpha-1')
    const again = seriesColor('model', 'custom-alpha-1')
    assert.deepEqual(first, again)
    const samples = [
      'custom-alpha-1',
      'custom-beta-2',
      'custom-gamma-3',
      'custom-delta-4',
      'custom-epsilon-5'
    ].map((name) => cssRgb(fallbackColor(name)))
    assert.equal(new Set(samples).size, samples.length)
    assert.notEqual(samples[0], cssRgb([0.8, 0.68, 0.56]))
  })

  test('deepseek models are green-family and distinguishable from each other', () => {
    const names = ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-v4-flash', 'deepseek-v5-pro']
    const colors = names.map((name) => seriesColor('model', name))
    assert.equal(new Set(colors.map((color) => cssRgb(color))).size, names.length)
    for (const color of colors) {
      assert.ok(color[1] > color[0] && color[1] > color[2])
    }
  })
})

describe('render formatting', () => {
  test('token counts always use millions with the requested precision', () => {
    assert.equal(formatTokens(3367200461), '3,367.2M')
    assert.equal(formatTokens(639610275), '639.6M')
    assert.equal(formatTokens(12300), '0.012M')
    assert.equal(formatTokens(1), '<0.001M')
    assert.equal(formatTokens(50), '<0.001M')
    assert.equal(formatTokens(999), '<0.001M')
    assert.equal(formatTokens(0), '0M')
    assert.equal(formatTokens(1000), '0.001M')
    assert.equal(formatTokens(100000), '0.1M')
    assert.equal(formatTokens(750000), '0.75M')
    assert.equal(formatTokens(999499), '0.999M')
    assert.equal(formatTokens(999999), '1.0M')
    assert.equal(formatTokens(1000000), '1.0M')
    assert.equal(formatTokens(1500000), '1.5M')
    assert.equal(formatTokens(1500000000), '1,500.0M')
    for (const value of [0, 1, 999, 12300, 999999, 1000000, 3367200461]) {
      assert.ok(!/[KB]/.test(formatTokens(value)))
    }
  })

  test('date and model labels match the prototype', () => {
    assert.equal(prettifyModelName('claude-sonnet-4-6'), 'Sonnet 4.6')
    assert.equal(prettifyModelName('claude-haiku-4-5-20251001'), 'Haiku 4.5')
    assert.equal(prettifyModelName('gpt-6.1-sol'), 'GPT-6.1 Sol')
    assert.equal(prettifyModelName('deepseek-v4-flash'), 'DeepSeek V4 Flash')
    assert.equal(displayAgentName('claude-code'), 'Claude Code')
    assert.equal(displayAgentName('codex'), 'Codex')
    assert.equal(displayAgentName('deepseek'), 'DeepSeek Harness')
    assert.equal(displayAgentName('DeepSeek Harness'), 'DeepSeek Harness')
    assert.equal(displayAgentName('opencode'), 'OpenCode')
    assert.equal(displayAgentName('OpenCode'), 'OpenCode')
    assert.equal(displayAgentName('agy'), 'Antigravity')
    assert.equal(displayAgentName('Antigravity'), 'Antigravity')
    assert.equal(displayAgentName('gemini-cli'), 'Gemini CLI')
    assert.equal(displayAgentName('Gemini CLI'), 'Gemini CLI')
    assert.equal(displayAgentName('cursor'), 'Cursor')
    assert.equal(displayAgentName('my-agent'), 'my-agent')
    assert.equal(prettifyModelName('deepseek-flash'), 'DeepSeek Flash')
    assert.equal(prettifyModelName('deepseek-v4-pro'), 'DeepSeek V4 Pro')
    assert.equal(prettifyModelName('deepseek-v4-flash'), 'DeepSeek V4 Flash')
    assert.equal(
      formatBucketName(
        { key: '2026-12', start: '2026-12-01', end: '2026-12-31' },
        'month'
      ),
      'Dec 2026'
    )
    assert.equal(
      formatBucketName(
        { key: '2026-11-30', start: '2026-11-30', end: '2026-12-06' },
        'week'
      ),
      'Nov 30 – Dec 6'
    )
    assert.equal(
      formatSummary({
        totalTokens: 750000,
        minDate: '2026-04-05',
        maxDate: '2026-08-10',
        emptyBuckets: 1,
        bucketCount: 5,
        granularity: 'month',
        mode: 'tokens'
      }),
      '0.75M tokens · Apr 5 – Aug 10, 2026 · 1 of 5 months have no records'
    )
    assert.equal(
      formatSummary({
        totalTokens: 750000,
        minDate: '2026-04-05',
        maxDate: '2026-08-10',
        emptyBuckets: 1,
        bucketCount: 5,
        granularity: 'month',
        mode: 'balanced'
      }),
      'Balanced: heights are compressed, hover for real numbers · 0.75M tokens · Apr 5 – Aug 10, 2026 · 1 of 5 months have no records'
    )
    assert.equal(
      formatSummary({
        totalTokens: 750000,
        minDate: '2026-04-05',
        maxDate: '2026-08-10',
        emptyBuckets: 0,
        bucketCount: 5,
        granularity: 'month',
        mode: 'share'
      }),
      '0.75M tokens · Apr 5 – Aug 10, 2026'
    )
  })
})

describe('cross-year Galaxy labels', () => {
  test('a single calendar year keeps v0.2.1 ticks, range and tooltip exactly', () => {
    const rows = [
      { date: '2026-01-02', agent: 'codex', model: 'model-a', total_tokens: 375000 },
      { date: '2026-12-28', agent: 'codex', model: 'model-a', total_tokens: 375000 }
    ]
    for (const granularity of ['week', 'month'] as const) {
      const aggregate = aggregateFromRows(rows, granularity)
      for (const width of [300, 320, 560, 900, 1200]) {
        assert.deepEqual(
          placeAxisLabels(aggregate, width, granularity),
          legacyAxisLabels(aggregate, width, granularity)
        )
      }
    }
    assert.equal(
      formatSummary({
        totalTokens: 750000,
        minDate: '2026-01-02',
        maxDate: '2026-12-28',
        emptyBuckets: 0,
        bucketCount: 12,
        granularity: 'month',
        mode: 'tokens'
      }),
      '0.75M tokens · Jan 2 – Dec 28, 2026'
    )
    assert.equal(
      formatBucketName(
        { key: '2026-11-30', start: '2026-11-30', end: '2026-12-06' },
        'week'
      ),
      'Nov 30 – Dec 6'
    )
  })

  test('cross-year month ticks label the first tick and each new year, keeping Januaries distinct', () => {
    const aggregate = aggregateFromRows(
      [
        { date: '2026-01-15', agent: 'codex', model: 'model-a', total_tokens: 100 },
        { date: '2027-02-15', agent: 'codex', model: 'model-a', total_tokens: 100 }
      ],
      'month'
    )
    for (const width of [300, 320, 560, 900, 1200]) {
      const labels = placeAxisLabels(aggregate, width, 'month')
      assert.equal(labels[0].text, 'Jan 2026')
      assert.deepEqual(
        labels.filter((label) => label.text.startsWith('Jan')).map((label) => label.text),
        ['Jan 2026', 'Jan 2027']
      )
      assert.deepEqual(
        labels.filter((label) => label.text.endsWith(' 2027')).map((label) => label.text),
        ['Jan 2027']
      )
    }
  })

  test('three years at 300px keep one year tick per year and skip ordinary months first', () => {
    const aggregate = aggregateFromRows(
      [
        { date: '2025-11-15', agent: 'codex', model: 'model-a', total_tokens: 100 },
        { date: '2027-02-15', agent: 'codex', model: 'model-a', total_tokens: 100 }
      ],
      'month'
    )
    const labels = placeAxisLabels(aggregate, 300, 'month')
    const yearLabels = labels.filter((label) => /\d{4}$/.test(label.text))
    assert.deepEqual(
      yearLabels.map((label) => label.text.slice(-4)),
      ['2025', '2026', '2027']
    )
    assert.equal(new Set(yearLabels.map((label) => label.text)).size, 3)
    assert.ok(labels[0].text.endsWith('2025'))
    assert.ok(labels.length < 16)
  })

  test('when January is crowded the first displayed tick of that year carries the year', () => {
    const aggregate = aggregateFromRows(
      [
        { date: '2026-12-15', agent: 'codex', model: 'model-a', total_tokens: 100 },
        { date: '2027-03-15', agent: 'codex', model: 'model-a', total_tokens: 100 }
      ],
      'month'
    )
    const labels = placeAxisLabels(aggregate, 180, 'month')
    assert.equal(labels[0].text, 'Dec 2026')
    const labels2027 = labels.filter((label) => label.text.endsWith(' 2027'))
    assert.equal(labels2027.length, 1)
    assert.ok(labels2027[0].text.endsWith('2027'))
    assert.notEqual(labels2027[0].text, 'Jan 2027')
    assert.ok(!labels.some((label) => label.text === 'Jan'))
  })

  test('weekly cross-year tooltips and ranges include years at both ends', () => {
    const rows = [
      { date: '2026-12-28', agent: 'codex', model: 'model-a', total_tokens: 375000 },
      { date: '2027-01-05', agent: 'codex', model: 'model-a', total_tokens: 375000 }
    ]
    const aggregate = aggregateFromRows(rows, 'week')
    assert.deepEqual(
      placeAxisLabels(aggregate, 300, 'week').map((label) => label.text),
      ['Jan 2027']
    )
    assert.equal(
      formatSummary({
        totalTokens: 750000,
        minDate: '2026-12-28',
        maxDate: '2027-01-05',
        emptyBuckets: 0,
        bucketCount: 2,
        granularity: 'week',
        mode: 'tokens'
      }),
      '0.75M tokens · Dec 28, 2026 – Jan 5, 2027'
    )
    assert.equal(
      formatBucketName(aggregate.buckets[0], 'week', true),
      'Dec 28, 2026 – Jan 3, 2027'
    )
    assert.equal(
      formatBucketName(aggregate.buckets[1], 'week', true),
      'Jan 4, 2027 – Jan 10, 2027'
    )
    assert.equal(
      formatBucketName(
        { key: '2026-11-30', start: '2026-11-30', end: '2026-12-06' },
        'week',
        true
      ),
      'Nov 30, 2026 – Dec 6, 2026'
    )
    assert.equal(
      formatSummary({
        totalTokens: 750000,
        minDate: '2026-01-02',
        maxDate: '2027-01-05',
        emptyBuckets: 0,
        bucketCount: 14,
        granularity: 'month',
        mode: 'tokens'
      }),
      '0.75M tokens · Jan 2, 2026 – Jan 5, 2027'
    )
  })

  test('cross-year week and month ticks stay inside and never overlap from 300px to 1200px', () => {
    const rows = [
      { date: '2025-11-15', agent: 'codex', model: 'model-a', total_tokens: 100 },
      { date: '2027-02-10', agent: 'codex', model: 'model-a', total_tokens: 100 }
    ]
    for (const granularity of ['week', 'month'] as const) {
      const aggregate = aggregateFromRows(rows, granularity)
      for (const width of [300, 320, 560, 900, 1200]) {
        const labels = placeAxisLabels(aggregate, width, granularity)
        assert.ok(labels.length > 0)
        let previousRight = -Infinity
        for (const label of labels) {
          const half = estimateBandLabelWidth(label.text, 12) / 2
          const left = label.left - half
          const right = label.left + half
          assert.ok(left >= 0, `${granularity} ${width}px ${label.text} leaves left edge`)
          assert.ok(right <= width, `${granularity} ${width}px ${label.text} leaves right edge`)
          assert.ok(
            left >= previousRight,
            `${granularity} ${width}px ${label.text} overlaps the previous tick`
          )
          previousRight = right
        }
        const joined = labels.map((label) => label.text).join('|')
        assert.ok(/2025/.test(joined), `${granularity} ${width}px missing 2025`)
        assert.ok(/2026/.test(joined), `${granularity} ${width}px missing 2026`)
        assert.ok(/2027/.test(joined), `${granularity} ${width}px missing 2027`)
      }
    }
  })

  test('measured tick widths keep labels inside and prefer one year tick per year', () => {
    const aggregate = aggregateFromRows(
      [
        { date: '2025-11-15', agent: 'codex', model: 'model-a', total_tokens: 100 },
        { date: '2027-02-10', agent: 'codex', model: 'model-a', total_tokens: 100 }
      ],
      'month'
    )
    const measure = (text: string) => text.length * 8
    for (const width of [300, 320]) {
      const labels = placeAxisLabels(aggregate, width, 'month', undefined, measure)
      const yearLabels = labels.filter((label) => /\d{4}$/.test(label.text))
      assert.deepEqual(
        yearLabels.map((label) => label.text.slice(-4)),
        ['2025', '2026', '2027']
      )
      let previousRight = -Infinity
      for (const label of labels) {
        const half = (measure(label.text) + 1) / 2
        assert.ok(label.left - half >= 0, `${width}px ${label.text} leaves left edge`)
        assert.ok(label.left + half <= width, `${width}px ${label.text} leaves right edge`)
        assert.ok(
          label.left - half >= previousRight,
          `${width}px ${label.text} overlaps the previous tick`
        )
        previousRight = label.left + half
      }
    }
  })
})

describe('shared geometry, labels and tooltip helpers', () => {
  test('roomScale keeps the centerline and scales the band room', () => {
    const points = samplePoints()
    const aggregate = aggregateUsage(points, { granularity: 'month', groupBy: 'model' })
    const input = {
      buckets: aggregate.buckets,
      series: aggregate.series,
      mode: 'tokens' as const,
      width: 60,
      height: 400,
      top: 24,
      bottom: 34
    }
    const plain = buildBandGeometry(input)
    const scaled = buildBandGeometry({ ...input, roomScale: 0.86 })
    assert.equal(plain.room, 342)
    assert.ok(Math.abs(scaled.room - 342 * 0.86) < 1e-9)
    for (let x = 0; x < 60; x++) {
      assert.ok(Math.abs(plain.centerline[x] - scaled.centerline[x]) < 1e-9)
    }
  })

  test('series order mirrors the design stack while totals stay identical', () => {
    const points = samplePoints()
    const aggregate = aggregateUsage(points, { granularity: 'month', groupBy: 'model' })
    const ordered = orderSeriesForRender(aggregate, points, 'model')
    assert.deepEqual(
      ordered.series.map((series) => series.key),
      ['claude-sonnet-4-6', 'claude-opus-4-7', 'gpt-6.1-sol', 'gpt-6.2-sol']
    )
    assert.equal(
      ordered.series.reduce((sum, series) => sum + series.totalTokens, 0),
      aggregate.series.reduce((sum, series) => sum + series.totalTokens, 0)
    )
    assert.equal(ordered.buckets.reduce((sum, bucket) => sum + bucket.totalTokens, 0), 590)
  })

  test('labels stay inside a 300px panel and month ticks skip clipped edges', () => {
    const points = samplePoints()
    const raw = aggregateUsage(points, { granularity: 'month', groupBy: 'model' })
    const aggregate = orderSeriesForRender(raw, points, 'model')
    const geometry = buildBandGeometry({
      buckets: aggregate.buckets,
      series: aggregate.series,
      mode: 'tokens',
      width: 600,
      height: 680,
      top: 40.8,
      bottom: 68,
      roomScale: 0.86
    })
    const labels = placeBandLabels(aggregate, geometry, 300, 2, null, 'model')
    assert.ok(labels.length > 0)
    for (const label of labels) {
      assert.ok(label.left > 0 && label.left < 300)
      assert.ok(label.top > 0 && label.top < 340)
      assert.ok(Number.isFinite(label.angle))
      assert.ok(label.size === 13 || label.size === 11.5 || label.size === 10)
    }
    const axis = placeAxisLabels(aggregate, 300, 'month')
    assert.ok(axis.length > 0)
    for (const tick of axis) {
      assert.ok(tick.left > 14 && tick.left < 286)
    }
  })

  test('band labels lie flat on a wide horizontal band', () => {
    const scene = labelScene(
      [{ key: 'flat-band', totalTokens: 100, upper: () => 30, lower: () => 90 }],
      300,
      { height: 120 }
    )
    const labels = placeBandLabels(scene.aggregate, scene.geometry, 300, 1, null, 'agent')
    assert.equal(labels.length, 1)
    assert.equal(labels[0].text, 'flat-band')
    assert.equal(labels[0].angle, 0)
    assert.equal(labels[0].size, 13)
    assert.ok(labels[0].top >= 30 && labels[0].top <= 90)
  })

  test('band labels tilt down with a 20 degree band and stay inside it', () => {
    const slope = Math.tan((20 * Math.PI) / 180)
    const center = (x: number): number => 150 + slope * (x - 150)
    const scene = labelScene(
      [
        {
          key: 'sloped-band',
          totalTokens: 100,
          upper: (x) => center(x) - 20,
          lower: (x) => center(x) + 20
        }
      ],
      300,
      { height: 300, dpr: 4 }
    )
    const labels = placeBandLabels(scene.aggregate, scene.geometry, 300, 4, null, 'agent')
    assert.equal(labels.length, 1)
    assert.ok(labels[0].angle > 0)
    assert.ok(Math.abs(labels[0].angle - (20 * Math.PI) / 180) < 0.03)
    assert.ok(Math.abs(labels[0].top - center(labels[0].left)) < 2)
    assert.equal(labels[0].size, 13)
  })

  test('band labels fall back in size and skip bands thinner than 10px or steeper than 35 degrees', () => {
    const medium = labelScene(
      [{ key: 'medium-band', totalTokens: 100, upper: () => 20, lower: () => 32 }],
      300,
      { height: 60 }
    )
    const mediumLabels = placeBandLabels(
      medium.aggregate,
      medium.geometry,
      300,
      1,
      null,
      'agent'
    )
    assert.equal(mediumLabels.length, 1)
    assert.equal(mediumLabels[0].size, 11.5)

    const small = labelScene(
      [{ key: 'small-band', totalTokens: 100, upper: () => 20, lower: () => 30.5 }],
      300,
      { height: 60 }
    )
    const smallLabels = placeBandLabels(
      small.aggregate,
      small.geometry,
      300,
      1,
      null,
      'agent'
    )
    assert.equal(smallLabels.length, 1)
    assert.equal(smallLabels[0].size, 10)

    const thin = labelScene(
      [{ key: 'thin-band', totalTokens: 100, upper: () => 40, lower: () => 49 }],
      300,
      { height: 80 }
    )
    assert.deepEqual(
      placeBandLabels(thin.aggregate, thin.geometry, 300, 1, null, 'agent'),
      []
    )

    const steep = labelScene(
      [
        {
          key: 'steep-band',
          totalTokens: 100,
          upper: (x) => 40 + x - 15,
          lower: (x) => 40 + x + 15
        }
      ],
      160,
      { height: 260 }
    )
    assert.deepEqual(
      placeBandLabels(steep.aggregate, steep.geometry, 160, 1, null, 'agent'),
      []
    )
  })

  test('band labels are capped at 14 on wide panels and 8 below 480px', () => {
    const bands: LabelBandSpec[] = []
    for (let index = 0; index < 15; index++) {
      bands.push({
        key: `band-${String(index + 1).padStart(2, '0')}`,
        totalTokens: 15 - index,
        upper: () => index * 30 + 5,
        lower: () => index * 30 + 25
      })
    }
    const wide = labelScene(bands, 900, { height: 450 })
    const wideLabels = placeBandLabels(wide.aggregate, wide.geometry, 900, 1, null, 'agent')
    assert.equal(wideLabels.length, 14)
    assert.deepEqual(
      wideLabels.map((label) => label.seriesIndex),
      Array.from({ length: 14 }, (_, index) => index)
    )

    const atBoundary = labelScene(bands, 480, { height: 450 })
    assert.equal(
      placeBandLabels(atBoundary.aggregate, atBoundary.geometry, 480, 1, null, 'agent').length,
      14
    )
    const narrow = labelScene(bands, 479, { height: 450 })
    assert.equal(
      placeBandLabels(narrow.aggregate, narrow.geometry, 479, 1, null, 'agent').length,
      8
    )
  })

  test('isolating one band still dims the other labels', () => {
    const scene = labelScene(
      [
        { key: 'big-one', totalTokens: 100, upper: () => 10, lower: () => 80 },
        { key: 'small-one', totalTokens: 50, upper: () => 110, lower: () => 180 }
      ],
      300,
      { height: 200 }
    )
    const labels = placeBandLabels(
      scene.aggregate,
      scene.geometry,
      300,
      1,
      'big-one',
      'agent'
    )
    const byKey = new Map(
      labels.map((label) => [scene.aggregate.series[label.seriesIndex].key, label])
    )
    assert.equal(byKey.get('big-one')?.dimmed, false)
    assert.equal(byKey.get('small-one')?.dimmed, true)
  })

  test('tooltip text uses exact bucket values and says No records for empty buckets', () => {
    const recorded = tooltipContent({
      bucketName: 'Apr 2026',
      recorded: true,
      bucketTotal: 200000,
      seriesName: 'Sonnet 4.6',
      agentName: 'Claude Code',
      groupBy: 'model',
      tokens: 120000
    })
    assert.equal(recorded.title, 'Sonnet 4.6')
    assert.deepEqual(recorded.lines, ['Claude Code', 'Apr 2026', '0.12M tokens · 60.0%'])

    const byAgent = tooltipContent({
      bucketName: 'Apr 2026',
      recorded: true,
      bucketTotal: 200000,
      seriesName: 'Claude Code',
      agentName: 'Claude Code',
      groupBy: 'agent',
      tokens: 120000
    })
    assert.deepEqual(byAgent.lines, ['Apr 2026', '0.12M tokens · 60.0%'])

    const empty = tooltipContent({
      bucketName: 'Jun 2026',
      recorded: false,
      bucketTotal: 0,
      groupBy: 'model'
    })
    assert.equal(empty.title, 'Jun 2026')
    assert.deepEqual(empty.lines, ['No records'])
  })

  test('tooltip placement is clamped inside the stage', () => {
    const left = placeTooltip({
      pointerX: 280,
      pointerY: 30,
      tipWidth: 120,
      tipHeight: 70,
      stageWidth: 300,
      stageHeight: 340
    })
    assert.ok(left.left >= 6)
    assert.ok(left.left + 120 <= 300 - 6)
    assert.equal(left.top, 4)
    const bottom = placeTooltip({
      pointerX: 10,
      pointerY: 330,
      tipWidth: 100,
      tipHeight: 70,
      stageWidth: 300,
      stageHeight: 340
    })
    assert.ok(bottom.top + 70 <= 340 - 6)
  })

  test('hit testing, bucket centers and keyboard navigation follow the bands', () => {
    const points = samplePoints()
    const aggregate = orderSeriesForRender(
      aggregateUsage(points, { granularity: 'month', groupBy: 'model' }),
      points,
      'model'
    )
    const geometry = buildBandGeometry({
      buckets: aggregate.buckets,
      series: aggregate.series,
      mode: 'tokens',
      width: 10,
      height: 200,
      top: 12,
      bottom: 20,
      roomScale: 0.86
    })
    const seriesTokens = aggregate.series.map((series) => series.tokens)
    // Bucket 0 (April) has recorded values.
    const x = 1
    const seriesIndex = 0
    const y = (geometry.upper[seriesIndex][x] + geometry.lower[seriesIndex][x]) / 2
    assert.equal(findSeriesAtPoint(geometry, seriesTokens, 0, x, y), seriesIndex)
    // June is the empty month between May and July.
    assert.equal(aggregate.buckets[2].recorded, false)
    assert.equal(bucketCenterPixel(geometry, 2), 6)
    const right = keyboardSelection(null, 'ArrowRight', aggregate.buckets.length, seriesTokens)
    assert.deepEqual(right, { bucket: 0, series: 0 })
    const left = keyboardSelection(null, 'ArrowLeft', aggregate.buckets.length, seriesTokens)
    assert.deepEqual(left, { bucket: aggregate.buckets.length - 1, series: 0 })
    const empty = keyboardSelection(right, 'ArrowRight', aggregate.buckets.length, seriesTokens)
    assert.equal(empty?.bucket, 1)
    const threeSeries = [
      [10, 20],
      [30, 0],
      [5, 15]
    ]
    const start = keyboardSelection(null, 'ArrowRight', 2, threeSeries)
    assert.deepEqual(start, { bucket: 0, series: 0 })
    const up = keyboardSelection(start, 'ArrowUp', 2, threeSeries)
    const down = keyboardSelection(start, 'ArrowDown', 2, threeSeries)
    assert.equal(up?.series, 1)
    assert.equal(down?.series, 2)
  })
})

function measuredLabelWidth(text: string, size: number): number {
  let em = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f)) continue
    if (cp >= 0x1f000) em += 1.3
    else if (
      (cp >= 0x2e80 && cp <= 0x9fff) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xff00 && cp <= 0xffef)
    ) {
      em += 1
    } else if (ch === 'W' || ch === 'M') em += 0.98
    else if (cp >= 65 && cp <= 90) em += 0.72
    else em += 0.53
  }
  return em * size
}

function panelScene(
  rows: Array<{ date: string; agent?: string; model: string; total_tokens: number }>,
  width: number,
  options: { height?: number; dpr?: number; mode?: 'tokens' | 'balanced' | 'share' } = {}
) {
  const height = options.height ?? 440
  const dpr = options.dpr ?? 1
  const deviceWidth = Math.max(2, (width * dpr) | 0)
  const deviceHeight = Math.max(2, (height * dpr) | 0)
  const points = toUsagePoints(datasetFrom(rows))
  const raw = aggregateUsage(points, { granularity: 'month', groupBy: 'model' })
  const aggregate = orderSeriesForRender(raw, points, 'model')
  const geometry = buildBandGeometry({
    buckets: aggregate.buckets,
    series: aggregate.series,
    mode: options.mode ?? 'balanced',
    width: deviceWidth,
    height: deviceHeight,
    top: deviceHeight * 0.06,
    bottom: 34 * (deviceHeight / height),
    roomScale: 0.86
  })
  return { aggregate, geometry, width, height, dpr }
}

function specialLabelRows() {
  const dates = ['2026-10-01', '2026-11-01', '2026-12-01']
  const models: Array<[string, number, number, number]> = [
    ['M&A "quote" \'apos\' |;%🚀模型[0]', 10000000, 15000000, 11000000],
    ['cjk-模型模型模型模型模型模型', 17000000, 13000000, 18000000],
    ['emoji-🚀🚀🚀🚀🚀🚀-band', 15000000, 11000000, 16000000],
    ['WWWWWWWWWWWW', 13000000, 18000000, 14000000],
    ['wide-ＷＷＷＷＷＷＷＷ', 11000000, 16000000, 12000000],
    [`long-${'x'.repeat(160)}`, 18000000, 14000000, 10000000],
    ['m1', 16000000, 12000000, 17000000],
    ['m2', 14000000, 10000000, 15000000],
    ['m3', 12000000, 17000000, 13000000]
  ]
  const rows: Array<{
    date: string
    agent: string
    model: string
    total_tokens: number
  }> = []
  for (const [model, oct, nov, dec] of models) {
    rows.push(
      { date: dates[0], agent: 'codex', model, total_tokens: oct },
      { date: dates[1], agent: 'codex', model, total_tokens: nov },
      { date: dates[2], agent: 'codex', model, total_tokens: dec }
    )
  }
  return rows
}

function oneWideModelRows() {
  const dates = ['2026-10-01', '2026-11-01', '2026-12-01']
  const names = [
    'WWWWWWWWWWWW',
    'claude-sonnet-4-6',
    'claude-haiku-4-5',
    'gpt-5.5',
    'gpt-6.1-sol',
    'claude-opus-4-8',
    'deepseek-v4-flash',
    'deepseek-v4-pro',
    'gemini-3-pro',
    'kimi-k3',
    'glm-5',
    'qwen-3-max',
    'mistral-large-3',
    'command-a',
    'o4-mini'
  ]
  const rows: Array<{
    date: string
    agent: string
    model: string
    total_tokens: number
  }> = []
  names.forEach((model, index) => {
    const base = 18000000 - index * 700000
    rows.push(
      { date: dates[0], agent: 'codex', model, total_tokens: base - 2000000 },
      { date: dates[1], agent: 'codex', model, total_tokens: base },
      { date: dates[2], agent: 'codex', model, total_tokens: base + 3000000 }
    )
  })
  return rows
}

function verifyPlacedLabels(
  scene: ReturnType<typeof panelScene>,
  labels: ReturnType<typeof placeBandLabels>,
  measure: (text: string, size: number) => number
): void {
  assert.ok(labels.length > 0)
  assert.ok(labels.length <= (scene.width < 480 ? 8 : 14))
  const boxes = labels.map((label) => {
    const cos = Math.cos(label.angle)
    const sin = Math.sin(label.angle)
    const halfWidth = measure(label.text, label.size) / 2
    const halfHeight = (label.size * 1.4) / 2
    const extentX = halfWidth * Math.abs(cos) + halfHeight * Math.abs(sin)
    const extentY = halfWidth * Math.abs(sin) + halfHeight * Math.abs(cos)
    return {
      label,
      left: label.left - extentX,
      right: label.left + extentX,
      top: label.top - extentY,
      bottom: label.top + extentY
    }
  })
  for (let i = 0; i < boxes.length; i++) {
    assert.ok(boxes[i].left >= -0.5)
    assert.ok(boxes[i].right <= scene.width + 0.5)
    for (let j = i + 1; j < boxes.length; j++) {
      const overlapX =
        Math.min(boxes[i].right, boxes[j].right) -
        Math.max(boxes[i].left, boxes[j].left)
      const overlapY =
        Math.min(boxes[i].bottom, boxes[j].bottom) -
        Math.max(boxes[i].top, boxes[j].top)
      assert.ok(!(overlapX > 0.5 && overlapY > 0.5), 'labels overlap')
    }
    const { label } = boxes[i]
    const seriesIndex = label.seriesIndex
    const seriesUpper = scene.geometry.upper[seriesIndex]
    const seriesLower = scene.geometry.lower[seriesIndex]
    const bandAt = (cssX: number): [number, number] => {
      const x = Math.max(
        0,
        Math.min(
          scene.geometry.width - 1,
          Math.floor(cssX * scene.dpr)
        )
      )
      const top = seriesUpper[x] / scene.dpr
      const bottom = seriesLower[x] / scene.dpr
      return top <= bottom ? [top, bottom] : [bottom, top]
    }
    const cos = Math.cos(label.angle)
    const sin = Math.sin(label.angle)
    const halfWidth = measure(label.text, label.size) / 2
    const halfHeight = label.size / 2
    for (const u of [-halfWidth, 0, halfWidth]) {
      for (const v of [-halfHeight, halfHeight]) {
        const x = label.left + u * cos - v * sin
        const y = label.top + u * sin + v * cos
        const [bandTop, bandBottom] = bandAt(x)
        assert.ok(y >= bandTop - 0.01, `${label.text} above its band`)
        assert.ok(y <= bandBottom + 0.01, `${label.text} below its band`)
      }
    }
  }
}

describe('band labels with wide glyph model names', () => {
  test('conservative width fallback covers CJK, fullwidth, emoji and wide capitals', () => {
    assert.ok(estimateBandLabelWidth('Cjk 模型模型模型模型模型模型', 13) >= 178)
    assert.ok(estimateBandLabelWidth('WWWWWWWWWWWW', 13) >= 147.3)
    assert.ok(estimateBandLabelWidth('Wide ＷＷＷＷＷＷＷＷ', 13) >= 134.9)
    assert.ok(estimateBandLabelWidth('Emoji 🚀🚀🚀🚀🚀🚀 Band', 13) >= 168)
    assert.ok(
      estimateBandLabelWidth('claude-opus-4-8', 13) >=
        'claude-opus-4-8'.length * 13 * 0.56
    )
  })

  test('special wide-glyph dataset stays inside bands without overlaps at all widths', () => {
    for (const width of [300, 320, 560, 900, 1200]) {
      const scene = panelScene(specialLabelRows(), width)
      const labels = placeBandLabels(
        scene.aggregate,
        scene.geometry,
        width,
        scene.dpr,
        null,
        'model',
        measuredLabelWidth
      )
      verifyPlacedLabels(scene, labels, measuredLabelWidth)
      if (width >= 900) {
        const texts = new Set(labels.map((label) => label.text))
        assert.ok(texts.has('Cjk 模型模型模型模型模型模型'))
        assert.ok(texts.has('WWWWWWWWWWWW'))
        assert.ok(texts.has('Wide ＷＷＷＷＷＷＷＷ'))
        assert.ok(texts.has('Emoji 🚀🚀🚀🚀🚀🚀 Band'))
      }
    }
  })

  test('special wide-glyph dataset also passes with the pure fallback estimator', () => {
    for (const width of [300, 320, 560, 900, 1200]) {
      const scene = panelScene(specialLabelRows(), width)
      const labels = placeBandLabels(
        scene.aggregate,
        scene.geometry,
        width,
        scene.dpr,
        null,
        'model'
      )
      verifyPlacedLabels(scene, labels, measuredLabelWidth)
    }
  })

  test('one wide model among normal names never overlaps or leaves its band', () => {
    for (const width of [300, 320, 560, 900, 1200]) {
      const scene = panelScene(oneWideModelRows(), width)
      const labels = placeBandLabels(
        scene.aggregate,
        scene.geometry,
        width,
        scene.dpr,
        null,
        'model',
        measuredLabelWidth
      )
      verifyPlacedLabels(scene, labels, measuredLabelWidth)
    }
  })

  test('an overlong Chinese model name is skipped instead of overflowing at 320px', () => {
    const longName = `很长的中文模型名${'模型'.repeat(20)}`
    const rows = [
      { date: '2026-10-01', agent: 'codex', model: longName, total_tokens: 30000000 },
      { date: '2026-11-01', agent: 'codex', model: longName, total_tokens: 28000000 },
      { date: '2026-12-01', agent: 'codex', model: longName, total_tokens: 26000000 },
      { date: '2026-10-01', agent: 'codex', model: 'model-a', total_tokens: 12000000 },
      { date: '2026-11-01', agent: 'codex', model: 'model-a', total_tokens: 16000000 },
      { date: '2026-12-01', agent: 'codex', model: 'model-a', total_tokens: 14000000 },
      { date: '2026-10-01', agent: 'codex', model: 'model-b', total_tokens: 9000000 },
      { date: '2026-11-01', agent: 'codex', model: 'model-b', total_tokens: 11000000 },
      { date: '2026-12-01', agent: 'codex', model: 'model-b', total_tokens: 10000000 }
    ]
    const scene = panelScene(rows, 320)
    assert.ok(scene.aggregate.series.some((series) => series.key === longName))
    const labels = placeBandLabels(
      scene.aggregate,
      scene.geometry,
      320,
      scene.dpr,
      null,
      'model',
      measuredLabelWidth
    )
    assert.ok(labels.length > 0)
    assert.ok(labels.every((label) => label.text !== longName))
    verifyPlacedLabels(scene, labels, measuredLabelWidth)
  })
})
