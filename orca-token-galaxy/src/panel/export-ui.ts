/**
 * Save image dialog shared by the Orca plugin and the standalone page.
 *
 * The dialog previews the exact PNG that Save PNG will write and keeps the
 * panel's current view/filter state. Cancel and Escape never call the save
 * handler. Oversized images and generation/save failures show an explicit
 * message with Retry; the page behind the dialog is never modified.
 */

import { aggregateUsage, type Granularity, type GroupBy } from '../data/aggregate'
import type { ValueMode } from '../data/geometry'
import { toUsagePoints } from '../data/import'
import { computeInsightsReport, type InsightsReport } from '../data/insights'
import {
  GALAXY_EXPORT_SIZES,
  drawGalaxyExport,
  type GalaxyExportSize
} from '../export/galaxy-image'
import { exportFilename } from '../export/filename'
import {
  INSIGHTS_EXPORT_WIDTH_CSS,
  INSIGHTS_SECTION_ORDER,
  countInsightsSections,
  createCanvasInsightsMeasure,
  drawInsightsExport,
  layoutInsightsExport,
  type InsightsExportLayout
} from '../export/insights-image'
import {
  DEFAULT_EXPORT_LIMITS,
  formatExportLimits,
  formatMegapixels,
  validateExportDimensions,
  type ExportLimits
} from '../export/limits'
import { createAnchorSaveHandler, type SaveImageHandler } from '../export/save'
import { displaySeriesName } from '../render/format'
import { orderSeriesForRender } from '../render/order'
import type { PanelModel } from './controller'
import { el } from './dom'

export type ExportPage = 'galaxy' | 'insights'

export interface ExportViewState {
  page: ExportPage
  val: ValueMode
  grp: GroupBy
  per: Granularity
  sty: 'galaxy' | 'classic'
  iso: string | null
  showAll: boolean
}

export interface ExportUiOptions {
  getModel(): PanelModel
  getView(): ExportViewState
  getFontFamily(): string
  insightsFallback?: () => string | null
  saveImage?: SaveImageHandler
  /** Returns the clock used for the default file name at save time. */
  now?: () => Date
  limits?: ExportLimits
  onClose?: () => void
}

export interface ExportUi {
  element: HTMLElement
  isOpen(): boolean
  open(page: ExportPage): void
  close(): void
  /** Closes an open dialog if the page changed or the data was cleared. */
  sync(hasData: boolean, page: ExportPage): void
}

interface ExportArtifact {
  bytes: Uint8Array
  width: number
  height: number
}

const ZOOM_MIN = 0.2
const ZOOM_MAX = 2

function errorReason(error: unknown): string {
  let text = error instanceof Error ? error.message : String(error)
  text = (text || 'Unexpected error').trim()
  if (!/[.!?]$/.test(text)) text += '.'
  return text
}

function canvasToPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (!blob) {
          reject(new Error('The browser could not encode a PNG.'))
          return
        }
        blob.arrayBuffer().then(
          (buffer) => resolve(new Uint8Array(buffer)),
          reject
        )
      }, 'image/png')
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

export function createExportUi(options: ExportUiOptions): ExportUi {
  const limits = options.limits ?? DEFAULT_EXPORT_LIMITS
  const saveHandler = options.saveImage ?? createAnchorSaveHandler()

  const overlay = el('div', { className: 'tg-export-overlay', id: 'tg-export-overlay' })
  overlay.hidden = true
  overlay.dataset.state = 'closed'
  const dialog = el('section', { className: 'tg-export', id: 'tg-export' })
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  dialog.setAttribute('aria-labelledby', 'tg-export-title')
  dialog.tabIndex = -1

  const bar = el('div', { className: 'tg-export-bar' })
  const title = el('h2', { id: 'tg-export-title', text: 'Save image' })
  const context = el('span', { className: 'tg-export-context', id: 'tg-export-context' })
  const pill = el('span', { className: 'tg-export-pill', text: 'PNG' })
  bar.append(title, context, pill)

  const body = el('div', { className: 'tg-export-body' })

  // Preview column.
  const preview = el('div', { className: 'tg-export-preview' })
  const galaxyPreview = el('div', {
    className: 'tg-export-pre-galaxy',
    id: 'tg-export-pre-galaxy'
  })

  const insightsPreview = el('div', {
    className: 'tg-export-pre-insights',
    id: 'tg-export-pre-insights'
  })
  const zoomBar = el('div', { className: 'tg-export-zoombar' })
  const zoomOut = el('button', {
    className: 'tg-export-zb',
    id: 'tg-export-zoom-out',
    text: '−',
    testId: 'export-zoom-out'
  })
  zoomOut.type = 'button'
  zoomOut.setAttribute('aria-label', 'Zoom out')
  const zoomRange = document.createElement('input')
  zoomRange.type = 'range'
  zoomRange.id = 'tg-export-zoom-range'
  zoomRange.className = 'tg-export-zoom-range'
  zoomRange.min = '20'
  zoomRange.max = '200'
  zoomRange.step = '1'
  zoomRange.value = '100'
  zoomRange.setAttribute('aria-label', 'Preview zoom')
  zoomRange.dataset.testid = 'export-zoom-range'
  const zoomIn = el('button', {
    className: 'tg-export-zb',
    id: 'tg-export-zoom-in',
    text: '+',
    testId: 'export-zoom-in'
  })
  zoomIn.type = 'button'
  zoomIn.setAttribute('aria-label', 'Zoom in')
  const zoomReadout = el('span', { className: 'tg-export-zoomreadout' })
  const zoomLabel = el('span', { className: 'tg-export-zoomlabel', text: 'Zoom' })
  const zoomVal = el('span', {
    className: 'tg-export-zoomval',
    id: 'tg-export-zoom-val',
    text: '100%'
  })
  zoomReadout.append(zoomLabel, zoomVal)
  const zoomFit = el('button', {
    className: 'tg-export-zbtn',
    id: 'tg-export-zoom-fit',
    text: 'Fit width',
    testId: 'export-zoom-fit'
  })
  zoomFit.type = 'button'
  const zoom100 = el('button', {
    className: 'tg-export-zbtn',
    id: 'tg-export-zoom-100',
    text: '100%',
    testId: 'export-zoom-100'
  })
  zoom100.type = 'button'
  const zoomHint = el('span', {
    className: 'tg-export-zoomhint',
    text: 'Preview only · scroll to pan'
  })
  zoomBar.append(zoomOut, zoomRange, zoomIn, zoomReadout, zoomFit, zoom100, zoomHint)
  const scroll = el('div', {
    className: 'tg-export-scroll',
    id: 'tg-export-scroll'
  })
  scroll.tabIndex = 0
  scroll.setAttribute(
    'aria-label',
    'Insights full-page export preview, zoomable and scrollable'
  )
  insightsPreview.append(zoomBar, scroll)
  preview.append(galaxyPreview, insightsPreview)

  // Options column.
  const optionsPanel = el('div', { className: 'tg-export-options' })

  const galaxyOptions = el('div', {
    className: 'tg-export-options-group',
    id: 'tg-export-galaxy-options'
  })
  const sizeField = el('div')
  const sizeLabel = el('p', { text: 'Size' })
  const sizeSeg = el('div', { className: 'seg tg-export-seg' })
  sizeSeg.setAttribute('role', 'group')
  sizeSeg.setAttribute('aria-label', 'Export size')
  const wideBtn = el('button', {
    className: 'tg-export-seg-btn on',
    id: 'tg-export-size-wide',
    text: 'Wide',
    testId: 'export-size-wide'
  })
  wideBtn.type = 'button'
  wideBtn.setAttribute('aria-pressed', 'true')
  const squareBtn = el('button', {
    className: 'tg-export-seg-btn',
    id: 'tg-export-size-square',
    text: 'Square',
    testId: 'export-size-square'
  })
  squareBtn.type = 'button'
  squareBtn.setAttribute('aria-pressed', 'false')
  sizeSeg.append(wideBtn, squareBtn)
  const sizePx = el('span', {
    className: 'tg-export-px',
    id: 'tg-export-px',
    text: '1920 × 1080 px'
  })
  const viewHint = el('span', { className: 'tg-export-hint', id: 'tg-export-view-hint' })
  sizeField.append(sizeLabel, sizeSeg, sizePx, viewHint)

  const toggle = el('div', { className: 'tg-export-tog' })
  const toggleInput = document.createElement('input')
  toggleInput.type = 'checkbox'
  toggleInput.id = 'tg-export-show-total'
  toggleInput.checked = true
  toggleInput.dataset.testid = 'export-show-total'
  const toggleLabel = el('label', { htmlFor: 'tg-export-show-total' })
  toggleLabel.append(document.createTextNode('Show total tokens'), el('i'))
  toggle.append(toggleInput, toggleLabel)
  galaxyOptions.append(sizeField, toggle)

  const insightsOptions = el('div', {
    className: 'tg-export-options-group',
    id: 'tg-export-insights-options'
  })
  const scopeField = el('div')
  const scopeLabel = el('p', { text: 'Scope' })
  const scopeSeg = el('div', { className: 'seg tg-export-seg static' })
  scopeSeg.append(el('span', { className: 'on', text: 'Full page' }))
  const scopeHint = el('span', {
    className: 'tg-export-hint',
    text: 'Default. From the first heading Token Galaxy to the last section How each tool works, including anything below the fold.'
  })
  scopeField.append(scopeLabel, scopeSeg, scopeHint)

  const meta = el('dl', { className: 'tg-export-meta' })
  const addMeta = (label: string, value: string, id?: string): HTMLElement => {
    const row = el('div')
    row.append(el('dt', { text: label }))
    const dd = el('dd', { text: value })
    if (id) dd.id = id
    row.append(dd)
    meta.append(row)
    return dd
  }
  const metaSize = addMeta('Image', '—', 'tg-export-meta-size')
  addMeta('Width', '1200 CSS px @ 2×')
  const metaSections = addMeta('Sections', '—', 'tg-export-meta-sections')
  addMeta('Controls', 'Removed')
  const limitLine = el('p', {
    className: 'tg-export-limit-ok',
    id: 'tg-export-limit',
    text: `✓ Within limit · ${formatExportLimits(limits)}`
  })
  insightsOptions.append(scopeField, meta, limitLine)

  const notice = el('div', { className: 'tg-export-notice', id: 'tg-export-notice' })
  notice.hidden = true
  notice.setAttribute('role', 'alert')
  const noticeText = el('span', { id: 'tg-export-notice-text' })
  const retryBtn = el('button', {
    className: 'tg-export-retry',
    id: 'tg-export-retry',
    text: 'Retry',
    testId: 'export-retry'
  })
  retryBtn.type = 'button'
  retryBtn.hidden = true
  notice.append(noticeText, retryBtn)

  const loading = el('p', {
    className: 'tg-export-loading',
    id: 'tg-export-loading',
    text: 'Rendering preview…'
  })
  loading.hidden = true
  loading.setAttribute('role', 'status')

  const actions = el('div', { className: 'tg-export-actions' })
  const saveBtn = el('button', {
    className: 'tg-export-save',
    id: 'tg-export-save',
    text: 'Save PNG',
    testId: 'export-save'
  })
  saveBtn.type = 'button'
  const cancelBtn = el('button', {
    className: 'tg-export-cancel',
    id: 'tg-export-cancel',
    text: 'Cancel',
    testId: 'export-cancel'
  })
  cancelBtn.type = 'button'
  actions.append(saveBtn, cancelBtn)

  optionsPanel.append(galaxyOptions, insightsOptions, notice, loading, actions)
  body.append(preview, optionsPanel)
  dialog.append(bar, body)
  overlay.append(dialog)

  let open = false
  let page: ExportPage = 'galaxy'
  let size: GalaxyExportSize = 'wide'
  let showTotal = true
  let busy = false
  let saving = false
  let artifact: ExportArtifact | null = null
  let galaxyCanvas: HTMLCanvasElement | null = null
  let insightsCanvas: HTMLCanvasElement | null = null
  let generation = 0
  let retryAction: 'refresh' | 'save' | null = null
  let manualZoom = false
  let zoom = 1

  function clearPreviewImage(): void {
    galaxyCanvas?.remove()
    insightsCanvas?.remove()
    galaxyCanvas = null
    insightsCanvas = null
  }

  function clearNotice(): void {
    notice.hidden = true
    notice.className = 'tg-export-notice'
    noticeText.textContent = ''
    retryBtn.hidden = true
    retryAction = null
  }

  function currentFilename(): string {
    const view = options.getView()
    const now = options.now ? options.now() : new Date()
    return exportFilename(page, size, view.grp, now)
  }

  function setBusy(next: boolean): void {
    busy = next
    loading.hidden = !next
    overlay.setAttribute('aria-busy', String(next))
    if (next) saveBtn.disabled = true
  }

  function showNotice(
    kind: 'info' | 'error',
    message: string,
    retry: 'refresh' | 'save' | null
  ): void {
    notice.hidden = false
    notice.className = `tg-export-notice ${
      kind === 'error' ? 'tg-export-notice-error' : 'tg-export-notice-info'
    }`
    noticeText.textContent = message
    retryAction = retry
    retryBtn.hidden = retry === null
    retryBtn.textContent = retry === 'save' ? 'Retry save' : 'Retry'
  }

  function updateGalaxyViewHint(): void {
    const view = options.getView()
    const mode = view.val === 'tokens' ? 'Tokens' : view.val === 'balanced' ? 'Balanced' : 'Share'
    const group = view.grp === 'model' ? 'By model' : 'By agent'
    const period = view.per === 'week' ? 'Week' : 'Month'
    const style = view.sty === 'galaxy' ? 'Galaxy' : 'Classic'
    const parts = [`Current view: ${mode}`, group, period, style]
    if (view.iso !== null) {
      parts.push(`isolated ${displaySeriesName(view.grp, view.iso)}`)
    }
    viewHint.textContent = parts.join(' · ')
  }

  function updateSizeUi(): void {
    const info = GALAXY_EXPORT_SIZES[size]
    wideBtn.classList.toggle('on', size === 'wide')
    wideBtn.setAttribute('aria-pressed', String(size === 'wide'))
    squareBtn.classList.toggle('on', size === 'square')
    squareBtn.setAttribute('aria-pressed', String(size === 'square'))
    sizePx.textContent = `${info.width} × ${info.height} px`
    galaxyPreview.classList.toggle('square', size === 'square')
  }

  function updateContextUi(): void {
    context.textContent = page === 'galaxy' ? 'Galaxy' : 'Insights'
    overlay.dataset.exportPage = page
    dialog.dataset.exportPage = page
    galaxyPreview.hidden = page !== 'galaxy'
    insightsPreview.hidden = page !== 'insights'
    galaxyOptions.hidden = page !== 'galaxy'
    insightsOptions.hidden = page !== 'insights'
  }

  function fitScale(): number {
    const width = scroll.clientWidth
    if (!(width > 0)) return 1
    return Math.min(1, Math.max(ZOOM_MIN, width / INSIGHTS_EXPORT_WIDTH_CSS))
  }

  function applyZoom(next: number, fromUser: boolean): void {
    if (fromUser) manualZoom = true
    zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(next * 1000) / 1000))
    const maxX = Math.max(0, scroll.scrollWidth - scroll.clientWidth)
    const maxY = Math.max(0, scroll.scrollHeight - scroll.clientHeight)
    const rx = maxX > 0 ? scroll.scrollLeft / maxX : 0
    const ry = maxY > 0 ? scroll.scrollTop / maxY : 0
    if (insightsCanvas) {
      insightsCanvas.style.width = `${INSIGHTS_EXPORT_WIDTH_CSS * zoom}px`
    }
    const nextMaxX = Math.max(0, scroll.scrollWidth - scroll.clientWidth)
    const nextMaxY = Math.max(0, scroll.scrollHeight - scroll.clientHeight)
    scroll.scrollLeft = rx * nextMaxX
    scroll.scrollTop = ry * nextMaxY
    zoomVal.textContent = `${Math.round(zoom * 100)}%`
    zoomRange.value = String(Math.round(zoom * 100))
  }

  function autoZoom(): void {
    if (!open || page !== 'insights' || manualZoom) return
    if (!(scroll.clientWidth > 0)) return
    applyZoom(dialog.clientWidth >= 720 ? fitScale() : 1, false)
  }

  function updateInsightsMeta(
    nextLayout: InsightsExportLayout,
    report: InsightsReport,
    dims: { width: number; height: number }
  ): void {
    metaSize.textContent = `${dims.width} × ${dims.height} px`
    metaSections.textContent = `${countInsightsSections(report)} / ${INSIGHTS_SECTION_ORDER.length}`
    limitLine.className = 'tg-export-limit-ok'
    limitLine.textContent = `✓ Within limit · ${formatMegapixels(dims)} · ${formatExportLimits(limits)}`
    overlay.dataset.width = String(dims.width)
    overlay.dataset.height = String(dims.height)
    overlay.dataset.sections = nextLayout.sections.join(',')
  }

  function markOverLimit(message: string, dims: { width: number; height: number }): void {
    setBusy(false)
    artifact = null
    saveBtn.disabled = true
    overlay.dataset.state = 'error'
    overlay.dataset.errorKind = 'limit'
    overlay.dataset.width = String(dims.width)
    overlay.dataset.height = String(dims.height)
    limitLine.className = 'tg-export-limit-ok tg-export-limit-over'
    limitLine.textContent = `Over limit · ${formatMegapixels(dims)} · ${formatExportLimits(limits)}`
    showNotice('error', message, 'refresh')
  }

  function markFailure(
    kind: 'generate' | 'save',
    message: string,
    retry: 'refresh' | 'save'
  ): void {
    setBusy(false)
    overlay.dataset.state = 'error'
    overlay.dataset.errorKind = kind
    if (kind === 'generate') {
      artifact = null
      saveBtn.disabled = true
    } else {
      saveBtn.disabled = false
    }
    showNotice('error', message, retry)
  }

  async function refreshPreview(): Promise<void> {
    if (!open) return
    const token = ++generation
    clearNotice()
    clearPreviewImage()
    artifact = null
    overlay.dataset.state = 'busy'
    overlay.dataset.width = ''
    overlay.dataset.height = ''
    overlay.dataset.exportTitle = ''
    overlay.dataset.sections = ''
    overlay.dataset.filename = ''
    limitLine.className = 'tg-export-limit-ok'
    limitLine.textContent = `✓ Within limit · ${formatExportLimits(limits)}`
    saveBtn.textContent = 'Save PNG'
    saveBtn.disabled = true
    setBusy(true)
    // Let the busy state paint before the synchronous canvas drawing.
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    if (token !== generation || !open) return
    try {
      const fontFamily = options.getFontFamily()
      if (page === 'galaxy') {
        const view = options.getView()
        const model = options.getModel()
        const points = toUsagePoints(model.dataset)
        const raw = aggregateUsage(points, { granularity: view.per, groupBy: view.grp })
        const aggregate = orderSeriesForRender(raw, points, view.grp)
        const info = GALAXY_EXPORT_SIZES[size]
        const dims = { width: info.width, height: info.height }
        overlay.dataset.width = String(dims.width)
        overlay.dataset.height = String(dims.height)
        const check = validateExportDimensions(dims, limits)
        if (!check.ok) {
          markOverLimit(check.message, dims)
          return
        }
        const canvas = document.createElement('canvas')
        const spec = drawGalaxyExport(
          canvas,
          {
            size,
            showTotal,
            mode: view.val,
            style: view.sty,
            isolatedKey: view.iso,
            showAll: view.showAll,
            aggregate,
            points
          },
          fontFamily
        )
        const bytes = await canvasToPng(canvas)
        if (token !== generation || !open) return
        artifact = {
          bytes,
          width: dims.width,
          height: dims.height
        }
        galaxyCanvas = canvas
        canvas.id = 'tg-export-galaxy-preview'
        canvas.setAttribute('role', 'img')
        canvas.setAttribute(
          'aria-label',
          `Galaxy ${size === 'wide' ? 'Wide' : 'Square'} export preview, ${dims.width} × ${dims.height} px`
        )
        galaxyPreview.append(canvas)
        overlay.dataset.exportTitle = spec.title
        overlay.dataset.filename = currentFilename()
        overlay.dataset.sections = ''
        overlay.dataset.state = 'ready'
        setBusy(false)
        saveBtn.disabled = false
        saveBtn.textContent = 'Save PNG'
        galaxyPreview.classList.toggle('square', size === 'square')
        updateSizeUi()
        updateGalaxyViewHint()
      } else {
        const model = options.getModel()
        const effectiveInsights =
          (model.displayInsights !== undefined ? model.displayInsights : model.insights) ??
          options.insightsFallback?.() ??
          null
        const report = computeInsightsReport(
          toUsagePoints(model.dataset),
          effectiveInsights,
          model.dataset.sources
        )
        if (!report.hasUsage) throw new Error('There is no usage data to export.')
        const measure = createCanvasInsightsMeasure(fontFamily)
        const nextLayout = layoutInsightsExport(report, measure)
        const dims = { width: nextLayout.pixelWidth, height: nextLayout.pixelHeight }
        updateInsightsMeta(nextLayout, report, dims)
        const check = validateExportDimensions(dims, limits)
        if (!check.ok) {
          markOverLimit(check.message, dims)
          return
        }
        const canvas = document.createElement('canvas')
        drawInsightsExport(canvas, report, nextLayout, { fontFamily, measure })
        const bytes = await canvasToPng(canvas)
        if (token !== generation || !open) return
        artifact = {
          bytes,
          width: dims.width,
          height: dims.height
        }
        insightsCanvas = canvas
        canvas.id = 'tg-export-insights-preview'
        canvas.setAttribute('role', 'img')
        canvas.setAttribute(
          'aria-label',
          `Insights full-page export preview, ${dims.width} × ${dims.height} px`
        )
        scroll.append(canvas)
        overlay.dataset.exportTitle = ''
        overlay.dataset.filename = currentFilename()
        overlay.dataset.state = 'ready'
        setBusy(false)
        saveBtn.disabled = false
        saveBtn.textContent = 'Save PNG'
        scroll.scrollTop = 0
        scroll.scrollLeft = 0
        applyZoom(zoom, false)
        autoZoom()
      }
    } catch (error) {
      if (token !== generation || !open) return
      markFailure(
        'generate',
        `Could not create the PNG: ${errorReason(error)} Nothing was saved.`,
        'refresh'
      )
    }
  }

  async function saveCurrent(): Promise<void> {
    if (!open || busy || saving || retryAction === 'refresh' || !artifact) return
    const current = artifact
    const suggestedName = currentFilename()
    overlay.dataset.filename = suggestedName
    saving = true
    clearNotice()
    saveBtn.disabled = true
    saveBtn.textContent = 'Saving…'
    overlay.dataset.state = 'saving'
    try {
      const start = current.bytes.byteOffset
      const data = current.bytes.buffer.slice(start, start + current.bytes.byteLength) as ArrayBuffer
      const result = await saveHandler({
        suggestedName,
        mimeType: 'image/png',
        data
      })
      if (!open) return
      if (result === 'saved') {
        close()
        return
      }
      overlay.dataset.state = 'ready'
      showNotice('info', 'Save cancelled. No file was written.', null)
    } catch (error) {
      if (!open) return
      markFailure(
        'save',
        `Could not save the PNG: ${errorReason(error)} Nothing was written.`,
        'save'
      )
    } finally {
      saving = false
      if (open) {
        saveBtn.textContent = 'Save PNG'
        saveBtn.disabled = busy || !artifact
      }
    }
  }

  function openDialog(nextPage: ExportPage): void {
    const model = options.getModel()
    if (model.dataset.sources.length === 0) return
    if (open) close()
    page = nextPage
    size = 'wide'
    showTotal = true
    toggleInput.checked = true
    manualZoom = false
    zoom = 1
    zoomVal.textContent = '100%'
    zoomRange.value = '100'
    scroll.scrollTop = 0
    scroll.scrollLeft = 0
    retryAction = null
    clearNotice()
    clearPreviewImage()
    artifact = null
    updateSizeUi()
    updateGalaxyViewHint()
    updateContextUi()
    overlay.hidden = false
    open = true
    dialog.focus({ preventScroll: true })
    void refreshPreview()
  }

  function close(): void {
    if (!open) return
    open = false
    generation += 1
    overlay.hidden = true
    overlay.dataset.state = 'closed'
    overlay.dataset.errorKind = ''
    overlay.dataset.width = ''
    overlay.dataset.height = ''
    overlay.dataset.exportTitle = ''
    overlay.dataset.filename = ''
    overlay.dataset.sections = ''
    clearNotice()
    clearPreviewImage()
    artifact = null
    busy = false
    saving = false
    loading.hidden = true
    overlay.setAttribute('aria-busy', 'false')
    options.onClose?.()
  }

  wideBtn.addEventListener('click', () => {
    if (size === 'wide') return
    size = 'wide'
    updateSizeUi()
    if (open && page === 'galaxy') void refreshPreview()
  })
  squareBtn.addEventListener('click', () => {
    if (size === 'square') return
    size = 'square'
    updateSizeUi()
    if (open && page === 'galaxy') void refreshPreview()
  })
  toggleInput.addEventListener('change', () => {
    showTotal = toggleInput.checked
    if (open && page === 'galaxy') void refreshPreview()
  })
  zoomOut.addEventListener('click', () => applyZoom(zoom - 0.1, true))
  zoomIn.addEventListener('click', () => applyZoom(zoom + 0.1, true))
  zoomFit.addEventListener('click', () => applyZoom(fitScale(), true))
  zoom100.addEventListener('click', () => applyZoom(1, true))
  zoomRange.addEventListener('input', () => applyZoom(Number(zoomRange.value) / 100, true))
  saveBtn.addEventListener('click', () => {
    void saveCurrent()
  })
  retryBtn.addEventListener('click', () => {
    if (retryAction === 'save') {
      retryAction = null
      void saveCurrent()
    } else {
      void refreshPreview()
    }
  })
  cancelBtn.addEventListener('click', () => close())
  overlay.addEventListener('pointerdown', (event) => {
    if (event.target === overlay) close()
  })
  document.addEventListener('keydown', (event) => {
    if (!open) return
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
    }
  })

  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => {
      if (open && page === 'insights' && !manualZoom) autoZoom()
    })
    observer.observe(dialog)
    observer.observe(scroll)
  }
  window.addEventListener('resize', () => {
    if (open && page === 'insights' && !manualZoom) autoZoom()
  })

  return {
    element: overlay,
    isOpen: () => open,
    open: openDialog,
    close,
    sync(hasData: boolean, currentPage: ExportPage): void {
      if (!open) return
      if (!hasData || currentPage !== page) close()
    }
  }
}
