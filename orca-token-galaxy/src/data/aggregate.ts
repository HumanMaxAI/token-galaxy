/**
 * Weekly (Monday-start) and calendar-month aggregation of normalized usage points.
 *
 * Buckets cover the full range from the earliest to the latest imported date. A
 * bucket with no positive token total stays in the timeline as an empty bucket
 * (recorded: false, share: null); it is never filled in or reported as 0%.
 */

import type { UsagePoint } from './import'

export type Granularity = 'week' | 'month'
export type GroupBy = 'model' | 'agent'

export interface AggregateBucket {
  /** YYYY-MM-DD (Monday) for weeks, YYYY-MM for months. */
  key: string
  /** Inclusive first date of the bucket. */
  start: string
  /** Inclusive last date of the bucket. */
  end: string
  totalTokens: number
  /** True only when the bucket has a positive token total. */
  recorded: boolean
}

export interface AggregateSeries {
  key: string
  name: string
  tokens: number[]
  totalTokens: number
}

export interface AggregateResult {
  granularity: Granularity
  groupBy: GroupBy
  buckets: AggregateBucket[]
  series: AggregateSeries[]
  maxBucketTotal: number
  /** shares[seriesIndex][bucketIndex], a fraction 0..1, or null for an empty bucket. */
  shares: (number | null)[][]
  /** Inclusive first and last data dates, when derived from usage points. */
  minDate?: string
  maxDate?: string
}

const DAY_MS = 86_400_000

function dateToDay(date: string): number {
  const [year, month, day] = date.split('-').map(Number)
  const value = new Date(0)
  value.setUTCFullYear(year, month - 1, day)
  value.setUTCHours(0, 0, 0, 0)
  return Math.floor(value.getTime() / DAY_MS)
}

function dayToDate(day: number): string {
  const value = new Date(day * DAY_MS)
  const year = String(value.getUTCFullYear()).padStart(4, '0')
  const month = String(value.getUTCMonth() + 1).padStart(2, '0')
  const date = String(value.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${date}`
}

/** Monday-based week start for a YYYY-MM-DD date, returned as an epoch day. */
export function mondayOfDate(date: string): number {
  const day = dateToDay(date)
  const weekday = new Date(day * DAY_MS).getUTCDay() // Sunday = 0
  return day - ((weekday + 6) % 7)
}

function monthStartDay(year: number, monthIndex: number): number {
  const value = new Date(0)
  value.setUTCFullYear(year, monthIndex, 1)
  value.setUTCHours(0, 0, 0, 0)
  return Math.floor(value.getTime() / DAY_MS)
}

function monthKey(year: number, monthIndex: number): string {
  return `${String(year).padStart(4, '0')}-${String(monthIndex + 1).padStart(2, '0')}`
}

function buildBuckets(minDate: string, maxDate: string, granularity: Granularity): AggregateBucket[] {
  const buckets: AggregateBucket[] = []
  if (granularity === 'week') {
    const first = mondayOfDate(minDate)
    const last = mondayOfDate(maxDate)
    for (let day = first; day <= last; day += 7) {
      const start = dayToDate(day)
      buckets.push({
        key: start,
        start,
        end: dayToDate(day + 6),
        totalTokens: 0,
        recorded: false
      })
    }
    return buckets
  }

  const minDateValue = new Date(dateToDay(minDate) * DAY_MS)
  const maxDateValue = new Date(dateToDay(maxDate) * DAY_MS)
  const firstYear = minDateValue.getUTCFullYear()
  const firstMonth = minDateValue.getUTCMonth()
  const lastYear = maxDateValue.getUTCFullYear()
  const lastMonth = maxDateValue.getUTCMonth()
  let year = firstYear
  let month = firstMonth
  while (year < lastYear || (year === lastYear && month <= lastMonth)) {
    const startDay = monthStartDay(year, month)
    const nextStartDay = monthStartDay(year, month + 1)
    buckets.push({
      key: monthKey(year, month),
      start: dayToDate(startDay),
      end: dayToDate(nextStartDay - 1),
      totalTokens: 0,
      recorded: false
    })
    month += 1
    if (month > 11) {
      month = 0
      year += 1
    }
  }
  return buckets
}

function bucketKeyFor(date: string, granularity: Granularity): string {
  if (granularity === 'week') return dayToDate(mondayOfDate(date))
  return date.slice(0, 7)
}

function compareStrings(left: string, right: string): number {
  if (left === right) return 0
  return left < right ? -1 : 1
}

export function aggregateUsage(
  points: ReadonlyArray<UsagePoint>,
  options: { granularity: Granularity; groupBy: GroupBy }
): AggregateResult {
  const { granularity, groupBy } = options
  if (points.length === 0) {
    return {
      granularity,
      groupBy,
      buckets: [],
      series: [],
      maxBucketTotal: 0,
      shares: []
    }
  }

  let minDate = points[0].date
  let maxDate = points[0].date
  for (const point of points) {
    if (point.date < minDate) minDate = point.date
    if (point.date > maxDate) maxDate = point.date
  }

  const buckets = buildBuckets(minDate, maxDate, granularity)
  const indexByKey = new Map<string, number>()
  buckets.forEach((bucket, index) => indexByKey.set(bucket.key, index))

  const seriesKeys = new Set<string>()
  for (const point of points) {
    seriesKeys.add(groupBy === 'model' ? point.model : point.agent)
  }
  const orderedKeys = [...seriesKeys].sort(compareStrings)
  const seriesMap = new Map<string, AggregateSeries>()
  for (const key of orderedKeys) {
    seriesMap.set(key, {
      key,
      name: key,
      tokens: new Array<number>(buckets.length).fill(0),
      totalTokens: 0
    })
  }

  for (const point of points) {
    const bucketIndex = indexByKey.get(bucketKeyFor(point.date, granularity))
    if (bucketIndex === undefined) continue
    const key = groupBy === 'model' ? point.model : point.agent
    const series = seriesMap.get(key)
    if (!series) continue
    series.tokens[bucketIndex] += point.totalTokens
    series.totalTokens += point.totalTokens
    buckets[bucketIndex].totalTokens += point.totalTokens
  }

  let maxBucketTotal = 0
  for (const bucket of buckets) {
    bucket.recorded = bucket.totalTokens > 0
    if (bucket.totalTokens > maxBucketTotal) maxBucketTotal = bucket.totalTokens
  }

  const series = orderedKeys.map((key) => seriesMap.get(key) as AggregateSeries)
  const shares: (number | null)[][] = []
  for (const item of series) {
    const row: (number | null)[] = []
    for (let index = 0; index < buckets.length; index++) {
      const bucket = buckets[index]
      row.push(bucket.totalTokens > 0 ? item.tokens[index] / bucket.totalTokens : null)
    }
    shares.push(row)
  }

  return {
    granularity,
    groupBy,
    minDate,
    maxDate,
    buckets,
    series,
    maxBucketTotal,
    shares
  }
}
