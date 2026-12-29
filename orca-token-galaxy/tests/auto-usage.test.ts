import { assert, describe, test } from 'orca/testing'
import {
  AUTO_INDEX_KEY,
  AUTO_SHARD_PREFIX,
  MAX_RECORD_TOKENS,
  MAX_SHARD_BYTES,
  buildAutoShards,
  emptyCounts,
  formatLocalDate,
  isFreshDate,
  isRecordToken,
  isValidStoredDate,
  isValidStoredToken,
  isValidTimezone,
  mergeAutoRows,
  mergeAutoWithManual,
  normalizeModelName,
  parseAutoIndex,
  parseEpochMs,
  parseIsoTimestamp,
  readAutoState,
  writeAutoState,
  createModelPool,
  type AutoCounts,
  type AutoIndex,
  type AutoRow
} from '../src/data/auto-usage'
import { seriesColor } from '../src/render/colors'
import {
  MemoryStorage,
  FIXED_NOW,
  TZ,
  clone,
  emptyResultCounts,
  makeTempDir,
  removeDir
} from './helpers'

function counts(): AutoCounts {
  return emptyCounts()
}

function sampleRows(): AutoRow[] {
  return [
    { date: '2026-12-28', source: 'claude-code', model: 'claude-sonnet-4-6', totalTokens: 100 },
    { date: '2026-12-29', source: 'codex', model: 'gpt-6.2-sol', totalTokens: 80 },
    { date: '2026-12-29', source: 'deepseek', model: 'deepseek-flash', totalTokens: 50 }
  ]
}

describe('date, timezone and token validation', () => {
  test('validates tokens as bounded non-negative safe integers', () => {
    assert.equal(isRecordToken(0), true)
    assert.equal(isRecordToken(MAX_RECORD_TOKENS), true)
    assert.equal(isRecordToken(MAX_RECORD_TOKENS + 1), false)
    assert.equal(isRecordToken(-1), false)
    assert.equal(isRecordToken(1.5), false)
    assert.equal(isRecordToken('5'), false)
    assert.equal(isRecordToken(Number.NaN), false)
    assert.equal(isRecordToken(Number.POSITIVE_INFINITY), false)
    assert.equal(isRecordToken(9007199254740993), false)
    assert.equal(isRecordToken(null), false)
    assert.equal(isRecordToken([]), false)
  })

  test('accepts only zoned ISO timestamps in range and valid epoch milliseconds', () => {
    assert.equal(parseIsoTimestamp('2026-12-29T01:02:03Z'), Date.parse('2026-12-29T01:02:03Z'))
    assert.equal(
      parseIsoTimestamp('2026-12-29T09:02:03+08:00'),
      Date.parse('2026-12-29T01:02:03Z')
    )
    assert.equal(parseIsoTimestamp('2026-12-29T01:02:03'), null)
    assert.equal(parseIsoTimestamp('2026-02-30T01:02:03Z'), null)
    assert.equal(parseIsoTimestamp('2099-01-01T00:00:00Z') !== null, true)
    assert.equal(isFreshDate('2099-01-01', FIXED_NOW, TZ), false)
    assert.equal(isFreshDate('1970-01-01', FIXED_NOW, TZ), false)
    assert.equal(isFreshDate('2020-01-01', FIXED_NOW, TZ), true)
    assert.equal(isFreshDate('2026-12-30', FIXED_NOW, TZ), true)
    assert.equal(isFreshDate('2026-12-31', FIXED_NOW, TZ), false)
    assert.equal(parseEpochMs(1e30), null)
    assert.equal(parseEpochMs(1.5), null)
    assert.equal(parseEpochMs(null), null)
    assert.equal(parseEpochMs(1766966400000), 1766966400000)
    assert.equal(isValidStoredDate('2019-12-31'), false)
    assert.equal(isValidStoredDate('2026-02-29'), false)
    assert.equal(isValidStoredDate('2024-02-29'), true)
    assert.equal(isValidStoredToken(-1), false)
  })

  test('formats the same instant in different time zones and validates zone names', () => {
    const instant = Date.parse('2026-12-29T23:30:00Z')
    assert.equal(formatLocalDate(instant, 'Asia/Singapore'), '2026-12-30')
    assert.equal(formatLocalDate(instant, 'America/Los_Angeles'), '2026-12-29')
    assert.equal(isValidTimezone('UTC'), true)
    assert.equal(isValidTimezone('Asia/Singapore'), true)
    assert.equal(isValidTimezone('Not/AZone'), false)
    assert.equal(isValidTimezone(''), false)
  })
})

describe('model names and colors', () => {
  test('accepts identifier names and folds paths, ARNs, markup and control characters to unknown', () => {
    assert.equal(normalizeModelName('gpt-6.2-sol', 'codex'), 'gpt-6.2-sol')
    assert.equal(normalizeModelName('constructor', 'claude-code'), 'constructor')
    assert.equal(normalizeModelName('__proto__', 'claude-code'), 'unknown')
    assert.equal(normalizeModelName('toString', 'claude-code'), 'toString')
    assert.equal(normalizeModelName('/tmp/secret-model.gguf', 'claude-code'), 'unknown')
    assert.equal(normalizeModelName('/tmp/secret-model.gguf', 'deepseek'), 'unknown')
    assert.equal(normalizeModelName('~/.ssh/model', 'deepseek'), 'unknown')
    assert.equal(normalizeModelName('C:\\models\\x', 'deepseek'), 'unknown')
    assert.equal(normalizeModelName('arn:aws:bedrock:us-east-1:1:model/x', 'deepseek'), 'unknown')
    assert.equal(normalizeModelName('org/name', 'deepseek'), 'name')
    assert.equal(normalizeModelName('org/a/b', 'deepseek'), 'unknown')
    assert.equal(normalizeModelName('a\nb', 'codex'), 'unknown')
    assert.equal(normalizeModelName('<img onerror=alert(1)>', 'claude-code'), 'unknown')
    assert.equal(normalizeModelName('a'.repeat(10_000), 'codex'), 'unknown')
    assert.equal(normalizeModelName('a'.repeat(100), 'codex'), 'a'.repeat(100))
    assert.equal(normalizeModelName('a'.repeat(101), 'codex'), 'unknown')
    assert.equal(normalizeModelName(null, 'codex'), 'unknown')
  })

  test('colors never throw for object prototype names', () => {
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      const color = seriesColor('model', name)
      assert.equal(color.length, 3)
      for (const channel of color) {
        assert.ok(channel >= 0 && channel <= 1)
      }
    }
    assert.equal(seriesColor('agent', 'constructor').length, 3)
  })

  test('caps distinct model names per source and folds the rest into unknown', () => {
    const pool = createModelPool(200)
    const accepted = new Set<string>()
    for (let index = 0; index < 10_000; index++) {
      accepted.add(pool.accept(`model-${index}`, 'codex'))
    }
    assert.ok(accepted.size <= 200)
    assert.equal(accepted.has('unknown'), true)
    assert.equal(accepted.has('model-0'), true)
    assert.equal(accepted.has('model-9999'), false)
  })
})

describe('storage sharding, corruption and atomic generations', () => {
  test('two years across twelve models round-trips in shards no larger than 200 KiB', async () => {
    const rows: AutoRow[] = []
    const models = Array.from({ length: 12 }, (_, index) => `model-${index}`)
    let day = Date.UTC(2025, 0, 1)
    const end = Date.UTC(2026, 11, 31)
    while (day <= end) {
      const date = new Date(day).toISOString().slice(0, 10)
      for (const model of models) {
        rows.push({ date, source: 'claude-code', model, totalTokens: 1234 })
      }
      day += 86400000
    }
    const built = buildAutoShards(rows)
    assert.equal(built.ok, true)
    if (!built.ok) return
    assert.ok(built.shards.length > 1)
    for (const shard of built.shards) {
      assert.ok(JSON.stringify(shard).length <= MAX_SHARD_BYTES)
    }
    const storage = new MemoryStorage()
    const written = await writeAutoState(storage, {
      rows,
      timezone: TZ,
      updatedAt: FIXED_NOW,
      counts: counts(),
      previous: null
    })
    assert.equal(written.ok, true)
    const read = await readAutoState(storage)
    assert.equal(read.ok, true)
    if (!read.ok || !read.state) return
    assert.equal(read.state.rows.length, rows.length)
    assert.equal(read.state.index.timezone, TZ)
    assert.equal(read.state.index.generation, 1)
    const serialized = JSON.stringify(read.state.rows)
    assert.ok(!serialized.includes('/Users/'))
    assert.ok(!serialized.includes('session'))
  })

  test('every injected write failure leaves the previous generation intact', async () => {
    const first = sampleRows()
    const second: AutoRow[] = [
      { date: '2026-12-27', source: 'claude-code', model: 'claude-opus-4-7', totalTokens: 999 },
      { date: '2026-12-29', source: 'codex', model: 'gpt-6.2-sol', totalTokens: 120 }
    ]
    const seedStorage = new MemoryStorage()
    const firstWrite = await writeAutoState(seedStorage, {
      rows: first,
      timezone: TZ,
      updatedAt: FIXED_NOW,
      counts: counts(),
      previous: null
    })
    assert.equal(firstWrite.ok, true)
    const snapshot = seedStorage.snapshot()
    const index = snapshot[AUTO_INDEX_KEY] as AutoIndex
    const secondShards = buildAutoShards(second)
    assert.equal(secondShards.ok, true)
    if (!secondShards.ok) return
    const writesNeeded = secondShards.shards.length + 1
    for (let failAt = 1; failAt <= writesNeeded; failAt++) {
      const storage = new MemoryStorage()
      for (const key of Object.keys(snapshot)) {
        storage.data.set(key, clone(snapshot[key]))
      }
      storage.failSetAt = failAt
      const result = await writeAutoState(storage, {
        rows: second,
        timezone: TZ,
        updatedAt: FIXED_NOW + 1,
        counts: counts(),
        previous: index
      })
      assert.equal(result.ok, false, `failure at set ${failAt}`)
      const read = await readAutoState(storage)
      assert.equal(read.ok, true)
      if (!read.ok || !read.state) continue
      assert.deepEqual(read.state.rows, first)
      assert.equal(read.state.index.generation, 1)
      const keys = [...storage.data.keys()].filter(
        (key) => key.startsWith(AUTO_SHARD_PREFIX) && !key.startsWith(`${AUTO_SHARD_PREFIX}.1.`)
      )
      assert.deepEqual(keys, [])
    }
  })

  test('unknown version or corrupt shard is reported and never overwritten by validation', async () => {
    const storage = new MemoryStorage()
    storage.data.set(AUTO_INDEX_KEY, { formatVersion: 99 })
    const read = await readAutoState(storage)
    assert.equal(read.ok, false)
    if (!read.ok) assert.equal(read.code, 'storage_invalid')
    assert.equal(parseAutoIndex({ formatVersion: 99 }), null)

    storage.data.set(AUTO_INDEX_KEY, {
      formatVersion: 1,
      generation: 1,
      shardCount: 1,
      timezone: TZ,
      updatedAt: FIXED_NOW,
      counts: counts()
    })
    storage.data.set(`${AUTO_SHARD_PREFIX}.1.0`, { formatVersion: 1, rows: [['bad']] })
    const corrupt = await readAutoState(storage)
    assert.equal(corrupt.ok, false)
  })

  test('merging auto history keeps the larger value and never drops old days', () => {
    const old: AutoRow[] = [
      { date: '2026-12-28', source: 'claude-code', model: 'claude-sonnet-4-6', totalTokens: 120 },
      { date: '2026-12-27', source: 'codex', model: 'gpt-6.2-sol', totalTokens: 50 }
    ]
    const fresh: AutoRow[] = [
      { date: '2026-12-28', source: 'claude-code', model: 'claude-sonnet-4-6', totalTokens: 80 },
      { date: '2026-12-29', source: 'deepseek', model: 'deepseek-flash', totalTokens: 30 }
    ]
    const merged = mergeAutoRows(old, fresh)
    const byKey = new Map(merged.map((row) => [`${row.date}|${row.source}|${row.model}`, row.totalTokens]))
    assert.equal(byKey.get('2026-12-28|claude-code|claude-sonnet-4-6'), 120)
    assert.equal(byKey.get('2026-12-27|codex|gpt-6.2-sol'), 50)
    assert.equal(byKey.get('2026-12-29|deepseek|deepseek-flash'), 30)
  })

  test('more than 20,000 aggregated rows for one source is rejected', () => {
    const rows: AutoRow[] = []
    const start = Date.UTC(2020, 0, 1)
    for (let index = 0; index < 20_001; index++) {
      rows.push({
        date: new Date(start + index * 86400000).toISOString().slice(0, 10),
        source: 'codex',
        model: 'gpt-6.2-sol',
        totalTokens: 1
      })
    }
    const built = buildAutoShards(rows)
    assert.equal(built.ok, false)
  })
})

describe('manual and automatic merge rule', () => {
  const autoRows: AutoRow[] = [
    { date: '2026-12-28', source: 'claude-code', model: 'claude-sonnet-4-6', totalTokens: 120 },
    { date: '2026-12-29', source: 'claude-code', model: 'claude-sonnet-4-6', totalTokens: 80 }
  ]
  const manual = [
    {
      agent: 'claude-code',
      rows: [{ date: '2026-12-28', model: 'claude-opus-4-7', totalTokens: 100 }]
    }
  ]

  test('manual 100 and auto 120 on the same day shows 120, never 220', () => {
    const merged = mergeAutoWithManual(autoRows, manual)
    const day = merged.filter((row) => row.date === '2026-12-28')
    assert.deepEqual(day, [
      {
        date: '2026-12-28',
        source: 'claude-code',
        model: 'claude-sonnet-4-6',
        totalTokens: 120
      }
    ])
    assert.equal(
      merged.reduce((sum, row) => sum + row.totalTokens, 0),
      200
    )
  })

  test('a larger manual day wins as a whole and a smaller auto day stays', () => {
    const largerManual = [
      {
        agent: 'claude-code',
        rows: [
          { date: '2026-12-28', model: 'claude-opus-4-7', totalTokens: 70 },
          { date: '2026-12-28', model: 'claude-haiku-4-5', totalTokens: 80 }
        ]
      }
    ]
    const merged = mergeAutoWithManual(autoRows, largerManual)
    const day = merged.filter((row) => row.date === '2026-12-28')
    assert.equal(day.length, 2)
    assert.equal(day.reduce((sum, row) => sum + row.totalTokens, 0), 150)
    assert.ok(day.every((row) => row.model !== 'claude-sonnet-4-6'))
  })

  test('auto-only content is kept independently of manual data', () => {
    const merged = mergeAutoWithManual(autoRows, [])
    assert.equal(merged.length, 2)
    assert.equal(merged.reduce((sum, row) => sum + row.totalTokens, 0), 200)
  })
})

describe('pure helpers sanity', () => {
  test('empty counts has every fixed counter at zero', () => {
    const value = emptyResultCounts()
    assert.equal(value.filesRead, 0)
    assert.equal(value.sourcesAborted, 0)
  })

  test('a temporary directory helper cleans up', () => {
    const dir = makeTempDir('tg-helper-')
    removeDir(dir)
  })
})
