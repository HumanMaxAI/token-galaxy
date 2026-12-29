import { assert, describe, test } from 'orca/testing'
import { datasetTotalTokens, type GalaxyDataset } from '../src/data/import'
import {
  DATASET_STORAGE_KEY,
  clearPanelData,
  importPanelText,
  initialModel,
  loadPanelModel,
  modelAfterUnconfirmedClear,
  shouldShowClearData,
  type PanelStorage
} from '../src/panel/controller'
import { initialLocalLoadingSnapshot } from '../src/panel/local-usage'

const TZ = 'Asia/Singapore'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

class FakeStorage implements PanelStorage {
  data = new Map<string, unknown>()
  failMode:
    | null
    | { kind: 'onceAfterPartialWrite' }
    | { kind: 'quota' }
    | { kind: 'delete' }
    | { kind: 'read' } = null
  setCalls = 0
  deleteCalls = 0

  async get(key: string): Promise<unknown> {
    if (this.failMode?.kind === 'read') throw new Error('read failed')
    return this.data.has(key) ? clone(this.data.get(key)) : null
  }

  async set(key: string, value: unknown): Promise<void> {
    this.setCalls += 1
    if (this.failMode?.kind === 'quota') {
      const error = Object.assign(new Error('quota exceeded'), { code: 'too_large' })
      throw error
    }
    if (this.failMode?.kind === 'onceAfterPartialWrite') {
      // Simulate a storage backend that writes half a value and then fails.
      this.data.set(key, { formatVersion: 1, sources: [{ partial: true }] })
      this.failMode = null
      throw new Error('disk full')
    }
    this.data.set(key, clone(value))
  }

  async delete(key: string): Promise<void> {
    this.deleteCalls += 1
    if (this.failMode?.kind === 'delete') throw new Error('delete failed')
    this.data.delete(key)
  }
}

function claudeText(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    agent: 'claude-code',
    timezone: TZ,
    coverage: { from: '2026-11-30', to: '2026-12-06' },
    summary: { total_tokens: 150 },
    daily_by_model: [
      { date: '2026-11-30', provider: 'anthropic', model: 'model-a', total_tokens: 100 },
      { date: '2026-12-02', provider: 'anthropic', model: 'model-b', total_tokens: 50 }
    ],
    ...overrides
  })
}

function codexText(): string {
  return JSON.stringify({
    timezone: TZ,
    coverage: { from: '2026-12-07', to: '2026-12-13' },
    summary: { total_tokens: 80 },
    daily_by_model: [
      { date: '2026-12-07', provider: 'openai', model: 'gpt-6.1-sol', total_tokens: 80 }
    ]
  })
}

describe('panel persistence', () => {
  test('data survives closing and reopening the panel with the same total', async () => {
    const storage = new FakeStorage()
    const opened = await loadPanelModel(storage)
    assert.equal(opened.dataset.sources.length, 0)
    const imported = await importPanelText(opened, storage, claudeText(), {
      fileName: 'claude.json'
    })
    assert.ok(imported.ok)
    assert.equal(imported.status, 'added')
    assert.equal(datasetTotalTokens(imported.model.dataset), 150)

    // Simulate a fresh panel instance reading the same plugin storage.
    const reopened = await loadPanelModel(storage)
    assert.equal(reopened.notice, null)
    assert.equal(reopened.pending, null)
    assert.deepEqual(reopened.dataset, imported.model.dataset)
    assert.equal(datasetTotalTokens(reopened.dataset), 150)
    assert.equal(reopened.dataset.sources[0].coverage.from, '2026-11-30')
    assert.equal(reopened.dataset.sources[0].coverage.to, '2026-12-06')
    assert.equal(reopened.dataset.sources[0].timezone, TZ)
  })

  test('re-importing the same file after reopening does not change the total', async () => {
    const storage = new FakeStorage()
    const first = await importPanelText(initialModel(), storage, claudeText())
    assert.ok(first.ok)
    const reopened = await loadPanelModel(storage)
    const second = await importPanelText(reopened, storage, claudeText())
    assert.ok(second.ok)
    assert.equal(second.status, 'duplicate')
    assert.equal(datasetTotalTokens(second.model.dataset), 150)
    assert.equal(second.model.dataset.sources.length, 1)
    assert.equal(storage.setCalls, 1)
  })

  test('a newer covering export replaces old data in storage', async () => {
    const storage = new FakeStorage()
    const first = await importPanelText(initialModel(), storage, claudeText())
    assert.ok(first.ok)
    const replacement = await importPanelText(
      first.model,
      storage,
      claudeText({
        coverage: { from: '2026-11-30', to: '2026-12-13' },
        daily_by_model: [
          { date: '2026-11-30', model: 'model-a', total_tokens: 400 },
          { date: '2026-12-08', model: 'model-b', total_tokens: 100 }
        ]
      })
    )
    assert.ok(replacement.ok)
    assert.equal(replacement.status, 'replaced')
    assert.equal(datasetTotalTokens(replacement.model.dataset), 500)
    const reopened = await loadPanelModel(storage)
    assert.equal(datasetTotalTokens(reopened.dataset), 500)
    assert.equal(reopened.dataset.sources.length, 1)
  })

  test('a corrupt stored value is ignored with a warning instead of crashing', async () => {
    const storage = new FakeStorage()
    storage.data.set(DATASET_STORAGE_KEY, { formatVersion: 1, sources: [{ bad: true }] })
    const loaded = await loadPanelModel(storage)
    assert.equal(loaded.dataset.sources.length, 0)
    assert.ok(loaded.notice)
    assert.equal(loaded.notice?.kind, 'error')
  })
})

describe('agent choice, conflicts and bad input', () => {
  test('a Codex file without an agent asks for a choice and does not write until chosen', async () => {
    const storage = new FakeStorage()
    const pendingResult = await importPanelText(initialModel(), storage, codexText(), {
      fileName: 'codex.json'
    })
    assert.equal(pendingResult.ok, false)
    assert.equal(pendingResult.status, 'agent_required')
    assert.equal(pendingResult.model.dataset.sources.length, 0)
    assert.equal(pendingResult.model.pending?.fileName, 'codex.json')
    assert.equal(storage.data.size, 0)
    assert.equal(storage.setCalls, 0)

    const pending = pendingResult.model.pending
    assert.ok(pending)
    if (!pending) return
    const chosen = await importPanelText(pendingResult.model, storage, pending.text, {
      agent: 'codex',
      fileName: pending.fileName
    })
    assert.ok(chosen.ok)
    assert.equal(chosen.model.pending, null)
    assert.equal(chosen.model.dataset.sources[0].agent, 'codex')
    assert.equal(datasetTotalTokens(chosen.model.dataset), 80)
    const reopened = await loadPanelModel(storage)
    assert.equal(reopened.dataset.sources[0].agent, 'codex')
  })

  test('date overlap and timezone conflicts leave the model and storage unchanged', async () => {
    const storage = new FakeStorage()
    const seeded = await importPanelText(initialModel(), storage, claudeText())
    assert.ok(seeded.ok)
    const before = clone(seeded.model.dataset)
    const storedBefore = JSON.stringify(storage.data.get(DATASET_STORAGE_KEY))

    const overlap = await importPanelText(
      seeded.model,
      storage,
      claudeText({
        coverage: { from: '2026-12-03', to: '2026-12-10' },
        daily_by_model: [{ date: '2026-12-03', model: 'model-a', total_tokens: 1 }]
      })
    )
    assert.equal(overlap.ok, false)
    assert.equal(overlap.code, 'overlap_conflict')
    assert.ok(overlap.model.notice?.text.includes('overlap'))
    assert.deepEqual(overlap.model.dataset, before)
    assert.equal(JSON.stringify(storage.data.get(DATASET_STORAGE_KEY)), storedBefore)

    const timezone = await importPanelText(
      overlap.model,
      storage,
      claudeText({
        timezone: 'UTC',
        coverage: { from: '2026-12-14', to: '2026-12-20' },
        daily_by_model: [{ date: '2026-12-14', model: 'model-a', total_tokens: 1 }]
      })
    )
    assert.equal(timezone.ok, false)
    assert.equal(timezone.code, 'timezone_conflict')
    assert.ok(timezone.model.notice?.text.includes('Timezone'))
    assert.deepEqual(timezone.model.dataset, before)
    assert.equal(JSON.stringify(storage.data.get(DATASET_STORAGE_KEY)), storedBefore)
  })

  test('bad input leaves the existing data and storage unchanged', async () => {
    const storage = new FakeStorage()
    const seeded = await importPanelText(initialModel(), storage, claudeText())
    assert.ok(seeded.ok)
    const before = clone(seeded.model.dataset)
    const storedBefore = JSON.stringify(storage.data.get(DATASET_STORAGE_KEY))

    const badInputs = [
      JSON.stringify({
        agent: 'claude-code',
        timezone: TZ,
        coverage: { from: '2026-11-30', to: '2026-12-06' },
        summary: { total_tokens: 999999 }
      }),
      claudeText({
        coverage: { from: '2026-11-30', to: '2026-12-06' },
        daily_by_model: [{ date: '2026-02-30', model: 'model-a', total_tokens: 5 }]
      }),
      claudeText({
        coverage: { from: '2026-11-30', to: '2026-12-06' },
        daily_by_model: [{ date: '2026-11-30', model: 'model-a', total_tokens: -5 }]
      }),
      claudeText({
        coverage: { from: '2026-11-30', to: '2026-12-06' },
        daily_by_model: [{ date: '2026-11-30', model: 'model-a', total_tokens: 1.5 }]
      }),
      claudeText({
        coverage: { from: '2026-11-30', to: '2026-12-06' },
        daily_by_model: [
          { date: '2026-11-30', model: '<img src=x onerror=alert(1)>', total_tokens: 5 }
        ]
      }),
      `{"agent":"claude-code","timezone":"${TZ}"` + 'x'.repeat(3 * 1024 * 1024)
    ]
    let model = seeded.model
    for (const bad of badInputs) {
      const result = await importPanelText(model, storage, bad)
      assert.equal(result.ok, false)
      assert.ok(result.model.notice)
      assert.equal(result.model.notice?.kind, 'error')
      model = result.model
      assert.deepEqual(model.dataset, before)
    }
    assert.equal(JSON.stringify(storage.data.get(DATASET_STORAGE_KEY)), storedBefore)
  })
})

describe('storage failures and clearing', () => {
  test('a failed write leaves no half dataset in memory or storage', async () => {
    const storage = new FakeStorage()
    const seeded = await importPanelText(initialModel(), storage, claudeText())
    assert.ok(seeded.ok)
    const before = clone(seeded.model.dataset)

    storage.failMode = { kind: 'onceAfterPartialWrite' }
    const failed = await importPanelText(
      seeded.model,
      storage,
      claudeText({
        coverage: { from: '2026-11-30', to: '2026-12-13' },
        daily_by_model: [{ date: '2026-11-30', model: 'model-a', total_tokens: 999 }]
      })
    )
    assert.equal(failed.ok, false)
    assert.equal(failed.code, 'storage_failed')
    assert.ok(failed.model.notice?.kind === 'error')
    assert.ok(failed.model.notice?.text.includes('Existing data was kept'))
    assert.deepEqual(failed.model.dataset, before)

    const reopened = await loadPanelModel(storage)
    assert.deepEqual(reopened.dataset, before)
    assert.equal(datasetTotalTokens(reopened.dataset), 150)
  })

  test('a first import that fails after a partial write leaves no dataset', async () => {
    const storage = new FakeStorage()
    storage.failMode = { kind: 'onceAfterPartialWrite' }
    const failed = await importPanelText(initialModel(), storage, claudeText())
    assert.equal(failed.ok, false)
    assert.equal(failed.code, 'storage_failed')
    assert.equal(failed.model.dataset.sources.length, 0)
    assert.equal(storage.data.has(DATASET_STORAGE_KEY), false)
    const reopened = await loadPanelModel(storage)
    assert.equal(reopened.dataset.sources.length, 0)
  })

  test('a quota failure reports the storage limit and keeps existing data', async () => {
    const storage = new FakeStorage()
    const seeded = await importPanelText(initialModel(), storage, claudeText())
    assert.ok(seeded.ok)
    storage.failMode = { kind: 'quota' }
    const failed = await importPanelText(
      seeded.model,
      storage,
      claudeText({
        coverage: { from: '2026-11-30', to: '2026-12-13' },
        daily_by_model: [{ date: '2026-11-30', model: 'model-a', total_tokens: 999 }]
      })
    )
    assert.equal(failed.ok, false)
    assert.equal(failed.code, 'storage_failed')
    assert.ok(failed.model.notice?.text.includes('size limit'))
    assert.equal(datasetTotalTokens(failed.model.dataset), 150)
    storage.failMode = null
    const reopened = await loadPanelModel(storage)
    assert.equal(datasetTotalTokens(reopened.dataset), 150)
  })

  test('clear removes all plugin data; a failed clear keeps it', async () => {
    const storage = new FakeStorage()
    const seeded = await importPanelText(initialModel(), storage, claudeText())
    assert.ok(seeded.ok)

    storage.failMode = { kind: 'delete' }
    const failedClear = await clearPanelData(seeded.model, storage)
    assert.equal(failedClear.ok, false)
    assert.equal(failedClear.model.dataset.sources.length, 1)
    assert.ok(failedClear.model.notice?.kind === 'error')

    storage.failMode = null
    const cleared = await clearPanelData(failedClear.model, storage)
    assert.ok(cleared.ok)
    assert.equal(cleared.model.dataset.sources.length, 0)
    assert.equal(storage.data.has(DATASET_STORAGE_KEY), false)
    const reopened = await loadPanelModel(storage)
    assert.deepEqual(reopened.dataset as GalaxyDataset, { formatVersion: 1, sources: [] })
  })

  test('read failures start empty with an error notice', async () => {
    const storage = new FakeStorage()
    storage.failMode = { kind: 'read' }
    const loaded = await loadPanelModel(storage)
    assert.equal(loaded.dataset.sources.length, 0)
    assert.ok(loaded.notice?.kind === 'error')
  })

  test('clear button stays visible when auto data failed and there is no manual data', () => {
    const empty = initialModel()
    assert.equal(shouldShowClearData(empty), false)
    const failed = {
      ...empty,
      localUsage: {
        ...initialLocalLoadingSnapshot(),
        reading: false,
        autoStateError: 'storage_invalid' as const
      }
    }
    assert.equal(shouldShowClearData(failed), true)
    const storageFailed = {
      ...empty,
      localUsage: {
        ...initialLocalLoadingSnapshot(),
        reading: false,
        autoStateError: 'storage_failed' as const
      }
    }
    assert.equal(shouldShowClearData(storageFailed), true)
  })

  test('a lost clear response shows what storage holds and does not say data was kept', async () => {
    const storage = new FakeStorage()
    const seeded = await importPanelText(initialModel(), storage, claudeText())
    assert.ok(seeded.ok)
    await storage.delete(DATASET_STORAGE_KEY)
    const cleared = await modelAfterUnconfirmedClear(storage)
    assert.equal(cleared.dataset.sources.length, 0)
    assert.equal(cleared.insights, null)
    assert.match(cleared.notice?.text ?? '', /Cleared/)
    assert.equal((cleared.notice?.text ?? '').includes('Existing data was kept'), false)
    assert.equal((cleared.notice?.text ?? '').includes('已保留'), false)

    const again = await importPanelText(initialModel(), storage, claudeText())
    assert.ok(again.ok)
    const kept = await modelAfterUnconfirmedClear(storage)
    assert.equal(kept.dataset.sources.length, 1)
    assert.equal(datasetTotalTokens(kept.dataset), 150)
    assert.equal((kept.notice?.text ?? '').includes('Existing data was kept'), false)
    assert.equal((kept.notice?.text ?? '').includes('已保留'), false)
  })
})
