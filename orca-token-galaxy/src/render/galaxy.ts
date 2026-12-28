/**
 * Galaxy streamgraph renderer.
 *
 * Canvas 2D only, no WebGL and no continuous animation. Particle streamlines
 * are clipped to each series band from the shared geometry; the fixed random
 * seed makes every redraw reproducible. Band thickness and brightness come
 * only from the true geometry, never from extra data encoding.
 */

import type { BandGeometry } from '../data/geometry'
import type { Rgb } from './colors'

export interface GalaxyChartOptions {
  colors: ReadonlyArray<Rgb>
  /** 1 for normal opacity, 0.13 for a band dimmed by legend isolation. */
  dims: ReadonlyArray<number>
  dpr: number
}

function seededRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 16807) % 2147483647
    return state / 2147483647
  }
}

export function drawGalaxyChart(
  ctx: CanvasRenderingContext2D,
  geometry: BandGeometry,
  options: GalaxyChartOptions
): void {
  const width = geometry.width
  const height = geometry.height
  const dpr = options.dpr
  const seriesCount = geometry.seriesCount
  if (width <= 0 || height <= 0 || geometry.bucketCount <= 0) return

  const buffer = new Float32Array(width * height * 3)
  const random = seededRandom(20261227)
  const gaussian = () =>
    Math.sqrt(-2 * Math.log(random() + 1e-9)) * Math.cos(6.2832 * random())
  const hotColor: [number, number, number] = [1, 0.95, 0.88]

  const put = (px: number, py: number, color: Rgb, alpha: number, hot: number): void => {
    px |= 0
    py |= 0
    if (px < 0 || py < 0 || px >= width || py >= height) return
    const offset = (py * width + px) * 3
    for (let channel = 0; channel < 3; channel++) {
      buffer[offset + channel] +=
        (color[channel] + (hotColor[channel] - color[channel]) * hot) * alpha
    }
  }

  for (let seriesIndex = 0; seriesIndex < seriesCount; seriesIndex++) {
    const color = options.colors[seriesIndex]
    if (!color) continue
    const dim = options.dims[seriesIndex] ?? 1
    let maxThickness = 0
    const thickness = geometry.thickness[seriesIndex]
    for (let i = 0; i < width; i++) {
      if (thickness[i] > maxThickness) maxThickness = thickness[i]
    }
    const maxCssThickness = maxThickness / dpr
    const streamCount = Math.max(3, Math.min(46, (maxCssThickness / 4.5) | 0))
    const streams: Array<{ u: number; b: number; w: number; s: number; p: number; c: number }> =
      []
    let weightSum = 0
    for (let i = 0; i < streamCount; i++) {
      const z = random()
      const stream = {
        u: (i + random()) / streamCount,
        b: 0.25 + Math.pow(z, 5) * 1.9,
        w: 0.5 + z,
        s: 0.35 + random() * 1.5,
        p: random() * 40,
        c: 0
      }
      weightSum += stream.w
      stream.c = weightSum
      streams.push(stream)
    }

    for (let x = 0; x < width; x++) {
      const bandHeight = thickness[x]
      if (bandHeight < 0.15) continue
      const t = x / width
      const y0 = geometry.upper[seriesIndex][x]
      const y1 = geometry.lower[seriesIndex][x]
      for (let y = Math.floor(y0); y <= y1; y++) {
        const coverage = Math.min(1, Math.min(y + 1, y1) - Math.max(y, y0))
        if (coverage <= 0 || y < 0 || y >= height) continue
        const u = (y - y0) / bandHeight
        const shimmer =
          0.5 +
          0.5 *
            Math.sin(
              u * maxCssThickness * 0.16 +
                t * 16 +
                Math.sin(t * 23 + seriesIndex) * 1.6 +
                seriesIndex * 2
            )
        const offset = (y * width + x) * 3
        const alpha = (0.085 + 0.15 * shimmer * shimmer) * dim * coverage
        buffer[offset] += color[0] * alpha
        buffer[offset + 1] += color[1] * alpha
        buffer[offset + 2] += color[2] * alpha
      }

      let particleCount = bandHeight * 0.62
      particleCount = (particleCount | 0) + (random() < particleCount % 1 ? 1 : 0)
      for (let q = 0; q < particleCount; q++) {
        if (random() < 0.36) {
          const l = random()
          put(x, y0 + random() * bandHeight, color, (0.12 + 0.75 * l * l * l) * dim, random() * 0.3)
        } else {
          const r = random() * weightSum
          let streamIndex = 0
          while (streamIndex < streamCount - 1 && streams[streamIndex].c < r) streamIndex++
          const stream = streams[streamIndex]
          let u =
            stream.u +
            0.05 * Math.sin(t * 19 + stream.p) +
            0.022 * Math.sin(t * 43 + stream.p * 2) +
            (gaussian() * stream.s * dpr * 0.9) / Math.max(bandHeight, 30 * dpr)
          u = u < 0 ? -u : u > 1 ? 2 - u : u
          const brightness =
            stream.b * (0.35 + 0.75 * random()) * (0.72 + 0.4 * Math.sin(t * 11 + stream.p))
          put(
            x,
            y0 + u * bandHeight,
            color,
            brightness * dim,
            Math.min(0.8, stream.b * 0.36)
          )
        }
      }
    }
  }

  const starCount = (width * height) / dpr / dpr / 900
  for (let i = 0; i < starCount; i++) {
    const a = random()
    put(random() * width, random() * height, [0.8, 0.86, 1], 0.12 + 0.5 * a * a * a, 0)
  }

  const image = ctx.createImageData(width, height)
  const pixels = image.data
  for (let i = 0, j = 0; i < buffer.length; i += 3, j += 4) {
    pixels[j] = 255 * (1 - Math.exp(-buffer[i] * 1.35))
    pixels[j + 1] = 255 * (1 - Math.exp(-buffer[i + 1] * 1.35))
    pixels[j + 2] = 255 * (1 - Math.exp(-buffer[i + 2] * 1.35))
    pixels[j + 3] = 255
  }
  ctx.save()
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = 1
  ctx.putImageData(image, 0, 0)

  const doc = ctx.canvas.ownerDocument
  const half = doc.createElement('canvas')
  half.width = width >> 1
  half.height = height >> 1
  const halfCtx = half.getContext('2d')
  ctx.globalCompositeOperation = 'lighter'
  if (halfCtx) {
    halfCtx.drawImage(ctx.canvas, 0, 0, width >> 1, height >> 1)
    const passes: ReadonlyArray<readonly [number, number]> = [
      [2.2, 0.42],
      [9, 0.38],
      [26, 0.34]
    ]
    for (const [radius, alpha] of passes) {
      ctx.filter = `blur(${radius * dpr}px)`
      ctx.globalAlpha = alpha
      ctx.drawImage(half, 0, 0, width, height)
    }
    ctx.filter = 'none'
    ctx.globalAlpha = 1
  }

  // Decorative sparkles on the band edges; they do not encode token values.
  const sparkleCount = width / dpr / 22
  for (let i = 0; i < sparkleCount; i++) {
    const px = (random() * width) | 0
    const seriesIndex = (random() * seriesCount) | 0
    if ((geometry.thickness[seriesIndex]?.[px] ?? 0) < 6 * dpr) continue
    const py = geometry.lower[seriesIndex][px]
    const radius = (2 + random() * 5) * dpr
    const dim = options.dims[seriesIndex] ?? 1
    const gradient = ctx.createRadialGradient(px, py, 0, px, py, radius)
    gradient.addColorStop(0, `rgba(255,250,240,${0.95 * dim})`)
    gradient.addColorStop(0.22, `rgba(255,240,225,${0.4 * dim})`)
    gradient.addColorStop(1, 'rgba(255,240,225,0)')
    ctx.fillStyle = gradient
    ctx.fillRect(px - radius, py - radius, 2 * radius, 2 * radius)
  }
  // The prototype adds #05060a while `lighter` is active, lifting the black
  // image data to the panel's deep-space background without erasing bands.
  ctx.fillStyle = '#05060a'
  ctx.fillRect(0, 0, width, height)
  ctx.globalCompositeOperation = 'source-over'
  ctx.restore()
}
