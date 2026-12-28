import { assert, describe, test } from 'orca/testing'
import {
  MAX_DAILY_ROWS,
  MAX_IMPORT_BYTES,
  datasetTotalTokens,
  emptyDataset,
  importSource,
  importUsageJson,
  parseUsageJson,
  sourceTotalTokens,
  toUsagePoints,
  validateDataset,
  type GalaxyDataset,
  type ImportResult,
  type UsageSource
} from '../src/data/import'

const TZ = 'Asia/Singapore'

function input(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    agent: 'claude-code',
    timezone: TZ,
    coverage: { from: '2026-11-30', to: '2026-12-06' },
    summary: { total_tokens: 150 },
    notes: ['synthetic'],
    daily_by_model: [
      {
        date: '2026-11-30',
        provider: 'anthropic',
        model: 'model-a',
        session: 'session-secret',
        total_tokens: 100
      },
      {
        date: '2026-12-02',
        provider: 'anthropic',
        model: 'model-b',
        session: 'session-secret-2',
        total_tokens: 50
      }
    ],
    ...overrides
  }
}

function text(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(input(overrides))
}

function expectFailure(result: ImportResult, code?: string): void {
  assert.equal(result.ok, false)
  if (result.ok) return
  if (code !== undefined) assert.equal(result.code, code)
  assert.ok(result.message.length > 0)
}

function expectParsed(result: ReturnType<typeof parseUsageJson>): UsageSource {
  if (!result.ok) assert.fail(`expected parse success, got ${result.code}: ${result.message}`)
  return result.source
}

function expectImported(result: ImportResult): Extract<ImportResult, { ok: true }> {
  if (!result.ok) assert.fail(`expected import success, got ${result.code}: ${result.message}`)
  return result
}

describe('usage JSON validation', () => {
  test('keeps only drawing fields and drops provider, session, summary and notes', () => {
    const source = expectParsed(parseUsageJson(text()))
    assert.equal(source.agent, 'claude-code')
    assert.equal(source.timezone, TZ)
    assert.deepEqual(source.coverage, { from: '2026-11-30', to: '2026-12-06' })
    assert.deepEqual(source.rows, [
      { date: '2026-11-30', model: 'model-a', totalTokens: 100 },
      { date: '2026-12-02', model: 'model-b', totalTokens: 50 }
    ])
    const serialized = JSON.stringify(source)
    assert.ok(!serialized.includes('provider'))
    assert.ok(!serialized.includes('session-secret'))
    assert.ok(!serialized.includes('notes'))
    assert.ok(!serialized.includes('summary'))
    assert.equal(sourceTotalTokens(source), 150)
  })

  test('Codex files without an agent field require an explicit choice and are never guessed', () => {
    const codex = JSON.stringify({
      timezone: TZ,
      coverage: { from: '2026-12-07', to: '2026-12-13' },
      summary: { total_tokens: 80 },
      daily_by_model: [
        {
          date: '2026-12-07',
          provider: 'openai',
          model: 'gpt-6.1-sol',
          total_tokens: 80
        }
      ]
    })
    const missing = parseUsageJson(codex)
    assert.equal(missing.ok, false)
    if (!missing.ok) assert.equal(missing.code, 'agent_required')

    const chosen = expectParsed(parseUsageJson(codex, { agent: 'my-custom-agent' }))
    assert.equal(chosen.agent, 'my-custom-agent')
    assert.notEqual(chosen.agent, 'codex')
  })

  test('rows with the same date and model in one file are combined', () => {
    const source = expectParsed(
      parseUsageJson(
        text({
          coverage: { from: '2026-11-30', to: '2026-12-01' },
          daily_by_model: [
            { date: '2026-11-30', model: 'model-a', total_tokens: 10 },
            { date: '2026-11-30', model: 'model-a', total_tokens: 15 },
            { date: '2026-11-30', model: 'model-b', total_tokens: 5 }
          ]
        })
      )
    )
    assert.deepEqual(source.rows, [
      { date: '2026-11-30', model: 'model-a', totalTokens: 25 },
      { date: '2026-11-30', model: 'model-b', totalTokens: 5 }
    ])
  })

  test('a missing or empty model becomes Unknown', () => {
    const source = expectParsed(
      parseUsageJson(
        text({
          coverage: { from: '2026-11-30', to: '2026-11-30' },
          daily_by_model: [{ date: '2026-11-30', total_tokens: 7 }]
        })
      )
    )
    assert.deepEqual(source.rows, [{ date: '2026-11-30', model: 'Unknown', totalTokens: 7 }])
  })

  test('rejects summary-only input and missing daily series', () => {
    const onlySummary = parseUsageJson(
      JSON.stringify({
        agent: 'claude-code',
        timezone: TZ,
        coverage: { from: '2026-11-30', to: '2026-12-06' },
        summary: { total_tokens: 999999 }
      })
    )
    assert.equal(onlySummary.ok, false)
    if (!onlySummary.ok) assert.equal(onlySummary.code, 'summary_only')

    const emptyWithSummary = parseUsageJson(
      JSON.stringify({
        agent: 'claude-code',
        timezone: TZ,
        coverage: { from: '2026-11-30', to: '2026-12-06' },
        summary: { total_tokens: 999999 },
        daily_by_model: []
      })
    )
    assert.equal(emptyWithSummary.ok, false)
    if (!emptyWithSummary.ok) assert.equal(emptyWithSummary.code, 'summary_only')

    const noSeries = parseUsageJson(
      JSON.stringify({
        agent: 'claude-code',
        timezone: TZ,
        coverage: { from: '2026-11-30', to: '2026-12-06' }
      })
    )
    assert.equal(noSeries.ok, false)
    if (!noSeries.ok) assert.equal(noSeries.code, 'missing_daily_series')
  })

  test('rejects invalid dates and dates outside coverage', () => {
    const cases: Array<{ date?: unknown; coverage?: { from: string; to: string } }> = [
      { date: '2026-02-30' },
      { date: '2026-13-01' },
      { date: '2025-02-29' },
      { date: '2026-12-7' },
      { date: 20261207 },
      { date: '2026-12-02', coverage: { from: '2026-12-03', to: '2026-12-06' } }
    ]
    for (const item of cases) {
      const row: Record<string, unknown> = { model: 'm', total_tokens: 1 }
      if ('date' in item) row.date = item.date
      else row.date = '2026-12-02'
      const overrides: Record<string, unknown> = {
        daily_by_model: [row]
      }
      if (item.coverage) overrides.coverage = item.coverage
      else if ('date' in item && typeof item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date)) {
        overrides.coverage = { from: '2025-01-01', to: '2027-01-01' }
      }
      const result = importUsageJson(text(overrides), emptyDataset())
      expectFailure(result)
    }
  })

  test('rejects negative, fractional, string and unsafe token values', () => {
    for (const bad of [-1, 1.5, '10', null, 9007199254740992, Number.MAX_SAFE_INTEGER + 2]) {
      const result = parseUsageJson(
        text({
          daily_by_model: [{ date: '2026-11-30', model: 'm', total_tokens: bad }]
        })
      )
      assert.equal(result.ok, false)
      if (!result.ok) assert.equal(result.code, 'invalid_total_tokens')
    }
    const zero = expectParsed(
      parseUsageJson(
        text({
          coverage: { from: '2026-11-30', to: '2026-11-30' },
          daily_by_model: [{ date: '2026-11-30', model: 'm', total_tokens: 0 }]
        })
      )
    )
    assert.equal(zero.rows[0].totalTokens, 0)
  })

  test('rejects HTML markup in model names and accepts plain text names', () => {
    const bad = parseUsageJson(
      text({
        daily_by_model: [
          { date: '2026-11-30', model: '<img src=x onerror=alert(1)>', total_tokens: 10 }
        ]
      })
    )
    assert.equal(bad.ok, false)
    if (!bad.ok) assert.equal(bad.code, 'unsafe_model')

    const plain = expectParsed(
      parseUsageJson(
        text({
          daily_by_model: [
            { date: '2026-11-30', model: 'Model & "quoted"', total_tokens: 10 }
          ]
        })
      )
    )
    assert.equal(plain.rows[0].model, 'Model & "quoted"')
  })

  test('rejects oversized input, too many rows, bad timezone and bad coverage', () => {
    const tooLarge = parseUsageJson(text(), { maxBytes: 10 })
    assert.equal(tooLarge.ok, false)
    if (!tooLarge.ok) assert.equal(tooLarge.code, 'too_large')

    const tooMany = parseUsageJson(text(), { maxRows: 1 })
    assert.equal(tooMany.ok, false)
    if (!tooMany.ok) assert.equal(tooMany.code, 'too_many_rows')

    const rows = new Array(MAX_DAILY_ROWS + 1)
      .fill(null)
      .map((_, index) => ({
        date: '2026-11-30',
        model: `m${index}`,
        total_tokens: 1
      }))
    const overLimit = parseUsageJson(
      JSON.stringify({
        agent: 'claude-code',
        timezone: TZ,
        coverage: { from: '2026-11-30', to: '2026-11-30' },
        daily_by_model: rows
      })
    )
    assert.equal(overLimit.ok, false)
    if (!overLimit.ok) assert.equal(overLimit.code, 'too_many_rows')

    const zone = parseUsageJson(text({ timezone: 'Mars/Olympus' }))
    assert.equal(zone.ok, false)
    if (!zone.ok) assert.equal(zone.code, 'invalid_timezone')

    const reversed = parseUsageJson(
      text({ coverage: { from: '2026-12-06', to: '2026-11-30' } })
    )
    assert.equal(reversed.ok, false)
    if (!reversed.ok) assert.equal(reversed.code, 'invalid_coverage')

    const huge = 'x'.repeat(MAX_IMPORT_BYTES + 1)
    const hugeResult = parseUsageJson(huge)
    assert.equal(hugeResult.ok, false)
    if (!hugeResult.ok) assert.equal(hugeResult.code, 'too_large')
  })

  test('rejects malformed JSON and non-object roots', () => {
    for (const [body, code] of [
      ['{not json', 'invalid_json'],
      ['[]', 'invalid_root'],
      ['null', 'invalid_root']
    ] as const) {
      const result = parseUsageJson(body)
      assert.equal(result.ok, false)
      if (!result.ok) assert.equal(result.code, code)
    }
  })
})

describe('deduplication, replacement and conflicts', () => {
  const first = expectImported(importUsageJson(text(), emptyDataset()))

  test('importing the same file twice does not change totals', () => {
    const second = expectImported(importUsageJson(text(), first.dataset))
    assert.equal(second.status, 'duplicate')
    assert.equal(second.dataset.sources.length, 1)
    assert.equal(datasetTotalTokens(second.dataset), datasetTotalTokens(first.dataset))
    assert.equal(datasetTotalTokens(second.dataset), 150)
    assert.deepEqual(second.replacedSourceIds, [])
  })

  test('a newer export covering the old range replaces it instead of accumulating', () => {
    const replacement = expectImported(
      importUsageJson(
        text({
          coverage: { from: '2026-11-30', to: '2026-12-13' },
          daily_by_model: [
            { date: '2026-11-30', model: 'model-a', total_tokens: 500 },
            { date: '2026-12-08', model: 'model-c', total_tokens: 250 }
          ]
        }),
        first.dataset
      )
    )
    assert.equal(replacement.status, 'replaced')
    assert.deepEqual(replacement.replacedSourceIds, [first.source.sourceId])
    assert.equal(replacement.dataset.sources.length, 1)
    assert.equal(datasetTotalTokens(replacement.dataset), 750)
    assert.equal(sourceTotalTokens(replacement.dataset.sources[0]), 750)
    assert.ok(!JSON.stringify(replacement.dataset).includes('model-b'))
  })

  test('non-overlapping same-agent exports are merged', () => {
    const next = expectImported(
      importUsageJson(
        text({
          coverage: { from: '2026-12-07', to: '2026-12-13' },
          daily_by_model: [{ date: '2026-12-07', model: 'model-b', total_tokens: 40 }]
        }),
        first.dataset
      )
    )
    assert.equal(next.status, 'added')
    assert.equal(next.dataset.sources.length, 2)
    assert.equal(datasetTotalTokens(next.dataset), 190)
  })

  test('partial overlap, narrower overlap and timezone differences conflict and leave data unchanged', () => {
    const snapshot = JSON.stringify(first.dataset)
    const partial = importUsageJson(
      text({
        coverage: { from: '2026-12-03', to: '2026-12-10' },
        daily_by_model: [{ date: '2026-12-03', model: 'model-a', total_tokens: 1 }]
      }),
      first.dataset
    )
    expectFailure(partial, 'overlap_conflict')
    assert.equal(JSON.stringify(first.dataset), snapshot)

    const contained = importUsageJson(
      text({
        coverage: { from: '2026-12-01', to: '2026-12-03' },
        daily_by_model: [{ date: '2026-12-01', model: 'model-a', total_tokens: 1 }]
      }),
      first.dataset
    )
    expectFailure(contained, 'overlap_conflict')
    assert.equal(JSON.stringify(first.dataset), snapshot)

    const timezone = importUsageJson(
      JSON.stringify({
        agent: 'claude-code',
        timezone: 'UTC',
        coverage: { from: '2026-12-07', to: '2026-12-13' },
        daily_by_model: [{ date: '2026-12-07', model: 'model-a', total_tokens: 10 }]
      }),
      first.dataset
    )
    expectFailure(timezone, 'timezone_conflict')
    assert.equal(JSON.stringify(first.dataset), snapshot)
  })

  test('different agents may share dates and their totals add up', () => {
    const codex = expectParsed(
      parseUsageJson(
        JSON.stringify({
          timezone: TZ,
          coverage: { from: '2026-11-30', to: '2026-11-30' },
          daily_by_model: [
            { date: '2026-11-30', provider: 'openai', model: 'model-x', total_tokens: 30 }
          ]
        }),
        { agent: 'codex' }
      )
    )
    const next = expectImported(importSource(first.dataset, codex))
    assert.equal(next.status, 'added')
    assert.equal(next.dataset.sources.length, 2)
    assert.equal(datasetTotalTokens(next.dataset), 180)
    const points = toUsagePoints(next.dataset)
    assert.equal(points.length, 3)
    assert.ok(points.every((point) => point.sourceId.length > 0))
  })

  test('a new source covering several old sources replaces all of them atomically', () => {
    const second = expectImported(
      importUsageJson(
        text({
          coverage: { from: '2026-12-07', to: '2026-12-13' },
          daily_by_model: [{ date: '2026-12-07', model: 'model-b', total_tokens: 40 }]
        }),
        first.dataset
      )
    )
    const third = expectImported(
      importUsageJson(
        text({
          coverage: { from: '2026-11-30', to: '2026-12-20' },
          daily_by_model: [{ date: '2026-12-14', model: 'model-z', total_tokens: 90 }]
        }),
        second.dataset
      )
    )
    assert.equal(third.status, 'replaced')
    assert.equal(third.replacedSourceIds.length, 2)
    assert.equal(third.dataset.sources.length, 1)
    assert.equal(datasetTotalTokens(third.dataset), 90)
  })

  test('stored dataset validation accepts round-trips and rejects corruption', () => {
    const restored = validateDataset(JSON.parse(JSON.stringify(first.dataset)) as unknown)
    assert.ok(restored)
    if (!restored) return
    assert.deepEqual(restored, first.dataset)

    assert.equal(validateDataset(null), null)
    assert.equal(validateDataset({ formatVersion: 2, sources: [] }), null)
    assert.equal(validateDataset({ formatVersion: 1, sources: 'nope' }), null)
    const corrupt: GalaxyDataset = JSON.parse(JSON.stringify(first.dataset)) as GalaxyDataset
    corrupt.sources[0].rows[0].totalTokens = -5
    assert.equal(validateDataset(corrupt), null)
    corrupt.sources[0].rows[0].totalTokens = 100
    corrupt.sources[0].sourceId = 'src_forged'
    assert.equal(validateDataset(corrupt), null)
  })
})
