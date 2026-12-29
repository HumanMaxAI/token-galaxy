/** Hard limits for every auto-read refresh (all can be lowered in tests only). */
export interface ReaderLimits {
  maxLineBytes: number
  maxFileBytes: number
  maxZstdWindowLog: number
  maxFilesPerSource: number
  maxEntriesPerSource: number
  maxRecordsPerSource: number
  maxDecompressedPerRefresh: number
  maxRefreshMs: number
}

export const DEFAULT_LIMITS: ReaderLimits = {
  maxLineBytes: 32 * 1024 * 1024,
  maxFileBytes: 2 * 1024 * 1024 * 1024,
  maxZstdWindowLog: 27,
  maxFilesPerSource: 50_000,
  maxEntriesPerSource: 100_000,
  // Above a heavy multi-year agent user (~500 events/day for 5 years is under
  // 1 million) and low enough that the parsed objects stay under a 1 GB heap.
  // Measured small records are about 630 bytes each; 1 million is ~630 MB.
  maxRecordsPerSource: 1_000_000,
  maxDecompressedPerRefresh: 16 * 1024 * 1024 * 1024,
  maxRefreshMs: 90_000
}

export const REQUEST_TIMEOUT_MS = 120_000
