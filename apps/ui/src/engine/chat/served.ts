/**
 * The page a command serves: the local address a dev server prints as it starts ("Local:
 * http://localhost:5173/"), for the row of the command to open. An address in an error, or one
 * a command asks something of (curl), is no page to open.
 */
import { isLoopbackHostname } from '../lib/browser-url'

/** A server says its address as it starts, and again as it starts over: of a long output, its
    start and its end are read. */
const HEAD = 24_000
const TAIL = 12_000

const ADDRESS = /https?:\/\/[^\s'"`<>()|\\]+/gi
/** Words of a line that says where something is served. */
const SAYS =
  /\b(?:local|loopback|listening|listens|running|started|starting|ready|serving|served|available|server|open|visit|preview|url)\b/i
const WRONG =
  /\b(?:error|failed|failure|refused|ECONN\w+|EADDR\w+|cannot|can't|could not|unable|timed? ?out)\b/i
/** Commands that ask a server for something: what they print are its answers. */
const ASKS = /^\s*(?:curl|wget|https?|xh|iwr|irm|invoke-\w+|ping|ab|wrk|k6|lighthouse)(?:\.exe)?\s/i
/** The colours of a terminal, which stand inside an address too (Vite prints its port bold). */
// oxlint-disable-next-line no-control-regex -- a terminal's codes are control characters.
const COLOURS = /\u001b\[[\d;]*m/g

/** An address as a page of this computer: with a port, or a name of its own (app.localhost). */
function pageAt(text: string): URL | undefined {
  // Every interface is where a server listens, and no place to go to.
  const plain = text
    .replace(/[.,;:!?*_\]}]+$/, '')
    .replace(/\/\/(?:0\.0\.0\.0|\[::\])/, '//localhost')
  if (!URL.canParse(plain)) return undefined
  const url = new URL(plain)
  if (!isLoopbackHostname(url.hostname)) return undefined
  return url.port || url.hostname.endsWith('.localhost') ? url : undefined
}

/** The address a command's output gives for what it serves: the last server's, as it said it
    first (Vite's "/__inspect/" comes after the page itself). */
export function servedPage(command: string | undefined, output: string): string | undefined {
  // Asked again each time a command prints something: most print no address at all.
  if (!output.includes('://') || ASKS.test(command ?? '')) return undefined
  const read =
    output.length > HEAD + TAIL ? `${output.slice(0, HEAD)}\n${output.slice(-TAIL)}` : output
  const pages = new Map<string, string>()
  let last: string | undefined
  for (const line of read.split('\n')) {
    if (!line.includes('://')) continue
    const said = line.replace(COLOURS, '')
    if (WRONG.test(said)) continue
    for (const [address] of said.matchAll(ADDRESS)) {
      const page = pageAt(address)
      if (!page || !(SAYS.test(said.replace(address, ' ')) || said.trim() === address)) continue
      if (!pages.has(page.host)) pages.set(page.host, page.href)
      last = page.host
    }
  }
  return last && pages.get(last)
}
