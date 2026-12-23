/**
 * The page a command serves: the local address a dev server prints as it starts ("Local:
 * http://localhost:5173/"), for the row of the command to open. An address in an error, in a
 * file or a commit it prints (cat, git), or one it asks something of (curl), is no page to open.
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
/** Programs that serve nothing, whatever address they print: it is in a file, a listing or a
    commit, in what a server answered, or in the words they were given. */
const SERVES_NOTHING = new Set(
  [
    'cat bat batcat less more head tail tac nl type sed awk gawk cut tr sort uniq wc diff jq yq',
    'get-content gc strings grep egrep fgrep zgrep rg ag ack findstr select-string sls',
    'ls dir find fd tree stat file get-childitem gci git gh',
    'curl wget http https xh iwr irm invoke-webrequest invoke-restmethod ping ab wrk k6 lighthouse',
    'echo printf write-output write-host',
    'cd pushd popd pwd set-location sleep start-sleep export set test [ mkdir cp mv rm touch',
    'for done fi true false',
  ].flatMap((line) => line.split(' ')),
)
const SHELL = /^(?:bash|sh|zsh|dash|fish|pwsh|powershell|cmd)$/
/** What a shell is told to run: `bash -lc "…"`, `powershell -Command "…"`, `cmd /c …`. */
const TOLD = /\s(?:-[a-z]*c|-command|\/c)\s+(\S[\s\S]*)$/i
/** What stands before a program: a bracket, a variable for it, a word that runs what follows. */
const BEFORE =
  /^(?:[\s(){}!]|\w+=(?:"[^"]*"|'[^']*'|[^\s"']*)\s|(?:sudo|command|exec|env|time|nohup|do|then|else|if|while|until)\s)+/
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

/** The commands of a line: apart at a line's end, `;`, `&` and `|`, but not inside quotes. */
function* commandsOf(line: string): Generator<string> {
  let quote = ''
  let from = 0
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at]!
    if (char === '\\' && quote !== "'") at += 1
    else if (quote) quote = char === quote ? '' : quote
    else if (char === '"' || char === "'") quote = char
    // `2>&1` and `&>log` say where the output goes.
    else if (
      /[\n;|]/.test(char) ||
      (char === '&' && line[at - 1] !== '>' && line[at + 1] !== '>')
    ) {
      yield line.slice(from, at)
      from = at + 1
    }
  }
  yield line.slice(from)
}

/** The program a command starts, by its bare name. */
function programOf(command: string): string {
  const [, double, single, plain] = /^(?:"([^"]*)"|'([^']*)'|([^\s"']+))/.exec(command) ?? []
  const file = double ?? single ?? plain ?? ''
  return file
    .slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1)
    .replace(/\)+$|\.exe$/i, '')
    .toLowerCase()
}

/** What a shell is told to run, without the quotes around it. */
function unquoted(told: string): string {
  const quote = told[0]!
  if (quote !== '"' && quote !== "'") return told
  const end = told.lastIndexOf(quote)
  return told.slice(1, end > 0 ? end : undefined).replaceAll(`\\${quote}`, quote)
}

/** Whether a command starts anything that could serve a page. */
function mayServe(command: string): boolean {
  for (const one of commandsOf(command)) {
    const line = one.replace(BEFORE, '')
    const program = programOf(line)
    if (!program || SERVES_NOTHING.has(program) || /^(?:#|\$env:)/.test(program)) continue
    const told = SHELL.test(program) ? TOLD.exec(line)?.[1] : undefined
    if (told === undefined || mayServe(unquoted(told))) return true
  }
  return false
}

/** The address a command's output gives for what it serves: the last server's, as it said it
    first (Vite's "/__inspect/" comes after the page itself). */
export function servedPage(command: string | undefined, output: string): string | undefined {
  // Asked again each time a command prints something: most print no address at all.
  if (!output.includes('://') || (command && !mayServe(command))) return undefined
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
