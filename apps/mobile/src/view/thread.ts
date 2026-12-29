import { withoutT3Marks } from '../../../ui/src/engine/chat/t3-text'
import { checkOf } from '../../../ui/src/engine/chat/checks'
import { selectionId } from '../state/schedules'
import type { Source } from '../state/catalog'
import { modelNameOf } from '../state/model-names'
import { providerLook } from './provider-mark'
import { relative } from './paths'
export { relative } from './paths'
import type { ApprovalRequest, Item, ProviderId, UserInputRequest } from '@harness/contracts'
import type { ThreadView } from '../state/thread-model'
import type { ApprovalView, QuestionsView, RowView, StepRunView } from './types'

import { changedFiles, didWhat, doingNow, stepViews, took, toolSteps } from './steps'
import { replyText } from './visuals'

/**
 * A transcript row before wording: messages alone, steps of work together.
 * A settled turn's work is one group, with its notes inside, above its answer.
 */
export type Row =
  | { key: string; kind: 'user' | 'assistant' | 'notice' | 'error'; item: Item }
  | { key: string; kind: 'files'; items: Item[]; turnId: string }
  | {
      key: string
      kind: 'steps'
      items: Item[]
      asking?: ReadonlySet<string>
      activity?: string
      waiting?: boolean
      since?: number
      live: boolean
      settled: boolean
      turnId: string
    }

const STEP_TYPES = new Set<Item['type']>([
  'command',
  'file_change',
  'tool_call',
  'reasoning',
  'unknown',
])

function messageRow(item: Item): Row {
  const kind =
    item.type === 'message' || item.type === 'plan'
      ? item.role === 'user'
        ? 'user'
        : 'assistant'
      : item.type === 'notice'
        ? 'notice'
        : 'error'
  return { key: item.id, kind, item }
}

/** Older history without turn boundaries has no clock or turn summary. */
function historyRows(items: readonly Item[]): Row[] {
  const rows: Row[] = []
  let steps: Item[] = []
  const flush = () => {
    const first = steps[0]
    if (first) {
      rows.push({
        key: `steps:${first.id}`,
        kind: 'steps',
        items: steps,
        live: false,
        settled: false,
        turnId: first.turnId,
      })
    }
    steps = []
  }
  for (const item of items) {
    if (STEP_TYPES.has(item.type)) steps.push(item)
    else {
      flush()
      rows.push(messageRow(item))
    }
  }
  flush()
  return rows
}

// Keep the opening reply and the final words out of the fold, as in chat/rows.ts.
// A prompt sent while the turn worked keeps the agent's reply beside it.
function turnRows(items: readonly Item[], view: ThreadView, live: boolean): Row[] {
  const turnId = items[0]!.turnId
  const says = (item: Item) => item.type === 'message' && item.role === 'assistant'
  let start = 0
  while (start < items.length && (items[start]!.role === 'user' || items[start]!.type === 'notice'))
    start++
  let end = items.length
  while (end > start && says(items[end - 1]!)) end--
  const rows = items.slice(0, start).map(messageRow)
  const inner = items.slice(start, end)
  const first = inner.find((item) => item.type !== 'reasoning' && item.type !== 'notice')
  const reply = start > 0 && first && says(first) ? first : undefined
  if (reply) rows.push(messageRow(reply))
  const last = end === items.length ? inner.findLast(says) : undefined
  const work: Item[] = []
  const kept: Row[] = []
  let asked = false
  for (const item of inner) {
    if (item === reply) continue
    if (item.role === 'user') asked = true
    if (STEP_TYPES.has(item.type) || (says(item) && !asked && item !== last)) work.push(item)
    else kept.push(messageRow(item))
    if (says(item)) asked = false
  }
  const timed = view.turnStarted[turnId] !== undefined && view.turnEnded[turnId] !== undefined
  // An answer without a prompt or steps (partial history) still uses the metadata line.
  if (work.length || (live ? start > 0 : timed || view.turnStatus[turnId] !== 'completed')) {
    const tail = items.at(-1)!
    const waiting = live && (view.approvals.length > 0 || view.userInputs.length > 0)
    // Keep the row and its open parts in place through the last delta, Stop and completion.
    // Only the activity, not the streaming answer's text, can invalidate its layout.
    rows.push({
      key: 'work:' + turnId,
      kind: 'steps',
      items: work,
      asking: live ? view.waitingSteps : undefined,
      waiting,
      activity: !live
        ? undefined
        : view.doing || (says(tail) && tail.status === 'started' ? 'Writing' : undefined),
      since: live ? (view.turnStarted[turnId] ?? items[0]!.createdAt) : undefined,
      live,
      settled: !live,
      turnId,
    })
  }
  rows.push(...kept, ...items.slice(end).map(messageRow))
  if (live) return rows
  const files = items.filter(
    (item) =>
      item.type === 'file_change' && item.status === 'completed' && (item.path || item.text),
  )
  if (files.length) rows.push({ key: 'files:' + turnId, kind: 'files', turnId, items: files })
  return rows
}

const finished = new WeakMap<
  Item,
  { items: Item[]; rows: Row[]; start?: number; end?: number; status?: string }
>()
function finishedRows(items: Item[], view: ThreadView) {
  const first = items[0]!
  const start = view.turnStarted[first.turnId],
    end = view.turnEnded[first.turnId],
    status = view.turnStatus[first.turnId]
  const old = finished.get(first)
  if (
    old &&
    old.start === start &&
    old.end === end &&
    old.status === status &&
    old.items.length === items.length &&
    old.items.every((item, i) => item === items[i])
  )
    return old.rows
  const rows = turnRows(items, view, false)
  finished.set(first, { items, rows, start, end, status })
  return rows
}

/**
 * A line in the agent's own words that is not completed is something it waits for by itself (it
 * compacts the conversation, its service does not answer). That is so only while its turn runs:
 * one the turn ended in stays open or failed in the log, and the turn says how it ended.
 */
function waitIsOver(item: Item, view: ThreadView): boolean {
  if (item.type !== 'notice' || item.notice || item.status === 'completed') return false
  return item.status === 'failed' || !view.running || item.turnId !== view.activeTurnId
}

export function buildRows(view: ThreadView, items = view.items): Row[] {
  const rows: Row[] = []
  let turn: Item[] = []
  let checks: Map<string, Map<string, Item>> | undefined
  const flush = () => {
    const first = turn[0]
    if (!first) return
    const working = view.running && first.turnId === view.activeTurnId
    const settled = !working && view.turnStatus[first.turnId] !== undefined
    rows.push(
      ...(settled
        ? finishedRows(turn, view)
        : working
          ? turnRows(turn, view, true)
          : historyRows(turn)),
    )
    turn = []
  }
  for (const item of items) {
    if (item.subagent?.check) {
      checks ??= new Map()
      const group = checks.get(item.turnId) ?? new Map<string, Item>()
      const source = checkOf(item, item.subagent, '').agent
      group.delete(source)
      group.set(source, item)
      checks.set(item.turnId, group)
      continue
    }
    if (item.type === 'plan' && item.status !== 'started' && !item.text?.trim()) continue
    if (item.type === 'reasoning' && !item.text?.trim()) continue
    if (waitIsOver(item, view)) continue
    if (turn[0] && turn[0].turnId !== item.turnId) flush()
    turn.push(item)
  }
  flush()
  if (checks) {
    // A late report follows the checked answer and files, even across pages.
    for (let i = rows.length - 1; i >= 0 && checks.size; i--) {
      const row = rows[i]!
      const id = 'item' in row ? row.item.turnId : row.turnId
      const group = checks.get(id)
      if (!group) continue
      checks.delete(id)
      rows.splice(
        i + 1,
        0,
        ...Array.from(group.values(), (item): Row => ({
          key: item.id,
          kind: 'assistant',
          item,
        })),
      )
    }
  }
  return rows
}

/** Whether a row's wording can still be reused: the same items, the same liveness. */
export function sameRow(left: Row, right: Row): boolean {
  if (left === right) return true
  if (left.kind !== right.kind || left.key !== right.key) return false
  if (left.kind === 'steps' && right.kind === 'steps') {
    if (left.settled || right.settled) return false
    return (
      left.asking === right.asking &&
      left.activity === right.activity &&
      left.waiting === right.waiting &&
      left.since === right.since &&
      left.live === right.live &&
      left.settled === right.settled &&
      left.items.length === right.items.length &&
      left.items.every((item, index) => item === right.items[index])
    )
  }
  return 'item' in left && 'item' in right && left.item === right.item
}

// Keep the wording and actions of chat/Check.tsx. The report is Markdown.
function checkRow(item: Item, cwd: string, sources: readonly Source[]): RowView {
  const agent = item.subagent!
  const { state, queued, report = '', changed, ms } = checkOf(item, agent, cwd)
  const source = sources.find((s) => s.provider === agent.provider && s.agent === agent.agent)
  const name =
    source?.name ??
    (agent.provider ? providerLook(agent.provider, agent.agent).label : agent.name || 'Agent')
  const model = agent.model && modelNameOf(source?.models ?? [], agent.model)
  const clean = state === 'done' && /^\W*no problems found\W*$/i.test(report)
  const found = state === 'done' && !clean && !!report
  const failed = state === 'failed' || (state === 'done' && !report)
  const title =
    state === 'running'
      ? `${name} ${queued ? 'will check' : 'is checking'} the changes`
      : state === 'stopped'
        ? `${name} was stopped checking the changes`
        : clean
          ? `${name} found no problems`
          : found
            ? `${name} checked the changes`
            : `${name} could not finish the check`
  const facts = [model, queued ? 'Waiting its turn' : ms && ms >= 1000 ? took(ms) : ''].filter(
    Boolean,
  )
  const extra =
    changed &&
    `It also changed ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ` and ${changed.length - 5} more` : ''}.`
  const action =
    state === 'running'
      ? 'Stop'
      : item.shortened?.summary
        ? 'Show full report'
        : failed && agent.provider
          ? 'Check again'
          : found
            ? 'Send to the agent'
            : undefined
  return {
    key: item.id,
    kind: 'assistant',
    streaming: false,
    text: [
      `**${title}**`,
      facts.join(' · '),
      found || failed ? report || 'It gave no answer.' : '',
      extra,
    ]
      .filter(Boolean)
      .join('\n\n'),
    check: {
      title,
      action,
      name,
      turnId: item.turnId,
      choice: agent.provider
        ? selectionId({ provider: agent.provider, agent: agent.agent, model: agent.model })
        : undefined,
    },
  }
}

export function rowView(
  row: Row,
  view: ThreadView,
  cwd = '',
  sources: readonly Source[] = [],
): RowView {
  if (row.kind === 'files')
    return { key: row.key, kind: 'files', turnId: row.turnId, files: changedFiles(row.items, cwd) }
  if (row.kind === 'steps') {
    const from = view.turnStarted[row.turnId]
    const to = view.turnEnded[row.turnId]
    const status = view.turnStatus[row.turnId]
    const prefix =
      status === 'interrupted'
        ? 'Stopped early after'
        : status === 'failed'
          ? 'Failed after'
          : 'Worked for'
    const ended =
      from !== undefined && to !== undefined
        ? prefix + ' ' + took(to - from)
        : status === 'interrupted'
          ? 'Stopped'
          : status === 'failed'
            ? 'Failed'
            : ''
    const runs = stepRuns(row.items, cwd)
    if (row.asking?.size) {
      for (const run of runs) {
        run.steps = run.steps.map((step) =>
          row.asking!.has(step.id)
            ? {
                ...step,
                running: false,
                since: null,
                added: null,
                removed: null,
                note: 'Needs you',
              }
            : step,
        )
      }
    }
    const summary = row.live
      ? row.waiting
        ? 'Waiting for you'
        : doingNow(row.items, cwd, row.activity)
      : row.settled
        ? [ended, didWhat(toolSteps(row.items, cwd))].filter(Boolean).join(' · ')
        : ''
    return {
      key: row.key,
      kind: 'steps',
      createdAt: row.items[0]?.createdAt,
      stepStartedAt: row.since,
      live: row.live,
      waiting: row.waiting === true,
      settled: row.settled,
      summary: summary || (row.settled && runs.length ? 'Show work' : ''),
      failed: status === 'failed',
      runs,
    }
  }
  const { item } = row
  if (item.subagent?.check) return checkRow(item, cwd, sources)
  switch (row.kind) {
    case 'user':
      return {
        key: row.key,
        createdAt: item.createdAt,
        kind: 'user',
        text: withoutT3Marks(item.text ?? ''),
        attachments: item.attachments ?? [],
      }
    case 'assistant':
      return {
        key: row.key,
        createdAt: item.createdAt,
        kind: 'assistant',
        text: replyText(item.text ?? '', item.status === 'started'),
        streaming: item.status === 'started',
      }
    case 'notice':
      return { key: row.key, createdAt: item.createdAt, kind: 'notice', text: noticeText(item) }
    case 'error':
      return {
        key: row.key,
        createdAt: item.createdAt,
        kind: 'error',
        text: item.text ?? 'Something went wrong.',
      }
  }
}

export function stepRuns(items: readonly Item[], cwd = ''): StepRunView[] {
  const runs: StepRunView[] = []
  let run: StepRunView | undefined
  for (const item of items) {
    const steps = stepViews(item, cwd)
    if (!steps.length) continue
    if (!run || item.type === 'message') {
      run = { id: 'run:' + item.id, steps: [] }
      runs.push(run)
    }
    run.steps.push(...steps)
    if (item.type === 'message') run = undefined
  }
  return runs
}

export function stepItem(row: Row, id: string, cwd: string) {
  if (row.kind !== 'steps') return
  return row.items.find(
    (item) =>
      item.type !== 'message' &&
      (item.id === id || stepViews(item, cwd).some((step) => step.id === id)),
  )
}

export function partlyShown(row: Row, part: string, cwd = ''): string | undefined {
  if (!part.startsWith('step:')) return
  const item = stepItem(row, part.slice(5), cwd)
  return item?.shortened ? item.id : undefined
}

const PROVIDER_NAMES = new Map<ProviderId, string>([
  ['codex', 'Codex'],
  ['claude-code', 'Claude Code'],
  ['grok', 'Grok'],
  ['cursor', 'Cursor'],
  ['opencode', 'OpenCode'],
  ['antigravity', 'Antigravity'],
  ['pi', 'Pi'],
  ['acp', 'Agent'],
  ['api', 'API'],
])

function noticeText(item: Item): string {
  const notice = item.notice
  if (!notice) return firstLine(item.text ?? '')
  const name = PROVIDER_NAMES.get(notice.provider) ?? notice.provider
  return `Continued with ${name}${notice.model ? ` · ${notice.model}` : ''}`
}

// Control, zero-width and direction-changing characters: they draw as nothing, or reorder the text
// around them, so a command could read as another one. Line breaks and tabs stay.
const HIDDEN =
  // eslint-disable-next-line no-misleading-character-class -- each is meant on its own
  /[\p{Cc}\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0d\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e0fff}]/gu

/** What is about to be allowed, with every character that would hide in it written out. */
export function plainly(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(HIDDEN, (character) =>
      character === '\n' || character === '\t'
        ? character
        : `<U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
    )
}

export function approvalView(request: ApprovalRequest, projectPath: string | null): ApprovalView {
  const title =
    request.kind === 'command'
      ? 'Run this command?'
      : request.kind === 'file_change'
        ? 'Change this file?'
        : 'Allow this access?'
  const subject =
    request.kind === 'command'
      ? (request.command ?? null)
      : request.kind === 'file_change' && request.path
        ? relative(request.path, projectPath)
        : (request.command ?? request.path ?? null)
  const cwd = request.cwd ? relative(request.cwd, projectPath) : null
  const reason = request.reason?.trim()
  return {
    id: request.id,
    kind: request.kind,
    path: request.path ? plainly(request.path) : null,
    folder: request.cwd ? plainly(request.cwd) : null,
    title,
    subject: subject === null ? null : plainly(subject),
    // Some engines give the file's name as the reason; it says nothing the subject does not.
    reason: reason && reason !== subject ? plainly(reason) : null,
    where: cwd && cwd !== '.' ? plainly(cwd) : null,
  }
}

export function questionsView(request: UserInputRequest): QuestionsView {
  return {
    id: request.id,
    // Answers go back by question id, so a repeated one could not be answered on its own; shown,
    // it would also open with what was typed for the first, a secret included.
    questions: request.questions
      .filter((question, index, all) => all.findIndex((one) => one.id === question.id) === index)
      .map((question) => ({
        id: question.id,
        header: question.header,
        question: question.question,
        options: (question.options ?? []).map((option) => ({
          label: option.label,
          detail: option.description,
        })),
        multiple: question.multiSelect ?? false,
        other: question.allowOther || !question.options?.length,
        secret: question.secret,
      })),
  }
}

export function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

export function firstLine(text: string): string {
  const line = text.trim().split('\n')[0] ?? ''
  return line.length > 120 ? `${cutText(line, 120)}…` : line
}

/** A cut must not end on the first half of a surrogate pair, or it splits an emoji. */
function cutText(text: string, limit: number): string {
  const cut = text.slice(0, limit)
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut
}
