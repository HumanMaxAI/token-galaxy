import { assert, describe, test } from 'orca/testing'
import { aggregateUsage } from '../src/data/aggregate'
import { emptyDataset, importUsageJson, toUsagePoints } from '../src/data/import'

const TZ = 'Asia/Singapore'

function datasetFrom(rows: Array<{ date: string; model: string; total_tokens: number }>, agent = 'claude-code') {
  const dates = rows.map((row) => row.date).sort()
  const text = JSON.stringify({
    agent,
    timezone: TZ,
    coverage: { from: dates[0], to: dates[dates.length - 1] },
    daily_by_model: rows.map((row) => ({
      date: row.date,
      provider: 'synthetic',
      model: row.model,
      total_tokens: row.total_tokens
    }))
  })
  const result = importUsageJson(text, emptyDataset())
  if (!result.ok) assert.fail(result.message)
  return result.dataset
}

describe('weekly aggregation', () => {
  test('buckets start on Monday and totals equal the raw daily_by_model sums', () => {
    const rows = [
      { date: '2026-11-29', model: 'model-a', total_tokens: 10 }, // Sunday -> week of 11-23
      { date: '2026-11-30', model: 'model-a', total_tokens: 100 }, // Monday -> week of 11-30
      { date: '2026-12-01', model: 'model-b', total_tokens: 50 },
      { date: '2026-12-06', model: 'model-a', total_tokens: 25 }, // Sunday same week
      { date: '2026-12-14', model: 'model-b', total_tokens: 75 }, // week of 12-14
      { date: '2026-12-15', model: 'model-a', total_tokens: 100 }
    ]
    const dataset = datasetFrom(rows)
    const points = toUsagePoints(dataset)
    const result = aggregateUsage(points, { granularity: 'week', groupBy: 'model' })

    assert.deepEqual(
      result.buckets.map((bucket) => bucket.key),
      ['2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14']
    )
    assert.deepEqual(
      result.buckets.map((bucket) => bucket.start),
      ['2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14']
    )
    assert.deepEqual(
      result.buckets.map((bucket) => bucket.end),
      ['2026-11-29', '2026-12-06', '2026-12-13', '2026-12-20']
    )
    assert.deepEqual(
      result.buckets.map((bucket) => bucket.totalTokens),
      [10, 175, 0, 175]
    )
    assert.deepEqual(
      result.buckets.map((bucket) => bucket.recorded),
      [true, true, false, true]
    )

    for (const bucket of result.buckets) {
      const rawSum = rows
        .filter((row) => row.date >= bucket.start && row.date <= bucket.end)
        .reduce((sum, row) => sum + row.total_tokens, 0)
      assert.equal(bucket.totalTokens, rawSum)
    }
    assert.equal(
      result.buckets.reduce((sum, bucket) => sum + bucket.totalTokens, 0),
      rows.reduce((sum, row) => sum + row.total_tokens, 0)
    )
    assert.equal(result.maxBucketTotal, 175)
  })

  test('empty weeks stay empty: no filled value and no 0% share', () => {
    const result = aggregateUsage(
      toUsagePoints(
        datasetFrom([
          { date: '2026-11-30', model: 'model-a', total_tokens: 100 },
          { date: '2026-12-14', model: 'model-a', total_tokens: 100 }
        ])
      ),
      { granularity: 'week', groupBy: 'model' }
    )
    assert.equal(result.buckets.length, 3)
    const emptyIndex = 1
    assert.equal(result.buckets[emptyIndex].totalTokens, 0)
    assert.equal(result.buckets[emptyIndex].recorded, false)
    for (const row of result.shares) {
      assert.equal(row[emptyIndex], null)
    }
    // Recorded buckets still sum to 100%.
    for (const index of [0, 2]) {
      const totalShare = result.shares.reduce((sum, row) => sum + (row[index] ?? 0), 0)
      assert.ok(Math.abs(totalShare - 1) < 1e-9)
      assert.ok(Math.abs(totalShare * 100 - 100) < 1e-9)
    }
  })

  test('a zero-token bucket is treated as having no valid data', () => {
    const result = aggregateUsage(
      [
        {
          date: '2026-11-30',
          agent: 'claude-code',
          model: 'model-a',
          totalTokens: 0,
          sourceId: 'src_zero'
        }
      ],
      { granularity: 'week', groupBy: 'model' }
    )
    assert.equal(result.buckets.length, 1)
    assert.equal(result.buckets[0].totalTokens, 0)
    assert.equal(result.buckets[0].recorded, false)
    assert.equal(result.shares[0][0], null)
    assert.equal(result.maxBucketTotal, 0)
  })
})

describe('monthly aggregation and grouping', () => {
  test('calendar months include gaps and leap-year month ends', () => {
    const rows = [
      { date: '2024-01-31', model: 'model-a', total_tokens: 10 },
      { date: '2024-02-29', model: 'model-a', total_tokens: 20 },
      { date: '2024-04-01', model: 'model-b', total_tokens: 30 }
    ]
    const result = aggregateUsage(toUsagePoints(datasetFrom(rows)), {
      granularity: 'month',
      groupBy: 'model'
    })
    assert.deepEqual(
      result.buckets.map((bucket) => bucket.key),
      ['2024-01', '2024-02', '2024-03', '2024-04']
    )
    assert.deepEqual(
      result.buckets.map((bucket) => [bucket.start, bucket.end]),
      [
        ['2024-01-01', '2024-01-31'],
        ['2024-02-01', '2024-02-29'],
        ['2024-03-01', '2024-03-31'],
        ['2024-04-01', '2024-04-30']
      ]
    )
    assert.deepEqual(
      result.buckets.map((bucket) => bucket.totalTokens),
      [10, 20, 0, 30]
    )
    assert.deepEqual(
      result.buckets.map((bucket) => bucket.recorded),
      [true, true, false, true]
    )
  })

  test('group by model and group by agent use the same true bucket totals', () => {
    const claude = datasetFrom([
      { date: '2026-11-30', model: 'model-a', total_tokens: 100 },
      { date: '2026-12-01', model: 'model-b', total_tokens: 50 }
    ])
    const codex = datasetFrom(
      [
        { date: '2026-11-30', model: 'model-a', total_tokens: 25 },
        { date: '2026-12-07', model: 'model-c', total_tokens: 75 }
      ],
      'codex'
    )
    const combined = {
      formatVersion: 1 as const,
      sources: [...claude.sources, ...codex.sources]
    }
    const points = toUsagePoints(combined)

    const byModel = aggregateUsage(points, { granularity: 'week', groupBy: 'model' })
    const byAgent = aggregateUsage(points, { granularity: 'week', groupBy: 'agent' })
    assert.deepEqual(
      byModel.buckets.map((bucket) => bucket.totalTokens),
      byAgent.buckets.map((bucket) => bucket.totalTokens)
    )
    assert.deepEqual(
      byModel.buckets.map((bucket) => bucket.totalTokens),
      [175, 75]
    )

    assert.deepEqual(
      byModel.series.map((series) => series.key),
      ['model-a', 'model-b', 'model-c']
    )
    const modelA = byModel.series.find((series) => series.key === 'model-a')
    assert.ok(modelA)
    assert.deepEqual(modelA?.tokens, [125, 0])

    assert.deepEqual(
      byAgent.series.map((series) => series.key),
      ['claude-code', 'codex']
    )
    const claudeSeries = byAgent.series.find((series) => series.key === 'claude-code')
    assert.deepEqual(claudeSeries?.tokens, [150, 0])
    const codexSeries = byAgent.series.find((series) => series.key === 'codex')
    assert.deepEqual(codexSeries?.tokens, [25, 75])

    for (const index of [0, 1]) {
      const totalShare = byModel.shares.reduce((sum, row) => sum + (row[index] ?? 0), 0)
      assert.ok(Math.abs(totalShare - 1) < 1e-9)
      const agentShare = byAgent.shares.reduce((sum, row) => sum + (row[index] ?? 0), 0)
      assert.ok(Math.abs(agentShare - 1) < 1e-9)
    }
  })

  test('no points produce an empty result without fabricated buckets', () => {
    const result = aggregateUsage([], { granularity: 'month', groupBy: 'agent' })
    assert.deepEqual(result.buckets, [])
    assert.deepEqual(result.series, [])
    assert.deepEqual(result.shares, [])
    assert.equal(result.maxBucketTotal, 0)
  })
})
