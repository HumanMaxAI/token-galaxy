/**
 * Tooltip content, placement, hit testing, keyboard navigation and overlay
 * highlight. Content and placement are pure functions so they can be tested
 * in Node; the overlay draws on the separate Canvas 2D highlight layer.
 */

import type { GroupBy } from '../data/aggregate'
import type { BandGeometry } from '../data/geometry'
import { formatTokens } from './format'

export interface TooltipContent {
  title: string
  lines: string[]
}

export interface TooltipInput {
  bucketName: string
  recorded: boolean
  bucketTotal: number
  seriesName?: string
  agentName?: string
  groupBy: GroupBy
  tokens?: number
}

export function tooltipContent(input: TooltipInput): TooltipContent {
  if (!input.recorded) {
    return { title: input.bucketName, lines: ['No records'] }
  }
  const lines: string[] = []
  if (input.groupBy === 'model' && input.agentName) lines.push(input.agentName)
  lines.push(input.bucketName)
  const tokens = input.tokens ?? 0
  const share = input.bucketTotal > 0 ? (tokens / input.bucketTotal) * 100 : 0
  lines.push(`${formatTokens(tokens)} tokens · ${share.toFixed(1)}%`)
  return { title: input.seriesName ?? '', lines }
}

export function placeTooltip(input: {
  pointerX: number
  pointerY: number
  tipWidth: number
  tipHeight: number
  stageWidth: number
  stageHeight: number
}): { left: number; top: number } {
  const left =
    input.pointerX + 16 + input.tipWidth > input.stageWidth - 6
      ? Math.max(6, input.pointerX - 16 - input.tipWidth)
      : input.pointerX + 16
  const top = Math.max(
    4,
    Math.min(input.stageHeight - input.tipHeight - 6, input.pointerY - input.tipHeight / 2)
  )
  return { left, top }
}

export function findSeriesAtPoint(
  geometry: BandGeometry,
  seriesTokens: ReadonlyArray<ReadonlyArray<number>>,
  bucketIndex: number,
  deviceX: number,
  deviceY: number
): number | null {
  for (let seriesIndex = 0; seriesIndex < geometry.seriesCount; seriesIndex++) {
    if (
      deviceY <= geometry.lower[seriesIndex][deviceX] &&
      deviceY > geometry.upper[seriesIndex][deviceX] &&
      (seriesTokens[seriesIndex]?.[bucketIndex] ?? 0) > 0
    ) {
      return seriesIndex
    }
  }
  return null
}

export interface KeyboardCursor {
  bucket: number
  series: number
}

/**
 * Arrow-key navigation matching the prototype: left/right changes the period,
 * up/down cycles the series that has a positive value in that period.
 */
export function keyboardSelection(
  current: KeyboardCursor | null,
  key: string,
  bucketCount: number,
  seriesTokens: ReadonlyArray<ReadonlyArray<number>>
): KeyboardCursor | null {
  const delta: readonly [number, number] | undefined =
    key === 'ArrowLeft'
      ? [-1, 0]
      : key === 'ArrowRight'
        ? [1, 0]
        : key === 'ArrowUp'
          ? [0, 1]
          : key === 'ArrowDown'
            ? [0, -1]
            : undefined
  if (!delta || bucketCount <= 0) return null
  const start: KeyboardCursor = current ?? {
    bucket: delta[0] < 0 ? bucketCount : -1,
    series: 0
  }
  const bucket = Math.max(0, Math.min(bucketCount - 1, start.bucket + delta[0]))
  let series = start.series
  const available = seriesTokens
    .map((tokens, index) => (tokens[bucket] > 0 ? index : -1))
    .filter((index) => index >= 0)
  if (available.length > 0) {
    if (delta[1] !== 0) {
      const position = available.indexOf(series)
      series = available[(position + delta[1] + available.length) % available.length]
    } else if (!available.includes(series)) {
      series = available.reduce((best, candidate) =>
        (seriesTokens[candidate][bucket] ?? 0) > (seriesTokens[best][bucket] ?? 0)
          ? candidate
          : best
      )
    }
  }
  return { bucket, series }
}

export function drawTooltipOverlay(
  ctx: CanvasRenderingContext2D,
  geometry: BandGeometry,
  seriesIndex: number,
  bucketIndex: number,
  dpr: number
): void {
  if (
    seriesIndex < 0 ||
    seriesIndex >= geometry.seriesCount ||
    geometry.bucketCount <= 0 ||
    geometry.width <= 0
  ) {
    return
  }
  const x = bucketCenterPixel(geometry, bucketIndex)
  const lower = geometry.lower[seriesIndex][x]
  const upper = geometry.upper[seriesIndex][x]
  ctx.save()
  ctx.strokeStyle = '#ffffffb0'
  ctx.lineWidth = dpr
  ctx.beginPath()
  ctx.moveTo(x, lower)
  ctx.lineTo(x, upper)
  ctx.stroke()
  ctx.fillStyle = '#fff'
  for (const y of [lower, upper]) {
    ctx.beginPath()
    ctx.arc(x, y, 2.4 * dpr, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

/** Device-pixel x coordinate of a bucket midpoint's highlight, as in the prototype. */
export function bucketCenterPixel(geometry: BandGeometry, bucketIndex: number): number {
  if (geometry.width <= 0 || geometry.bucketCount <= 0) return 0
  return Math.min(
    geometry.width - 1,
    (
      ((bucketIndex + 0.5) / geometry.bucketCount) * geometry.width |
      0
    )
  )
}
