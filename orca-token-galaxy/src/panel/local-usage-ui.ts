/**
 * DOM for the Local usage card. All dynamic text is written with textContent;
 * the card never enters the chart, Insights or exported PNG canvases.
 */

import type { AppContext, LocalUsageUi } from './app'
import { el } from './dom'
import { manualDatasetOf, type PanelStorage } from './controller'
import {
  LOCAL_REQUEST_TIMEOUT_MS,
  buildLocalCardView,
  cloneSnapshot,
  createLocalUsageService,
  initialLocalLoadingSnapshot,
  localUsageAfterClear,
  manualAgentsForDataset,
  mergeManualAndAuto,
  type LocalCardView,
  type LocalNoteView,
  type LocalSourceView,
  type LocalUsageService,
  type LocalUsageSnapshot
} from './local-usage'
import { buildDisplayInsights } from './local-insights'
import type { PanelSession } from './session'
import type { AutoStoredState } from '../data/auto-usage'
import type { PanelModel } from './controller'

const SVG_NAMESPACE = ['http:', '', 'www.w3.org', '2000', 'svg'].join('/')

function svgIcon(kind: 'refresh' | 'chevron' | 'info' | 'warn', className?: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NAMESPACE, 'svg')
  if (className) svg.setAttribute('class', className)
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  const addPath = (d: string): void => {
    const path = document.createElementNS(SVG_NAMESPACE, 'path')
    path.setAttribute('d', d)
    svg.append(path)
  }
  if (kind === 'refresh') {
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('stroke-width', '1.5')
    addPath('M13.2 8a5.2 5.2 0 1 1-1.5-3.7')
    addPath('M13.2 2.9v2.8h-2.8')
  } else if (kind === 'chevron') {
    svg.setAttribute('viewBox', '0 0 12 12')
    svg.setAttribute('stroke-width', '1.5')
    addPath('M2.5 4.5 6 8l3.5-3.5')
  } else if (kind === 'info') {
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('stroke-width', '1.4')
    const circle = document.createElementNS(SVG_NAMESPACE, 'circle')
    circle.setAttribute('cx', '8')
    circle.setAttribute('cy', '8')
    circle.setAttribute('r', '5.8')
    svg.append(circle)
    addPath('M8 7.2v3.4')
    addPath('M8 5.1h.01')
  } else {
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('stroke-width', '1.4')
    addPath('M8 2.2 14 13H2L8 2.2Z')
    addPath('M8 6.2v3.2')
    addPath('M8 11.2h.01')
  }
  return svg as SVGSVGElement
}

function makePill(kind: LocalCardView['pillKind'], text: string): HTMLElement {
  const pill = el('span', { className: `pill ${kind}` })
  const dot = document.createElement('i')
  dot.className = 'dot'
  dot.setAttribute('aria-hidden', 'true')
  pill.append(dot, document.createTextNode(text))
  return pill
}

function makeSourcePill(source: LocalSourceView): HTMLElement {
  const className = `src${source.failed ? ' failed' : source.pending ? ' pending' : ''}`
  const pill = el('span', { className })
  const dot = document.createElement('i')
  dot.style.setProperty('--c', source.color)
  dot.setAttribute('aria-hidden', 'true')
  pill.append(dot, document.createTextNode(source.label))
  if (source.auto) {
    const tag = el('span', { className: 'tag auto', text: 'Auto' })
    pill.append(tag)
  }
  if (source.manual) {
    const tag = el('span', { className: 'tag manual', text: 'Manual' })
    pill.append(tag)
  }
  if (source.failed) {
    pill.append(el('span', { className: 'src-state', text: 'Could not read' }))
  } else if (source.pending) {
    pill.append(el('span', { className: 'src-state', text: 'Checking…' }))
  }
  return pill
}

function makeNote(note: LocalNoteView): HTMLElement {
  const box = el('div', { className: `local-note ${note.kind}` })
  const icon = svgIcon(note.kind === 'warn' ? 'warn' : 'info', 'ni')
  const body = el('div')
  if (note.title) {
    const strong = el('b', { text: note.title })
    body.append(strong, document.createTextNode(' '))
  }
  body.append(document.createTextNode(note.text))
  box.append(icon, body)
  return box
}

function makeFooter(left: string, right: string): HTMLElement {
  const foot = el('div', { className: 'local-foot' })
  foot.append(
    el('span', { className: 'stamp', text: left }),
    el('span', { className: 'foot-r', text: right })
  )
  return foot
}

function makeRefreshButton(
  label: string,
  disabled: boolean,
  size: 'normal' | 'small'
): HTMLButtonElement {
  const button = el('button', {
    className: size === 'small' ? 'refresh-sm' : 'refresh',
    testId: 'local-refresh'
  })
  button.type = 'button'
  if (disabled) {
    button.setAttribute('aria-disabled', 'true')
    const spinner = el('span', { className: 'spinner' })
    spinner.setAttribute('aria-hidden', 'true')
    button.append(spinner, document.createTextNode(label))
  } else {
    button.append(svgIcon('refresh'), document.createTextNode(label))
  }
  return button
}

function makeSkeleton(): HTMLElement {
  const wrap = el('div', { className: 'tg-local-skeletons', testId: 'local-skeletons' })
  const grid = el('div', { className: 'local-skeleton-grid' })
  const totals = el('section', { className: 'sk-card wide' })
  totals.append(el('div', { className: 'sk-line short' }))
  const blocks = el('div', { className: 'sk-blocks' })
  for (let index = 0; index < 4; index++) {
    const block = el('div')
    block.append(el('b'), el('i'))
    blocks.append(block)
  }
  totals.append(blocks)
  const list = el('section', { className: 'sk-card wide' })
  for (const width of ['mid', '', '', 'mid']) {
    list.append(el('div', { className: `sk-line${width ? ` ${width}` : ''}` }))
  }
  grid.append(totals, list)
  wrap.append(grid)
  wrap.hidden = true
  return wrap
}

export function createPluginLocalUsageUi(
  context: AppContext,
  storage: PanelStorage,
  session: PanelSession
): LocalUsageUi {
  let expanded = false
  let firstLoading = true
  let readyStarted = false

  const service: LocalUsageService = createLocalUsageService({
    storage: {
      get: (key) => storage.get(key)
    },
    request: (signal) =>
      orca.plugin.request('usage.refresh', {}, {
        timeoutMs: LOCAL_REQUEST_TIMEOUT_MS,
        signal
      }),
    onUpdate: (autoState, snapshot) => {
      applyState(autoState, snapshot)
    }
  })

  const applyState = (autoState: AutoStoredState | null, snapshot: LocalUsageSnapshot): void => {
    const model = context.getModel()
    const manual = manualDatasetOf(model)
    const merged = mergeManualAndAuto(autoState, manual)
    context.setModel({
      ...model,
      dataset: merged.dataset,
      manualDataset: manual,
      autoState,
      localUsage: snapshot,
      displayInsights: buildDisplayInsights(
        model.insights,
        autoState?.rows ?? null,
        manual.sources
      )
    })
    context.renderPanel()
  }

  const wrapper = el('div', { className: 'tg-local-wrap', testId: 'local-usage' })
  const card = el('section', { className: 'tg-local' })
  card.setAttribute('aria-label', 'Local usage')
  const skeleton = makeSkeleton()
  wrapper.append(card, skeleton)

  const triggerRefresh = (): void => {
    if (service.isReading()) return
    void service.refresh()
  }

  const renderCard = (model: PanelModel): void => {
    const snapshot = model.localUsage ?? initialLocalLoadingSnapshot()
    const expandedState = expanded && Boolean(model.autoState?.rows.length)
    const view = buildLocalCardView({
      snapshot,
      autoState: model.autoState ?? null,
      manualAgents: manualAgentsForDataset(manualDatasetOf(model)),
      expanded: expandedState,
      nowMs: Date.now()
    })
    firstLoading = view.state === 'loading'
    skeleton.hidden = !firstLoading
    card.className = 'tg-local'
    card.replaceChildren()

    if (view.state === 'normal') {
      card.className = 'tg-local local-compact'
      const summary = el('div', { className: 'local-summary' })
      summary.setAttribute('role', 'button')
      summary.setAttribute('tabindex', '0')
      summary.setAttribute('aria-expanded', String(view.expanded))
      summary.setAttribute(
        'aria-label',
        `Local usage, ${view.summaryText}. ${view.expanded ? 'Hide' : 'Show'} sources and details.`
      )
      const main = el('span', { className: 'summary-main' })
      const dot = el('i', { className: 'summary-dot' })
      dot.setAttribute('aria-hidden', 'true')
      main.append(
        dot,
        el('span', { className: 'summary-text', text: view.summaryText }),
        svgIcon('chevron', 'summary-chevron')
      )
      const refresh = makeRefreshButton(view.refreshLabel, view.refreshDisabled, 'small')
      refresh.addEventListener('click', (event) => {
        event.stopPropagation()
        if (view.refreshDisabled) return
        triggerRefresh()
      })
      summary.append(main, refresh)
      const toggle = (): void => {
        expanded = !expanded
        renderCard(context.getModel())
      }
      summary.addEventListener('click', toggle)
      summary.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          toggle()
        }
      })
      card.append(summary)
      const details = el('div', { className: 'local-details' })
      details.hidden = !view.expanded
      details.append(el('p', { className: 'local-sub', text: view.description }))
      const sourcesRow = el('div', { className: 'local-sources' })
      sourcesRow.setAttribute('aria-label', 'Sources read')
      for (const source of view.sources) sourcesRow.append(makeSourcePill(source))
      details.append(sourcesRow)
      if (view.note) details.append(makeNote(view.note))
      details.append(makeFooter(view.footerLeft, view.footerRight))
      card.append(details)
      return
    }

    const head = el('div', { className: 'local-head' })
    const title = el('div', { className: 'local-title' })
    title.append(
      el('h2', { text: 'Local usage' }),
      makePill(view.pillKind, view.pillText)
    )
    const refresh = makeRefreshButton(view.refreshLabel, view.refreshDisabled, 'normal')
    refresh.addEventListener('click', () => {
      if (view.refreshDisabled) return
      triggerRefresh()
    })
    head.append(title, refresh)
    card.append(head)
    card.append(el('p', { className: 'local-sub', text: view.description }))
    const sourcesRow = el('div', { className: 'local-sources' })
    sourcesRow.setAttribute('aria-label', 'Source status')
    for (const source of view.sources) sourcesRow.append(makeSourcePill(source))
    card.append(sourcesRow)
    if (view.state === 'loading') {
      const progress = el('div', { className: 'progress' })
      progress.setAttribute('role', 'progressbar')
      progress.setAttribute('aria-label', 'Reading local usage')
      progress.setAttribute('aria-valuetext', 'Reading')
      progress.append(el('i'))
      card.append(progress)
    }
    if (view.note) card.append(makeNote(view.note))
    card.append(makeFooter(view.footerLeft, view.footerRight))
  }

  session.cancelRefresh = () => service.cancelAndWait()
  session.resetLocalAfterClear = () => {
    service.resetAfterClear()
    expanded = false
  }
  session.syncLocalAfterRead = (nextModel) => {
    service.syncAfterRead(
      nextModel.autoState ?? null,
      nextModel.localUsage ?? localUsageAfterClear()
    )
    if (!nextModel.autoState?.rows.length) expanded = false
  }
  window.addEventListener('pagehide', () => {
    service.cancel()
  })

  return {
    element: wrapper,
    onRender: (model) => {
      renderCard(model)
    },
    onReady: () => {
      if (readyStarted) return
      readyStarted = true
      void service
        .initialize()
        .then(() => service.refresh())
        .catch(() => {
          // The service maps every failure to a fixed card state.
        })
    },
    isFirstLoading: () => firstLoading
  }
}
