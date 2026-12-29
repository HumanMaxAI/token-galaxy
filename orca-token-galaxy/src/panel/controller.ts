/**
 * Panel state transitions, kept free of DOM code so they can be tested in Node.
 *
 * The whole dataset is stored under one storage key. A save writes the complete
 * new dataset in one call; if that call fails, the controller keeps the previous
 * dataset in memory and makes a best-effort rollback in storage, so a failed
 * write never leaves half of a new import behind.
 */

import {
  emptyDataset,
  importUsageJson,
  validateDataset,
  type GalaxyDataset,
  type ImportErrorCode
} from '../data/import'
import { type AutoStoredState } from '../data/auto-usage'
import {
  localUsageAfterClear,
  mergeManualAndAuto,
  readLocalAutoState,
  snapshotAfterStorageRead,
  type LocalUsageSnapshot
} from './local-usage'
import { buildDisplayInsights } from './local-insights'

export const DATASET_STORAGE_KEY = 'token-galaxy.dataset.v1'
export const DEFAULT_BUNDLE_STORAGE_KEY = 'token-galaxy.default-bundle.v1'
export const INSIGHTS_STORAGE_KEY = 'token-galaxy.insights.v1'

export interface DefaultBundle {
  id: string
  files: string[]
  insights?: string
}

export interface DefaultBundleResult {
  applied: boolean
  importedCount: number
  skipped: string[]
  model: PanelModel
}

export interface PanelStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
  keys?: () => Promise<string[]>
}

export type NoticeKind = 'info' | 'success' | 'error'

export interface Notice {
  kind: NoticeKind
  text: string
}

export interface PendingImport {
  text: string
  fileName: string | null
}

export interface PanelModel {
  dataset: GalaxyDataset
  /** The persisted manual-import dataset; dataset is the merged display view. */
  manualDataset?: GalaxyDataset
  /** Validated automatic rows kept in memory for display merging. */
  autoState?: AutoStoredState | null
  /** Local usage card state (plugin only; standalone leaves this absent). */
  localUsage?: LocalUsageSnapshot | null
  notice: Notice | null
  pending: PendingImport | null
  insights: string | null
  /** Optional insights string shown in the panel (manual + automatic). */
  displayInsights?: string | null
}

export interface PanelActionResult {
  ok: boolean
  model: PanelModel
  code?: ImportErrorCode
  status?: 'added' | 'replaced' | 'duplicate' | 'agent_required'
}

export function initialModel(): PanelModel {
  return {
    dataset: emptyDataset(),
    manualDataset: emptyDataset(),
    autoState: null,
    localUsage: null,
    notice: null,
    pending: null,
    insights: null,
    displayInsights: null
  }
}

export function manualDatasetOf(model: PanelModel): GalaxyDataset {
  return model.manualDataset ?? model.dataset
}

function withManualDataset(model: PanelModel, manual: GalaxyDataset): PanelModel {
  const merged = mergeManualAndAuto(model.autoState ?? null, manual).dataset
  return {
    ...model,
    dataset: merged,
    manualDataset: manual,
    displayInsights: buildDisplayInsights(
      model.insights,
      model.autoState?.rows ?? null,
      manual.sources
    )
  }
}

function errorSummary(error: unknown): string {
  if (error && typeof error === 'object') {
    const record = error as { code?: unknown; message?: unknown }
    const code = typeof record.code === 'string' ? record.code : ''
    const message = typeof record.message === 'string' ? record.message : ''
    if (code && message) return `${code}: ${message}`
    if (message) return message
    if (code) return code
  }
  if (error instanceof Error) return error.message
  return String(error)
}

function isStorageLimitError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const record = error as { code?: unknown; message?: unknown }
  if (record.code === 'too_large') return true
  if (typeof record.message === 'string' && /too[_ ]large|quota|limit|size/i.test(record.message)) {
    return true
  }
  return false
}

export async function loadPanelModel(storage: PanelStorage): Promise<PanelModel> {
  let raw: unknown
  let rawInsights: unknown = null
  try {
    raw = await storage.get(DATASET_STORAGE_KEY)
    try {
      rawInsights = await storage.get(INSIGHTS_STORAGE_KEY)
    } catch {
      rawInsights = null
    }
  } catch (error) {
    return {
      dataset: emptyDataset(),
      manualDataset: emptyDataset(),
      autoState: null,
      localUsage: null,
      pending: null,
      insights: null,
      displayInsights: null,
      notice: {
        kind: 'error',
        text: `Could not read saved data (${errorSummary(error)}). Starting with no data.`
      }
    }
  }
  const insights = typeof rawInsights === 'string' ? rawInsights : null
  if (raw === null || raw === undefined) return initialModel()
  const dataset = validateDataset(raw)
  if (!dataset) {
    return {
      dataset: emptyDataset(),
      manualDataset: emptyDataset(),
      autoState: null,
      localUsage: null,
      pending: null,
      insights: null,
      displayInsights: null,
      notice: {
        kind: 'error',
        text: 'Saved data was invalid or from an unknown version and was ignored. Existing plugin data was not deleted.'
      }
    }
  }
  return {
    dataset,
    manualDataset: dataset,
    autoState: null,
    localUsage: null,
    notice: null,
    pending: null,
    insights,
    displayInsights: insights
  }
}

async function restoreDatasetSnapshot(
  storage: PanelStorage,
  snapshot: GalaxyDataset
): Promise<void> {
  if (snapshot.sources.length === 0) {
    await storage.delete(DATASET_STORAGE_KEY)
  } else {
    await storage.set(DATASET_STORAGE_KEY, snapshot)
  }
}

async function restoreInsightsSnapshot(
  storage: PanelStorage,
  snapshot: string | null
): Promise<void> {
  if (snapshot === null) {
    await storage.delete(INSIGHTS_STORAGE_KEY)
  } else {
    await storage.set(INSIGHTS_STORAGE_KEY, snapshot)
  }
}

async function writeInsightsAtomically(
  storage: PanelStorage,
  next: string | null,
  previous: string | null
): Promise<unknown | null> {
  if (next === previous) return null
  try {
    await restoreInsightsSnapshot(storage, next)
    return null
  } catch (error) {
    // Best effort restore of the previous insights snapshot. This also repairs
    // a backend that wrote part of the value before failing, and removes a
    // stale/partial key when the previous value was null.
    try {
      await restoreInsightsSnapshot(storage, previous)
    } catch {
      // The previous value may still be intact; loadPanelModel validates on next open.
    }
    return error
  }
}

async function writeDatasetAtomically(
  storage: PanelStorage,
  next: GalaxyDataset,
  previous: GalaxyDataset
): Promise<unknown | null> {
  try {
    await storage.set(DATASET_STORAGE_KEY, next)
    return null
  } catch (error) {
    // Best effort restore of the previous snapshot. This also repairs a storage
    // backend that wrote part of the value before failing.
    try {
      await restoreDatasetSnapshot(storage, previous)
    } catch {
      // The previous value may still be intact; loadPanelModel validates on next open.
    }
    return error
  }
}

function singleLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function describeSkippedFile(
  index: number,
  code: string | undefined,
  message: string
): string {
  const reason = singleLine(message)
  const short = reason.length > 110 ? `${reason.slice(0, 107)}...` : reason
  return `file ${index + 1}${code ? ` (${code})` : ''}: ${short}`
}

/**
 * Imports the installed default bundle once per bundle id.
 *
 * Each file is applied independently with the normal import rules (replace,
 * conflict, validation). Skipped files leave the dataset unchanged and are
 * reported in one notice. The dataset and the applied bundle id are saved
 * together; a failure on either write rolls both back so the next open retries.
 *
 * A bundle that keeps its id but adds or changes its `insights` string (the
 * 0.1.3 -> 0.2.0 upgrade) applies only the new insights: the existing dataset
 * is kept without re-importing its files. After Clear data the dataset is
 * empty, so a reopen does not write the bundle's insights back on its own; the
 * kept bundle id still stops files from being imported again.
 */
export async function applyDefaultBundle(
  model: PanelModel,
  storage: PanelStorage,
  bundle: DefaultBundle
): Promise<DefaultBundleResult> {
  if (!bundle.id) {
    return { applied: false, importedCount: 0, skipped: [], model }
  }
  let previousId: string | null
  try {
    const raw = await storage.get(DEFAULT_BUNDLE_STORAGE_KEY)
    previousId = typeof raw === 'string' ? raw : null
  } catch (error) {
    return {
      applied: false,
      importedCount: 0,
      skipped: [],
      model: {
        ...model,
        notice: {
          kind: 'error',
          text: `Could not read default data state (${errorSummary(
            error
          )}). Existing data was kept; it will be retried next time.`
        }
      }
    }
  }
  const nextInsights = typeof bundle.insights === 'string' ? bundle.insights : null
  if (previousId === bundle.id) {
    if (
      nextInsights === null ||
      model.insights === nextInsights ||
      model.dataset.sources.length === 0
    ) {
      return { applied: false, importedCount: 0, skipped: [], model }
    }
    const insightsError = await writeInsightsAtomically(
      storage,
      nextInsights,
      model.insights
    )
    if (insightsError !== null) {
      const limitHint = isStorageLimitError(insightsError)
        ? ' The plugin storage may be full or have a size limit.'
        : ''
      return {
        applied: false,
        importedCount: 0,
        skipped: [],
        model: {
          ...model,
          notice: {
            kind: 'error',
            text: `Could not save default data (${errorSummary(
              insightsError
            )}).${limitHint} Existing data was kept; it will be retried next time.`
          }
        }
      }
    }
    return {
      applied: true,
      importedCount: 0,
      skipped: [],
      model: {
        ...model,
        insights: nextInsights,
        displayInsights: buildDisplayInsights(
          nextInsights,
          model.autoState?.rows ?? null,
          manualDatasetOf(model).sources
        )
      }
    }
  }

  const files = Array.isArray(bundle.files) ? bundle.files : []
  const previousManual = manualDatasetOf(model)
  let working = previousManual
  let importedCount = 0
  const skipped: string[] = []
  for (let index = 0; index < files.length; index++) {
    const text = files[index]
    if (typeof text !== 'string') {
      skipped.push(`file ${index + 1}: not text`)
      continue
    }
    // All bundled files carry an explicit agent, so no agent chooser is used.
    const result = importUsageJson(text, working)
    if (!result.ok) {
      skipped.push(describeSkippedFile(index, result.code, result.message))
      continue
    }
    importedCount += 1
    if (result.status !== 'duplicate') working = result.dataset
  }

  const writeError = await writeDatasetAtomically(storage, working, previousManual)
  if (writeError !== null) {
    const limitHint = isStorageLimitError(writeError)
      ? ' The plugin storage may be full or have a size limit.'
      : ''
    return {
      applied: false,
      importedCount: 0,
      skipped,
      model: {
        ...model,
        notice: {
          kind: 'error',
          text: `Could not save default data (${errorSummary(
            writeError
          )}).${limitHint} Existing data was kept; it will be retried next time.`
        }
      }
    }
  }

  const insightsError = await writeInsightsAtomically(
    storage,
    nextInsights,
    model.insights
  )
  if (insightsError !== null) {
    try {
      await restoreDatasetSnapshot(storage, previousManual)
    } catch {
      // Best effort rollback; the previous snapshot is validated on next open.
    }
    return {
      applied: false,
      importedCount: 0,
      skipped,
      model: {
        ...model,
        notice: {
          kind: 'error',
          text: `Could not save default data (${errorSummary(
            insightsError
          )}). Existing data was kept; it will be retried next time.`
        }
      }
    }
  }

  try {
    await storage.set(DEFAULT_BUNDLE_STORAGE_KEY, bundle.id)
  } catch (idError) {
    try {
      await restoreInsightsSnapshot(storage, model.insights)
    } catch {
      // Best effort rollback; the next open can repair the insights section.
    }
    try {
      await restoreDatasetSnapshot(storage, previousManual)
    } catch {
      // Best effort rollback; the previous snapshot is validated on next open.
    }
    try {
      if (previousId === null) {
        await storage.delete(DEFAULT_BUNDLE_STORAGE_KEY)
      } else {
        await storage.set(DEFAULT_BUNDLE_STORAGE_KEY, previousId)
      }
    } catch {
      // The id was not recorded, so the next open retries the bundle.
    }
    return {
      applied: false,
      importedCount: 0,
      skipped,
      model: {
        ...model,
        notice: {
          kind: 'error',
          text: `Could not save default data state (${errorSummary(
            idError
          )}). Existing data was kept; it will be retried next time.`
        }
      }
    }
  }

  const notice: Notice | null =
    skipped.length > 0
      ? {
          kind: 'error',
          text: `Default data: imported ${importedCount} of ${files.length} files, skipped ${
            skipped.length
          }: ${skipped.join('; ')}`
        }
      : model.notice
  return {
    applied: true,
    importedCount,
    skipped,
    model: withManualDataset(
      { ...model, pending: null, insights: nextInsights, notice },
      working
    )
  }
}

export async function importPanelText(
  model: PanelModel,
  storage: PanelStorage,
  text: string,
  options: { agent?: string | null; fileName?: string | null } = {}
): Promise<PanelActionResult> {
  const manual = manualDatasetOf(model)
  const result = importUsageJson(text, manual, { agent: options.agent })
  if (!result.ok) {
    if (result.code === 'agent_required') {
      return {
        ok: false,
        code: result.code,
        status: 'agent_required',
        model: {
          ...model,
          pending: { text, fileName: options.fileName ?? null },
          notice: { kind: 'info', text: result.message }
        }
      }
    }
    return {
      ok: false,
      code: result.code,
      model: {
        ...model,
        pending: null,
        notice: { kind: 'error', text: result.message }
      }
    }
  }
  if (result.status === 'duplicate') {
    return {
      ok: true,
      status: 'duplicate',
      model: {
        ...model,
        pending: null,
        notice: { kind: 'info', text: result.message }
      }
    }
  }

  const writeError = await writeDatasetAtomically(storage, result.dataset, manual)
  if (writeError !== null) {
    const limitHint = isStorageLimitError(writeError)
      ? ' The plugin storage may be full or have a size limit.'
      : ''
    return {
      ok: false,
      code: 'storage_failed',
      model: {
        ...model,
        pending: null,
        notice: {
          kind: 'error',
          text: `Could not save data (${errorSummary(writeError)}).${limitHint} Existing data was kept.`
        }
      }
    }
  }

  return {
    ok: true,
    status: result.status,
    model: withManualDataset(
      {
        ...model,
        pending: null,
        notice: { kind: 'success', text: result.message }
      },
      result.dataset
    )
  }
}

export function shouldShowClearData(model: PanelModel): boolean {
  if (model.dataset.sources.length > 0) return true
  const error = model.localUsage && model.localUsage.autoStateError
  return error === 'storage_invalid' || error === 'storage_failed'
}

const CLEARED_NOTICE = 'Cleared all Token Galaxy data from this plugin.'

export async function modelAfterUnconfirmedClear(storage: PanelStorage): Promise<PanelModel> {
  const loaded = await loadPanelModel(storage)
  const read = await readLocalAutoState(storage)
  const autoState = read.ok ? read.state : null
  const manual = manualDatasetOf(loaded)
  const merged = mergeManualAndAuto(autoState, manual)
  const nothingSaved =
    read.ok &&
    (autoState === null || autoState.rows.length === 0) &&
    manual.sources.length === 0 &&
    loaded.insights === null &&
    loaded.notice === null
  if (nothingSaved) {
    return {
      dataset: emptyDataset(),
      manualDataset: emptyDataset(),
      autoState: null,
      localUsage: localUsageAfterClear(),
      pending: null,
      insights: null,
      displayInsights: null,
      notice: { kind: 'info', text: CLEARED_NOTICE }
    }
  }
  return {
    ...loaded,
    dataset: merged.dataset,
    manualDataset: manual,
    autoState,
    localUsage:
      read.ok && read.state === null
        ? localUsageAfterClear()
        : snapshotAfterStorageRead(read),
    pending: null,
    displayInsights: buildDisplayInsights(
      loaded.insights,
      autoState?.rows ?? null,
      manual.sources
    ),
    notice: loaded.notice
  }
}

export async function clearPanelData(
  model: PanelModel,
  storage: PanelStorage
): Promise<PanelActionResult> {
  // The worker already deleted automatic keys. Deleting them again can remove
  // part of a refresh that finished after that clear.
  try {
    if (model.insights !== null) {
      await storage.delete(INSIGHTS_STORAGE_KEY)
    }
    await storage.delete(DATASET_STORAGE_KEY)
  } catch (error) {
    const reread = await modelAfterUnconfirmedClear(storage)
    const empty = reread.dataset.sources.length === 0 && reread.insights === null && !reread.autoState
    return {
      ok: false,
      code: 'storage_failed',
      model: empty
        ? reread
        : {
            ...reread,
            notice: {
              kind: 'error',
              text: `Could not clear saved data (${errorSummary(error)}).`
            }
          }
    }
  }
  return {
    ok: true,
    model: {
      ...model,
      dataset: emptyDataset(),
      manualDataset: emptyDataset(),
      autoState: null,
      localUsage: model.localUsage ? localUsageAfterClear(model.localUsage) : null,
      pending: null,
      insights: null,
      displayInsights: null,
      notice: { kind: 'info', text: CLEARED_NOTICE }
    }
  }
}
