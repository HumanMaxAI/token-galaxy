/** Small DOM helper shared by the panel and the Save image dialog. */

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options: {
    className?: string
    text?: string
    testId?: string
    htmlFor?: string
    id?: string
  } = {}
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (options.className) node.className = options.className
  if (options.text !== undefined) node.textContent = options.text
  if (options.testId) node.dataset.testid = options.testId
  if (options.htmlFor) node.setAttribute('for', options.htmlFor)
  if (options.id) node.id = options.id
  return node
}
