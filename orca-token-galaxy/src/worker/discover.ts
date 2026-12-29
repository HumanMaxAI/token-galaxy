/**
 * Fixed-directory discovery. Every level matches a fixed pattern; no recursion
 * by suffix, no wildcard walk, no environment variables, no sqlite.
 */

import { join } from 'node:path'
import type { AutoSource } from '../data/auto-usage'
import {
  isSystemRoot,
  isWithinRoot,
  lstatPath,
  readDirectoryNames,
  realpathPath,
  type FsHooks,
  type FsStats
} from './fs-access'
import type { ReaderLimits } from './limits'

export type SourceKind = 'claude' | 'codex' | 'deepseek'

export interface CandidateFile {
  source: AutoSource
  kind: SourceKind
  compressed: boolean
  path: string
  rootReal: string
  lstat: FsStats
}

export interface SourceDiscovery {
  foundRoots: number
  missingRoots: number
  skippedRoots: number
  entries: number
  files: number
  skipped: number
  unreadable: number
  aborted: boolean
}

export interface DiscoveryResult {
  ok: boolean
  code?: 'limit_reached' | 'cancelled' | 'internal'
  candidates: CandidateFile[]
  rootsFound: number
  rootsMissing: number
  rootsSkipped: number
  sources: Record<AutoSource, SourceDiscovery>
}

interface RootSpec {
  source: AutoSource
  kind: 'claude' | 'codex-sessions' | 'codex-archive' | 'deepseek'
  segments: readonly string[]
}

const ROOT_SPECS: readonly RootSpec[] = [
  { source: 'claude-code', kind: 'claude', segments: ['.claude', 'projects'] },
  { source: 'claude-code', kind: 'claude', segments: ['.config', 'claude', 'projects'] },
  { source: 'codex', kind: 'codex-sessions', segments: ['.codex', 'sessions'] },
  { source: 'codex', kind: 'codex-archive', segments: ['.codex', 'archived_sessions'] },
  { source: 'deepseek', kind: 'deepseek', segments: ['.dsh', 'sessions'] }
]

const UUID_JSONL_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.jsonl$/
const UUID_DIR_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const YEAR_RE = /^\d{4}$/
const MONTH_DAY_RE = /^\d{2}$/
const ROLLOUT_RE = /^rollout-[A-Za-z0-9._-]+\.jsonl(?:\.zst)?$/
const SESSION_FILE_RE = /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/
const AGENT_PREFIX = 'agent-'
const JSONL_SUFFIX = '.jsonl'

function newSourceDiscovery(): SourceDiscovery {
  return {
    foundRoots: 0,
    missingRoots: 0,
    skippedRoots: 0,
    entries: 0,
    files: 0,
    skipped: 0,
    unreadable: 0,
    aborted: false
  }
}

export function emptySourceDiscoveryMap(): Record<AutoSource, SourceDiscovery> {
  return {
    'claude-code': newSourceDiscovery(),
    codex: newSourceDiscovery(),
    deepseek: newSourceDiscovery()
  }
}

interface WalkContext {
  candidates: CandidateFile[]
  limits: ReaderLimits
  hooks?: FsHooks
  isCancelled: () => boolean
  sourceState: SourceDiscovery
  rootReal: string
  source: AutoSource
  kind: SourceKind
}

function checkStop(ctx: WalkContext): boolean {
  if (ctx.sourceState.aborted) return true
  if (ctx.isCancelled()) {
    ctx.sourceState.aborted = true
    return true
  }
  return false
}

async function listDirNames(
  ctx: WalkContext,
  dirPath: string
): Promise<string[] | null> {
  if (checkStop(ctx)) return null
  const listed = await readDirectoryNames(dirPath)
  if (!listed.ok) {
    if (listed.reason !== 'missing') ctx.sourceState.unreadable += 1
    return null
  }
  ctx.sourceState.entries += listed.names.length
  if (ctx.sourceState.entries > ctx.limits.maxEntriesPerSource) {
    ctx.sourceState.aborted = true
    return null
  }
  return listed.names
}

async function isRealDirectory(ctx: WalkContext, dirPath: string): Promise<boolean> {
  if (checkStop(ctx)) return false
  const result = await lstatPath(dirPath, ctx.hooks)
  if (!result.ok) {
    if (result.reason !== 'missing') ctx.sourceState.unreadable += 1
    return false
  }
  if (result.stats.isSymbolicLink()) {
    ctx.sourceState.skipped += 1
    return false
  }
  return result.stats.isDirectory()
}

async function considerFile(
  ctx: WalkContext,
  filePath: string,
  compressed: boolean
): Promise<void> {
  if (checkStop(ctx)) return
  if (ctx.sourceState.files >= ctx.limits.maxFilesPerSource) {
    ctx.sourceState.aborted = true
    return
  }
  const result = await lstatPath(filePath, ctx.hooks)
  if (!result.ok) {
    if (result.reason !== 'missing') ctx.sourceState.unreadable += 1
    else ctx.sourceState.skipped += 1
    return
  }
  if (result.stats.isSymbolicLink()) {
    ctx.sourceState.skipped += 1
    return
  }
  if (!result.stats.isFile()) {
    ctx.sourceState.skipped += 1
    return
  }
  if (!isWithinRoot(ctx.rootReal, filePath)) {
    ctx.sourceState.skipped += 1
    return
  }
  ctx.sourceState.files += 1
  ctx.candidates.push({
    source: ctx.source,
    kind: ctx.kind,
    compressed,
    path: filePath,
    rootReal: ctx.rootReal,
    lstat: result.stats
  })
}

async function walkClaudeSubagents(
  ctx: WalkContext,
  dirPath: string,
  depth: number
): Promise<void> {
  const names = await listDirNames(ctx, dirPath)
  if (!names) return
  for (const name of names) {
    if (checkStop(ctx)) return
    const fullPath = join(dirPath, name)
    if (
      name.startsWith(AGENT_PREFIX) &&
      name.endsWith(JSONL_SUFFIX) &&
      name.length > AGENT_PREFIX.length + JSONL_SUFFIX.length
    ) {
      await considerFile(ctx, fullPath, false)
      continue
    }
    if (depth < 2) {
      if (await isRealDirectory(ctx, fullPath)) {
        await walkClaudeSubagents(ctx, fullPath, depth + 1)
      }
    }
  }
}

async function walkClaudeRoot(ctx: WalkContext, rootReal: string): Promise<void> {
  const projects = await listDirNames(ctx, rootReal)
  if (!projects) return
  for (const projectName of projects) {
    if (checkStop(ctx)) return
    const projectPath = join(rootReal, projectName)
    if (!(await isRealDirectory(ctx, projectPath))) continue
    const entries = await listDirNames(ctx, projectPath)
    if (!entries) continue
    for (const entryName of entries) {
      if (checkStop(ctx)) return
      const entryPath = join(projectPath, entryName)
      if (UUID_JSONL_RE.test(entryName)) {
        await considerFile(ctx, entryPath, false)
        continue
      }
      if (!UUID_DIR_RE.test(entryName)) continue
      if (!(await isRealDirectory(ctx, entryPath))) continue
      const inner = await listDirNames(ctx, entryPath)
      if (!inner) continue
      for (const innerName of inner) {
        if (innerName !== 'subagents') continue
        const subagentsPath = join(entryPath, innerName)
        if (await isRealDirectory(ctx, subagentsPath)) {
          await walkClaudeSubagents(ctx, subagentsPath, 0)
        }
      }
    }
  }
}

async function walkCodexSessionsRoot(ctx: WalkContext, rootReal: string): Promise<void> {
  const years = await listDirNames(ctx, rootReal)
  if (!years) return
  for (const year of years) {
    if (checkStop(ctx)) return
    if (!YEAR_RE.test(year)) continue
    const yearPath = join(rootReal, year)
    if (!(await isRealDirectory(ctx, yearPath))) continue
    const months = await listDirNames(ctx, yearPath)
    if (!months) continue
    for (const month of months) {
      if (checkStop(ctx)) return
      if (!MONTH_DAY_RE.test(month)) continue
      const monthPath = join(yearPath, month)
      if (!(await isRealDirectory(ctx, monthPath))) continue
      const days = await listDirNames(ctx, monthPath)
      if (!days) continue
      for (const day of days) {
        if (checkStop(ctx)) return
        if (!MONTH_DAY_RE.test(day)) continue
        const dayPath = join(monthPath, day)
        if (!(await isRealDirectory(ctx, dayPath))) continue
        const files = await listDirNames(ctx, dayPath)
        if (!files) continue
        for (const fileName of files) {
          if (checkStop(ctx)) return
          if (!ROLLOUT_RE.test(fileName)) continue
          const compressed = fileName.endsWith('.zst')
          await considerFile(ctx, join(dayPath, fileName), compressed)
        }
      }
    }
  }
}

async function walkCodexArchiveRoot(ctx: WalkContext, rootReal: string): Promise<void> {
  const files = await listDirNames(ctx, rootReal)
  if (!files) return
  for (const fileName of files) {
    if (checkStop(ctx)) return
    if (!ROLLOUT_RE.test(fileName)) continue
    const compressed = fileName.endsWith('.zst')
    await considerFile(ctx, join(rootReal, fileName), compressed)
  }
}

async function walkDeepSeekRoot(ctx: WalkContext, rootReal: string): Promise<void> {
  const level1 = await listDirNames(ctx, rootReal)
  if (!level1) return
  for (const first of level1) {
    if (checkStop(ctx)) return
    const firstPath = join(rootReal, first)
    if (!(await isRealDirectory(ctx, firstPath))) continue
    const level2 = await listDirNames(ctx, firstPath)
    if (!level2) continue
    for (const second of level2) {
      if (checkStop(ctx)) return
      const secondPath = join(firstPath, second)
      if (!(await isRealDirectory(ctx, secondPath))) continue
      const files = await listDirNames(ctx, secondPath)
      if (!files) continue
      for (const fileName of files) {
        if (checkStop(ctx)) return
        if (!SESSION_FILE_RE.test(fileName)) continue
        const compressed = fileName.endsWith('.zstd')
        await considerFile(ctx, join(secondPath, fileName), compressed)
      }
    }
  }
}

function kindForSpec(spec: RootSpec): SourceKind {
  if (spec.kind === 'claude') return 'claude'
  if (spec.kind === 'deepseek') return 'deepseek'
  return 'codex'
}

export async function discoverFiles(options: {
  home: string
  limits: ReaderLimits
  uid: bigint | null
  hooks?: FsHooks
  isCancelled: () => boolean
}): Promise<DiscoveryResult> {
  const { home, limits, uid, hooks, isCancelled } = options
  const sources = emptySourceDiscoveryMap()
  const candidates: CandidateFile[] = []
  let rootsFound = 0
  let rootsMissing = 0
  let rootsSkipped = 0
  const homeRealResult = await realpathPath(home)
  const homeReal = homeRealResult.ok ? homeRealResult.path : home
  const seenRoots = new Set<string>()
  const skippedSources = new Set<AutoSource>()

  for (const spec of ROOT_SPECS) {
    if (isCancelled()) {
      return {
        ok: false,
        code: 'cancelled',
        candidates,
        rootsFound,
        rootsMissing,
        rootsSkipped,
        sources
      }
    }
    const sourceState = sources[spec.source]
    if (skippedSources.has(spec.source)) continue
    const rootPath = join(home, ...spec.segments)
    const resolved = await realpathPath(rootPath)
    if (!resolved.ok) {
      if (resolved.reason === 'missing') {
        rootsMissing += 1
        sourceState.missingRoots += 1
      } else {
        rootsSkipped += 1
        sourceState.skippedRoots += 1
      }
      continue
    }
    const rootReal = resolved.path
    if (seenRoots.has(rootReal)) continue
    const stat = await lstatPath(rootReal, hooks)
    if (!stat.ok) {
      rootsSkipped += 1
      sourceState.skippedRoots += 1
      continue
    }
    if (
      stat.stats.isSymbolicLink() ||
      !stat.stats.isDirectory() ||
      isSystemRoot(rootReal) ||
      rootReal === homeReal ||
      (uid !== null && stat.stats.uid !== uid)
    ) {
      rootsSkipped += 1
      sourceState.skippedRoots += 1
      continue
    }
    seenRoots.add(rootReal)
    rootsFound += 1
    sourceState.foundRoots += 1
    const kind = kindForSpec(spec)
    const ctx: WalkContext = {
      candidates,
      limits,
      hooks,
      isCancelled,
      sourceState,
      rootReal,
      source: spec.source,
      kind
    }
    if (spec.kind === 'claude') await walkClaudeRoot(ctx, rootReal)
    else if (spec.kind === 'codex-sessions') await walkCodexSessionsRoot(ctx, rootReal)
    else if (spec.kind === 'codex-archive') await walkCodexArchiveRoot(ctx, rootReal)
    else await walkDeepSeekRoot(ctx, rootReal)
    if (isCancelled()) {
      return {
        ok: false,
        code: 'cancelled',
        candidates,
        rootsFound,
        rootsMissing,
        rootsSkipped,
        sources
      }
    }
    if (sourceState.aborted) {
      // Per-source entry/file limits abort only this source; other sources
      // are still discovered and can be read and saved.
      skippedSources.add(spec.source)
    }
  }
  return { ok: true, candidates, rootsFound, rootsMissing, rootsSkipped, sources }
}
