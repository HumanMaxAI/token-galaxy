import { assert, describe, test } from 'orca/testing'
import {
  readAutoState,
  emptyCounts,
  type AutoRow
} from '../src/data/auto-usage'
import { mergeManualAndAuto } from '../src/panel/local-usage'
import {
  MemoryStorage,
  claudeAssistant,
  codexLines,
  deepseekLine,
  jsonLines,
  makeBackend,
  makeTempDir,
  removeDir,
  totalRows,
  writeTextFile,
  FIXED_NOW
} from './helpers'
import { emptyDataset } from '../src/data/import'

function deepseekFile(home: string, dir: string, timeMs: number, tokens: number): void {
  writeTextFile(
    home,
    `.dsh/sessions/ws/${dir}/session.jsonl`,
    jsonLines([
      deepseekLine({
        time: timeMs,
        model: 'deepseek/deepseek-flash',
        inputTokens: tokens - 30,
        cacheReadTokens: 20,
        cacheWriteTokens: 0,
        outputTokens: 10,
        totalTokens: tokens
      })
    ])
  )
}

describe('short time limit keeps completed sources and resumes incrementally', () => {
  test('short timeout saves Claude/Codex, marks DeepSeek unreadable, and repeated refreshes finish with the correct total', async () => {
    const home = makeTempDir()
    try {
      writeTextFile(
        home,
        '.claude/projects/proj/11111111-1111-1111-1111-111111111111.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'claude-short',
            timestamp: '2026-12-29T01:00:00Z',
            input: 100,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-short.jsonl',
        codexLines({
          id: 'codex-short',
          model: 'gpt-6.2-sol',
          events: [
            {
              timestamp: '2026-12-29T01:00:00Z',
              total: { input_tokens: 80, output_tokens: 0, total_tokens: 80 },
              last: { input_tokens: 80, output_tokens: 0, total_tokens: 80 }
            }
          ]
        })
      )
      const deepTimes = [
        Date.parse('2026-12-29T02:00:00Z'),
        Date.parse('2026-12-29T03:00:00Z'),
        Date.parse('2026-12-29T04:00:00Z'),
        Date.parse('2026-12-29T05:00:00Z')
      ]
      const deepTotals = [40, 50, 60, 70]
      for (let index = 0; index < 4; index += 1) {
        deepseekFile(home, `s${index}`, deepTimes[index], deepTotals[index])
      }

      let clock = FIXED_NOW
      let step = 0
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage, {
        now: () => clock,
        limits: { maxRefreshMs: 20 },
        hooks: { beforeOpen: () => { clock += step } }
      })

      // Refresh 1: Claude open (+10), Codex open (+20, still within limit),
      // DeepSeek first file open (+30, over limit) -> Claude/Codex saved.
      clock = FIXED_NOW
      step = 10
      const first = await backend.handleRefresh({}, null)
      assert.equal(first.status, 'partial')
      assert.equal(first.sources?.['claude-code'], 'ok')
      assert.equal(first.sources?.codex, 'ok')
      assert.equal(first.sources?.deepseek, 'unreadable')
      assert.ok(first.counts.filesRead >= 2)
      assert.equal(first.counts.sourcesAborted, 1)
      let rows = await readAutoState(storage)
      assert.equal(rows.ok, true)
      let storedRows = rows.ok && rows.state ? rows.state.rows : []
      assert.equal(
        totalRows(storedRows.filter((row) => row.source === 'claude-code')),
        100
      )
      assert.equal(totalRows(storedRows.filter((row) => row.source === 'codex')), 80)
      assert.equal(totalRows(storedRows.filter((row) => row.source === 'deepseek')), 0)

      // Panel chart data exists from the two finished sources while the card
      // shows Partial and names DeepSeek as unreadable.
      const partialMerged = mergeManualAndAuto(
        rows.ok ? rows.state : null,
        emptyDataset()
      )
      assert.equal(
        partialMerged.dataset.sources.reduce(
          (sum, source) =>
            sum + source.rows.reduce((sourceSum, row) => sourceSum + row.totalTokens, 0),
          0
        ),
        180
      )

      // Refresh 2: cached Claude/Codex files are reused; two DeepSeek files read.
      clock = FIXED_NOW
      step = 10
      const second = await backend.handleRefresh({}, null)
      assert.equal(second.status, 'partial')
      assert.equal(second.sources?.deepseek, 'unreadable')
      assert.ok(second.counts.filesCached >= 2)
      assert.ok(second.counts.filesRead >= 2)
      rows = await readAutoState(storage)
      storedRows = rows.ok && rows.state ? rows.state.rows : []
      assert.equal(totalRows(storedRows.filter((row) => row.source === 'deepseek')), 0)
      assert.equal(
        totalRows(storedRows.filter((row) => row.source === 'claude-code')),
        100
      )

      // Refresh 3: remaining DeepSeek files finish; totals are complete.
      clock = FIXED_NOW
      step = 10
      const third = await backend.handleRefresh({}, null)
      assert.equal(third.status, 'ok')
      assert.equal(third.sources?.['claude-code'], 'ok')
      assert.equal(third.sources?.codex, 'ok')
      assert.equal(third.sources?.deepseek, 'ok')
      assert.ok(third.counts.filesCached >= 4)
      rows = await readAutoState(storage)
      storedRows = rows.ok && rows.state ? rows.state.rows : []
      assert.equal(
        totalRows(storedRows.filter((row) => row.source === 'deepseek')),
        40 + 50 + 60 + 70
      )
      assert.equal(totalRows(storedRows), 100 + 80 + 220)
    } finally {
      removeDir(home)
    }
  })

  test('an unfinished source keeps its previously saved rows while finished sources update', async () => {
    const home = makeTempDir()
    try {
      writeTextFile(
        home,
        '.claude/projects/proj/11111111-1111-1111-1111-111111111111.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'claude-base',
            timestamp: '2026-12-29T01:00:00Z',
            input: 100,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-base.jsonl',
        codexLines({
          id: 'codex-base',
          model: 'gpt-6.2-sol',
          events: [
            {
              timestamp: '2026-12-29T01:00:00Z',
              total: { input_tokens: 80, output_tokens: 0, total_tokens: 80 },
              last: { input_tokens: 80, output_tokens: 0, total_tokens: 80 }
            }
          ]
        })
      )
      deepseekFile(home, 'saved', Date.parse('2026-12-29T02:00:00Z'), 50)

      let clock = FIXED_NOW
      let step = 0
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage, {
        now: () => clock,
        limits: { maxRefreshMs: 200 },
        hooks: { beforeOpen: () => { clock += step } }
      })
      const initial = await backend.handleRefresh({}, null)
      assert.equal(initial.status, 'ok')
      let rows = await readAutoState(storage)
      let storedRows = rows.ok && rows.state ? rows.state.rows : []
      assert.equal(totalRows(storedRows.filter((row) => row.source === 'deepseek')), 50)

      // New Claude file and two new DeepSeek files. Tight budget: new Claude
      // (100) and DeepSeek new-1 (200) finish, DeepSeek new-2 (300) aborts.
      writeTextFile(
        home,
        '.claude/projects/proj/22222222-2222-2222-2222-222222222222.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'claude-new',
            timestamp: '2026-12-29T03:00:00Z',
            input: 40,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      deepseekFile(home, 'new1', Date.parse('2026-12-29T04:00:00Z'), 60)
      deepseekFile(home, 'new2', Date.parse('2026-12-29T05:00:00Z'), 70)

      clock = FIXED_NOW
      step = 100
      const tight = await backend.handleRefresh({}, null)
      assert.equal(tight.status, 'partial')
      assert.equal(tight.sources?.['claude-code'], 'ok')
      assert.equal(tight.sources?.codex, 'ok')
      assert.equal(tight.sources?.deepseek, 'unreadable')
      rows = await readAutoState(storage)
      storedRows = rows.ok && rows.state ? rows.state.rows : []
      assert.equal(totalRows(storedRows.filter((row) => row.source === 'claude-code')), 140)
      assert.equal(totalRows(storedRows.filter((row) => row.source === 'codex')), 80)
      // Earlier saved DeepSeek 50 is retained; new partial DeepSeek data was
      // not merged as a successful source.
      assert.equal(totalRows(storedRows.filter((row) => row.source === 'deepseek')), 50)
      const merged = mergeManualAndAuto(rows.ok ? rows.state : null, emptyDataset())
      assert.equal(totalRows(storedRows), 270)
      assert.ok(merged.dataset.sources.some((source) => source.agent === 'deepseek'))

      // Next refresh finishes the remaining DeepSeek file from cache + new file.
      clock = FIXED_NOW
      step = 100
      const finished = await backend.handleRefresh({}, null)
      assert.equal(finished.status, 'ok')
      assert.equal(finished.sources?.deepseek, 'ok')
      rows = await readAutoState(storage)
      storedRows = rows.ok && rows.state ? rows.state.rows : []
      assert.equal(totalRows(storedRows.filter((row) => row.source === 'deepseek')), 180)
      assert.equal(totalRows(storedRows), 140 + 80 + 180)
    } finally {
      removeDir(home)
    }
  })

  test('explicit cancellation after earlier sources finished still leaves storage byte-for-byte unchanged', async () => {
    const home = makeTempDir()
    try {
      writeTextFile(
        home,
        '.claude/projects/proj/11111111-1111-1111-1111-111111111111.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'cancel-claude',
            timestamp: '2026-12-29T01:00:00Z',
            input: 100,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-cancel.jsonl',
        codexLines({
          id: 'cancel-codex',
          model: 'gpt-6.2-sol',
          events: [
            {
              timestamp: '2026-12-29T01:00:00Z',
              total: { input_tokens: 80, output_tokens: 0, total_tokens: 80 },
              last: { input_tokens: 80, output_tokens: 0, total_tokens: 80 }
            }
          ]
        })
      )
      deepseekFile(home, 'cancel', Date.parse('2026-12-29T02:00:00Z'), 50)
      const storage = new MemoryStorage()
      const first = makeBackend(home, storage)
      assert.equal((await first.backend.handleRefresh({}, null)).status, 'ok')
      const baseline = storage.serialized()

      // New Claude data would change storage if the cancelled refresh wrote
      // completed sources; the abort arrives during DeepSeek.
      writeTextFile(
        home,
        '.claude/projects/proj/22222222-2222-2222-2222-222222222222.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'cancel-claude-new',
            timestamp: '2026-12-29T03:00:00Z',
            input: 40,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      const controller = new AbortController()
      const second = makeBackend(home, storage, {
        hooks: {
          beforeOpen: (filePath) => {
            if (filePath.includes(`${home}/.dsh/`)) controller.abort()
          }
        }
      })
      const cancelled = await second.backend.handleRefresh({}, controller.signal)
      assert.equal(cancelled.status, 'cancelled')
      assert.equal(storage.serialized(), baseline)
    } finally {
      removeDir(home)
    }
  })
})
