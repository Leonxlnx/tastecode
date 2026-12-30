import type { DomainEvent } from '@harness/contracts'
import { existsSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileKey, matchesFileSet } from './checkpoint.js'
import { canonicalCheckoutRoot } from './checkout-access.js'

/**
 * Which files a restore puts back: only the ones the chat changed itself.
 *
 * A checkpoint is a snapshot of the whole folder, but other chats, the user,
 * an editor or a generator may have changed files in it since. Going back to
 * before a message must not take their work with it. What the chat changed is
 * what its agent said it wrote, the files its turn cards show: its file
 * changes and its turn diffs, and those of the sub-agents it started.
 */

/**
 * The checkpoint a failed restore leaves: the folder as it was before, which
 * goes back whole.
 */
export const RECOVERY_CHECKPOINT_LABEL = 'Recovery: original files before failed restore'

/** The events that say which files a chat changed. */
export type WriteEvent = Extract<
  DomainEvent,
  { type: 'item.started' | 'item.completed' | 'diff.updated' }
>

/**
 * Where a shell stands: '' for its chat's folder, an absolute path, or undefined when nobody can
 * say. A name relative to a folder that is not certain is no proof of which file was written.
 */
type ShellFolder = string | undefined

const CHANGES_FOLDER = /(?:^|[\s;&|({])(?:cd|chdir|pushd|popd|set-location)(?=[\s;&|)]|$)/i

/** A command that begins with a `cd` to a literal folder, and goes on after it or ends there. */
const LEADING_CD =
  /^\s*(?:cd|chdir|set-location)[ \t]+(?:"([^"$`\\]*)"|'([^']*)'|([^\s;&|<>()$`"'\\]+))[ \t]*(?:&&|;|\r?\n|$)/i

/**
 * Follows the shell of one chat from command to command. Some engines keep one shell for all of
 * a chat's commands (`keeps`), so a `cd` counts for the next ones too; the others start each in
 * the chat's folder; few say which folder a command ran in. When nobody can say where the shell
 * stands, relative names are left out until a command says so again.
 */
export class ChatShell {
  readonly #folder: string | undefined
  readonly #keeps: boolean
  #stands: ShellFolder = ''
  #last: { id: string; from: ShellFolder } | undefined

  constructor(folder?: string, keeps = false) {
    this.#folder = folder
    this.#keeps = keeps
  }

  /** Whether earlier commands count for where the next one runs. */
  get keepsFolder(): boolean {
    return this.#keeps
  }

  /**
   * The files a finished command names as written, and the folders it removed (with a `/` at the
   * end). Told of failed ones too. `stays`: it does not move the shell, as one that failed or
   * runs in the background. The first command of a new engine process names the chat's folder:
   * the shell is back there, whatever that command does.
   */
  ran(id: string, words: string, cwd?: string, stays = false): string[] {
    const command = withSlashes(words)
    let from: ShellFolder = ''
    if (cwd !== undefined) from = this.#named(cwd)
    // A command reported twice ran once.
    else if (this.#keeps) from = this.#last?.id === id ? this.#last.from : this.#stands
    if (cwd === undefined && from !== '' && this.#beginsAtHome(command, from)) from = ''
    const { files, after, read } = commandWrites(command, from)
    if (this.#keeps) {
      this.#last = { id, from }
      if (!stays) this.#stands = this.#leftIn(command, from, read ? { folder: after } : undefined)
      else if (cwd !== undefined && from === '') this.#stands = ''
    }
    return files
  }

  /**
   * A command that enters a folder which is not there from `from` but is from the chat's folder
   * tells that the shell is back in that one, as after a restart nobody told of. From a place
   * nobody knows the name can be anywhere, and one that goes up says nothing.
   */
  #beginsAtHome(command: string, from: ShellFolder): boolean {
    const lead = LEADING_CD.exec(command)
    const named = lead && (lead[1] ?? lead[2] ?? lead[3])
    const folder = this.#folder
    if (!named || folder === undefined || from === undefined) return false
    if (isAbsoluteShellPath(named) || named.startsWith('..')) return false
    const there = (at: ShellFolder) => {
      const entered = enteredFolder(at, named)
      return entered !== undefined && existsSync(path.resolve(folder, entered))
    }
    return !there(from) && there('')
  }

  /** Where a command leaves the shell; `ended`: where it does by its words, when they are clear. */
  #leftIn(command: string, from: ShellFolder, ended?: { folder: ShellFolder }): ShellFolder {
    const outer = withoutSubshells(command)
    if (!CHANGES_FOLDER.test(outer)) return from
    let target = ended?.folder
    if (!ended) {
      // Only what a command begins with is certain to have run.
      const lead = LEADING_CD.exec(outer)
      if (!lead || CHANGES_FOLDER.test(outer.slice(lead[0].length))) return undefined
      target = enteredFolder(from, lead[1] ?? lead[2] ?? lead[3])
    }
    if (target === undefined) return undefined
    const folder = this.#named(target)
    // The engine brings a shell that left the project back to it.
    if (isAbsoluteShellPath(folder) || folder === '..' || folder.startsWith('../')) return ''
    if (this.#folder !== undefined && !existsSync(path.join(this.#folder, folder))) return undefined
    return folder
  }

  /** A folder as seen from the chat's: '' for that one, relative inside it, else as it is. */
  #named(value: string): string {
    if (value === '' || this.#folder === undefined) return value
    let real = this.#folder
    try {
      real = realpathSync(real)
    } catch {
      // Not there: compared as it is written.
    }
    for (const base of [this.#folder, real]) {
      const inside = path.relative(base, path.resolve(base, nativePath(value)))
      if (inside !== '..' && !inside.startsWith(`..${path.sep}`) && !path.isAbsolute(inside))
        return inside.split(path.sep).join('/')
    }
    return value
  }
}

/** Claude Code's answer to a command that goes on in the background; output may come before it. */
const WENT_BEHIND =
  /^Command (?:running in background with ID: |was manually backgrounded by user with ID: |did not complete within .{1,80} moved to the background \(ID: )/m

/**
 * Whether a command ran in the background, beside its agent's shell. One stored before commands
 * said so tells it only in what it `answered`.
 */
export function ranBehind(background: boolean | undefined, answered?: string | null): boolean {
  return background ?? WENT_BEHIND.test(answered ?? '')
}

/** A `cd` between round brackets ends with them. */
function withoutSubshells(command: string): string {
  let outer = command
  for (let before = ''; before !== outer;) {
    before = outer
    outer = before.replace(/\$?\([^()]*\)/g, ' ')
  }
  return outer
}

/** PowerShell's `\` separates folders; to the shells read here it would escape. */
function withSlashes(command: string): string {
  return /(?:^|[\s;&|({])(?:remove-item|set-location)\s/i.test(command)
    ? command.replaceAll('\\', '/')
    : command
}

/** Git Bash writes `C:/work` as `/c/work`. */
function nativePath(value: string): string {
  return process.platform === 'win32' ? value.replace(/^\/([a-z])(?:\/|$)/i, '$1:/') : value
}

/**
 * The paths a chat's agent wrote, as it named them (absolute, or relative to
 * its folder or its checkout), oldest event first.
 *
 * A file change that failed (refused, or the edit did not apply) wrote
 * nothing. A turn whose changes were undone since (its diff now empty) wrote
 * nothing either. `shell`: the chat's, when it ran commands before these events.
 */
export function writtenPaths(events: Iterable<WriteEvent>, shell = new ChatShell()): string[] {
  const written = new WrittenPaths(shell)
  for (const event of events) written.add(event)
  return written.paths()
}

/** The same, told of one event after the other. */
export class WrittenPaths {
  readonly #shell: ChatShell
  readonly #items = new Map<
    string,
    { turnId: string; failed: boolean; paths: string[]; command?: string }
  >()
  readonly #diffs = new Map<string, string>()

  constructor(shell: ChatShell) {
    this.#shell = shell
  }

  add(event: WriteEvent): void {
    if (event.type === 'diff.updated') {
      this.#diffs.set(event.turnId, event.diff)
      return
    }
    const { item } = event
    if (item.type === 'command') {
      const known = this.#items.get(item.id)
      const command = item.command ?? known?.command
      const succeeded =
        event.type === 'item.completed' &&
        item.status === 'completed' &&
        (item.exitCode === undefined || item.exitCode === 0)
      const written =
        event.type === 'item.completed' && command
          ? this.#shell.ran(
              item.id,
              command,
              item.cwd,
              !succeeded || ranBehind(item.background, item.text),
            )
          : []
      this.#items.set(item.id, {
        turnId: item.turnId,
        failed: !succeeded,
        paths: succeeded ? written : [],
        ...(command ? { command } : {}),
      })
      return
    }
    if (item.type !== 'file_change') return
    const paths = [
      // Only a command that removes a folder names it with a `/` at the end.
      ...(item.path ? [item.path.replace(/\/+$/, '')] : []),
      // Codex reports several files in one change: the first as its path, all in its text.
      ...(item.text?.startsWith('diff --git ') ? pathsInPatch(item.text) : []),
    ]
    const known = this.#items.get(item.id)
    this.#items.set(item.id, {
      turnId: item.turnId,
      failed: item.status === 'failed',
      paths: [...(known?.paths ?? []), ...paths],
    })
  }

  paths(): string[] {
    const undone = new Set([...this.#diffs].filter(([, diff]) => diff === '').map(([turn]) => turn))
    const out = new Set<string>()
    for (const item of this.#items.values()) {
      if (item.failed || undone.has(item.turnId)) continue
      for (const file of item.paths) out.add(file)
    }
    for (const diff of this.#diffs.values()) for (const file of pathsInPatch(diff)) out.add(file)
    return [...out]
  }
}

const CONTROL_FLOW_OR_GUARD = new Set([
  'if',
  'then',
  'elif',
  'else',
  'fi',
  'case',
  'esac',
  'for',
  'select',
  'while',
  'until',
  'do',
  'done',
  'function',
  '{',
  '}',
  '!',
  'test',
  '[',
  '[[',
  'false',
  'exit',
  'return',
  'exec',
  'eval',
  'source',
  '.',
])

/**
 * Literal file paths explicitly written, moved, copied to, or removed by an unconditional,
 * non-branching shell command. Refuses conditional branches (`||`, `if`, `test`/`[`/`[[`,
 * non-final `;`-masked `&&`), subshells, command substitutions, dry-run/no-clobber/recursive
 * flags, metadata-only commands (`chmod`, `touch`), and relative paths after unresolved `cd`
 * or `pushd`/`popd`. Never guesses directories or extracts read-only inputs. What was removed
 * with all that is in it ends in `/`: that stands for files that are gone, never for one there.
 */
export function commandWrittenPaths(command: string, depth = 0): string[] {
  return commandWrites(withSlashes(command), '', depth).files
}

/** What a command wrote and where it leaves its shell; `read` is false when it is not understood. */
type CommandWrites = { files: string[]; after: ShellFolder; read: boolean }

/** The same for a shell that stands in `from`. */
function commandWrites(command: string, from: ShellFolder, depth = 0): CommandWrites {
  const unread: CommandWrites = { files: [], after: undefined, read: false }
  if (!command.trim() || depth > 3) return unread
  const tokens = tokenizeShell(command)
  if (tokens === null) return unread
  const segments = splitSafeSegments(tokens)
  if (segments === null) return unread

  const out = new Set<string>()
  // An unknown directory only becomes known again after an absolute cd.
  let cwd = from
  const record = (raw: string) => {
    const file = resolveShellPath(cwd, raw)
    if (file) out.add(file)
  }

  for (const segment of segments) {
    const parsed = parseSimpleCommand(segment)
    const words = stripCommandWrappers(parsed.words)
    if (words === null) {
      cwd = undefined
      continue
    }
    const [head, ...args] = words
    if (head !== undefined && CONTROL_FLOW_OR_GUARD.has(head)) return unread
    for (const target of parsed.redirects) record(target)
    if (head === undefined) continue

    const cmd = path.posix.basename(head.replaceAll('\\', '/'))
    if (cmd === 'pushd' || cmd === 'popd') {
      cwd = undefined
    } else if (/^(?:cd|chdir|set-location)$/i.test(cmd)) {
      const { files: targets } = pathArgs(args)
      cwd = args.includes('-') || targets.length > 1 ? undefined : enteredFolder(cwd, targets[0])
    } else {
      for (const target of commandTargets(cmd, args, depth)) record(target)
    }
  }
  return { files: [...out], after: cwd, read: true }
}

/** Where a shell that stands in `cwd` is after `cd raw`; `cd` alone goes to the home folder. */
function enteredFolder(cwd: ShellFolder, raw: string | undefined): ShellFolder {
  const home = raw === undefined || raw === '~' || raw.startsWith('~/')
  const named = home ? path.posix.join(os.homedir(), (raw ?? '').slice(2)) : raw.trim()
  if (named === '' || /[$`*?[\]]/.test(named)) return undefined
  if (isAbsoluteShellPath(named)) return nativePath(named)
  if (cwd === undefined) return undefined
  const from = isAbsoluteShellPath(cwd) ? cwd.replaceAll('\\', '/') : cwd
  const entered = path.posix.join(from, named).replace(/(?<=[^/:])\/+$/, '')
  return entered === '.' ? '' : entered
}

function commandTargets(cmd: string, args: readonly string[], depth: number): string[] {
  switch (cmd) {
    case 'mv':
    case 'cp':
    case 'install':
    case 'ln':
      return transferTargets(cmd, args)
    case 'rm': {
      if (hasFlag(args, ['--interactive', '--dir'], 'iId')) return []
      const { files } = pathArgs(args)
      return hasFlag(args, ['--recursive'], 'rR') ? files.map(withAllInIt) : files
    }
    case 'tee':
      return pathArgs(args, ['--output-error']).files
    case 'truncate':
      return pathArgs(args, ['-r', '-s', '--reference', '--size']).files
    case 'sed':
      return sedInPlaceTargets(args)
    case 'git':
      return gitCommandTargets(args)
    default: {
      if (/^(?:remove-item|del|erase)$/i.test(cmd)) return removeItemTargets(args)
      const inner = unwrapShellInvocation(cmd, args)
      return inner === undefined ? [] : commandWrittenPaths(inner, depth + 1)
    }
  }
}

function withAllInIt(folder: string): string {
  return `${folder.replace(/\/+$/, '')}/`
}

/** PowerShell's, whose names can be a list; one it only looks for proves nothing. */
function removeItemTargets(args: readonly string[]): string[] {
  if (args.some((arg) => /^-(?:whatif|filter|include|exclude|confirm)$/i.test(arg))) return []
  return pathArgs(args)
    .files.flatMap((file) => file.split(','))
    .filter(Boolean)
    .map(withAllInIt)
}

function resolveShellPath(cwd: string | undefined, raw: string | undefined): string | undefined {
  const clean = cleanShellPath(raw)
  if (!clean) return undefined
  if (isAbsoluteShellPath(clean)) return nativePath(clean)
  if (cwd === undefined) return undefined
  const resolved = path.posix.join(
    isAbsoluteShellPath(cwd) ? cwd.replaceAll('\\', '/') : cwd,
    clean,
  )
  if (resolved === '..' || resolved.startsWith('../')) return undefined
  return resolved === '.' ? '' : resolved
}

type ShellToken = { kind: 'word' | 'op'; value: string }

type PendingHeredoc = { delimiter: string; stripTabs: boolean }

// Longest first so here-strings (<<<) are distinct from heredocs (<< and <<-).
const SHELL_OPERATORS = ['&>>', '<<<', '<<-', '<<', '&&', '||', '>>', '>|', '&>', '<>']

function shellOperator(input: string, at: number): string | undefined {
  const first = input[at]!
  if (';()|&><'.includes(first))
    return SHELL_OPERATORS.find((op) => input.startsWith(op, at)) ?? first
  // A file descriptor can prefix a redirect, as in 2>&1.
  return /^\d+(?:>>|>\||>&|>|<)/.exec(input.slice(at))?.[0]
}

function isAbsoluteShellPath(value: string): boolean {
  return path.isAbsolute(value) || value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)
}

/**
 * Tokenize a simple POSIX shell string, properly skipping heredoc bodies (`<<`, `<<-`) and
 * returning `null` on unclosed quotes/heredocs or dynamic command/process substitutions.
 */
function tokenizeShell(input: string): ShellToken[] | null {
  const tokens: ShellToken[] = []
  const pendingHeredocs: PendingHeredoc[] = []
  let i = 0

  const readWord = (): string | null => {
    let word = ''
    while (i < input.length) {
      const c = input[i]!
      if (' \t\r\n;|&><()'.includes(c)) break
      if (c === '`') return null
      if (c === '$' && input[i + 1] === '(') return null
      if (c === "'") {
        const end = input.indexOf("'", i + 1)
        if (end === -1) return null
        word += input.slice(i + 1, end)
        i = end + 1
        continue
      }
      if (c === '"') {
        i += 1
        while (i < input.length && input[i] !== '"') {
          if (input[i] === '`') return null
          if (input[i] === '$' && input[i + 1] === '(') return null
          if (input[i] === '\\' && i + 1 < input.length && '"\\$`\n'.includes(input[i + 1]!)) {
            if (input[i + 1] !== '\n') word += input[i + 1]
            i += 2
          } else {
            word += input[i]
            i += 1
          }
        }
        if (input[i] !== '"') return null
        i += 1
        continue
      }
      if (c === '\\' && i + 1 < input.length) {
        if (input[i + 1] !== '\n') word += input[i + 1]
        i += 2
        continue
      }
      word += c
      i += 1
    }
    return word
  }

  const consumeHeredocBodies = (): boolean => {
    while (pendingHeredocs.length > 0) {
      const { delimiter, stripTabs } = pendingHeredocs.shift()!
      let closed = false
      while (i < input.length) {
        let end = input.indexOf('\n', i)
        if (end === -1) end = input.length
        let line = input.slice(i, end)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        const candidate = stripTabs ? line.replace(/^\t+/, '') : line
        i = end < input.length ? end + 1 : input.length
        if (candidate === delimiter) {
          closed = true
          break
        }
      }
      if (!closed) return false
    }
    return true
  }

  while (i < input.length) {
    const ch = input[i]!
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i += 1
      continue
    }
    if (ch === '\n') {
      tokens.push({ kind: 'op', value: ';' })
      i += 1
      if (pendingHeredocs.length > 0 && !consumeHeredocBodies()) return null
      continue
    }
    if (ch === '#') {
      while (i < input.length && input[i] !== '\n') i += 1
      continue
    }
    if (input.startsWith('<(', i) || input.startsWith('>(', i)) return null

    const op = shellOperator(input, i)
    if (op) {
      tokens.push({ kind: 'op', value: op })
      i += op.length
      if (op === '<<' || op === '<<-') {
        while (input[i] === ' ' || input[i] === '\t') i += 1
        const delimiter = readWord()
        if (!delimiter || /[$`*?[\]]/.test(delimiter)) return null
        tokens.push({ kind: 'word', value: delimiter })
        pendingHeredocs.push({ delimiter, stripTabs: op === '<<-' })
      }
      continue
    }
    const word = readWord()
    if (word === null) return null
    tokens.push({ kind: 'word', value: word })
  }
  return pendingHeredocs.length ? null : tokens
}

function splitSafeSegments(tokens: readonly ShellToken[]): ShellToken[][] | null {
  const segments: ShellToken[][] = []
  let current: ShellToken[] = []
  let sawAnd = false
  let endedAndChain = false
  for (const token of tokens) {
    const op = token.kind === 'op' ? token.value : undefined
    // A later statement can mask a failed && and a skipped write. Allow trailing separators.
    if (op === ';') endedAndChain = sawAnd
    else if (endedAndChain) return null
    if (op === '||' || op === '&' || op === '(' || op === ')') return null
    if (op === '&&') sawAnd = true
    if (op === ';' || op === '&&' || op === '|') {
      if (current.length) segments.push(current)
      current = []
    } else {
      current.push(token)
    }
  }
  if (current.length) segments.push(current)
  return segments
}

const OUTPUT_REDIR = /^(?:1?>|1?>>|1?>\||&>|&>>|<>)$/

function parseSimpleCommand(tokens: readonly ShellToken[]) {
  const words: string[] = []
  const redirects: string[] = []
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!
    if (token.kind === 'word') {
      words.push(token.value)
      continue
    }
    // Consume every redirect operand, including inputs, heredoc delimiters and duplicated fds.
    const next = tokens[i + 1]
    if (next?.kind === 'word') {
      if (OUTPUT_REDIR.test(token.value)) redirects.push(next.value)
      i += 1
    }
  }
  return { words, redirects }
}

function stripCommandWrappers(words: readonly string[]): string[] | null {
  let at = 0
  while (at < words.length) {
    const word = words[at]!
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
      at += 1
      continue
    }
    if (word === 'env') {
      at += 1
      while (at < words.length) {
        const arg = words[at]!
        if (arg === '--') {
          at += 1
          break
        }
        if (
          arg === '-C' ||
          arg === '--chdir' ||
          arg.startsWith('--chdir=') ||
          arg === '-S' ||
          arg === '--split-string' ||
          arg.startsWith('--split-string=')
        ) {
          return null
        }
        if (arg === '-u' || arg === '--unset') {
          at += 2
          continue
        }
        if (arg.startsWith('-')) {
          at += 1
          continue
        }
        break
      }
      continue
    }
    if (word === 'command' || word === 'nohup' || word === 'time') {
      at += 1
      while (at < words.length && words[at]!.startsWith('-')) at += 1
      continue
    }
    break
  }
  return words.slice(at)
}

function unwrapShellInvocation(cmd: string, args: readonly string[]): string | undefined {
  if (!['sh', 'bash', 'zsh', 'dash', 'ksh'].includes(cmd)) return undefined
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--') return undefined
    if (/^-[a-zA-Z]*c$/.test(arg)) return args[i + 1]
  }
  return undefined
}

function hasFlag(
  args: readonly string[],
  longFlags: readonly string[],
  shortChars: string,
  takesValue: readonly string[] = [],
): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--') break
    if (!arg.startsWith('-') || arg === '-') continue
    if (arg.startsWith('--')) {
      if (longFlags.includes(arg.split('=', 1)[0]!)) return true
    } else {
      for (const flag of arg.slice(1)) if (shortChars.includes(flag)) return true
    }
    if (takesValue.includes(arg)) i += 1
  }
  return false
}

function pathArgs(args: readonly string[], takesValue: readonly string[] = []) {
  const files: string[] = []
  let targetDir: string | undefined
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--') return { files: files.concat(args.slice(i + 1)), targetDir }
    if (!arg.startsWith('-') || arg === '-') {
      files.push(arg)
    } else if (takesValue.includes(arg)) {
      const value = args[++i]
      if (arg === '-t' || arg === '--target-directory') targetDir = value
    } else if (arg.startsWith('--target-directory=')) {
      targetDir = arg.slice('--target-directory='.length)
    }
  }
  return { files, targetDir }
}

// A conditional or recursive transfer gives no proof of which files were written.
const MOVE_GUARDS = ['--no-clobber', '--interactive', '--update']
const TRANSFER_GUARDS = {
  mv: { long: MOVE_GUARDS, short: 'niu' },
  cp: { long: [...MOVE_GUARDS, '--recursive', '--archive'], short: 'niurRa' },
  install: { long: ['--directory'], short: 'd' },
  ln: { long: ['--interactive'], short: 'i' },
}
const TRANSFER_OPTIONS = ['-t', '--target-directory', '-S', '--suffix']
const INSTALL_OPTIONS = [...TRANSFER_OPTIONS, '-g', '-m', '-o', '--group', '--mode', '--owner']

function transferTargets(cmd: keyof typeof TRANSFER_GUARDS, args: readonly string[]): string[] {
  const { long, short } = TRANSFER_GUARDS[cmd]
  const takesValue = cmd === 'install' ? INSTALL_OPTIONS : TRANSFER_OPTIONS
  if (hasFlag(args, long, short, takesValue)) return []

  const { files: sources, targetDir } = pathArgs(args, takesValue)
  const dest = targetDir ?? sources.pop()
  if (dest === undefined || sources.length === 0) return []

  // Only an explicit directory or several sources justify appending the basename.
  // What comes from elsewhere was not made here: a Restore must not delete it.
  const dots =
    /^\.{1,2}$/.test(dest) && !sources.some((src) => /^(?:[~/\\$]|\.\.|[a-z]:)/i.test(src))
  const directory = dots || targetDir !== undefined || sources.length > 1 || dest.endsWith('/')
  if (directory && !dots && !cleanShellPath(dest)) return []
  const targets = directory
    ? sources.map((src) => path.posix.join(dest, path.posix.basename(src)))
    : [dest]
  // `mv old/ new` moves the folder; a `/` at the end would say that it was removed.
  return cmd === 'mv'
    ? [...sources.map((source) => source.replace(/\/+$/, '')), ...targets]
    : targets
}

function sedInPlaceTargets(args: readonly string[]): string[] {
  let inPlace = false
  let hasExplicitScript = false
  const positional: string[] = []
  let literal = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (!literal && arg === '--') {
      literal = true
      continue
    }
    if (!literal && arg.startsWith('-') && arg !== '-') {
      if (arg === '-i' || arg === '--in-place') {
        inPlace = true
        // BSD/macOS `sed -i '' 's/a/b/' file`: an empty next arg is the backup suffix.
        if (args[i + 1] === '') i += 1
      } else if (arg.startsWith('-i') || arg.startsWith('--in-place=')) {
        inPlace = true
      } else if (arg === '-e' || arg === '-f' || arg === '--expression' || arg === '--file') {
        hasExplicitScript = true
        i += 1
      } else if (arg.startsWith('--expression=') || arg.startsWith('--file=')) {
        hasExplicitScript = true
      }
      continue
    }
    positional.push(arg)
  }
  if (!inPlace) return []
  return hasExplicitScript ? positional : positional.slice(1)
}

function gitCommandTargets(args: readonly string[]): string[] {
  const takesValue = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace'])
  let at = 0
  let repoDir = ''
  while (at < args.length && args[at]!.startsWith('-')) {
    const flag = args[at]!
    if (
      flag === '--git-dir' ||
      flag.startsWith('--git-dir=') ||
      flag === '--work-tree' ||
      flag.startsWith('--work-tree=')
    ) {
      return []
    }
    if (flag === '-C') {
      const raw = args[at + 1]
      const next = resolveShellPath(repoDir, raw)
      if (next === undefined || raw?.startsWith('~')) return []
      repoDir = next
      at += 2
      continue
    }
    at += takesValue.has(flag) ? 2 : 1
  }
  const sub = args[at]
  const rest = args.slice(at + 1)
  const prefix = (targets: string[]) =>
    repoDir
      ? targets.map((t) => (isAbsoluteShellPath(t) ? t : path.posix.join(repoDir, t)))
      : targets
  if (sub === 'mv') {
    if (hasFlag(rest, ['--dry-run'], 'n')) return []
    return prefix(transferTargets('mv', rest))
  }
  if (sub === 'rm') {
    if (hasFlag(rest, ['--dry-run', '--cached'], 'n')) return []
    const { files } = pathArgs(rest)
    return prefix(hasFlag(rest, ['--recursive'], 'r') ? files.map(withAllInIt) : files)
  }
  return []
}

function cleanShellPath(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (trimmed === '-' || trimmed === '.' || trimmed === '..') return undefined
  if (trimmed === '/dev/null' || trimmed === '/dev/stdout' || trimmed === '/dev/stderr')
    return undefined
  // Skip tilde expansions, unexpanded shell variables, command substitutions, or globs.
  if (trimmed === '~' || trimmed.startsWith('~/')) return undefined
  if (/[$`*?[\]]/.test(trimmed)) return undefined
  return trimmed
}

/**
 * The files a unified diff names, old and new names of a rename both. Lines
 * inside a hunk are skipped by its line counts, so a removed line that reads
 * `-- x` is not taken for a file header.
 */
export function pathsInPatch(patch: string): string[] {
  const out = new Set<string>()
  let oldLeft = 0
  let newLeft = 0
  let headerFiles: string[] = []
  let sawFileLines = false
  const endFile = () => {
    // Only a `diff --git` line names a binary, mode-only or empty file.
    if (!sawFileLines) for (const file of headerFiles) out.add(file)
    headerFiles = []
    sawFileLines = false
  }
  for (const line of patch.split('\n').map((one) => one.replace(/\r$/, ''))) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith('\\')) continue
      if (line.startsWith('-')) oldLeft -= 1
      else if (line.startsWith('+')) newLeft -= 1
      else {
        oldLeft -= 1
        newLeft -= 1
      }
      continue
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
    if (hunk) {
      oldLeft = hunk[1] === undefined ? 1 : Number(hunk[1])
      newLeft = hunk[2] === undefined ? 1 : Number(hunk[2])
      continue
    }
    if (line.startsWith('diff --git ')) {
      endFile()
      headerFiles = gitHeaderPaths(line.slice('diff --git '.length))
      continue
    }
    const named = /^(?:--- |\+\+\+ |rename from |rename to |copy from |copy to )(.*)$/.exec(line)
    if (!named) continue
    const prefixed = line.startsWith('--- ') || line.startsWith('+++ ')
    const file = unquoteGitPath(named[1]!)
    if (file === '/dev/null') {
      sawFileLines = true
      continue
    }
    out.add(prefixed ? withoutSide(file) : file)
    sawFileLines = true
  }
  endFile()
  return [...out]
}

/** Both names of `a/x b/y`, when they can be told apart: the same name, or quoted. */
function gitHeaderPaths(rest: string): string[] {
  const quoted = /^("(?:\\.|[^"\\])*"|\S+) ("(?:\\.|[^"\\])*"|\S+)$/.exec(rest)
  if (quoted && (rest.startsWith('"') || rest.endsWith('"')))
    return [withoutSide(unquote(quoted[1]!)), withoutSide(unquote(quoted[2]!))]
  // `a/<name> b/<name>`: a name with spaces splits only at its middle.
  const length = (rest.length - 5) / 2
  if (!Number.isInteger(length) || length <= 0) return []
  const before = rest.slice(2, 2 + length)
  const after = rest.slice(length + 5)
  return rest.startsWith('a/') && rest.slice(length + 2, length + 5) === ' b/' && before === after
    ? [before]
    : []
}

/** Decode a path from a patch header, excluding any tab-separated timestamp. */
export function unquoteGitPath(value: string): string {
  return unquote(value.replace(/\t.*$/, ''))
}

/** The file a patch's `--- ` or `+++ ` line names; undefined for none (/dev/null). */
export function patchedFile(named: string): string | undefined {
  const file = unquoteGitPath(named)
  return file === '/dev/null' ? undefined : withoutSide(file)
}

function withoutSide(file: string): string {
  return /^[ab]\//.test(file) ? file.slice(2) : file
}

/** The C escapes git writes in a quoted name, besides octal bytes. */
const ESCAPED = new Map([
  ['n', 10],
  ['t', 9],
  ['r', 13],
  ['a', 7],
  ['b', 8],
  ['f', 12],
  ['v', 11],
])

/** A name git quoted: C escapes, octal bytes of UTF-8. */
function unquote(file: string): string {
  if (!(file.startsWith('"') && file.endsWith('"') && file.length >= 2)) return file
  const bytes: number[] = []
  for (const match of file.slice(1, -1).matchAll(/\\([0-7]{3}|.)|([^\\]+)/gsu)) {
    const [, escape, plain] = match
    if (plain !== undefined) bytes.push(...Buffer.from(plain, 'utf8'))
    else if (/^[0-7]{3}$/.test(escape!)) bytes.push(Number.parseInt(escape!, 8))
    else {
      const code = ESCAPED.get(escape!)
      bytes.push(...(code === undefined ? Buffer.from(escape!, 'utf8') : [code]))
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

/**
 * `paths` as git names them in the checkout `folder` belongs to: relative to
 * its root, with `/`. A relative path may be relative to the folder or to the
 * checkout, so both readings are kept; one that is not a file changed since is
 * never used. Paths outside the folder are left out.
 */
export function checkoutFiles(folder: string, paths: readonly string[]): string[] {
  const norm = (value: string) => (process.platform === 'darwin' ? value.normalize('NFC') : value)
  const root = norm(canonicalCheckoutRoot(folder))
  const resolvedFolder = norm(path.resolve(folder))
  let realFolder = resolvedFolder
  try {
    realFolder = norm(realpathSync(folder))
  } catch {
    // A folder that is gone holds nothing to restore; its paths stay as given.
  }
  const folderInRoot = path.relative(root, realFolder)
  const scope = fileKey(folderInRoot)
  const inScope = (relative: string) =>
    relative !== '' &&
    relative !== '.' &&
    !path.isAbsolute(relative) &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    (scope === '' || fileKey(relative).startsWith(`${scope}${path.sep}`))
  const out = new Set<string>()
  for (const file of paths) {
    const named = norm(file.trim())
    if (!named) continue
    const candidates = path.isAbsolute(named)
      ? [
          path.relative(root, named),
          path.join(folderInRoot, path.relative(resolvedFolder, named)),
          path.join(folderInRoot, path.relative(realFolder, named)),
        ]
      : [path.join(folderInRoot, named), path.normalize(named)]
    for (const relative of candidates) {
      const cleaned = relative.replace(new RegExp(`${path.sep === '\\' ? '\\\\' : '/'}+$`), '')
      if (inScope(cleaned))
        out.add(`${cleaned.split(path.sep).join('/')}${named.endsWith('/') ? '/' : ''}`)
    }
  }
  return [...out]
}

/** `files` (as git names them) that are explicitly named in `own` (exact file match only). */
export function ownOnly(files: readonly string[], own: readonly string[]): string[] {
  return partitionChangedFiles(files, own).own
}

export type ChangedFilePartition = { own: string[]; other: string[] }

/** Split changed files into those owned by this chat and those changed outside its tracked edits. */
export function partitionChangedFiles(
  files: readonly string[],
  own: readonly string[],
): ChangedFilePartition {
  const keys = new Set(
    own
      .map((entry) => entry.replace(/\/+$/, ''))
      .filter((entry) => entry !== '' && entry !== '.')
      .map(fileKey),
  )
  const owned: string[] = []
  const other: string[] = []
  for (const file of files) {
    if (matchesFileSet(file, keys)) owned.push(file)
    else other.push(file)
  }
  return { own: owned, other }
}
