/**
 * PNG save adapters.
 *
 * The standalone page downloads through a temporary anchor. The Orca plugin
 * uses the host `files.saveAs` method (a user-gesture method that needs no
 * extra capability), so the plugin never learns a filesystem path and adds no
 * permission to its manifest.
 */

export interface ExportSaveRequest {
  suggestedName: string
  mimeType: 'image/png'
  /** Fresh bytes for this save attempt; the receiver may transfer them. */
  data: ArrayBuffer
}

export type ExportSaveResult = 'saved' | 'cancelled'

export type SaveImageHandler = (request: ExportSaveRequest) => Promise<ExportSaveResult>

export interface SaveAsHostResult {
  status: 'saved' | 'cancelled'
}

/** The part of `orca.files` the plugin save adapter calls. */
export interface SaveAsHostApi {
  saveAs(options: {
    suggestedName?: string
    mimeType?: string
    data: ArrayBuffer
  }): Promise<SaveAsHostResult>
}

function unavailableError(): Error & { code: string } {
  const error = new Error(
    'Saving files is not available in this Orca window.'
  ) as Error & { code: string }
  error.code = 'unavailable'
  return error
}

/**
 * Wraps Orca's `files.saveAs`. A missing host API (older Orca or a
 * non-desktop frame) rejects with an explicit error instead of falling back to
 * a browser download that the sandboxed panel cannot show.
 */
export function createOrcaSaveHandler(
  files: SaveAsHostApi | undefined | (() => SaveAsHostApi | undefined)
): SaveImageHandler {
  return async (request) => {
    const api = typeof files === 'function' ? files() : files
    if (!api || typeof api.saveAs !== 'function') throw unavailableError()
    const result = await api.saveAs({
      suggestedName: request.suggestedName,
      mimeType: request.mimeType,
      data: request.data
    })
    return result.status === 'saved' ? 'saved' : 'cancelled'
  }
}

export interface AnchorSaveEnvironment {
  document?: Document
  createObjectURL?: (blob: Blob) => string
  revokeObjectURL?: (url: string) => void
  scheduleRevoke?: (revoke: () => void) => void
}

/** Downloads a Blob through a temporary anchor; used by the standalone page. */
export function createAnchorSaveHandler(
  environment: AnchorSaveEnvironment = {}
): SaveImageHandler {
  return async (request) => {
    const doc = environment.document ?? (typeof document === 'undefined' ? undefined : document)
    if (!doc) {
      const error = new Error('This page cannot download files.') as Error & { code: string }
      error.code = 'unavailable'
      throw error
    }
    const createUrl =
      environment.createObjectURL ??
      ((blob: Blob) => URL.createObjectURL(blob))
    const revokeUrl =
      environment.revokeObjectURL ?? ((url: string) => URL.revokeObjectURL(url))
    const scheduleRevoke =
      environment.scheduleRevoke ?? ((revoke: () => void) => void setTimeout(revoke, 2000))
    const blob = new Blob([request.data], { type: request.mimeType })
    const url = createUrl(blob)
    const link = doc.createElement('a')
    link.href = url
    link.download = request.suggestedName
    link.rel = 'noopener'
    link.style.display = 'none'
    doc.body.append(link)
    link.click()
    link.remove()
    scheduleRevoke(() => revokeUrl(url))
    return 'saved'
  }
}
