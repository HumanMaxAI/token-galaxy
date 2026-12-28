/**
 * Classic streamgraph renderer: solid bands on the same geometry used by the
 * Galaxy renderer. Thickness comes only from the geometry's true values.
 */

import type { BandGeometry } from '../data/geometry'
import { classicRgb, type Rgb } from './colors'

export interface ClassicChartOptions {
  colors: ReadonlyArray<Rgb>
  /** 1 for normal opacity, 0.13 for a band dimmed by legend isolation. */
  dims: ReadonlyArray<number>
  dpr: number
}

export function drawClassicChart(
  ctx: CanvasRenderingContext2D,
  geometry: BandGeometry,
  options: ClassicChartOptions
): void {
  const width = geometry.width
  const height = geometry.height
  const bucketCount = geometry.bucketCount
  const dpr = options.dpr
  ctx.save()
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = 1
  ctx.fillStyle = '#05060a'
  ctx.fillRect(0, 0, width, height)

  for (let seriesIndex = 0; seriesIndex < geometry.seriesCount; seriesIndex++) {
    const color = options.colors[seriesIndex]
    if (!color) continue
    ctx.fillStyle = classicRgb(color)
    ctx.globalAlpha = options.dims[seriesIndex] ?? 1
    for (const run of geometry.runs) {
      const startX = Math.ceil((run.start / bucketCount) * width)
      const endX = Math.min(width - 1, Math.floor(((run.end + 1) / bucketCount) * width))
      if (endX < startX) continue
      ctx.beginPath()
      for (let x = startX; x <= endX; x++) ctx.lineTo(x, geometry.lower[seriesIndex][x])
      for (let x = endX; x >= startX; x--) ctx.lineTo(x, geometry.upper[seriesIndex][x])
      ctx.fill()
      ctx.strokeStyle = '#05060a'
      ctx.lineWidth = dpr * 0.8
      ctx.stroke()
    }
  }
  ctx.restore()
}
