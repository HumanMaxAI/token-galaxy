/**
 * Byte-stream line reader: splits strictly on 0x0A, never uses readline,
 * reads only up to the initial fstat size, and enforces every byte limit.
 */

import { constants as zlibConstants, createZstdDecompress } from 'node:zlib'
import type { FileHandleLike } from './fs-access'
import type { ReaderLimits } from './limits'

export interface StreamBudget {
  decompressedBytes: number
  deadlineAt: number
  clockNow: () => number
  isCancelled: () => boolean
}

export type LineReadFailureCode =
  | 'cancelled'
  | 'limit_reached'
  | 'record_limit'
  | 'unreadable'
  | 'file_too_large'
  | 'unsupported'
  | 'internal'

export type LineReadResult =
  | {
      ok: true
      decompressedBytes: number
      oversizedLines: number
      lines: number
    }
  | {
      ok: false
      code: LineReadFailureCode
      decompressedBytes: number
      oversizedLines: number
      lines: number
    }

interface ReadableLike extends AsyncIterable<Uint8Array> {
  on(event: string, listener: (value: unknown) => void): void
  destroy(): void
  pipe(destination: unknown): unknown
}

interface ZstdStreamLike extends AsyncIterable<Uint8Array> {
  on(event: string, listener: (value: unknown) => void): void
  destroy(): void
}

const textDecoder = new TextDecoder('utf-8', { fatal: false })
const READ_CHUNK_BYTES = 1024 * 1024
const ZSTD_CHUNK_BYTES = 1024 * 1024
const CHECK_EVERY_LINES = 256
const YIELD_INTERVAL_MS = 50

function concatBytes(parts: Uint8Array[], total: number): Uint8Array {
  if (parts.length === 1) return parts[0]
  const combined = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    combined.set(part, offset)
    offset += part.length
  }
  return combined
}

function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

function findNewline(chunk: Uint8Array, from: number): number {
  return chunk.indexOf(0x0a, from)
}

export async function readLinesFromHandle(options: {
  handle: FileHandleLike
  size: bigint
  compressed: boolean
  limits: ReaderLimits
  budget: StreamBudget
  onLine: (text: string, lineNumber: number) => void
  onOversizedLine?: () => void
  shouldStop?: () => boolean
}): Promise<LineReadResult> {
  const { handle, size, compressed, limits, budget, onLine } = options
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER)
  if (size < 0n || size > maxSafe) {
    return { ok: false, code: 'file_too_large', decompressedBytes: 0, oversizedLines: 0, lines: 0 }
  }
  const sizeNumber = Number(size)
  if (!compressed && sizeNumber > limits.maxFileBytes) {
    return { ok: false, code: 'file_too_large', decompressedBytes: 0, oversizedLines: 0, lines: 0 }
  }
  if (sizeNumber === 0) {
    return { ok: true, decompressedBytes: 0, oversizedLines: 0, lines: 0 }
  }

  let source: ReadableLike | null = null
  let zstd: ZstdStreamLike | null = null
  let streamError: unknown = null
  let decompressedBytes = 0
  let oversizedLines = 0
  let lines = 0

  const fail = (code: LineReadFailureCode): LineReadResult => {
    if (source) source.destroy()
    if (zstd) zstd.destroy()
    return { ok: false, code, decompressedBytes, oversizedLines, lines }
  }

  const checkBudget = (): LineReadFailureCode | null => {
    if (budget.isCancelled()) return 'cancelled'
    if (budget.clockNow() > budget.deadlineAt) return 'limit_reached'
    return null
  }

  const initial = checkBudget()
  if (initial) return { ok: false, code: initial, decompressedBytes: 0, oversizedLines: 0, lines: 0 }

  let lineParts: Uint8Array[] = []
  let lineBytes = 0
  let discarding = false
  let pendingOversized = false
  let linesSinceCheck = 0
  let lastYieldAt = Date.now()
  let stopped = false

  const flushLine = (bytes: Uint8Array): void => {
    if (stopped) return
    lines += 1
    let text: string
    try {
      text = textDecoder.decode(bytes)
    } catch {
      text = ''
    }
    onLine(text, lines)
    if (options.shouldStop && options.shouldStop()) stopped = true
  }

  const countOversized = (): void => {
    oversizedLines += 1
    if (options.onOversizedLine) options.onOversizedLine()
  }

  try {
    source = handle.createReadStream({
      start: 0,
      end: sizeNumber - 1,
      autoClose: true,
      highWaterMark: READ_CHUNK_BYTES
    }) as unknown as ReadableLike
    source.on('error', (error: unknown) => {
      if (!streamError) streamError = error
    })
    let readable: AsyncIterable<Uint8Array>
    if (compressed) {
      if (typeof createZstdDecompress !== 'function') {
        return fail('unsupported')
      }
      zstd = createZstdDecompress({
        chunkSize: ZSTD_CHUNK_BYTES,
        params: { [zlibConstants.ZSTD_d_windowLogMax]: limits.maxZstdWindowLog }
      }) as unknown as ZstdStreamLike
      zstd.on('error', (error: unknown) => {
        if (!streamError) streamError = error
      })
      source.pipe(zstd)
      readable = zstd
    } else {
      readable = source
    }

    for await (const rawChunk of readable) {
      if (streamError) return fail('unreadable')
      const chunk = rawChunk instanceof Uint8Array ? rawChunk : new Uint8Array(0)
      if (chunk.length === 0) continue
      const budgetError = checkBudget()
      if (budgetError) return fail(budgetError)
      decompressedBytes += chunk.length
      budget.decompressedBytes += chunk.length
      if (decompressedBytes > limits.maxFileBytes) return fail('file_too_large')
      if (budget.decompressedBytes > limits.maxDecompressedPerRefresh) {
        return fail('limit_reached')
      }

      let start = 0
      while (start < chunk.length) {
        const newline = findNewline(chunk, start)
        if (newline === -1) {
          const length = chunk.length - start
          if (!discarding && length > 0) {
            if (lineBytes + length > limits.maxLineBytes) {
              discarding = true
              pendingOversized = true
              lineParts = []
              lineBytes = 0
            } else {
              lineParts.push(chunk.subarray(start))
              lineBytes += length
            }
          }
          break
        }
        const segmentLength = newline - start
        if (!discarding && segmentLength > 0) {
          if (lineBytes + segmentLength > limits.maxLineBytes) {
            discarding = true
            pendingOversized = true
            lineParts = []
            lineBytes = 0
          } else {
            lineParts.push(chunk.subarray(start, newline))
            lineBytes += segmentLength
          }
        }
        if (discarding) {
          discarding = false
          pendingOversized = false
          countOversized()
        } else {
          const bytes = concatBytes(lineParts, lineBytes)
          lineParts = []
          lineBytes = 0
          flushLine(bytes)
        }
        start = newline + 1
        if (stopped) return fail('record_limit')
        linesSinceCheck += 1
        if (linesSinceCheck >= CHECK_EVERY_LINES) {
          linesSinceCheck = 0
          const budgetError = checkBudget()
          if (budgetError) return fail(budgetError)
          const now = Date.now()
          if (now - lastYieldAt >= YIELD_INTERVAL_MS) {
            await yieldToLoop()
            lastYieldAt = Date.now()
            const afterYield = checkBudget()
            if (afterYield) return fail(afterYield)
          }
        }
      }
      const afterChunk = checkBudget()
      if (afterChunk) return fail(afterChunk)
      const now = Date.now()
      if (now - lastYieldAt >= YIELD_INTERVAL_MS) {
        await yieldToLoop()
        lastYieldAt = Date.now()
        const afterYield = checkBudget()
        if (afterYield) return fail(afterYield)
      }
    }

    if (stopped) return fail('record_limit')
    if (streamError) return fail('unreadable')
    if (discarding) {
      if (pendingOversized) countOversized()
    } else if (lineBytes > 0) {
      const bytes = concatBytes(lineParts, lineBytes)
      lineParts = []
      lineBytes = 0
      flushLine(bytes)
    }
    if (stopped) return fail('record_limit')
    return { ok: true, decompressedBytes, oversizedLines, lines }
  } catch {
    if (streamError) return fail('unreadable')
    return fail('unreadable')
  } finally {
    if (source) source.destroy()
    if (zstd) zstd.destroy()
  }
}
