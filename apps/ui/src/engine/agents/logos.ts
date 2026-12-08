/**
 * TasteCode's own marks (the classic client's ProviderIcon) as picture URLs, for the agents
 * the designer has no logo of: his ProviderLogo paints a picture's shape as a mask, so each
 * mark is drawn once to an SVG data URL. An unknown key gets the generic mark.
 *
 * ProviderIcon is a component (the React Compiler gives it a memo cache), so it is rendered
 * by React's own static renderer, never called as a function: a direct call would put its
 * hooks into whichever component happened to be rendering. That renderer is large, so it is
 * loaded only when a mark is first needed, and `warmMarks` draws the marks before the agents
 * that wear them are shown: a render only reads them.
 */
import { createElement } from 'react'
import { ProviderIcon, type ProviderMark } from '../core/dev-agents'

const drawn = new Map<string, string>()
/** Nothing at all, for a mark not drawn yet (a mask of it shows nothing). */
const BLANK = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"/>')}`
let renderer: Promise<typeof import('react-dom/server')> | undefined

/** A mark's picture, once `warmMarks` has drawn it. */
export const markUrl = (mark: string): string => drawn.get(mark) ?? BLANK

/** Draws the marks of the keys given, before the agents that wear them are shown. */
export async function warmMarks(marks: Iterable<string>): Promise<void> {
  const missing = [...new Set(marks)].filter((mark) => !drawn.has(mark))
  if (missing.length === 0) return
  const { renderToStaticMarkup } = await (renderer ??= import('react-dom/server'))
  for (const mark of missing) {
    const svg = renderToStaticMarkup(
      createElement(ProviderIcon, { mark: (mark || 'custom') as ProviderMark, size: 24 }),
    ).replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')
    drawn.set(mark, `data:image/svg+xml,${encodeURIComponent(svg)}`)
  }
}
