import { assert, describe, test } from 'orca/testing'
import { aggregateUsage } from '../src/data/aggregate'
import type { UsagePoint } from '../src/data/import'
import {
  SHARE_BAND_HEIGHT,
  bandLowerAt,
  bandThicknessAt,
  bandThicknessAtBucketCenter,
  bandUpperAt,
  bucketCenterX,
  buildBandGeometry,
  pchip
} from '../src/data/geometry'

function approximate(actual: number, expected: number, message?: string): void {
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    message ?? `expected ${actual} to be close to ${expected}`
  )
}

function samplePoints(): UsagePoint[] {
  return [
    { date: '2026-11-30', agent: 'claude-code', model: 'model-a', totalTokens: 30, sourceId: 's1' },
    { date: '2026-11-30', agent: 'claude-code', model: 'model-b', totalTokens: 70, sourceId: 's1' },
    { date: '2026-12-14', agent: 'claude-code', model: 'model-a', totalTokens: 100, sourceId: 's1' },
    { date: '2026-12-14', agent: 'claude-code', model: 'model-b', totalTokens: 300, sourceId: 's1' }
  ]
}

describe('pchip', () => {
  test('passes exactly through knots and never goes negative', () => {
    const curve = pchip([-0.5, 0, 1, 2, 2.5], [0, 10, 40, 20, 0])
    approximate(curve(0), 10)
    approximate(curve(1), 40)
    approximate(curve(2), 20)
    approximate(curve(-0.5), 0)
    approximate(curve(2.5), 0)
    for (let x = -0.5; x <= 2.5; x += 0.05) {
      assert.ok(curve(x) >= 0)
      assert.ok(Number.isFinite(curve(x)))
    }
  })

  test('handles a single-node run and degenerate input', () => {
    const single = pchip([-0.5, 0, 0.5], [0, 12, 0])
    approximate(single(0), 12)
    assert.equal(pchip([], [])(0), 0)
    approximate(pchip([0], [5])(0), 5)
  })
})

describe('band geometry', () => {
  test('tokens mode: thickness at every bucket midpoint is proportional to the true value', () => {
    const aggregate = aggregateUsage(samplePoints(), { granularity: 'week', groupBy: 'model' })
    assert.equal(aggregate.buckets.length, 3)
    const geometry = buildBandGeometry({
      buckets: aggregate.buckets,
      series: aggregate.series,
      mode: 'tokens',
      width: aggregate.buckets.length,
      height: 100
    })
    assert.equal(geometry.room, 100)
    assert.equal(geometry.maxBucketTotal, 400)
    assert.deepEqual(geometry.runs, [
      { start: 0, end: 0 },
      { start: 2, end: 2 }
    ])

    // Expected thickness = tokens / maxBucketTotal * room, same scale everywhere.
    const expected = [
      [7.5, 0, 25],
      [17.5, 0, 75]
    ]
    for (let s = 0; s < aggregate.series.length; s++) {
      for (let q = 0; q < aggregate.buckets.length; q++) {
        approximate(geometry.centerThickness[s][q], expected[s][q])
        approximate(bandThicknessAtBucketCenter(geometry, s, q), expected[s][q])
      }
    }
    // Ratio between two values in different periods equals the true ratio.
    approximate(geometry.centerThickness[0][2] / geometry.centerThickness[0][0], 100 / 30)
    approximate(geometry.centerThickness[1][2] / geometry.centerThickness[1][0], 300 / 70)
    // Total stack thickness is also proportional to the true bucket total.
    const stackWeek1 = geometry.centerThickness[0][0] + geometry.centerThickness[1][0]
    const stackWeek3 = geometry.centerThickness[0][2] + geometry.centerThickness[1][2]
    approximate(stackWeek1, (100 / 400) * 100)
    approximate(stackWeek3, (400 / 400) * 100)
    approximate(stackWeek3 / stackWeek1, 400 / 100)
  })

  test('sampled boundaries match the midpoint thickness and stack contiguously', () => {
    const aggregate = aggregateUsage(samplePoints(), { granularity: 'week', groupBy: 'model' })
    const geometry = buildBandGeometry({
      buckets: aggregate.buckets,
      series: aggregate.series,
      mode: 'tokens',
      width: aggregate.buckets.length,
      height: 100
    })
    for (let s = 0; s < geometry.seriesCount; s++) {
      for (let q = 0; q < geometry.bucketCount; q++) {
        approximate(geometry.thickness[s][q], geometry.centerThickness[s][q])
        approximate(geometry.lower[s][q] - geometry.upper[s][q], geometry.thickness[s][q])
        approximate(bandThicknessAt(geometry, s, q), geometry.centerThickness[s][q])
      }
    }
    for (let q = 0; q < geometry.bucketCount; q++) {
      approximate(geometry.lower[1][q], geometry.upper[0][q])
    }
    // Width same as bucket count places each tip exactly on a bucket midpoint.
    approximate(bucketCenterX(1, 3, 3), 1)
  })

  test('share mode: recorded bucket thickness sums to a constant 80% height and shares sum to 100%', () => {
    const aggregate = aggregateUsage(samplePoints(), { granularity: 'week', groupBy: 'model' })
    const geometry = buildBandGeometry({
      buckets: aggregate.buckets,
      series: aggregate.series,
      mode: 'share',
      width: aggregate.buckets.length,
      height: 100
    })
    const expectedTotal = SHARE_BAND_HEIGHT * 100
    for (const [bucketIndex, bucket] of aggregate.buckets.entries()) {
      if (!bucket.recorded) continue
      let totalThickness = 0
      let totalShare = 0
      for (let s = 0; s < aggregate.series.length; s++) {
        totalThickness += geometry.centerThickness[s][bucketIndex]
        totalShare += aggregate.shares[s][bucketIndex] ?? 0
        const expected = (aggregate.series[s].tokens[bucketIndex] / bucket.totalTokens) * expectedTotal
        approximate(geometry.centerThickness[s][bucketIndex], expected)
      }
      approximate(totalThickness, expectedTotal)
      approximate(totalShare, 1)
      approximate(totalShare * 100, 100)
    }
    // Empty period has no thickness and no 0% share.
    assert.equal(geometry.centerThickness[0][1], 0)
    assert.equal(geometry.centerThickness[1][1], 0)
    assert.equal(aggregate.shares[0][1], null)
  })

  test('balanced mode: totals compress by square root while shares stay true', () => {
    const buckets = [{ totalTokens: 100 }, { totalTokens: 400 }]
    const series = [{ tokens: [25, 100] }, { tokens: [75, 300] }]
    const tokensGeometry = buildBandGeometry({
      buckets,
      series,
      mode: 'tokens',
      width: 2,
      height: 100
    })
    const balancedGeometry = buildBandGeometry({
      buckets,
      series,
      mode: 'balanced',
      width: 2,
      height: 100
    })
    const tokensHeight = [0, 1].map(
      (q) => tokensGeometry.centerThickness[0][q] + tokensGeometry.centerThickness[1][q]
    )
    const balancedHeight = [0, 1].map(
      (q) => balancedGeometry.centerThickness[0][q] + balancedGeometry.centerThickness[1][q]
    )
    // Tokens 100:400 -> 1:4; Balanced sqrt(100:400) -> 1:2.
    approximate(tokensHeight[0], 25)
    approximate(tokensHeight[1], 100)
    approximate(tokensHeight[0] / tokensHeight[1], 0.25)
    approximate(balancedHeight[0], 50)
    approximate(balancedHeight[1], 100)
    approximate(balancedHeight[0] / balancedHeight[1], 0.5)
    // Within each bucket the bands keep the real 25:75 and 100:300 shares.
    approximate(balancedGeometry.centerThickness[0][0], 12.5)
    approximate(balancedGeometry.centerThickness[1][0], 37.5)
    approximate(balancedGeometry.centerThickness[0][1], 25)
    approximate(balancedGeometry.centerThickness[1][1], 75)
    approximate(balancedGeometry.centerThickness[0][1] / balancedHeight[1], 0.25)
    approximate(balancedGeometry.centerThickness[1][1] / balancedHeight[1], 0.75)
  })

  test('balanced mode handles one model, one month and all-empty periods without division by zero', () => {
    const single = buildBandGeometry({
      buckets: [{ totalTokens: 42 }],
      series: [{ tokens: [42] }],
      mode: 'balanced',
      width: 1,
      height: 100
    })
    approximate(single.centerThickness[0][0], 100)
    approximate(bandThicknessAtBucketCenter(single, 0, 0), 100)
    assert.ok(Number.isFinite(single.upper[0][0]))
    assert.ok(Number.isFinite(single.lower[0][0]))

    const oneMonthSplit = buildBandGeometry({
      buckets: [{ totalTokens: 42 }],
      series: [{ tokens: [10] }, { tokens: [32] }],
      mode: 'balanced',
      width: 1,
      height: 100
    })
    approximate(
      oneMonthSplit.centerThickness[0][0] + oneMonthSplit.centerThickness[1][0],
      100
    )
    approximate(oneMonthSplit.centerThickness[0][0], (10 / 42) * 100)
    approximate(oneMonthSplit.centerThickness[1][0], (32 / 42) * 100)

    const empty = buildBandGeometry({
      buckets: [{ totalTokens: 0 }, { totalTokens: 0 }],
      series: [{ tokens: [0, 0] }],
      mode: 'balanced',
      width: 2,
      height: 100
    })
    assert.deepEqual(empty.runs, [])
    for (const value of empty.thickness[0]) {
      assert.equal(value, 0)
      assert.ok(Number.isFinite(value))
    }
  })

  test('balanced mode breaks at empty periods and keeps other periods at their true height', () => {
    const geometry = buildBandGeometry({
      buckets: [{ totalTokens: 100 }, { totalTokens: 0 }, { totalTokens: 400 }],
      series: [{ tokens: [100, 0, 400] }],
      mode: 'balanced',
      width: 3,
      height: 100
    })
    assert.deepEqual(geometry.runs, [
      { start: 0, end: 0 },
      { start: 2, end: 2 }
    ])
    approximate(geometry.centerThickness[0][0], 50)
    assert.equal(geometry.centerThickness[0][1], 0)
    approximate(geometry.centerThickness[0][2], 100)
    for (let s = 0; s < geometry.seriesCount; s++) {
      assert.equal(geometry.thickness[s][1], 0)
      approximate(geometry.upper[s][1], geometry.lower[s][1])
    }
  })

  test('empty periods break the band with zero thickness and separate runs', () => {
    const aggregate = aggregateUsage(samplePoints(), { granularity: 'week', groupBy: 'model' })
    const geometry = buildBandGeometry({
      buckets: aggregate.buckets,
      series: aggregate.series,
      mode: 'share',
      width: 9,
      height: 100
    })
    assert.deepEqual(geometry.runs, [
      { start: 0, end: 0 },
      { start: 2, end: 2 }
    ])
    // Empty bucket occupies pixels 3, 4, 5 when width is 9 and there are 3 buckets.
    for (const x of [3, 4, 5]) {
      for (let s = 0; s < geometry.seriesCount; s++) {
        assert.equal(geometry.thickness[s][x], 0)
        approximate(geometry.upper[s][x], geometry.lower[s][x])
        assert.equal(bandThicknessAt(geometry, s, x), 0)
      }
    }
    // The gap is real: no band bridges between the two recorded runs.
    assert.equal(bandThicknessAt(geometry, 0, 4), 0)
    assert.equal(bandThicknessAt(geometry, 1, 4), 0)
    assert.ok(bandThicknessAt(geometry, 0, 0) > 0)
    assert.ok(bandThicknessAt(geometry, 0, 8) > 0)
    const upper = bandUpperAt(geometry, 0, 4)
    const lower = bandLowerAt(geometry, 0, 4)
    approximate(upper, lower)
  })

  test('an all-empty chart has no runs and no NaN values', () => {
    const geometry = buildBandGeometry({
      buckets: [{ totalTokens: 0 }, { totalTokens: 0 }],
      series: [{ tokens: [0, 0] }],
      mode: 'tokens',
      width: 2,
      height: 50
    })
    assert.deepEqual(geometry.runs, [])
    assert.equal(geometry.maxBucketTotal, 0)
    for (const value of geometry.thickness[0]) {
      assert.equal(value, 0)
      assert.ok(Number.isFinite(value))
    }
    for (const value of geometry.upper[0]) assert.ok(Number.isFinite(value))
    for (const value of geometry.lower[0]) assert.ok(Number.isFinite(value))
    assert.equal(bandThicknessAt(geometry, 0, 0), 0)
  })

  test('geometry is deterministic for the same input', () => {
    const aggregate = aggregateUsage(samplePoints(), { granularity: 'week', groupBy: 'model' })
    const input = {
      buckets: aggregate.buckets,
      series: aggregate.series,
      mode: 'tokens' as const,
      width: 12,
      height: 80,
      top: 4,
      bottom: 4
    }
    const first = buildBandGeometry(input)
    const second = buildBandGeometry(input)
    assert.deepEqual([...first.thickness[0]], [...second.thickness[0]])
    assert.deepEqual([...first.upper[1]], [...second.upper[1]])
    assert.deepEqual([...first.lower[1]], [...second.lower[1]])
    assert.equal(first.room, 72)
  })
})
