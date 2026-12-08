/**
 * TasteCode's own marks (the classic client's ProviderIcon) as picture URLs, for the agents
 * the designer has no logo of: his ProviderLogo paints a picture's shape as a mask, so each
 * mark is drawn once to an SVG data URL. An unknown key gets the generic mark.
 *
 * ProviderIcon is a plain function of its props that returns an `<svg>` of paths, so it is
 * called directly and its elements are written out here: no renderer is needed for it.
 */
import { isValidElement, type ReactNode } from 'react'
import { ProviderIcon, type ProviderMark } from '../core/dev-agents'

const drawn = new Map<string, string>()

const escape = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** React's prop names as SVG attributes: `fillRule` is `fill-rule`; `viewBox` stays. */
const attribute = (name: string) =>
  name === 'viewBox' ? name : name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)

/** An element tree of plain SVG tags as markup (no components, no events, no styles). */
function markup(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(markup).join('')
  if (!isValidElement(node) || typeof node.type !== 'string') return ''
  const props = node.props as Record<string, unknown>
  let attributes = node.type === 'svg' ? ' xmlns="http://www.w3.org/2000/svg"' : ''
  for (const [name, value] of Object.entries(props)) {
    if (name === 'children' || name === 'className' || name.startsWith('aria-')) continue
    if (value === undefined || value === null || value === false) continue
    if (typeof value !== 'string' && typeof value !== 'number') continue
    attributes += ` ${attribute(name)}="${escape(String(value))}"`
  }
  return `<${node.type}${attributes}>${markup(props['children'] as ReactNode)}</${node.type}>`
}

export function markUrl(mark: string): string {
  let url = drawn.get(mark)
  if (!url) {
    const svg = markup(ProviderIcon({ mark: (mark || 'custom') as ProviderMark, size: 24 }))
    url = `data:image/svg+xml,${encodeURIComponent(svg)}`
    drawn.set(mark, url)
  }
  return url
}
