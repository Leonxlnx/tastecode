/**
 * What a command does, in the words a person has for it: "Dev server" for `pnpm dev`, "Tests" for
 * `npx vitest run src/a.test.ts` (`commandName`: only what its own words say beyond doubt). Any other
 * goes by the file or the program it runs (`commandLabel`), so that no list has to show a whole line.
 */

/** Programs that only run the one named after them, with their options. */
const RUNNERS =
  /^(?:npx|pnpx|bunx|uvx|(?:uv|poetry|pipenv) run|pnpm (?:exec|dlx)|yarn (?:exec|dlx)|npm exec|sudo|time|nohup|env(?:\s+-u\s+\S+)*|exec|timeout(?:\s+-\S+)*\s+[\d.]+[smhd]?)\s+/
/** Variables set for it: `CI=1 NAME="a b" npm test`. */
const SETS = /^(?:\w+=(?:"[^"]*"|'[^']*'|\$\([^)]*\)|[^\s"'$]\S*|\$\w+)?\s+)+/
/** The folder or the setting git is told of before its verb. */
const GIT = /^git\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--no-pager)\s+/
const OPTION = /^-{1,2}[\w-]+(?:=\S+)?\s+/
/** The options of a package manager that stand before its script and take a value. */
const SCOPED =
  /^((?:pnpm|npm|yarn|bun)\b)\s+(?:(?:--filter|-F|--prefix|--dir|-C|--cwd|--workspace|-w)(?:=|\s+)\S+|--?[\w-]+)\s+/
const SCRIPT = /^(?:pnpm|npm|yarn|bun)\s+(?:run(?:-script)?\s+)?([\w:.-]+)/
/** Of a script's name (`test:unit`, `dev-server`), what it begins with. */
const SCRIPTS: readonly [RegExp, string][] = [
  [/^(?:dev|start|serve)(?:$|[:.-])/, 'Dev server'],
  [/^preview(?:$|[:.-])/, 'Preview server'],
  [/^(?:build|compile|bundle|package|dist)(?:$|[:.-])/, 'Build'],
  [/^(?:test|tests|e2e|t|coverage)(?:$|[:.-])/, 'Tests'],
  [/^lint(?:$|[:.-])/, 'Lint'],
  [/^(?:typecheck|type-check|types|tsc|check-types)(?:$|[:.-])/, 'Type check'],
  [/^(?:format|fmt|prettier)(?:$|[:.-])/, 'Formatting'],
  [/^(?:i|install|ci|add)$/, 'Installing packages'],
  [/^storybook$/, 'Storybook'],
]
const PROGRAMS: readonly [RegExp, string][] = [
  [
    /^(?:vite|astro|next|nuxt|nuxi|remix|gatsby)(?:\s+(?:dev|serve))?(?:\s+--?\S.*)?$/,
    'Dev server',
  ],
  [/^(?:vite|astro)\s+preview\b/, 'Preview server'],
  [
    /^(?:vite|astro|next|nuxt|nuxi|remix|gatsby|turbo|nx|webpack|rollup|esbuild)\s+build\b/,
    'Build',
  ],
  [/^(?:python3?|py)\s+-m\s+http\.server\b/, 'Local server'],
  [
    /^(?:http-server|live-server|serve|flask\s+run|uvicorn|gunicorn|rails\s+s(?:erver)?)\b/,
    'Local server',
  ],
  [/^(?:vitest|jest|mocha|ava|pytest|playwright\s+test|cypress\s+run|phpunit|rspec)\b/, 'Tests'],
  [/^(?:python3?|py)\s+-m\s+(?:pytest|unittest)\b/, 'Tests'],
  [/^(?:cargo|go|dotnet|swift|mvn|gradle|\.\/gradlew|deno|bun|make|flutter)\s+test\b/, 'Tests'],
  [/^xcodebuild\s+(?:.*\s)?test\b/, 'Tests'],
  [/^(?:cargo|go|dotnet|swift|gradle|\.\/gradlew|docker|flutter)\s+build\b/, 'Build'],
  [/^(?:xcodebuild|make|ninja|webpack|rollup|electron-builder)\b/, 'Build'],
  [/^(?:eslint|oxlint|biome\s+(?:check|lint)|ruff|stylelint|cargo\s+clippy)\b/, 'Lint'],
  [/^(?:tsc|vue-tsc|mypy|pyright)\b/, 'Type check'],
  [/^prettier\b/, 'Formatting'],
  [/^docker(?:\s+|-)compose\s+(?:-\S+\s+)*up\b/, 'Docker services'],
  [/^(?:pip3?|poetry|uv|bundle|composer|brew)\s+install\b/, 'Installing packages'],
  [/^git\s+clone\b/, 'Cloning a repository'],
  [/^gh\s+run\s+watch\b/, 'Watching a GitHub run'],
  [/^(?:sleep|Start-Sleep)\s+[\w\s.-]+$/i, 'Waiting'],
  [/^tail\s+(?:-\S+\s+)*-[a-zA-Z]*[fF]\b/, 'Following a log'],
]
/** What only shapes what is printed: `2>&1 | tail -20`, `> build.log`. */
const PRINTS =
  /\s*(?:\d?>>?\s*(?:&\d|\S+)|\|\s*(?:tail|head|tee|grep|cat|less|Select-(?:Object|String)|Out-\w+)\b[^|;&]*)\s*$/i

/** A loop that sleeps until a file is there, or says something: `until [ -f build.done ]; do sleep
    5; done`, `while (-not (Test-Path build.done)) { Start-Sleep 5 }`. */
const WAITS: readonly RegExp[] = [
  /^until\s+(?:\[\[?|test)\s+-[a-z]\s+(["']?)(?<file>[^"'\s\]]+)\1\s*\]{0,2}\s*;\s*do\s+sleep\b/,
  /^while\s+(?:\[\[?|test)\s+!\s+-[a-z]\s+(["']?)(?<file>[^"'\s\]]+)\1\s*\]{0,2}\s*;\s*do\s+sleep\b/,
  /^until\s+grep\s+(?:-\S+\s+)*(?:"[^"]*"|'[^']*'|\S+)\s+(["']?)(?<file>[^"'\s;]+)\1[^;]*;\s*do\s+sleep\b/,
  /^while\s*\(\s*(?:-not|!)\s*\(?\s*Test-Path\s+(?:-\w+\s+)?(["']?)(?<file>[^"')]+)\1\s*\)*\s*\{\s*(?:Start-Sleep|sleep)\b/i,
]

/** A command without what only shapes what it prints, or where that goes. */
export function withoutPrinting(line: string): string {
  let words = line.trim().replace(/\s*&\s*$/, '')
  for (let next = words.replace(PRINTS, ''); next !== words; next = words.replace(PRINTS, ''))
    words = next
  return words
}

/** As much of a line as says what it does: some carry a whole script. */
const headOf = (line: string) => line.trim().slice(0, 4000)

/** Where a quote that opens at `at` closes; -1 where it doesn't. */
function closing(text: string, at: number): number {
  const quote = text[at]!
  const first = text.indexOf(quote, at + 1)
  if (quote === "'") return first
  // Not at one that is written in the text, unless no other follows: a Windows path may end in "\".
  let close = first
  while (close > 0 && text[close - 1] === '\\') close = text.indexOf(quote, close + 1)
  return close < 0 ? first : close
}

/** The commands of a line one by one, each with those it is piped into: what stands in quotes, in a
    `$(…)` or in a here-document is no command of its own. */
function commandsOf(text: string): string[][] {
  const lines: string[][] = [[]]
  let part = ''
  let inside = 0 // of $(…)
  let groups = 0 // of (…) around commands
  let until = '' // the word a here-document ends with
  const end = (piped = false) => {
    if (part.trim()) lines.at(-1)!.push(part.trim())
    part = ''
    if (!piped) lines.push([])
  }
  for (let at = 0; at < text.length; at++) {
    const one = text[at]!
    const before = text[at - 1] ?? ' '
    const after = text[at + 1] ?? ' '
    if (one === '"' || one === "'") {
      const close = closing(text, at)
      // An apostrophe, or a quote whose end was cut off.
      if (close < 0 && /[^\s=(]/.test(before)) part += one
      else {
        part += text.slice(at, close < 0 ? undefined : close + 1)
        at = close < 0 ? text.length : close
      }
    } else if (one === '\\' && /[\n;|&"']/.test(after)) {
      part += after === '\n' ? ' ' : one + after
      at++
    } else if (inside > 0 || (one === '$' && after === '(')) {
      if (one === '(') inside++
      else if (one === ')') inside--
      else if (one === '$' && after === '(') {
        inside++
        part += one
        at++
      }
      part += text[at]
    } else if (one === '<' && after === '<' && text[at + 2] !== '<') {
      const here = /^<<-?\s*(["']?)([\w.-]+)\1/.exec(text.slice(at, at + 80))
      until = here?.[2] ?? ''
      at += (here?.[0].length ?? 2) - 1
    } else if (one === '\n') {
      if (until) {
        let line = ''
        do {
          const next = text.indexOf('\n', at + 1)
          line = text.slice(at + 1, next < 0 ? undefined : next).trim()
          at = next < 0 ? text.length : next
        } while (at < text.length && line !== until)
        until = ''
      }
      end()
    } else if (one === ';') end()
    else if (one === '|') {
      if (after === '|' || after === '&') at++
      end(after !== '|')
    } else if (one === '&' && before !== '>' && before !== '<' && after !== '>') {
      if (after === '&') at++
      end()
    } else if (one === '{' && /[\s)]/.test(before) && /\s/.test(after)) end()
    else if (one === '}' && /[\s;]/.test(before)) end()
    else if (one === '(' && !part.trim()) groups++
    else if (one === ')' && groups > 0) {
      groups--
      end()
    } else if (one === '#' && !part.trim() && /[\s;]/.test(before)) {
      const next = text.indexOf('\n', at)
      at = next < 0 ? text.length : next - 1
    } else part += one
  }
  end()
  return lines.filter((line) => line.length > 0)
}

/** A command from its program on, without what is set for it and what only starts it. */
function bare(command: string): string {
  let words = command
  for (let last = ''; last !== words;) {
    last = words
    words = words.replace(SETS, '')
    const run = words.replace(RUNNERS, '')
    if (run !== words) for (words = run; OPTION.test(words);) words = words.replace(OPTION, '')
    words = words.replace(SCOPED, '$1 ').replace(GIT, 'git ')
  }
  return words
}

/** `line`: a command as a person would type it (`shownCommand`). */
export function commandName(line: string): string | undefined {
  const all = headOf(line)
  const waits = WAITS.map((one) => one.exec(all)?.groups?.['file']).find(Boolean)
  if (waits) return `Waiting for ${waits.trim().split(/[\\/]/).pop()}`
  const [only, ...others] = commandsOf(withoutPrinting(all))
  if (only?.length !== 1 || others.length > 0) return undefined
  const words = bare(only[0]!)
  const script = SCRIPT.exec(words)?.[1]
  const said = script && SCRIPTS.find(([test]) => test.test(script))?.[1]
  // `pnpm vitest` runs the program of that name.
  const program = words.replace(/^(?:pnpm|yarn|bun)\s+(?:run\s+)?(?=[a-z])/, '')
  const name =
    said ??
    PROGRAMS.find(([test]) => test.test(words))?.[1] ??
    PROGRAMS.find(([test]) => test.test(program))?.[1]
  return name === 'Tests' && /(?:^|\s)(?:--watch|-w|watch)\b/.test(words) ? 'Tests, watching' : name
}

/** Programs that run a file: that file is what a person knows it by. */
const RUNS_FILE =
  /^(?:node|tsx|ts-node|deno|bun|python[\d.]*|py|ruby|php|perl|bash|sh|zsh|pwsh|powershell)$/i
const SHELLS = /^(?:bash|sh|zsh|pwsh|powershell)$/i
/** Their options that code follows and no file, and those that name a file of their own. */
const CODE = /^(?:-|-[a-z]{0,2}[cep]|--eval|--print)$/
const SHELL_CODE = /^(?:-|-[a-z]{0,2}c|-[Cc]ommand)$/
const TAKES = /^(?:-r|--require|--import|--loader|--env-file|-ExecutionPolicy|-X|-W)$/
/** Programs that are nothing without their first word: `git push`, `docker compose`. */
const HAS_VERB =
  /^(?:git|gh|docker|podman|kubectl|helm|cargo|npm|pnpm|yarn|bun|go|dotnet|brew|gcloud|aws|az|terraform|make|vercel|supabase|flutter|swift)$/i
/** What comes before the work of a line, or stands around it. */
const AROUND =
  /^(?:cd|pushd|popd|export|unset|set|source|\.|echo|printf|true|false|:|mkdir|do|done|then|else|fi|esac|test|\[\[?|sleep|wait|exit|break|continue|trap|date|Start-Sleep|Set-Location|Write-(?:Host|Output))(?=\s|$)/i
/** The head of a loop or of a condition that says nothing of the work in it. */
const HEAD =
  /^(?:for|foreach|case|switch|function)\b|^(?:if|elseif|while|until)\s*\(|^while\s+(?:IFS=\S*\s+)?read\b/i
const LOOP = /^(?:while|until)\b(?!\s+(?:IFS=\S*\s+)?read\b)/i
const KEYWORDS = /^(?:(?:do|then|else|if|elif|!)\s+)+/
/** Programs that read, print or tidy up, beside the one the line is about. */
const QUIET =
  /^(?:cat|type|head|tail|ls|dir|find|grep|rg|wc|sort|uniq|cut|tr|jq|tee|sed|awk|xargs|rm|cp|mv|touch|chmod|kill|ps|Get-(?:Content|ChildItem|Item|Process)|(?:Remove|Copy|Move|New)-Item|(?:Select|Where|ForEach|Sort|Measure)-(?:Object|String)|Format-\w+|Out-\w+)$/i
const LABEL_MOST = 40

const unquoted = (word: string) => word.replace(/^["']|["']$/g, '')
const baseOf = (path: string) => unquoted(path).split(/[\\/]/).pop() ?? ''

/** Words and not a command: what an agent wrote of it itself. A sentence begins with a capital, or
    in a script no program is named in; in small letters it has nothing else than words. */
const isProse = (line: string) => {
  const words = line.split(/\s+/)
  const first = words[0]!
  if (/^\p{L}*[^\p{ASCII}\P{L}]/u.test(first)) return !/[|<>$=;\\]|&&|\s--?\w/.test(line)
  if (words.length < 2) return false
  if (/^\p{Lu}[\p{L}'\u2019]*[,:]?$/u.test(first)) return true
  return (
    words.every((word) => /^\(?\p{L}[\p{L}'\u2019]*[,.:)]?$/u.test(word)) &&
    !HAS_VERB.test(first) &&
    !RUNS_FILE.test(first)
  )
}

/** The file or the program one command runs: "shoot.mjs" for `node scripts/shoot.mjs --all`; nothing
    where that is code of its own. */
function programOf(command: string): string {
  const words = bare(command).match(/(?:"[^"]*"|'[^']*'|[^\s"'])+|\S/g)
  if (!words) return ''
  const program = baseOf(words[0]!).replace(/\.(?:exe|cmd|bat)$/i, '')
  if (!/^[\w][\w.+-]*$/.test(program)) return ''
  const rest = words.slice(1)
  if (RUNS_FILE.test(program)) {
    if (/^(?:deno|bun)$/i.test(program) && rest[0] === 'run') rest.shift()
    const shell = SHELLS.test(program)
    for (let at = 0; at < rest.length; at++) {
      const word = rest[at]!
      if ((shell ? SHELL_CODE : CODE).test(word)) {
        const code = unquoted(rest.slice(at + 1).join(' '))
        return shell && code ? commandLabel(code) : ''
      }
      if (word === '-m') return rest[at + 1] ?? ''
      if (TAKES.test(word)) at++
      else if (!word.startsWith('-') && !/^[\d<>]/.test(word)) return baseOf(word)
    }
    return ''
  }
  const verb = rest.find((word) => !word.startsWith('-'))
  return HAS_VERB.test(program) && verb && /^[a-z][\w:-]*$/i.test(verb)
    ? `${program} ${verb}`
    : program
}

/** What a line does, each with those it is piped into, without what stands around that; and whether
    it goes round until something is so. */
function workOf(line: string): { work: string[][]; loops: boolean } {
  let loops = false
  let asks = false
  const work = commandsOf(line).flatMap((stages) => {
    const first = stages[0]!
    if (/^do\b/.test(first)) asks = false
    if (LOOP.test(first)) {
      loops = true
      asks = !HEAD.test(first)
    }
    if (asks) return []
    const does = stages
      .filter((stage) => !HEAD.test(stage))
      .map((stage) => stage.replace(KEYWORDS, ''))
      .filter((stage) => !AROUND.test(stage))
    return does.length > 0 ? [does] : []
  })
  return { work, loops }
}

const lower = (name: string) => name[0]!.toLowerCase() + name.slice(1)

/** What a command goes by in a list, in a few words and never as its whole line. */
export function commandLabel(line: string): string {
  const all = headOf(line)
  const named = commandName(all)
  if (named) return named
  if (isProse(all)) return all
  const { work, loops } = workOf(all)
  if (work.length === 0 && loops) return 'Waiting'
  // A line of several: what of it has a name, else the last of them, which the others lead to.
  const names = [...new Set(work.map((stages) => stages.map(commandName).find(Boolean)))].filter(
    (name) => name !== undefined,
  )
  if (names[0]) return names[1] ? `${names[0]} and ${lower(names[1])}` : names[0]
  const loud = (program: string) => !QUIET.test(program)
  const programs = work.flatMap((stages) => {
    const run = stages.map(programOf).filter(Boolean)
    return run.find(loud) ?? run[0] ?? []
  })
  const label = programs.findLast(loud) ?? programs[0]
  return label && label.length <= LABEL_MOST ? label : 'Script'
}

/** What an agent at work is on: "Running tests", "Installing packages", "Running shoot.mjs". */
export function commandDoing(line: string): string {
  const label = commandLabel(line)
  if (label === 'Script') return 'Running a script'
  // By its agent's own words.
  if (label === line.trim() && /^(?:\p{Lu}\p{L}*[\s,:]|[^\p{ASCII}])/u.test(label)) return label
  // By a file or a program, whose letters stay as they are.
  if (label === line.trim() || !/^[A-Z][a-z]+(?:[\s,]|$)/.test(label)) return `Running ${label}`
  return /^[A-Z][a-z]+ing\b/.test(label) ? label : `Running ${lower(label)}`
}
