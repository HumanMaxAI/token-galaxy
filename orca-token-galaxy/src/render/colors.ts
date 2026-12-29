/**
 * Stable series colors.
 *
 * Models and agents named in the confirmed design prototype keep their exact
 * RGB values. Any other model or agent gets a deterministic color derived from
 * its own name, so the same series keeps the same color across reloads,
 * filters and reorderings without depending on the list of visible series.
 */

import { displayAgentName } from './format'

export type Rgb = readonly [number, number, number]

/** Exact values from docs/design-prototype.html (0..1 channels). */
export const DESIGN_COLORS: Readonly<Record<string, Rgb>> = {
  'claude-opus-4-7': [0.95, 0.66, 0.38],
  'claude-sonnet-4-6': [0.8, 0.68, 0.56],
  'claude-opus-4-8': [0.95, 0.45, 0.16],
  'claude-haiku-4-5-20251001': [0.7, 0.52, 0.42],
  'claude-fable-5': [0.93, 0.32, 0.42],
  'claude-sonnet-5': [0.98, 0.78, 0.36],
  'claude-opus-5': [0.82, 0.3, 0.14],
  'deepseek-flash': [0.18, 0.82, 0.66],
  'deepseek-v4-pro': [0.52, 0.84, 0.32],
  'deepseek-v4-flash': [0.3, 0.8, 0.52],
  'claude-opus-4': [0.88, 0.55, 0.5],
  'claude-opus-5-6': [1, 0.37, 0.12],
  'claude-haiku-5-5': [0.8, 0.6, 0.5],
  'gpt-5.6-sol': [0.35, 0.76, 0.88],
  'gpt-6.1-sol': [0.26, 0.5, 0.98],
  'gpt-6.2-sol': [0.24, 0.82, 0.78],
  'gpt-6.3-astra': [0.56, 0.42, 0.98],
  'codex-auto-review': [0.55, 0.62, 0.75],
  'Claude Code': [0.96, 0.45, 0.16],
  Codex: [0.32, 0.5, 0.98],
  'DeepSeek Harness': [0.3, 0.8, 0.52],
  OpenCode: [0.9, 0.42, 0.62],
  Antigravity: [0.27, 0.72, 0.79],
  'Gemini CLI': [0.91, 0.72, 0.22],
  Cursor: [0.62, 0.56, 0.78]
}

function hashString(value: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

function hslToRgb(hue: number, saturation: number, lightness: number): Rgb {
  const c = (1 - Math.abs(2 * lightness - 1)) * saturation
  const h = ((hue % 360) + 360) % 360
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = lightness - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (h < 60) {
    r = c
    g = x
  } else if (h < 120) {
    r = x
    g = c
  } else if (h < 180) {
    g = c
    b = x
  } else if (h < 240) {
    g = x
    b = c
  } else if (h < 300) {
    r = x
    b = c
  } else {
    r = c
    b = x
  }
  return [r + m, g + m, b + m]
}

/** Stable, vivid fallback color for names the design prototype does not list. */
export function fallbackColor(name: string): Rgb {
  const hash = hashString(name)
  const hue = ((hash % 3600) / 10) * 137.508
  const saturation = 0.62 + ((hash >>> 12) % 18) / 100
  const lightness = 0.58 + ((hash >>> 20) % 14) / 100
  return hslToRgb(hue, saturation, lightness)
}

function agentColorKey(key: string): string {
  return displayAgentName(key)
}

function deepSeekModelColor(name: string): Rgb {
  const hash = hashString(name)
  const hue = 112 + (hash % 68)
  const saturation = 0.6 + ((hash >>> 8) % 20) / 100
  const lightness = 0.52 + ((hash >>> 16) % 16) / 100
  return hslToRgb(hue, saturation, lightness)
}

export function seriesColor(groupBy: 'model' | 'agent', key: string): Rgb {
  const colorKey = groupBy === 'agent' ? agentColorKey(key) : key
  const designed = Object.hasOwn(DESIGN_COLORS, colorKey)
    ? DESIGN_COLORS[colorKey]
    : undefined
  if (designed) return designed
  if (groupBy === 'model' && colorKey.toLowerCase().startsWith('deepseek')) {
    return deepSeekModelColor(colorKey)
  }
  return fallbackColor(colorKey)
}

/** Classic mode fill uses the prototype's 0..225 channel scale. */
export function classicRgb(color: Rgb): string {
  return `rgb(${color.map((value) => (value * 225) | 0).join(',')})`
}

/** Legend dots use the full 0..255 channel scale. */
export function cssRgb(color: Rgb): string {
  return `rgb(${color.map((value) => (value * 255) | 0).join(',')})`
}
