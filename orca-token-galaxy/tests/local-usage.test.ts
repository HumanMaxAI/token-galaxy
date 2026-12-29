import { assert, describe, test } from 'orca/testing'
import { chmodSync } from 'node:fs'
import {
  AUTO_INDEX_KEY,
  AUTO_SHARD_PREFIX,
  autoShardKey,
  emptyCounts,
  writeAutoState,
  type AutoIndex,
  type AutoRow,
  type AutoStoredState
} from '../src/data/auto-usage'
import {
  datasetTotalTokens,
  emptyDataset,
  importUsageJson,
  type GalaxyDataset
} from '../src/data/import'
import {
  INSIGHTS_SECTION_ORDER
} from '../src/export/insights-image'
import { buildGalaxyExportSpec } from '../src/export/galaxy-image'
import { aggregateUsage, type AggregateResult } from '../src/data/aggregate'
import { toUsagePoints } from '../src/data/import'
import {
  DATASET_STORAGE_KEY,
  INSIGHTS_STORAGE_KEY,
  clearPanelData,
  importPanelText,
  initialModel,
  loadPanelModel,
  manualDatasetOf,
  modelAfterUnconfirmedClear,
  type PanelModel
} from '../src/panel/controller'
import {
  LOCAL_MANUAL_NOTE_TEXT,
  LOCAL_READ_DESCRIPTION,
  LOCAL_REQUEST_TIMEOUT_MS,
  buildLocalCardView,
  createLocalUsageService,
  formatUpdatedLabel,
  initialLocalLoadingSnapshot,
  localUsageAfterClear,
  manualAgentsForDataset,
  mergeManualAndAuto,
  parseRefreshResult,
  readLocalAutoState,
  snapshotAfterStorageRead,
  type LocalUsageSnapshot
} from '../src/panel/local-usage'
import {
  FIXED_NOW,
  MemoryStorage,
  clone,
  claudeAssistant,
  jsonLines,
  makeBackend,
  makeTempDir,
  removeDir,
  removeFile,
  writeTextFile
} from './helpers'

const TZ = 'UTC'

function makeAutoState(rows: AutoRow[], updatedAt = FIXED_NOW): AutoStoredState {
  return {
    index: {
      formatVersion: 1,
      generation: 1,
      shardCount: rows.length > 0 ? 1 : 0,
      timezone: TZ,
      updatedAt,
      counts: emptyCounts()
    },
    rows
  }
}

function manualDataset(agent: string, rows: Array<{ date: string; model: string; totalTokens: number }>): GalaxyDataset {
  const dates = rows.map((row) => row.date).sort()
  const result = importUsageJson(
    JSON.stringify({
      agent,
      timezone: TZ,
      coverage: { from: dates[0], to: dates[dates.length - 1] },
      summary: { total_tokens: rows.reduce((sum, row) => sum + row.totalTokens, 0) },
      daily_by_model: rows.map((row) => ({
        date: row.date,
        model: row.model,
        total_tokens: row.totalTokens
      }))
    }),
    emptyDataset()
  )
  if (!result.ok) assert.fail(result.message)
  return result.dataset
}

function okSnapshot(overrides: Partial<LocalUsageSnapshot> = {}): LocalUsageSnapshot {
  return {
    reading: false,
    status: 'ok',
    sources: {
      'claude-code': 'ok',
      codex: 'ok',
      deepseek: 'ok'
    },
    counts: emptyCounts(),
    durationMs: 1800,
    autoStateError: null,
    ...overrides
  }
}

describe('Local usage card view states', () => {
  test('first read is a full loading card with pending sources and frozen refresh', () => {
    const view = buildLocalCardView({
      snapshot: initialLocalLoadingSnapshot(),
      autoState: null,
      manualAgents: [],
      expanded: false,
      nowMs: FIXED_NOW
    })
    assert.equal(view.state, 'loading')
    assert.equal(view.pillKind, 'reading')
    assert.equal(view.pillText, 'Reading…')
    assert.equal(
      view.description,
      'Checking this computer for Claude Code, Codex and DeepSeek Harness usage records. Read only; checks only when the panel opens or you refresh.'
    )
    assert.deepEqual(view.sources.map((source) => source.label), [
      'Claude Code',
      'Codex',
      'DeepSeek Harness'
    ])
    assert.ok(view.sources.every((source) => source.pending))
    assert.equal(view.refreshDisabled, true)
    assert.equal(view.refreshLabel, 'Reading…')
    assert.equal(view.note, null)
    assert.equal(view.footerLeft, 'First read started just now')
    assert.equal(view.footerRight, 'Read only · stays on this computer')
  })

  test('normal state is one compact line that expands to description and sources', () => {
    const auto = makeAutoState(
      [{ date: '2026-12-29', source: 'claude-code', model: 'claude-sonnet-4-6', totalTokens: 120 }],
      Date.parse('2026-12-29T14:32:00Z')
    )
    const now = Date.parse('2026-12-29T15:00:00Z')
    const collapsed = buildLocalCardView({
      snapshot: okSnapshot(),
      autoState: auto,
      manualAgents: [],
      expanded: false,
      nowMs: now
    })
    assert.equal(collapsed.state, 'normal')
    assert.equal(collapsed.expanded, false)
    assert.equal(collapsed.summaryText, 'Updated 14:32')
    assert.equal(collapsed.refreshLabel, 'Refresh')
    assert.equal(collapsed.refreshDisabled, false)
    assert.equal(collapsed.note, null)
    assert.equal(collapsed.sources.length, 3)
    assert.ok(collapsed.sources.every((source) => !source.manual && !source.failed))

    const expanded = buildLocalCardView({
      snapshot: okSnapshot(),
      autoState: auto,
      manualAgents: [],
      expanded: true,
      nowMs: now
    })
    assert.equal(expanded.expanded, true)
    assert.equal(expanded.description, LOCAL_READ_DESCRIPTION)
    assert.equal(
      expanded.footerLeft,
      'Last updated Today at 14:32 · 1.8 s'
    )
    assert.equal(expanded.footerRight, 'Read only · stays on this computer')
  })

  test('normal state with manual import keeps the same one line and moves Auto/Manual and merge copy into details', () => {
    const auto = makeAutoState(
      [{ date: '2026-12-29', source: 'claude-code', model: 'claude-sonnet-4-6', totalTokens: 120 }],
      Date.parse('2026-12-29T14:32:00Z')
    )
    const view = buildLocalCardView({
      snapshot: okSnapshot(),
      autoState: auto,
      manualAgents: ['claude-code'],
      expanded: true,
      nowMs: Date.parse('2026-12-29T15:00:00Z')
    })
    assert.equal(view.state, 'normal')
    assert.equal(view.summaryText, 'Updated 14:32')
    const claude = view.sources.find((source) => source.id === 'claude-code')
    assert.equal(claude?.auto, true)
    assert.equal(claude?.manual, true)
    assert.equal(view.note?.kind, 'info')
    assert.equal(view.note?.title, 'Manual import included.')
    assert.equal(view.note?.text, LOCAL_MANUAL_NOTE_TEXT)
  })

  test('no records uses the full card without repeating the sentence', () => {
    const view = buildLocalCardView({
      snapshot: okSnapshot({ status: 'no_records', sources: null, durationMs: 400 }),
      autoState: makeAutoState([], Date.parse('2026-12-29T14:32:00Z')),
      manualAgents: [],
      expanded: false,
      nowMs: Date.parse('2026-12-29T15:00:00Z')
    })
    assert.equal(view.state, 'no_records')
    assert.equal(view.pillKind, 'neutral')
    assert.equal(view.pillText, 'No records')
    assert.equal(
      view.description,
      'No Claude Code, Codex or DeepSeek Harness usage records were found on this computer.'
    )
    assert.equal(view.note, null)
    assert.equal(view.footerLeft, 'Last checked Today at 14:32 · 0.4 s')
    assert.equal(view.refreshLabel, 'Refresh')
  })

  test('partial failure names the failed source, keeps saved data and shows Partial', () => {
    const auto = makeAutoState(
      [
        { date: '2026-12-29', source: 'claude-code', model: 'claude-sonnet-4-6', totalTokens: 120 },
        { date: '2026-12-29', source: 'codex', model: 'gpt-6.2-sol', totalTokens: 80 },
        { date: '2026-12-29', source: 'deepseek', model: 'deepseek-flash', totalTokens: 50 }
      ],
      Date.parse('2026-12-29T14:32:00Z')
    )
    const view = buildLocalCardView({
      snapshot: okSnapshot({
        status: 'partial',
        sources: {
          'claude-code': 'ok',
          codex: 'ok',
          deepseek: 'unreadable'
        }
      }),
      autoState: auto,
      manualAgents: [],
      expanded: false,
      nowMs: Date.parse('2026-12-29T15:00:00Z')
    })
    assert.equal(view.state, 'partial')
    assert.equal(view.pillKind, 'warn')
    assert.equal(view.pillText, 'Partial · 2 of 3 sources')
    const deepseek = view.sources.find((source) => source.id === 'deepseek')
    assert.equal(deepseek?.failed, true)
    assert.equal(view.note?.kind, 'warn')
    assert.equal(view.note?.title, 'DeepSeek Harness could not be read.')
    assert.equal(
      view.note?.text,
      "Still showing the last saved data; today's new usage from it is not included yet."
    )
    assert.equal(view.hasData, true)
    assert.equal(view.refreshLabel, 'Refresh')
  })

  test('corrupt or unsupported reads show fixed copy without raw errors or paths', () => {
    const view = buildLocalCardView({
      snapshot: okSnapshot({
        status: null,
        autoStateError: 'storage_invalid',
        reading: false
      }),
      autoState: null,
      manualAgents: [],
      expanded: false,
      nowMs: FIXED_NOW
    })
    assert.equal(view.state, 'error')
    assert.equal(view.pillText, 'Could not load')
    assert.ok(view.note?.text.includes('not overwritten'))
    assert.ok(!JSON.stringify(view).includes('/Users/'))
  })

  test('time formatting handles same day and earlier dates', () => {
    const timezone = 'UTC'
    const updated = Date.parse('2026-12-29T14:32:00Z')
    assert.equal(
      formatUpdatedLabel(updated, timezone, Date.parse('2026-12-29T15:00:00Z')),
      'Updated 14:32'
    )
    assert.equal(
      formatUpdatedLabel(updated, timezone, Date.parse('2026-12-30T15:00:00Z')),
      'Updated Dec 29, 14:32'
    )
    assert.equal(LOCAL_REQUEST_TIMEOUT_MS, 120_000)
  })
})

describe('manual + automatic merging and upgrade', () => {
  test('manual 100 and auto 120 on the same source/day shows 120 and never adds them', () => {
    const manual = manualDataset('claude-code', [
      { date: '2026-12-29', model: 'claude-opus-4-7', totalTokens: 100 }
    ])
    const auto = makeAutoState([
      { date: '2026-12-29', source: 'claude-code', model: 'claude-sonnet-4-6', totalTokens: 120 }
    ])
    const merged = mergeManualAndAuto(auto, manual)
    assert.equal(datasetTotalTokens(merged.dataset), 120)
    assert.equal(merged.manualAgents.includes('claude-code'), true)
    assert.ok(merged.dataset.sources.every((source) => source.rows[0].model !== 'claude-opus-4-7'))
  })

  test('a larger manual day wins as a whole and unmatched manual agents stay', () => {
    const manual = manualDataset('claude-code', [
      { date: '2026-12-29', model: 'claude-opus-4-7', totalTokens: 70 },
      { date: '2026-12-29', model: 'claude-haiku-4-5', totalTokens: 80 }
    ])
    const cursor = manualDataset('cursor', [
      { date: '2026-12-29', model: 'claude-opus-4-6', totalTokens: 40 }
    ])
    const bothManual: GalaxyDataset = {
      formatVersion: 1,
      sources: [...manual.sources, ...cursor.sources]
    }
    const auto = makeAutoState([
      { date: '2026-12-29', source: 'claude-code', model: 'claude-sonnet-4-6', totalTokens: 120 }
    ])
    const merged = mergeManualAndAuto(auto, bothManual)
    assert.equal(datasetTotalTokens(merged.dataset), 190)
    const agents = merged.dataset.sources.map((source) => source.agent).sort()
    assert.deepEqual(agents, ['claude-code', 'cursor'])
  })

  test('0.5.0 upgrade keeps stored manual data intact and merges auto rows only for display', async () => {
    const storage = new MemoryStorage()
    const manual = manualDataset('claude-code', [
      { date: '2026-12-29', model: 'claude-opus-4-7', totalTokens: 100 }
    ])
    await storage.set(DATASET_STORAGE_KEY, manual)
    const rows: AutoRow[] = [
      { date: '2026-12-29', source: 'claude-code', model: 'claude-sonnet-4-6', totalTokens: 120 }
    ]
    const written = await writeAutoState(storage, {
      rows,
      timezone: TZ,
      updatedAt: FIXED_NOW,
      counts: emptyCounts(),
      previous: null
    })
    assert.equal(written.ok, true)
    const loaded = await loadPanelModel(storage)
    assert.deepEqual(loaded.dataset, manual)
    const read = await readLocalAutoState(storage)
    assert.equal(read.ok, true)
    const merged = mergeManualAndAuto(read.ok ? read.state : null, manualDatasetOf(loaded))
    assert.equal(datasetTotalTokens(merged.dataset), 120)
    assert.deepEqual(await storage.get(DATASET_STORAGE_KEY), manual)
  })

  test('importing manual JSON while auto data exists preserves auto rows in the display and only writes the manual key', async () => {
    const storage = new MemoryStorage()
    const autoRows: AutoRow[] = [
      { date: '2026-12-29', source: 'codex', model: 'gpt-6.2-sol', totalTokens: 200 }
    ]
    await writeAutoState(storage, {
      rows: autoRows,
      timezone: TZ,
      updatedAt: FIXED_NOW,
      counts: emptyCounts(),
      previous: null
    })
    const read = await readLocalAutoState(storage)
    assert.equal(read.ok, true)
    const base: PanelModel = {
      ...initialModel(),
      autoState: read.ok ? read.state : null,
      localUsage: okSnapshot(),
      dataset: read.ok ? mergeManualAndAuto(read.state, emptyDataset()).dataset : emptyDataset(),
      manualDataset: emptyDataset()
    }
    const text = JSON.stringify({
      agent: 'claude-code',
      timezone: TZ,
      coverage: { from: '2026-12-29', to: '2026-12-29' },
      summary: { total_tokens: 100 },
      daily_by_model: [{ date: '2026-12-29', model: 'claude-opus-4-7', total_tokens: 100 }]
    })
    const imported = await importPanelText(base, storage, text)
    assert.equal(imported.ok, true)
    assert.equal(datasetTotalTokens(imported.model.dataset), 300)
    assert.equal(manualDatasetOf(imported.model).sources.length, 1)
    assert.equal(imported.model.autoState?.rows.length, 1)
    const storedManual = (await storage.get(DATASET_STORAGE_KEY)) as GalaxyDataset
    assert.equal(datasetTotalTokens(storedManual), 100)
  })

  test('clear during an active refresh removes manual data and leaves automatic keys intact', async () => {
    const storage = new MemoryStorage()
    const rows: AutoRow[] = [
      { date: '2026-12-29', source: 'claude-code', model: 'claude-sonnet-4-6', totalTokens: 120 }
    ]
    await writeAutoState(storage, {
      rows,
      timezone: TZ,
      updatedAt: FIXED_NOW,
      counts: emptyCounts(),
      previous: null
    })
    await storage.set(DATASET_STORAGE_KEY, manualDataset('cursor', [
      { date: '2026-12-29', model: 'claude-opus-4-6', totalTokens: 40 }
    ]))
    await storage.set(INSIGHTS_STORAGE_KEY, '{}')
    let release: () => void = () => {}
    let entered: () => void = () => {}
    const enteredPromise = new Promise<void>((resolve) => { entered = resolve })
    const gate = new Promise<void>((resolve) => { release = resolve })
    const service = createLocalUsageService({
      storage,
      request: async (signal) => {
        entered()
        await gate
        return {
          status: 'cancelled',
          counts: emptyCounts(),
          sources: null
        }
      }
    })
    const model = initialModel()
    const read = await readLocalAutoState(storage)
    const activeModel: PanelModel = {
      ...model,
      dataset: read.ok && read.state ? mergeManualAndAuto(read.state, manualDatasetOf(model)).dataset : model.dataset,
      manualDataset: manualDatasetOf(model),
      autoState: read.ok ? read.state : null,
      localUsage: initialLocalLoadingSnapshot(),
      insights: '{}'
    }
    const refreshPromise = service.refresh()
    await enteredPromise
    const cancelPromise = service.cancelAndWait()
    release()
    await refreshPromise
    await cancelPromise
    const cleared = await clearPanelData(activeModel, storage)
    assert.equal(cleared.ok, true)
    assert.equal((cleared.model.localUsage?.status), 'no_records')
    assert.equal(cleared.model.dataset.sources.length, 0)
    assert.equal(storage.data.has(DATASET_STORAGE_KEY), false)
    assert.equal(storage.data.has(INSIGHTS_STORAGE_KEY), false)
    assert.ok(storage.data.has(AUTO_INDEX_KEY))
    const kept = await readLocalAutoState(storage)
    assert.equal(kept.ok, true)
    if (kept.ok) assert.equal(kept.state?.rows.length, 1)
  })

  test('unconfirmed clear with auto keys gone and manual data left resets the card to idle instead of Reading', async () => {
    const storage = new MemoryStorage()
    const manualText = JSON.stringify({
      agent: 'codex',
      timezone: TZ,
      coverage: { from: '2026-12-29', to: '2026-12-29' },
      summary: { total_tokens: 5 },
      daily_by_model: [{ date: '2026-12-29', model: 'manual-model', total_tokens: 5 }]
    })
    const imported = await importPanelText(initialModel(), storage, manualText, {
      fileName: 'a.json'
    })
    assert.equal(imported.ok, true)
    const model = await modelAfterUnconfirmedClear(storage)
    assert.equal(model.dataset.sources.length, 1)
    assert.equal(model.autoState, null)
    assert.equal(model.localUsage?.reading, false)
    assert.equal(model.localUsage?.status, 'no_records')
    const view = buildLocalCardView({
      snapshot: model.localUsage ?? null,
      autoState: model.autoState ?? null,
      manualAgents: manualAgentsForDataset(model.dataset),
      expanded: false,
      nowMs: FIXED_NOW
    })
    assert.equal(view.state, 'no_records')
    assert.equal(view.pillText, 'No records')
    assert.equal(view.refreshLabel, 'Refresh')
    assert.equal(view.refreshDisabled, false)
    assert.ok(!JSON.stringify(view).includes('Reading…'))
  })

  test('unconfirmed clear that left auto data or a corrupt index stays not-reading and keeps Refresh usable', async () => {
    const storage = new MemoryStorage()
    const rows: AutoRow[] = [
      {
        date: '2026-12-29',
        source: 'claude-code',
        model: 'claude-sonnet-4-6',
        totalTokens: 120,
        inputTokens: 100,
        cachedInputTokens: 40,
        outputTokens: 20,
        calls: 1,
        hourMask: 1 << 9
      }
    ]
    await writeAutoState(storage, {
      rows,
      timezone: TZ,
      updatedAt: FIXED_NOW,
      counts: emptyCounts(),
      previous: null
    })
    const kept = await modelAfterUnconfirmedClear(storage)
    assert.equal(kept.localUsage?.reading, false)
    assert.ok(kept.autoState?.rows.length === 1)
    const keptView = buildLocalCardView({
      snapshot: kept.localUsage ?? null,
      autoState: kept.autoState ?? null,
      manualAgents: [],
      expanded: false,
      nowMs: FIXED_NOW
    })
    assert.equal(keptView.state, 'normal')
    assert.equal(keptView.refreshDisabled, false)

    await storage.set(AUTO_INDEX_KEY, { formatVersion: 1, broken: true })
    const corrupt = await modelAfterUnconfirmedClear(storage)
    assert.equal(corrupt.localUsage?.reading, false)
    assert.equal(corrupt.localUsage?.autoStateError, 'storage_invalid')
    assert.equal(corrupt.autoState, null)
    const corruptView = buildLocalCardView({
      snapshot: corrupt.localUsage ?? null,
      autoState: null,
      manualAgents: [],
      expanded: false,
      nowMs: FIXED_NOW
    })
    assert.equal(corruptView.state, 'error')
    assert.equal(corruptView.refreshLabel, 'Refresh')
    assert.equal(corruptView.refreshDisabled, false)
  })
})

describe('Local usage refresh service', () => {
  test('concurrent refresh calls run once, validate output and measure duration', async () => {
    const storage = new MemoryStorage()
    const rows: AutoRow[] = [
      { date: '2026-12-29', source: 'claude-code', model: 'claude-sonnet-4-6', totalTokens: 120 }
    ]
    const written = await writeAutoState(storage, {
      rows,
      timezone: TZ,
      updatedAt: FIXED_NOW,
      counts: emptyCounts(),
      previous: null
    })
    assert.equal(written.ok, true)
    const index = storage.data.get(AUTO_INDEX_KEY) as AutoIndex
    assert.ok(index.generation >= 1)
    let calls = 0
    let clock = 1000
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const service = createLocalUsageService({
      storage,
      now: () => clock,
      request: async () => {
        calls += 1
        await gate
        clock += 1800
        return { status: 'ok', counts: emptyCounts(), sources: { 'claude-code': 'ok', codex: 'ok', deepseek: 'ok' } }
      }
    })
    await service.initialize()
    const first = service.refresh()
    const second = service.refresh()
    release()
    const [a, b] = await Promise.all([first, second])
    assert.equal(calls, 1)
    assert.equal(a.status, 'ok')
    assert.deepEqual(a, b)
    assert.equal(a.durationMs, 1800)
    assert.equal(service.isReading(), false)
  })

  test('invalid worker output becomes a fixed internal state without leaking fields', () => {
    assert.equal(parseRefreshResult(null), null)
    assert.equal(parseRefreshResult({ status: 'ok', counts: emptyCounts(), sources: null, extra: 1 }), null)
    assert.equal(parseRefreshResult({ status: 'unknown', counts: emptyCounts(), sources: null }), null)
    assert.equal(
      parseRefreshResult({
        status: 'partial',
        counts: { ...emptyCounts(), filesRead: -1 },
        sources: null
      }),
      null
    )
    assert.equal(
      parseRefreshResult({
        status: 'ok',
        counts: emptyCounts(),
        sources: { 'claude-code': 'ok', codex: 'ok' }
      }),
      null
    )
  })

  test('closing while reading aborts the request; reopening reads saved data without error', async () => {
    const storage = new MemoryStorage()
    const rows: AutoRow[] = [
      { date: '2026-12-29', source: 'claude-code', model: 'claude-sonnet-4-6', totalTokens: 120 }
    ]
    await writeAutoState(storage, {
      rows,
      timezone: TZ,
      updatedAt: FIXED_NOW,
      counts: emptyCounts(),
      previous: null
    })
    const before = storage.serialized()
    let aborted = false
    const first = createLocalUsageService({
      storage,
      request: (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            aborted = true
            reject(Object.assign(new Error('cancelled'), { code: 'cancelled' }))
          })
        })
    })
    await first.initialize()
    const pending = first.refresh()
    first.cancel()
    await pending
    assert.equal(aborted, true)
    assert.equal(storage.serialized(), before)

    const reopened = createLocalUsageService({
      storage,
      request: async () => ({
        status: 'ok',
        counts: emptyCounts(),
        sources: { 'claude-code': 'ok', codex: 'ok', deepseek: 'ok' }
      })
    })
    const opened = await reopened.initialize()
    assert.equal(opened.autoStateError, null)
    const refreshed = await reopened.refresh()
    assert.equal(refreshed.status, 'ok')
    assert.equal(refreshed.autoStateError, null)
    assert.equal(storage.serialized(), before)
    assert.equal(reopened.autoState()?.rows.length, 1)
  })

  test('a failed source keeps previous saved rows while the other two update', async () => {
    const home = makeTempDir()
    try {
      writeTextFile(
        home,
        '.claude/projects/proj/11111111-1111-1111-1111-111111111111.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'claude-120',
            timestamp: '2026-12-29T01:00:00Z',
            input: 120,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-a.jsonl',
        // Minimal valid Codex record for the first read.
        JSON.stringify({
          type: 'session_meta',
          timestamp: '2026-12-29T01:00:00Z',
          payload: { id: 'codex-a', model: 'gpt-6.2-sol', model_provider: 'openai' }
        }) +
          '\n' +
          JSON.stringify({
            type: 'event_msg',
            timestamp: '2026-12-29T01:00:00Z',
            payload: {
              type: 'token_count',
              info: {
                total_token_usage: { input_tokens: 80, output_tokens: 0, total_tokens: 80 },
                last_token_usage: { input_tokens: 80, output_tokens: 0, total_tokens: 80 }
              }
            }
          }) +
          '\n'
      )
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const first = await backend.handleRefresh({}, null)
      assert.equal(first.status, 'ok')
      let read = await readLocalAutoState(storage)
      assert.equal(read.ok, true)
      assert.equal(read.state?.rows.length, 2)

      // Second read: Claude updates to 150; the Codex file becomes unreadable.
      writeTextFile(
        home,
        '.claude/projects/proj/11111111-1111-1111-1111-111111111111.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'claude-150',
            timestamp: '2026-12-29T01:00:00Z',
            input: 150,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      const codexPath = `${home}/.codex/sessions/2026/12/29/rollout-a.jsonl`
      chmodSync(codexPath, 0o000)
      const second = await backend.handleRefresh({}, null)
      assert.equal(second.status, 'partial')
      const secondRead = await readLocalAutoState(storage)
      assert.equal(secondRead.ok, true)
      const rows = secondRead.state?.rows ?? []
      const codexRow = rows.find((row) => row.source === 'codex')
      assert.ok(codexRow)
      assert.equal(codexRow.totalTokens, 80)
      const claudeRow = rows.find((row) => row.source === 'claude-code')
      assert.ok(claudeRow)
      assert.equal(claudeRow.totalTokens, 150)
      const snapshot: LocalUsageSnapshot = {
        reading: false,
        status: 'partial',
        sources: second.sources,
        counts: second.counts,
        durationMs: 12,
        autoStateError: null
      }
      const autoState = secondRead.state
      const view = buildLocalCardView({
        snapshot,
        autoState,
        manualAgents: [],
        expanded: false,
        nowMs: FIXED_NOW
      })
      assert.equal(view.state, 'partial')
      assert.equal(view.pillText, 'Partial · 2 of 3 sources')
      assert.equal(view.note?.title, 'Codex could not be read.')
      assert.equal(view.hasData, true)
      const merged = mergeManualAndAuto(autoState, emptyDataset())
      assert.equal(datasetTotalTokens(merged.dataset), 230)
    } finally {
      try {
        chmodSync(
          `${home}/.codex/sessions/2026/12/29/rollout-a.jsonl`,
          0o644
        )
      } catch {
        // Ignore cleanup failures.
      }
      removeDir(home)
    }
  })
})

describe('exported images stay free of the Local usage card', () => {
  test('Insights sections and Galaxy export spec contain no Local usage block', () => {
    assert.equal(INSIGHTS_SECTION_ORDER.includes('local-usage' as never), false)
    assert.equal(INSIGHTS_SECTION_ORDER.length, 10)
    const manual = manualDataset('claude-code', [
      { date: '2026-12-29', model: 'claude-sonnet-4-6', totalTokens: 100 }
    ])
    const points = toUsagePoints(manual)
    const aggregate: AggregateResult = aggregateUsage(points, {
      granularity: 'month',
      groupBy: 'model'
    })
    const spec = buildGalaxyExportSpec({
      size: 'wide',
      showTotal: true,
      mode: 'balanced',
      style: 'galaxy',
      isolatedKey: null,
      showAll: false,
      aggregate,
      points
    })
    assert.ok(!JSON.stringify(spec).includes('Local usage'))
    assert.ok(!JSON.stringify(spec).includes('Updated'))
  })
})
