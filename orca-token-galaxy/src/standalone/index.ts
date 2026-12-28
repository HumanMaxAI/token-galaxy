import { mountTokenGalaxy } from '../panel/app'
import { createAnchorSaveHandler } from '../export/save'
import { parseStandalonePayload } from './payload'

function start(): void {
  const node = document.getElementById('tg-data')
  const payload = parseStandalonePayload(node?.textContent ?? '')
  mountTokenGalaxy({
    initialModel: {
      dataset: payload.dataset,
      notice: null,
      pending: null,
      insights: payload.insights
    },
    emptyText: 'No usage data was found in this page.',
    saveImage: createAnchorSaveHandler()
  })
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start, { once: true })
} else {
  start()
}
