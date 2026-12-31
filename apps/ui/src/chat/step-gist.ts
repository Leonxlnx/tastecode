/**
 * What a command does, in the words its line in the chat has for it.
 *
 * A chat is read by people who want to follow the work, not the shell. Many agents look at files
 * and search through them with commands, and a line like `Get-ChildItem -Recurse -Filter
 * '*.test.tsx' src/panel | Select-Object -ExpandProperty FullName` tells them nothing. So a
 * command that only looks is said as what it looks at ("Read Tasks.tsx", "Search useTasks in
 * src"), any other by its first useful words, without what its output is then put through. The
 * whole command is one press away, and every card that asks for a yes shows it as it is.
 *
 * Told by the command itself (command-words.ts has taken shells and their setup off it by then),
 * never by which agent ran it. What is not understood for certain is a command that runs.
 */
import { firstWords } from './step-text'

export type Gist = {
  /** `read`, `search`, `list`: it only looks. */
  does: 'read' | 'search' | 'list' | 'run'
  /** What it does that to; '' where the verb says it all. */
  object: string
  /** The files it reads, for a count of them. */
  files?: string[]
}

/** How much of a command is looked at. */
const LOOKED_AT = 600
/** The longest object of a line. */
const MOST = 72

type Part = { words: string[]; from: number; to: number }

/** The statements of a command line, each as the parts of its pipe, each as its words without
    quotes; a script block (`Where-Object { $_.Length -gt 1 }`) is one word. Undefined where it does
    more than run programs in a row (a loop, a value worked out first, a text typed in): such a one
    is only told by its start. */
function statementsOf(line: string): Part[][] | undefined {
  const all: Part[][] = []
  let pipe: Part[] = []
  let words: string[] = []
  let word: string | undefined
  let from = -1
  const endWord = () => {
    if (word !== undefined) words.push(word)
    word = undefined
  }
  const endPart = (to: number) => {
    endWord()
    if (words.length > 0) pipe.push({ words, from, to })
    words = []
    from = -1
  }
  const endStatement = (to: number) => {
    endPart(to)
    if (pipe.length > 0) all.push(pipe)
    pipe = []
  }
  for (let at = 0; at < line.length; at++) {
    const char = line[at]!
    if (/\s/.test(char)) {
      endWord()
      continue
    }
    if (char === ';' || char === '&' || char === '|') {
      const twice = line[at + 1] === char
      if (char === '&' && !twice) {
        // `2>&1` is part of its word; `&` alone starts something in the background.
        if (word?.endsWith('>')) {
          word += char
          continue
        }
        return undefined
      }
      if (char === '|' && !twice) endPart(at)
      else endStatement(at)
      if (twice) at++
      continue
    }
    if (from < 0) from = at
    if (char === '"' || char === "'") {
      const end = closing(line, at, char)
      if (end < 0) return undefined
      const inner = line.slice(at + 1, end)
      if (char === '"' && /\$\(|`/.test(inner)) return undefined
      word = (word ?? '') + inner
      at = end
      continue
    }
    // Only as a word of its own after a program: `{ a; b; }` and `${x}` are something else.
    if (char === '{' && word === undefined && words.length > 0) {
      const end = line.indexOf('}', at)
      if (end < 0 || /[({`]/.test(line.slice(at + 1, end))) return undefined
      word = line.slice(at, end + 1)
      at = end
      continue
    }
    if (/[(){}`]/.test(char) || (char === '<' && line[at + 1] === '<')) return undefined
    word = (word ?? '') + char
  }
  endStatement(line.length)
  return all
}

/** Where a quote ends: a backslash or a second one after it leaves it open. */
function closing(line: string, from: number, quote: string): number {
  for (let at = from + 1; at < line.length; at++) {
    if (line[at] === '\\' && quote === '"') at++
    else if (line[at] === quote) {
      if (line[at + 1] !== quote) return at
      at++
    }
  }
  return -1
}

/** Programs that only print something, wait, or go to a folder: a line is told by the others. */
const SAYS = /^(?:echo|printf|write-(?:host|output)|cd|set-location|pwd|true|sleep|start-sleep)$/i
const READS = /^(?:cat|bat|type|get-content|gc|head|tail|less|more|nl)$/i
const SEARCHES = /^(?:rg|grep|egrep|fgrep|ag|ack|findstr|select-string|sls)$/i
const LISTS = /^(?:ls|dir|ll|tree|get-childitem|gci|fd|find)$/i
/** What output can go through without anything done with it: programs that pick from it, order it or
    count it. */
const PICKS =
  /^(?:head|tail|sort|uniq|wc|cut|tr|nl|cat|bat|column|less|more|jq|rg|grep|egrep|fgrep|findstr|select-string|sls|select-object|select|where-object|where|sort-object|measure-object|measure|group-object|convertfrom-json|format-(?:table|list|wide)|ft|fl|out-(?:string|host))$/i
/** And where it is only kept or dropped. */
const KEEPS = /^(?:tee|tee-object|out-null|out-file|set-clipboard|clip)$/i

/** Whether a part of a pipe only picks from what comes: not `sort -o a.txt`, not
    `Where-Object { Remove-Item $_ }`. */
function onlyPicks(words: string[]): boolean {
  const [first = '', ...rest] = words
  const program = nameOf(first).replace(/\.exe$/i, '')
  // `ForEach-Object { $_.FullName }`, `sed -n '1,40p'`
  if (/^(?:foreach-object|%)$/i.test(program))
    return /^\{\s*\$_(?:\.\w+)*\s*\}$/.test(rest.join(' '))
  if (/^sed$/i.test(program)) return rest[0] === '-n' && PRINTS.test(rest[1] ?? '')
  if (!PICKS.test(program)) return false
  return !rest.some(
    (word) =>
      /^(?:-o|--output(?:=.*)?)$/.test(word) ||
      (word.startsWith('{') &&
        /[;=|&]|(?:^|\s)[a-z]+-[a-z]+/i.test(word.slice(1).replace(/'[^']*'|"[^"]*"/g, ''))),
  )
}
/** The lines `sed -n` prints, and nothing else it can be told to do. */
const PRINTS = /^[\d,$;\sp]+$/

/** Flags of theirs that have a value of their own after them. */
const TAKES = {
  read: /^-(?:n|c|totalcount|tail|head|first|last|encoding|readcount|delimiter)$/i,
  search:
    /^(?:-(?:A|B|C|m|g|t|T|f|d|j|M|r|context|include|exclude|encoding)|--(?:glob|iglob|type|type-not|max-count|context|after-context|before-context|max-columns|sort|include|exclude|exclude-dir))$/,
  list: /^-(?:depth|maxdepth|mindepth|filter|include|exclude|name|iname|path|type|L|I|not|newer|size|mtime)$/i,
}
/** Where something is written or done with what is found: more than a look. */
const ACTS =
  /^(?:-exec|-execdir|-delete|-ok|-okdir|-f(?:print0?|printf|ls)|-[xX]|--exec(?:-batch)?(?:=.*)?|-i(?:\..*)?|--in-place(?:=.*)?|--replace(?:=.*)?|-r)$/

const isFlag = (word: string) => /^-{1,2}[A-Za-z0-9]/.test(word)
/** `> out.txt`, `2>&1`, `2>/dev/null`: where its output goes. */
const GOES = /^(?:\d|&|\*)?>{1,2}/

/** The same at a command's end, where nobody reads it. */
const NOWHERE = /(?:\s+(?:\d|&|\*)?>{1,2}\s*(?:&\d|\/dev\/null|\$null|nul))+\s*$/i

/** A command's words without where its output goes; undefined where it goes to a file. */
function withoutOutput(words: string[]): string[] | undefined {
  const kept: string[] = []
  for (let at = 0; at < words.length; at++) {
    const word = words[at]!
    const goes = GOES.exec(word)?.[0]
    if (!goes) {
      kept.push(word)
      continue
    }
    const to = word.slice(goes.length) || (words[++at] ?? '')
    if (!/^(?:&\d|\/dev\/null|\$null|nul)$/i.test(to)) return undefined
  }
  return kept
}

/** What stands after a program's name, apart from its flags and their values. */
const argumentsOf = (words: string[], takes: RegExp) =>
  words.filter((word, at) => !isFlag(word) && !takes.test(words[at - 1] ?? ''))

const nameOf = (path: string) =>
  path
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() || path
const isHere = (path: string) => /^\.?[\\/]?\*?$/.test(path)
/** Where it looked, as the end of a line: nothing for the project itself. */
const placed = (paths: string[]) => {
  const named = paths.filter((path) => !isHere(path)).map(nameOf)
  return named.length === 0 || named.length > 2 ? '' : ` in ${named.join(' and ')}`
}

/** What one program of a line looks at; undefined for one that does more, or is not known. */
function lookOf(words: string[]): Gist | undefined {
  const [first = '', ...rest] = words
  const program = nameOf(first).replace(/\.exe$/i, '')
  // `git grep`, `git ls-files`: the same looks, through Git.
  if (program === 'git' && rest[0] === 'grep') return lookOf(rest)
  if (program === 'git' && rest[0] === 'ls-files') return { does: 'list', object: '' }
  if (/^sed$/i.test(program)) {
    // `sed -n '1,80p' file` reads some lines of it; any other sed changes something.
    if (rest[0] !== '-n' || !PRINTS.test(rest[1] ?? '')) return undefined
    return readOf(rest.slice(2))
  }
  if (READS.test(program)) return readOf(argumentsOf(rest, TAKES.read))
  if (SEARCHES.test(program)) {
    if (program === 'rg' && rest.includes('--files'))
      return { does: 'list', object: placed(argumentsOf(rest, TAKES.search)).slice(1) }
    if (program === 'rg' ? rest.some((word) => /^(?:-r|--replace)/.test(word)) : false)
      return undefined
    const named = rest.findIndex((word) => /^(?:-e|--regexp|-pattern)$/i.test(word))
    const said = argumentsOf(rest, TAKES.search).filter((word) => word !== rest[named + 1])
    const pattern = named < 0 ? said.shift() : rest[named + 1]
    if (!pattern) return undefined
    return { does: 'search', object: `${firstWords(pattern, 48)}${placed(said)}` }
  }
  if (LISTS.test(program)) {
    if (rest.some((word) => ACTS.test(word))) return undefined
    const wanted = rest.findIndex((word) => /^-(?:filter|include|name|iname)$/i.test(word))
    const what = wanted < 0 ? '' : (rest[wanted + 1] ?? '')
    const where = placed(
      argumentsOf(rest, TAKES.list).filter((word) => word !== '(' && word !== '!'),
    )
    return { does: 'list', object: what ? `${what}${where}` : where.replace(/^ in /, 'in ') }
  }
  return undefined
}

/** `said`: a file read in two pieces is one file. */
function readOf(said: string[]): Gist | undefined {
  const files = [...new Set(said)]
  if (files.length === 0) return undefined
  return {
    does: 'read',
    object: files.length > 3 ? `${files.length} files` : files.map(nameOf).join(', '),
    files,
  }
}

/** Programs whose next word says what they do ("git status", "pnpm build"). */
const HAS_COMMANDS =
  /^(?:git|gh|npm|npx|pnpm|yarn|bun|deno|cargo|go|docker|kubectl|dotnet|make|just|uv|pip|pip3|brew|apt|winget|gradle|mvn|swift|terraform|turbo)$/i
/** One statement among others: its program, and what that is told to do. */
function shortOf(words: string[]): string {
  const [first = '', ...rest] = words
  const program = nameOf(first).replace(/\.exe$/i, '')
  if (HAS_COMMANDS.test(program)) {
    const told = rest.find((word) => /^[a-z][\w:.-]*$/i.test(word))
    return told ? `${program} ${told}` : program
  }
  const on = rest.find((word) => !isFlag(word) && !word.startsWith('{'))
  return on ? `${program} ${nameOf(on)}` : program
}

/** The parts of a pipe that do something with what comes out of its first ("git apply", "xargs rm"):
    a line that leaves them out would say less than what happens. */
const actsOf = (pipe: Part[]) =>
  pipe
    .slice(1)
    .filter(({ words }) => !onlyPicks(words) && !KEEPS.test(nameOf(words[0]!)))
    .map(({ words }) => ` | ${shortOf(words)}`)
    .join('')

const kept = new Map<string, Gist>()
const KEPT = 500

/** What a command (one line, as its row has it) does. */
export function gistOf(command: string): Gist {
  // A running command's row is made again each time it prints something.
  const known = kept.get(command)
  if (known) return known
  const found = workOut(command)
  if (kept.size >= KEPT) kept.clear()
  kept.set(command, found)
  return found
}

/** A program given to an interpreter with the command itself (`node -e "…"`, `python - <<EOF`): its
    code is no name for it. */
const TYPED =
  /^(?:"[^"]*[\\/])?(python[\d.]*|py|node|bun|deno|ruby|perl|php)(?:\.exe)?"?\s+(?:-|-c|-e|-p|-pe|--eval|--print|eval)(?=\s|$)/i

/** A line up to what its output is first put through; `…` where something is. */
function beforePipe(line: string): string {
  let quote = ''
  let deep = 0
  for (let at = 0; at < line.length; at++) {
    const char = line[at]!
    if (quote) {
      if (char === quote) quote = ''
    } else if (char === '"' || char === "'") quote = char
    else if (/[({]/.test(char)) deep++
    else if (/[)}]/.test(char)) deep--
    else if (char === '|' && deep === 0) {
      if (line[at + 1] === '|') at++
      else return at === 0 ? line : `${line.slice(0, at).trim()} …`
    }
  }
  return line
}

function workOut(command: string): Gist {
  const more = command.endsWith(' …')
  const line = command.replace(/ ?…$/, '').slice(0, LOOKED_AT).trim()
  const typed = TYPED.exec(line)?.[1]
  if (typed) return { does: 'run', object: `${typed.toLowerCase()} script` }
  const whole = (words: string) => (more && !words.endsWith('…') ? `${words} …` : words)
  const start: Gist = { does: 'run', object: whole(firstWords(line, MOST)) }
  const statements = statementsOf(line)
  // More than its first line, or what it was cut to: what follows may do anything.
  if (!statements || more) return { does: 'run', object: whole(firstWords(beforePipe(line), MOST)) }
  if (statements.length === 0) return start
  // `echo x > a.txt` writes a file, `echo y | program` runs one.
  const doing = statements.filter(
    (pipe) =>
      pipe.length > 1 || !SAYS.test(nameOf(pipe[0]!.words[0]!)) || !withoutOutput(pipe[0]!.words),
  )
  if (doing.length === 0) return start
  const looks = doing.map((pipe) => {
    const words = pipe.map((part) => withoutOutput(part.words))
    // `xargs rm`, `git apply`, `Remove-Item`: what comes out of a look can be put to work.
    if (words.some((part, at) => !part || (at > 0 && !onlyPicks(part)))) return undefined
    return lookOf(words[0]!)
  })
  const [first] = looks
  if (first && looks.every((look) => look?.does === first.does)) {
    const files = looks.flatMap((look) => look!.files ?? [])
    if (first.does === 'read') return readOf(files) ?? start
    if (looks.length === 1) return first
    const objects = [...new Set(looks.map((look) => look!.object).filter(Boolean))]
    return { does: first.does, object: firstWords(objects.join(', '), MOST) }
  }
  if (doing.length === 1) {
    const [part] = doing[0]!
    // Said as it was typed, up to where its output goes.
    const said = line.slice(part!.from, part!.to).replace(NOWHERE, '')
    const acts = actsOf(doing[0]!)
    return { does: 'run', object: `${firstWords(said, acts ? 40 : MOST)}${acts}` }
  }
  const names = [...new Set(doing.map((pipe) => shortOf(pipe[0]!.words) + actsOf(pipe)))]
  return {
    does: 'run',
    object: names.length > 3 ? `${names.slice(0, 3).join(', ')} and more` : names.join(', '),
  }
}
