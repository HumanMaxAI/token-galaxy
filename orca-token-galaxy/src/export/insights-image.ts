/**
 * Insights full-page PNG export.
 *
 * The long image mirrors the live Insights DOM at a fixed 1200 CSS px width
 * (2400 px at 2x) using the same `computeInsightsReport` data, section order,
 * labels, colours, spacing and typography as `src/panel/app.ts` and
 * `src/panel/styles.css`. Height is derived from the content so every section,
 * legend and caption from the first heading to the last table is included once;
 * the export never depends on the viewport width or preview scroll position and
 * never contains the page controls or hover tooltips.
 */

import {
  ONE_SOURCE_BORDER,
  ONE_SOURCE_COLOR,
  type DeepSeekBillData,
  type InsightsReport,
  type ModelHalfLivesData,
  type MonthlyStackChart,
  type OpenWeightChart,
  type StayingPowerData,
  type TopModelsData,
  type WeeklyChampionsData,
  type WeeklyChampionsWeek,
  type WeeklyRhythmData
} from '../data/insights'
import { formatTokens } from '../render/format'
import { PRODUCT_SUBTITLE, PRODUCT_TITLE } from '../brand'

export const INSIGHTS_EXPORT_WIDTH_CSS = 1200
export const INSIGHTS_EXPORT_SCALE = 2
export const INSIGHTS_EXPORT_WIDTH_PX = INSIGHTS_EXPORT_WIDTH_CSS * INSIGHTS_EXPORT_SCALE

export type InsightsSectionId =
  | 'totals'
  | 'top-models'
  | 'share-lab'
  | 'weekly-champions'
  | 'model-half-lives'
  | 'open-weight'
  | 'staying-power'
  | 'bill'
  | 'rhythm'
  | 'tools'

export const INSIGHTS_SECTION_ORDER: readonly InsightsSectionId[] = [
  'totals',
  'top-models',
  'share-lab',
  'weekly-champions',
  'model-half-lives',
  'open-weight',
  'staying-power',
  'bill',
  'rhythm',
  'tools'
]

export interface InsightsMeasure {
  (text: string, size: number, weight: 400 | 500 | 600): number
}

export interface InsightsCardBox {
  id: InsightsSectionId
  title: string | null
  subtitle: string | null
  wide: boolean
  x: number
  y: number
  width: number
  height: number
  intrinsicHeight: number
  contentX: number
  contentY: number
  contentWidth: number
  row: number
}

export interface InsightsExportLayout {
  cssWidth: number
  cssHeight: number
  scale: number
  pixelWidth: number
  pixelHeight: number
  title: { text: string; x: number; y: number; size: number }
  subtitle: { text: string; x: number; y: number; size: number }
  grid: { x: number; y: number; width: number; height: number }
  cards: InsightsCardBox[]
  sections: InsightsSectionId[]
}

export type InsightsLegendShape = 'dot' | 'square' | 'one-source' | 'one-source-square'

export interface InsightsLegendEntry {
  label: string
  color: string
  shape?: InsightsLegendShape
}

export interface InsightsLegendItemLayout {
  label: string
  color: string
  x: number
  width: number
}

export interface InsightsLegendLayout {
  rows: Array<{ y: number; items: InsightsLegendItemLayout[] }>
  height: number
}

// Layout constants mirror src/panel/styles.css at the .tg-insights dimensions.
const ROOT_PADDING = 16
const TITLE_SIZE = 15
const TITLE_LINE = 15 * 1.4
const SUBTITLE_SIZE = 12
const SUBTITLE_LINE = 12 * 1.45
const SUBTITLE_MARGIN_TOP = 1
const INSIGHTS_MARGIN_TOP = 12
const SUBTITLE_TOP = ROOT_PADDING + TITLE_LINE + SUBTITLE_MARGIN_TOP
/** Title + subtitle sit above the Insights grid, then the original 12px gap. */
export const INSIGHTS_GRID_TOP = SUBTITLE_TOP + SUBTITLE_LINE + INSIGHTS_MARGIN_TOP
const GRID_GAP = 12
const CSS_WIDTH = INSIGHTS_EXPORT_WIDTH_CSS
const GRID_WIDTH = CSS_WIDTH - ROOT_PADDING * 2
const COLUMN_WIDTH = (GRID_WIDTH - GRID_GAP) / 2
const CARD_PADDING = 14
const CARD_RADIUS = 8
const H2_SIZE = 13
const H2_LINE = 13 * 1.45
const SUB_SIZE = 12
const SUB_LINE = 12 * 1.45
const SUB_MARGIN_TOP = 1
const SUB_MARGIN_BOTTOM = 12
const HEADER_HEIGHT = H2_LINE + SUB_MARGIN_TOP + SUB_LINE + SUB_MARGIN_BOTTOM
const BODY_LINE = 13 * 1.45
const TOTALS_VALUE_SIZE = 22
const TOTALS_VALUE_LINE = 22 * 1.25
const COLS_HEIGHT = 170
const STACK_GAP = 2
const X_AXIS_MARGIN_TOP = 5
const X_AXIS_LINE = 11 * 1.45
const LEGEND_MARGIN_TOP = 10
const LEGEND_LINE = 12 * 1.45
const LEGEND_DOT = 8
const LEGEND_DOT_GAP = 6
const LEGEND_COL_GAP = 14
const LEGEND_ROW_GAP = 4
const ROW_HEIGHT = 21
const BAR_HEIGHT = 10
const RHYTHM_CELL_HEIGHT = 18
const RHYTHM_GAP = 2
const RHYTHM_LABEL_WIDTH = 30
const TABLE_HEADER_LINE = 12 * 1.45
const TABLE_HEADER_PAD_BOTTOM = 6
const TABLE_ROW_PAD = 7
const TABLE_BORDER = 1
const WEEKLY_PLOT_HEIGHT = 190
const WEEKLY_BAR_AREA = 170
const HALF_LIFE_STEP = 42
const HALF_LIFE_PLOT_HEIGHT = 34
const HALF_LIFE_LABEL_MIN = 142
const HALF_LIFE_LABEL_MAX = 190
const HALF_LIFE_LABEL_RATIO = 0.15
const HALF_LIFE_GAP = 14
const HALF_LIFE_LEGEND_MARGIN_BOTTOM = 16
const HALF_LIFE_AXIS_GAP = 6
const HALF_LIFE_AXIS_SPACE = 22
const NEW_LEGEND_COL_GAP = 16

const COLORS = {
  background: '#05060a',
  card: '#0d0f16',
  text: '#eceae6',
  muted: '#a3a6b0',
  legendText: '#c9cad0',
  bar: '#338ced',
  openBar: '#00a888',
  border: '#242833'
} as const

export function estimateInsightsMeasure(text: string, size: number, weight: 400 | 500 | 600): number {
  return text.length * size * (weight === 600 ? 0.58 : 0.56)
}

/** Measures text in CSS pixels with an offscreen canvas for the export renderer. */
export function createCanvasInsightsMeasure(fontFamily: string): InsightsMeasure {
  let ctx: CanvasRenderingContext2D | null = null
  try {
    if (typeof document !== 'undefined') {
      ctx = document.createElement('canvas').getContext('2d')
    }
  } catch {
    ctx = null
  }
  return (text, size, weight) => {
    if (ctx) {
      ctx.font = `${weight} ${size}px ${fontFamily}`
      const width = ctx.measureText(text).width
      if (Number.isFinite(width) && width > 0) return width
    }
    return estimateInsightsMeasure(text, size, weight)
  }
}

function legendSwatchWidth(entry: InsightsLegendEntry): number {
  if (entry.shape === 'one-source-square') return 10
  if (entry.shape === 'one-source') return 9
  return LEGEND_DOT
}

export function layoutInsightsLegend(
  entries: ReadonlyArray<InsightsLegendEntry>,
  width: number,
  measure: InsightsMeasure,
  columnGap: number = LEGEND_COL_GAP
): InsightsLegendLayout {
  const rows: Array<{ y: number; items: Array<InsightsLegendItemLayout & { shape?: InsightsLegendShape }> }> = []
  let rowItems: Array<InsightsLegendItemLayout & { shape?: InsightsLegendShape }> = []
  let x = 0
  for (const entry of entries) {
    const itemWidth =
      legendSwatchWidth(entry) + LEGEND_DOT_GAP + measure(entry.label, 12, 400)
    if (rowItems.length > 0 && x + itemWidth > width) {
      rows.push({ y: rows.length * (LEGEND_LINE + LEGEND_ROW_GAP), items: rowItems })
      rowItems = []
      x = 0
    }
    rowItems.push({ label: entry.label, color: entry.color, x, width: itemWidth, shape: entry.shape })
    x += itemWidth + columnGap
  }
  if (rowItems.length > 0) {
    rows.push({ y: rows.length * (LEGEND_LINE + LEGEND_ROW_GAP), items: rowItems })
  }
  return {
    rows,
    height: rows.length * LEGEND_LINE + Math.max(0, rows.length - 1) * LEGEND_ROW_GAP
  }
}

function stackLegendHeight(
  chart: MonthlyStackChart,
  width: number,
  measure: InsightsMeasure
): number {
  return layoutInsightsLegend(
    chart.series.map((series) => ({ label: series.label, color: series.color })),
    width,
    measure
  ).height
}

export function weeklyChampionsLegendEntries(data: WeeklyChampionsData): InsightsLegendEntry[] {
  const entries: InsightsLegendEntry[] = data.series.map((entry) => ({
    label: entry.label,
    color: entry.color,
    shape: 'dot'
  }))
  if (data.showOneSourceLegend) {
    entries.push({ label: 'One source', color: '#c9cad0', shape: 'one-source' })
  }
  return entries
}

export function modelHalfLivesLegendEntries(data: ModelHalfLivesData): InsightsLegendEntry[] {
  const entries: InsightsLegendEntry[] = data.labs.map((lab) => ({
    label: lab.label,
    color: lab.color,
    shape: 'dot'
  }))
  if (data.showOneSourceLegend) {
    entries.push({ label: 'One source', color: ONE_SOURCE_COLOR, shape: 'one-source-square' })
  }
  return entries
}

function newLegendHeight(
  entries: ReadonlyArray<InsightsLegendEntry>,
  width: number,
  measure: InsightsMeasure
): number {
  return layoutInsightsLegend(entries, width, measure, NEW_LEGEND_COL_GAP).height
}

export interface InsightsTotalItem {
  value: string
  label: string
}

/** Same values and order as the Totals block in `renderInsights()`. */
export function insightsTotalItems(report: InsightsReport): InsightsTotalItem[] {
  if (!report.totals) return []
  const items: InsightsTotalItem[] = [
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
  return items
}

export function countInsightsSections(report: InsightsReport): number {
  let count = 0
  if (report.totals) count += 1
  if (report.topModels) count += 1
  if (report.shareByLab) count += 1
  if (report.weeklyChampions) count += 1
  if (report.modelHalfLives) count += 1
  if (report.openWeight) count += 1
  if (report.stayingPower) count += 1
  if (report.bill) count += 1
  if (report.rhythm) count += 1
  if (report.tools) count += 1
  return count
}

interface CardSeed {
  id: InsightsSectionId
  title: string | null
  subtitle: string | null
  wide: boolean
  intrinsicHeight: number
}

function cardSeeds(report: InsightsReport, measure: InsightsMeasure): CardSeed[] {
  const seeds: CardSeed[] = []
  const halfWidth = COLUMN_WIDTH - CARD_PADDING * 2
  if (report.totals) {
    seeds.push({
      id: 'totals',
      title: null,
      subtitle: null,
      wide: true,
      intrinsicHeight: CARD_PADDING * 2 + TOTALS_VALUE_LINE + BODY_LINE
    })
  }
  if (report.topModels) {
    seeds.push({
      id: 'top-models',
      title: 'Top models',
      subtitle: report.topModels.subtitle,
      wide: true,
      intrinsicHeight:
        CARD_PADDING * 2 + HEADER_HEIGHT + report.topModels.models.length * ROW_HEIGHT
    })
  }
  if (report.shareByLab) {
    seeds.push({
      id: 'share-lab',
      title: 'Share by lab',
      subtitle: 'Who made the models, share of monthly tokens',
      wide: true,
      intrinsicHeight:
        CARD_PADDING * 2 +
        HEADER_HEIGHT +
        COLS_HEIGHT +
        X_AXIS_MARGIN_TOP +
        X_AXIS_LINE +
        LEGEND_MARGIN_TOP +
        stackLegendHeight(report.shareByLab, GRID_WIDTH - CARD_PADDING * 2, measure)
    })
  }
  if (report.weeklyChampions) {
    seeds.push({
      id: 'weekly-champions',
      title: 'Weekly champions',
      subtitle: report.weeklyChampions.subtitle,
      wide: true,
      intrinsicHeight:
        CARD_PADDING * 2 +
        HEADER_HEIGHT +
        WEEKLY_PLOT_HEIGHT +
        X_AXIS_MARGIN_TOP +
        X_AXIS_LINE +
        LEGEND_MARGIN_TOP +
        newLegendHeight(weeklyChampionsLegendEntries(report.weeklyChampions), halfWidth, measure)
    })
  }
  if (report.modelHalfLives) {
    seeds.push({
      id: 'model-half-lives',
      title: 'Model half-lives',
      subtitle: report.modelHalfLives.subtitle,
      wide: true,
      intrinsicHeight:
        CARD_PADDING * 2 +
        HEADER_HEIGHT +
        newLegendHeight(modelHalfLivesLegendEntries(report.modelHalfLives), halfWidth, measure) +
        HALF_LIFE_LEGEND_MARGIN_BOTTOM +
        report.modelHalfLives.rows.length * HALF_LIFE_STEP +
        HALF_LIFE_AXIS_SPACE
    })
  }
  if (report.openWeight) {
    seeds.push({
      id: 'open-weight',
      title: 'Open-weight share',
      subtitle: 'DeepSeek, GLM and Kimi, share of monthly tokens',
      wide: false,
      intrinsicHeight:
        CARD_PADDING * 2 +
        HEADER_HEIGHT +
        COLS_HEIGHT +
        X_AXIS_MARGIN_TOP +
        X_AXIS_LINE
    })
  }
  if (report.stayingPower) {
    seeds.push({
      id: 'staying-power',
      title: 'Staying power',
      subtitle: `Weeks a model held at least 1% of tokens, of ${report.stayingPower.activeWeeks} active weeks`,
      wide: false,
      intrinsicHeight:
        CARD_PADDING * 2 + HEADER_HEIGHT + report.stayingPower.models.length * ROW_HEIGHT
    })
  }
  if (report.bill) {
    seeds.push({
      id: 'bill',
      title: 'Open-weight cost',
      subtitle: 'DeepSeek platform charges per month, USD',
      wide: false,
      intrinsicHeight:
        CARD_PADDING * 2 +
        HEADER_HEIGHT +
        COLS_HEIGHT +
        X_AXIS_MARGIN_TOP +
        X_AXIS_LINE
    })
  }
  if (report.rhythm) {
    seeds.push({
      id: 'rhythm',
      title: 'Weekly rhythm',
      subtitle: 'Days with any agent activity in that hour, local time',
      wide: true,
      intrinsicHeight:
        CARD_PADDING * 2 +
        HEADER_HEIGHT +
        7 * (RHYTHM_CELL_HEIGHT + RHYTHM_GAP) +
        X_AXIS_LINE +
        LEGEND_MARGIN_TOP +
        LEGEND_LINE
    })
  }
  if (report.tools) {
    const tableHeight =
      TABLE_HEADER_LINE +
      TABLE_HEADER_PAD_BOTTOM +
      report.tools.length * (TABLE_HEADER_LINE + TABLE_ROW_PAD * 2 + TABLE_BORDER)
    seeds.push({
      id: 'tools',
      title: 'How each tool works',
      subtitle: 'Per model call. Cursor is left out because it logs whole requests, not calls',
      wide: true,
      intrinsicHeight: CARD_PADDING * 2 + HEADER_HEIGHT + tableHeight
    })
  }
  return seeds
}

/**
 * Computes the full-page Insights export layout at 1200 CSS px. The same
 * grid auto-placement as the live page is used, so a missing optional block
 * closes its gap instead of leaving a hole.
 */
export function layoutInsightsExport(
  report: InsightsReport,
  measure: InsightsMeasure = estimateInsightsMeasure
): InsightsExportLayout {
  const gridTop = INSIGHTS_GRID_TOP
  const seeds = cardSeeds(report, measure)
  const placed: Array<CardSeed & { row: number; col: number }> = []
  let row = 0
  let col = 0
  for (const seed of seeds) {
    if (seed.wide) {
      if (col !== 0) {
        row += 1
        col = 0
      }
      placed.push({ ...seed, row, col: 0 })
      row += 1
      col = 0
    } else {
      if (col === 2) {
        row += 1
        col = 0
      }
      placed.push({ ...seed, row, col })
      col += 1
    }
  }
  const rowHeights = new Map<number, number>()
  for (const card of placed) {
    const current = rowHeights.get(card.row) ?? 0
    if (card.intrinsicHeight > current) rowHeights.set(card.row, card.intrinsicHeight)
  }
  const rowTops = new Map<number, number>()
  let cursorY = gridTop
  const maxRow = placed.length > 0 ? Math.max(...placed.map((card) => card.row)) : -1
  for (let index = 0; index <= maxRow; index++) {
    rowTops.set(index, cursorY)
    cursorY += (rowHeights.get(index) ?? 0) + GRID_GAP
  }
  const cards: InsightsCardBox[] = placed.map((card) => {
    const intrinsicHeight = card.intrinsicHeight
    const height = rowHeights.get(card.row) ?? intrinsicHeight
    const width = card.wide ? GRID_WIDTH : COLUMN_WIDTH
    const x = card.wide || card.col === 0 ? ROOT_PADDING : ROOT_PADDING + COLUMN_WIDTH + GRID_GAP
    const y = rowTops.get(card.row) ?? gridTop
    return {
      id: card.id,
      title: card.title,
      subtitle: card.subtitle,
      wide: card.wide,
      x,
      y,
      width,
      height,
      intrinsicHeight,
      contentX: x + CARD_PADDING,
      contentY: y + CARD_PADDING + HEADER_HEIGHT,
      contentWidth: width - CARD_PADDING * 2,
      row: card.row
    }
  })
  const gridHeight =
    cards.length === 0
      ? 0
      : Math.max(...cards.map((card) => card.y + card.height)) - gridTop
  const cssHeight =
    cards.length === 0
      ? ROOT_PADDING * 2 + TITLE_LINE + SUBTITLE_MARGIN_TOP + SUBTITLE_LINE
      : gridTop + gridHeight + ROOT_PADDING
  return {
    cssWidth: CSS_WIDTH,
    cssHeight,
    scale: INSIGHTS_EXPORT_SCALE,
    pixelWidth: CSS_WIDTH * INSIGHTS_EXPORT_SCALE,
    pixelHeight: Math.ceil(cssHeight) * INSIGHTS_EXPORT_SCALE,
    title: {
      text: PRODUCT_TITLE,
      x: ROOT_PADDING,
      y: ROOT_PADDING + TITLE_LINE / 2,
      size: TITLE_SIZE
    },
    subtitle: {
      text: PRODUCT_SUBTITLE,
      x: ROOT_PADDING,
      y: SUBTITLE_TOP + SUBTITLE_LINE / 2,
      size: SUBTITLE_SIZE
    },
    grid: { x: ROOT_PADDING, y: gridTop, width: GRID_WIDTH, height: gridHeight },
    cards,
    sections: cards.map((card) => card.id)
  }
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2))
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + width - r, y)
  ctx.quadraticCurveTo(x + width, y, x + width, y + r)
  ctx.lineTo(x + width, y + height - r)
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height)
  ctx.lineTo(x + r, y + height)
  ctx.quadraticCurveTo(x, y + height, x, y + height - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

function fillTopRounded(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  color: string
): void {
  if (!(width > 0) || !(height > 0)) return
  const r = Math.max(0, Math.min(radius, width / 2, height))
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.moveTo(x, y + height)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.lineTo(x + width - r, y)
  ctx.quadraticCurveTo(x + width, y, x + width, y + r)
  ctx.lineTo(x + width, y + height)
  ctx.closePath()
  ctx.fill()
}

function fillRightRounded(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  color: string
): void {
  if (!(width > 0) || !(height > 0)) return
  const r = Math.max(0, Math.min(radius, width / 2, height / 2))
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x + width - r, y)
  ctx.quadraticCurveTo(x + width, y, x + width, y + r)
  ctx.lineTo(x + width, y + height - r)
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height)
  ctx.lineTo(x, y + height)
  ctx.closePath()
  ctx.fill()
}

function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  font: string,
  color: string,
  align: CanvasTextAlign = 'left'
): void {
  if (!text) return
  ctx.font = font
  ctx.fillStyle = color
  ctx.textAlign = align
  ctx.textBaseline = 'middle'
  ctx.fillText(text, x, y)
}

export function ellipsizeText(
  text: string,
  maxWidth: number,
  size: number,
  weight: 400 | 500 | 600,
  measure: InsightsMeasure
): string {
  if (measure(text, size, weight) <= maxWidth) return text
  const chars = Array.from(text)
  let low = 0
  let high = chars.length
  let best = '…'
  while (low <= high) {
    const mid = (low + high) >> 1
    const candidate = `${chars.slice(0, mid).join('').trimEnd()}…`
    if (measure(candidate, size, weight) <= maxWidth) {
      best = candidate
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return best
}

/** Matches `fitInsightValueLabels()` in `src/panel/app.ts`. */
export function fitInsightLabelFontSize(
  text: string,
  baseSize: number,
  maxWidth: number,
  weight: 400 | 500 | 600,
  measure: InsightsMeasure
): number {
  if (!text || !(maxWidth > 0)) return baseSize
  const width = measure(text, baseSize, weight)
  if (!(width > maxWidth)) return baseSize
  return Math.max(1, Math.floor(baseSize * (maxWidth / width) * 10) / 10)
}

function columnLayout(count: number, contentWidth: number): { colWidth: number; gap: number } {
  const gap = 4
  const colWidth = count > 0 ? (contentWidth - gap * (count - 1)) / count : contentWidth
  return { colWidth, gap }
}

function drawLegend(
  ctx: CanvasRenderingContext2D,
  entries: ReadonlyArray<InsightsLegendEntry>,
  x: number,
  y: number,
  width: number,
  measure: InsightsMeasure,
  fontFamily: string,
  columnGap: number = LEGEND_COL_GAP
): void {
  const layout = layoutInsightsLegend(entries, width, measure, columnGap)
  for (const row of layout.rows) {
    const rowTop = y + row.y
    for (const item of row.items) {
      const itemX = x + item.x
      const shape = entries.find((entry) => entry.label === item.label && entry.color === item.color)?.shape
      const swatchWidth = shape === 'one-source-square' ? 10 : shape === 'one-source' ? 9 : LEGEND_DOT
      const centerY = rowTop + LEGEND_LINE / 2
      if (shape === 'dot') {
        ctx.fillStyle = item.color
        ctx.beginPath()
        ctx.arc(itemX + swatchWidth / 2, centerY, swatchWidth / 2, 0, Math.PI * 2)
        ctx.fill()
      } else if (shape === 'one-source') {
        ctx.strokeStyle = COLORS.legendText
        ctx.lineWidth = 1.4
        ctx.fillStyle = COLORS.card
        ctx.beginPath()
        ctx.arc(itemX + swatchWidth / 2, centerY, 3.6, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
        ctx.fillStyle = COLORS.legendText
        ctx.beginPath()
        ctx.arc(itemX + swatchWidth / 2, centerY, 1.1, 0, Math.PI * 2)
        ctx.fill()
      } else if (shape === 'one-source-square') {
        const squareY = centerY - 5
        ctx.fillStyle = ONE_SOURCE_COLOR
        ctx.fillRect(itemX, squareY, 10, 10)
        ctx.strokeStyle = ONE_SOURCE_BORDER
        ctx.lineWidth = 1
        ctx.strokeRect(itemX + 0.5, squareY + 0.5, 9, 9)
      } else {
        const dotY = rowTop + (LEGEND_LINE - LEGEND_DOT) / 2
        roundRectPath(ctx, itemX, dotY, LEGEND_DOT, LEGEND_DOT, 2)
        ctx.fillStyle = item.color
        ctx.fill()
      }
      drawText(
        ctx,
        item.label,
        itemX + swatchWidth + LEGEND_DOT_GAP,
        centerY,
        `400 12px ${fontFamily}`,
        COLORS.legendText
      )
    }
  }
}

function drawAxisLabels(
  ctx: CanvasRenderingContext2D,
  labels: ReadonlyArray<string>,
  x: number,
  y: number,
  contentWidth: number,
  colWidth: number,
  gap: number,
  fontFamily: string
): void {
  for (let index = 0; index < labels.length; index++) {
    const centerX = x + index * (colWidth + gap) + colWidth / 2
    drawText(
      ctx,
      labels[index] ?? '',
      centerX,
      y + X_AXIS_LINE / 2,
      `400 11px ${fontFamily}`,
      COLORS.muted,
      'center'
    )
  }
}

function drawStackCard(
  ctx: CanvasRenderingContext2D,
  card: InsightsCardBox,
  chart: MonthlyStackChart,
  fontFamily: string,
  measure: InsightsMeasure
): void {
  const { colWidth, gap } = columnLayout(chart.bars.length, card.contentWidth)
  const colsTop = card.contentY
  for (let index = 0; index < chart.bars.length; index++) {
    const bar = chart.bars[index]
    const x = card.contentX + index * (colWidth + gap)
    if (bar.segments.length === 0) continue
    const usable = COLS_HEIGHT - STACK_GAP * (bar.segments.length - 1)
    let y = colsTop
    for (let segmentIndex = 0; segmentIndex < bar.segments.length; segmentIndex++) {
      const segment = bar.segments[segmentIndex]
      const height = usable * segment.share
      if (segmentIndex === 0) {
        fillTopRounded(ctx, x, y, colWidth, height, 3, segment.color)
      } else {
        ctx.fillStyle = segment.color
        ctx.fillRect(x, y, colWidth, height)
      }
      y += height + STACK_GAP
    }
  }
  const axisY = colsTop + COLS_HEIGHT + X_AXIS_MARGIN_TOP
  drawAxisLabels(
    ctx,
    chart.labels,
    card.contentX,
    axisY,
    card.contentWidth,
    colWidth,
    gap,
    fontFamily
  )
  const legendY = axisY + X_AXIS_LINE + LEGEND_MARGIN_TOP
  drawLegend(
    ctx,
    chart.series.map((series) => ({ label: series.label, color: series.color })),
    card.contentX,
    legendY,
    card.contentWidth,
    measure,
    fontFamily
  )
}

/**
 * Marker x-centers for a single-source week. Regular single-champion weeks get
 * one center; tied champions get one marker centered on each side-by-side bar,
 * matching the panel/standalone `.ins-wc-hit > .ins-one` placement. Recorded
 * zero weeks have no champion bars and keep one marker at the column center.
 */
export function weeklyChampionMarkerCenters(
  week: WeeklyChampionsWeek,
  colX: number,
  colWidth: number
): number[] {
  if (week.champions.length > 0) {
    const subGap = week.champions.length > 1 ? 2 : 0
    const subWidth = (colWidth - subGap * (week.champions.length - 1)) / week.champions.length
    return week.champions.map(
      (_champion, index) => colX + index * (subWidth + subGap) + subWidth / 2
    )
  }
  return [colX + colWidth / 2]
}

function drawOneSourceMarker(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number
): void {
  ctx.save()
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, Math.PI * 2)
  ctx.fillStyle = COLORS.card
  ctx.fill()
  ctx.strokeStyle = COLORS.text
  ctx.lineWidth = 1.5
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(x, y, Math.max(1, radius * 0.32), 0, Math.PI * 2)
  ctx.fillStyle = COLORS.text
  ctx.fill()
  ctx.restore()
}

function drawWeeklyChampionsCard(
  ctx: CanvasRenderingContext2D,
  card: InsightsCardBox,
  data: WeeklyChampionsData,
  fontFamily: string,
  measure: InsightsMeasure
): void {
  const count = data.weeks.length
  const { colWidth, gap } = columnLayout(count, card.contentWidth)
  const chartTop = card.contentY
  const barBottom = chartTop + WEEKLY_PLOT_HEIGHT
  for (let index = 0; index < count; index++) {
    const week = data.weeks[index]
    const colX = card.contentX + index * (colWidth + gap)
    const colCenter = colX + colWidth / 2
    if (week.champions.length > 0) {
      const subGap = week.champions.length > 1 ? 2 : 0
      const subWidth =
        (colWidth - subGap * (week.champions.length - 1)) / week.champions.length
      for (let championIndex = 0; championIndex < week.champions.length; championIndex++) {
        const champion = week.champions[championIndex]
        const x = colX + championIndex * (subWidth + subGap)
        const barHeight = champion.share * WEEKLY_BAR_AREA
        const barTop = barBottom - barHeight
        if (barHeight > 0) {
          fillTopRounded(ctx, x, barTop, subWidth, barHeight, 3, champion.color)
        }
      }
      const firstChampion = week.champions[0]
      const firstBarTop = barBottom - firstChampion.share * WEEKLY_BAR_AREA
      const labelWidth = colWidth + gap - 2
      const fontSize = fitInsightLabelFontSize(
        firstChampion.shareLabel,
        11,
        labelWidth,
        400,
        measure
      )
      drawText(
        ctx,
        firstChampion.shareLabel,
        colCenter,
        firstBarTop - 2 - X_AXIS_LINE / 2,
        `400 ${fontSize}px ${fontFamily}`,
        COLORS.text,
        'center'
      )
      if (week.singleSource) {
        for (const markerX of weeklyChampionMarkerCenters(week, colX, colWidth)) {
          drawOneSourceMarker(ctx, markerX, barBottom - 9, 4)
        }
      }
    } else if (week.zero) {
      const zeroY = barBottom - 4
      roundRectPath(ctx, colCenter - 5, zeroY, 10, 2, 1)
      ctx.fillStyle = COLORS.muted
      ctx.fill()
      if (week.singleSource) {
        for (const markerX of weeklyChampionMarkerCenters(week, colX, colWidth)) {
          drawOneSourceMarker(ctx, markerX, barBottom - 9, 4)
        }
      }
    }
  }
  const axisY = chartTop + WEEKLY_PLOT_HEIGHT + X_AXIS_MARGIN_TOP
  for (let index = 0; index < count; index++) {
    const label = data.axisLabels[index] ?? ''
    if (!label) continue
    const colX = card.contentX + index * (colWidth + gap)
    drawText(
      ctx,
      label,
      colX + colWidth / 2,
      axisY + X_AXIS_LINE / 2,
      `400 11px ${fontFamily}`,
      COLORS.muted,
      'center'
    )
  }
  const legendY = axisY + X_AXIS_LINE + LEGEND_MARGIN_TOP
  drawLegend(
    ctx,
    weeklyChampionsLegendEntries(data),
    card.contentX,
    legendY,
    card.contentWidth,
    measure,
    fontFamily,
    NEW_LEGEND_COL_GAP
  )
}

function drawModelHalfLivesCard(
  ctx: CanvasRenderingContext2D,
  card: InsightsCardBox,
  data: ModelHalfLivesData,
  fontFamily: string,
  measure: InsightsMeasure
): void {
  const legendEntries = modelHalfLivesLegendEntries(data)
  const legendLayout = layoutInsightsLegend(
    legendEntries,
    card.contentWidth,
    measure,
    NEW_LEGEND_COL_GAP
  )
  drawLegend(
    ctx,
    legendEntries,
    card.contentX,
    card.contentY,
    card.contentWidth,
    measure,
    fontFamily,
    NEW_LEGEND_COL_GAP
  )
  const chartTop = card.contentY + legendLayout.height + HALF_LIFE_LEGEND_MARGIN_BOTTOM
  const chartHeight = data.rows.length * HALF_LIFE_STEP
  const chartBottom = chartTop + chartHeight
  const labelWidth = Math.max(
    HALF_LIFE_LABEL_MIN,
    Math.min(HALF_LIFE_LABEL_MAX, card.contentWidth * HALF_LIFE_LABEL_RATIO)
  )
  const plotX = card.contentX + labelWidth + HALF_LIFE_GAP
  const plotWidth = card.contentWidth - labelWidth - HALF_LIFE_GAP
  const weekCount = data.weeks.length
  const weekWidth = weekCount > 0 ? plotWidth / weekCount : plotWidth

  ctx.save()
  ctx.globalAlpha = 0.68
  ctx.fillStyle = ONE_SOURCE_COLOR
  data.weeks.forEach((week, index) => {
    if (!week.singleSource) return
    ctx.fillRect(plotX + index * weekWidth, chartTop, weekWidth, chartHeight)
  })
  ctx.restore()

  data.rows.forEach((row, rowIndex) => {
    const rowTop = chartTop + rowIndex * HALF_LIFE_STEP
    const plotTop = rowTop + (HALF_LIFE_STEP - HALF_LIFE_PLOT_HEIGHT) / 2
    const plotBottom = plotTop + HALF_LIFE_PLOT_HEIGHT
    const yAt = (value: number): number => plotBottom - value * HALF_LIFE_PLOT_HEIGHT
    const centerX = (index: number): number => plotX + (index + 0.5) * weekWidth
    let index = 0
    while (index < weekCount) {
      if (row.values[index] === null) {
        index += 1
        continue
      }
      let end = index
      while (end + 1 < weekCount && row.values[end + 1] !== null) end += 1
      const firstValue = row.values[index] ?? 0
      const lastValue = row.values[end] ?? 0
      const leftX = plotX + index * weekWidth
      const rightX = plotX + (end + 1) * weekWidth
      ctx.beginPath()
      ctx.moveTo(leftX, yAt(firstValue))
      ctx.lineTo(centerX(index), yAt(firstValue))
      for (let cursor = index + 1; cursor <= end; cursor++) {
        ctx.lineTo(centerX(cursor), yAt(row.values[cursor] ?? 0))
      }
      ctx.lineTo(rightX, yAt(lastValue))
      ctx.lineTo(rightX, plotBottom)
      ctx.lineTo(leftX, plotBottom)
      ctx.closePath()
      ctx.fillStyle = row.color
      ctx.fill()
      ctx.beginPath()
      ctx.moveTo(leftX, yAt(firstValue))
      ctx.lineTo(centerX(index), yAt(firstValue))
      for (let cursor = index + 1; cursor <= end; cursor++) {
        ctx.lineTo(centerX(cursor), yAt(row.values[cursor] ?? 0))
      }
      ctx.lineTo(rightX, yAt(lastValue))
      ctx.strokeStyle = row.color
      ctx.lineWidth = 1.2
      ctx.lineJoin = 'round'
      ctx.stroke()
      index = end + 1
    }
    row.values.forEach((value, weekIndex) => {
      if (value === null) return
      const x = centerX(weekIndex)
      if (value > 0 && value * HALF_LIFE_PLOT_HEIGHT < 1.5) {
        ctx.beginPath()
        ctx.arc(x, yAt(value), 1.5, 0, Math.PI * 2)
        ctx.fillStyle = row.color
        ctx.fill()
      } else if (value === 0) {
        roundRectPath(ctx, x - 2.5, plotBottom - 1, 5, 2, 1)
        ctx.fillStyle = row.color
        ctx.fill()
      }
    })
    const label = ellipsizeText(row.label, labelWidth, 12, 400, measure)
    drawText(
      ctx,
      label,
      card.contentX + labelWidth,
      rowTop + HALF_LIFE_STEP / 2 + 5,
      `400 12px ${fontFamily}`,
      COLORS.legendText,
      'right'
    )
  })

  const axisTop = chartBottom + HALF_LIFE_AXIS_GAP
  for (const tick of data.axisTicks) {
    const x = plotX + tick.position * plotWidth
    drawText(
      ctx,
      tick.label,
      x,
      axisTop + 8,
      `400 11px ${fontFamily}`,
      COLORS.muted,
      'center'
    )
  }
}

function drawOpenWeightCard(
  ctx: CanvasRenderingContext2D,
  card: InsightsCardBox,
  chart: OpenWeightChart,
  fontFamily: string,
  measure: InsightsMeasure
): void {
  const { colWidth, gap } = columnLayout(chart.points.length, card.contentWidth)
  const colsTop = card.contentY
  const colsBottom = colsTop + COLS_HEIGHT
  for (let index = 0; index < chart.points.length; index++) {
    const point = chart.points[index]
    const x = card.contentX + index * (colWidth + gap)
    const barHeight = point.share * 145
    const barTop = colsBottom - barHeight
    if (barHeight > 0) {
      fillTopRounded(ctx, x, barTop, colWidth, barHeight, 3, COLORS.openBar)
    }
    const fontSize = fitInsightLabelFontSize(
      point.valueLabel,
      11,
      chart.points.length > 1 ? colWidth + gap - 1.5 : colWidth,
      400,
      measure
    )
    drawText(
      ctx,
      point.valueLabel,
      x + colWidth / 2,
      barTop - 2 - X_AXIS_LINE / 2,
      `400 ${fontSize}px ${fontFamily}`,
      COLORS.legendText,
      'center'
    )
  }
  const axisY = colsBottom + X_AXIS_MARGIN_TOP
  drawAxisLabels(
    ctx,
    chart.labels,
    card.contentX,
    axisY,
    card.contentWidth,
    colWidth,
    gap,
    fontFamily
  )
}

function drawBillCard(
  ctx: CanvasRenderingContext2D,
  card: InsightsCardBox,
  bill: DeepSeekBillData,
  fontFamily: string,
  measure: InsightsMeasure
): void {
  const { colWidth, gap } = columnLayout(bill.points.length, card.contentWidth)
  const colsTop = card.contentY
  const colsBottom = colsTop + COLS_HEIGHT
  for (let index = 0; index < bill.points.length; index++) {
    const point = bill.points[index]
    const x = card.contentX + index * (colWidth + gap)
    const barHeight = point.usd === null ? 0 : (point.usd / bill.maxUsd) * 145
    const barTop = colsBottom - barHeight
    if (point.usd !== null && barHeight > 0) {
      fillTopRounded(ctx, x, barTop, colWidth, barHeight, 3, COLORS.openBar)
    }
    const fontSize = fitInsightLabelFontSize(
      point.valueLabel,
      11,
      bill.points.length > 1 ? colWidth + gap - 1.5 : colWidth,
      400,
      measure
    )
    drawText(
      ctx,
      point.valueLabel,
      x + colWidth / 2,
      barTop - 2 - X_AXIS_LINE / 2,
      `400 ${fontSize}px ${fontFamily}`,
      COLORS.legendText,
      'center'
    )
  }
  const axisY = colsBottom + X_AXIS_MARGIN_TOP
  drawAxisLabels(
    ctx,
    bill.labels,
    card.contentX,
    axisY,
    card.contentWidth,
    colWidth,
    gap,
    fontFamily
  )
}

function drawTopModelsCard(
  ctx: CanvasRenderingContext2D,
  card: InsightsCardBox,
  data: TopModelsData,
  fontFamily: string,
  measure: InsightsMeasure
): void {
  const nameWidth = 112
  const tokensWidth = 76
  const shareWidth = 38
  const gap = 8
  const barWidth =
    card.contentWidth - nameWidth - tokensWidth - shareWidth - gap * 3
  const barX = card.contentX + nameWidth + gap
  const tokensRight = card.contentX + card.contentWidth - shareWidth - gap
  const shareRight = card.contentX + card.contentWidth
  for (let index = 0; index < data.models.length; index++) {
    const entry = data.models[index]
    const rowTop = card.contentY + index * ROW_HEIGHT
    const centerY = rowTop + ROW_HEIGHT / 2
    const label = ellipsizeText(entry.label, nameWidth, 12, 400, measure)
    drawText(ctx, label, card.contentX, centerY, `400 12px ${fontFamily}`, COLORS.text)
    const width = entry.width * barWidth
    fillRightRounded(
      ctx,
      barX,
      rowTop + (ROW_HEIGHT - BAR_HEIGHT) / 2,
      width,
      BAR_HEIGHT,
      4,
      COLORS.bar
    )
    const tokensSize = fitInsightLabelFontSize(
      entry.tokensLabel,
      12,
      tokensWidth,
      400,
      measure
    )
    drawText(
      ctx,
      entry.tokensLabel,
      tokensRight,
      centerY,
      `400 ${tokensSize}px ${fontFamily}`,
      COLORS.legendText,
      'right'
    )
    const shareSize = fitInsightLabelFontSize(entry.shareLabel, 12, shareWidth, 400, measure)
    drawText(
      ctx,
      entry.shareLabel,
      shareRight,
      centerY,
      `400 ${shareSize}px ${fontFamily}`,
      COLORS.legendText,
      'right'
    )
  }
}

function drawStayingPowerCard(
  ctx: CanvasRenderingContext2D,
  card: InsightsCardBox,
  data: StayingPowerData,
  fontFamily: string,
  measure: InsightsMeasure
): void {
  const nameWidth = 112
  const weeksWidth = 34
  const gap = 8
  const barWidth = card.contentWidth - nameWidth - weeksWidth - gap * 2
  const barX = card.contentX + nameWidth + gap
  const weeksRight = card.contentX + card.contentWidth
  for (let index = 0; index < data.models.length; index++) {
    const entry = data.models[index]
    const rowTop = card.contentY + index * ROW_HEIGHT
    const centerY = rowTop + ROW_HEIGHT / 2
    const label = ellipsizeText(entry.label, nameWidth, 12, 400, measure)
    drawText(ctx, label, card.contentX, centerY, `400 12px ${fontFamily}`, COLORS.text)
    fillRightRounded(
      ctx,
      barX,
      rowTop + (ROW_HEIGHT - BAR_HEIGHT) / 2,
      entry.width * barWidth,
      BAR_HEIGHT,
      4,
      COLORS.bar
    )
    drawText(
      ctx,
      String(entry.weeks),
      weeksRight,
      centerY,
      `400 12px ${fontFamily}`,
      COLORS.legendText,
      'right'
    )
  }
}

function drawRhythmCard(
  ctx: CanvasRenderingContext2D,
  card: InsightsCardBox,
  data: WeeklyRhythmData,
  fontFamily: string,
  measure: InsightsMeasure
): void {
  const cellWidth =
    (card.contentWidth - RHYTHM_LABEL_WIDTH - 24 * RHYTHM_GAP) / 24
  const gridX = card.contentX
  const cellsX = card.contentX + RHYTHM_LABEL_WIDTH + RHYTHM_GAP
  for (let weekday = 0; weekday < 7; weekday++) {
    const rowTop = card.contentY + weekday * (RHYTHM_CELL_HEIGHT + RHYTHM_GAP)
    drawText(
      ctx,
      data.weekdays[weekday] ?? '',
      gridX,
      rowTop + RHYTHM_CELL_HEIGHT / 2,
      `400 11px ${fontFamily}`,
      COLORS.muted
    )
    for (let hour = 0; hour < 24; hour++) {
      const count = data.hours[weekday]?.[hour] ?? 0
      const scale = count > 0 ? Math.min(6, Math.ceil((count / data.maxDays) * 6)) : 0
      const color = data.ramp[scale] ?? data.ramp[0] ?? '#12151e'
      const x = cellsX + hour * (cellWidth + RHYTHM_GAP)
      roundRectPath(ctx, x, rowTop, cellWidth, RHYTHM_CELL_HEIGHT, 2)
      ctx.fillStyle = color
      ctx.fill()
    }
  }
  const hourRowY = card.contentY + 7 * (RHYTHM_CELL_HEIGHT + RHYTHM_GAP)
  for (let hour = 0; hour < 24; hour++) {
    if (hour % 6 !== 0) continue
    const x = cellsX + hour * (cellWidth + RHYTHM_GAP)
    drawText(
      ctx,
      String(hour),
      x,
      hourRowY + X_AXIS_LINE / 2,
      `400 11px ${fontFamily}`,
      COLORS.muted
    )
  }
  const legendY = hourRowY + X_AXIS_LINE + LEGEND_MARGIN_TOP
  const legendCenterY = legendY + LEGEND_LINE / 2
  const zeroWidth = measure('0', 12, 400)
  drawText(ctx, '0', card.contentX, legendCenterY, `400 12px ${fontFamily}`, COLORS.legendText)
  const swatchStart = card.contentX + zeroWidth + LEGEND_COL_GAP
  for (let index = 0; index < data.ramp.length; index++) {
    const x = swatchStart + index * 18
    roundRectPath(ctx, x, legendY + 4, 14, 8, 2)
    ctx.fillStyle = data.ramp[index]
    ctx.fill()
  }
  const daysX = swatchStart + data.ramp.length * 18 + 8
  drawText(
    ctx,
    `${data.maxDays} days`,
    daysX,
    legendCenterY,
    `400 12px ${fontFamily}`,
    COLORS.legendText
  )
}

function drawToolsCard(
  ctx: CanvasRenderingContext2D,
  card: InsightsCardBox,
  tools: NonNullable<InsightsReport['tools']>,
  fontFamily: string,
  measure: InsightsMeasure
): void {
  const headers = ['Tool', 'Calls', 'Input / call', 'Output / call', 'From cache']
  const fractions = [0.395, 0.565, 0.775, 1]
  const rightEdges = fractions.map((fraction) => card.contentX + card.contentWidth * fraction)
  const headerCenterY = card.contentY + TABLE_HEADER_LINE / 2
  for (let column = 0; column < headers.length; column++) {
    const label = headers[column]
    if (column === 0) {
      drawText(ctx, label, card.contentX, headerCenterY, `400 12px ${fontFamily}`, COLORS.muted)
    } else {
      drawText(
        ctx,
        label,
        rightEdges[column - 1],
        headerCenterY,
        `400 12px ${fontFamily}`,
        COLORS.muted,
        'right'
      )
    }
  }
  const rowsTop = card.contentY + TABLE_HEADER_LINE + TABLE_HEADER_PAD_BOTTOM
  const rowHeight = TABLE_HEADER_LINE + TABLE_ROW_PAD * 2 + TABLE_BORDER
  for (let rowIndex = 0; rowIndex < tools.length; rowIndex++) {
    const tool = tools[rowIndex]
    const rowTop = rowsTop + rowIndex * rowHeight
    ctx.fillStyle = COLORS.border
    ctx.fillRect(card.contentX, rowTop + 0.5, card.contentWidth, 1)
    const centerY = rowTop + 1 + TABLE_ROW_PAD + TABLE_HEADER_LINE / 2
    const values = [
      tool.agent,
      tool.calls.toLocaleString('en-US'),
      `${Math.round(tool.input / tool.calls / 1e3)}K`,
      Math.round(tool.output / tool.calls).toLocaleString('en-US'),
      `${((tool.cached / tool.input) * 100).toFixed(1)}%`
    ]
    const firstMax = card.contentWidth * fractions[0] - 8
    const agent = ellipsizeText(values[0], firstMax, 12, 400, measure)
    drawText(ctx, agent, card.contentX, centerY, `400 12px ${fontFamily}`, COLORS.text)
    for (let column = 1; column < values.length; column++) {
      drawText(
        ctx,
        values[column],
        rightEdges[column - 1],
        centerY,
        `400 12px ${fontFamily}`,
        COLORS.text,
        'right'
      )
    }
  }
}

function drawCardHeader(
  ctx: CanvasRenderingContext2D,
  card: InsightsCardBox,
  fontFamily: string
): void {
  if (card.title) {
    drawText(
      ctx,
      card.title,
      card.contentX,
      card.y + CARD_PADDING + H2_LINE / 2,
      `600 ${H2_SIZE}px ${fontFamily}`,
      COLORS.text
    )
  }
  if (card.subtitle) {
    drawText(
      ctx,
      card.subtitle,
      card.contentX,
      card.y + CARD_PADDING + H2_LINE + SUB_MARGIN_TOP + SUB_LINE / 2,
      `400 ${SUB_SIZE}px ${fontFamily}`,
      COLORS.muted
    )
  }
}

function drawTotalsCard(
  ctx: CanvasRenderingContext2D,
  card: InsightsCardBox,
  report: InsightsReport,
  fontFamily: string
): void {
  const items = insightsTotalItems(report)
  if (items.length === 0) return
  const cols = items.length === 2 ? 2 : items.length === 3 ? 3 : 4
  const gap = 12
  const colWidth = (card.contentWidth - gap * (cols - 1)) / cols
  const valueCenterY = card.y + CARD_PADDING + TOTALS_VALUE_LINE / 2
  const labelCenterY = card.y + CARD_PADDING + TOTALS_VALUE_LINE + BODY_LINE / 2
  for (let index = 0; index < items.length; index++) {
    const x = card.contentX + index * (colWidth + gap)
    drawText(
      ctx,
      items[index].value,
      x,
      valueCenterY,
      `600 ${TOTALS_VALUE_SIZE}px ${fontFamily}`,
      COLORS.text
    )
    drawText(
      ctx,
      items[index].label,
      x,
      labelCenterY,
      `400 12px ${fontFamily}`,
      COLORS.muted
    )
  }
}

export interface InsightsDrawOptions {
  fontFamily?: string
  measure?: InsightsMeasure
}

/**
 * Draws the complete Insights long image onto `canvas` at the layout's pixel
 * size. The caller checks `validateExportDimensions` first.
 */
export function drawInsightsExport(
  canvas: HTMLCanvasElement,
  report: InsightsReport,
  layout: InsightsExportLayout,
  options: InsightsDrawOptions = {}
): void {
  const fontFamily = options.fontFamily ?? 'system-ui'
  const measure = options.measure ?? createCanvasInsightsMeasure(fontFamily)
  canvas.width = layout.pixelWidth
  canvas.height = layout.pixelHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D is not available in this browser.')
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.fillStyle = COLORS.background
  ctx.fillRect(0, 0, layout.pixelWidth, layout.pixelHeight)
  ctx.setTransform(layout.scale, 0, 0, layout.scale, 0, 0)

  drawText(
    ctx,
    layout.title.text,
    layout.title.x,
    layout.title.y,
    `600 ${layout.title.size}px ${fontFamily}`,
    COLORS.text
  )
  drawText(
    ctx,
    layout.subtitle.text,
    layout.subtitle.x,
    layout.subtitle.y,
    `400 ${layout.subtitle.size}px ${fontFamily}`,
    COLORS.muted
  )

  for (const card of layout.cards) {
    roundRectPath(ctx, card.x, card.y, card.width, card.height, CARD_RADIUS)
    ctx.fillStyle = COLORS.card
    ctx.fill()
    drawCardHeader(ctx, card, fontFamily)
    switch (card.id) {
      case 'totals':
        drawTotalsCard(ctx, card, report, fontFamily)
        break
      case 'top-models':
        if (report.topModels) drawTopModelsCard(ctx, card, report.topModels, fontFamily, measure)
        break
      case 'share-lab':
        if (report.shareByLab) drawStackCard(ctx, card, report.shareByLab, fontFamily, measure)
        break
      case 'weekly-champions':
        if (report.weeklyChampions) {
          drawWeeklyChampionsCard(ctx, card, report.weeklyChampions, fontFamily, measure)
        }
        break
      case 'model-half-lives':
        if (report.modelHalfLives) {
          drawModelHalfLivesCard(ctx, card, report.modelHalfLives, fontFamily, measure)
        }
        break
      case 'open-weight':
        if (report.openWeight) drawOpenWeightCard(ctx, card, report.openWeight, fontFamily, measure)
        break
      case 'staying-power':
        if (report.stayingPower) {
          drawStayingPowerCard(ctx, card, report.stayingPower, fontFamily, measure)
        }
        break
      case 'bill':
        if (report.bill) drawBillCard(ctx, card, report.bill, fontFamily, measure)
        break
      case 'rhythm':
        if (report.rhythm) drawRhythmCard(ctx, card, report.rhythm, fontFamily, measure)
        break
      case 'tools':
        if (report.tools) drawToolsCard(ctx, card, report.tools, fontFamily, measure)
        break
    }
  }
  ctx.restore()
}
