import { homedir } from 'node:os'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  createOrcaStorage,
  createUsageBackend,
  createUsageWorker,
  systemTimezone,
  type UsageBackend,
  type UsageBackendOptions
} from './worker/worker-core'

/** Registers panel request handlers. Does not read files or storage. */
export function activateWithOptions(
  orca: OrcaWorkerApi,
  options: UsageBackendOptions
): void {
  const worker = createUsageWorker(orca, options)
  worker.register()
}

export default function activate(orca: OrcaWorkerApi): void {
  let backend: UsageBackend | null = null
  const getBackend = (): UsageBackend => {
    if (!backend) {
      backend = createUsageBackend(createOrcaStorage(orca), {
        home: homedir(),
        timezone: systemTimezone,
        platform: process.platform,
        uid: typeof process.getuid === 'function' ? BigInt(process.getuid()) : null
      })
    }
    return backend
  }
  orca.panels.handle('usage.refresh', async (input, context) => {
    const signal = context && context.signal ? context.signal : null
    return getBackend().handleRefresh(input, signal)
  })
  orca.panels.handle('usage.clear', async (input) => {
    return getBackend().handleClear(input)
  })
}
