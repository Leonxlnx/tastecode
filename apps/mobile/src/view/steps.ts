import { relative } from './paths'
import type { Item } from '@harness/contracts'
import { filesOf, mergeFiles } from '../../../ui/src/engine/chat/diff'
import { toolRows, type ToolRow } from '../../../ui/src/engine/chat/items'
import { doingOf, rowTitle } from '../../../ui/src/engine/chat/words'
import { parseToolCall } from './engine-dev'
import {
  isCheck,
  readLines,
  rowDetail,
  shortDetail,
  shortPaths,
  verbAndObject,
} from '../../../ui/src/chat/step-text'
import { changedWords } from '../../../ui/src/chat/word-diff'
import type { FileView, StepBody, StepIcon, StepView } from './types'

/**
 * A turn's work as the desktop words it: one line per step, its verb and what it is on. The
 * tool calls and diffs come from the desktop. On a phone the command's setup can fill the
 * whole line, so the label names the work and the opened step keeps the exact command.
 */

/** A step shorter than this says no time: nearly every read and search is. */
const TIME_FROM_MS = 2000

/** "18s", "3m 12s", "1h 4m", as every time on the desktop. */
export function took(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

type Known = { cwd: string; rows: ToolRow[]; views: StepView[] }
/** Worked out once per item: a new object comes for one that changed, and a turn has hundreds. */
const known = new WeakMap<Item, Known>()

function read(item: Item, cwd: string): Known {
  const before = known.get(item)
  if (before?.cwd === cwd) return before
  const rows = toolRows(item.id, item, cwd)
  const made = {
    cwd,
    rows,
    views: rows.map((row) => ({ ...toolView(row, item), helperId: item.subagent?.id })),
  }
  known.set(item, made)
  return made
}

/** The steps an item is on screen: one, or one per file of a change that touches several. */
export function stepViews(item: Item, cwd: string): StepView[] {
  if (item.type === 'message') return [noteView(item)]
  if (item.type === 'reasoning') return item.text?.trim() ? [thoughtView(item)] : []
  return read(item, cwd).views
}

/** The tool steps of some items, as the desktop counts them: thoughts and notes are none. */
export function toolSteps(items: readonly Item[], cwd: string): ToolRow[] {
  return items.flatMap((item) => (isTool(item) ? read(item, cwd).rows : []))
}

const isTool = (item: Item) =>
  !item.subagent?.check &&
  item.type !== 'plan' &&
  item.type !== 'message' &&
  item.type !== 'reasoning' &&
  item.type !== 'notice' &&
  item.type !== 'error'

const blank = {
  detail: null,
  mono: false,
  added: null,
  removed: null,
  note: null,
  time: null,
  since: null,
  running: false,
  failed: false,
  opens: false,
}

function noteView(item: Item): StepView {
  return { ...blank, id: item.id, icon: 'note', title: item.text?.trim() ?? '' }
}

function thoughtView(item: Item): StepView {
  const running = item.status === 'started'
  const time = !running && item.durationMs ? took(item.durationMs) : null
  return {
    ...blank,
    id: item.id,
    icon: 'thinking',
    title: running ? 'Thinking' : 'Thought',
    time,
    running,
    opens: true,
    hasBody: true,
  }
}

const shell = /^(?:\/(?:[\w.-]+\/)+)?(?:ba|z|da|k)?sh\s+-[a-z]*c\s+/i
const windowsShell =
  /^(?:cmd(?:\.exe)?\s+(?:\/[ds]\s+)*\/c|(?:pwsh|powershell)(?:\.exe)?\s+(?:-\w+\s+)*-command)\s+/i
const wrapper = /^(?:(?:\/usr\/bin\/)?env|exec|command|nohup|time|export)\s+(?:-[-\w]+\s+)*/
const setup = /^(?:cd|pushd|set)\s+(?:"[^"]*"|'[^']*'|[^"';&\n])*(?:&&|[;\n]|$)/
const assignment =
  /^[A-Za-z_]\w*\+?=(?:"[^"]*"|'[^']*'|\$\([^()]*\)|[^\s"';&|$]|\$(?!\())*(?:&&|[\s;]|$)/

// Only a label. Never change the command shown in a permission request or its output.
// Bound the prefix work even for scripts with thousands of assignments or a here-document.
function commandLabel(command: string): string {
  let rest = command.slice(0, 2048).trim()
  for (let n = 0; n < 24 && rest; n++) {
    const invocation = shell.exec(rest) ?? windowsShell.exec(rest)
    if (invocation) {
      rest = rest
        .slice(invocation[0].length)
        .trim()
        .replace(/^(["'])([\s\S]*)\1$/, '$2')
        .trim()
      continue
    }
    const prefix = wrapper.exec(rest) ?? setup.exec(rest) ?? assignment.exec(rest)
    if (!prefix) break
    rest = rest
      .slice(prefix[0].length)
      .trimStart()
      .replace(/^(?:&&|;)\s*/, '')
  }
  if (!rest || /^(?:[A-Za-z_]\w*\+?=|[^\w./\\~-])/.test(rest)) return ''
  return shortPaths(rest.split(/&&|[;|\n<]|\d?>/, 1)[0]!.trim())
}

function commandWords(row: ToolRow, item: Item) {
  const raw = row.full ?? row.detail ?? ''
  const args = item.type === 'tool_call' ? parseToolCall(item.text).args : undefined
  const description = args && !Array.isArray(args) ? args['description'] : undefined
  if (typeof description === 'string' && description.trim() && description.trim() !== raw) {
    const title = rowDetail('other', description)
    return { title, detail: null, mono: false, doing: shortDetail('other', title) }
  }
  const label = commandLabel(raw)
  const sleep = /^sleep (\d+)s?$/.exec(label)
  if (sleep) {
    const duration = plural(Number(sleep[1]), 'second')
    return { title: 'Wait ' + duration, detail: null, mono: false, doing: 'Waiting ' + duration }
  }
  return {
    title: label ? 'Run' : 'Run a command',
    detail: label ? rowDetail('run', label) : null,
    mono: true,
    doing: doingOf({ ...row, detail: label }),
  }
}

/** What a row says of its step, and what of it only the opened step has room for. */
function wordsOf(row: ToolRow) {
  const { verb, object } = verbAndObject(rowTitle(row), row.detail)
  const full = row.tool === 'edit' && row.file ? row.file.path : object || (row.file?.path ?? '')
  const pathy = row.tool === 'read' || (row.tool === 'edit' && Boolean(row.file))
  const file = pathy ? full : undefined
  const short = full ? rowDetail(row.tool, full, file) : ''
  const whole = row.tool === 'run' ? (row.full ?? full) : full
  const more = row.tool === 'run' ? undefined : row.full
  // A narrow row may cut what a wide one has whole: it opens for that as well.
  const cut = short !== whole || (full !== '' && short !== shortDetail(row.tool, full, file))
  return { verb, short, whole, more, cut }
}

function count(n: number) {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

function toolView(row: ToolRow, item: Item): StepView {
  const { verb, short, more, cut } = wordsOf(row)
  const command = row.tool === 'run' ? commandWords(row, item) : undefined
  const running = row.state === 'running'
  const failed = row.state === 'failed'
  const helper = row.helper
  const facts =
    helper &&
    [
      helper.background && 'Background',
      running && helper.needs && 'Needs you',
      helper.name,
      helper.tools && `${count(helper.tools)} ${helper.tools === 1 ? 'tool' : 'tools'}`,
      helper.tokens && `${count(helper.tokens)} tokens`,
      helper.queued ? 'Waiting its turn' : helper.ms && helper.ms >= 1000 ? took(helper.ms) : '',
      failed && 'Failed',
    ]
      .filter(Boolean)
      .join(' · ')
  return {
    id: row.id,
    icon: row.tool satisfies StepIcon,
    title: command?.title ?? verb,
    detail: command ? command.detail : short || null,
    mono: command?.mono ?? false,
    added: row.file?.added ?? null,
    removed: row.file?.removed ?? null,
    note:
      facts ||
      (failed
        ? 'Failed'
        : row.state === 'denied'
          ? 'Not allowed'
          : row.state === 'done' && row.tool === 'run' && isCheck(row.full ?? row.detail ?? '')
            ? 'Passed'
            : null),
    time:
      !helper && !running && row.ms !== undefined && row.ms >= TIME_FROM_MS ? took(row.ms) : null,
    since: running ? (row.at ?? null) : null,
    running,
    failed,
    hasBody: Boolean(command || row.hunks?.length || row.output || cut || more || row.more),
    opens: Boolean(short || row.hunks?.length || row.output || cut || more || row.more),
  }
}

/** What an opened step shows. Asked for when it is opened, never sent with the rows. */
export function stepBody(item: Item, id: string, cwd: string): StepBody | null {
  if (item.type === 'reasoning') {
    return { ...emptyBody, thought: item.text?.trim() ?? '' }
  }
  const row = read(item, cwd).rows.find((one) => one.id === id)
  if (!row) return null
  const { whole, more, cut } = wordsOf(row)
  // The engine trims output. Keep the final tab of a numbered blank line so
  // its number stays in the margin instead of becoming a line of source.
  const output =
    row.tool === 'read' && row.output && !row.cut && item.text?.endsWith('\t')
      ? row.output + '\t'
      : row.output
  const lines = row.tool === 'read' && output ? readLines(output) : undefined
  return {
    ...emptyBody,
    abbreviated: cut || row.tool === 'run',
    whole: whole && (!more || !more.split('\n').includes(whole)) ? whole : null,
    mono: row.tool === 'run',
    more: more ?? null,
    lines: lines ?? null,
    output: lines ? null : (row.output ?? null),
    cut: row.cut === true,
    patch: row.hunks?.length ? patchLines(row.hunks) : null,
    exit: row.exit ?? null,
  }
}

const emptyBody: StepBody = {
  whole: null,
  mono: false,
  more: null,
  lines: null,
  output: null,
  cut: false,
  patch: null,
  thought: null,
  exit: null,
}

/** A change's lines with their numbers: the new file's, and the old one's for a line that went. */
function patchLines(hunks: NonNullable<ToolRow['hunks']>): StepBody['patch'] {
  const out: NonNullable<StepBody['patch']> = []
  for (const [index, hunk] of hunks.entries()) {
    const known = hunk.newStart > 0
    if (index > 0) out.push({ n: '', kind: 'gap', text: known ? 'Line ' + hunk.newStart : 'And' })
    let before = hunk.oldStart
    let after = hunk.newStart
    for (const line of hunk.lines) {
      const text = line.slice(1)
      if (line.startsWith('-'))
        out.push({ n: known && before > 0 ? String(before++) : '', kind: 'removed', text })
      else if (line.startsWith('+'))
        out.push({ n: known ? String(after++) : '', kind: 'added', text })
      else {
        out.push({ n: known ? String(after++) : '', kind: 'same', text })
        before += 1
      }
    }
  }
  // The desktop pairs blocks of removed and added lines in order (diff-ink.ts).
  for (let at = 0; at < Math.min(2000, out.length);) {
    if (out[at]!.kind !== 'removed') {
      at++
      continue
    }
    const start = at
    while (out[at]?.kind === 'removed') at++
    const added = at
    while (out[at]?.kind === 'added') at++
    const pairs = Math.min(added - start, at - added)
    if (pairs > 40) continue
    for (let i = 0; i < pairs; i++) {
      const before = out[start + i]!,
        after = out[added + i]!
      const words = changedWords(before.text, after.text)
      if (words) {
        before.marks = words.old
        after.marks = words.now
      }
    }
  }
  return out
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** What some steps did, in a few words: "Read 4 files, wrote 1, edited 2, ran 4 commands"
    (`summary` in the desktop's chat/items.tsx, which draws and so can't be shared). */
export function didWhat(tools: readonly ToolRow[]): string {
  const made = (tool: ToolRow) => tool.file?.created === true
  const plan = (tool: ToolRow) => tool.name === 'plan_file'
  const n = (kind: ToolRow['tool']) =>
    tools.filter((tool) => tool.tool === kind && !made(tool) && !plan(tool)).length
  const wrote = tools.filter((tool) => tool.tool === 'edit' && made(tool)).length
  // A file edited in five steps is one edited file.
  const edited = new Set(
    tools
      .filter((tool) => tool.tool === 'edit' && !made(tool) && !plan(tool))
      .map((tool) => tool.file?.path ?? tool.detail ?? tool.id),
  ).size
  // "files" once, with the first number: "Read 3 files, edited 2".
  let named = false
  const files = (count: number) => {
    const words = named ? `${count}` : plural(count, 'file')
    named = true
    return words
  }
  const parts = [
    n('read') && `read ${files(n('read'))}`,
    wrote && `wrote ${files(wrote)}`,
    edited && `edited ${files(edited)}`,
    n('search') && `searched ${plural(n('search'), 'time')}`,
    n('run') && `ran ${plural(n('run'), 'command')}`,
    n('web') && `went online ${plural(n('web'), 'time')}`,
    n('agent') && `started ${plural(n('agent'), 'subagent')}`,
    tools.some(plan) && 'wrote the plan',
    n('other') && `used ${plural(n('other'), 'other tool')}`,
  ].filter(Boolean) as string[]
  const words = parts.join(', ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** What the agent does now, for the line under a running turn: "Editing index.html". */
export function doingNow(items: readonly Item[], cwd: string, doing = ''): string {
  // Keep the desktop's announced task, including concurrent helpers. Replace only a
  // literal shell label, even if a parallel read completed after the command started.
  if (doing) {
    if (!doing.startsWith('Running ')) return doing
    const item = items.findLast(
      (i) =>
        i.status === 'started' &&
        isTool(i) &&
        read(i, cwd).rows.some((row) => row.tool === 'run' && doingOf(row) === doing),
    )
    return item ? commandWords(read(item, cwd).rows[0]!, item).doing : doing
  }
  const last = items.at(-1)
  if (!last) return 'Thinking'
  if (last.type === 'message' && last.role === 'assistant' && last.status === 'started')
    return 'Writing'
  if (isTool(last) && last.status === 'started') {
    const step = read(last, cwd).rows.findLast((row) => row.state === 'running')
    if (step) return step.tool === 'run' ? commandWords(step, last).doing : doingOf(step)
  }
  return 'Thinking'
}

/** The files a turn changed, each once, with what came and went. */
export function changedFiles(items: readonly Item[], cwd: string): FileView[] {
  const changes: ReturnType<typeof filesOf> = []
  const opens = new Set<string>()
  for (const item of items) {
    if (item.type !== 'file_change' || item.status !== 'completed') continue
    for (const { file, hunks, more } of read(item, cwd).rows) {
      if (!file) continue
      changes.push(file)
      if (hunks?.length || more) opens.add(file.path)
    }
  }
  return mergeFiles([], changes)
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((file) => {
      const shown = relative(file.path, cwd)
      const at = Math.max(shown.lastIndexOf('/'), shown.lastIndexOf('\\'))
      return {
        path: file.path,
        opens: opens.has(file.path),
        name: shown.slice(at + 1),
        folder: at > 0 ? shown.slice(0, at) : '',
        added: file.added,
        removed: file.removed,
        created: file.created === true,
      }
    })
}

/** All edits of one file in this turn, including separate steps that touched it again. */
export function fileBody(items: readonly Item[], path: string, cwd: string): StepBody | null {
  const hunks = toolSteps(items, cwd).flatMap((row) =>
    row.file?.path === path ? (row.hunks ?? []) : [],
  )
  return hunks.length ? { ...emptyBody, patch: patchLines(hunks) } : null
}
