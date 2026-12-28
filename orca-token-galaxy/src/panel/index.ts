import {
  applyDefaultBundle,
  initialModel,
  loadPanelModel,
  type PanelStorage
} from './controller'
import { DEFAULT_BUNDLE } from './default-data'
import { mountTokenGalaxy } from './app'
import { createPluginImportUi } from './plugin-ui'
import { createOrcaSaveHandler } from '../export/save'

const storage: PanelStorage = {
  get: (key) => orca.storage.get(key),
  set: async (key, value) => {
    await orca.storage.set(key, value as Parameters<typeof orca.storage.set>[1])
  },
  delete: (key) => orca.storage.delete(key)
}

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
    initialModel: initialModel(),
    createImportUi: createPluginImportUi,
    ensureStyles,
    saveImage: createOrcaSaveHandler(() => orca.files),
    emptyText:
      'Import a sanitized Codex or Claude Code usage summary JSON to see your Token Galaxy.',
    insightsFallback: () =>
      DEFAULT_BUNDLE.id === '' ? DEFAULT_BUNDLE.insights ?? null : null,
    loadModel: async () => {
      const loaded = await loadPanelModel(storage)
      const result = await applyDefaultBundle(loaded, storage, DEFAULT_BUNDLE)
      return result.model
    }
  })
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountPanel, { once: true })
} else {
  mountPanel()
}
