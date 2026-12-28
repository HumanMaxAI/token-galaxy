import {
  toUsagePoints,
  type UsagePoint
} from '../data/import'
import {
  aggregateUsage,
  type AggregateResult,
  type Granularity,
  type GroupBy
} from '../data/aggregate'
import { buildBandGeometry, type BandGeometry, type ValueMode } from '../data/geometry'
import {
  computeInsightsReport,
  formatPercent,
  type DeepSeekBillData,
  type MonthlyStackChart,
  type OpenWeightChart,
  type StayingPowerData,
  type TopModelsData,
  type WeeklyRhythmData
} from '../data/insights'
import { cssRgb, seriesColor, type Rgb } from '../render/colors'
import { drawClassicChart } from '../render/classic'
import { drawEmptyBuckets } from '../render/empty'
import { drawGalaxyChart } from '../render/galaxy'
import { placeAxisLabels, placeBandLabels } from '../render/labels'
import { orderSeriesForRender } from '../render/order'
import {
  bucketCenterPixel,
  drawTooltipOverlay,
  findSeriesAtPoint,
  keyboardSelection,
  placeTooltip,
  tooltipContent,
  type KeyboardCursor
} from '../render/tooltip'
import {
  displayAgentName,
  displaySeriesName,
  formatBucketName,
  formatSummary,
  formatTokens,
  spansCalendarYears
} from '../render/format'
import type { ExportLimits } from '../export/limits'
import type { SaveImageHandler } from '../export/save'
import { PRODUCT_SUBTITLE, PRODUCT_TITLE } from '../brand'
import type { PanelModel } from './controller'
import { el } from './dom'
import { createExportUi } from './export-ui'

export { el }

export interface AppContext {
  getModel(): PanelModel
  setModel(model: PanelModel): void
  renderPanel(): void
}

export interface ImportUi {
  headerButton: HTMLElement
  panel: HTMLElement
  onRender(model: PanelModel): void
}

export interface TokenGalaxyOptions {
  initialModel: PanelModel
  createImportUi?: (context: AppContext) => ImportUi
  ensureStyles?: () => void
  loadModel?: () => Promise<PanelModel>
  emptyText: string
  insightsFallback?: () => string | null
  /** Saves the encoded PNG; defaults to a temporary anchor download. */
  saveImage?: SaveImageHandler
  /** Overrides the default 16,384 px / 64 MP export limits (tests, embedding). */
  exportLimits?: ExportLimits
}

type ChartStyle = 'galaxy' | 'classic'

interface ViewState {
  page: 'galaxy' | 'insights'
  val: ValueMode
  grp: GroupBy
  per: Granularity
  sty: ChartStyle
  iso: string | null
  showAll: boolean
}

interface ChartLayout {
  aggregate: AggregateResult
  geometry: BandGeometry
  dpr: number
  deviceWidth: number
  deviceHeight: number
  cssWidth: number
  cssHeight: number
  colors: Rgb[]
  dims: number[]
  seriesNames: string[]
  agentLabels: string[]
  groupBy: GroupBy
  granularity: Granularity
  spansYears: boolean
}

function makeSegment(
  id: string,
  labels: string[]
): {
  root: HTMLDivElement
  buttons: HTMLButtonElement[]
} {
  const seg = el('div', { className: 'seg', id })
  const buttons: HTMLButtonElement[] = []
  for (const label of labels) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    seg.append(button)
    buttons.push(button)
  }
  return { root: seg, buttons }
}

export function mountTokenGalaxy(options: TokenGalaxyOptions): void {
  options.ensureStyles?.()
  let model: PanelModel = options.initialModel
  const context: AppContext = {
    getModel: () => model,
    setModel: (next) => {
      model = next
    },
    renderPanel: () => renderPanel()
  }
  const root = el('main', { id: 'g', className: 'tg' })
  const header = el('div', { className: 'bar' })
  const titleBlock = el('div', { className: 'tg-title' })
  titleBlock.append(
    el('h1', { text: PRODUCT_TITLE }),
    el('p', { className: 'tg-subtitle', text: PRODUCT_SUBTITLE })
  )
  header.append(titleBlock)
  const pageSeg = makeSegment('page', ['Galaxy', 'Insights'])
  pageSeg.root.setAttribute('role', 'group')
  pageSeg.root.setAttribute('aria-label', 'Pages')
  pageSeg.buttons[0].dataset.testid = 'page-galaxy'
  pageSeg.buttons[1].dataset.testid = 'page-insights'
  const saveButton = el('button', {
    id: 'tg-save-image',
    className: 'tg-save-image',
    text: 'Save image',
    testId: 'save-image'
  })
  saveButton.type = 'button'
  saveButton.hidden = true
  const importUi = options.createImportUi ? options.createImportUi(context) : null
  if (importUi) header.append(pageSeg.root, saveButton, importUi.headerButton)
  else header.append(pageSeg.root, saveButton)
  root.append(header)

  // Notice
  const notice = el('div', { className: 'tg-notice', testId: 'notice' })
  notice.id = 'tg-notice'
  notice.setAttribute('role', 'status')
  notice.setAttribute('aria-live', 'polite')
  notice.hidden = true
  root.append(notice)

  if (importUi) root.append(importUi.panel)

  // Empty state: only the import entry and one explanation sentence.
  const emptyState = el('p', {
    id: 'tg-empty',
    className: 'tg-intro',
    text: options.emptyText
  })
  emptyState.hidden = true
  root.append(emptyState)

  const chart = el('div', { className: 'tg-chart', id: 'tg-chart' })
  chart.hidden = true

  // Toolbar
  const toolbar = el('div', { className: 'bar tg-toolbar' })
  const valSeg = makeSegment('val', ['Tokens', 'Balanced', 'Share'])
  const grpSeg = makeSegment('grp', ['By model', 'By agent'])
  const perSeg = makeSegment('per', ['Week', 'Month'])
  const stySeg = makeSegment('sty', ['Galaxy', 'Classic'])
  toolbar.append(valSeg.root, grpSeg.root, perSeg.root, stySeg.root)
  chart.append(toolbar)

  const summary = el('p', { id: 'sum' })
  chart.append(summary)

  const stage = el('div', { id: 'stage' })
  stage.tabIndex = 0
  stage.setAttribute('role', 'application')
  stage.setAttribute(
    'aria-label',
    'Token usage over time. Left and right arrows change the period, up and down change the series.'
  )
  const mainCanvas = document.createElement('canvas')
  mainCanvas.id = 'c'
  const overlayCanvas = document.createElement('canvas')
  overlayCanvas.id = 'o'
  const labelsLayer = el('div', { id: 'labels' })
  const tip = el('div', { id: 'tip' })
  tip.setAttribute('role', 'status')
  stage.append(mainCanvas, overlayCanvas, labelsLayer, tip)
  chart.append(stage)

  const legend = el('div', { id: 'lg' })
  chart.append(legend)
  root.append(chart)

  const insightsRoot = el('div', { id: 'tg-insights', className: 'tg-insights' })
  insightsRoot.hidden = true
  root.append(insightsRoot)
  const insightTip = el('div', { id: 'tg-insight-tip', className: 'tg-insight-tip' })
  insightTip.setAttribute('role', 'status')

  const view: ViewState = {
    page: 'galaxy',
    val: 'balanced',
    grp: 'model',
    per: 'month',
    sty: 'galaxy',
    iso: null,
    showAll: false
  }
  const exportUi = createExportUi({
    getModel: () => model,
    getView: () => ({
      page: view.page,
      val: view.val,
      grp: view.grp,
      per: view.per,
      sty: view.sty,
      iso: view.iso,
      showAll: view.showAll
    }),
    getFontFamily: () => {
      const family = getComputedStyle(root).fontFamily
      return family && family.trim() ? family : 'system-ui'
    },
    insightsFallback: options.insightsFallback,
    saveImage: options.saveImage,
    limits: options.exportLimits,
    onClose: () => {
      if (!saveButton.hidden) saveButton.focus()
    }
  })
  document.body.replaceChildren(root, insightTip, exportUi.element)
  saveButton.addEventListener('click', () => {
    if (model.dataset.sources.length === 0) return
    exportUi.open(view.page)
  })
  let layout: ChartLayout | null = null
  let cursor: KeyboardCursor | null = null
  let resizeRaf = 0
  let observedWidth = -1
  let observedHeight = -1
  const labelMeasureCanvas = document.createElement('canvas')
  const labelMeasureCtx = labelMeasureCanvas.getContext('2d')
  let labelMeasureProbe: HTMLSpanElement | null = null
  const labelWidths = new Map<string, number>()

  function measureTextWithWeight(text: string, size: number, weight: string): number {
    if (!labelMeasureCtx) return Number.NaN
    if (!labelMeasureProbe || !labelMeasureProbe.isConnected) {
      const host = el('div')
      host.setAttribute('aria-hidden', 'true')
      host.style.cssText =
        'position:absolute;left:0;top:0;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none;'
      labelMeasureProbe = el('span', { className: 'lb' })
      labelMeasureProbe.style.position = 'absolute'
      labelMeasureProbe.style.left = '0'
      labelMeasureProbe.style.top = '0'
      labelMeasureProbe.style.transform = 'none'
      labelMeasureProbe.style.fontWeight = '500'
      labelMeasureProbe.style.fontFamily =
        'var(--orca-font-sans, var(--font-sans, system-ui))'
      labelMeasureProbe.style.whiteSpace = 'nowrap'
      host.append(labelMeasureProbe)
      stage.append(host)
    }
    const computed = getComputedStyle(labelMeasureProbe)
    const fontKey = `${computed.fontStyle} ${weight} ${computed.fontFamily}`
    const key = `${fontKey}\u0000${size}\u0000${text}`
    const cached = labelWidths.get(key)
    if (cached !== undefined) return cached
    labelMeasureCtx.font = `${computed.fontStyle} ${weight} ${size}px ${computed.fontFamily}`
    const width = labelMeasureCtx.measureText(text).width
    if (!(Number.isFinite(width) && width > 0)) return Number.NaN
    if (labelWidths.size > 1024) labelWidths.clear()
    labelWidths.set(key, width)
    return width
  }

  function measureLabelText(text: string, size: number): number {
    return measureTextWithWeight(text, size, '500')
  }

  function measureAxisText(text: string, size: number): number {
    return measureTextWithWeight(text, size, '400')
  }

  function hideTooltip(): void {
    const overlayCtx = overlayCanvas.getContext('2d')
    if (overlayCtx) {
      overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height)
    }
    tip.style.display = 'none'
  }

  function resetSelection(): void {
    cursor = null
    hideTooltip()
  }

  function syncPressed(): void {
    const set = (buttons: HTMLButtonElement[], activeIndex: number): void => {
      buttons.forEach((button, index) =>
        button.setAttribute('aria-pressed', String(index === activeIndex))
      )
    }
    set(pageSeg.buttons, view.page === 'galaxy' ? 0 : 1)
    set(valSeg.buttons, view.val === 'tokens' ? 0 : view.val === 'balanced' ? 1 : 2)
    set(grpSeg.buttons, view.grp === 'model' ? 0 : 1)
    set(perSeg.buttons, view.per === 'week' ? 0 : 1)
    set(stySeg.buttons, view.sty === 'galaxy' ? 0 : 1)
  }

  function agentLabelsFor(
    aggregate: AggregateResult,
    points: ReadonlyArray<UsagePoint>,
    groupBy: GroupBy
  ): string[] {
    if (groupBy === 'agent') {
      return aggregate.series.map((series) => displayAgentName(series.key))
    }
    const agents = new Map<string, Set<string>>()
    for (const point of points) {
      let set = agents.get(point.model)
      if (!set) {
        set = new Set()
        agents.set(point.model, set)
      }
      set.add(displayAgentName(point.agent))
    }
    return aggregate.series.map((series) => {
      const set = agents.get(series.key)
      return set ? [...set].sort().join(', ') : ''
    })
  }

  function renderStageLabels(
    aggregate: AggregateResult,
    geometry: BandGeometry,
    cssWidth: number,
    dpr: number,
    groupBy: GroupBy,
    granularity: Granularity,
    spansYears: boolean
  ): void {
    labelsLayer.replaceChildren()
    for (const label of placeBandLabels(
      aggregate,
      geometry,
      cssWidth,
      dpr,
      view.iso,
      groupBy,
      measureLabelText
    )) {
      const node = el('span', { className: 'lb', text: label.text })
      node.style.left = `${label.left}px`
      node.style.top = `${label.top}px`
      node.style.transform = `translate(-50%, -50%) rotate(${label.angle}rad)`
      node.style.fontSize = `${label.size}px`
      if (label.dimmed) node.style.opacity = '0.25'
      labelsLayer.append(node)
    }
    for (const label of placeAxisLabels(
      aggregate,
      cssWidth,
      granularity,
      spansYears,
      measureAxisText
    )) {
      const node = el('span', { className: 'ax', text: label.text })
      node.style.left = `${label.left}px`
      labelsLayer.append(node)
    }
  }

  function renderLegend(): void {
    legend.replaceChildren()
    if (!layout) return
    const entries = layout.aggregate.series
      .map((series, index) => ({ series, index }))
      .sort((left, right) => right.series.totalTokens - left.series.totalTokens)
    const stageWidth = stage.clientWidth || layout.cssWidth
    const shown = view.showAll ? entries : entries.slice(0, stageWidth < 560 ? 6 : 9)
    for (const entry of shown) {
      const button = document.createElement('button')
      button.type = 'button'
      const dot = document.createElement('i')
      dot.style.setProperty('--c', cssRgb(layout.colors[entry.index]))
      button.append(dot, document.createTextNode(layout.seriesNames[entry.index]))
      button.setAttribute('aria-pressed', String(view.iso === entry.series.key))
      button.addEventListener('click', () => {
        view.iso = view.iso === entry.series.key ? null : entry.series.key
        resetSelection()
        drawChart()
      })
      legend.append(button)
    }
    const addMore = (text: string, handler: () => void): void => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'm'
      button.textContent = text
      button.addEventListener('click', handler)
      legend.append(button)
    }
    if (entries.length > shown.length) {
      addMore(`+${entries.length - shown.length} more`, () => {
        view.showAll = true
        renderLegend()
      })
    }
    if (view.iso !== null) {
      addMore('Show all', () => {
        view.iso = null
        resetSelection()
        drawChart()
      })
    }
  }

  function drawChart(): void {
    if (model.dataset.sources.length === 0) {
      layout = null
      return
    }
    const cssWidth = stage.clientWidth
    const cssHeight = stage.clientHeight
    if (cssWidth <= 0 || cssHeight <= 0) {
      observedWidth = cssWidth
      observedHeight = cssHeight
      return
    }
    hideTooltip()
    const started = performance.now()
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const deviceWidth = Math.max(2, (cssWidth * dpr) | 0)
    const deviceHeight = Math.max(2, (cssHeight * dpr) | 0)
    mainCanvas.width = deviceWidth
    mainCanvas.height = deviceHeight
    overlayCanvas.width = deviceWidth
    overlayCanvas.height = deviceHeight
    observedWidth = cssWidth
    observedHeight = cssHeight

    const points = toUsagePoints(model.dataset)
    const granularity = view.per
    const groupBy = view.grp
    const rawAggregate = aggregateUsage(points, { granularity, groupBy })
    const aggregate = orderSeriesForRender(rawAggregate, points, groupBy)

    let minDate = points[0]?.date ?? ''
    let maxDate = points[0]?.date ?? ''
    for (const point of points) {
      if (point.date < minDate) minDate = point.date
      if (point.date > maxDate) maxDate = point.date
    }
    const spansYears = spansCalendarYears(minDate, maxDate)
    const top = deviceHeight * 0.06
    const bottom = 34 * (deviceHeight / cssHeight)
    const geometry = buildBandGeometry({
      buckets: aggregate.buckets,
      series: aggregate.series,
      mode: view.val,
      width: deviceWidth,
      height: deviceHeight,
      top,
      bottom,
      roomScale: 0.86
    })
    const colors = aggregate.series.map((series) => seriesColor(groupBy, series.key))
    const dims = aggregate.series.map((series) =>
      view.iso === null || view.iso === series.key ? 1 : 0.13
    )
    const seriesNames = aggregate.series.map((series) =>
      displaySeriesName(groupBy, series.key)
    )
    const agentLabels = agentLabelsFor(aggregate, points, groupBy)

    const ctx = mainCanvas.getContext('2d')
    if (!ctx) return
    if (view.sty === 'classic') {
      drawClassicChart(ctx, geometry, { colors, dims, dpr })
    } else {
      drawGalaxyChart(ctx, geometry, { colors, dims, dpr })
    }
    drawEmptyBuckets(ctx, geometry, aggregate.buckets, dpr)

    const bucketTotal = aggregate.buckets.reduce((sum, bucket) => sum + bucket.totalTokens, 0)
    const emptyBuckets = aggregate.buckets.filter((bucket) => !bucket.recorded).length
    summary.textContent = formatSummary({
      totalTokens: bucketTotal,
      minDate,
      maxDate,
      emptyBuckets,
      bucketCount: aggregate.buckets.length,
      granularity,
      mode: view.val
    })
    renderStageLabels(
      aggregate,
      geometry,
      cssWidth,
      dpr,
      groupBy,
      granularity,
      spansYears
    )
    layout = {
      aggregate,
      geometry,
      dpr,
      deviceWidth,
      deviceHeight,
      cssWidth,
      cssHeight,
      colors,
      dims,
      seriesNames,
      agentLabels,
      groupBy,
      granularity,
      spansYears
    }
    renderLegend()
    syncPressed()
    const elapsed = performance.now() - started
    root.dataset.drawMs = elapsed.toFixed(2)
    root.dataset.drawStyle = view.sty
    root.dataset.drawWidth = String(cssWidth)
  }

  function showTooltip(
    bucketIndex: number,
    seriesIndex: number,
    pointerX?: number,
    pointerY?: number
  ): void {
    if (!layout) return
    const { aggregate, geometry, dpr, deviceWidth, deviceHeight, cssWidth, cssHeight } =
      layout
    const bucket = aggregate.buckets[bucketIndex]
    if (!bucket) return
    const overlayCtx = overlayCanvas.getContext('2d')
    if (!overlayCtx) return
    overlayCtx.clearRect(0, 0, deviceWidth, deviceHeight)
    const bucketName = formatBucketName(
      bucket,
      layout.granularity,
      layout.spansYears
    )
    let content: { title: string; lines: string[] }
    if (!bucket.recorded) {
      content = tooltipContent({
        bucketName,
        recorded: false,
        bucketTotal: 0,
        groupBy: layout.groupBy
      })
    } else {
      const series = aggregate.series[seriesIndex]
      if (!series) {
        hideTooltip()
        return
      }
      content = tooltipContent({
        bucketName,
        recorded: true,
        bucketTotal: bucket.totalTokens,
        seriesName: layout.seriesNames[seriesIndex],
        agentName: layout.agentLabels[seriesIndex],
        groupBy: layout.groupBy,
        tokens: series.tokens[bucketIndex] ?? 0
      })
      drawTooltipOverlay(overlayCtx, geometry, seriesIndex, bucketIndex, dpr)
    }
    tip.replaceChildren()
    const title = document.createElement('b')
    title.textContent = content.title
    tip.append(title)
    for (const line of content.lines) {
      const span = document.createElement('span')
      span.textContent = line
      tip.append(span)
    }
    tip.style.display = 'block'
    let x = pointerX
    let y = pointerY
    if (x === undefined) {
      const centerX = bucketCenterPixel(geometry, bucketIndex)
      x = centerX / dpr
      if (bucket.recorded && pointerY === undefined) {
        y =
          (geometry.lower[seriesIndex][centerX] +
            geometry.upper[seriesIndex][centerX]) /
          2 /
          dpr
      } else if (!bucket.recorded) {
        y = (geometry.plotTop + geometry.plotBottom) / 2 / dpr
      }
    }
    const position = placeTooltip({
      pointerX: x,
      pointerY: y ?? (geometry.plotTop + geometry.plotBottom) / 2 / dpr,
      tipWidth: tip.offsetWidth,
      tipHeight: tip.offsetHeight,
      stageWidth: stage.clientWidth || cssWidth,
      stageHeight: stage.clientHeight || cssHeight
    })
    tip.style.left = `${position.left}px`
    tip.style.top = `${position.top}px`
  }

  function handlePointer(clientX: number, clientY: number): void {
    if (!layout) return
    const rect = stage.getBoundingClientRect()
    const x = clientX - rect.left
    const y = clientY - rect.top
    const deviceWidth = layout.deviceWidth
    const bucketCount = layout.aggregate.buckets.length
    const deviceX = Math.max(0, Math.min(deviceWidth - 1, (x * layout.dpr) | 0))
    const bucketIndex = Math.min(
      bucketCount - 1,
      (((deviceX / deviceWidth) * bucketCount) | 0)
    )
    const bucket = layout.aggregate.buckets[bucketIndex]
    if (!bucket) return
    if (!bucket.recorded) {
      const mid = (layout.geometry.plotTop + layout.geometry.plotBottom) / 2 / layout.dpr
      if (Math.abs(y - mid) < 40) showTooltip(bucketIndex, 0, x, y)
      else hideTooltip()
      return
    }
    const seriesTokens = layout.aggregate.series.map((series) => series.tokens)
    const seriesIndex = findSeriesAtPoint(
      layout.geometry,
      seriesTokens,
      bucketIndex,
      deviceX,
      y * layout.dpr
    )
    if (seriesIndex === null) hideTooltip()
    else showTooltip(bucketIndex, seriesIndex, x, y)
  }

  stage.addEventListener('pointermove', (event) => handlePointer(event.clientX, event.clientY))
  stage.addEventListener('pointerdown', (event) => handlePointer(event.clientX, event.clientY))
  stage.addEventListener('pointerleave', () => hideTooltip())
  stage.addEventListener('blur', () => {
    cursor = null
    hideTooltip()
  })
  stage.addEventListener('keydown', (event) => {
    if (!layout) return
    const seriesTokens = layout.aggregate.series.map((series) => series.tokens)
    const next = keyboardSelection(
      cursor,
      event.key,
      layout.aggregate.buckets.length,
      seriesTokens
    )
    if (!next) return
    event.preventDefault()
    cursor = next
    showTooltip(next.bucket, next.series)
  })

  // Segmented control handlers.
  valSeg.buttons.forEach((button, index) => {
    button.addEventListener('click', () => {
      view.val = index === 0 ? 'tokens' : index === 1 ? 'balanced' : 'share'
      resetSelection()
      drawChart()
    })
  })
  grpSeg.buttons.forEach((button, index) => {
    button.addEventListener('click', () => {
      view.grp = index === 0 ? 'model' : 'agent'
      view.iso = null
      resetSelection()
      drawChart()
    })
  })
  perSeg.buttons.forEach((button, index) => {
    button.addEventListener('click', () => {
      view.per = index === 0 ? 'week' : 'month'
      resetSelection()
      drawChart()
    })
  })
  stySeg.buttons.forEach((button, index) => {
    button.addEventListener('click', () => {
      view.sty = index === 0 ? 'galaxy' : 'classic'
      resetSelection()
      drawChart()
    })
  })
  pageSeg.buttons.forEach((button, index) => {
    button.addEventListener('click', () => {
      const next = index === 0 ? 'galaxy' : 'insights'
      if (view.page === next) return
      view.page = next
      resetSelection()
      renderPanel()
    })
  })
  syncPressed()

  function hideInsightTip(): void {
    insightTip.style.display = 'none'
    insightTip.textContent = ''
  }

  function positionInsightTip(left: number, top: number): void {
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 320
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 480
    const clampedLeft = Math.min(
      Math.max(6, left),
      Math.max(6, viewportWidth - insightTip.offsetWidth - 6)
    )
    const clampedTop = Math.min(
      Math.max(4, top),
      Math.max(4, viewportHeight - insightTip.offsetHeight - 4)
    )
    insightTip.style.left = `${clampedLeft}px`
    insightTip.style.top = `${clampedTop}px`
  }

  function showInsightTipAtPoint(text: string, clientX: number, clientY: number): void {
    insightTip.textContent = text
    insightTip.style.display = 'block'
    positionInsightTip(clientX + 12, clientY - insightTip.offsetHeight - 10)
  }

  function showInsightTipAtElement(text: string, element: Element): void {
    insightTip.textContent = text
    insightTip.style.display = 'block'
    const rect = element.getBoundingClientRect()
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 480
    let top = rect.top - insightTip.offsetHeight - 8
    if (top < 4) top = rect.bottom + 8
    if (top + insightTip.offsetHeight > viewportHeight - 4) {
      top = Math.max(4, viewportHeight - insightTip.offsetHeight - 4)
    }
    positionInsightTip(rect.left, top)
  }

  insightsRoot.addEventListener('pointermove', (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-t]') : null
    if (!target || !insightsRoot.contains(target)) {
      hideInsightTip()
      return
    }
    showInsightTipAtPoint(target.getAttribute('data-t') ?? '', event.clientX, event.clientY)
  })
  insightsRoot.addEventListener('pointerdown', (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-t]') : null
    if (!target || !insightsRoot.contains(target)) return
    showInsightTipAtPoint(target.getAttribute('data-t') ?? '', event.clientX, event.clientY)
  })
  insightsRoot.addEventListener('pointerleave', () => {
    const active = document.activeElement
    if (active instanceof Element && insightsRoot.contains(active) && active.matches('[data-t]')) {
      return
    }
    hideInsightTip()
  })
  insightsRoot.addEventListener('focusin', (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-t]') : null
    if (!target || !insightsRoot.contains(target)) return
    showInsightTipAtElement(target.getAttribute('data-t') ?? '', target)
  })
  insightsRoot.addEventListener('focusout', (event) => {
    const next = event.relatedTarget
    if (
      next instanceof Element &&
      insightsRoot.contains(next) &&
      next.closest('[data-t]') !== null
    ) {
      return
    }
    hideInsightTip()
  })
  insightsRoot.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hideInsightTip()
  })

  function insightsCard(
    title: string,
    subtitle: string,
    wide: boolean,
    testId: string
  ): HTMLElement {
    const section = el('section', {
      className: `ins-card${wide ? ' ins-wide' : ''}`,
      testId
    })
    section.append(el('h2', { text: title }), el('p', { className: 'ins-sub', text: subtitle }))
    return section
  }

  function dataNode(tag: 'i' | 'div', tip: string, className?: string): HTMLElement {
    const node = document.createElement(tag)
    if (className) node.className = className
    node.dataset.t = tip
    node.tabIndex = 0
    node.setAttribute('role', 'img')
    node.setAttribute('aria-label', tip.replace(/\n/g, ' · '))
    return node
  }

  function insightsAxis(labels: string[]): HTMLElement {
    const axis = el('div', { className: 'ins-x' })
    labels.forEach((label, index) => {
      const span = el('span', { text: label })
      if (labels.length > 8 && index % 2 === 1) span.className = 'o'
      axis.append(span)
    })
    return axis
  }

  function insightsLegend(series: MonthlyStackChart['series']): HTMLElement {
    const legendRow = el('div', { className: 'ins-lg' })
    for (const entry of series) {
      const span = document.createElement('span')
      const dot = document.createElement('i')
      dot.style.background = entry.color
      span.append(dot, document.createTextNode(entry.label))
      legendRow.append(span)
    }
    return legendRow
  }

  function appendStack(section: HTMLElement, chartData: MonthlyStackChart): void {
    const cols = el('div', { className: 'ins-cols' })
    for (const bar of chartData.bars) {
      const col = el('div', { className: 'ins-col' })
      for (const segment of bar.segments) {
        const item = dataNode(
          'i',
          `${bar.label} · ${segment.label}\n${formatPercent(segment.share)} · ${formatTokens(
            segment.tokens
          )}`
        )
        item.style.background = segment.color
        item.style.flex = `${segment.share} 0 0`
        col.append(item)
      }
      cols.append(col)
    }
    section.append(cols, insightsAxis(chartData.labels), insightsLegend(chartData.series))
  }

  function appendOpenWeight(section: HTMLElement, chartData: OpenWeightChart): void {
    const cols = el('div', { className: 'ins-cols' })
    for (const point of chartData.points) {
      const col = dataNode('div', point.tooltip, 'ins-col')
      col.append(el('div', { className: 'ins-v', text: point.valueLabel }))
      const bar = document.createElement('i')
      bar.style.height = `${point.share * 145}px`
      bar.style.background = '#00a888'
      bar.style.borderRadius = '3px 3px 0 0'
      col.append(bar)
      cols.append(col)
    }
    section.append(cols, insightsAxis(chartData.labels))
  }

  function appendBill(section: HTMLElement, bill: DeepSeekBillData): void {
    const cols = el('div', { className: 'ins-cols' })
    for (const point of bill.points) {
      const col = dataNode('div', point.tooltip, 'ins-col')
      col.append(el('div', { className: 'ins-v', text: point.valueLabel }))
      if (point.usd !== null) {
        const bar = document.createElement('i')
        bar.style.height = `${(point.usd / bill.maxUsd) * 145}px`
        bar.style.background = '#00a888'
        bar.style.borderRadius = '3px 3px 0 0'
        col.append(bar)
      }
      cols.append(col)
    }
    section.append(cols, insightsAxis(bill.labels))
  }

  function appendStayingPower(section: HTMLElement, data: StayingPowerData): void {
    for (const entry of data.models) {
      const row = dataNode('div', entry.tooltip, 'ins-r')
      row.append(el('span', { text: entry.label }))
      const bar = document.createElement('i')
      bar.style.width = `${entry.width * 100}%`
      const weeks = el('em', { text: String(entry.weeks) })
      row.append(bar, weeks)
      section.append(row)
    }
  }

  function appendTopModels(section: HTMLElement, data: TopModelsData): void {
    for (const entry of data.models) {
      const row = dataNode('div', entry.tooltip, 'ins-r ins-top')
      row.append(el('span', { className: 'ins-top-name', text: entry.label }))
      const bar = document.createElement('i')
      bar.style.width = `${entry.width * 100}%`
      row.append(
        bar,
        el('em', { className: 'ins-top-tokens', text: entry.tokensLabel }),
        el('em', { className: 'ins-top-share', text: entry.shareLabel })
      )
      section.append(row)
    }
  }

  function appendRhythm(section: HTMLElement, data: WeeklyRhythmData): void {
    const grid = el('div', { className: 'ins-h' })
    for (let weekday = 0; weekday < 7; weekday++) {
      grid.append(el('span', { text: data.weekdays[weekday] }))
      for (let hour = 0; hour < 24; hour++) {
        const count = data.hours[weekday][hour]
        const scale = count > 0 ? Math.min(6, Math.ceil((count / data.maxDays) * 6)) : 0
        const tip = `${data.weekdays[weekday]} ${String(hour).padStart(2, '0')}:00\nactive on ${count} days`
        const cell = dataNode('i', tip)
        cell.style.background = data.ramp[scale]
        grid.append(cell)
      }
    }
    grid.append(el('span', { text: '' }))
    for (let hour = 0; hour < 24; hour++) {
      grid.append(el('span', { text: hour % 6 === 0 ? String(hour) : '' }))
    }
    const legendRow = el('div', { className: 'ins-lg' })
    legendRow.append(el('span', { text: '0' }))
    for (const color of data.ramp) {
      const swatch = document.createElement('i')
      swatch.style.background = color
      swatch.style.margin = '4px -10px 0 0'
      swatch.style.width = '14px'
      legendRow.append(swatch)
    }
    const days = el('span', { text: `${data.maxDays} days` })
    days.style.marginLeft = '8px'
    legendRow.append(days)
    section.append(grid, legendRow)
  }

  function appendTools(section: HTMLElement, tools: NonNullable<ReturnType<typeof computeInsightsReport>['tools']>): void {
    const table = document.createElement('table')
    const headRow = document.createElement('tr')
    for (const label of ['Tool', 'Calls', 'Input / call', 'Output / call', 'From cache']) {
      const th = document.createElement('th')
      th.textContent = label
      headRow.append(th)
    }
    table.append(headRow)
    for (const tool of tools) {
      const row = document.createElement('tr')
      const cells = [
        tool.agent,
        tool.calls.toLocaleString('en-US'),
        `${Math.round(tool.input / tool.calls / 1e3)}K`,
        Math.round(tool.output / tool.calls).toLocaleString('en-US'),
        `${((tool.cached / tool.input) * 100).toFixed(1)}%`
      ]
      for (const value of cells) {
        const td = document.createElement('td')
        td.textContent = value
        row.append(td)
      }
      table.append(row)
    }
    section.append(table)
  }

  function fitInsightValueLabels(): void {
    if (insightsRoot.hidden) return
    const labels = Array.from(insightsRoot.querySelectorAll<HTMLElement>('.ins-cols .ins-v'))
    if (labels.length === 0) return
    const range = document.createRange()
    for (const label of labels) {
      const text = label.textContent ?? ''
      const column = label.parentElement
      const cols = column?.parentElement
      if (!text || !column || !cols) continue
      label.style.fontSize = ''
      const baseSize = parseFloat(getComputedStyle(label).fontSize) || 11
      const columnWidth = column.getBoundingClientRect().width
      if (!(columnWidth > 0)) continue
      const gap = parseFloat(getComputedStyle(cols).columnGap || getComputedStyle(cols).gap) || 0
      const maxWidth =
        cols.children.length > 1 ? Math.max(1, columnWidth + gap - 1.5) : Math.max(1, columnWidth)
      range.selectNodeContents(label)
      const currentWidth = range.getBoundingClientRect().width
      if (!(currentWidth > 0) || currentWidth <= maxWidth) continue
      const fitted = baseSize * (maxWidth / currentWidth)
      label.style.fontSize = `${Math.max(1, Math.floor(fitted * 10) / 10)}px`
    }
  }

  function renderInsights(): void {
    hideInsightTip()
    insightsRoot.replaceChildren()
    if (model.dataset.sources.length === 0) return
    const effectiveInsights =
      model.insights ?? options.insightsFallback?.() ?? null
    const report = computeInsightsReport(toUsagePoints(model.dataset), effectiveInsights)
    if (!report.hasUsage) return
    const grid = el('div', { className: 'tg-insights-grid' })
    insightsRoot.append(grid)

    if (report.totals) {
      const items: Array<{ value: string; label: string }> = [
        { value: formatTokens(report.totals.totalTokens), label: 'tokens recorded' },
        { value: String(report.totals.modelsUsed), label: 'models used' }
      ]
      if (report.totals.cacheShare !== null) {
        items.push({
          value: `${(report.totals.cacheShare * 100).toFixed(1)}%`,
          label: 'of input read from cache'
        })
      }
      if (report.totals.billUsd !== null) {
        items.push({
          value: `$${report.totals.billUsd.toFixed(2)}`,
          label: 'open-weight cost (DeepSeek)'
        })
      }
      const section = el('section', {
        className: `ins-card ins-wide ins-k ins-k-${items.length}`,
        testId: 'insights-totals'
      })
      for (const item of items) {
        const cell = document.createElement('div')
        const value = document.createElement('strong')
        value.textContent = item.value
        const label = document.createElement('span')
        label.textContent = item.label
        cell.append(value, label)
        section.append(cell)
      }
      grid.append(section)
    }

    if (report.topModels) {
      const section = insightsCard(
        'Top models',
        report.topModels.subtitle,
        true,
        'insights-top-models'
      )
      appendTopModels(section, report.topModels)
      grid.append(section)
    }

    if (report.shareByLab) {
      const section = insightsCard(
        'Share by lab',
        'Who made the models, share of monthly tokens',
        true,
        'insights-share-lab'
      )
      appendStack(section, report.shareByLab)
      grid.append(section)
    }

    if (report.turnover) {
      const section = insightsCard(
        'Model turnover',
        'Monthly tokens by the quarter you first used each model',
        false,
        'insights-turnover'
      )
      appendStack(section, report.turnover)
      grid.append(section)
    }

    if (report.openWeight) {
      const section = insightsCard(
        'Open-weight share',
        'DeepSeek, GLM and Kimi, share of monthly tokens',
        false,
        'insights-open-weight'
      )
      appendOpenWeight(section, report.openWeight)
      grid.append(section)
    }

    if (report.stayingPower) {
      const section = insightsCard(
        'Staying power',
        `Weeks a model held at least 1% of tokens, of ${report.stayingPower.activeWeeks} active weeks`,
        false,
        'insights-staying-power'
      )
      appendStayingPower(section, report.stayingPower)
      grid.append(section)
    }

    if (report.bill) {
      const section = insightsCard(
        'Open-weight cost',
        'DeepSeek platform charges per month, USD',
        false,
        'insights-bill'
      )
      appendBill(section, report.bill)
      grid.append(section)
    }

    if (report.rhythm) {
      const section = insightsCard(
        'Weekly rhythm',
        'Days with any agent activity in that hour, local time',
        true,
        'insights-rhythm'
      )
      appendRhythm(section, report.rhythm)
      grid.append(section)
    }

    if (report.tools) {
      const section = insightsCard(
        'How each tool works',
        'Per model call. Cursor is left out because it logs whole requests, not calls',
        true,
        'insights-tools'
      )
      appendTools(section, report.tools)
      grid.append(section)
    }
    fitInsightValueLabels()
  }

  function renderPanel(): void {
    if (model.notice) {
      notice.hidden = false
      notice.className = `tg-notice tg-notice-${model.notice.kind}`
      notice.textContent = model.notice.text
    } else {
      notice.hidden = true
      notice.className = 'tg-notice'
      notice.textContent = ''
    }
    const hasData = model.dataset.sources.length > 0
    const showChart = hasData && view.page === 'galaxy'
    const showInsights = hasData && view.page === 'insights'
    saveButton.hidden = !hasData
    saveButton.disabled = !hasData
    exportUi.sync(hasData, view.page)
    emptyState.hidden = hasData
    chart.hidden = !showChart
    insightsRoot.hidden = !showInsights
    root.classList.toggle('tg-insights-page', view.page === 'insights')
    syncPressed()
    importUi?.onRender(model)
    if (showChart) {
      drawChart()
    } else {
      layout = null
      hideTooltip()
      summary.textContent = ''
      labelsLayer.replaceChildren()
      legend.replaceChildren()
    }
    if (showInsights) {
      renderInsights()
    } else {
      insightsRoot.replaceChildren()
      hideInsightTip()
    }
  }

  // Redraw on panel resize; coalesce rapid drags into one animation frame.
  const scheduleResizeDraw = (): void => {
    if (resizeRaf) return
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0
      drawChart()
    })
  }
  const observer = new ResizeObserver(() => {
    const width = stage.clientWidth
    const height = stage.clientHeight
    if (width === observedWidth && height === observedHeight) return
    if (model.dataset.sources.length === 0 || width <= 0 || height <= 0) {
      observedWidth = width
      observedHeight = height
      return
    }
    resetSelection()
    scheduleResizeDraw()
  })
  observer.observe(stage)

  let insightsObservedWidth = -1
  const insightsObserver = new ResizeObserver(() => {
    if (insightsRoot.hidden) return
    const width = insightsRoot.clientWidth
    if (width <= 0 || width === insightsObservedWidth) return
    insightsObservedWidth = width
    fitInsightValueLabels()
  })
  insightsObserver.observe(insightsRoot)

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (resizeRaf) cancelAnimationFrame(resizeRaf)
      resizeRaf = 0
    } else if (
      model.dataset.sources.length > 0 &&
      (stage.clientWidth !== observedWidth || stage.clientHeight !== observedHeight)
    ) {
      scheduleResizeDraw()
    }
  })

  renderPanel()
  if (options.loadModel) {
    void options
      .loadModel()
      .then((loaded) => {
        model = loaded
        renderPanel()
      })
      .catch((error: unknown) => {
        model = {
          ...model,
          notice: {
            kind: 'error',
            text: `Could not load Token Galaxy data: ${
              error instanceof Error ? error.message : String(error)
            }`
          }
        }
        renderPanel()
      })
  }
}
