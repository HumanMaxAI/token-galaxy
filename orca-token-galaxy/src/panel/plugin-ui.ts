import {
  MAX_DAILY_ROWS,
  MAX_IMPORT_BYTES,
  datasetTimezones
} from '../data/import'
import {
  clearPanelData,
  importPanelText,
  manualDatasetOf,
  modelAfterUnconfirmedClear,
  shouldShowClearData,
  type PanelStorage
} from './controller'
import { el, type AppContext, type ImportUi } from './app'
import type { PanelSession } from './session'

export function createPluginImportUi(
  context: AppContext,
  session?: PanelSession
): ImportUi {
  const storage: PanelStorage = {
    get: (key) => orca.storage.get(key),
    set: async (key, value) => {
      await orca.storage.set(key, value as Parameters<typeof orca.storage.set>[1])
    },
    delete: (key) => orca.storage.delete(key),
    keys: () => orca.storage.keys()
  }

  let importOpen = false
  let confirmClear = false

  const importButton = el('button', {
    id: 'imp',
    text: 'Import JSON',
    testId: 'import-toggle'
  })
  importButton.type = 'button'
  importButton.setAttribute('aria-expanded', 'false')

  // Import panel, opened by the Import JSON button.
  const importPanel = el('section', { className: 'tg-import', id: 'tg-import-panel' })
  importPanel.hidden = true
  const importHead = el('div', { className: 'tg-import-head' })
  importHead.append(el('h2', { text: 'Import JSON' }))
  const importClose = el('button', {
    className: 'tg-link',
    text: 'Close',
    testId: 'import-close'
  })
  importClose.type = 'button'
  importHead.append(importClose)
  importPanel.append(importHead)

  const fileField = el('div', { className: 'tg-field' })
  const fileLabel = el('label', { text: 'Choose JSON file', htmlFor: 'tg-file' })
  const fileInput = document.createElement('input')
  fileInput.id = 'tg-file'
  fileInput.type = 'file'
  fileInput.accept = '.json,application/json'
  fileInput.dataset.testid = 'file-input'
  fileField.append(fileLabel, fileInput)

  const pasteField = el('div', { className: 'tg-field' })
  const pasteLabel = el('label', { text: 'Or paste JSON', htmlFor: 'tg-paste' })
  const pasteInput = document.createElement('textarea')
  pasteInput.id = 'tg-paste'
  pasteInput.rows = 5
  pasteInput.placeholder =
    '{"agent":"claude-code","timezone":"Asia/Singapore","coverage":{...},"daily_by_model":[...]}'
  pasteInput.dataset.testid = 'paste-input'
  const pasteButton = el('button', {
    className: 'tg-primary',
    text: 'Import pasted JSON',
    testId: 'paste-import'
  })
  pasteButton.type = 'button'
  pasteField.append(pasteLabel, pasteInput, pasteButton)
  importPanel.append(fileField, pasteField)
  importPanel.append(
    el('p', {
      className: 'tg-hint',
      text: `Limits: ${MAX_IMPORT_BYTES / (1024 * 1024)} MiB, ${MAX_DAILY_ROWS} daily_by_model rows. A file without an agent field asks you to choose one; the agent is never guessed from model names.`
    })
  )

  const agentCard = el('div', { className: 'tg-agent', id: 'tg-agent-card' })
  agentCard.hidden = true
  agentCard.append(el('h2', { text: 'Choose agent' }))
  const agentMessage = el('p', {
    className: 'tg-hint',
    text: 'This file has no agent field. Choose the agent explicitly before importing.'
  })
  agentMessage.id = 'tg-agent-message'
  const agentField = el('div', { className: 'tg-field' })
  const agentLabel = el('label', { text: 'Agent', htmlFor: 'tg-agent' })
  const agentSelect = document.createElement('select')
  agentSelect.id = 'tg-agent'
  agentSelect.dataset.testid = 'agent-select'
  for (const [value, label] of [
    ['', 'Select…'],
    ['codex', 'Codex'],
    ['claude-code', 'Claude Code'],
    ['opencode', 'OpenCode'],
    ['agy', 'Antigravity'],
    ['gemini-cli', 'Gemini CLI'],
    ['other', 'Other…']
  ] as const) {
    const option = document.createElement('option')
    option.value = value
    option.textContent = label
    agentSelect.append(option)
  }
  agentField.append(agentLabel, agentSelect)
  const otherAgentInput = document.createElement('input')
  otherAgentInput.id = 'tg-agent-other'
  otherAgentInput.type = 'text'
  otherAgentInput.placeholder = 'Agent name'
  otherAgentInput.dataset.testid = 'agent-other'
  otherAgentInput.hidden = true
  const agentButton = el('button', {
    className: 'tg-primary',
    text: 'Import with selected agent',
    testId: 'agent-import'
  })
  agentButton.type = 'button'
  agentCard.append(agentMessage, agentField, otherAgentInput, agentButton)
  importPanel.append(agentCard)

  const dataActions = el('div', { className: 'tg-data-actions', id: 'tg-data-actions' })
  dataActions.hidden = true
  importPanel.append(dataActions)

  function renderDataActions(hasData: boolean): void {
    const model = context.getModel()
    dataActions.replaceChildren()
    dataActions.hidden = !hasData
    if (!hasData) return
    if (!confirmClear) {
      const manual = manualDatasetOf(model)
      const zones = datasetTimezones(manual)
      const manualCount = manual.sources.length
      const hint = el('p', {
        className: 'tg-hint',
        text:
          manualCount > 0
            ? `Imported: ${manualCount} source${
                manualCount === 1 ? '' : 's'
              }${zones.length > 0 ? ` · timezone ${zones.join(', ')}` : ''}`
            : 'Local usage data is saved from automatic reads.'
      })
      const clearButton = el('button', {
        className: 'tg-danger',
        text: 'Clear data',
        testId: 'clear'
      })
      clearButton.type = 'button'
      clearButton.addEventListener('click', () => {
        confirmClear = true
        renderDataActions(true)
      })
      dataActions.append(hint, clearButton)
      return
    }
    const warning = el('p', {
      className: 'tg-confirm-text',
      text: 'Delete the totals saved by Token Galaxy, including imported data? Your original records are not touched. Opening this panel again will read them again. Days whose records are already gone cannot be recovered.'
    })
    const row = el('div', { className: 'tg-confirm-row' })
    const cancel = el('button', { text: 'Cancel', testId: 'clear-cancel' })
    cancel.type = 'button'
    cancel.addEventListener('click', () => {
      confirmClear = false
      renderDataActions(true)
    })
    const confirm = el('button', {
      className: 'tg-danger-strong',
      text: 'Clear data',
      testId: 'clear-confirm'
    })
    confirm.type = 'button'
    confirm.addEventListener('click', () => {
      confirm.disabled = true
      void (async () => {
        let workerCleared = false
        try {
          const cleared = (await orca.plugin.request('usage.clear', {})) as { ok?: boolean }
          workerCleared = cleared != null && cleared.ok === true
        } catch {
          workerCleared = false
        }
        if (!workerCleared) {
          const reread = await modelAfterUnconfirmedClear(storage)
          session?.syncLocalAfterRead?.(reread)
          context.setModel(reread)
          confirmClear = false
          context.renderPanel()
          return
        }
        const result = await clearPanelData(context.getModel(), storage)
        if (result.ok) session?.resetLocalAfterClear?.()
        else session?.syncLocalAfterRead?.(result.model)
        context.setModel(result.model)
        confirmClear = false
        if (result.ok) importOpen = false
        context.renderPanel()
      })()
    })
    row.append(cancel, confirm)
    dataActions.append(warning, row)
  }

  function syncImportPanel(): void {
    const model = context.getModel()
    const pending = model.pending
    if (pending) importOpen = true
    importPanel.hidden = !importOpen
    importButton.setAttribute('aria-expanded', String(importOpen))
    agentCard.hidden = pending === null
    if (pending) {
      agentSelect.value = ''
      otherAgentInput.hidden = true
      otherAgentInput.value = ''
      agentMessage.textContent = pending.fileName
        ? `"${pending.fileName}" has no agent field. Choose the agent explicitly before importing.`
        : 'This JSON has no agent field. Choose the agent explicitly before importing.'
    }
    renderDataActions(shouldShowClearData(model))
  }

  importButton.addEventListener('click', () => {
    importOpen = !importOpen
    confirmClear = false
    syncImportPanel()
  })
  importClose.addEventListener('click', () => {
    importOpen = false
    confirmClear = false
    syncImportPanel()
  })

  async function applyImport(
    text: string,
    fileName: string | null,
    agent?: string
  ): Promise<void> {
    const result = await importPanelText(context.getModel(), storage, text, {
      agent,
      fileName
    })
    context.setModel(result.model)
    if (result.ok && result.status !== 'duplicate') {
      pasteInput.value = ''
      if (result.status === 'added' || result.status === 'replaced') importOpen = false
    }
    context.renderPanel()
  }

  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0]
    if (!file) return
    if (file.size > MAX_IMPORT_BYTES) {
      context.setModel({
        ...context.getModel(),
        pending: null,
        notice: {
          kind: 'error',
          text: `The selected file is ${file.size} bytes; the limit is ${MAX_IMPORT_BYTES} bytes. Existing data was not changed.`
        }
      })
      fileInput.value = ''
      context.renderPanel()
      return
    }
    void file
      .text()
      .then((text) => applyImport(text, file.name))
      .catch((error: unknown) => {
        context.setModel({
          ...context.getModel(),
          notice: {
            kind: 'error',
            text: `Could not read the selected file: ${
              error instanceof Error ? error.message : String(error)
            }`
          }
        })
        context.renderPanel()
      })
      .finally(() => {
        fileInput.value = ''
      })
  })

  pasteButton.addEventListener('click', () => {
    if (!pasteInput.value.trim()) {
      context.setModel({
        ...context.getModel(),
        notice: { kind: 'error', text: 'Paste a JSON file first.' }
      })
      context.renderPanel()
      return
    }
    void applyImport(pasteInput.value, null)
  })

  agentSelect.addEventListener('change', () => {
    otherAgentInput.hidden = agentSelect.value !== 'other'
  })

  agentButton.addEventListener('click', async () => {
    const pending = context.getModel().pending
    if (!pending) return
    let agent = agentSelect.value
    if (agent === 'other') agent = otherAgentInput.value.trim()
    if (!agent || /[<>]/.test(agent) || agent.length > 200) {
      context.setModel({
        ...context.getModel(),
        pending,
        notice: {
          kind: 'error',
          text: 'Select an agent (or enter a short plain-text name) before importing.'
        }
      })
      context.renderPanel()
      return
    }
    await applyImport(pending.text, pending.fileName, agent)
  })

  return {
    headerButton: importButton,
    panel: importPanel,
    onRender: () => syncImportPanel()
  }
}
