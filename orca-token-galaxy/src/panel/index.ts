import {
  applyDefaultBundle,
  initialModel,
  loadPanelModel,
  manualDatasetOf,
  type PanelStorage
} from './controller'
import { DEFAULT_BUNDLE } from './default-data'
import { mountTokenGalaxy } from './app'
import { createPluginImportUi } from './plugin-ui'
import { createOrcaSaveHandler } from '../export/save'
import {
  initialLocalLoadingSnapshot,
  mergeManualAndAuto,
  readLocalAutoState,
  snapshotAfterStorageRead
} from './local-usage'
import { buildDisplayInsights } from './local-insights'
import { createPluginLocalUsageUi } from './local-usage-ui'
import type { PanelSession } from './session'

const storage: PanelStorage = {
  get: (key) => orca.storage.get(key),
  set: async (key, value) => {
    await orca.storage.set(key, value as Parameters<typeof orca.storage.set>[1])
  },
  delete: (key) => orca.storage.delete(key),
  keys: () => orca.storage.keys()
}

const session: PanelSession = {}

function ensureStyles(): void {
  if (document.querySelector('link[data-token-galaxy-style]')) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.dataset.tokenGalaxyStyle = ''
  try {
    link.href = new URL('./styles.css', import.meta.url).href
  } catch {
    link.href = './styles.css'
  }
  document.head.append(link)
}

function mountPanel(): void {
  mountTokenGalaxy({
    initialModel: {
      ...initialModel(),
      localUsage: initialLocalLoadingSnapshot()
    },
    createImportUi: (context) => createPluginImportUi(context, session),
    createLocalUsageUi: (context) =>
      createPluginLocalUsageUi(context, storage, session),
    ensureStyles,
    saveImage: createOrcaSaveHandler(() => orca.files),
    emptyText:
      'You can still import a usage summary JSON to add data manually.',
    insightsFallback: () =>
      DEFAULT_BUNDLE.id === '' ? DEFAULT_BUNDLE.insights ?? null : null,
    loadModel: async () => {
      const loaded = await loadPanelModel(storage)
      const result = await applyDefaultBundle(loaded, storage, DEFAULT_BUNDLE)
      const manual = manualDatasetOf(result.model)
      const read = await readLocalAutoState(storage)
      const autoState = read.ok ? read.state : null
      const localUsage = snapshotAfterStorageRead(read)
      const merged = mergeManualAndAuto(autoState, manual)
      return {
        ...result.model,
        dataset: merged.dataset,
        manualDataset: manual,
        autoState,
        localUsage,
        displayInsights: buildDisplayInsights(
          result.model.insights,
          autoState?.rows ?? null,
          manual.sources
        )
      }
    }
  })
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountPanel, { once: true })
} else {
  mountPanel()
}
