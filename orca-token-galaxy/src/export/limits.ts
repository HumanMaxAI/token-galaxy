/**
 * Export size limits shared by the Galaxy chart image and the Insights long
 * image. The limits are checked before allocating a canvas so an oversized
 * export fails with an explicit message instead of being cropped or silently
 * downscaled.
 */

export interface ExportDimensions {
  width: number
  height: number
}

export interface ExportLimits {
  /** Maximum width or height of the PNG in pixels. */
  maxEdge: number
  /** Maximum width * height in pixels. */
  maxArea: number
}

export const DEFAULT_EXPORT_LIMITS: ExportLimits = {
  maxEdge: 16_384,
  maxArea: 64_000_000
}

export type ExportLimitCheck =
  | { ok: true }
  | {
      ok: false
      reason: 'invalid' | 'edge' | 'area'
      message: string
    }

export function formatExportLimits(limits: ExportLimits = DEFAULT_EXPORT_LIMITS): string {
  const megapixels = Math.round(limits.maxArea / 1_000_000)
  return `max ${limits.maxEdge.toLocaleString('en-US')} px edge / ${megapixels} MP`
}

export function formatMegapixels(dimensions: ExportDimensions): string {
  return `${(dimensions.width * dimensions.height / 1_000_000).toFixed(1)} MP`
}

export function validateExportDimensions(
  dimensions: ExportDimensions,
  limits: ExportLimits = DEFAULT_EXPORT_LIMITS
): ExportLimitCheck {
  const { width, height } = dimensions
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return {
      ok: false,
      reason: 'invalid',
      message:
        'Could not create the PNG: the export has an invalid size. Nothing was saved.'
    }
  }
  if (width > limits.maxEdge || height > limits.maxEdge) {
    return {
      ok: false,
      reason: 'edge',
      message: `Too large to export — This image is ${width} × ${height} px, over the ${limits.maxEdge.toLocaleString('en-US')} px edge limit. Nothing was cropped and no PNG was saved.`
    }
  }
  if (width * height > limits.maxArea) {
    const megapixels = Math.round(limits.maxArea / 1_000_000)
    return {
      ok: false,
      reason: 'area',
      message: `Too large to export — This image is ${width} × ${height} px, over the ${megapixels} MP area limit. Nothing was cropped and no PNG was saved.`
    }
  }
  return { ok: true }
}
