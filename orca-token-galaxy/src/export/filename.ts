/**
 * Default file names for saved PNGs.
 *
 * The date is the local calendar date at the moment Save PNG is clicked, not
 * UTC and not the last date in the dataset. The optional time zone exists for
 * deterministic tests; the UI omits it so the browser's local time zone wins.
 */

import type { GroupBy } from '../data/aggregate'
import type { GalaxyExportSize } from './galaxy-image'

export type ExportImagePage = 'galaxy' | 'insights'

function pad2(value: number): string {
  return value < 10 ? `0${value}` : `${value}`
}

/** Formats the local calendar date of `now` as YYYY-MM-DD. */
export function localDateStamp(now: Date, timeZone?: string): string {
  if (timeZone !== undefined) {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    })
    let year = ''
    let month = ''
    let day = ''
    for (const part of formatter.formatToParts(now)) {
      if (part.type === 'year') year = part.value
      else if (part.type === 'month') month = part.value
      else if (part.type === 'day') day = part.value
    }
    return `${year.padStart(4, '0')}-${month}-${day}`
  }
  return `${String(now.getFullYear()).padStart(4, '0')}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
}

export function galaxyExportFilename(
  size: GalaxyExportSize,
  groupBy: GroupBy,
  now: Date,
  timeZone?: string
): string {
  const subject = groupBy === 'model' ? 'by-model' : 'by-tool'
  const shape = size === 'square' ? '-square' : ''
  return `token-galaxy-${subject}${shape}-${localDateStamp(now, timeZone)}.png`
}

export function insightsExportFilename(now: Date, timeZone?: string): string {
  return `token-insights-${localDateStamp(now, timeZone)}.png`
}

export function exportFilename(
  page: ExportImagePage,
  size: GalaxyExportSize,
  groupBy: GroupBy,
  now: Date,
  timeZone?: string
): string {
  return page === 'insights'
    ? insightsExportFilename(now, timeZone)
    : galaxyExportFilename(size, groupBy, now, timeZone)
}
