/**
 * A command in the words a person would type.
 *
 * Agents run a command through a shell and write the whole of it down: the shell's own path and
 * options, the folder to go to first, variables, the project's folder in front of every file. A
 * line of a chat has room for a few words, and those were `C:\Program Files\…\pwsh.exe -Command`.
 * Every place that names a command in one line asks here (rows, the line of a running turn, the
 * Tasks tab, what waits in the sidebar); the whole command stays in the row's hint, in the opened
 * row, and on every card that asks for a yes.
 *
 * It is told by how the command is written, never by which agent ran it. Anything not understood
 * stays as it came.
 */

/** How much of a command is read for its line: a longer one is told by its start. */
const READ = 20_000
/** Shells inside shells (`cmd /c pwsh -Command "bash -lc …"`), and lines of preparation. */
const DEEP = 6
const MOST_SETUP = 40

const POSIX = /^(?:ba|z|da|k|fi|a)?sh$/
const POWERSHELL = /^(?:pwsh(?:-preview)?|powershell)$/
/** A shell by its full path with a space in it and no quotes around it: a list of arguments that
    was joined to one text (`C:\Program Files\PowerShell\7\pwsh.exe -Command …`). */
const BARE_PATH =
  /^(?:[a-z]:|\/)[^"'|;&<>\n]*?[\\/](?:pwsh(?:-preview)?|powershell|cmd|(?:ba|z|da|k|fi|a)?sh)(?:\.exe)?(?=\s|$)/i
/** PowerShell's options that take a value of their own, any start of which it takes for them. */
const TAKES_VALUE = [
  'executionpolicy',
  'windowstyle',
  'outputformat',
  'inputformat',
  'version',
  'configurationname',
  'configurationfile',
  'custompipename',
  'workingdirectory',
  'settingsfile',
  'psconsolefile',
]
/** Where a command of a line ends and the next begins. */
const NEXT = /^\s*(?:&&|;|\r?\n)\s*/

type Word = { text: string; from: number; end: number; quoted: boolean }

/** What is only itself in a word, by the quotes around it: taken as one piece, not by letters. */
const PLAIN = { '': /[^\s;|&<>'"\\]+/y, "'": /[^']+/y, '"': /[^"\\`]+/y }
function plainAt(line: string, at: number, quote: keyof typeof PLAIN): string {
  const find = PLAIN[quote]
  find.lastIndex = at
  return find.exec(line)?.[0] ?? ''
}

/**
 * The word at a place of a line, without its quotes, however they are written: one kind inside
 * the other, escaped by a backslash, a backtick or by being doubled, or pieces put together
 * (`'it'"'"'s'`). A quote that never closes (the text was cut) goes to the end.
 */
function wordAt(line: string, at: number): Word | undefined {
  let i = at
  while (i < line.length && /\s/.test(line[i]!)) i += 1
  if (i >= line.length) return undefined
  const from = i
  let text = ''
  let quoted = false
  while (i < line.length) {
    const piece = plainAt(line, i, '')
    text += piece
    i += piece.length
    if (i >= line.length) break
    const char = line[i]!
    const next = line[i + 1] ?? ''
    if (/[\s;|&<>]/.test(char)) break
    if (char === "'" || char === '"') {
      quoted = true
      i += 1
      while (i < line.length) {
        const plain = plainAt(line, i, char)
        text += plain
        i += plain.length
        if (i >= line.length) break
        const inner = line[i]!
        const after = line[i + 1] ?? ''
        if (inner === char && after === char) i += 1
        else if (inner === char) break
        else if (char === '"' && inner === '\\' && /["\\$`]/.test(after)) i += 1
        else if (char === '"' && inner === '`' && after === '"') i += 1
        text += line[i]
        i += 1
      }
      i += 1
    } else if (char === '\\' && /[\s'"$`()&|;<>]/.test(next)) {
      text += next
      i += 2
    } else {
      text += char
      i += 1
    }
  }
  return { text, from, end: Math.min(i, line.length), quoted }
}

/** A program by its bare name: `C:\…\pwsh.exe` is "pwsh". */
const programName = (path: string) =>
  path
    .slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
    .replace(/\.exe$/i, '')
    .toLowerCase()

/** What stands after a shell's `-c`: one quoted text, or all the rest as it is. */
function toldAt(line: string, at: number): string | undefined {
  const rest = line.slice(at).trim()
  // `-`: what is typed into it, which is not told here.
  if (!rest || rest === '-') return undefined
  if (!/^['"]/.test(rest)) return rest
  const word = wordAt(rest, 0)!
  const after = rest.slice(word.end).trim()
  if (!after) return word.text.trim() || undefined
  // Quotes around a program alone (`"C:\my tools\x.exe" --all`): the rest is its own.
  if (!/\s/.test(word.text) || /^[^;|&]*\.(?:exe|cmd|bat|ps1)$/i.test(word.text)) return rest
  // What the outer line does with what is printed belongs to it; names given to it do not.
  return /^(?:\d?>|[|<&;])/.test(after) ? `${word.text.trim()} ${after}` : word.text.trim()
}

/** `-EncodedCommand`: the script as base64 of UTF-16, of a cut one as much as there is. */
function decoded(text: string): string | undefined {
  const code = /^[A-Za-z0-9+/]+/.exec(text)?.[0] ?? ''
  let bytes: string
  try {
    bytes = atob(code.slice(0, code.length - (code.length % 4 === 1 ? 1 : 0)))
  } catch {
    return undefined
  }
  let script = ''
  for (let i = 0; i + 1 < bytes.length; i += 2)
    script += String.fromCharCode(bytes.charCodeAt(i) + bytes.charCodeAt(i + 1) * 256)
  // oxlint-disable-next-line no-control-regex -- bytes that are no text show themselves by these.
  return script.trim() && !/[\u0000-\u0008\u000e-\u001f\ufffd]/.test(script)
    ? script.trim()
    : undefined
}

function toldPosix(line: string, from: number): string | undefined {
  const typed = /^\s*(?:-\w*\s+)*<<-?\s*(['"]?)(\w+)\1[^\n]*\n([\s\S]*)$/.exec(line.slice(from))
  if (typed) return typed[3]!.replace(new RegExp(`\\n\\s*${typed[2]}\\s*$`), '')
  let at = from
  for (;;) {
    const word = wordAt(line, at)
    if (!word || !/^[-+]/.test(word.text) || word.text === '--') return undefined
    at = word.end
    if (/^-[a-z]*c[a-z]*$/i.test(word.text)) return toldAt(line, at)
    if (/^(?:[-+][oO]|--(?:rcfile|init-file))$/.test(word.text)) at = wordAt(line, at)?.end ?? at
  }
}

function toldPowerShell(line: string, from: number): string | undefined {
  let at = from
  for (;;) {
    const word = wordAt(line, at)
    if (!word) return undefined
    // No option: the script itself (or a script's file).
    if (!/^[-/]/.test(word.text)) return line.slice(word.from).trim() || undefined
    const flag = word.text.replace(/^(?:--|[-/])/, '').toLowerCase()
    at = word.end
    if (!flag) return undefined
    if ('command'.startsWith(flag)) return toldAt(line, at)
    if ('file'.startsWith(flag)) return line.slice(at).trim() || undefined
    if (flag === 'ec' || (flag !== 'ex' && 'encodedcommand'.startsWith(flag)))
      return decoded(wordAt(line, at)?.text ?? '')
    if (flag === 'ep' || flag === 'exec' || TAKES_VALUE.some((one) => one.startsWith(flag)))
      if (flag !== 'i') at = wordAt(line, at)?.end ?? at
  }
}

function toldCmd(line: string, from: number): string | undefined {
  let at = from
  for (;;) {
    const word = wordAt(line, at)
    if (!word || !word.text.startsWith('/')) return undefined
    at = word.end
    if (!/^\/{1,2}[ck]$/i.test(word.text)) continue
    const rest = line.slice(at).trim()
    // cmd takes off the first and the last quote and leaves those between them.
    const [, inside] = /^"([\s\S]*)"$/.exec(rest) ?? []
    if (inside === undefined || !/["&|]/.test(inside)) return toldAt(line, at)
    return /^[^"]*\.(?:exe|cmd|bat)"/i.test(inside) ? rest : inside.trim()
  }
}

/** What the shell at the start of a line is told to run; undefined where the line starts none. */
function told(line: string): string | undefined {
  const lead = /^\s*(?:&\s*|exec\s+|(?:\/usr\/bin\/)?env\s+(?=\S*sh\s))?/.exec(line)![0].length
  const bare = BARE_PATH.exec(line.slice(lead))?.[0]
  const word = bare ? undefined : wordAt(line, lead)
  const program = programName(bare ?? word?.text ?? '')
  const from = bare ? lead + bare.length : (word?.end ?? 0)
  if (POSIX.test(program)) return toldPosix(line, from)
  if (POWERSHELL.test(program)) return toldPowerShell(line, from)
  return program === 'cmd' ? toldCmd(line, from) : undefined
}

/** What a command runs, without the shells it is run through: all its lines, nothing left out. */
export function scriptOf(command: string): string {
  let script = command.slice(0, READ).trim()
  for (let deep = 0; deep < DEEP; deep += 1) {
    const inner = told(script)
    if (!inner) break
    script = inner
  }
  return script
}

const slashes = (path: string) => path.replace(/[\\/]+/g, '/').replace(/\/$/, '')

/** Whether a folder is the project's, or one in it. */
function inProject(folder: string, cwd: string): boolean {
  if (!folder || /^[~$%-]/.test(folder)) return false
  const path = slashes(folder)
  if (!/^(?:[a-z]:|\/|\\)/i.test(folder)) return !path.split('/').includes('..')
  return cwd !== '' && withoutProject(path, cwd) !== path
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Finds a project's folder in a command, however its slashes are written, on Windows also as
    Git Bash and WSL name it; made once for each folder. */
let finder: { cwd: string; find: RegExp } | undefined
function finderOf(cwd: string): RegExp | undefined {
  if (finder?.cwd === cwd) return finder.find
  const parts = slashes(cwd).split('/')
  // The disk's own root is in front of everything.
  if (parts.length < 2 || !parts.at(-1)) return undefined
  const drive = /^([a-z]):$/i.exec(parts[0]!)?.[1]
  const root = drive ? `(?:${drive}:|(?:/mnt|/cygdrive)?/${drive})` : escaped(parts[0]!)
  const folder = [root, ...parts.slice(1).map(escaped)].join(String.raw`[\\/]+`)
  const find = new RegExp(
    String.raw`(?<![\p{L}\p{N}_.\\/:\-])(["']?)${folder}(?:[\\/]+([^\s"'\x60;|&<>,)]*)|(?![\p{L}\p{N}_.\-]))\1`,
    drive ? 'giu' : 'gu',
  )
  finder = { cwd, find }
  return find
}

/** A path that reads the same without quotes around it. */
const NEEDS_NO_QUOTES = /^[\p{L}\p{N}_./\\@+~-]*$/u

/** The files of the project by their place in it, and the project itself as `.`. */
export function withoutProject(text: string, cwd: string): string {
  const find = cwd ? finderOf(cwd) : undefined
  if (!find) return text
  return text.replace(find, (_all, quote: string, inside = '') =>
    NEEDS_NO_QUOTES.test(inside) ? inside || '.' : `${quote}${inside}${quote}`,
  )
}

/** Lines that only set a shell up, for the ones that need no reading to tell them. */
const SETS_UP = [
  // A comment says what a person already reads in the agent's own words.
  /^#[^\n]*\n\s*/,
  /^<#[\s\S]*?#>\s*/,
  /^(?:\[Console\]::(?:Output|Input)Encoding|\$OutputEncoding)\s*=[^;\n]*(?:;|\n)\s*/i,
  /^set\s+[-+][\w \t]+(?:&&|;|\r?\n)\s*/,
  /^set\s+"?\w+=[^&|"\n]*"?\s*&&?\s*/i,
  /^Set-StrictMode\b[^;\n]*(?:;|\n)\s*/i,
  /^chcp\b[^&;\n]*(?:&&?|;|\n)\s*/i,
  /^@?(?:echo off|setlocal)\s*(?:&&?|\n)\s*/i,
  /^(?:source|\.)\s+\S*(?:activate|rc|profile)\s*(?:&&|;|\r?\n)\s*/,
  // A text handed to a program: the program is what runs.
  /^@(['"])\r?\n[\s\S]*?\n\1@\s*\|\s*/,
  /^\$\w+\s*=\s*@(['"])\r?\n[\s\S]*?\n\1@\s*(?:;|\r?\n)\s*/,
]
const GOES_TO =
  /^(?:cd|chdir|sl|set-location|pushd|push-location)(?:\s+\/d)?(?:\s+-(?:literal)?path)?(?=\s)/i
const WENT =
  /^\s*(?:\|\s*Out-Null|>\s*\/dev\/null)?\s*(?:\|\|\s*(?:exit|return)(?:\s+\d+)?\s*)?(?:&&|;|\r?\n)\s*/i

/** What stands in the brackets a script starts with, where they are around all of it; undefined
    for one that only starts and ends with some (`(cd a && ls) && (cd b && ls)`). */
function inBrackets(script: string, open: string, close: string): string | undefined {
  const from = script.indexOf(open)
  let deep = 0
  let quote = ''
  for (let i = from; i < script.length; i += 1) {
    const char = script[i]!
    if (quote) quote = char === quote ? '' : quote
    else if (char === '"' || char === "'") quote = char
    else if (char === open) deep += 1
    else if (char === close && (deep -= 1) === 0)
      return i === script.length - 1 ? script.slice(from + 1, i).trim() : undefined
  }
  return undefined
}

/** How such a step begins: most commands begin with none, and are looked at no further. */
const PREPARES =
  /^(?:[#<[$@.&(]|(?:set|chcp|echo|setlocal|source|cd|chdir|sl|pushd|push-location|env|cross-env|export|\/usr\/bin\/env)\b|[a-z_]\w*=)/i

/** Without one step of its preparation, the first; the same text when it starts with none. */
function withoutSetup(script: string, cwd: string, anywhere: boolean): string {
  if (!PREPARES.test(script)) return script
  for (const one of SETS_UP) {
    const found = one.exec(script)?.[0]
    if (found) return script.slice(found.length)
  }
  // `& { git status }`, as PowerShell is often told it.
  if (/^&\s*\{/.test(script)) return inBrackets(script, '{', '}') || script
  // `(cd apps/ui && npm test)`
  if (/^\(\s*cd\s/.test(script)) return inBrackets(script, '(', ')') || script
  const goes = GOES_TO.exec(script)?.[0]
  if (goes) {
    const folder = wordAt(script, goes.length)
    const went = folder && WENT.exec(script.slice(folder.end))?.[0]
    return went && (anywhere || inProject(folder.text, cwd))
      ? script.slice(folder.end + went.length)
      : script
  }
  // `NAME=value` before a command, `export NAME=value`, `$env:NAME = 'value';`, `$name = 'value'`.
  const env = /^(?:(?:\/usr\/bin\/)?env|cross-env)\s+(?:-u\s+\w+\s+|-i\s+)*(?=[\w"'./~$\\])/.exec(
    script,
  )?.[0]
  if (env) return script.slice(env.length)
  const posix = /^(export\s+)?[A-Za-z_]\w*=/.exec(script)
  const own = posix ?? /^\$(?:(?:env|global|script):)?\w+\s*\+?=\s*(?=\S)/i.exec(script)
  if (!own) return script
  const at = own[0].length
  const value = /\s/.test(script[at] ?? '') ? undefined : wordAt(script, at)
  // What is worked out for it (`$(…)`, a call) is work of its own.
  if (value && /[(`]/.test(script.slice(at, value.end))) return script
  if (!posix && !value?.quoted && !/^[$\d]/.test(value?.text ?? '')) return script
  const after = script.slice(value?.end ?? at)
  const next = (posix && !posix[1] ? /^\s+/ : NEXT).exec(after)?.[0] ?? NEXT.exec(after)?.[0]
  if (posix?.[1] && next === undefined && /^\s+\w+=/.test(after)) return `export${after}`
  return next === undefined ? script : after.slice(next.length)
}

/** What some agents write around a command: a word for it before ("Shell: npm test"), marks for
    code, the folder it runs in and why after it. */
const LABEL = /^(?:shell|bash|terminal|run(?: command)?|command):\s+(?=\S)/i
const FOLDER_AFTER = /^ \[(?:in|current working directory) [^\]\n]*\](?: \([^\n]*\))?$/

function withoutLabel(command: string): string {
  const said = command.trim().replace(LABEL, '')
  // Looked at from its one place: a search for it through all of a long script takes seconds.
  const after = /[\])]$/.test(said.slice(-1)) ? said.lastIndexOf(' [') : -1
  const own = after > 0 && FOLDER_AFTER.test(said.slice(after)) ? said.slice(0, after) : said
  return /^`([^`\n]+)`$/.exec(own)?.[1] ?? own
}

/** A program named by its whole path (`& 'C:\Program Files\Git\bin\git.exe' status`) by its name:
    a person types "git status". One of the project's own keeps its place in it. */
function byName(script: string): string {
  const at = /^&?\s*/.exec(script)![0].length
  const word = wordAt(script, at)
  if (!word || !/^(?:[a-z]:[\\/]|\/\w)/i.test(word.text)) return script
  const name = word.text
    .slice(Math.max(word.text.lastIndexOf('/'), word.text.lastIndexOf('\\')) + 1)
    .replace(/\.exe$/i, '')
  return name && !/\s/.test(name) ? name + script.slice(word.end) : script
}

const TYPED_TEXT = /"\$\(cat\s+<<-?\s*(['"]?)(\w+)\1\r?\n([\s\S]*?)\r?\n\s*\2\s*\)"/

const kept = new Map<string, string>()
const KEPT = 300

/**
 * The part of a command its line shows: what is really run, from its first useful word on, with
 * all its lines. `cwd`: the project's folder, which is left out of it. `anywhere`: also without
 * going to another folder first, where a line has room for what runs there only.
 */
export function shownCommand(command: string, cwd = '', anywhere = false): string {
  // A running command's row is made again each time it prints something.
  const key = `${anywhere ? '*' : ''}${cwd}\n${command}`
  const known = kept.get(key)
  if (known !== undefined) return known
  let script = scriptOf(withoutLabel(command))
  for (let step = 0; step < MOST_SETUP; step += 1) {
    const less = withoutSetup(script, cwd, anywhere)
    if (less === script || !less.trim()) break
    script = scriptOf(less)
  }
  const shown = byName(withoutProject(script, cwd))
    .replace(/^git -C \.(?=\s)/, 'git')
    // PowerShell's sign for a program that was in quotes.
    .replace(/^&\s*(?=[\w.])/, '')
    // A text written as one (`git commit -m "$(cat <<'EOF' …)"`) is that text.
    .replace(TYPED_TEXT, (_all, _quote, _mark, text: string) => `"${text.trim()}"`)
    // A text typed in (`node - <<'EOF'`): its mark says nothing.
    .replace(/^([^\n]*?)\s*<<-?\s*(['"]?)\w+\2/, '$1')
    .trim()
  if (kept.size >= KEPT) kept.clear()
  kept.set(key, shown || command.trim())
  return shown || command.trim()
}
