import { assert, describe, test } from 'orca/testing'
import { spawnSync } from 'node:child_process'
import { mkdirSync, realpathSync } from 'node:fs'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import {
  AUTO_INDEX_KEY,
  AUTO_COUNT_KEYS,
  AUTO_SHARD_PREFIX,
  MANUAL_DATASET_KEY,
  autoKeysInDeleteOrder,
  isAutoKey,
  readAutoState,
  totalTokensOf
} from '../src/data/auto-usage'
import { initialModel, loadPanelModel, shouldShowClearData } from '../src/panel/controller'
import { initialLocalLoadingSnapshot } from '../src/panel/local-usage'
import { emptyDataset, importUsageJson } from '../src/data/import'
import {
  claudeAssistant,
  codexLines,
  deepseekLine,
  FIXED_NOW,
  MemoryStorage,
  TZ,
  aggregateByDateModel,
  autoRowsFromStorage,
  chmodNoAccess,
  clone,
  currentUid,
  exists,
  hasZstdCli,
  jsonLines,
  linkFile,
  makeBackend,
  makeBombFile,
  makeTempDir,
  pythonCollectTotals,
  readBytes,
  removeFile,
  removeDir,
  restoreMode,
  snapshotTree,
  totalRows,
  writeBytesFile,
  writeCompressedFile,
  writeRepeatedBytes,
  writeTextFile
} from './helpers'
import { fsActivity, resetFsActivity } from '../src/worker/fs-access'
import { DEFAULT_LIMITS, REQUEST_TIMEOUT_MS } from '../src/worker/limits'

function seedBasicHome(home: string): void {
  writeTextFile(
    home,
    '.claude/projects/proj-a/11111111-1111-1111-1111-111111111111.jsonl',
    jsonLines([
      claudeAssistant({
        id: 'msg-a',
        requestId: 'req-a',
        timestamp: '2026-12-29T01:00:00Z',
        model: 'claude-sonnet-4-6',
        input: 100,
        cacheRead: 10,
        cacheWrite: 5,
        output: 20
      }),
      claudeAssistant({
        id: 'msg-b',
        requestId: 'req-b',
        timestamp: '2026-12-28T16:30:00Z',
        model: 'claude-sonnet-4-6',
        input: 50,
        cacheRead: 0,
        cacheWrite: 0,
        output: 10
      }),
      claudeAssistant({
        id: 'msg-c',
        requestId: 'req-c',
        timestamp: '2026-12-28T01:00:00Z',
        model: 'claude-opus-4-7',
        input: 30,
        cacheRead: 0,
        cacheWrite: 0,
        output: 20
      })
    ])
  )
  writeTextFile(
    home,
    '.codex/sessions/2026/12/29/rollout-codex-1.jsonl',
    codexLines({
      id: 'codex-session-1',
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
          timestamp: '2026-12-29T02:00:00Z',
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
  writeTextFile(
    home,
    '.dsh/sessions/ws1/sess1/session.v2.jsonl',
    jsonLines([
      deepseekLine({
        time: Date.parse('2026-12-29T03:00:00Z'),
        model: 'deepseek/deepseek-flash',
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
  )
}

describe('worker synthetic reader', () => {
  test('reads the three sources, caches unchanged files and survives restart', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      const opened: string[] = []
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage, {
        hooks: { beforeOpen: (filePath) => { opened.push(filePath) } }
      })
      const first = await backend.handleRefresh({}, null)
      assert.equal(first.status, 'ok')
      assert.equal(first.counts.filesRead, 3)
      assert.equal(opened.length, 3)
      const rows = autoRowsFromStorage(storage)
      assert.equal(rows.length, 5)
      assert.deepEqual(aggregateByDateModel(rows), {
        'claude-code|2026-12-28|claude-opus-4-7': 50,
        'claude-code|2026-12-29|claude-sonnet-4-6': 195,
        'codex|2026-12-29|gpt-6.2-sol': 180,
        'deepseek|2026-12-28|deepseek-v4-pro': 45,
        'deepseek|2026-12-29|deepseek-flash': 155
      })
      assert.equal(totalRows(rows), 625)
      opened.length = 0
      const second = await backend.handleRefresh({}, null)
      assert.equal(second.status, 'ok')
      assert.equal(second.counts.filesRead, 0)
      assert.equal(second.counts.filesCached, 3)
      assert.equal(opened.length, 0)
      assert.deepEqual(autoRowsFromStorage(storage), rows)

      // Restart: fresh backend, same storage, cache is gone and files are read again.
      opened.length = 0
      const restarted = makeBackend(home, storage, {
        hooks: { beforeOpen: (filePath) => { opened.push(filePath) } }
      })
      const third = await restarted.backend.handleRefresh({}, null)
      assert.equal(third.status, 'ok')
      assert.equal(third.counts.filesRead, 3)
      assert.equal(opened.length, 3)
      assert.equal(totalRows(autoRowsFromStorage(storage)), 625)
      const state = await readAutoState(storage)
      assert.equal(state.ok, true)
      if (state.ok && state.state) {
        assert.equal(state.state.index.timezone, TZ)
        assert.equal(totalTokensOf(state.state.rows), 625)
      }
    } finally {
      removeDir(home)
    }
  })

  test('no records is a valid empty state', async () => {
    const home = makeTempDir()
    try {
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'no_records')
      assert.equal(result.counts.filesRead, 0)
      assert.equal(result.counts.rootsMissing, 5)
      assert.deepEqual(autoRowsFromStorage(storage), [])
    } finally {
      removeDir(home)
    }
  })

  test('Windows is declared unsupported before opening any file', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage, { platform: 'win32' })
      resetFsActivity()
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'unsupported')
      const activity = fsActivity()
      assert.equal(activity.calls, 0)
      assert.equal(activity.opens, 0)
      assert.equal(storage.data.size, 0)
    } finally {
      removeDir(home)
    }
  })

  test('cleaned record files never shrink saved auto history (manual 100 keeps auto 120)', async () => {
    const home = makeTempDir()
    try {
      const claudePath = writeTextFile(
        home,
        '.claude/projects/proj/11111111-1111-1111-1111-111111111111.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'msg-120',
            timestamp: '2026-12-29T01:00:00Z',
            model: 'claude-sonnet-4-6',
            input: 120,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      const storage = new MemoryStorage()
      // Existing 0.5.0 manual dataset stored under its own key.
      const manualDataset = {
        formatVersion: 1,
        sources: [
          {
            sourceId: 'manual-source',
            agent: 'claude-code',
            timezone: TZ,
            coverage: { from: '2026-12-29', to: '2026-12-29' },
            rows: [{ date: '2026-12-29', model: 'claude-opus-4-7', totalTokens: 100 }]
          }
        ]
      }
      await storage.set('token-galaxy.dataset.v1', manualDataset)
      const { backend } = makeBackend(home, storage)
      const first = await backend.handleRefresh({}, null)
      assert.equal(first.status, 'ok')
      assert.equal(totalRows(autoRowsFromStorage(storage)), 120)
      assert.deepEqual(await storage.get('token-galaxy.dataset.v1'), manualDataset)

      removeFile(claudePath)
      const second = await backend.handleRefresh({}, null)
      assert.equal(second.status, 'ok')
      assert.equal(totalRows(autoRowsFromStorage(storage)), 120)
      assert.deepEqual(await storage.get('token-galaxy.dataset.v1'), manualDataset)
    } finally {
      removeDir(home)
    }
  })

  test('refresh never changes synthetic HOME files, metadata or modes', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      const before = snapshotTree(home)
      const { backend } = makeBackend(home)
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'ok')
      const after = snapshotTree(home)
      assert.deepEqual(after, before)
    } finally {
      removeDir(home)
    }
  })
})

function rawClaude(usageJson: string, timestampJson = '"2026-12-29T01:00:00Z"'): string {
  return `{"type":"assistant","timestamp":${timestampJson},"message":{"id":"raw-bad","model":"claude-sonnet-4-6","usage":${usageJson}}}`
}

describe('fixed directories and environment variables', () => {
  test('credentials, settings, sqlite, tool results and third-party jsonl are never opened; env dirs are ignored', async () => {
    const home = makeTempDir()
    const alt = makeTempDir()
    const savedEnv: Record<string, string | undefined> = {}
    try {
      seedBasicHome(home)
      seedBasicHome(alt)
      const sensitive = [
        '.claude/auth.json',
        '.claude/.credentials.json',
        '.claude/projects/proj-a/tool-results/x.txt',
        '.claude/projects/proj-a/vercel-plugin/skill-injections.jsonl',
        '.claude/projects/proj-a/third-party.jsonl',
        '.codex/auth.json',
        '.codex/.credentials.yaml',
        '.codex/history.jsonl',
        '.codex/session_index.jsonl',
        '.codex/state_5.sqlite',
        '.dsh/auth.json',
        '.dsh/.credentials.json',
        '.dsh/history.jsonl'
      ]
      for (const relative of sensitive) {
        writeTextFile(home, relative, '{"secret":"not usage"}\n')
      }
      for (const key of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'DSH_HOME']) {
        savedEnv[key] = process.env[key]
      }
      process.env.CLAUDE_CONFIG_DIR = `${alt}/.claude`
      process.env.CODEX_HOME = `${alt}/.codex`
      process.env.XDG_CONFIG_HOME = `${alt}/.config`
      process.env.DSH_HOME = `${alt}/.dsh`
      const opened: string[] = []
      const storage = new MemoryStorage()
      const realHome = realpathSync(home)
      const { backend } = makeBackend(home, storage, {
        hooks: { beforeOpen: (filePath) => { opened.push(filePath) } }
      })
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'ok')
      assert.equal(opened.length, 3)
      for (const filePath of opened) {
        assert.ok(filePath.startsWith(realHome), filePath)
        assert.ok(!filePath.startsWith(alt), filePath)
      }
      for (const relative of sensitive) {
        assert.ok(!opened.some((filePath) => filePath.endsWith(`/${relative}`)), relative)
      }
      assert.equal(totalRows(autoRowsFromStorage(storage)), 625)
    } finally {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      removeDir(home)
      removeDir(alt)
    }
  })
})

describe('links, special files and replacement races', () => {
  test('a linked root is read, while links below a root and sibling evil roots are skipped', async () => {
    const home = makeTempDir()
    const real = makeTempDir()
    try {
      mkdirSafe(real, 'proj')
      writeTextFile(
        `${real}`,
        'proj/11111111-1111-1111-1111-111111111111.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'linked-root',
            timestamp: '2026-12-29T01:00:00Z',
            input: 100,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      const claudeProjects = `${home}/.claude/projects`
      mkdirSyncSafe(`${home}/.claude`)
      linkFile(real, claudeProjects)
      mkdirSyncSafe(`${home}/.config/claude`)
      linkFile(real, `${home}/.config/claude/projects`)
      const opened: string[] = []
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage, {
        hooks: { beforeOpen: (filePath) => { opened.push(filePath) } }
      })
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'ok')
      assert.equal(totalRows(autoRowsFromStorage(storage)), 100)
      assert.equal(opened.length, 1)
      assert.equal(result.counts.rootsFound, 1)
    } finally {
      removeDir(home)
      removeDir(real)
    }
  })

  test('file links, directory links, FIFO, socket, directory named .jsonl and sibling sessions-evil are skipped', async () => {
    const home = makeTempDir()
    const outside = makeTempDir()
    let server: any = null
    try {
      seedBasicHome(home)
      const project = `${home}/.claude/projects/proj-a`
      const target = writeTextFile(
        outside,
        'target.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'secret-target',
            timestamp: '2026-12-29T01:00:00Z',
            input: 999,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      const fileLink = `${project}/22222222-2222-2222-2222-222222222222.jsonl`
      linkFile(target, fileLink)
      const outsideProject = `${outside}/proj-link`
      writeTextFile(
        outside,
        'proj-link/33333333-3333-3333-3333-333333333333.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'dir-link',
            timestamp: '2026-12-29T01:00:00Z',
            input: 777,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      linkFile(outsideProject, `${home}/.claude/projects/proj-linked`)
      const fifoPath = `${project}/44444444-4444-4444-4444-444444444444.jsonl`
      const mkfifo = spawnSync('/usr/bin/mkfifo', [fifoPath])
      assert.equal(mkfifo.status, 0)
      const socketPath = `${project}/55555555-5555-5555-5555-555555555555.jsonl`
      server = createServer()
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(socketPath, () => resolve())
      })
      const dirJsonl = `${project}/66666666-6666-6666-6666-666666666666.jsonl`
      mkdirSafe(dirJsonl)
      writeTextFile(
        home,
        '.codex/sessions-evil/2026/12/29/rollout-evil.jsonl',
        codexLines({
          id: 'evil-sibling',
          events: [
            {
              timestamp: '2026-12-29T01:00:00Z',
              total: { input_tokens: 800, output_tokens: 0, total_tokens: 800 },
              last: { input_tokens: 800, output_tokens: 0, total_tokens: 800 }
            }
          ]
        })
      )
      const opened: string[] = []
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage, {
        hooks: { beforeOpen: (filePath) => { opened.push(filePath) } }
      })
      const started = Date.now()
      const result = await backend.handleRefresh({}, null)
      assert.ok(Date.now() - started < 5000)
      assert.equal(result.status, 'ok')
      assert.equal(totalRows(autoRowsFromStorage(storage)), 625)
      assert.ok(!opened.includes(target))
      assert.ok(!opened.includes(fileLink))
      assert.ok(!opened.includes(fifoPath))
      assert.ok(!opened.includes(socketPath))
      assert.ok(opened.every((filePath) => !filePath.includes('sessions-evil')))
    } finally {
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()))
      }
      removeDir(home)
      removeDir(outside)
    }
  })

  test('a file replaced by a symlink between lstat and open is not read through the link', async () => {
    const home = makeTempDir()
    const outside = makeTempDir()
    try {
      const valid = writeTextFile(
        home,
        '.claude/projects/proj/11111111-1111-1111-1111-111111111111.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'valid',
            timestamp: '2026-12-29T01:00:00Z',
            input: 100,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      const racy = writeTextFile(
        home,
        '.claude/projects/proj/22222222-2222-2222-2222-222222222222.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'racy',
            timestamp: '2026-12-29T01:00:00Z',
            input: 200,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      const target = writeTextFile(
        outside,
        'race-target.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'target',
            timestamp: '2026-12-29T01:00:00Z',
            input: 999,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      const opened: string[] = []
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage, {
        hooks: {
          beforeOpen: (filePath) => {
            opened.push(filePath)
            if (filePath.endsWith('22222222-2222-2222-2222-222222222222.jsonl')) {
              removeFile(racy)
              linkFile(target, racy)
            }
          }
        }
      })
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'partial')
      assert.equal(totalRows(autoRowsFromStorage(storage)), 100)
      assert.ok(!opened.includes(target))
      assert.ok(exists(valid))
    } finally {
      removeDir(home)
      removeDir(outside)
    }
  })

  test('a root that resolves to HOME itself is skipped', async () => {
    const home = makeTempDir()
    try {
      writeTextFile(
        home,
        'proj/11111111-1111-1111-1111-111111111111.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'home-root',
            timestamp: '2026-12-29T01:00:00Z',
            input: 100,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      mkdirSyncSafe(`${home}/.claude`)
      linkFile(home, `${home}/.claude/projects`)
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'no_records')
      assert.ok(result.counts.rootsSkipped >= 1)
      assert.equal(totalRows(autoRowsFromStorage(storage)), 0)
    } finally {
      removeDir(home)
    }
  })
})

function mkdirSafe(dir: string, sub = ''): void {
  const full = sub ? `${dir}/${sub}` : dir
  mkdirSyncSafe(full)
}

function mkdirSyncSafe(path: string): void {
  mkdirSync(path, { recursive: true })
}

describe('streaming limits and robustness', () => {
  test('default limits match the documented defaults', () => {
    assert.equal(DEFAULT_LIMITS.maxLineBytes, 32 * 1024 * 1024)
    assert.equal(DEFAULT_LIMITS.maxFileBytes, 2 * 1024 * 1024 * 1024)
    assert.equal(DEFAULT_LIMITS.maxZstdWindowLog, 27)
    assert.equal(DEFAULT_LIMITS.maxFilesPerSource, 50_000)
    assert.equal(DEFAULT_LIMITS.maxEntriesPerSource, 100_000)
    assert.equal(DEFAULT_LIMITS.maxRecordsPerSource, 1_000_000)
    assert.equal(DEFAULT_LIMITS.maxDecompressedPerRefresh, 16 * 1024 * 1024 * 1024)
    assert.equal(DEFAULT_LIMITS.maxRefreshMs, 90_000)
    assert.equal(REQUEST_TIMEOUT_MS, 120_000)
  })

  test('a 512 MB zstd bomb stops at a lowered 64 MiB file cap with low memory growth', async () => {
    const home = makeTempDir()
    try {
      await makeBombFile(
        `${home}/.codex/sessions/2026/12/29/rollout-bomb.jsonl.zst`,
        512 * 1024 * 1024
      )
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-ok.jsonl',
        codexLines({
          id: 'ok-after-bomb',
          events: [
            {
              timestamp: '2026-12-29T01:00:00Z',
              total: { input_tokens: 100, output_tokens: 0, total_tokens: 100 },
              last: { input_tokens: 100, output_tokens: 0, total_tokens: 100 }
            }
          ]
        })
      )
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage, {
        limits: { maxFileBytes: 64 * 1024 * 1024 }
      })
      const before = process.memoryUsage()
      const result = await backend.handleRefresh({}, null)
      const after = process.memoryUsage()
      const growth =
        after.heapUsed + after.arrayBuffers - (before.heapUsed + before.arrayBuffers)
      assert.ok(growth < 200 * 1024 * 1024, `memory growth ${growth}`)
      assert.equal(result.status, 'ok')
      assert.ok(result.counts.filesOversized >= 1)
      assert.equal(totalRows(autoRowsFromStorage(storage)), 100)
    } finally {
      removeDir(home)
    }
  })

  test('a 100 MB file with no newline is discarded, later files still count', async () => {
    const home = makeTempDir()
    try {
      writeRepeatedBytes(
        home,
        '.codex/sessions/2026/12/29/rollout-huge.jsonl',
        100 * 1024 * 1024,
        65
      )
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-normal.jsonl',
        codexLines({
          id: 'after-huge',
          events: [
            {
              timestamp: '2026-12-29T01:00:00Z',
              total: { input_tokens: 100, output_tokens: 0, total_tokens: 100 },
              last: { input_tokens: 100, output_tokens: 0, total_tokens: 100 }
            }
          ]
        })
      )
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const before = process.memoryUsage()
      const result = await backend.handleRefresh({}, null)
      const after = process.memoryUsage()
      const growth =
        after.heapUsed + after.arrayBuffers - (before.heapUsed + before.arrayBuffers)
      assert.ok(growth < 200 * 1024 * 1024, `memory growth ${growth}`)
      assert.equal(result.status, 'ok')
      assert.ok(result.counts.linesSkipped >= 1)
      assert.equal(totalRows(autoRowsFromStorage(storage)), 100)
    } finally {
      removeDir(home)
    }
  })

  test('deeply nested JSON, truncated zstd, half last line and U+2028 do not crash', async () => {
    const home = makeTempDir()
    try {
      const deepLine = '['.repeat(2_000_000) + ']'.repeat(2_000_000)
      const u2028Line = claudeAssistant({
        id: 'u2028',
        timestamp: '2026-12-29T01:00:00Z',
        model: 'claude-sonnet-4-6',
        input: 100,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0
      })
      ;(u2028Line.message as Record<string, unknown>).content = 'before\u2028after'
      writeTextFile(
        home,
        '.claude/projects/proj/11111111-1111-1111-1111-111111111111.jsonl',
        `${deepLine}\n${JSON.stringify(u2028Line)}\n{"type":"assistant","timestamp":"2026-12-29T01:00:00Z","message":`
      )
      const goodCodex = codexLines({
        id: 'good-after-truncated',
        events: [
          {
            timestamp: '2026-12-29T01:00:00Z',
            total: { input_tokens: 50, output_tokens: 0, total_tokens: 50 },
            last: { input_tokens: 50, output_tokens: 0, total_tokens: 50 }
          }
        ]
      })
      const compressed = writeCompressedFile(
        home,
        '.codex/sessions/2026/12/29/rollout-truncated.jsonl.zst',
        goodCodex
      )
      const bytes = readBytes(compressed)
      writeBytesFile(
        home,
        '.codex/sessions/2026/12/29/rollout-truncated.jsonl.zst',
        bytes.subarray(0, Math.max(1, Math.floor(bytes.length / 2)))
      )
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-good.jsonl',
        goodCodex
      )
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'partial')
      const rows = autoRowsFromStorage(storage)
      assert.equal(
        rows.find((row) => row.source === 'claude-code')?.totalTokens,
        100
      )
      assert.equal(rows.find((row) => row.source === 'codex')?.totalTokens, 50)
      assert.ok(result.counts.linesSkipped >= 1)
      assert.ok(result.counts.filesUnreadable >= 1)
    } finally {
      removeDir(home)
    }
  })

  test('cancellation and timeout leave storage byte-for-byte unchanged', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      const storage = new MemoryStorage()
      const first = makeBackend(home, storage)
      assert.equal((await first.backend.handleRefresh({}, null)).status, 'ok')
      const baseline = storage.serialized()

      // Add a new file so a scan has work to do, then cancel during open.
      writeTextFile(
        home,
        '.claude/projects/proj-a/77777777-7777-7777-7777-777777777777.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'new',
            timestamp: '2026-12-29T02:00:00Z',
            input: 300,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      const controller = new AbortController()
      const second = makeBackend(home, storage, {
        hooks: { beforeOpen: () => { controller.abort() } }
      })
      const cancelled = await second.backend.handleRefresh({}, controller.signal)
      assert.equal(cancelled.status, 'cancelled')
      assert.equal(storage.serialized(), baseline)

      let clock = FIXED_NOW
      const third = makeBackend(home, storage, {
        now: () => clock,
        limits: { maxRefreshMs: 10 },
        hooks: { beforeOpen: () => { clock += 100 } }
      })
      const timedOut = await third.backend.handleRefresh({}, null)
      assert.equal(timedOut.status, 'partial')
      assert.equal(timedOut.sources?.['claude-code'], 'unreadable')
      assert.equal(storage.serialized(), baseline)
    } finally {
      removeDir(home)
    }
  })
})

describe('per-record validation', () => {
  test('invalid tokens, dates, timezone-less times and malformed lines only add skip counts', async () => {
    const cases: Array<{ name: string; source: 'claude' | 'deepseek' | 'codex'; badLine: string }> = [
      { name: 'negative token', source: 'claude', badLine: rawClaude('{"input_tokens":-1,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":0}') },
      { name: 'fraction token', source: 'claude', badLine: rawClaude('{"input_tokens":1.5,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":0}') },
      { name: 'string token', source: 'claude', badLine: rawClaude('{"input_tokens":"5","cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":0}') },
      { name: 'overflow token', source: 'claude', badLine: rawClaude('{"input_tokens":1e400,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":0}') },
      { name: 'unsafe integer token', source: 'claude', badLine: rawClaude('{"input_tokens":9007199254740993,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":0}') },
      { name: 'future date', source: 'claude', badLine: rawClaude('{"input_tokens":100,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":0}', '"2099-01-01T00:00:00Z"') },
      { name: 'too old date', source: 'claude', badLine: rawClaude('{"input_tokens":100,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":0}', '"1970-01-01T00:00:00Z"') },
      { name: 'no timezone', source: 'claude', badLine: rawClaude('{"input_tokens":100,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":0}', '"2026-12-29T01:00:00"') },
      { name: 'null line', source: 'claude', badLine: 'null' },
      { name: 'array line', source: 'claude', badLine: '[]' },
      { name: 'message string', source: 'claude', badLine: '{"type":"assistant","timestamp":"2026-12-29T01:00:00Z","message":"s"}' },
      { name: 'null usage', source: 'claude', badLine: '{"type":"assistant","timestamp":"2026-12-29T01:00:00Z","message":{"id":"x","model":"m","usage":null}}' },
      { name: 'deepseek time 1e30', source: 'deepseek', badLine: JSON.stringify(deepseekLine({ time: 1e30 })) },
      { name: 'deepseek message string', source: 'deepseek', badLine: JSON.stringify(deepseekLine({ time: Date.parse('2026-12-29T01:00:00Z'), message: 's' })) },
      { name: 'deepseek token -1', source: 'deepseek', badLine: JSON.stringify(deepseekLine({ time: Date.parse('2026-12-29T01:00:00Z'), inputTokens: -1 })) },
      { name: 'codex token -1', source: 'codex', badLine: JSON.stringify({ type: 'event_msg', timestamp: '2026-12-29T01:00:00Z', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: -1, total_tokens: 1 } } } }) }
    ]
    for (const item of cases) {
      const home = makeTempDir()
      try {
        if (item.source === 'claude') {
          writeTextFile(
            home,
            '.claude/projects/proj/11111111-1111-1111-1111-111111111111.jsonl',
            jsonLines([
              claudeAssistant({
                id: 'good',
                timestamp: '2026-12-29T01:00:00Z',
                input: 100,
                cacheRead: 0,
                cacheWrite: 0,
                output: 0
              })
            ]) + item.badLine + '\n'
          )
        } else if (item.source === 'deepseek') {
          writeTextFile(
            home,
            '.dsh/sessions/ws/sess/session.jsonl',
            jsonLines([
              deepseekLine({
                time: Date.parse('2026-12-29T01:00:00Z'),
                totalTokens: 100,
                inputTokens: 100,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                outputTokens: 0
              })
            ]) + item.badLine + '\n'
          )
        } else {
          writeTextFile(
            home,
            '.codex/sessions/2026/12/29/rollout-good.jsonl',
            codexLines({
              id: 'codex-valid',
              events: [
                {
                  timestamp: '2026-12-29T01:00:00Z',
                  total: { input_tokens: 100, output_tokens: 0, total_tokens: 100 },
                  last: { input_tokens: 100, output_tokens: 0, total_tokens: 100 }
                }
              ]
            }) + item.badLine + '\n'
          )
        }
        const storage = new MemoryStorage()
        const { backend } = makeBackend(home, storage)
        const result = await backend.handleRefresh({}, null)
        assert.equal(result.status, 'ok', item.name)
        assert.equal(totalRows(autoRowsFromStorage(storage)), 100, item.name)
        assert.ok(
          result.counts.linesSkipped + result.counts.recordsSkipped >= 1,
          item.name
        )
      } finally {
        removeDir(home)
      }
    }
  })

  test('a fake assistant record inside a user message body is not counted', async () => {
    const home = makeTempDir()
    try {
      const fake = JSON.stringify(
        claudeAssistant({
          id: 'fake',
          timestamp: '2026-12-29T01:00:00Z',
          input: 999999,
          cacheRead: 0,
          cacheWrite: 0,
          output: 0
        })
      )
      writeTextFile(
        home,
        '.claude/projects/proj/11111111-1111-1111-1111-111111111111.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'real',
            timestamp: '2026-12-29T01:00:00Z',
            input: 100,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          }),
          { type: 'user', timestamp: '2026-12-29T01:01:00Z', message: { role: 'user', content: fake } }
        ])
      )
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      await backend.handleRefresh({}, null)
      assert.equal(totalRows(autoRowsFromStorage(storage)), 100)
    } finally {
      removeDir(home)
    }
  })
})

describe('model names and 10,000-name storage', () => {
  test('special names do not crash and invalid names never reach storage or results', async () => {
    const home = makeTempDir()
    try {
      const longName = 'x'.repeat(10_000)
      const fakeHomePath = ['', 'Users', 'someone', 'secret.gguf'].join('/')
      const homeMarker = '/' + 'Users' + '/someone'
      const names = [
        'constructor',
        'toString',
        '__proto__',
        fakeHomePath,
        'arn:aws:bedrock:us-east-1:123456789012:model/private-model',
        '<img onerror=alert(1)>',
        longName
      ]
      writeTextFile(
        home,
        '.claude/projects/proj/11111111-1111-1111-1111-111111111111.jsonl',
        jsonLines(
          names.map((model, index) =>
            claudeAssistant({
              id: `m-${index}`,
              timestamp: '2026-12-29T01:00:00Z',
              model,
              input: 100,
              cacheRead: 0,
              cacheWrite: 0,
              output: 0
            })
          )
        )
      )
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'ok')
      const rows = autoRowsFromStorage(storage)
      assert.equal(totalRows(rows), 700)
      const serialized = storage.serialized()
      const resultText = JSON.stringify(result)
      assert.ok(serialized.includes('constructor'))
      assert.ok(serialized.includes('toString'))
      assert.ok(!serialized.includes(homeMarker))
      assert.ok(!serialized.includes('arn:aws'))
      assert.ok(!serialized.includes('<img'))
      assert.ok(!serialized.includes('x'.repeat(120)))
      assert.ok(!resultText.includes(homeMarker))
      assert.ok(!resultText.includes('<img'))
      const unknown = rows.find((row) => row.model === 'unknown')
      assert.equal(unknown?.totalTokens, 500)
    } finally {
      removeDir(home)
    }
  })

  test('10,000 distinct model names write successfully with the exact total', async () => {
    const home = makeTempDir()
    try {
      const lines: string[] = []
      for (let index = 0; index < 10_000; index++) {
        lines.push(
          JSON.stringify(
            claudeAssistant({
              id: `id-${index}`,
              timestamp: '2026-12-29T01:00:00Z',
              model: `m-${index}`,
              input: 100,
              cacheRead: 0,
              cacheWrite: 0,
              output: 0
            })
          )
        )
      }
      writeTextFile(
        home,
        '.claude/projects/proj/11111111-1111-1111-1111-111111111111.jsonl',
        `${lines.join('\n')}\n`
      )
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'ok')
      const rows = autoRowsFromStorage(storage)
      assert.equal(totalRows(rows), 1_000_000)
      const distinct = new Set(rows.map((row) => row.model))
      assert.ok(distinct.size <= 200)
      assert.ok(distinct.has('unknown'))
      assert.ok(!storage.serialized().includes('m-9999'))
    } finally {
      removeDir(home)
    }
  })
})

describe('LEAK_7f3a never reaches storage or return values', () => {
  test('all error paths and metadata with a marker stay clean', async () => {
    const home = makeTempDir()
    const marker = 'LEAK_7f3a'
    try {
      writeTextFile(
        home,
        `.claude/projects/proj-${marker}/11111111-1111-1111-1111-111111111111.jsonl`,
        jsonLines([
          claudeAssistant({
            id: `msg-${marker}`,
            timestamp: '2026-12-29T01:00:00Z',
            input: 100,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0,
            extra: { title: marker }
          }),
          { type: 'assistant', message: { content: marker } }
        ]) + `not json ${marker}\n`
      )
      writeTextFile(
        home,
        `.codex/sessions/2026/12/29/rollout-${marker}.jsonl`,
        codexLines({
          id: `codex-${marker}`,
          model: 'gpt-6.2-sol',
          events: [
            {
              timestamp: '2026-12-29T01:00:00Z',
              total: { input_tokens: 50, output_tokens: 0, total_tokens: 50 },
              last: { input_tokens: 50, output_tokens: 0, total_tokens: 50 }
            }
          ]
        }) + `bad ${marker}\n`
      )
      writeCompressedFile(
        home,
        `.codex/sessions/2026/12/29/rollout-truncated-${marker}.jsonl.zst`,
        codexLines({
          id: `trunc-${marker}`,
          events: [
            {
              timestamp: '2026-12-29T01:00:00Z',
              total: { input_tokens: 60, output_tokens: 0, total_tokens: 60 },
              last: { input_tokens: 60, output_tokens: 0, total_tokens: 60 }
            }
          ]
        })
      )
      const truncated = `${home}/.codex/sessions/2026/12/29/rollout-truncated-${marker}.jsonl.zst`
      const bytes = readBytes(truncated)
      writeBytesFile(
        home,
        `.codex/sessions/2026/12/29/rollout-truncated-${marker}.jsonl.zst`,
        bytes.subarray(0, Math.max(1, Math.floor(bytes.length / 2)))
      )
      writeTextFile(
        home,
        `.dsh/sessions/dir-${marker}/sess-${marker}/session.jsonl`,
        jsonLines([
          deepseekLine({
            time: Date.parse('2026-12-29T01:00:00Z'),
            model: 'deepseek/phoenix',
            totalTokens: 70,
            inputTokens: 70,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
            message: {
              source: { model: 'deepseek/phoenix' },
              title: marker,
              content: marker
            }
          })
        ])
      )
      const unreadable = writeTextFile(
        home,
        `.claude/projects/proj-${marker}/22222222-2222-2222-2222-222222222222.jsonl`,
        jsonLines([
          claudeAssistant({
            id: `denied-${marker}`,
            timestamp: '2026-12-29T01:00:00Z',
            input: 80,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      chmodNoAccess(unreadable)
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const result = await backend.handleRefresh({}, null)
      const texts = [storage.serialized(), JSON.stringify(result)]
      for (const text of texts) {
        assert.ok(!text.includes(marker))
      }
      assert.equal(totalRows(autoRowsFromStorage(storage)), 220)

      // Storage failure messages also stay out of returned values.
      storage.failSetAt = storage.setCalls + 1
      storage.failureMessage = marker
      const failed = await backend.handleRefresh({}, null)
      assert.equal(failed.status, 'storage_failed')
      assert.ok(!JSON.stringify(failed).includes(marker))
    } finally {
      try {
        restoreMode(`${home}/.claude/projects/proj-${marker}/22222222-2222-2222-2222-222222222222.jsonl`)
      } catch {
        // Ignore cleanup failures.
      }
      removeDir(home)
    }
  })
})

describe('stored fields contain no identifiers', () => {
  test('storage keys and values only use fixed count/version/date/source/model/token/summary fields', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'ok')
      const keys = [...storage.data.keys()]
      for (const key of keys) {
        assert.ok(isAutoKey(key), key)
        if (key !== AUTO_INDEX_KEY) {
          assert.match(key, /^token-galaxy\.auto\.shard\.v1\.\d+\.\d+$/)
        }
      }
      const index = storage.data.get(AUTO_INDEX_KEY) as Record<string, unknown>
      assert.deepEqual(
        Object.keys(index).sort(),
        ['counts', 'formatVersion', 'generation', 'shardCount', 'timezone', 'updatedAt']
      )
      const counts = index.counts as Record<string, unknown>
      assert.deepEqual(Object.keys(counts).sort(), [...AUTO_COUNT_KEYS].sort())
      for (const key of Object.keys(counts)) {
        assert.equal(typeof counts[key], 'number')
      }
      for (const key of keys) {
        if (key === AUTO_INDEX_KEY) continue
        const shard = storage.data.get(key) as { formatVersion: number; rows: unknown[][] }
        assert.deepEqual(Object.keys(shard).sort(), ['formatVersion', 'rows'])
        for (const row of shard.rows) {
          assert.equal(row.length, 9)
          assert.match(String(row[0]), /^\d{4}-\d{2}-\d{2}$/)
          assert.equal(typeof row[1], 'number')
          assert.match(String(row[2]), /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/)
          for (const value of row.slice(3)) assert.equal(typeof value, 'number')
          assert.ok((row[8] as number) >= 0 && (row[8] as number) <= 0xffffff)
        }
      }
      const serialized = storage.serialized()
      for (const forbidden of [
        'proj-a',
        'codex-session-1',
        'msg-a',
        'req-a',
        '11111111-1111-1111-1111-111111111111',
        'session.v2',
        '.jsonl',
        '/Users',
        '/private',
        'file:'
      ]) {
        assert.ok(!serialized.includes(forbidden), forbidden)
      }
    } finally {
      removeDir(home)
    }
  })
})

describe('persistence, failures, clear and 0.5.0 compatibility', () => {
  test('write failure during refresh keeps the old generation complete', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      assert.equal((await backend.handleRefresh({}, null)).status, 'ok')
      const beforeRows = autoRowsFromStorage(storage)
      const beforeIndex = clone(storage.data.get(AUTO_INDEX_KEY) as Record<string, unknown>)
      writeTextFile(
        home,
        '.claude/projects/proj-a/99999999-9999-9999-9999-999999999999.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'new-fail',
            timestamp: '2026-12-29T03:00:00Z',
            input: 400,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      storage.failSetAt = storage.setCalls + 1
      const failed = await backend.handleRefresh({}, null)
      assert.equal(failed.status, 'storage_failed')
      assert.deepEqual(autoRowsFromStorage(storage), beforeRows)
      assert.deepEqual(storage.data.get(AUTO_INDEX_KEY), beforeIndex)
    } finally {
      removeDir(home)
    }
  })

  test('unknown future version or corrupt index is not overwritten by a refresh', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      const storage = new MemoryStorage()
      await storage.set(AUTO_INDEX_KEY, { formatVersion: 99, generation: 1 })
      const before = storage.serialized()
      const { backend } = makeBackend(home, storage)
      resetFsActivity()
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'storage_invalid')
      assert.equal(storage.serialized(), before)
      assert.equal(fsActivity().calls, 0)
    } finally {
      removeDir(home)
    }
  })

  test('clear during refresh waits for cancellation and leaves no residual keys', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      const storage = new MemoryStorage()
      await storage.set(MANUAL_DATASET_KEY, { formatVersion: 1, sources: [] })
      await storage.set('token-galaxy.insights.v1', '{}')
      let gateEnabled = false
      let releaseGate: () => void = () => {}
      let enteredResolve: () => void = () => {}
      const entered = new Promise<void>((resolve) => { enteredResolve = resolve })
      const gate = new Promise<void>((resolve) => { releaseGate = resolve })
      const { backend } = makeBackend(home, storage, {
        hooks: {
          beforeOpen: async () => {
            if (!gateEnabled) return
            enteredResolve()
            await gate
          }
        }
      })
      assert.equal((await backend.handleRefresh({}, null)).status, 'ok')
      writeTextFile(
        home,
        '.claude/projects/proj-a/99999999-9999-9999-9999-999999999999.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'during-clear',
            timestamp: '2026-12-29T03:00:00Z',
            input: 400,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      gateEnabled = true
      const refreshPromise = backend.handleRefresh({}, null)
      await entered
      const clearPromise = backend.clearAllUsage()
      releaseGate()
      const refreshResult = await refreshPromise
      const clearResult = await clearPromise
      assert.equal(refreshResult.status, 'cancelled')
      assert.equal(clearResult.ok, true)
      assert.deepEqual(await storage.keys(), [])
      for (const key of storage.data.keys()) {
        assert.ok(!key.startsWith('token-galaxy.auto.'), key)
      }
    } finally {
      removeDir(home)
    }
  })

  test('0.5.0 panel code loads manual data intact while auto keys live beside it', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      const storage = new MemoryStorage()
      const imported = importUsageJson(
        JSON.stringify({
          agent: 'claude-code',
          timezone: TZ,
          coverage: { from: '2026-12-29', to: '2026-12-29' },
          summary: { total_tokens: 100 },
          daily_by_model: [
            { date: '2026-12-29', model: 'claude-opus-4-7', total_tokens: 100 }
          ]
        }),
        emptyDataset()
      )
      assert.equal(imported.ok, true)
      if (!imported.ok) return
      const manualDataset = imported.dataset
      await storage.set(MANUAL_DATASET_KEY, manualDataset)
      const { backend } = makeBackend(home, storage)
      assert.equal((await backend.handleRefresh({}, null)).status, 'ok')
      const loaded = await loadPanelModel(storage)
      assert.deepEqual(loaded.dataset, manualDataset)
      assert.equal(loaded.notice, null)
      assert.deepEqual(await storage.get(MANUAL_DATASET_KEY), manualDataset)
      assert.ok([...storage.data.keys()].some((key) => key === AUTO_INDEX_KEY))
    } finally {
      removeDir(home)
    }
  })

  test('handleClear during an in-progress save leaves no data and a later refresh recovers', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      const storage = new MemoryStorage()
      let gateEnabled = false
      let releaseGate: () => void = () => {}
      let enteredResolve: () => void = () => {}
      const entered = new Promise<void>((resolve) => { enteredResolve = resolve })
      const gate = new Promise<void>((resolve) => { releaseGate = resolve })
      const { backend } = makeBackend(home, storage, {
        hooks: {
          beforeOpen: async () => {
            if (!gateEnabled) return
            enteredResolve()
            await gate
          }
        }
      })
      assert.equal((await backend.handleRefresh({}, null)).status, 'ok')
      const before = totalRows(autoRowsFromStorage(storage))
      assert.ok(before > 0)
      writeTextFile(
        home,
        '.claude/projects/proj-a/99999999-9999-9999-9999-999999999999.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'during-clear',
            timestamp: '2026-12-29T03:00:00Z',
            input: 400,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      gateEnabled = true
      const refreshPromise = backend.handleRefresh({}, null)
      await entered
      const clearPromise = backend.handleClear({})
      releaseGate()
      const refreshResult = await refreshPromise
      const clearResult = await clearPromise
      assert.equal(refreshResult.status, 'cancelled')
      assert.equal(clearResult.ok, true)
      assert.deepEqual(await storage.keys(), [])
      gateEnabled = false
      const recovered = await backend.handleRefresh({}, null)
      assert.equal(recovered.status, 'ok')
      assert.notEqual(recovered.status, 'storage_invalid')
      assert.ok(totalRows(autoRowsFromStorage(storage)) > 0)
    } finally {
      removeDir(home)
    }
  })

  test('invalid clear input is rejected and stored data stays', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      assert.equal((await backend.handleRefresh({}, null)).status, 'ok')
      const before = storage.serialized()
      resetFsActivity()
      const rejected = await backend.handleClear({ path: '/tmp' })
      assert.equal(rejected.ok, false)
      assert.equal(rejected.code, 'invalid_request')
      assert.equal(storage.serialized(), before)
      assert.equal(fsActivity().calls, 0)
    } finally {
      removeDir(home)
    }
  })

  test('deleting the index before shards leaves a readable empty state', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      assert.equal((await backend.handleRefresh({}, null)).status, 'ok')
      const ordered = autoKeysInDeleteOrder(await storage.keys())
      assert.equal(ordered[0], AUTO_INDEX_KEY)
      assert.ok(ordered.length > 1)
      await storage.delete(AUTO_INDEX_KEY)
      const read = await readAutoState(storage)
      assert.equal(read.ok, true)
      if (read.ok) assert.equal(read.state, null)
      const next = await backend.handleRefresh({}, null)
      assert.equal(next.status, 'ok')
      assert.ok(totalRows(autoRowsFromStorage(storage)) > 0)
    } finally {
      removeDir(home)
    }
  })

  test('corrupt auto data with no manual rows can be cleared and the next refresh recovers', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      const storage = new MemoryStorage()
      await storage.set(AUTO_INDEX_KEY, { formatVersion: 99, generation: 1 })
      const { backend } = makeBackend(home, storage)
      const blocked = await backend.handleRefresh({}, null)
      assert.equal(blocked.status, 'storage_invalid')
      const model = {
        ...initialModel(),
        localUsage: {
          ...initialLocalLoadingSnapshot(),
          reading: false,
          autoStateError: 'storage_invalid' as const
        }
      }
      assert.equal(model.dataset.sources.length, 0)
      assert.equal(shouldShowClearData(model), true)
      const cleared = await backend.handleClear({})
      assert.equal(cleared.ok, true)
      assert.equal(storage.data.has(AUTO_INDEX_KEY), false)
      const recovered = await backend.handleRefresh({}, null)
      assert.equal(recovered.status, 'ok')
      assert.ok(totalRows(autoRowsFromStorage(storage)) > 0)
    } finally {
      removeDir(home)
    }
  })

  test('overlapping clears and a refresh leave storage empty or one complete dataset', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      assert.equal((await backend.handleRefresh({}, null)).status, 'ok')
      const full = totalRows(autoRowsFromStorage(storage))
      assert.ok(full > 0)
      const originalKeys = storage.keys.bind(storage)
      let keyCalls = 0
      let releaseKeys: () => void = () => {}
      let enteredKeys: () => void = () => {}
      const entered = new Promise<void>((resolve) => {
        enteredKeys = resolve
      })
      const gate = new Promise<void>((resolve) => {
        releaseKeys = resolve
      })
      storage.keys = async () => {
        keyCalls += 1
        if (keyCalls === 1) {
          enteredKeys()
          await gate
        }
        return originalKeys()
      }
      const first = backend.handleClear({})
      await entered
      const second = backend.handleClear({})
      const during = backend.handleRefresh({}, null)
      releaseKeys()
      const [firstResult, secondResult, duringResult] = await Promise.all([first, second, during])
      assert.equal(firstResult.ok, true)
      assert.equal(secondResult, firstResult)
      assert.equal(keyCalls, 2)
      assert.equal(duringResult.status, 'cancelled')
      const read = await readAutoState(storage)
      assert.equal(read.ok, true)
      if (read.ok) assert.equal(read.state, null)
      const next = await backend.handleRefresh({}, null)
      assert.notEqual(next.status, 'storage_invalid')
      assert.equal(next.status, 'ok')
      assert.equal(totalRows(autoRowsFromStorage(storage)), full)
    } finally {
      removeDir(home)
    }
  })

  test('a source over the record cap is partial while other sources and old rows stay', async () => {
    const home = makeTempDir()
    try {
      writeTextFile(
        home,
        '.claude/projects/proj-a/11111111-1111-1111-1111-111111111111.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'keep-claude',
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
        '.codex/sessions/2026/12/29/rollout-small.jsonl',
        codexLines({
          id: 'keep-codex',
          events: [
            {
              timestamp: '2026-12-29T01:00:00Z',
              total: { input_tokens: 40, output_tokens: 10, total_tokens: 50 },
              last: { input_tokens: 40, output_tokens: 10, total_tokens: 50 }
            }
          ]
        })
      )
      const deepseekLines: Record<string, unknown>[] = []
      for (let i = 0; i < 3; i++) {
        deepseekLines.push(
          deepseekLine({
            time: Date.parse('2026-12-29T01:00:00Z') + i * 1000,
            model: 'deepseek/deepseek-flash',
            inputTokens: 10,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 5,
            totalTokens: 15
          })
        )
      }
      writeTextFile(home, '.dsh/sessions/ws/a/session.v1.jsonl', jsonLines(deepseekLines))
      const storage = new MemoryStorage()
      const first = makeBackend(home, storage)
      const saved = await first.backend.handleRefresh({}, null)
      assert.equal(saved.status, 'ok')
      const before = autoRowsFromStorage(storage)
      const beforeDeepseek = before.filter((row) => row.source === 'deepseek')
      assert.ok(beforeDeepseek.length > 0)

      const extra: Record<string, unknown>[] = []
      for (let i = 0; i < 8; i++) {
        extra.push(
          deepseekLine({
            time: Date.parse('2026-12-28T01:00:00Z') + i * 1000,
            model: 'deepseek/deepseek-reasoner',
            inputTokens: 1,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 1,
            totalTokens: 2
          })
        )
      }
      writeTextFile(home, '.dsh/sessions/ws/b/session.v2.jsonl', jsonLines(extra))
      const limited = makeBackend(home, storage, { limits: { maxRecordsPerSource: 2 } })
      const result = await limited.backend.handleRefresh({}, null)
      assert.equal(result.status, 'partial')
      assert.ok(result.sources)
      if (result.sources) {
        assert.equal(result.sources['claude-code'], 'ok')
        assert.equal(result.sources.codex, 'ok')
        assert.equal(result.sources.deepseek, 'partial')
      }
      const after = autoRowsFromStorage(storage)
      assert.ok(after.some((row) => row.source === 'claude-code'))
      assert.ok(after.some((row) => row.source === 'codex'))
      for (const oldRow of beforeDeepseek) {
        assert.ok(
          after.some(
            (row) =>
              row.source === oldRow.source &&
              row.date === oldRow.date &&
              row.model === oldRow.model &&
              row.totalTokens === oldRow.totalTokens
          ),
          oldRow.model
        )
      }
    } finally {
      removeDir(home)
    }
  })
})

describe('one refresh action, strict input and single-flight', () => {
  test('invalid inputs return invalid_request without touching the filesystem', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const invalidInputs: unknown[] = [
        null,
        [],
        42,
        'x'.repeat(10_000),
        { path: '/etc' },
        { source: 'codex' },
        JSON.parse('{"__proto__":{}}'),
        { date: '2026-12-29' }
      ]
      resetFsActivity()
      for (const input of invalidInputs) {
        const result = await backend.handleRefresh(input, null)
        assert.equal(result.status, 'invalid_request')
      }
      const activity = fsActivity()
      assert.equal(activity.calls, 0)
      assert.equal(activity.opens, 0)
      assert.equal(storage.data.size, 0)
    } finally {
      removeDir(home)
    }
  })

  test('ten concurrent requests scan once and share the same result', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      let opened = 0
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage, {
        hooks: { beforeOpen: () => { opened += 1 } }
      })
      const results = await Promise.all(
        Array.from({ length: 10 }, () => backend.handleRefresh({}, null))
      )
      assert.equal(opened, 3)
      for (const result of results) {
        assert.equal(result.status, 'ok')
        assert.equal(totalRows(autoRowsFromStorage(storage)), 625)
      }
      const index = storage.data.get(AUTO_INDEX_KEY) as { generation: number }
      assert.equal(index.generation, 1)
      assert.ok(JSON.stringify(results[0]).length < 1024 * 1024)
      assert.ok(JSON.stringify(results[0]).length < 10_000)
    } finally {
      removeDir(home)
    }
  })

  test('one closed panel does not cancel a shared refresh, but a sole caller can cancel', async () => {
    const home = makeTempDir()
    try {
      seedBasicHome(home)
      const storage = new MemoryStorage()
      let gateEnabled = false
      let releaseGate: () => void = () => {}
      let enteredResolve: () => void = () => {}
      const entered = new Promise<void>((resolve) => { enteredResolve = resolve })
      const gate = new Promise<void>((resolve) => { releaseGate = resolve })
      const { backend } = makeBackend(home, storage, {
        hooks: {
          beforeOpen: async () => {
            if (!gateEnabled) return
            enteredResolve()
            await gate
          }
        }
      })
      const first = new AbortController()
      const second = new AbortController()
      gateEnabled = true
      const p1 = backend.handleRefresh({}, first.signal)
      const p2 = backend.handleRefresh({}, second.signal)
      await entered
      first.abort()
      releaseGate()
      const [r1, r2] = await Promise.all([p1, p2])
      assert.equal(r1.status, 'ok')
      assert.equal(r2.status, 'ok')
      assert.equal(totalRows(autoRowsFromStorage(storage)), 625)

      // Sole caller cancellation: cancellation stops before storage write.
      const home2 = makeTempDir()
      try {
        seedBasicHome(home2)
        const storage2 = new MemoryStorage()
        const controller = new AbortController()
        const secondBackend = makeBackend(home2, storage2, {
          hooks: { beforeOpen: () => { controller.abort() } }
        })
        const cancelled = await secondBackend.backend.handleRefresh({}, controller.signal)
        assert.equal(cancelled.status, 'cancelled')
        assert.equal(storage2.data.size, 0)
      } finally {
        removeDir(home2)
      }
    } finally {
      removeDir(home)
    }
  })
})

describe('fixed timezone and deleted Codex parent', () => {
  test('first refresh fixes the time zone for later refreshes', async () => {
    const home = makeTempDir()
    try {
      writeTextFile(
        home,
        '.claude/projects/proj/11111111-1111-1111-1111-111111111111.jsonl',
        jsonLines([
          claudeAssistant({
            id: 'tz',
            timestamp: '2026-12-28T16:30:00Z',
            input: 100,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0
          })
        ])
      )
      const storage = new MemoryStorage()
      const first = makeBackend(home, storage, { timezone: () => 'Asia/Singapore' })
      const r1 = await first.backend.handleRefresh({}, null)
      assert.equal(r1.status, 'ok')
      assert.equal(autoRowsFromStorage(storage)[0].date, '2026-12-29')

      const second = makeBackend(home, storage, {
        timezone: () => 'America/Los_Angeles'
      })
      const r2 = await second.backend.handleRefresh({}, null)
      assert.equal(r2.status, 'ok')
      assert.equal(totalRows(autoRowsFromStorage(storage)), 100)
      assert.equal(autoRowsFromStorage(storage)[0].date, '2026-12-29')
    } finally {
      removeDir(home)
    }
  })

  test('deleting the Codex parent session never raises saved totals', async () => {
    const home = makeTempDir()
    try {
      const parentPath = writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-parent.jsonl',
        codexLines({
          id: 'parent-session',
          model: 'gpt-6.2-sol',
          events: [
            {
              timestamp: '2026-12-29T01:00:00Z',
              total: { input_tokens: 100, output_tokens: 0, total_tokens: 100 },
              last: { input_tokens: 100, output_tokens: 0, total_tokens: 100 }
            }
          ]
        })
      )
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-fork.jsonl',
        codexLines({
          id: 'fork-session',
          forkedFrom: 'parent-session',
          model: 'gpt-6.2-sol',
          events: [
            {
              timestamp: '2026-12-29T01:00:00Z',
              total: { input_tokens: 100, output_tokens: 0, total_tokens: 100 },
              last: { input_tokens: 100, output_tokens: 0, total_tokens: 100 }
            },
            {
              timestamp: '2026-12-29T02:00:00Z',
              total: { input_tokens: 150, output_tokens: 0, total_tokens: 150 },
              last: { input_tokens: 50, output_tokens: 0, total_tokens: 50 }
            }
          ]
        })
      )
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const first = await backend.handleRefresh({}, null)
      assert.equal(first.status, 'ok')
      const firstTotal = totalRows(autoRowsFromStorage(storage))
      assert.equal(firstTotal, 150)

      removeFile(parentPath)
      const second = await backend.handleRefresh({}, null)
      assert.equal(second.status, 'ok')
      const secondTotal = totalRows(autoRowsFromStorage(storage))
      assert.ok(secondTotal <= firstTotal, `${secondTotal} > ${firstTotal}`)
      assert.equal(secondTotal, firstTotal)
    } finally {
      removeDir(home)
    }
  })
})

describe('consistency with the existing Python collectors', () => {
  test('same synthetic records match Python daily-by-model totals for every source', async () => {
    const home = makeTempDir()
    try {
      const claudeClaude = claudeAssistant({
        id: 'py-msg-1',
        requestId: 'py-req-1',
        timestamp: '2026-12-29T01:00:00Z',
        model: 'claude-sonnet-4-6',
        input: 100,
        cacheRead: 10,
        cacheWrite: 5,
        output: 20
      })
      writeTextFile(
        home,
        '.claude/projects/proj/11111111-1111-1111-1111-111111111111.jsonl',
        jsonLines([
          claudeClaude,
          claudeAssistant({
            id: 'py-msg-2',
            requestId: 'py-req-2',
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
          id: 'py-parent',
          model: 'gpt-6.2-sol',
          events: [
            {
              timestamp: '2026-12-29T01:00:00Z',
              total: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20, reasoning_output_tokens: 5, total_tokens: 120 },
              last: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20, reasoning_output_tokens: 5, total_tokens: 120 }
            }
          ]
        })
      )
      writeTextFile(
        home,
        '.codex/sessions/2026/12/29/rollout-fork.jsonl',
        codexLines({
          id: 'py-fork',
          forkedFrom: 'py-parent',
          model: 'gpt-6.2-sol',
          events: [
            {
              timestamp: '2026-12-29T01:00:00Z',
              total: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20, reasoning_output_tokens: 5, total_tokens: 120 },
              last: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20, reasoning_output_tokens: 5, total_tokens: 120 }
            },
            {
              timestamp: '2026-12-29T02:00:00Z',
              total: { input_tokens: 150, cached_input_tokens: 60, output_tokens: 30, reasoning_output_tokens: 8, total_tokens: 180 },
              last: { input_tokens: 50, cached_input_tokens: 20, output_tokens: 10, reasoning_output_tokens: 3, total_tokens: 60 }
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
      writeTextFile(
        home,
        '.dsh/sessions/ws/sess/session.jsonl',
        deepLines
      )
      // Duplicate event in a second DeepSeek copy is de-duplicated by both.
      writeTextFile(
        home,
        '.dsh/sessions/ws/backup/session.v1.jsonl',
        deepLines
      )
      if (hasZstdCli()) {
        writeCompressedFile(
          home,
          '.codex/sessions/2026/12/29/rollout-zstd.jsonl.zst',
          codexLines({
            id: 'py-zstd',
            model: 'gpt-6.1-sol',
            events: [
              {
                timestamp: '2026-12-29T04:00:00Z',
                total: { input_tokens: 70, output_tokens: 10, total_tokens: 80 },
                last: { input_tokens: 70, output_tokens: 10, total_tokens: 80 }
              }
            ]
          })
        )
        writeCompressedFile(
          home,
          '.dsh/sessions/ws/zstd/session.v3.jsonl.zstd',
          jsonLines([
            deepseekLine({
              time: Date.parse('2026-12-29T05:00:00Z'),
              model: 'deepseek/pro',
              inputTokens: 10,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              outputTokens: 5,
              totalTokens: 15
            })
          ])
        )
      }
      const storage = new MemoryStorage()
      const { backend } = makeBackend(home, storage)
      const result = await backend.handleRefresh({}, null)
      assert.equal(result.status, 'ok')
      const ours = aggregateByDateModel(autoRowsFromStorage(storage))
      const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
      const python = pythonCollectTotals(repoRoot, home, TZ)
      const expected: Record<string, number> = {}
      for (const source of ['claude-code', 'codex', 'deepseek']) {
        for (const [key, total] of Object.entries(python[source])) {
          expected[`${source}|${key.replace('|', '|')}`] = total
        }
      }
      assert.deepEqual(ours, expected)
    } finally {
      removeDir(home)
    }
  })
})
