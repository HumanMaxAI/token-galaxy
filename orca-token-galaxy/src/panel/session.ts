/** Small bridge between the import UI clear action and the local-usage refresh. */
import type { PanelModel } from './controller'

export interface PanelSession {
  cancelRefresh?: () => Promise<void>
  resetLocalAfterClear?: () => void
  /** Aligns the local-usage service with state re-read after a failed clear. */
  syncLocalAfterRead?: (model: PanelModel) => void
}
