import { assert, describe, test } from 'orca/testing'
import { datasetTotalTokens, type GalaxyDataset } from '../src/data/import'
import { computeInsightsReport } from '../src/data/insights'
import {
  DATASET_STORAGE_KEY,
  DEFAULT_BUNDLE_STORAGE_KEY,
  INSIGHTS_STORAGE_KEY,
  applyDefaultBundle,
  clearPanelData,
  importPanelText,
  initialModel,
  loadPanelModel,
  type PanelStorage
} from '../src/panel/controller'
import { DEFAULT_BUNDLE } from '../src/panel/default-data'

const TZ = 'Asia/Singapore'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

class FakeStorage implements PanelStorage {
  data = new Map<string, unknown>()
  failGetKey: string | null = null
  failSetKey: string | null = null
  partialSetKey: string | null = null

  async get(key: string): Promise<unknown> {
    if (this.failGetKey === key) throw new Error('read failed')
    return this.data.has(key) ? clone(this.data.get(key)) : null
  }

  async set(key: string, value: unknown): Promise<void> {
    if (this.failSetKey === key) {
      this.failSetKey = null
      throw new Error('write failed')
    }
    if (this.partialSetKey === key) {
      this.partialSetKey = null
      this.data.set(
        key,
        key === INSIGHTS_STORAGE_KEY
          ? '{"spend":[{"month":"2026-01"'
          : { formatVersion: 1, sources: [{ partial: true }] }
      )
      throw new Error('disk full')
    }
    this.data.set(key, clone(value))
  }

  async delete(key: string): Promise<void> {
    this.data.delete(key)
  }

  snapshot(): Record<string, unknown> {
    return Object.fromEntries(
      [...this.data.entries()].map(([key, value]) => [key, clone(value)])
    )
  }
}

function usageJson(
  agent: string,
  from: string,
  to: string,
  rows: Array<{ date: string; model: string; total_tokens: number }>
): string {
  return JSON.stringify({
    agent,
    timezone: TZ,
    coverage: { from, to },
    daily_by_model: rows.map((row) => ({
      date: row.date,
      model: row.model,
      total_tokens: row.total_tokens
    }))
  })
}

async function seed(
  storage: FakeStorage,
  claudeRange: [string, string],
  claudeTotal: number,
  codexRange: [string, string],
  codexTotal: number
): Promise<void> {
  const first = await importPanelText(
    initialModel(),
    storage,
    usageJson('claude-code', claudeRange[0], claudeRange[1], [
      { date: claudeRange[0], model: 'claude-sonnet-4-6', total_tokens: claudeTotal }
    ])
  )
  if (!first.ok) assert.fail('seed claude failed')
  const second = await importPanelText(
    first.model,
    storage,
    usageJson('codex', codexRange[0], codexRange[1], [
      { date: codexRange[0], model: 'gpt-6.1-sol', total_tokens: codexTotal }
    ])
  )
  if (!second.ok) assert.fail('seed codex failed')
}

function bundleFiles(): {
  claude: string
  codex: string
  deepseek: string
} {
  return {
    claude: usageJson('claude-code', '2026-12-01', '2026-12-31', [
      { date: '2026-12-01', model: 'claude-sonnet-4-6', total_tokens: 500 },
      { date: '2026-12-20', model: 'claude-opus-4-7', total_tokens: 100 }
    ]),
    codex: usageJson('codex', '2026-12-01', '2026-12-31', [
      { date: '2026-12-02', model: 'gpt-6.1-sol', total_tokens: 300 }
    ]),
    deepseek: usageJson('deepseek', '2026-12-10', '2026-12-20', [
      { date: '2026-12-12', model: 'deepseek-flash', total_tokens: 200 }
    ])
  }
}

function bundleInsights(): string {
  const hours = Array.from({ length: 7 }, () => new Array<number>(24).fill(0))
  hours[0][9] = 3
  hours[6][23] = 1
  return JSON.stringify({
    hours,
    tools: [
      { agent: 'claude-code', input: 1000, cached: 400, output: 100, calls: 10 },
      { agent: 'codex', input: 500, cached: 250, output: 50, calls: 5 }
    ],
    spend: [
      { month: '2026-12', usd: 1.2, tokens: 500 },
      { month: '2027-01', usd: 0.3, tokens: 100 }
    ]
  })
}

function reportFor(dataset: GalaxyDataset, insights: string | null) {
  return computeInsightsReport(
    dataset.sources.flatMap((source) =>
      source.rows.map((row) => ({
        date: row.date,
        model: row.model,
        totalTokens: row.totalTokens
      }))
    ),
    insights
  )
}

describe('installed default bundle', () => {
  test('the repository default is empty and does nothing', async () => {
    assert.equal(DEFAULT_BUNDLE.id, '')
    assert.deepEqual(DEFAULT_BUNDLE.files, [])
    assert.equal(DEFAULT_BUNDLE.insights, undefined)
    assert.deepEqual(Object.keys(DEFAULT_BUNDLE).sort(), ['files', 'id'])
    const storage = new FakeStorage()
    const result = await applyDefaultBundle(initialModel(), storage, DEFAULT_BUNDLE)
    assert.equal(result.applied, false)
    assert.deepEqual(result.model.dataset, initialModel().dataset)
    assert.equal(storage.data.size, 0)
  })

  test('replaces existing claude-code and shorter codex, then adds deepseek', async () => {
    const storage = new FakeStorage()
    await seed(storage, ['2026-12-01', '2026-12-07'], 100, ['2026-12-07', '2026-12-13'], 80)
    const loaded = await loadPanelModel(storage)
    assert.equal(datasetTotalTokens(loaded.dataset), 180)

    const files = bundleFiles()
    const bundle = { id: 'bundle-1', files: [files.claude, files.codex, files.deepseek] }
    const result = await applyDefaultBundle(loaded, storage, bundle)
    assert.equal(result.applied, true)
    assert.equal(result.importedCount, 3)
    assert.deepEqual(result.skipped, [])
    assert.equal(result.model.notice, null)
    assert.equal(result.model.dataset.sources.length, 3)
    assert.equal(result.model.pending, null)
    assert.equal(datasetTotalTokens(result.model.dataset), 1100)
    const byAgent = new Map(
      result.model.dataset.sources.map((source) => [source.agent, source])
    )
    assert.equal(byAgent.get('claude-code')?.coverage.from, '2026-12-01')
    assert.equal(byAgent.get('claude-code')?.coverage.to, '2026-12-31')
    assert.equal(byAgent.get('codex')?.coverage.to, '2026-12-31')
    assert.equal(byAgent.get('deepseek')?.agent, 'deepseek')
    assert.equal(storage.data.get(DEFAULT_BUNDLE_STORAGE_KEY), 'bundle-1')

    const reopened = await loadPanelModel(storage)
    assert.equal(datasetTotalTokens(reopened.dataset), 1100)
    const second = await applyDefaultBundle(reopened, storage, bundle)
    assert.equal(second.applied, false)
    assert.equal(datasetTotalTokens(second.model.dataset), 1100)
  })

  test('clear data leaves the applied bundle id so reopening stays empty', async () => {
    const storage = new FakeStorage()
    const loaded = await loadPanelModel(storage)
    const files = bundleFiles()
    const bundle = { id: 'bundle-clear', files: [files.claude, files.codex, files.deepseek] }
    const imported = await applyDefaultBundle(loaded, storage, bundle)
    assert.equal(imported.applied, true)
    assert.ok(imported.model.dataset.sources.length > 0)

    const cleared = await clearPanelData(imported.model, storage)
    assert.equal(cleared.ok, true)
    assert.equal(cleared.model.dataset.sources.length, 0)
    assert.equal(storage.data.has(DATASET_STORAGE_KEY), false)
    assert.equal(storage.data.get(DEFAULT_BUNDLE_STORAGE_KEY), 'bundle-clear')

    const reopened = await loadPanelModel(storage)
    const auto = await applyDefaultBundle(reopened, storage, bundle)
    assert.equal(auto.applied, false)
    assert.equal(auto.model.dataset.sources.length, 0)
    assert.equal(storage.data.has(DATASET_STORAGE_KEY), false)
  })

  test('a corrupted file is skipped while the other two files import and keep existing data', async () => {
    const storage = new FakeStorage()
    // Existing claude-code data must survive when the bundled claude-code file is corrupt.
    await seed(storage, ['2026-12-01', '2026-12-07'], 100, ['2026-12-07', '2026-12-13'], 80)
    const loaded = await loadPanelModel(storage)
    const files = bundleFiles()
    const bundle = {
      id: 'bundle-corrupt',
      files: ['{not valid json', files.codex, files.deepseek]
    }
    const result = await applyDefaultBundle(loaded, storage, bundle)
    assert.equal(result.applied, true)
    assert.equal(result.importedCount, 2)
    assert.equal(result.skipped.length, 1)
    assert.ok(result.model.notice)
    assert.equal(result.model.notice?.kind, 'error')
    const notice = result.model.notice?.text ?? ''
    assert.ok(notice.includes('skipped 1'))
    assert.ok(notice.includes('invalid_json'))
    assert.ok(!/\n/.test(notice))

    const byAgent = new Map(
      result.model.dataset.sources.map((source) => [source.agent, source])
    )
    assert.equal(datasetTotalTokens({ formatVersion: 1, sources: [byAgent.get('claude-code')!] }), 100)
    assert.equal(datasetTotalTokens({ formatVersion: 1, sources: [byAgent.get('codex')!] }), 300)
    assert.equal(datasetTotalTokens({ formatVersion: 1, sources: [byAgent.get('deepseek')!] }), 200)
    assert.equal(storage.data.get(DEFAULT_BUNDLE_STORAGE_KEY), 'bundle-corrupt')
  })

  test('a conflicting file is skipped while the other two files import and keep existing data', async () => {
    const storage = new FakeStorage()
    // Existing claude-code covers a wider range than the bundled claude-code file.
    await seed(storage, ['2026-12-01', '2026-12-31'], 100, ['2026-12-07', '2026-12-13'], 80)
    const loaded = await loadPanelModel(storage)
    const existingClaude = loaded.dataset.sources.find(
      (source) => source.agent === 'claude-code'
    )
    const files = bundleFiles()
    const conflictClaude = usageJson('claude-code', '2026-12-10', '2026-12-20', [
      { date: '2026-12-10', model: 'claude-sonnet-4-6', total_tokens: 50 }
    ])
    const bundle = {
      id: 'bundle-conflict',
      files: [conflictClaude, files.codex, files.deepseek]
    }
    const result = await applyDefaultBundle(loaded, storage, bundle)
    assert.equal(result.applied, true)
    assert.equal(result.importedCount, 2)
    assert.equal(result.skipped.length, 1)
    assert.ok(result.model.notice?.text.includes('overlap_conflict'))
    assert.ok(!/\n/.test(result.model.notice?.text ?? ''))

    const sources = result.model.dataset.sources
    const claude = sources.find((source) => source.agent === 'claude-code')
    const codex = sources.find((source) => source.agent === 'codex')
    const deepseek = sources.find((source) => source.agent === 'deepseek')
    assert.equal(claude?.sourceId, existingClaude?.sourceId)
    assert.equal(datasetTotalTokens({ formatVersion: 1, sources: [claude!] }), 100)
    assert.equal(datasetTotalTokens({ formatVersion: 1, sources: [codex!] }), 300)
    assert.equal(datasetTotalTokens({ formatVersion: 1, sources: [deepseek!] }), 200)
  })

  test('a dataset write failure rolls back, records no id and retries next time', async () => {
    const storage = new FakeStorage()
    await seed(storage, ['2026-12-01', '2026-12-07'], 100, ['2026-12-07', '2026-12-13'], 80)
    const loaded = await loadPanelModel(storage)
    const before = clone(loaded.dataset)
    const files = bundleFiles()
    const bundle = { id: 'bundle-write', files: [files.claude, files.codex, files.deepseek] }

    storage.partialSetKey = DATASET_STORAGE_KEY
    const failed = await applyDefaultBundle(loaded, storage, bundle)
    assert.equal(failed.applied, false)
    assert.deepEqual(failed.model.dataset, before)
    assert.equal(datasetTotalTokens(failed.model.dataset), 180)
    assert.ok(failed.model.notice?.text.includes('retried next time'))
    assert.equal(storage.data.has(DEFAULT_BUNDLE_STORAGE_KEY), false)
    const reopened = await loadPanelModel(storage)
    assert.deepEqual(reopened.dataset, before)

    const retried = await applyDefaultBundle(failed.model, storage, bundle)
    assert.equal(retried.applied, true)
    assert.equal(datasetTotalTokens(retried.model.dataset), 1100)
    assert.equal(storage.data.get(DEFAULT_BUNDLE_STORAGE_KEY), 'bundle-write')
  })

  test('an id write failure restores data and previous id, records no new id and retries', async () => {
    const storage = new FakeStorage()
    await seed(storage, ['2026-12-01', '2026-12-07'], 100, ['2026-12-07', '2026-12-13'], 80)
    storage.data.set(DEFAULT_BUNDLE_STORAGE_KEY, 'bundle-old')
    const loaded = await loadPanelModel(storage)
    const before = clone(loaded.dataset)
    const files = bundleFiles()
    const bundle = { id: 'bundle-new', files: [files.claude, files.codex, files.deepseek] }

    storage.failSetKey = DEFAULT_BUNDLE_STORAGE_KEY
    const failed = await applyDefaultBundle(loaded, storage, bundle)
    assert.equal(failed.applied, false)
    assert.deepEqual(failed.model.dataset, before)
    assert.ok(failed.model.notice?.text.includes('retried next time'))
    assert.equal(storage.data.get(DEFAULT_BUNDLE_STORAGE_KEY), 'bundle-old')
    const reopened = await loadPanelModel(storage)
    assert.deepEqual(reopened.dataset, before)

    const retried = await applyDefaultBundle(failed.model, storage, bundle)
    assert.equal(retried.applied, true)
    assert.equal(datasetTotalTokens(retried.model.dataset), 1100)
    assert.equal(storage.data.get(DEFAULT_BUNDLE_STORAGE_KEY), 'bundle-new')
  })

  test('stored dataset stays valid after every default bundle path', async () => {
    const storage = new FakeStorage()
    const files = bundleFiles()
    const result = await applyDefaultBundle(initialModel(), storage, {
      id: 'bundle-valid',
      files: [files.claude, files.codex, files.deepseek]
    })
    assert.equal(result.applied, true)
    const stored = storage.data.get(DATASET_STORAGE_KEY) as GalaxyDataset
    assert.equal(stored.formatVersion, 1)
    assert.equal(stored.sources.length, 3)
  })

  test('a same-id upgrade that adds insights keeps old data and shows all Insights blocks', async () => {
    const storage = new FakeStorage()
    const files = bundleFiles()
    const baseBundle = {
      id: 'bundle-upgrade-same',
      files: [files.claude, files.codex, files.deepseek]
    }
    const base = await applyDefaultBundle(initialModel(), storage, baseBundle)
    assert.equal(base.applied, true)
    assert.equal(storage.data.has(INSIGHTS_STORAGE_KEY), false)
    assert.equal(datasetTotalTokens(base.model.dataset), 1100)
    const datasetBefore = clone(storage.data.get(DATASET_STORAGE_KEY))

    const insights = bundleInsights()
    const loaded = await loadPanelModel(storage)
    assert.equal(loaded.insights, null)
    const upgraded = await applyDefaultBundle(loaded, storage, {
      ...baseBundle,
      insights
    })
    assert.equal(upgraded.applied, true)
    assert.equal(upgraded.importedCount, 0)
    assert.equal(upgraded.model.insights, insights)
    assert.equal(datasetTotalTokens(upgraded.model.dataset), 1100)
    assert.equal(upgraded.model.dataset.sources.length, 3)
    assert.deepEqual(storage.data.get(DATASET_STORAGE_KEY), datasetBefore)
    assert.equal(storage.data.get(DEFAULT_BUNDLE_STORAGE_KEY), baseBundle.id)
    assert.equal(storage.data.get(INSIGHTS_STORAGE_KEY), insights)

    const report = reportFor(upgraded.model.dataset, upgraded.model.insights)
    assert.ok(report.totals?.cacheShare !== null)
    assert.ok(report.totals?.billUsd !== null)
    assert.ok(report.shareByLab)
    assert.ok(report.weeklyChampions)
    assert.ok(report.modelHalfLives)
    assert.ok(report.openWeight)
    assert.ok(report.stayingPower)
    assert.ok(report.bill)
    assert.ok(report.rhythm)
    assert.ok(report.tools)

    const reopened = await loadPanelModel(storage)
    assert.equal(reopened.insights, insights)
    assert.equal(datasetTotalTokens(reopened.dataset), 1100)
    const beforeSecond = storage.snapshot()
    const second = await applyDefaultBundle(reopened, storage, {
      ...baseBundle,
      insights
    })
    assert.equal(second.applied, false)
    assert.deepEqual(storage.snapshot(), beforeSecond)
  })

  test('a new-id upgrade skips duplicate files and applies the bundle insights', async () => {
    const storage = new FakeStorage()
    const files = bundleFiles()
    const first = await applyDefaultBundle(initialModel(), storage, {
      id: 'bundle-v1',
      files: [files.claude, files.codex, files.deepseek]
    })
    assert.equal(first.applied, true)
    const loaded = await loadPanelModel(storage)
    const insights = bundleInsights()
    const upgraded = await applyDefaultBundle(loaded, storage, {
      id: 'bundle-v2',
      files: [files.claude, files.codex, files.deepseek],
      insights
    })
    assert.equal(upgraded.applied, true)
    assert.equal(datasetTotalTokens(upgraded.model.dataset), 1100)
    assert.equal(upgraded.model.dataset.sources.length, 3)
    assert.equal(upgraded.model.insights, insights)
    assert.equal(storage.data.get(INSIGHTS_STORAGE_KEY), insights)
    assert.equal(storage.data.get(DEFAULT_BUNDLE_STORAGE_KEY), 'bundle-v2')
    const reopened = await loadPanelModel(storage)
    assert.equal(datasetTotalTokens(reopened.dataset), 1100)
    assert.equal(reopened.insights, insights)
  })

  test('clear after a same-id insights upgrade leaves both pages empty and never restores insights', async () => {
    const storage = new FakeStorage()
    const files = bundleFiles()
    const insights = bundleInsights()
    const bundle = {
      id: 'bundle-clear-insights',
      files: [files.claude, files.codex, files.deepseek],
      insights
    }
    const applied = await applyDefaultBundle(initialModel(), storage, bundle)
    assert.equal(applied.applied, true)
    assert.equal(storage.data.get(INSIGHTS_STORAGE_KEY), insights)

    const cleared = await clearPanelData(applied.model, storage)
    assert.equal(cleared.ok, true)
    assert.equal(cleared.model.dataset.sources.length, 0)
    assert.equal(cleared.model.insights, null)
    assert.equal(storage.data.has(DATASET_STORAGE_KEY), false)
    assert.equal(storage.data.has(INSIGHTS_STORAGE_KEY), false)
    assert.equal(storage.data.get(DEFAULT_BUNDLE_STORAGE_KEY), bundle.id)

    const reopened = await loadPanelModel(storage)
    assert.equal(reopened.dataset.sources.length, 0)
    assert.equal(reopened.insights, null)
    const again = await applyDefaultBundle(reopened, storage, bundle)
    assert.equal(again.applied, false)
    assert.equal(again.model.dataset.sources.length, 0)
    assert.equal(again.model.insights, null)
    assert.equal(storage.data.has(DATASET_STORAGE_KEY), false)
    assert.equal(storage.data.has(INSIGHTS_STORAGE_KEY), false)
    assert.equal(storage.data.get(DEFAULT_BUNDLE_STORAGE_KEY), bundle.id)
  })

  test('a cleared pre-insights install does not re-import files or write insights when upgraded', async () => {
    const storage = new FakeStorage()
    const files = bundleFiles()
    const first = await applyDefaultBundle(initialModel(), storage, {
      id: 'bundle-cleared-013',
      files: [files.claude, files.codex, files.deepseek]
    })
    assert.equal(first.applied, true)
    const cleared = await clearPanelData(first.model, storage)
    assert.equal(cleared.ok, true)
    assert.equal(storage.data.has(DATASET_STORAGE_KEY), false)
    assert.equal(storage.data.has(INSIGHTS_STORAGE_KEY), false)
    assert.equal(storage.data.get(DEFAULT_BUNDLE_STORAGE_KEY), 'bundle-cleared-013')

    const reopened = await loadPanelModel(storage)
    const upgraded = await applyDefaultBundle(reopened, storage, {
      id: 'bundle-cleared-013',
      files: [files.claude, files.codex, files.deepseek],
      insights: bundleInsights()
    })
    assert.equal(upgraded.applied, false)
    assert.equal(upgraded.model.dataset.sources.length, 0)
    assert.equal(upgraded.model.insights, null)
    assert.equal(storage.data.has(DATASET_STORAGE_KEY), false)
    assert.equal(storage.data.has(INSIGHTS_STORAGE_KEY), false)
    assert.equal(storage.data.get(DEFAULT_BUNDLE_STORAGE_KEY), 'bundle-cleared-013')
  })

  test('insights write throw or partial write restores a missing insights key and retries', async () => {
    for (const mode of ['throw', 'partial'] as const) {
      const storage = new FakeStorage()
      const files = bundleFiles()
      const first = await applyDefaultBundle(initialModel(), storage, {
        id: 'bundle-fail-old',
        files: [files.claude, files.codex, files.deepseek]
      })
      assert.equal(first.applied, true)
      const before = storage.snapshot()
      const loaded = await loadPanelModel(storage)
      assert.equal(loaded.insights, null)
      const insights = bundleInsights()
      const bundle = {
        id: 'bundle-fail-new',
        files: [files.claude, files.codex, files.deepseek],
        insights
      }
      if (mode === 'throw') storage.failSetKey = INSIGHTS_STORAGE_KEY
      else storage.partialSetKey = INSIGHTS_STORAGE_KEY

      const failed = await applyDefaultBundle(loaded, storage, bundle)
      assert.equal(failed.applied, false, `${mode}: must fail`)
      assert.ok(
        failed.model.notice?.text.includes('Existing data was kept'),
        `${mode}: notice`
      )
      assert.deepEqual(storage.snapshot(), before, `${mode}: storage unchanged`)
      assert.deepEqual(clone(failed.model.dataset), clone(loaded.dataset))
      assert.equal(failed.model.insights, null)
      assert.equal(storage.data.has(INSIGHTS_STORAGE_KEY), false, `${mode}: no dirty key`)
      const reopened = await loadPanelModel(storage)
      assert.deepEqual(clone(reopened.dataset), clone(loaded.dataset))
      assert.equal(reopened.insights, null)

      const retried = await applyDefaultBundle(failed.model, storage, bundle)
      assert.equal(retried.applied, true, `${mode}: retry succeeds`)
      assert.equal(datasetTotalTokens(retried.model.dataset), 1100)
      assert.equal(retried.model.dataset.sources.length, 3)
      assert.equal(retried.model.insights, insights)
      assert.equal(storage.data.get(INSIGHTS_STORAGE_KEY), insights)
      assert.equal(storage.data.get(DEFAULT_BUNDLE_STORAGE_KEY), 'bundle-fail-new')
    }
  })

  test('a failed insights write restores the previous insights value', async () => {
    for (const mode of ['throw', 'partial'] as const) {
      const storage = new FakeStorage()
      const files = bundleFiles()
      const oldInsights = bundleInsights()
      const first = await applyDefaultBundle(initialModel(), storage, {
        id: 'bundle-old-insights',
        files: [files.claude, files.codex, files.deepseek],
        insights: oldInsights
      })
      assert.equal(first.applied, true)
      const before = storage.snapshot()
      const loaded = await loadPanelModel(storage)
      assert.equal(loaded.insights, oldInsights)
      const newInsights = JSON.stringify({
        hours: Array.from({ length: 7 }, () => new Array<number>(24).fill(1)),
        spend: [{ month: '2027-01', usd: 5, tokens: 500 }]
      })
      const bundle = {
        id: 'bundle-new-insights',
        files: [files.claude, files.codex, files.deepseek],
        insights: newInsights
      }
      if (mode === 'throw') storage.failSetKey = INSIGHTS_STORAGE_KEY
      else storage.partialSetKey = INSIGHTS_STORAGE_KEY

      const failed = await applyDefaultBundle(loaded, storage, bundle)
      assert.equal(failed.applied, false, `${mode}: must fail`)
      assert.equal(failed.model.insights, oldInsights)
      assert.deepEqual(storage.snapshot(), before, `${mode}: old insights restored`)
      assert.equal(storage.data.get(INSIGHTS_STORAGE_KEY), oldInsights)
      const reopened = await loadPanelModel(storage)
      assert.equal(reopened.insights, oldInsights)
      assert.equal(datasetTotalTokens(reopened.dataset), 1100)

      const retried = await applyDefaultBundle(failed.model, storage, bundle)
      assert.equal(retried.applied, true, `${mode}: retry succeeds`)
      assert.equal(datasetTotalTokens(retried.model.dataset), 1100)
      assert.equal(retried.model.dataset.sources.length, 3)
      assert.equal(retried.model.insights, newInsights)
      assert.equal(storage.data.get(INSIGHTS_STORAGE_KEY), newInsights)
      assert.equal(storage.data.get(DEFAULT_BUNDLE_STORAGE_KEY), 'bundle-new-insights')
    }
  })

  test('a failed same-id insights upgrade keeps the old state and retries', async () => {
    for (const mode of ['throw', 'partial'] as const) {
      const storage = new FakeStorage()
      const files = bundleFiles()
      const first = await applyDefaultBundle(initialModel(), storage, {
        id: 'bundle-same-fail',
        files: [files.claude, files.codex, files.deepseek]
      })
      assert.equal(first.applied, true)
      const before = storage.snapshot()
      const loaded = await loadPanelModel(storage)
      const insights = bundleInsights()
      const bundle = {
        id: 'bundle-same-fail',
        files: [files.claude, files.codex, files.deepseek],
        insights
      }
      if (mode === 'throw') storage.failSetKey = INSIGHTS_STORAGE_KEY
      else storage.partialSetKey = INSIGHTS_STORAGE_KEY

      const failed = await applyDefaultBundle(loaded, storage, bundle)
      assert.equal(failed.applied, false, `${mode}: must fail`)
      assert.equal(failed.model.insights, null)
      assert.deepEqual(storage.snapshot(), before, `${mode}: storage unchanged`)
      assert.equal(storage.data.has(INSIGHTS_STORAGE_KEY), false)
      const reopened = await loadPanelModel(storage)
      assert.equal(reopened.insights, null)

      const retried = await applyDefaultBundle(failed.model, storage, bundle)
      assert.equal(retried.applied, true, `${mode}: retry succeeds`)
      assert.equal(retried.importedCount, 0)
      assert.equal(datasetTotalTokens(retried.model.dataset), 1100)
      assert.equal(retried.model.dataset.sources.length, 3)
      assert.equal(retried.model.insights, insights)
      assert.equal(storage.data.get(INSIGHTS_STORAGE_KEY), insights)
      assert.equal(storage.data.get(DEFAULT_BUNDLE_STORAGE_KEY), 'bundle-same-fail')
    }
  })
})
