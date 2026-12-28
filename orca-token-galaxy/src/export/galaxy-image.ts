/**
 * Galaxy PNG export (Wide 1920 x 1080 / Square 1080 x 1080).
 *
 * The export follows the confirmed design: the current Galaxy view (mode,
 * grouping, period, style, isolation) is drawn on an offscreen canvas with the
 * same geometry, chart renderer and label placement as the panel. The "Show
 * total tokens" option only affects the exported image; turning it off removes
 * every token total from the title, subtitle and canvas. Nothing in the live
 * panel is modified.
 */

import type { AggregateResult } from '../data/aggregate'
import { buildBandGeometry, type ValueMode } from '../data/geometry'
import type { UsagePoint } from '../data/import'
import { drawClassicChart } from '../render/classic'
import { cssRgb, seriesColor, type Rgb } from '../render/colors'
import { drawEmptyBuckets } from '../render/empty'
import {
  displaySeriesName,
  formatDay,
  formatDayWithYear,
  formatTokens,
  spansCalendarYears
} from '../render/format'
import { drawGalaxyChart } from '../render/galaxy'
import { placeAxisLabels, placeBandLabels } from '../render/labels'
import { PRODUCT_SUBTITLE, PRODUCT_TITLE } from '../brand'

export type GalaxyExportSize = 'wide' | 'square'

export interface GalaxyExportSizeInfo {
  /** Output PNG pixels. */
  width: number
  height: number
  /** Virtual CSS canvas; the canvas is drawn at `scale` times this size. */
  cssWidth: number
  cssHeight: number
  scale: number
  /** Legend entries shown before "+N more". */
  legendLimit: number
}

export const GALAXY_EXPORT_SIZES: Readonly<Record<GalaxyExportSize, GalaxyExportSizeInfo>> = {
  wide: {
    width: 1920,
    height: 1080,
    cssWidth: 1280,
    cssHeight: 720,
    scale: 1.5,
    legendLimit: 9
  },
  square: {
    width: 1080,
    height: 1080,
    cssWidth: 720,
    cssHeight: 720,
    scale: 1.5,
    legendLimit: 6
  }
}

export interface GalaxyExportInput {
  size: GalaxyExportSize
  showTotal: boolean
  mode: ValueMode
  style: 'galaxy' | 'classic'
  isolatedKey: string | null
  showAll: boolean
  aggregate: AggregateResult
  points: ReadonlyArray<UsagePoint>
}

export interface GalaxyLegendEntry {
  key: string
  label: string
  color: Rgb
  dimmed: boolean
}

export interface GalaxyExportSpec {
  size: GalaxyExportSize
  showTotal: boolean
  width: number
  height: number
  filename: string
  productTitle: string
  productSubtitle: string
  totalTokens: number
  seriesCount: number
  title: string
  subtitle: string
  caption: string | null
  captionPlacement: 'top' | 'bottom'
  legend: GalaxyLegendEntry[]
  hiddenLegendCount: number
  moreLabel: string | null
}

/** Filename offered in the save dialog / browser download. */
export function galaxyExportFilename(size: GalaxyExportSize): string {
  return size === 'wide' ? 'token-galaxy-wide.png' : 'token-galaxy-square.png'
}

function modeCaption(mode: ValueMode): string | null {
  if (mode === 'balanced') return 'Balanced view: band heights are compressed'
  if (mode === 'share') return 'Share view: each period fills the full band height'
  return null
}

function minMaxDates(
  aggregate: AggregateResult,
  points: ReadonlyArray<UsagePoint>
): { minDate: string; maxDate: string } | null {
  let minDate = aggregate.minDate ?? points[0]?.date ?? ''
  let maxDate = aggregate.maxDate ?? points[0]?.date ?? ''
  for (const point of points) {
    if (!minDate || point.date < minDate) minDate = point.date
    if (!maxDate || point.date > maxDate) maxDate = point.date
  }
  if (!minDate || !maxDate) return null
  return { minDate, maxDate }
}

export function formatGalaxyDateRange(
  aggregate: AggregateResult,
  points: ReadonlyArray<UsagePoint>
): string {
  const range = minMaxDates(aggregate, points)
  if (!range) return ''
  if (spansCalendarYears(range.minDate, range.maxDate)) {
    return `${formatDayWithYear(range.minDate)} – ${formatDayWithYear(range.maxDate)}`
  }
  return `${formatDay(range.minDate)} – ${formatDay(range.maxDate)}, ${range.maxDate.slice(0, 4)}`
}

export function buildGalaxyExportSpec(input: GalaxyExportInput): GalaxyExportSpec {
  const info = GALAXY_EXPORT_SIZES[input.size]
  const { aggregate } = input
  let totalTokens = 0
  for (const bucket of aggregate.buckets) totalTokens += bucket.totalTokens
  const seriesCount = aggregate.series.length
  const noun = aggregate.groupBy === 'model' ? 'model' : 'agent'
  const modelsLabel = `${seriesCount} ${noun}${seriesCount === 1 ? '' : 's'}`
  const totalLabel = `${formatTokens(totalTokens)} tokens`
  const dateRange = formatGalaxyDateRange(aggregate, input.points)
  const title = input.showTotal ? totalLabel : modelsLabel
  const subtitle =
    input.size === 'square' && input.showTotal && dateRange
      ? `${dateRange} · ${modelsLabel}`
      : dateRange
  const entries: GalaxyLegendEntry[] = aggregate.series
    .map((series) => ({
      key: series.key,
      label: displaySeriesName(aggregate.groupBy, series.key),
      color: seriesColor(aggregate.groupBy, series.key),
      dimmed: input.isolatedKey !== null && input.isolatedKey !== series.key,
      total: series.totalTokens
    }))
    .sort((left, right) =>
      right.total - left.total || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0)
    )
    .map(({ total: _total, ...entry }) => entry)
  const limit = input.showAll ? entries.length : info.legendLimit
  const legend = entries.slice(0, limit)
  const hiddenLegendCount = entries.length - legend.length
  return {
    size: input.size,
    showTotal: input.showTotal,
    width: info.width,
    height: info.height,
    filename: galaxyExportFilename(input.size),
    productTitle: PRODUCT_TITLE,
    productSubtitle: PRODUCT_SUBTITLE,
    totalTokens,
    seriesCount,
    title,
    subtitle,
    caption: modeCaption(input.mode),
    captionPlacement: input.size === 'square' ? 'bottom' : 'top',
    legend,
    hiddenLegendCount,
    moreLabel: hiddenLegendCount > 0 ? `+${hiddenLegendCount} more` : null
  }
}

const METRICS: Readonly<
  Record<
    GalaxyExportSize,
    {
      padX: number
      padTop: number
      padBottom: number
      brandSize: number
      brandLine: number
      brandSubSize: number
      brandSubLine: number
      brandSubGap: number
      statGap: number
      dateGap: number
      titleSize: number
      titleLine: number
      subSize: number
      subLine: number
      captionSize: number
      legendSize: number
      legendRow: number
      legendRowGap: number
      legendDot: number
      legendDotGap: number
      legendGap: number
      footerSize: number
      footerLine: number
      maxLegendRows: number
    }
  >
> = {
  wide: {
    padX: 44,
    padTop: 24,
    padBottom: 36,
    brandSize: 20,
    brandLine: 26,
    brandSubSize: 13,
    brandSubLine: 18,
    brandSubGap: 1,
    statGap: 8,
    dateGap: 3,
    titleSize: 36,
    titleLine: 44,
    subSize: 15,
    subLine: 21,
    captionSize: 13,
    legendSize: 13,
    legendRow: 22,
    legendRowGap: 4,
    legendDot: 9,
    legendDotGap: 7,
    legendGap: 18,
    footerSize: 12.5,
    footerLine: 18,
    maxLegendRows: 3
  },
  square: {
    padX: 38,
    padTop: 22,
    padBottom: 36,
    brandSize: 19,
    brandLine: 25,
    brandSubSize: 12.5,
    brandSubLine: 17,
    brandSubGap: 1,
    statGap: 8,
    dateGap: 3,
    titleSize: 32,
    titleLine: 39,
    subSize: 14,
    subLine: 20,
    captionSize: 12.5,
    legendSize: 12.5,
    legendRow: 21,
    legendRowGap: 4,
    legendDot: 8.5,
    legendDotGap: 6.5,
    legendGap: 14,
    footerSize: 12,
    footerLine: 17,
    maxLegendRows: 3
  }
}

interface LegendRowItem {
  label: string
  color: Rgb | null
  dimmed: boolean
  x: number
  width: number
}

interface LegendLayout {
  rows: LegendRowItem[][]
  height: number
}

function estimateTextWidth(text: string, size: number): number {
  return text.length * size * 0.56
}

function createMeasure(
  fontFamily: string
): (text: string, size: number, weight: 400 | 500 | 600) => number {
  let measureCtx: CanvasRenderingContext2D | null = null
  try {
    if (typeof document !== 'undefined') {
      measureCtx = document.createElement('canvas').getContext('2d')
    }
  } catch {
    measureCtx = null
  }
  return (text, size, weight) => {
    if (measureCtx) {
      measureCtx.font = `${weight} ${size}px ${fontFamily}`
      const width = measureCtx.measureText(text).width
      if (Number.isFinite(width) && width > 0) return width
    }
    return estimateTextWidth(text, size)
  }
}

function layoutLegendRows(
  entries: ReadonlyArray<GalaxyLegendEntry>,
  baseHidden: number,
  availableWidth: number,
  maxRows: number,
  metrics: (typeof METRICS)['wide'],
  measure: (text: string, size: number, weight: 400 | 500 | 600) => number
): LegendLayout & { shownCount: number; moreLabel: string | null } {
  let shown = entries.length
  for (;;) {
    const hidden = baseHidden + (entries.length - shown)
    const moreLabel = hidden > 0 ? `+${hidden} more` : null
    const rows: LegendRowItem[][] = []
    let row: LegendRowItem[] = []
    let x = 0
    const pushItem = (label: string, color: Rgb | null, dimmed: boolean): boolean => {
      const width = color
        ? metrics.legendDot + metrics.legendDotGap + measure(label, metrics.legendSize, 400)
        : measure(label, metrics.legendSize, 400)
      if (row.length > 0 && x + width > availableWidth) {
        rows.push(row)
        row = []
        x = 0
      }
      if (rows.length >= maxRows) return false
      row.push({ label, color, dimmed, x, width })
      x += width + metrics.legendGap
      return true
    }
    let overflowed = false
    for (const entry of entries.slice(0, shown)) {
      if (!pushItem(entry.label, entry.color, entry.dimmed)) {
        overflowed = true
        break
      }
    }
    if (!overflowed && moreLabel !== null) {
      if (!pushItem(moreLabel, null, false)) overflowed = true
    }
    if (!overflowed) {
      if (row.length > 0) rows.push(row)
      return {
        rows,
        height: rows.length * metrics.legendRow + Math.max(0, rows.length - 1) * metrics.legendRowGap,
        shownCount: shown,
        moreLabel
      }
    }
    if (shown === 0) {
      return { rows: [], height: 0, shownCount: 0, moreLabel: `+${baseHidden + entries.length} more` }
    }
    shown -= 1
  }
}

/**
 * Draws the Galaxy export into `canvas` at its exact pixel size and returns
 * the spec used (title, subtitle, legend and dimensions).
 */
export function drawGalaxyExport(
  canvas: HTMLCanvasElement,
  input: GalaxyExportInput,
  fontFamily = 'system-ui'
): GalaxyExportSpec {
  const spec = buildGalaxyExportSpec(input)
  const info = GALAXY_EXPORT_SIZES[input.size]
  const metrics = METRICS[input.size]
  const scale = info.scale
  const W = info.cssWidth
  const H = info.cssHeight
  canvas.width = info.width
  canvas.height = info.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D is not available in this browser.')
  const measure = createMeasure(fontFamily)
  const { aggregate } = input

  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.fillStyle = '#05060a'
  ctx.fillRect(0, 0, info.width, info.height)
  ctx.setTransform(scale, 0, 0, scale, 0, 0)

  // Footer first so the legend and chart can be laid out above it.
  const footerTop = H - metrics.padBottom - metrics.footerLine
  const footerMiddle = footerTop + metrics.footerLine / 2
  const footerUrl = 'github.com/HumanMaxAI/token-galaxy'

  // Legend layout (row limit keeps it clear of the chart even with many series).
  const legend = layoutLegendRows(
    spec.legend,
    spec.hiddenLegendCount,
    W - metrics.padX * 2,
    metrics.maxLegendRows,
    metrics,
    measure
  )
  const legendTop = footerTop - 12 - legend.height

  // Header: product title + subtitle, then the stat title and date range.
  const brandMainMiddle = metrics.padTop + metrics.brandLine / 2
  const brandSubTop = metrics.padTop + metrics.brandLine + metrics.brandSubGap
  const brandSubMiddle = brandSubTop + metrics.brandSubLine / 2
  const titleTop = brandSubTop + metrics.brandSubLine + metrics.statGap
  const titleMiddle = titleTop + metrics.titleLine / 2
  const subTop = titleTop + metrics.titleLine + metrics.dateGap
  const subMiddle = subTop + metrics.subLine / 2
  const headerBottom = subTop + metrics.subLine

  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#eceae6'
  ctx.font = `600 ${metrics.brandSize}px ${fontFamily}`
  ctx.fillText(spec.productTitle, metrics.padX, brandMainMiddle)
  ctx.fillStyle = '#a3a6b0'
  ctx.font = `400 ${metrics.brandSubSize}px ${fontFamily}`
  ctx.fillText(spec.productSubtitle, metrics.padX, brandSubMiddle)
  ctx.fillStyle = '#eceae6'
  ctx.font = `600 ${metrics.titleSize}px ${fontFamily}`
  ctx.fillText(spec.title, metrics.padX, titleMiddle)
  ctx.fillStyle = '#c9cad0'
  ctx.font = `400 ${metrics.subSize}px ${fontFamily}`
  ctx.fillText(spec.subtitle, metrics.padX, subMiddle)

  if (spec.caption) {
    ctx.fillStyle = '#a3a6b0'
    ctx.font = `400 ${metrics.captionSize}px ${fontFamily}`
    ctx.textAlign = spec.captionPlacement === 'top' ? 'right' : 'left'
    const captionY = spec.captionPlacement === 'top' ? brandMainMiddle : footerMiddle
    ctx.fillText(
      spec.caption,
      spec.captionPlacement === 'top' ? W - metrics.padX : metrics.padX,
      captionY
    )
  }

  // Chart area between header and legend.
  const chartTop = headerBottom + 12
  const chartBottom = legendTop - 12
  const chartHeightCss = Math.max(120, chartBottom - chartTop)
  const chartHeightDevice = Math.max(2, Math.round(chartHeightCss * scale))
  const chartCanvas = document.createElement('canvas')
  chartCanvas.width = info.width
  chartCanvas.height = chartHeightDevice
  const chartCtx = chartCanvas.getContext('2d')
  if (!chartCtx) throw new Error('Canvas 2D is not available in this browser.')

  const colors = aggregate.series.map((series) => seriesColor(aggregate.groupBy, series.key))
  const dims = aggregate.series.map((series) =>
    input.isolatedKey === null || input.isolatedKey === series.key ? 1 : 0.13
  )
  const geometry = buildBandGeometry({
    buckets: aggregate.buckets,
    series: aggregate.series,
    mode: input.mode,
    width: info.width,
    height: chartHeightDevice,
    top: chartHeightDevice * 0.06,
    bottom: 34 * scale,
    roomScale: 0.86
  })
  if (input.style === 'classic') {
    drawClassicChart(chartCtx, geometry, { colors, dims, dpr: scale })
  } else {
    drawGalaxyChart(chartCtx, geometry, { colors, dims, dpr: scale })
  }
  drawEmptyBuckets(chartCtx, geometry, aggregate.buckets, scale)

  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.drawImage(chartCanvas, 0, Math.round(chartTop * scale), info.width, chartHeightDevice)
  ctx.restore()
  // drawImage keeps the CSS transform; labels and axis are drawn in CSS units.
  const drawnChartHeightCss = chartHeightDevice / scale

  // Band labels on top of the chart, matching the panel's label placement.
  const measureLabel = (text: string, size: number): number => measure(text, size, 500)
  const labels = placeBandLabels(
    aggregate,
    geometry,
    W,
    scale,
    input.isolatedKey,
    aggregate.groupBy,
    measureLabel
  )
  for (const label of labels) {
    ctx.save()
    ctx.translate(label.left, chartTop + label.top)
    ctx.rotate(label.angle)
    ctx.font = `500 ${label.size}px ${fontFamily}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.globalAlpha = label.dimmed ? 0.25 : 1
    ctx.lineJoin = 'round'
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)'
    ctx.lineWidth = 4
    ctx.strokeText(label.text, 0, 0)
    ctx.fillStyle = '#fff'
    ctx.fillText(label.text, 0, 0)
    ctx.restore()
  }

  // Timeline axis.
  const spansYears = spec.subtitle
    ? (() => {
        const range = minMaxDates(aggregate, input.points)
        return range ? spansCalendarYears(range.minDate, range.maxDate) : false
      })()
    : false
  const axisLabels = placeAxisLabels(
    aggregate,
    W,
    aggregate.granularity,
    spansYears,
    (text, size) => measure(text, size, 400)
  )
  ctx.font = `400 12px ${fontFamily}`
  ctx.fillStyle = '#a3a6b0'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const axisY = chartTop + drawnChartHeightCss - 14.4
  for (const label of axisLabels) ctx.fillText(label.text, label.left, axisY)

  // Legend.
  let rowTop = legendTop
  for (const row of legend.rows) {
    const centerY = rowTop + metrics.legendRow / 2
    for (const item of row) {
      const x = metrics.padX + item.x
      if (item.color) {
        ctx.save()
        ctx.globalAlpha = item.dimmed ? 0.35 : 1
        ctx.fillStyle = cssRgb(item.color)
        ctx.beginPath()
        ctx.arc(x + metrics.legendDot / 2, centerY, metrics.legendDot / 2, 0, Math.PI * 2)
        ctx.fill()
        ctx.font = `400 ${metrics.legendSize}px ${fontFamily}`
        ctx.fillStyle = '#d9d8d5'
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.fillText(item.label, x + metrics.legendDot + metrics.legendDotGap, centerY)
        ctx.restore()
      } else {
        ctx.font = `400 ${metrics.legendSize}px ${fontFamily}`
        ctx.fillStyle = '#a3a6b0'
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.fillText(item.label, x, centerY)
      }
    }
    rowTop += metrics.legendRow + metrics.legendRowGap
  }

  // Footer.
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  ctx.font = `400 ${metrics.footerSize}px ${fontFamily}`
  ctx.fillStyle = '#8b8f9b'
  ctx.fillText(footerUrl, W - metrics.padX, footerMiddle)

  ctx.restore()
  return spec
}
