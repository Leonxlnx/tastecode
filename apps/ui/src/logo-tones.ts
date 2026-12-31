/**
 * How a mark is drawn (`data-tone` on `.yl-logo`, desktop.css), by its address, so every place
 * that draws one gets the same look without knowing whose it is: the six agents the app came
 * with by their own rules there, one of assets/brands as a picture in its colours or in one ink.
 * A mark the app does not bundle (one an agent sent, a custom harness) keeps the text colour.
 */
import type { CSSProperties } from 'react'
import { brandOnDark, brandTone, markOf } from './brands'

const OWN = new Map(
  ['anthropic', 'openai', 'grok', 'cursor', 'opencode', 'antigravity'].map((key) => [
    markOf(key),
    key,
  ]),
)

/** The tone a mark is drawn in, by the mark's address. */
export const toneOf = (src: string | undefined): string | undefined =>
  src ? (OWN.get(src) ?? brandTone(src)) : undefined

/** What a `.yl-logo` wears to show a mark. */
export function logoLook(src: string): { 'data-tone': string | undefined; style: CSSProperties } {
  const image = `url("${src}")`
  const dark = brandOnDark(src)
  return {
    'data-tone': toneOf(src),
    style: brandTone(src)
      ? ({ '--mark': image, ...(dark ? { '--mark-dark': `url("${dark}")` } : {}) } as CSSProperties)
      : { maskImage: image, WebkitMaskImage: image },
  }
}
