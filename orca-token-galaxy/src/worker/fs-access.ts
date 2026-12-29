/**
 * The only module in the worker that opens files or reads directories.
 *
 * Reads use O_RDONLY | O_NOFOLLOW | O_NONBLOCK, then fstat and a realpath
 * containment check. No write, network, process-spawn or metadata API is
 * imported here.
 */

import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative } from 'node:path'

export interface FsHooks {
  beforeOpen?: (filePath: string) => Promise<void> | void
  afterLstat?: (filePath: string) => Promise<void> | void
}

export interface FsStats {
  dev: bigint
  ino: bigint
  size: bigint
  mtimeNs: bigint
  ctimeNs: bigint
  uid: bigint
  isFile(): boolean
  isDirectory(): boolean
  isSymbolicLink(): boolean
}

export interface FileHandleLike {
  stat(options: { bigint: true }): Promise<FsStats>
  createReadStream(options: {
    start: number
    end: number
    autoClose: boolean
    highWaterMark?: number
  }): AsyncIterable<Uint8Array>
  close(): Promise<void>
}

export type LstatResult =
  | { ok: true; stats: FsStats }
  | { ok: false; reason: 'missing' | 'permission' | 'unreadable' }

export type PathResult =
  | { ok: true; path: string }
  | { ok: false; reason: 'missing' | 'permission' | 'unreadable' }

export type OpenResult =
  | { ok: true; handle: FileHandleLike }
  | { ok: false; code: 'permission_denied' | 'unreadable' | 'unsupported' }

const HAS_SAFE_FLAGS =
  typeof constants.O_RDONLY === 'number' &&
  typeof constants.O_NOFOLLOW === 'number' &&
  typeof constants.O_NONBLOCK === 'number'

/** Constant read-only flags: never exposed to callers, never constructed per call. */
export const SAFE_OPEN_FLAGS = HAS_SAFE_FLAGS
  ? constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  : 0

let fsCallCount = 0
let openCallCount = 0

export function resetFsActivity(): void {
  fsCallCount = 0
  openCallCount = 0
}

export function fsActivity(): { calls: number; opens: number } {
  return { calls: fsCallCount, opens: openCallCount }
}

function errorReason(error: unknown): 'missing' | 'permission' | 'unreadable' {
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing'
    if (code === 'EACCES' || code === 'EPERM') return 'permission'
  }
  return 'unreadable'
}

export async function lstatPath(filePath: string, hooks?: FsHooks): Promise<LstatResult> {
  fsCallCount += 1
  try {
    const stats = (await lstat(filePath, { bigint: true })) as unknown as FsStats
    return { ok: true, stats }
  } catch (error) {
    return { ok: false, reason: errorReason(error) }
  }
}

export async function realpathPath(filePath: string): Promise<PathResult> {
  fsCallCount += 1
  try {
    const resolved = await realpath(filePath)
    return { ok: true, path: resolved }
  } catch (error) {
    return { ok: false, reason: errorReason(error) }
  }
}

export async function readDirectoryNames(dirPath: string): Promise<
  { ok: true; names: string[] } | { ok: false; reason: 'missing' | 'permission' | 'unreadable' }
> {
  fsCallCount += 1
  let directory: AsyncIterable<{ name: string }> & { close(): Promise<void> } | null = null
  try {
    directory = (await opendir(dirPath)) as unknown as AsyncIterable<{ name: string }> & {
      close(): Promise<void>
    }
    const names: string[] = []
    for await (const entry of directory) {
      names.push(entry.name)
    }
    names.sort()
    return { ok: true, names }
  } catch (error) {
    return { ok: false, reason: errorReason(error) }
  } finally {
    if (directory) {
      try {
        await directory.close()
      } catch {
        // Closing an already-closed directory is harmless.
      }
    }
  }
}

/**
 * The single `open` call in the worker. Always read-only, no-follow,
 * non-blocking, and never called with caller-controlled flags.
 */
export async function openReadOnlyFile(
  filePath: string,
  hooks?: FsHooks
): Promise<OpenResult> {
  if (!HAS_SAFE_FLAGS) return { ok: false, code: 'unsupported' }
  if (hooks && hooks.beforeOpen) {
    try {
      await hooks.beforeOpen(filePath)
    } catch {
      return { ok: false, code: 'unreadable' }
    }
  }
  fsCallCount += 1
  openCallCount += 1
  try {
    const handle = (await open(filePath, SAFE_OPEN_FLAGS)) as unknown as FileHandleLike
    return { ok: true, handle }
  } catch (error) {
    const reason = errorReason(error)
    if (reason === 'permission') return { ok: false, code: 'permission_denied' }
    return { ok: false, code: 'unreadable' }
  }
}

export async function fstatFile(handle: FileHandleLike): Promise<FsStats | null> {
  fsCallCount += 1
  try {
    return await handle.stat({ bigint: true })
  } catch {
    return null
  }
}

export function isWithinRoot(rootReal: string, fileReal: string): boolean {
  const rel = relative(rootReal, fileReal)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    return false
  }
  return true
}

export function isSystemRoot(dirPath: string): boolean {
  return dirname(dirPath) === dirPath
}
