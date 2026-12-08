/**
 * TasteCode's own marks (dev's ui/ProviderIcon.tsx) as picture URLs, for the agents the
 * designer has no logo of: his ProviderLogo paints a picture's shape as a mask, so each mark
 * is drawn once to an SVG data URL. An unknown key gets dev's generic mark.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ProviderIcon, type ProviderMark } from '../core/dev-agents'

const drawn = new Map<string, string>()

export function markUrl(mark: string): string {
  let url = drawn.get(mark)
  if (!url) {
    const svg = renderToStaticMarkup(
      createElement(ProviderIcon, { mark: mark as ProviderMark, size: 24 }),
    ).replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')
    url = `data:image/svg+xml,${encodeURIComponent(svg)}`
    drawn.set(mark, url)
  }
  return url
}
