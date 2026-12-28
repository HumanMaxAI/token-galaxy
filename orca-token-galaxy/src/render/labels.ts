/**
 * HTML label layout for band names and monthly date ticks. Pure functions:
 * the panel builds the actual text nodes with textContent.
 */

import type { AggregateResult, Granularity, GroupBy } from '../data/aggregate'
import type { BandGeometry } from '../data/geometry'
import { DAY_MS, MONTH_NAMES, displaySeriesName, utcDateMs } from './format'

export interface BandLabel {
  seriesIndex: number
  text: string
  /** CSS pixels relative to the stage. */
  left: number
  top: number
  dimmed: boolean
  /** Rotation in radians; positive turns clockwise (downward to the right). */
  angle: number
  /** Font size in CSS pixels. */
  size: number
}

export interface AxisLabel {
  text: string
  /** CSS pixels relative to the stage. */
  left: number
}

interface AxisTick {
  year: number
  month: number
  px: number
}

const AXIS_FONT_SIZE = 12
const AXIS_LABEL_GAP = 6
const AXIS_EDGE_PADDING = 1
const AXIS_MIN_SPACING = 38

const LABEL_SIZES: readonly number[] = [13, 11.5, 10]
const MAX_LABEL_ANGLE = 0.62
const NARROW_STAGE_WIDTH = 480
const MAX_LABELS_NARROW = 8
const MAX_LABELS_WIDE = 14
const X_STEP = 4
const EDGE_MARGIN = 4
const CHAR_WIDTH_FACTOR = 0.56
const TEXT_PADDING = 6
const DISC_RADIUS_FACTOR = 0.62
const MIN_ROOM_FACTOR = 1
const BAND_INSET = 0.15
const ANGLE_PENALTY = 12
const LINE_HEIGHT_FACTOR = 1.4
const BOX_MARGIN = 0.5

/** Measures the rendered width of label text at a font size in CSS pixels. */
export type LabelWidthMeasure = (text: string, size: number) => number

function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  )
}

function isEmojiCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1f000 && cp <= 0x1faff) ||
    (cp >= 0x2600 && cp <= 0x27bf) ||
    (cp >= 0x1f1e6 && cp <= 0x1f1ff)
  )
}

/**
 * Conservative fallback width for environments without DOM/canvas measurement.
 * Wide glyphs (CJK, fullwidth, emoji, W/M, uppercase) are accounted for.
 */
export function estimateBandLabelWidth(name: string, size: number): number {
  let em = 0
  for (const ch of name) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f)) continue
    if (cp < 0x80) {
      if (ch === 'W' || ch === 'M') em += 1
      else if (cp >= 65 && cp <= 90) em += 0.78
      else em += CHAR_WIDTH_FACTOR
    } else if (isEmojiCodePoint(cp)) {
      em += 1.4
    } else if (isWideCodePoint(cp)) {
      em += 1.1
    } else {
      em += 1
    }
  }
  return em * size
}

interface LabelDisc {
  x: number
  y: number
  radius: number
}

interface LabelBox {
  left: number
  top: number
  right: number
  bottom: number
}

interface LabelCandidate {
  left: number
  top: number
  angle: number
  score: number
  discs: LabelDisc[]
  box: LabelBox
}

function bandRangeAt(
  upper: Float64Array,
  lower: Float64Array,
  width: number,
  dpr: number,
  cssX: number
): [number, number] {
  const x = Math.max(0, Math.min(width - 1, Math.floor(cssX * dpr)))
  const top = upper[x] / dpr
  const bottom = lower[x] / dpr
  return top <= bottom ? [top, bottom] : [bottom, top]
}

function discsOverlap(discs: readonly LabelDisc[], occupied: readonly LabelDisc[]): boolean {
  return discs.some((disc) =>
    occupied.some(
      (other) =>
        Math.hypot(other.x - disc.x, other.y - disc.y) <
        other.radius + disc.radius + 1
    )
  )
}

function boxForLabel(
  centerX: number,
  centerY: number,
  textWidth: number,
  size: number,
  cos: number,
  sin: number
): LabelBox {
  const halfWidth = textWidth / 2
  const halfHeight = (size * LINE_HEIGHT_FACTOR) / 2
  const extentX = halfWidth * Math.abs(cos) + halfHeight * Math.abs(sin)
  const extentY = halfWidth * Math.abs(sin) + halfHeight * Math.abs(cos)
  return {
    left: centerX - extentX,
    top: centerY - extentY,
    right: centerX + extentX,
    bottom: centerY + extentY
  }
}

function boxesOverlap(box: LabelBox, occupied: readonly LabelBox[]): boolean {
  return occupied.some(
    (other) =>
      box.left < other.right + BOX_MARGIN &&
      box.right + BOX_MARGIN > other.left &&
      box.top < other.bottom + BOX_MARGIN &&
      box.bottom + BOX_MARGIN > other.top
  )
}

function labelTextWidth(
  name: string,
  size: number,
  measureText: LabelWidthMeasure | undefined
): number {
  const measured = measureText ? measureText(name, size) : Number.NaN
  const width =
    Number.isFinite(measured) && measured > 0
      ? measured
      : estimateBandLabelWidth(name, size)
  return width + TEXT_PADDING
}

function glyphInsideBand(
  centerX: number,
  centerY: number,
  textWidth: number,
  size: number,
  cos: number,
  sin: number,
  sample: (cssX: number) => [number, number]
): boolean {
  const halfWidth = textWidth / 2
  const halfHeight = size / 2
  for (let uIndex = 0; uIndex <= 4; uIndex++) {
    const u = (uIndex / 2 - 1) * halfWidth
    for (const v of [-halfHeight, halfHeight]) {
      const dx = u * cos - v * sin
      const dy = u * sin + v * cos
      const [bandTop, bandBottom] = sample(centerX + dx)
      const y = centerY + dy
      if (y < bandTop + BAND_INSET || y > bandBottom - BAND_INSET) return false
    }
  }
  return true
}

function findLabelCandidate(
  name: string,
  size: number,
  stageWidth: number,
  stageHeight: number,
  dpr: number,
  upper: Float64Array,
  lower: Float64Array,
  geometryWidth: number,
  occupied: readonly LabelDisc[],
  occupiedBoxes: readonly LabelBox[],
  measureText: LabelWidthMeasure | undefined
): LabelCandidate | null {
  const textWidth = labelTextWidth(name, size, measureText)
  const halfSpan = textWidth / 2
  const startX = halfSpan + EDGE_MARGIN
  const endX = stageWidth - halfSpan - EDGE_MARGIN
  if (!(endX > startX)) return null
  let best: LabelCandidate | null = null
  const sample = (cssX: number): [number, number] =>
    bandRangeAt(upper, lower, geometryWidth, dpr, cssX)

  for (let px = startX; px < endX; px += X_STEP) {
    const [centerTop, centerBottom] = sample(px)
    if (centerBottom - centerTop < size) continue

    const [leftTop, leftBottom] = sample(px - textWidth * 0.4)
    const [rightTop, rightBottom] = sample(px + textWidth * 0.4)
    const slope =
      ((rightTop + rightBottom - (leftTop + leftBottom)) / 2) / (textWidth * 0.8)
    const angle = Math.atan(slope)
    if (Math.abs(angle) > MAX_LABEL_ANGLE) continue

    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    let lowestCenter = -Infinity
    let highestCenter = Infinity
    const sampleSpan = halfSpan * Math.abs(cos) + (size / 2) * Math.abs(sin)
    for (let step = -4; step <= 4; step++) {
      const dx = (step / 4) * sampleSpan
      const [top, bottom] = sample(px + dx)
      lowestCenter = Math.max(lowestCenter, top - dx * slope)
      highestCenter = Math.min(highestCenter, bottom - dx * slope)
    }
    const room = (highestCenter - lowestCenter) * cos
    if (room < size * MIN_ROOM_FACTOR) continue

    const top = (lowestCenter + highestCenter) / 2
    if (!glyphInsideBand(px, top, textWidth, size, cos, sin, sample)) continue
    const count = Math.ceil(textWidth / size)
    const discs: LabelDisc[] = []
    for (let index = 0; index <= count; index++) {
      const offset = (index / count - 0.5) * textWidth
      discs.push({
        x: px + offset * cos,
        y: top + offset * sin,
        radius: size * DISC_RADIUS_FACTOR
      })
    }
    if (discsOverlap(discs, occupied)) continue
    const box = boxForLabel(px, top, textWidth, size, cos, sin)
    if (box.left < 0 || box.right > stageWidth) continue
    if (stageHeight > 0 && (box.top < 0 || box.bottom > stageHeight)) continue
    if (boxesOverlap(box, occupiedBoxes)) continue
    const score = room - Math.abs(angle) * ANGLE_PENALTY
    if (!best || score > best.score) {
      best = { left: px, top, angle, score, discs, box }
    }
  }
  return best
}

export function placeBandLabels(
  aggregate: AggregateResult,
  geometry: BandGeometry,
  stageWidth: number,
  dpr: number,
  isolatedKey: string | null,
  groupBy: GroupBy,
  measureText?: LabelWidthMeasure
): BandLabel[] {
  const width = geometry.width
  if (width <= 0 || stageWidth <= 0 || dpr <= 0 || aggregate.series.length === 0) return []
  const labels: BandLabel[] = []
  const occupied: LabelDisc[] = []
  const occupiedBoxes: LabelBox[] = []
  const order = aggregate.series
    .map((_, index) => index)
    .sort(
      (left, right) =>
        aggregate.series[right].totalTokens - aggregate.series[left].totalTokens
    )
  const maxLabels = stageWidth < NARROW_STAGE_WIDTH ? MAX_LABELS_NARROW : MAX_LABELS_WIDE

  for (const seriesIndex of order) {
    if (labels.length >= maxLabels) break
    const series = aggregate.series[seriesIndex]
    const upper = geometry.upper[seriesIndex]
    const lower = geometry.lower[seriesIndex]
    if (!upper || !lower) continue
    const name = displaySeriesName(groupBy, series.key)
    for (const size of LABEL_SIZES) {
      const candidate = findLabelCandidate(
        name,
        size,
        stageWidth,
        geometry.height / dpr,
        dpr,
        upper,
        lower,
        width,
        occupied,
        occupiedBoxes,
        measureText
      )
      if (!candidate) continue
      occupied.push(...candidate.discs)
      occupiedBoxes.push(candidate.box)
      labels.push({
        seriesIndex,
        text: name,
        left: candidate.left,
        top: candidate.top,
        dimmed: isolatedKey !== null && isolatedKey !== series.key,
        angle: candidate.angle,
        size
      })
      break
    }
  }
  return labels
}

export function placeAxisLabels(
  aggregate: AggregateResult,
  stageWidth: number,
  granularity: Granularity,
  spansYears?: boolean,
  measureText?: LabelWidthMeasure
): AxisLabel[] {
  const buckets = aggregate.buckets
  const count = buckets.length
  if (count === 0 || stageWidth <= 0) return []
  const multiYear =
    spansYears ??
    (aggregate.minDate && aggregate.maxDate
      ? aggregate.minDate.slice(0, 4) !== aggregate.maxDate.slice(0, 4)
      : buckets[0].start.slice(0, 4) !== buckets[count - 1].end.slice(0, 4))
  return multiYear
    ? placeMultiYearAxisLabels(aggregate, stageWidth, granularity, measureText)
    : placeSingleYearAxisLabels(aggregate, stageWidth, granularity)
}

function collectAxisTicks(
  aggregate: AggregateResult,
  stageWidth: number,
  granularity: Granularity
): AxisTick[] {
  const buckets = aggregate.buckets
  const count = buckets.length
  const firstDay = new Date(utcDateMs(buckets[0].start))
  const endExclusive = utcDateMs(buckets[count - 1].end) + DAY_MS
  let tick = Date.UTC(
    firstDay.getUTCFullYear(),
    firstDay.getUTCMonth() +
      (granularity === 'month' || firstDay.getUTCDate() === 1 ? 0 : 1),
    1
  )
  const ticks: AxisTick[] = []
  while (tick < endExclusive) {
    const date = new Date(tick)
    const next = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
    const bucketIndex = buckets.findIndex(
      (bucket) =>
        tick >= utcDateMs(bucket.start) && tick < utcDateMs(bucket.end) + DAY_MS
    )
    if (bucketIndex >= 0) {
      const bucketStart = utcDateMs(buckets[bucketIndex].start)
      const bucketEndExclusive = utcDateMs(buckets[bucketIndex].end) + DAY_MS
      const fraction =
        granularity === 'month'
          ? bucketIndex + 0.5
          : bucketIndex + (tick - bucketStart) / (bucketEndExclusive - bucketStart)
      const px = (fraction / count) * stageWidth
      ticks.push({ year: date.getUTCFullYear(), month: date.getUTCMonth(), px })
    }
    tick = next
  }
  return ticks
}

function placeSingleYearAxisLabels(
  aggregate: AggregateResult,
  stageWidth: number,
  granularity: Granularity
): AxisLabel[] {
  const labels: AxisLabel[] = []
  let last = -99
  for (const tick of collectAxisTicks(aggregate, stageWidth, granularity)) {
    if (tick.px - last > 38 && tick.px > 14 && tick.px < stageWidth - 14) {
      labels.push({ text: MONTH_NAMES[tick.month], left: tick.px })
      last = tick.px
    }
  }
  return labels
}

interface PlacedAxisLabel extends AxisLabel {
  width: number
}

function placeAxisTick(
  tick: AxisTick,
  text: string,
  stageWidth: number,
  placed: readonly PlacedAxisLabel[],
  measureText?: LabelWidthMeasure
): PlacedAxisLabel | null {
  const measured = measureText?.(text, AXIS_FONT_SIZE)
  const width =
    typeof measured === 'number' && Number.isFinite(measured) && measured > 0
      ? measured + 1
      : estimateBandLabelWidth(text, AXIS_FONT_SIZE)
  if (!(width > 0) || width > stageWidth) return null
  const half = width / 2
  const minLeft = half + AXIS_EDGE_PADDING
  const maxLeft = stageWidth - half - AXIS_EDGE_PADDING
  let left: number
  if (minLeft <= maxLeft) {
    left = Math.max(minLeft, Math.min(maxLeft, tick.px))
  } else {
    left = Math.max(half, Math.min(stageWidth - half, tick.px))
  }
  const boxLeft = left - half
  const boxRight = left + half
  if (boxLeft < 0 || boxRight > stageWidth) return null
  for (const other of placed) {
    if (Math.abs(left - other.left) <= AXIS_MIN_SPACING) return null
    const otherHalf = other.width / 2
    const otherLeft = other.left - otherHalf
    const otherRight = other.left + otherHalf
    if (
      boxLeft < otherRight + AXIS_LABEL_GAP &&
      boxRight + AXIS_LABEL_GAP > otherLeft
    ) {
      return null
    }
  }
  return { text, left, width }
}

function placeMultiYearAxisLabels(
  aggregate: AggregateResult,
  stageWidth: number,
  granularity: Granularity,
  measureText?: LabelWidthMeasure
): AxisLabel[] {
  const ticks = collectAxisTicks(aggregate, stageWidth, granularity)
  const placed: PlacedAxisLabel[] = []
  const firstIndexByYear = new Map<number, number>()
  for (let index = 0; index < ticks.length; index++) {
    const year = ticks[index].year
    if (!firstIndexByYear.has(year)) firstIndexByYear.set(year, index)
  }

  // Place one year-label tick per calendar year first, so crowded ordinary
  // months never push out the year markers.
  const anchorByYear = new Map<number, number>()
  for (const [year, start] of firstIndexByYear) {
    for (let index = start; index < ticks.length && ticks[index].year === year; index++) {
      const tick = ticks[index]
      const candidate = placeAxisTick(
        tick,
        `${MONTH_NAMES[tick.month]} ${year}`,
        stageWidth,
        placed,
        measureText
      )
      if (candidate) {
        placed.push(candidate)
        anchorByYear.set(year, index)
        break
      }
    }
  }

  // Fill remaining space with ordinary month ticks, never before the year's
  // first displayed tick and never overlapping a year label.
  for (let index = 0; index < ticks.length; index++) {
    const tick = ticks[index]
    const anchor = anchorByYear.get(tick.year)
    if (anchor === undefined || index <= anchor) continue
    const candidate = placeAxisTick(
      tick,
      MONTH_NAMES[tick.month],
      stageWidth,
      placed,
      measureText
    )
    if (candidate) placed.push(candidate)
  }

  return placed
    .sort((left, right) => left.left - right.left)
    .map(({ text, left }) => ({ text, left }))
}
