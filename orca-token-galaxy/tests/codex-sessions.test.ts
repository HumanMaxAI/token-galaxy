import { assert, describe, test } from 'orca/testing'
import { fileURLToPath } from 'node:url'
import { readAutoState } from '../src/data/auto-usage'
import {
  MemoryStorage,
  aggregateByDateModel,
  jsonLines,
  makeBackend,
  makeTempDir,
  pythonCollectTotals,
  removeDir,
  removeFile,
  totalRows,
  writeTextFile,
  TZ
} from './helpers'

function meta(
  timestamp: string,
  payload: { id: string; model: string; forked_from_id?: string }
): Record<string, unknown> {
  return {
    type: 'session_meta',
    timestamp,
    payload: { ...payload, model_provider: 'openai' }
  }
}

function tokenEvent(
  timestamp: string,
  total: number,
  last: number,
  model?: string
): Record<string, unknown> {
  const line: Record<string, unknown> = {
    type: 'event_msg',
    timestamp,
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: {
          input_tokens: total,
          cached_input_tokens: 0,
          output_tokens: 0,
          total_tokens: total
        },
        last_token_usage: {
          input_tokens: last,
          cached_input_tokens: 0,
          output_tokens: 0,
          total_tokens: last
        }
      }
    }
  }
  if (model) line.model = model
  return line
}

function rowsTotal(rows: Array<{ totalTokens: number }>): number {
  return rows.reduce((sum, row) => sum + row.totalTokens, 0)
}

async function rowsFrom(storage: MemoryStorage) {
  const read = await readAutoState(storage)
  assert.equal(read.ok, true)
  return read.ok && read.state ? read.state.rows : []
}

describe('Codex multi-session_meta subagent files and split sessions', () => {
  test('child file keeps its first session_meta identity and fork, counts parent 3 + child 2 = 5 without duplicates', async () => {
    const home = makeTempDir()
    try {
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-parent.jsonl',
        jsonLines([
          meta('2026-12-29T00:00:00Z', { id: 'parent-session', model: 'gpt-parent' }),
          tokenEvent('2026-12-29T01:00:00Z', 100, 100),
          tokenEvent('2026-12-29T01:10:00Z', 200, 100),
          tokenEvent('2026-12-29T01:20:00Z', 300, 100)
        ])
      )
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-child.jsonl',
        jsonLines([
          meta('2026-12-29T02:00:00Z', {
            id: 'child-session',
            model: 'gpt-child',
            forked_from_id: 'parent-session'
          }),
          // Replayed parent metadata after the child's own first line.
          meta('2026-12-29T02:00:00Z', { id: 'parent-session', model: 'gpt-parent' }),
          // Replayed parent event (same identity as the parent's first event).
          tokenEvent('2026-12-29T01:00:00Z', 100, 100),
          // Child's own two new events; no turn_context, so first-meta model
          // gpt-child must not be overwritten by the replayed parent metadata.
          tokenEvent('2026-12-29T02:10:00Z', 400, 300),
          tokenEvent('2026-12-29T02:20:00Z', 500, 100)
        ])
      )
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'ok')
      const rows = await rowsFrom(storage)
      assert.equal(totalRows(rows), 700)
      assert.equal(
        rows.reduce((sum, row) => sum + (row.calls ?? 0), 0),
        5
      )
      assert.equal(rowsTotal(rows.filter((row) => row.model === 'gpt-parent')), 300)
      assert.equal(rowsTotal(rows.filter((row) => row.model === 'gpt-child')), 400)

      const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
      const python = pythonCollectTotals(repoRoot, home, TZ)
      assert.deepEqual(
        aggregateByDateModel(rows),
        Object.fromEntries(
          Object.entries(python.codex).map(([key, total]) => [
            `codex|${key}`,
            total
          ])
        )
      )
    } finally {
      removeDir(home)
    }
  })

  test('deleting the parent keeps saved total stable and a fresh scan does not count the replay', async () => {
    const home = makeTempDir()
    try {
      const parentPath = writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-parent.jsonl',
        jsonLines([
          meta('2026-12-29T00:00:00Z', { id: 'parent-delete', model: 'gpt-parent' }),
          tokenEvent('2026-12-29T01:00:00Z', 100, 100),
          tokenEvent('2026-12-29T01:10:00Z', 200, 100),
          tokenEvent('2026-12-29T01:20:00Z', 300, 100)
        ])
      )
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-child.jsonl',
        jsonLines([
          meta('2026-12-29T02:00:00Z', {
            id: 'child-delete',
            model: 'gpt-child',
            forked_from_id: 'parent-delete'
          }),
          meta('2026-12-29T02:00:00Z', { id: 'parent-delete', model: 'gpt-parent' }),
          tokenEvent('2026-12-29T01:00:00Z', 100, 100),
          tokenEvent('2026-12-29T02:10:00Z', 400, 300),
          tokenEvent('2026-12-29T02:20:00Z', 500, 100)
        ])
      )
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const first = await backend.handleRefresh({}, null)
      assert.equal(first.status, 'ok')
      assert.equal(totalRows(await rowsFrom(storage)), 700)

      removeFile(parentPath)
      const second = await backend.handleRefresh({}, null)
      assert.equal(second.status, 'ok')
      assert.equal(totalRows(await rowsFrom(storage)), 700)

      // Fresh scan with only the orphaned child file: forked sessions with
      // session entirely, so replaying parent events cannot add anything.
      const freshStorage = new MemoryStorage()
      const fresh = makeBackend(home, freshStorage)
      const freshResult = await fresh.backend.handleRefresh({}, null)
      assert.equal(freshResult.status, 'no_records')
      assert.equal(totalRows(await rowsFrom(freshStorage)), 0)
    } finally {
      removeDir(home)
    }
  })

  test('one session split across two files counts both files', async () => {
    const home = makeTempDir()
    try {
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-split-1.jsonl',
        jsonLines([
          meta('2026-12-29T00:00:00Z', { id: 'split-session', model: 'gpt-split' }),
          tokenEvent('2026-12-29T01:00:00Z', 100, 100),
          tokenEvent('2026-12-29T01:10:00Z', 200, 100)
        ])
      )
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-split-2.jsonl',
        jsonLines([
          meta('2026-12-29T02:00:00Z', { id: 'split-session', model: 'gpt-split' }),
          tokenEvent('2026-12-29T02:10:00Z', 300, 100),
          tokenEvent('2026-12-29T02:20:00Z', 400, 100)
        ])
      )
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'ok')
      const rows = await rowsFrom(storage)
      assert.equal(totalRows(rows), 400)
      assert.equal(
        rows.reduce((sum, row) => sum + (row.calls ?? 0), 0),
        4
      )
      const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
      const python = pythonCollectTotals(repoRoot, home, TZ)
      assert.deepEqual(
        aggregateByDateModel(rows),
        Object.fromEntries(
          Object.entries(python.codex).map(([key, total]) => [
            `codex|${key}`,
            total
          ])
        )
      )
    } finally {
      removeDir(home)
    }
  })

  test('a malformed self-forked file sharing a session id does not drop another file usage', async () => {
    const home = makeTempDir()
    try {
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-good.jsonl',
        jsonLines([
          meta('2026-12-29T00:00:00Z', { id: 'shared-session', model: 'gpt-good' }),
          tokenEvent('2026-12-29T01:00:00Z', 100, 100)
        ])
      )
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-bad.jsonl',
        jsonLines([
          meta('2026-12-29T02:00:00Z', {
            id: 'shared-session',
            model: 'gpt-bad',
            forked_from_id: 'shared-session'
          }),
          tokenEvent('2026-12-29T02:10:00Z', 200, 100)
        ])
      )
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'ok')
      const rows = await rowsFrom(storage)
      assert.equal(totalRows(rows), 100)
      assert.equal(
        rows.reduce((sum, row) => sum + (row.calls ?? 0), 0),
        1
      )
    } finally {
      removeDir(home)
    }
  })
})
