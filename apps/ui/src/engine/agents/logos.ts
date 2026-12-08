/**
 * TasteCode's own marks (the classic client's ProviderIcon) as picture URLs, for the agents
 * the designer has no logo of: his ProviderLogo paints a picture's shape as a mask, so each
 * mark is drawn once to an SVG data URL. An unknown key gets the generic mark.
 *
 * ProviderIcon is a component (the React Compiler gives it a memo cache), so it is rendered
 * by React's own static renderer, never called as a function: a direct call would put its
 * hooks into whichever component happened to be rendering. `warmMarks` draws the marks when
 * the agents arrive, so a render only reads them.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ProviderIcon, type ProviderMark } from '../core/dev-agents'

const drawn = new Map<string, string>()

export function markUrl(mark: string): string {
  let url = drawn.get(mark)
  if (!url) {
    const svg = renderToStaticMarkup(
      createElement(ProviderIcon, { mark: (mark || 'custom') as ProviderMark, size: 24 }),
    ).replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')
    url = `data:image/svg+xml,${encodeURIComponent(svg)}`
    drawn.set(mark, url)
  }
  return url
}

/** Draws the marks of the keys given ahead of any render that shows them. */
export function warmMarks(marks: Iterable<string>) {
  for (const mark of marks) markUrl(mark)
}
