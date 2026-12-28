/**
 * Pure streamgraph geometry.
 *
 * Band thickness is a scaled copy of the true bucket value:
 * - tokens mode: tokens / maxBucketTotal * room (one scale for the whole chart)
 * - balanced mode: tokens / bucketTotal * sqrt(bucketTotal / maxBucketTotal) * room
 *   (total height compresses as sqrt(bucketTotal / maxBucketTotal), shares stay true)
 * - share mode:  tokens / bucketTotal * 0.8 * room (sums to 0.8 * room where recorded)
 *
 * Only runs of recorded buckets are interpolated (monotone PCHIP, exact at each
 * bucket midpoint). Empty buckets have zero thickness and split the runs, so no
 * band is ever bridged across a period with no records.
 */

export type ValueMode = 'tokens' | 'balanced' | 'share'

export interface BandGeometryInput {
  buckets: ReadonlyArray<{ totalTokens: number }>
  series: ReadonlyArray<{ tokens: ReadonlyArray<number> }>
  mode: ValueMode
  width: number
  /** Layout height in pixels. Default 100. */
  height?: number
  /** Top margin in pixels. Default 0. */
  top?: number
  /** Bottom margin in pixels. Default 0. */
  bottom?: number
  /**
   * Extra scale applied to the usable band thickness room without changing the
   * centerline range. Default 1. The panel passes 0.86 to match the design
   * prototype, which keeps 14% of the vertical range free around the stack.
   */
  roomScale?: number
}

export interface GeometryRun {
  /** First recorded bucket index (inclusive). */
  start: number
  /** Last recorded bucket index (inclusive). */
  end: number
}

export interface BandGeometry {
  mode: ValueMode
  width: number
  height: number
  top: number
  bottom: number
  /** Top of the usable vertical room (same as top). */
  plotTop: number
  /** Bottom of the usable vertical room (height - bottom). */
  plotBottom: number
  room: number
  bucketCount: number
  seriesCount: number
  maxBucketTotal: number
  runs: GeometryRun[]
  /** Exact thickness at each bucket midpoint: centerThickness[series][bucket]. */
  centerThickness: Float64Array[]
  /** Sampled at each pixel x = 0..width-1: top edge per series. */
  upper: Float64Array[]
  /** Sampled at each pixel x = 0..width-1: bottom edge per series. */
  lower: Float64Array[]
  /** Sampled thickness (lower - upper) per series. */
  thickness: Float64Array[]
  /** Center line of the stack, sampled per pixel. */
  centerline: Float64Array
}

export const SHARE_BAND_HEIGHT = 0.8

/**
 * Monotone cubic Hermite interpolation (Fritsch-Carlson style slopes), matching
 * the prototype's pchip. Exact at every knot and non-negative after clamping.
 */
export function pchip(X: ReadonlyArray<number>, Y: ReadonlyArray<number>): (x: number) => number {
  const n = X.length
  if (n === 0) return () => 0
  if (n === 1) return () => Math.max(0, Y[0] ?? 0)
  const h: number[] = []
  const d: number[] = []
  const m = new Array<number>(n).fill(0)
  for (let i = 0; i < n - 1; i++) {
    h[i] = X[i + 1] - X[i]
    d[i] = (Y[i + 1] - Y[i]) / h[i]
  }
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] > 0) {
      const a = 2 * h[i] + h[i - 1]
      const b = h[i] + 2 * h[i - 1]
      m[i] = (a + b) / (a / d[i - 1] + b / d[i])
    }
  }
  return (x: number): number => {
    if (x <= X[0]) return Math.max(0, Y[0] ?? 0)
    if (x >= X[n - 1]) return Math.max(0, Y[n - 1] ?? 0)
    let i = 0
    while (i < n - 2 && x > X[i + 1]) i++
    const t = (x - X[i]) / h[i]
    const u = t * t
    const w = u * t
    const value =
      (2 * w - 3 * u + 1) * Y[i] +
      (w - 2 * u + t) * h[i] * m[i] +
      (3 * u - 2 * w) * Y[i + 1] +
      (w - u) * h[i] * m[i + 1]
    return Math.max(0, value)
  }
}

/** Continuous pixel x coordinate (same index space as the sampled arrays) of a bucket midpoint. */
export function bucketCenterX(bucketIndex: number, width: number, bucketCount: number): number {
  if (bucketCount <= 0) return Number.NaN
  return ((bucketIndex + 0.5) * width) / bucketCount - 0.5
}

function bucketCoordinateForX(x: number, width: number, bucketCount: number): number {
  if (width <= 0 || bucketCount <= 0) return Number.NaN
  return ((x + 0.5) / width) * bucketCount - 0.5
}

/** The exact thickness of one series at a bucket midpoint. */
export function bucketThicknessAtCenter(
  mode: ValueMode,
  tokens: number,
  bucketTotal: number,
  maxBucketTotal: number,
  room: number
): number {
  if (!(bucketTotal > 0) || !(room > 0) || !(tokens > 0)) return 0
  if (mode === 'share') return (tokens / bucketTotal) * SHARE_BAND_HEIGHT * room
  if (mode === 'balanced') {
    if (!(maxBucketTotal > 0)) return 0
    return (tokens / bucketTotal) * Math.sqrt(bucketTotal / maxBucketTotal) * room
  }
  if (!(maxBucketTotal > 0)) return 0
  return (tokens / maxBucketTotal) * room
}

function centerlineForX(
  x: number,
  width: number,
  plotTop: number,
  plotBottom: number
): number {
  if (width <= 0) return (plotTop + plotBottom) / 2
  const u = x / width
  const mid = (plotTop + plotBottom) / 2
  return (
    mid +
    (plotBottom - plotTop) *
      (0.045 * Math.sin(u * 7.5 + 0.6) + 0.02 * Math.sin(u * 17 + 2))
  )
}

export function buildBandGeometry(input: BandGeometryInput): BandGeometry {
  const width = Math.max(0, Math.floor(input.width))
  const height = Number.isFinite(input.height) ? (input.height as number) : 100
  const top = Math.max(0, Number.isFinite(input.top) ? (input.top as number) : 0)
  const bottom = Math.max(0, Number.isFinite(input.bottom) ? (input.bottom as number) : 0)
  const plotTop = top
  const plotBottom = Math.max(top, height - bottom)
  const roomScale =
    input.roomScale !== undefined && Number.isFinite(input.roomScale)
      ? Math.max(0, input.roomScale)
      : 1
  const room = Math.max(0, plotBottom - plotTop) * roomScale
  const buckets = input.buckets
  const series = input.series
  const bucketCount = buckets.length
  const seriesCount = series.length
  const mode = input.mode

  let maxBucketTotal = 0
  for (const bucket of buckets) {
    if (bucket.totalTokens > maxBucketTotal) maxBucketTotal = bucket.totalTokens
  }

  const runs: GeometryRun[] = []
  let index = 0
  while (index < bucketCount) {
    if (!(buckets[index].totalTokens > 0)) {
      index += 1
      continue
    }
    let end = index
    while (end + 1 < bucketCount && buckets[end + 1].totalTokens > 0) end += 1
    runs.push({ start: index, end })
    index = end + 1
  }

  const centerThickness: Float64Array[] = []
  for (let s = 0; s < seriesCount; s++) {
    const values = new Float64Array(bucketCount)
    for (let q = 0; q < bucketCount; q++) {
      const total = buckets[q].totalTokens
      const tokens = series[s].tokens[q] ?? 0
      values[q] = bucketThicknessAtCenter(mode, tokens, total, maxBucketTotal, room)
    }
    centerThickness.push(values)
  }

  const upper: Float64Array[] = []
  const lower: Float64Array[] = []
  const thickness: Float64Array[] = []
  for (let s = 0; s < seriesCount; s++) {
    upper.push(new Float64Array(width))
    lower.push(new Float64Array(width))
    thickness.push(new Float64Array(width))
  }
  const centerline = new Float64Array(width)

  if (width > 0 && bucketCount > 0 && seriesCount > 0) {
    // Fill each run's sampled thickness once, then derive cumulative edges.
    for (const run of runs) {
      const x0 = Math.max(0, Math.ceil((run.start * width) / bucketCount))
      const x1 = Math.min(width - 1, Math.floor(((run.end + 1) * width) / bucketCount))
      if (x1 < x0) continue
      const X: number[] = [run.start - 0.5]
      for (let q = run.start; q <= run.end; q++) X.push(q)
      X.push(run.end + 0.5)
      for (let s = 0; s < seriesCount; s++) {
        const Y: number[] = [0]
        for (let q = run.start; q <= run.end; q++) Y.push(centerThickness[s][q])
        Y.push(0)
        const curve = pchip(X, Y)
        for (let x = x0; x <= x1; x++) {
          const u = bucketCoordinateForX(x, width, bucketCount)
          const value = curve(u)
          thickness[s][x] = value
        }
      }
    }
  }

  for (let x = 0; x < width; x++) {
    const c = centerlineForX(x, width, plotTop, plotBottom)
    centerline[x] = c
    let stack = 0
    for (let s = 0; s < seriesCount; s++) stack += thickness[s][x]
    let y = c + stack / 2
    for (let s = 0; s < seriesCount; s++) {
      const t = thickness[s][x]
      lower[s][x] = y
      upper[s][x] = y - t
      y -= t
    }
  }

  return {
    mode,
    width,
    height,
    top,
    bottom,
    plotTop,
    plotBottom,
    room,
    bucketCount,
    seriesCount,
    maxBucketTotal,
    runs,
    centerThickness,
    upper,
    lower,
    thickness,
    centerline
  }
}

/** Exact thickness of a series at any continuous pixel coordinate. */
export function bandThicknessAt(geometry: BandGeometry, seriesIndex: number, x: number): number {
  if (
    seriesIndex < 0 ||
    seriesIndex >= geometry.seriesCount ||
    geometry.bucketCount <= 0 ||
    geometry.width <= 0
  ) {
    return 0
  }
  const u = bucketCoordinateForX(x, geometry.width, geometry.bucketCount)
  for (const run of geometry.runs) {
    if (u < run.start - 0.5 || u > run.end + 0.5) continue
    const X: number[] = [run.start - 0.5]
    const Y: number[] = [0]
    for (let q = run.start; q <= run.end; q++) {
      X.push(q)
      Y.push(geometry.centerThickness[seriesIndex][q])
    }
    X.push(run.end + 0.5)
    Y.push(0)
    return pchip(X, Y)(u)
  }
  return 0
}

/** Exact thickness at a bucket midpoint (the pure value constraint). */
export function bandThicknessAtBucketCenter(
  geometry: BandGeometry,
  seriesIndex: number,
  bucketIndex: number
): number {
  if (seriesIndex < 0 || seriesIndex >= geometry.seriesCount) return 0
  if (bucketIndex < 0 || bucketIndex >= geometry.bucketCount) return 0
  return geometry.centerThickness[seriesIndex][bucketIndex]
}

/** Top edge of a series at a continuous pixel coordinate. */
export function bandUpperAt(geometry: BandGeometry, seriesIndex: number, x: number): number {
  if (seriesIndex < 0 || seriesIndex >= geometry.seriesCount) return 0
  let stack = 0
  for (let s = 0; s < geometry.seriesCount; s++) stack += bandThicknessAt(geometry, s, x)
  let y = centerlineAt(geometry, x) + stack / 2
  for (let s = 0; s < geometry.seriesCount; s++) {
    const t = bandThicknessAt(geometry, s, x)
    if (s === seriesIndex) return y - t
    y -= t
  }
  return y
}

/** Bottom edge of a series at a continuous pixel coordinate. */
export function bandLowerAt(geometry: BandGeometry, seriesIndex: number, x: number): number {
  if (seriesIndex < 0 || seriesIndex >= geometry.seriesCount) return 0
  let stack = 0
  for (let s = 0; s < geometry.seriesCount; s++) stack += bandThicknessAt(geometry, s, x)
  let y = centerlineAt(geometry, x) + stack / 2
  for (let s = 0; s < geometry.seriesCount; s++) {
    const t = bandThicknessAt(geometry, s, x)
    if (s === seriesIndex) return y
    y -= t
  }
  return y
}

/** Centerline at a continuous pixel coordinate. */
export function centerlineAt(geometry: BandGeometry, x: number): number {
  return centerlineForX(x, geometry.width, geometry.plotTop, geometry.plotBottom)
}
