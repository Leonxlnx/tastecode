/**
 * KaTeX, its styles and fonts: a chunk of its own that MathFormula.tsx loads the first time a reply
 * may hold a formula, so a chat without formulas loads none of it. The fonts ship as files
 * (vite.config.ts never inlines a font: the CSP has `font-src 'self'` and no data: fonts);
 * KaTeX's inline styles fit `style-src 'self' 'unsafe-inline'`. Nothing reaches the network.
 *
 * mhchem adds `\ce{…}` for chemistry; copy-tex puts a formula's TeX on the clipboard when a
 * selection that holds one is copied.
 */
import katex from 'katex'
import 'katex/contrib/mhchem'
import 'katex/contrib/copy-tex'
import 'katex/dist/katex.min.css'

/** Drawn formulas by their TeX: a reply draws its blocks again as it grows. */
const drawn = new Map<string, string | null>()
const KEEP = 400

/**
 * A formula as KaTeX's HTML (with MathML for screen readers), or null when it does not parse:
 * the caller shows its source instead. No `\href`, `\url` or `\html…` (trust stays off), and
 * no unbounded macro expansion.
 */
export function renderMath(tex: string, display: boolean): string | null {
  const key = `${display ? 'D' : 'I'}${tex}`
  const kept = drawn.get(key)
  if (kept !== undefined) return kept
  let html: string | null
  try {
    html = katex.renderToString(tex, {
      displayMode: display,
      throwOnError: true,
      output: 'htmlAndMathml',
      trust: false,
      strict: 'ignore',
      maxSize: 20,
      maxExpand: 500,
    })
  } catch {
    html = null
  }
  if (drawn.size >= KEEP) drawn.clear()
  drawn.set(key, html)
  return html
}
