import type { DomainEvent } from '@harness/contracts'
import { realpathSync } from 'node:fs'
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
 * The paths a chat's agent wrote, as it named them (absolute, or relative to
 * its folder or its checkout), oldest event first.
 *
 * A file change that failed (refused, or the edit did not apply) wrote
 * nothing. A turn whose changes were undone since (its diff now empty) wrote
 * nothing either.
 */
export function writtenPaths(events: readonly WriteEvent[]): string[] {
  const items = new Map<
    string,
    { turnId: string; failed: boolean; paths: string[]; command?: string }
  >()
  const diffs = new Map<string, string>()
  for (const event of events) {
    if (event.type === 'diff.updated') {
      diffs.set(event.turnId, event.diff)
      continue
    }
    const { item } = event
    if (item.type === 'command') {
      const known = items.get(item.id)
      const command = item.command ?? known?.command
      const succeeded =
        event.type === 'item.completed' &&
        item.status === 'completed' &&
        (item.exitCode === undefined || item.exitCode === 0)
      items.set(item.id, {
        turnId: item.turnId,
        failed: !succeeded,
        paths: succeeded && command ? commandWrittenPaths(command) : [],
        ...(command ? { command } : {}),
      })
      continue
    }
    if (item.type !== 'file_change') continue
    const paths = [
      ...(item.path ? [item.path] : []),
      // Codex reports several files in one change: the first as its path, all in its text.
      ...(item.text?.startsWith('diff --git ') ? pathsInPatch(item.text) : []),
    ]
    const known = items.get(item.id)
    items.set(item.id, {
      turnId: item.turnId,
      failed: item.status === 'failed',
      paths: [...(known?.paths ?? []), ...paths],
    })
  }
  const undone = new Set([...diffs].filter(([, diff]) => diff === '').map(([turn]) => turn))
  const out = new Set<string>()
  for (const item of items.values()) {
    if (item.failed || undone.has(item.turnId)) continue
    for (const file of item.paths) out.add(file)
  }
  for (const diff of diffs.values()) for (const file of pathsInPatch(diff)) out.add(file)
  return [...out]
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
 * or `pushd`/`popd`. Never guesses directories or extracts read-only inputs.
 */
export function commandWrittenPaths(command: string, depth = 0): string[] {
  if (!command.trim() || depth > 3) return []
  const tokens = tokenizeShell(command)
  if (tokens === null) return []
  const segments = splitSafeSegments(tokens)
  if (segments === null) return []

  const out = new Set<string>()
  let cwd = ''
  let cwdUnknown = false

  const record = (raw: string | undefined) => {
    const clean = cleanShellPath(raw)
    if (!clean) return
    if (isAbsoluteShellPath(clean)) {
      out.add(clean)
      return
    }
    if (cwdUnknown) return
    const resolved = cwd
      ? path.posix.normalize(path.posix.join(cwd, clean))
      : path.posix.normalize(clean)
    if (resolved && resolved !== '.' && resolved !== '..' && !resolved.startsWith('../')) {
      out.add(resolved)
    }
  }

  for (const segment of segments) {
    const parsed = parseSimpleCommand(segment)
    const unwrapped = stripCommandWrappers(parsed.words)
    if (unwrapped === null) {
      cwdUnknown = true
      continue
    }
    const words = unwrapped
    if (words.length > 0 && CONTROL_FLOW_OR_GUARD.has(words[0]!)) return []

    for (const target of parsed.redirects) record(target)
    if (words.length === 0) continue

    const cmd = path.posix.basename(words[0]!.replaceAll('\\', '/'))
    const args = words.slice(1)

    // Unwrap `sh -c "..."`, `bash -lc "..."`, `zsh -c "..."`
    const inner = unwrapShellInvocation(cmd, args)
    if (inner !== undefined) {
      for (const nested of commandWrittenPaths(inner, depth + 1)) record(nested)
      continue
    }

    if (cmd === 'pushd' || cmd === 'popd') {
      cwdUnknown = true
      cwd = ''
      continue
    }

    if (cmd === 'cd') {
      const targets = positionalArgs(args, new Set())
      if (targets.length !== 1) {
        cwdUnknown = true
        cwd = ''
        continue
      }
      const target = targets[0]!
      const clean = cleanShellPath(target)
      if (!clean || target === '~' || target.startsWith('~/')) {
        cwdUnknown = true
        cwd = ''
      } else if (isAbsoluteShellPath(clean)) {
        cwd = clean
        cwdUnknown = false
      } else if (!cwdUnknown) {
        const next = cwd
          ? path.posix.normalize(path.posix.join(cwd, clean))
          : path.posix.normalize(clean)
        if (next === '..' || next.startsWith('../')) {
          cwdUnknown = true
          cwd = ''
        } else {
          cwd = next === '.' ? '' : next
        }
      }
      continue
    }

    if (cmd === 'mv') {
      for (const target of mvTargets(args)) record(target)
      continue
    }
    if (cmd === 'rm') {
      for (const target of rmTargets(args)) record(target)
      continue
    }
    if (cmd === 'cp' || cmd === 'install') {
      for (const target of copyDestinationTargets(args, cmd === 'install')) record(target)
      continue
    }
    if (cmd === 'tee') {
      for (const target of positionalArgs(args, new Set(['--output-error']))) record(target)
      continue
    }
    if (cmd === 'truncate') {
      for (const target of positionalArgs(args, new Set(['-r', '-s', '--reference', '--size'])))
        record(target)
      continue
    }
    if (cmd === 'ln') {
      for (const target of lnTargets(args)) record(target)
      continue
    }
    if (cmd === 'sed') {
      for (const target of sedInPlaceTargets(args)) record(target)
      continue
    }
    if (cmd === 'git') {
      for (const target of gitCommandTargets(args)) record(target)
    }
  }
  return [...out]
}

type ShellToken = { kind: 'word' | 'op'; value: string; quoted?: boolean }

type PendingHeredoc = { delimiter: string; stripTabs: boolean }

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

  const readWord = (): { value: string; quoted: boolean } | null => {
    let word = ''
    let quoted = false
    while (i < input.length) {
      const c = input[i]!
      if (
        c === ' ' ||
        c === '\t' ||
        c === '\r' ||
        c === '\n' ||
        c === ';' ||
        c === '|' ||
        c === '&' ||
        c === '>' ||
        c === '<' ||
        c === '(' ||
        c === ')'
      )
        break
      if (c === '`') return null
      if (c === '$' && input[i + 1] === '(') return null
      if (c === "'") {
        quoted = true
        i += 1
        while (i < input.length && input[i] !== "'") {
          word += input[i]
          i += 1
        }
        if (input[i] !== "'") return null
        i += 1
        continue
      }
      if (c === '"') {
        quoted = true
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
        quoted = true
        if (input[i + 1] !== '\n') word += input[i + 1]
        i += 2
        continue
      }
      word += c
      i += 1
    }
    return { value: word, quoted }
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
    if (ch === ';') {
      tokens.push({ kind: 'op', value: ';' })
      i += 1
      continue
    }
    if (ch === '#') {
      while (i < input.length && input[i] !== '\n') i += 1
      continue
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ kind: 'op', value: ch })
      i += 1
      continue
    }
    const three = input.slice(i, i + 3)
    if (three === '&>>' || three === '<<<') {
      tokens.push({ kind: 'op', value: three })
      i += 3
      continue
    }
    if (three === '<<-' || input.slice(i, i + 2) === '<<') {
      const stripTabs = three === '<<-'
      tokens.push({ kind: 'op', value: stripTabs ? '<<-' : '<<' })
      i += stripTabs ? 3 : 2
      while (i < input.length && (input[i] === ' ' || input[i] === '\t')) i += 1
      const delim = readWord()
      if (!delim || !delim.value || /[$`*?[\]]/.test(delim.value)) return null
      tokens.push({ kind: 'word', value: delim.value, quoted: delim.quoted })
      pendingHeredocs.push({ delimiter: delim.value, stripTabs })
      continue
    }
    const two = input.slice(i, i + 2)
    if (two === '<(' || two === '>(') return null
    if (
      two === '&&' ||
      two === '||' ||
      two === '>>' ||
      two === '>|' ||
      two === '&>' ||
      two === '<>'
    ) {
      tokens.push({ kind: 'op', value: two })
      i += 2
      continue
    }
    if (ch === '|' || ch === '&' || ch === '>' || ch === '<') {
      tokens.push({ kind: 'op', value: ch })
      i += 1
      continue
    }
    // Check fd-prefixed redirection like `1>`, `1>>`, `2>`, `2>&1`
    const fd = /^([0-9]+)(>>|>\||>&|>|<)/.exec(input.slice(i))
    if (fd) {
      tokens.push({ kind: 'op', value: fd[0] })
      i += fd[0].length
      continue
    }
    const word = readWord()
    if (word === null) return null
    tokens.push({ kind: 'word', value: word.value, quoted: word.quoted })
  }
  if (pendingHeredocs.length > 0) return null
  return tokens
}

/**
 * Split tokens into unconditionally executed simple-command segments, returning `null` if the
 * command uses conditional branching (`||`, non-final `;`-masked `&&`), backgrounding (`&`),
 * subshells (`(`, `)`), or control-flow/guard keywords (`if`, `test`, `[`, `[[`, etc.).
 */
function splitSafeSegments(tokens: readonly ShellToken[]): ShellToken[][] | null {
  for (const token of tokens) {
    if (
      token.kind === 'op' &&
      (token.value === '||' || token.value === '&' || token.value === '(' || token.value === ')')
    ) {
      return null
    }
  }

  // Group into non-empty `;`-separated statements first.
  const statements: ShellToken[][] = []
  let currentStatement: ShellToken[] = []
  for (const token of tokens) {
    if (token.kind === 'op' && token.value === ';') {
      if (currentStatement.length > 0) statements.push(currentStatement)
      currentStatement = []
    } else {
      currentStatement.push(token)
    }
  }
  if (currentStatement.length > 0) statements.push(currentStatement)

  // A non-final `;`-statement containing `&&` can fail its LHS, skip its RHS, and still exit 0
  // because a later statement succeeds (e.g. `test -f x && rm y; true`). Refuse it.
  for (let idx = 0; idx < statements.length - 1; idx += 1) {
    if (statements[idx]!.some((t) => t.kind === 'op' && t.value === '&&')) return null
  }

  const segments: ShellToken[][] = []
  for (const statement of statements) {
    let current: ShellToken[] = []
    for (const token of statement) {
      if (token.kind === 'op' && (token.value === '&&' || token.value === '|')) {
        if (current.length > 0) segments.push(current)
        current = []
      } else {
        current.push(token)
      }
    }
    if (current.length > 0) segments.push(current)
  }

  for (const segment of segments) {
    // Inspect the command word (skipping leading env assignments and redirections).
    const head = firstCommandToken(segment)
    if (head && !head.quoted && CONTROL_FLOW_OR_GUARD.has(head.value)) return null
  }
  return segments
}

function firstCommandToken(segment: readonly ShellToken[]): ShellToken | undefined {
  for (let i = 0; i < segment.length; i += 1) {
    const token = segment[i]!
    if (token.kind === 'op') {
      const next = segment[i + 1]
      if (next?.kind === 'op' && next.value === '&') {
        i += 2
      } else if (next?.kind === 'word') {
        i += 1
      }
      continue
    }
    if (!token.quoted && /^[A-Za-z_][A-Za-z0-9_]*=/.test(token.value)) continue
    return token
  }
  return undefined
}

const OUTPUT_REDIR = /^(?:1?>|1?>>|1?>\||&>|&>>|<>)$/

type SimpleCommand = { words: string[]; redirects: string[] }

function parseSimpleCommand(tokens: readonly ShellToken[]): SimpleCommand {
  const words: string[] = []
  const redirects: string[] = []
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!
    if (token.kind === 'op') {
      const next = tokens[i + 1]
      // Skip `&1` / `&2` fd duplication like `> &1` or `2>&1`.
      if (next?.kind === 'op' && next.value === '&') {
        i += 2
        continue
      }
      if (token.value.endsWith('>&')) {
        if (next?.kind === 'word') i += 1
        continue
      }
      if (OUTPUT_REDIR.test(token.value) && next?.kind === 'word') {
        redirects.push(next.value)
        i += 1
      } else if (next?.kind === 'word') {
        // Input, heredoc, or stderr redirection: consume its target without treating it as written.
        i += 1
      }
      continue
    }
    words.push(token.value)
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
  takesValue: ReadonlySet<string> = new Set(),
): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--') return false
    if (!arg.startsWith('-') || arg === '-') continue
    if (arg.startsWith('--')) {
      const name = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg
      if (longFlags.includes(name)) return true
      if (takesValue.has(arg)) i += 1
      continue
    }
    for (let j = 1; j < arg.length; j += 1) {
      if (shortChars.includes(arg[j]!)) return true
    }
    if (takesValue.has(arg)) i += 1
  }
  return false
}

function positionalArgs(args: readonly string[], takesValue: ReadonlySet<string>): string[] {
  const out: string[] = []
  let literal = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (!literal && arg === '--') {
      literal = true
      continue
    }
    if (!literal && arg.startsWith('-') && arg !== '-') {
      if (takesValue.has(arg)) i += 1
      continue
    }
    out.push(arg)
  }
  return out
}

function rmTargets(args: readonly string[]): string[] {
  if (hasFlag(args, ['--recursive', '--interactive', '--dir'], 'rRiId')) return []
  return positionalArgs(args, new Set())
}

function mvTargets(args: readonly string[]): string[] {
  const takesValue = new Set(['-t', '--target-directory', '-S', '--suffix'])
  if (hasFlag(args, ['--no-clobber', '--interactive', '--update'], 'niu', takesValue)) return []
  let targetDir: string | undefined
  const positional: string[] = []
  let literal = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (!literal && arg === '--') {
      literal = true
      continue
    }
    if (!literal && (arg === '-t' || arg === '--target-directory')) {
      targetDir = args[++i]
      continue
    }
    if (!literal && arg.startsWith('--target-directory=')) {
      targetDir = arg.slice('--target-directory='.length)
      continue
    }
    if (!literal && (arg === '-S' || arg === '--suffix' || arg === '--backup')) {
      if (arg !== '--backup') i += 1
      continue
    }
    if (!literal && arg.startsWith('-') && arg !== '-') continue
    positional.push(arg)
  }
  if (targetDir !== undefined) {
    if (!cleanShellPath(targetDir)) return []
    return [
      ...positional,
      ...positional.map((src) => path.posix.join(targetDir!, path.posix.basename(src))),
    ]
  }
  if (positional.length < 2) return []
  const dst = positional.at(-1)!
  const sources = positional.slice(0, -1)
  if (sources.length > 1 || dst.endsWith('/')) {
    if (!cleanShellPath(dst)) return []
    return [...sources, ...sources.map((src) => path.posix.join(dst, path.posix.basename(src)))]
  }
  return [sources[0]!, dst]
}

function copyDestinationTargets(args: readonly string[], isInstall: boolean): string[] {
  const takesValue = isInstall
    ? new Set([
        '-t',
        '--target-directory',
        '-g',
        '-m',
        '-o',
        '-S',
        '--group',
        '--mode',
        '--owner',
        '--suffix',
      ])
    : new Set(['-t', '--target-directory', '-S', '--suffix'])
  if (
    isInstall
      ? hasFlag(args, ['--directory'], 'd', takesValue)
      : hasFlag(
          args,
          ['--no-clobber', '--interactive', '--update', '--recursive', '--archive'],
          'niurRa',
          takesValue,
        )
  ) {
    return []
  }
  let targetDir: string | undefined
  const positional: string[] = []
  let literal = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (!literal && arg === '--') {
      literal = true
      continue
    }
    if (!literal && (arg === '-t' || arg === '--target-directory')) {
      targetDir = args[++i]
      continue
    }
    if (!literal && arg.startsWith('--target-directory=')) {
      targetDir = arg.slice('--target-directory='.length)
      continue
    }
    if (!literal && arg.startsWith('-') && arg !== '-') {
      if (takesValue.has(arg)) i += 1
      continue
    }
    positional.push(arg)
  }
  if (targetDir !== undefined) {
    if (!cleanShellPath(targetDir)) return []
    return positional.map((src) => path.posix.join(targetDir!, path.posix.basename(src)))
  }
  if (positional.length < 2) return []
  const dst = positional.at(-1)!
  const sources = positional.slice(0, -1)
  if (sources.length > 1 || dst.endsWith('/')) {
    if (!cleanShellPath(dst)) return []
    return sources.map((src) => path.posix.join(dst, path.posix.basename(src)))
  }
  return [dst]
}

function lnTargets(args: readonly string[]): string[] {
  const takesValue = new Set(['-S', '-t', '--suffix', '--target-directory'])
  if (hasFlag(args, ['--interactive'], 'i', takesValue)) return []
  let targetDir: string | undefined
  const positional: string[] = []
  let literal = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (!literal && arg === '--') {
      literal = true
      continue
    }
    if (!literal && (arg === '-t' || arg === '--target-directory')) {
      targetDir = args[++i]
      continue
    }
    if (!literal && arg.startsWith('--target-directory=')) {
      targetDir = arg.slice('--target-directory='.length)
      continue
    }
    if (!literal && arg.startsWith('-') && arg !== '-') {
      if (takesValue.has(arg)) i += 1
      continue
    }
    positional.push(arg)
  }
  if (targetDir !== undefined) {
    if (!cleanShellPath(targetDir)) return []
    return positional.map((src) => path.posix.join(targetDir!, path.posix.basename(src)))
  }
  if (positional.length < 2) return []
  const dst = positional.at(-1)!
  const sources = positional.slice(0, -1)
  if (sources.length > 1 || dst.endsWith('/')) {
    if (!cleanShellPath(dst)) return []
    return sources.map((src) => path.posix.join(dst, path.posix.basename(src)))
  }
  return [dst]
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
      const next = cleanShellPath(raw)
      if (!next || raw?.startsWith('~')) return []
      if (isAbsoluteShellPath(next)) {
        repoDir = next
      } else {
        const joined = repoDir
          ? path.posix.normalize(path.posix.join(repoDir, next))
          : path.posix.normalize(next)
        if (joined === '..' || joined.startsWith('../')) return []
        repoDir = joined === '.' ? '' : joined
      }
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
    return prefix(mvTargets(rest))
  }
  if (sub === 'rm') {
    if (hasFlag(rest, ['--dry-run', '--cached', '--recursive'], 'nr')) return []
    return prefix(positionalArgs(rest, new Set()))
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
    const file = unquote(named[1]!.replace(/\t.*$/, ''))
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

/** The file a patch's `--- ` or `+++ ` line names; undefined for none (/dev/null). */
export function patchedFile(named: string): string | undefined {
  const file = unquote(named.replace(/\t.*$/, ''))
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
    (scope === '' ||
      fileKey(relative) === scope ||
      fileKey(relative).startsWith(`${scope}${path.sep}`)) &&
    (scope === '' || fileKey(relative) !== scope)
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
      if (inScope(cleaned)) out.add(cleaned.split(path.sep).join('/'))
    }
  }
  return [...out]
}

/** `files` (as git names them) that are explicitly named in `own` (exact file match only). */
export function ownOnly(files: readonly string[], own: readonly string[]): string[] {
  const keys = new Set(
    own
      .map((entry) => entry.replace(/\/+$/, ''))
      .filter((entry) => entry !== '' && entry !== '.')
      .map(fileKey),
  )
  return files.filter((file) => matchesFileSet(file, keys))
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
