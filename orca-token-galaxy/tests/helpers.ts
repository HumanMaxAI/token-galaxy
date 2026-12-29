import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import {
  constants as zlibConstants,
  createZstdCompress,
  zstdCompressSync,
  zstdDecompressSync
} from 'node:zlib'
import {
  AUTO_INDEX_KEY,
  AUTO_SHARD_PREFIX,
  emptyCounts,
  type AutoCounts,
  type AutoIndex,
  type AutoRow,
  type AutoStorage
} from '../src/data/auto-usage'
import {
  createUsageBackend,
  type RefreshResult,
  type UsageBackend,
  type UsageBackendOptions
} from '../src/worker/worker-core'

export const FIXED_NOW = Date.parse('2026-12-29T12:00:00Z')
export const TZ = 'Asia/Singapore'

export class MemoryStorage implements AutoStorage {
  data = new Map<string, unknown>()
  setCalls = 0
  deleteCalls = 0
  getCalls = 0
  failSetAt: number | null = null
  failDeleteAt: number | null = null
  failGetAt: number | null = null
  failureMessage = 'storage failure'

  async get(key: string): Promise<unknown> {
    this.getCalls += 1
    if (this.failGetAt !== null && this.getCalls === this.failGetAt) {
      throw new Error(this.failureMessage)
    }
    if (!this.data.has(key)) return null
    return clone(this.data.get(key))
  }

  async set(key: string, value: unknown): Promise<void> {
    this.setCalls += 1
    if (this.failSetAt !== null && this.setCalls === this.failSetAt) {
      throw new Error(this.failureMessage)
    }
    this.data.set(key, clone(value))
  }

  async delete(key: string): Promise<void> {
    this.deleteCalls += 1
    if (this.failDeleteAt !== null && this.deleteCalls === this.failDeleteAt) {
      throw new Error(this.failureMessage)
    }
    this.data.delete(key)
  }

  async keys(): Promise<string[]> {
    return [...this.data.keys()].sort()
  }

  snapshot(): Record<string, unknown> {
    const result: Record<string, unknown> = {}
    for (const key of [...this.data.keys()].sort()) {
      result[key] = clone(this.data.get(key))
    }
    return result
  }

  serialized(): string {
    return JSON.stringify(this.snapshot())
  }
}

export function clone<T>(value: T): T {
  if (value === undefined) return value
  return JSON.parse(JSON.stringify(value)) as T
}

export function makeTempDir(prefix = 'tg-auto-read-'): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

export function removeDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}

export function removeFile(path: string): void {
  rmSync(path, { force: true })
}

export function writeTextFile(root: string, relative: string, text: string): string {
  const full = join(root, relative)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, text)
  return full
}

export function writeBytesFile(root: string, relative: string, bytes: Uint8Array): string {
  const full = join(root, relative)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, bytes)
  return full
}

export function writeCompressedFile(
  root: string,
  relative: string,
  text: string
): string {
  const compressed = zstdCompressSync(Buffer.from(text))
  return writeBytesFile(root, relative, compressed)
}

export function writeRepeatedBytes(
  root: string,
  relative: string,
  totalBytes: number,
  byte: number
): string {
  const full = join(root, relative)
  mkdirSync(dirname(full), { recursive: true })
  const fd = openSync(full, 'w')
  const chunk = new Uint8Array(1024 * 1024)
  chunk.fill(byte)
  try {
    let written = 0
    while (written < totalBytes) {
      const size = Math.min(chunk.length, totalBytes - written)
      writeSync(fd, size === chunk.length ? chunk : chunk.subarray(0, size))
      written += size
    }
  } finally {
    closeSync(fd)
  }
  return full
}

export function decompressFile(bytes: Uint8Array): string {
  return Buffer.from(zstdDecompressSync(bytes)).toString('utf8')
}

export function jsonLines(rows: unknown[]): string {
  return rows.map((row) => JSON.stringify(row)).join('\n') + '\n'
}

export function claudeAssistant(options: {
  id?: string | null
  requestId?: string | null
  timestamp?: unknown
  model?: string
  input?: unknown
  output?: unknown
  cacheRead?: unknown
  cacheWrite?: unknown
  usage?: unknown
  extra?: Record<string, unknown>
}): Record<string, unknown> {
  const usage =
    options.usage !== undefined
      ? options.usage
      : {
          input_tokens: options.input ?? 100,
          cache_read_input_tokens: options.cacheRead ?? 10,
          cache_creation_input_tokens: options.cacheWrite ?? 5,
          output_tokens: options.output ?? 20
        }
  const message: Record<string, unknown> = {
    id: options.id ?? 'msg-1',
    model: options.model ?? 'claude-sonnet-4-6',
    usage
  }
  if (options.timestamp !== undefined) message.timestamp = options.timestamp
  const line: Record<string, unknown> = {
    type: 'assistant',
    timestamp: options.timestamp ?? '2026-12-29T01:00:00Z',
    message
  }
  if (options.requestId !== undefined) line.requestId = options.requestId
  if (options.extra) Object.assign(line, options.extra)
  return line
}

export function codexLines(options: {
  id?: string
  model?: string
  forkedFrom?: string
  events?: Array<{
    timestamp: string
    total?: Record<string, number>
    last?: Record<string, number>
  }>
}): string {
  const lines: Record<string, unknown>[] = []
  const meta: Record<string, unknown> = {
    id: options.id ?? 'codex-session-1',
    model: options.model ?? 'gpt-6.2-sol',
    model_provider: 'openai'
  }
  if (options.forkedFrom) meta.forked_from_id = options.forkedFrom
  lines.push({
    type: 'session_meta',
    timestamp: '2026-12-29T01:00:00Z',
    payload: meta
  })
  for (const event of options.events ?? []) {
    lines.push({
      type: 'event_msg',
      timestamp: event.timestamp,
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: event.total,
          last_token_usage: event.last
        }
      }
    })
  }
  return jsonLines(lines)
}

export function deepseekLine(options: {
  time: unknown
  model?: unknown
  inputTokens?: unknown
  cacheReadTokens?: unknown
  cacheWriteTokens?: unknown
  outputTokens?: unknown
  totalTokens?: unknown
  message?: unknown
  dataModel?: unknown
}): Record<string, unknown> {
  const usage: Record<string, unknown> = {
    inputTokens: options.inputTokens ?? 100,
    cacheReadTokens: options.cacheReadTokens ?? 20,
    cacheWriteTokens: options.cacheWriteTokens ?? 5,
    outputTokens: options.outputTokens ?? 30,
    totalTokens: options.totalTokens ?? 155
  }
  const data: Record<string, unknown> = { usage }
  if (options.message !== undefined) {
    data.message = options.message
  } else {
    data.message = { source: { model: options.model ?? 'deepseek/deepseek-flash' } }
  }
  if (options.dataModel !== undefined) data.model = options.dataModel
  return { time: options.time, data }
}

export function makeBackend(
  home: string,
  storage: MemoryStorage = new MemoryStorage(),
  options: Partial<UsageBackendOptions> = {}
): { backend: UsageBackend; storage: MemoryStorage } {
  const backend = createUsageBackend(storage, {
    home,
    timezone: () => options.timezone ? options.timezone() : TZ,
    uid: options.uid !== undefined ? options.uid : currentUid(),
    platform: options.platform ?? 'darwin',
    limits: options.limits,
    hooks: options.hooks,
    now: options.now ?? (() => FIXED_NOW)
  })
  return { backend, storage }
}

export function currentUid(): bigint | null {
  return typeof process.getuid === 'function' ? BigInt(process.getuid()) : null
}

export function refresh(
  backend: UsageBackend,
  signal?: AbortSignal | null,
  input: unknown = {}
): Promise<RefreshResult> {
  return backend.handleRefresh(input, signal)
}

export function autoRowsFromStorage(storage: MemoryStorage): AutoRow[] {
  const index = storage.data.get(AUTO_INDEX_KEY) as AutoIndex | undefined
  if (!index) return []
  const rows: AutoRow[] = []
  for (let shard = 0; shard < index.shardCount; shard++) {
    const raw = storage.data.get(`${AUTO_SHARD_PREFIX}.${index.generation}.${shard}`) as {
      rows: Array<[string, number, string, number]>
    }
    const sources = ['claude-code', 'codex', 'deepseek'] as const
    for (const tuple of raw.rows) {
      rows.push({
        date: tuple[0],
        source: sources[tuple[1]],
        model: tuple[2],
        totalTokens: tuple[3]
      })
    }
  }
  return rows
}

export function aggregateByDateModel(rows: AutoRow[]): Record<string, number> {
  const result: Record<string, number> = {}
  for (const row of rows) {
    const key = `${row.source}|${row.date}|${row.model}`
    result[key] = (result[key] ?? 0) + row.totalTokens
  }
  return result
}

export function totalRows(rows: AutoRow[]): number {
  return rows.reduce((sum, row) => sum + row.totalTokens, 0)
}

export function hasZstdCli(): boolean {
  const result = spawnSync('zstd', ['--version'])
  return result.status === 0
}

export function pythonCollectTotals(
  repoRoot: string,
  home: string,
  timezone: string
): Record<string, Record<string, number>> {
  const script = [
    'import json, sys',
    'from pathlib import Path',
    'from zoneinfo import ZoneInfo',
    'root, home, tzname = sys.argv[1], sys.argv[2], sys.argv[3]',
    'sys.path.insert(0, root)',
    'from token_galaxy import claude, codex, deepseek_harness',
    'tz = ZoneInfo(tzname)',
    'h = Path(home)',
    'def agg(rows):',
    '    out = {}',
    '    for r in rows:',
    '        key = r["date"] + "|" + r["model"]',
    '        out[key] = out.get(key, 0) + int(r.get("total_tokens") or 0)',
    '    return out',
    'claude_rows, _ = claude.collect([h / ".claude" / "projects", h / ".config" / "claude" / "projects"], tz)',
    'codex_rows, _ = codex.collect(h / ".codex", tz)',
    'deep_rows, _ = deepseek_harness.collect(h / ".dsh" / "sessions", tz)',
    'print(json.dumps({"claude-code": agg(claude_rows), "codex": agg(codex_rows), "deepseek": agg(deep_rows)}, sort_keys=True))'
  ].join('\n')
  const result = spawnSync('python3', ['-I', '-B', '-c', script, repoRoot, home, timezone])
  if (result.status !== 0) {
    throw new Error(`python collector failed: ${String(result.stderr)}`)
  }
  return JSON.parse(String(result.stdout)) as Record<string, Record<string, number>>
}

export interface PythonInsightsReference {
  sources: Record<
    string,
    {
      total_tokens: number
      input_tokens: number
      cached_input_tokens: number
      output_tokens: number
      usage_events: number
      active_hours: string[]
    }
  >
  hours: number[][] | null
  tools: Array<{ agent: string; input: number; cached: number; output: number; calls: number }> | null
}

export function pythonCollectInsights(
  repoRoot: string,
  home: string,
  timezone: string
): PythonInsightsReference {
  const script = [
    'import json, sys',
    'from pathlib import Path',
    'from zoneinfo import ZoneInfo',
    'root, home, tzname = sys.argv[1], sys.argv[2], sys.argv[3]',
    'sys.path.insert(0, root)',
    'from token_galaxy import claude, codex, deepseek_harness, dataset, standalone',
    'tz = ZoneInfo(tzname)',
    'h = Path(home)',
    'def total(rows, key):',
    '    return sum(int(r.get(key) or 0) for r in rows if isinstance(r.get(key), int) and not isinstance(r.get(key), bool) and r.get(key) >= 0)',
    'def summary(rows):',
    '    return {',
    '        "total_tokens": total(rows, "total_tokens"),',
    '        "input_tokens": total(rows, "input_tokens"),',
    '        "cached_input_tokens": total(rows, "cached_input_tokens"),',
    '        "output_tokens": total(rows, "output_tokens"),',
    '        "usage_events": len(rows),',
    '        "active_hours": sorted({r["_hour"] for r in rows if isinstance(r.get("_hour"), str)}),',
    '    }',
    'claude_rows, _ = claude.collect([h / ".claude" / "projects", h / ".config" / "claude" / "projects"], tz)',
    'codex_rows, _ = codex.collect(h / ".codex", tz)',
    'deep_rows, _ = deepseek_harness.collect(h / ".dsh" / "sessions", tz)',
    'active = set()',
    'tools = []',
    'for rows, label, ik, ck, ok in [',
    '    (claude_rows, "Claude Code", "input_tokens", "cached_input_tokens", "output_tokens"),',
    '    (codex_rows, "Codex", "input_tokens", "cached_input_tokens", "output_tokens"),',
    '    (deep_rows, "DeepSeek Harness", "input_tokens", "cached_input_tokens", "output_tokens"),',
    ']:',
    '    active.update(r["_hour"] for r in rows if isinstance(r.get("_hour"), str))',
    '    tool = standalone._tool_entry(label, rows, ik, ck, ok)',
    '    tools.append(tool)',
    'tools = dataset.build_tools([t for t in tools if t])',
    'print(json.dumps({',
    '    "sources": {"claude-code": summary(claude_rows), "codex": summary(codex_rows), "deepseek": summary(deep_rows)},',
    '    "hours": dataset.build_hours(active),',
    '    "tools": tools,',
    '}, sort_keys=True))'
  ].join('\n')
  const result = spawnSync('python3', ['-I', '-B', '-c', script, repoRoot, home, timezone])
  if (result.status !== 0) {
    throw new Error(`python insights collector failed: ${String(result.stderr)}`)
  }
  return JSON.parse(String(result.stdout)) as PythonInsightsReference
}

export interface TreeEntry {
  path: string
  type: string
  mode: number
  size: string
  mtimeNs: string
  content: string
}

export function snapshotTree(root: string): TreeEntry[] {
  const entries: TreeEntry[] = []
  const walk = (relative: string): void => {
    const full = relative === '' ? root : join(root, relative)
    const stat = lstatSync(full, { bigint: true })
    const mode = Number(stat.mode & 0o7777n)
    const type = stat.isSymbolicLink()
      ? 'symlink'
      : stat.isDirectory()
        ? 'dir'
        : stat.isFile()
          ? 'file'
          : 'other'
    let content = ''
    if (type === 'file') {
      content = Buffer.from(readFileSync(full)).toString('base64')
    }
    entries.push({
      path: relative || '.',
      type,
      mode,
      size: String(stat.size),
      mtimeNs: String(stat.mtimeNs),
      content
    })
    if (type === 'dir') {
      for (const name of readdirSync(full).sort()) {
        walk(relative === '' ? name : `${relative}/${name}`)
      }
    }
  }
  walk('')
  return entries
}

export async function makeBombFile(path: string, totalBytes: number): Promise<void> {
  mkdirSync(dirname(path), { recursive: true })
  const fd = openSync(path, 'w')
  const compressor = createZstdCompress({
    params: { [zlibConstants.ZSTD_c_compressionLevel ?? 1]: 1 }
  }) as any
  const chunk = Buffer.alloc(1024 * 1024)
  const done = new Promise<void>((resolve, reject) => {
    compressor.on('data', (data: Uint8Array) => {
      writeSync(fd, data)
    })
    compressor.on('end', () => resolve())
    compressor.on('error', (error: unknown) => reject(error))
  })
  try {
    let written = 0
    while (written < totalBytes) {
      const size = Math.min(chunk.length, totalBytes - written)
      const ok = compressor.write(Buffer.from(chunk.subarray(0, size)))
      written += size
      if (!ok) {
        await new Promise<void>((resolve) => compressor.once('drain', () => resolve()))
      }
    }
    compressor.end()
    await done
  } finally {
    closeSync(fd)
  }
}

export function chmodNoAccess(path: string): void {
  chmodSync(path, 0o000)
}

export function restoreMode(path: string, mode = 0o644): void {
  chmodSync(path, mode)
}

export function linkFile(target: string, linkPath: string): void {
  mkdirSync(dirname(linkPath), { recursive: true })
  symlinkSync(target, linkPath)
}

export function exists(path: string): boolean {
  return existsSync(path)
}

export function readBytes(path: string): Uint8Array {
  return readFileSync(path)
}

export function emptyResultCounts(): AutoCounts {
  return emptyCounts()
}

export function uniqueMarker(): string {
  return 'LEAK_7f3a'
}
