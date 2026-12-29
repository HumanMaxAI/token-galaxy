/**
 * Panel-side Local usage state, validation, merge and view-model rules.
 *
 * This module has no DOM or Orca imports so it can be tested in Node. The
 * panel validates every worker response and every stored auto value again.
 */

import {
  AUTO_COUNT_KEYS,
  AUTO_SOURCES,
  emptyCounts,
  isAutoSource,
  isPlainObject,
  isValidStoredToken,
  mergeAutoWithManual,
  readAutoState,
  safeTokenSum,
  type AutoCounts,
  type AutoSource,
  type AutoStoredState,
  type MergedUsageRow
} from '../data/auto-usage'
import type { GalaxyDataset, UsageRow, UsageSource } from '../data/import'

export const LOCAL_REQUEST_TIMEOUT_MS = 120_000

export const LOCAL_READ_DESCRIPTION =
  'Reads local Claude Code, Codex and DeepSeek Harness usage records on this computer. Read only; checks only when the panel opens or you refresh.'

export const LOCAL_LOADING_DESCRIPTION =
  'Checking this computer for Claude Code, Codex and DeepSeek Harness usage records. Read only; checks only when the panel opens or you refresh.'

export const LOCAL_NO_RECORDS_DESCRIPTION =
  'No Claude Code, Codex or DeepSeek Harness usage records were found on this computer.'

export const LOCAL_MANUAL_NOTE_TITLE = 'Manual import included.'
export const LOCAL_MANUAL_NOTE_TEXT =
  'When auto-read and manual import both cover the same source and day, the larger total is kept — totals are never added together.'

export const LOCAL_FOOTER_RIGHT = 'Read only · stays on this computer'

export type LocalSourceStatus = 'ok' | 'missing' | 'partial' | 'unreadable' | 'aborted'

export type WorkerRefreshStatus =
  | 'ok'
  | 'no_records'
  | 'partial'
  | 'invalid_request'
  | 'cancelled'
  | 'limit_reached'
  | 'storage_failed'
  | 'storage_invalid'
  | 'unsupported'
  | 'internal'

export type LocalRefreshStatus = WorkerRefreshStatus | 'unavailable'

export interface LocalRefreshResult {
  status: WorkerRefreshStatus
  counts: AutoCounts
  sources: Record<AutoSource, LocalSourceStatus> | null
}

export interface LocalUsageSnapshot {
  reading: boolean
  status: LocalRefreshStatus | null
  sources: Record<AutoSource, LocalSourceStatus> | null
  counts: AutoCounts
  durationMs: number | null
  autoStateError: 'storage_failed' | 'storage_invalid' | null
}

export interface LocalAutoRead {
  ok: boolean
  state: AutoStoredState | null
  code?: 'storage_failed' | 'storage_invalid'
}

export function initialLocalLoadingSnapshot(): LocalUsageSnapshot {
  return {
    reading: true,
    status: null,
    sources: null,
    counts: emptyCounts(),
    durationMs: null,
    autoStateError: null
  }
}

export function localUsageAfterClear(previous?: LocalUsageSnapshot | null): LocalUsageSnapshot {
  return {
    reading: false,
    status: 'no_records',
    sources: previous?.sources ?? null,
    counts: emptyCounts(),
    durationMs: null,
    autoStateError: null
  }
}

function cloneCountsSafe(value: unknown): AutoCounts | null {
  if (!isPlainObject(value)) return null
  const keys = Object.keys(value)
  if (keys.length !== AUTO_COUNT_KEYS.length) return null
  const counts: Record<string, number> = {}
  for (const key of AUTO_COUNT_KEYS) {
    if (!Object.hasOwn(value, key)) return null
    const entry = value[key]
    if (typeof entry !== 'number' || !Number.isSafeInteger(entry) || entry < 0) return null
    counts[key] = entry
  }
  return counts as AutoCounts
}

const WORKER_STATUSES: readonly WorkerRefreshStatus[] = [
  'ok',
  'no_records',
  'partial',
  'invalid_request',
  'cancelled',
  'limit_reached',
  'storage_failed',
  'storage_invalid',
  'unsupported',
  'internal'
]

const SOURCE_STATUSES: readonly LocalSourceStatus[] = [
  'ok',
  'missing',
  'partial',
  'unreadable',
  'aborted'
]

export function parseRefreshResult(value: unknown): LocalRefreshResult | null {
  if (!isPlainObject(value)) return null
  const keys = Object.keys(value)
  if (keys.length !== 3) return null
  if (typeof value.status !== 'string') return null
  if (!WORKER_STATUSES.includes(value.status as WorkerRefreshStatus)) return null
  const counts = cloneCountsSafe(value.counts)
  if (!counts) return null
  let sources: Record<AutoSource, LocalSourceStatus> | null = null
  if (value.sources !== null) {
    if (!isPlainObject(value.sources)) return null
    const sourceKeys = Object.keys(value.sources)
    if (sourceKeys.length !== AUTO_SOURCES.length) return null
    const parsed: Partial<Record<AutoSource, LocalSourceStatus>> = {}
    for (const source of AUTO_SOURCES) {
      if (!Object.hasOwn(value.sources, source)) return null
      const status = value.sources[source]
      if (typeof status !== 'string' || !SOURCE_STATUSES.includes(status as LocalSourceStatus)) {
        return null
      }
      parsed[source] = status as LocalSourceStatus
    }
    sources = parsed as Record<AutoSource, LocalSourceStatus>
  }
  return {
    status: value.status as WorkerRefreshStatus,
    counts,
    sources
  }
}

export async function readLocalAutoState(storage: {
  get(key: string): Promise<unknown>
}): Promise<LocalAutoRead> {
  let result: Awaited<ReturnType<typeof readAutoState>>
  try {
    result = await readAutoState(storage)
  } catch {
    return { ok: false, state: null, code: 'storage_failed' }
  }
  if (!result.ok) {
    return {
      ok: false,
      state: null,
      code: result.code === 'storage_failed' ? 'storage_failed' : 'storage_invalid'
    }
  }
  return { ok: true, state: result.state }
}

export function snapshotAfterStorageRead(read: LocalAutoRead): LocalUsageSnapshot {
  if (!read.ok) {
    return {
      reading: false,
      status: null,
      sources: null,
      counts: emptyCounts(),
      durationMs: null,
      autoStateError: read.code ?? 'storage_invalid'
    }
  }
  return {
    reading: read.state === null,
    status: null,
    sources: null,
    counts: emptyCounts(),
    durationMs: null,
    autoStateError: null
  }
}

export interface MergedDisplay {
  dataset: GalaxyDataset
  mergedRows: MergedUsageRow[]
  autoRowCount: number
  manualAgents: string[]
}

function manualAgentsOf(dataset: GalaxyDataset): string[] {
  const agents = new Set<string>()
  for (const source of dataset.sources) {
    if (typeof source.agent === 'string' && source.agent.length > 0) {
      agents.add(source.agent)
    }
  }
  return [...agents].sort()
}

export function mergeManualAndAuto(
  autoState: AutoStoredState | null,
  manualDataset: GalaxyDataset
): MergedDisplay {
  const manualAgents = manualAgentsOf(manualDataset)
  if (!autoState || autoState.rows.length === 0) {
    return {
      dataset: manualDataset,
      mergedRows: [],
      autoRowCount: 0,
      manualAgents
    }
  }
  const mergedRows = mergeAutoWithManual(autoState.rows, manualDataset.sources)
  const bySource = new Map<string, MergedUsageRow[]>()
  for (const row of mergedRows) {
    const group = bySource.get(row.source)
    if (group) group.push(row)
    else bySource.set(row.source, [row])
  }
  const autoSourceNames = new Set<string>(AUTO_SOURCES)
  const manualTimezones = new Map<string, string>()
  for (const source of manualDataset.sources) {
    if (!manualTimezones.has(source.agent)) manualTimezones.set(source.agent, source.timezone)
  }
  const sources: UsageSource[] = []
  for (const [agent, rows] of [...bySource.entries()].sort((left, right) => {
    return left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0
  })) {
    const combined = new Map<string, UsageRow>()
    for (const row of rows) {
      if (!isValidStoredToken(row.totalTokens)) continue
      const key = `${row.date}\u0000${row.model}`
      const existing = combined.get(key)
      if (existing) {
        const sum = safeTokenSum(existing.totalTokens, row.totalTokens)
        if (sum === null) continue
        existing.totalTokens = sum
      } else {
        combined.set(key, {
          date: row.date,
          model: row.model,
          totalTokens: row.totalTokens
        })
      }
    }
    const usageRows = [...combined.values()].sort((left, right) => {
      if (left.date !== right.date) return left.date < right.date ? -1 : 1
      if (left.model !== right.model) return left.model < right.model ? -1 : 1
      return 0
    })
    if (usageRows.length === 0) continue
    const from = usageRows[0].date
    const to = usageRows[usageRows.length - 1].date
    const timezone = autoSourceNames.has(agent)
      ? autoState.index.timezone
      : manualTimezones.get(agent) ?? autoState.index.timezone
    sources.push({
      sourceId: `local:${agent}`,
      agent,
      timezone,
      coverage: { from, to },
      rows: usageRows
    })
  }
  return {
    dataset: { formatVersion: 1, sources },
    mergedRows,
    autoRowCount: autoState.rows.length,
    manualAgents
  }
}

export function manualAgentsForDataset(dataset: GalaxyDataset): string[] {
  return manualAgentsOf(dataset)
}

/* ------------------------------------------------------------------ */
/* Refresh service (single-flight, abortable, testable)                */
/* ------------------------------------------------------------------ */

export interface LocalUsageServiceOptions {
  storage: { get(key: string): Promise<unknown> }
  request: (signal: AbortSignal) => Promise<unknown>
  now?: () => number
  onUpdate?: (autoState: AutoStoredState | null, snapshot: LocalUsageSnapshot) => void
}

export interface LocalUsageService {
  initialize(): Promise<LocalUsageSnapshot>
  refresh(): Promise<LocalUsageSnapshot>
  cancel(): void
  cancelAndWait(): Promise<void>
  resetAfterClear(): void
  syncAfterRead(autoState: AutoStoredState | null, snapshot: LocalUsageSnapshot): void
  autoState(): AutoStoredState | null
  snapshot(): LocalUsageSnapshot
  isReading(): boolean
}

export function cloneSnapshot(snapshot: LocalUsageSnapshot): LocalUsageSnapshot {
  return {
    reading: snapshot.reading,
    status: snapshot.status,
    sources: snapshot.sources ? { ...snapshot.sources } : null,
    counts: { ...snapshot.counts },
    durationMs: snapshot.durationMs,
    autoStateError: snapshot.autoStateError
  }
}

export function createLocalUsageService(
  options: LocalUsageServiceOptions
): LocalUsageService {
  const now = options.now ?? (() => Date.now())
  let state: AutoStoredState | null = null
  let snapshot = initialLocalLoadingSnapshot()
  let active: { controller: AbortController; promise: Promise<LocalUsageSnapshot> } | null = null
  const emit = (): void => {
    if (options.onUpdate) options.onUpdate(state, cloneSnapshot(snapshot))
  }
  const initialize = async (): Promise<LocalUsageSnapshot> => {
    if (active) {
      active.controller.abort()
      try {
        await active.promise
      } catch {
        // Ignore a cancelled older request.
      }
    }
    const read = await readLocalAutoState(options.storage)
    if (read.ok) {
      state = read.state
      snapshot = snapshotAfterStorageRead(read)
    } else {
      state = null
      snapshot = snapshotAfterStorageRead(read)
    }
    emit()
    return cloneSnapshot(snapshot)
  }
  const refresh = (): Promise<LocalUsageSnapshot> => {
    if (active) return active.promise
    const controller = new AbortController()
    const started = now()
    snapshot = { ...snapshot, reading: true }
    emit()
    const promise = (async (): Promise<LocalUsageSnapshot> => {
      let status: LocalRefreshStatus
      let sources: Record<AutoSource, LocalSourceStatus> | null = null
      let counts: AutoCounts = emptyCounts()
      try {
        const raw = await options.request(controller.signal)
        const parsed = parseRefreshResult(raw)
        if (!parsed) {
          status = 'internal'
        } else {
          status = parsed.status
          sources = parsed.sources
          counts = parsed.counts
        }
      } catch (error) {
        const code =
          error && typeof error === 'object'
            ? (error as { code?: unknown }).code
            : undefined
        if (controller.signal.aborted || code === 'cancelled') status = 'cancelled'
        else if (code === 'unavailable' || code === 'unknown_method') status = 'unavailable'
        else status = 'internal'
      }
      let read: LocalAutoRead
      try {
        read = await readLocalAutoState(options.storage)
      } catch {
        read = { ok: false, state: null, code: 'storage_failed' }
      }
      let autoStateError: 'storage_failed' | 'storage_invalid' | null = null
      if (read.ok) {
        state = read.state
      } else {
        autoStateError = read.code ?? 'storage_invalid'
      }
      snapshot = {
        reading: false,
        status,
        sources,
        counts,
        durationMs: Math.max(0, now() - started),
        autoStateError
      }
      active = null
      emit()
      return cloneSnapshot(snapshot)
    })()
    active = { controller, promise }
    return promise
  }
  const cancel = (): void => {
    if (active) active.controller.abort()
  }
  const cancelAndWait = async (): Promise<void> => {
    const current = active
    if (!current) return
    current.controller.abort()
    try {
      await current.promise
    } catch {
      // The promise maps errors to snapshots.
    }
  }
  const resetAfterClear = (): void => {
    state = null
    snapshot = localUsageAfterClear(snapshot)
  }
  const syncAfterRead = (
    autoState: AutoStoredState | null,
    nextSnapshot: LocalUsageSnapshot
  ): void => {
    state = autoState
    snapshot = cloneSnapshot(nextSnapshot)
  }
  return {
    initialize,
    refresh,
    cancel,
    cancelAndWait,
    resetAfterClear,
    syncAfterRead,
    autoState: () => state,
    snapshot: () => cloneSnapshot(snapshot),
    isReading: () => active !== null
  }
}

/* ------------------------------------------------------------------ */
/* Card view model                                                     */
/* ------------------------------------------------------------------ */

export type LocalCardState = 'loading' | 'normal' | 'no_records' | 'partial' | 'error'

export type LocalPillKind = 'reading' | 'ok' | 'warn' | 'neutral'

export interface LocalSourceView {
  id: AutoSource
  label: string
  color: string
  failed: boolean
  pending: boolean
  auto: boolean
  manual: boolean
}

export interface LocalNoteView {
  kind: 'warn' | 'info'
  title: string | null
  text: string
}

export interface LocalCardView {
  state: LocalCardState
  expanded: boolean
  pillKind: LocalPillKind
  pillText: string
  description: string
  sources: LocalSourceView[]
  note: LocalNoteView | null
  summaryText: string
  footerLeft: string
  footerRight: string
  refreshLabel: string
  refreshDisabled: boolean
  updatedLabel: string
  hasData: boolean
}

const SOURCE_LABELS: Record<AutoSource, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  deepseek: 'DeepSeek Harness'
}

const SOURCE_COLORS: Record<AutoSource, string> = {
  'claude-code': '#e76624',
  codex: '#338ced',
  deepseek: '#00a888'
}

function isFailedStatus(status: LocalSourceStatus): boolean {
  return status === 'partial' || status === 'unreadable' || status === 'aborted'
}

function updatedParts(
  updatedAt: number,
  timezone: string
): { time: string; date: string } | null {
  if (!Number.isFinite(updatedAt)) return null
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    })
    const parts = formatter.formatToParts(new Date(updatedAt))
    let month = ''
    let day = ''
    let hour = ''
    let minute = ''
    for (const part of parts) {
      if (part.type === 'month') month = part.value
      else if (part.type === 'day') day = part.value
      else if (part.type === 'hour') hour = part.value
      else if (part.type === 'minute') minute = part.value
    }
    if (!hour || !minute) return null
    return { time: `${hour}:${minute}`, date: `${month} ${Number(day)}` }
  } catch {
    return null
  }
}

export function formatUpdatedLabel(
  updatedAt: number,
  timezone: string,
  nowMs: number
): string {
  const parts = updatedParts(updatedAt, timezone)
  if (!parts) return 'Updated'
  const nowParts = updatedParts(nowMs, timezone)
  if (nowParts && nowParts.date === parts.date) return `Updated ${parts.time}`
  return `Updated ${parts.date}, ${parts.time}`
}

export function formatLastChecked(
  prefix: 'Last updated' | 'Last checked',
  updatedAt: number,
  timezone: string,
  nowMs: number,
  durationMs: number | null
): string {
  const parts = updatedParts(updatedAt, timezone)
  if (!parts) return prefix
  const nowParts = updatedParts(nowMs, timezone)
  const when = nowParts && nowParts.date === parts.date ? `Today at ${parts.time}` : `${parts.date} at ${parts.time}`
  const duration =
    durationMs === null || !Number.isFinite(durationMs)
      ? ''
      : ` · ${(Math.max(0, durationMs) / 1000).toFixed(1)} s`
  return `${prefix} ${when}${duration}`
}

function errorPresentation(status: LocalRefreshStatus | 'storage_invalid' | 'storage_failed'): {
  pill: string
  note: string
} {
  if (status === 'storage_failed') {
    return {
      pill: 'Could not save',
      note: 'Local usage could not be saved. Existing data is still shown.'
    }
  }
  if (status === 'storage_invalid') {
    return {
      pill: 'Could not load',
      note: 'Saved local usage data could not be loaded and was not overwritten. Manual import data is still shown.'
    }
  }
  if (status === 'unsupported') {
    return {
      pill: 'Not supported',
      note: 'Local usage reading is not supported on this system.'
    }
  }
  if (status === 'limit_reached') {
    return {
      pill: 'Stopped',
      note: 'Local usage reading stopped at a safety limit. Existing data is still shown.'
    }
  }
  return {
    pill: 'Could not read',
    note: 'Local usage could not be read. Existing data is still shown.'
  }
}

export function buildLocalCardView(input: {
  snapshot: LocalUsageSnapshot | null
  autoState: AutoStoredState | null
  manualAgents: string[]
  expanded: boolean
  nowMs: number
}): LocalCardView {
  const snapshot = input.snapshot ?? initialLocalLoadingSnapshot()
  const autoState = input.autoState
  const hasAutoRows = Boolean(autoState && autoState.rows.length > 0)
  const manualAgents = new Set(input.manualAgents)
  const manualIncluded = input.manualAgents.length > 0
  const sourcesRecord = snapshot.sources
  const failedSources = sourcesRecord
    ? AUTO_SOURCES.filter((source) => isFailedStatus(sourcesRecord[source]))
    : []
  const failedNames = failedSources.map((source) => SOURCE_LABELS[source])
  const hasWorkerError =
    snapshot.status !== null &&
    ['invalid_request', 'limit_reached', 'storage_failed', 'storage_invalid', 'unsupported', 'internal', 'unavailable'].includes(
      snapshot.status
    )
  const hasStorageError = snapshot.autoStateError !== null
  const isError = hasStorageError || (hasWorkerError && !snapshot.reading)
  const reading = snapshot.reading
  const updatedAt = autoState ? autoState.index.updatedAt : null
  const timezone = autoState ? autoState.index.timezone : 'UTC'

  const makeSourceViews = (pending: boolean, failedList: AutoSource[]): LocalSourceView[] =>
    AUTO_SOURCES.map((source) => {
      const failed = failedList.includes(source)
      return {
        id: source,
        label: SOURCE_LABELS[source],
        color: SOURCE_COLORS[source],
        failed,
        pending: pending && !failed,
        auto: manualIncluded,
        manual: manualAgents.has(source)
      }
    })

  if (isError) {
    const errorCode = snapshot.autoStateError ?? (snapshot.status as LocalRefreshStatus)
    const presentation = errorPresentation(errorCode)
    const footerLeft = updatedAt !== null
      ? formatLastChecked('Last updated', updatedAt, timezone, input.nowMs, snapshot.durationMs)
      : 'Last attempt just now'
    return {
      state: 'error',
      expanded: true,
      pillKind: 'warn',
      pillText: presentation.pill,
      description: LOCAL_READ_DESCRIPTION,
      sources: makeSourceViews(false, []),
      note: { kind: 'warn', title: null, text: presentation.note },
      summaryText: '',
      footerLeft,
      footerRight: LOCAL_FOOTER_RIGHT,
      refreshLabel: reading ? 'Reading…' : 'Refresh',
      refreshDisabled: reading,
      updatedLabel: updatedAt !== null
        ? formatUpdatedLabel(updatedAt, timezone, input.nowMs)
        : '',
      hasData: hasAutoRows
    }
  }

  if (reading && !hasAutoRows) {
    return {
      state: 'loading',
      expanded: true,
      pillKind: 'reading',
      pillText: 'Reading…',
      description: LOCAL_LOADING_DESCRIPTION,
      sources: makeSourceViews(true, []),
      note: null,
      summaryText: '',
      footerLeft: 'First read started just now',
      footerRight: LOCAL_FOOTER_RIGHT,
      refreshLabel: 'Reading…',
      refreshDisabled: true,
      updatedLabel: '',
      hasData: false
    }
  }

  if (snapshot.status === 'partial' || (failedSources.length > 0 && !reading)) {
    const okCount = 3 - failedSources.length
    const names = failedNames.length > 0 ? failedNames : ['A source']
    const joinedNames =
      names.length === 1
        ? names[0]
        : names.length === 2
          ? `${names[0]} and ${names[1]}`
          : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
    const pronoun = names.length === 1 ? 'it' : 'them'
    const footerLeft = updatedAt !== null
      ? formatLastChecked('Last updated', updatedAt, timezone, input.nowMs, snapshot.durationMs)
      : 'Last checked just now'
    return {
      state: 'partial',
      expanded: true,
      pillKind: 'warn',
      pillText: `Partial · ${okCount} of 3 sources`,
      description: LOCAL_READ_DESCRIPTION,
      sources: makeSourceViews(false, failedSources),
      note: {
        kind: 'warn',
        title: `${joinedNames} could not be read.`,
        text: `Still showing the last saved data; today's new usage from ${pronoun} is not included yet.`
      },
      summaryText: '',
      footerLeft,
      footerRight: LOCAL_FOOTER_RIGHT,
      refreshLabel: reading ? 'Reading…' : 'Refresh',
      refreshDisabled: reading,
      updatedLabel: updatedAt !== null
        ? formatUpdatedLabel(updatedAt, timezone, input.nowMs)
        : '',
      hasData: hasAutoRows
    }
  }

  if (!hasAutoRows) {
    const footerLeft = updatedAt !== null
      ? formatLastChecked('Last checked', updatedAt, timezone, input.nowMs, snapshot.durationMs)
      : 'Last checked just now'
    return {
      state: 'no_records',
      expanded: true,
      pillKind: 'neutral',
      pillText: 'No records',
      description: LOCAL_NO_RECORDS_DESCRIPTION,
      sources: makeSourceViews(false, []),
      note: null,
      summaryText: '',
      footerLeft,
      footerRight: LOCAL_FOOTER_RIGHT,
      refreshLabel: reading ? 'Reading…' : 'Refresh',
      refreshDisabled: reading,
      updatedLabel: updatedAt !== null
        ? formatUpdatedLabel(updatedAt, timezone, input.nowMs)
        : '',
      hasData: false
    }
  }

  // Normal compact one-line summary with expandable details.
  const updatedLabel = updatedAt !== null
    ? formatUpdatedLabel(updatedAt, timezone, input.nowMs)
    : 'Updated'
  const footerLeft = updatedAt !== null
    ? formatLastChecked('Last updated', updatedAt, timezone, input.nowMs, snapshot.durationMs)
    : 'Last checked just now'
  const note: LocalNoteView | null = manualIncluded
    ? {
        kind: 'info',
        title: LOCAL_MANUAL_NOTE_TITLE,
        text: LOCAL_MANUAL_NOTE_TEXT
      }
    : null
  return {
    state: 'normal',
    expanded: input.expanded,
    pillKind: 'ok',
    pillText: 'Up to date',
    description: LOCAL_READ_DESCRIPTION,
    sources: makeSourceViews(false, []),
    note,
    summaryText: updatedLabel,
    footerLeft,
    footerRight: LOCAL_FOOTER_RIGHT,
    refreshLabel: reading ? 'Reading…' : 'Refresh',
    refreshDisabled: reading,
    updatedLabel,
    hasData: true
  }
}
