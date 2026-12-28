/**
 * Empty periods are marked with a dotted line at the chart center, never with a
 * filled band or a 0% observation.
 */

import type { BandGeometry } from '../data/geometry'

export function drawEmptyBuckets(
  ctx: CanvasRenderingContext2D,
  geometry: BandGeometry,
  buckets: ReadonlyArray<{ totalTokens: number }>,
  dpr: number
): void {
  const width = geometry.width
  const bucketCount = buckets.length
  if (width <= 0 || bucketCount === 0 || geometry.bucketCount !== bucketCount) return
  ctx.save()
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = 1
  ctx.fillStyle = '#8a8e9a'
  for (let index = 0; index < bucketCount; index++) {
    if (buckets[index].totalTokens > 0) continue
    const start = (index / bucketCount) * width
    const end = ((index + 1) / bucketCount) * width
    for (let px = start; px < end; px += 7 * dpr) {
      const sampleX = Math.min(width - 1, px | 0)
      ctx.fillRect(px, geometry.centerline[sampleX], 1.6 * dpr, 1.6 * dpr)
    }
  }
  ctx.restore()
}
