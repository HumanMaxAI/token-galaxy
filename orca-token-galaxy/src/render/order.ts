/**
 * Series display order for the chart stack.
 *
 * The aggregate module returns a deterministic alphabetical order used by its
 * tests; the design prototype stacks Claude models before Codex models and
 * orders models of the same agent by first appearance. Reordering happens here
 * so both Galaxy and Classic receive the exact same geometry and the drawing
 * layer does not alter aggregate totals or shares.
 */

import type { AggregateResult, GroupBy } from '../data/aggregate'
import type { UsagePoint } from '../data/import'

export function orderSeriesForRender(
  aggregate: AggregateResult,
  points: ReadonlyArray<UsagePoint>,
  groupBy: GroupBy
): AggregateResult {
  if (aggregate.series.length <= 1 || groupBy !== 'model') return aggregate
  const info = new Map<string, { agent: string; firstDate: string }>()
  for (const point of points) {
    const existing = info.get(point.model)
    if (!existing) {
      info.set(point.model, { agent: point.agent, firstDate: point.date })
    } else if (point.date < existing.firstDate) {
      existing.firstDate = point.date
    }
  }
  const order = aggregate.series
    .map((series, index) => ({
      index,
      key: series.key,
      agent: info.get(series.key)?.agent ?? '',
      firstDate: info.get(series.key)?.firstDate ?? ''
    }))
    .sort((left, right) => {
      if (left.agent !== right.agent) return left.agent < right.agent ? -1 : 1
      if (left.firstDate !== right.firstDate) return left.firstDate < right.firstDate ? -1 : 1
      return left.key < right.key ? -1 : left.key > right.key ? 1 : 0
    })
  if (order.every((entry, index) => entry.index === index)) return aggregate
  return {
    ...aggregate,
    series: order.map((entry) => aggregate.series[entry.index]),
    shares: order.map((entry) => aggregate.shares[entry.index])
  }
}
