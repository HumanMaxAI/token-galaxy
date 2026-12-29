import { assert, describe, test } from 'orca/testing'
import { fileURLToPath } from 'node:url'
import { mergeAutoRows, readAutoState, type AutoRow } from '../src/data/auto-usage'
import { computeInsightsReport } from '../src/data/insights'
import { toUsagePoints } from '../src/data/import'
import {
  buildAutoInsightsExtras,
  buildDisplayInsights
} from '../src/panel/local-insights'
import { mergeManualAndAuto } from '../src/panel/local-usage'
import {
  MemoryStorage,
  claudeAssistant,
  codexLines,
  deepseekLine,
  jsonLines,
  makeBackend,
  makeTempDir,
  pythonCollectInsights,
  removeDir,
  writeTextFile,
  TZ
} from './helpers'

describe('automatic summary fields and Insights extras match Python', () => {
  test('input/cache/output/calls/active hours match Python summaries, hours grid, tools and cache share', async () => {
    const home = makeTempDir()
    try {
      writeTextFile(
        home,
        '.claude/projects/proj/11111111-1111-1111-1111-111111111111.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'auto-msg-1',
            timestamp: '2026-12-29T01:00:00Z',
            model: 'claude-sonnet-4-6',
            input: 100,
            cacheRead: 10,
            cacheWrite: 5,
            output: 20
          }),
          claudeAssistant({
            id: 'auto-msg-2',
            timestamp: '2026-12-28T16:30:00Z',
            model: 'claude-opus-4-7',
            input: 50,
            cacheRead: 0,
            cacheWrite: 0,
            output: 10
          })
        ])
      )
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-parent.jsonl',
        codexLines({
          id: 'auto-parent',
          model: 'gpt-6.2-sol',
          events: [
            {
              timestamp: '2026-12-29T01:00:00Z',
              total: {
                input_tokens: 100,
                cached_input_tokens: 40,
                output_tokens: 20,
                reasoning_output_tokens: 5,
                total_tokens: 120
              },
              last: {
                input_tokens: 100,
                cached_input_tokens: 40,
                output_tokens: 20,
                reasoning_output_tokens: 5,
                total_tokens: 120
              }
            },
            {
              timestamp: '2026-12-29T04:00:00Z',
              total: {
                input_tokens: 150,
                cached_input_tokens: 60,
                output_tokens: 30,
                reasoning_output_tokens: 8,
                total_tokens: 180
              },
              last: {
                input_tokens: 50,
                cached_input_tokens: 20,
                output_tokens: 10,
                reasoning_output_tokens: 3,
                total_tokens: 60
              }
            }
          ]
        })
      )
      const deepLines = jsonLines([
        deepseekLine({
          time: Date.parse('2026-12-29T03:00:00Z'),
          model: 'deepseek/flash',
          inputTokens: 100,
          cacheReadTokens: 20,
          cacheWriteTokens: 5,
          outputTokens: 30,
          totalTokens: 155
        }),
        deepseekLine({
          time: Date.parse('2026-12-28T05:00:00Z'),
          model: 'org/deepseek-v4-pro',
          inputTokens: 20,
          cacheReadTokens: 5,
          cacheWriteTokens: 0,
          outputTokens: 20,
          totalTokens: 45
        })
      ])
      writeTextFile(home, '.dsh/sessions/ws/sess/session.jsonl', deepLines)
      writeTextFile(home, '.dsh/sessions/ws/backup/session.v1.jsonl', deepLines)

      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'ok')
      const read = await readAutoState(storage)
      assert.equal(read.ok, true)
      const rows = read.ok && read.state ? read.state.rows : []
      assert.ok(rows.length > 0)
      assert.ok(rows.every((row) => row.inputTokens !== undefined && row.calls !== undefined))

      const extras = buildAutoInsightsExtras(rows, [])
      const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
      const reference = pythonCollectInsights(repoRoot, home, TZ)
      assert.deepEqual(extras.hours, reference.hours)
      assert.deepEqual(extras.tools, reference.tools)

      for (const source of ['claude-code', 'codex', 'deepseek'] as const) {
        const sourceRows = rows.filter((row) => row.source === source)
        const expected = reference.sources[source]
        assert.equal(
          sourceRows.reduce((sum, row) => sum + row.totalTokens, 0),
          expected.total_tokens,
          `${source} total_tokens`
        )
        assert.equal(
          sourceRows.reduce((sum, row) => sum + (row.inputTokens ?? 0), 0),
          expected.input_tokens,
          `${source} input_tokens`
        )
        assert.equal(
          sourceRows.reduce((sum, row) => sum + (row.cachedInputTokens ?? 0), 0),
          expected.cached_input_tokens,
          `${source} cached_input_tokens`
        )
        assert.equal(
          sourceRows.reduce((sum, row) => sum + (row.outputTokens ?? 0), 0),
          expected.output_tokens,
          `${source} output_tokens`
        )
        assert.equal(
          sourceRows.reduce((sum, row) => sum + (row.calls ?? 0), 0),
          expected.usage_events,
          `${source} usage_events`
        )
      }

      const displayInsights = buildDisplayInsights(null, rows, [])
      assert.ok(displayInsights !== null)
      assert.ok(!displayInsights.includes('spend'))
      const dataset = mergeManualAndAuto(read.ok ? read.state : null, {
        formatVersion: 1,
        sources: []
      }).dataset
      const report = computeInsightsReport(
        toUsagePoints(dataset),
        displayInsights,
        dataset.sources
      )
      assert.ok(report.totals && report.totals.cacheShare !== null)
      const totalInput = (reference.tools ?? []).reduce((sum, tool) => sum + tool.input, 0)
      const totalCached = (reference.tools ?? []).reduce((sum, tool) => sum + tool.cached, 0)
      assert.ok(Math.abs((report.totals?.cacheShare ?? -1) - totalCached / totalInput) < 1e-12)
      assert.deepEqual(report.rhythm?.hours, reference.hours)
      assert.deepEqual(report.tools, reference.tools)
      assert.equal(report.bill, null)
      assert.equal(report.totals?.billUsd, null)
    } finally {
      removeDir(home)
    }
  })
})

describe('automatic and manual Insights merge without double counting', () => {
  test('same source/day keeps the larger side and extended summary rows never add', () => {
    const manualDataset = {
      formatVersion: 1 as const,
      sources: [
        {
          sourceId: 'src_manual',
          agent: 'claude-code',
          timezone: 'UTC',
          coverage: { from: '2026-12-29', to: '2026-12-29' },
          rows: [
            { date: '2026-12-29', model: 'claude-opus-4-7', totalTokens: 150 }
          ]
        }
      ]
    }
    const autoRows: AutoRow[] = [
      {
        date: '2026-12-29',
        source: 'claude-code',
        model: 'claude-sonnet-4-6',
        totalTokens: 100,
        inputTokens: 80,
        cachedInputTokens: 40,
        outputTokens: 20,
        calls: 2,
        hourMask: 1 << 9
      },
      {
        date: '2026-12-28',
        source: 'claude-code',
        model: 'claude-sonnet-4-6',
        totalTokens: 60,
        inputTokens: 50,
        cachedInputTokens: 20,
        outputTokens: 10,
        calls: 1,
        hourMask: 1 << 10
      },
      {
        date: '2026-12-29',
        source: 'codex',
        model: 'gpt-6.2-sol',
        totalTokens: 70,
        inputTokens: 60,
        cachedInputTokens: 30,
        outputTokens: 10,
        calls: 1,
        hourMask: 1 << 9
      }
    ]
    const merged = mergeManualAndAuto(
      {
        index: {
          formatVersion: 1,
          generation: 1,
          shardCount: 1,
          timezone: 'UTC',
          updatedAt: 0,
          counts: {
            rootsFound: 3,
            rootsMissing: 0,
            rootsSkipped: 0,
            filesFound: 3,
            filesRead: 3,
            filesCached: 0,
            filesSkipped: 0,
            filesUnreadable: 0,
            filesOversized: 0,
            linesSkipped: 0,
            recordsSkipped: 0,
            duplicates: 0,
            modelsUnknown: 0,
            sourcesAborted: 0
          }
        },
        rows: autoRows
      },
      manualDataset
    )
    assert.equal(
      merged.dataset.sources.reduce(
        (sum, source) =>
          sum + source.rows.reduce((sourceSum, row) => sourceSum + row.totalTokens, 0),
        0
      ),
      150 + 60 + 70
    )

    const manualInsights = JSON.stringify({
      hours: Array.from({ length: 7 }, (_, weekday) =>
        Array.from({ length: 24 }, (_, hour) =>
          weekday === 1 && hour === 9 ? 2 : 0
        )
      ),
      tools: [
        { agent: 'Claude Code', input: 300, cached: 100, output: 50, calls: 5 }
      ],
      spend: [{ month: '2026-12', usd: 9.5, tokens: 150 }]
    })
    const display = buildDisplayInsights(manualInsights, autoRows, manualDataset.sources)
    assert.ok(display !== null)
    const parsed = JSON.parse(display) as {
      hours: number[][]
      tools: Array<{ agent: string; input: number; cached: number; output: number; calls: number }>
      spend: Array<{ month: string; usd: number; tokens: number }>
    }
    // Auto's 2026-12-29 Claude day lost to manual 150, so it contributes no
    // hours; Codex's 2026-12-29 hour 9 union stays 1 (max with manual, no sum).
    assert.equal(parsed.hours[1][9], 2)
    assert.equal(parsed.hours[1][10], 0)
    assert.equal(parsed.hours[0][10], 1)
    // Same Claude Code tool appears in both: keep the larger row (300), not 380.
    const claudeTool = parsed.tools.find((tool) => tool.agent === 'Claude Code')
    assert.equal(claudeTool?.input, 300)
    assert.equal(claudeTool?.calls, 5)
    const codexTool = parsed.tools.find((tool) => tool.agent === 'Codex')
    assert.equal(codexTool?.input, 60)
    assert.equal(codexTool?.calls, 1)
    // Spend remains only from the manual Insights snapshot.
    assert.deepEqual(parsed.spend, [{ month: '2026-12', usd: 9.5, tokens: 150 }])
  })

  test('manual history merge takes the winning row fields and never adds extended metrics', () => {
    const previous: AutoRow[] = [
      {
        date: '2026-12-29',
        source: 'claude-code',
        model: 'claude-sonnet-4-6',
        totalTokens: 100,
        inputTokens: 80,
        cachedInputTokens: 40,
        outputTokens: 20,
        calls: 2,
        hourMask: 1 << 9
      }
    ]
    const higher: AutoRow[] = [
      {
        date: '2026-12-29',
        source: 'claude-code',
        model: 'claude-sonnet-4-6',
        totalTokens: 120,
        inputTokens: 90,
        cachedInputTokens: 45,
        outputTokens: 25,
        calls: 3,
        hourMask: (1 << 9) | (1 << 10)
      }
    ]
    const mergedHigher = mergeAutoRows(previous, higher)
    assert.equal(mergedHigher[0].totalTokens, 120)
    assert.equal(mergedHigher[0].inputTokens, 90)
    assert.equal(mergedHigher[0].cachedInputTokens, 45)
    assert.equal(mergedHigher[0].outputTokens, 25)
    assert.equal(mergedHigher[0].calls, 3)
    assert.equal(mergedHigher[0].hourMask, (1 << 9) | (1 << 10))

    const lower: AutoRow[] = [
      {
        date: '2026-12-29',
        source: 'claude-code',
        model: 'claude-sonnet-4-6',
        totalTokens: 80,
        inputTokens: 60,
        cachedInputTokens: 20,
        outputTokens: 15,
        calls: 5,
        hourMask: 1 << 11
      }
    ]
    const mergedLower = mergeAutoRows(previous, lower)
    assert.equal(mergedLower[0].totalTokens, 100)
    assert.equal(mergedLower[0].inputTokens, 80)
    assert.equal(mergedLower[0].calls, 2)
    assert.equal(mergedLower[0].hourMask, 1 << 9)
  })
})
