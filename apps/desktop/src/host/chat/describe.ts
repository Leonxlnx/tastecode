/**
 * Claude Code's tool calls, put into Yolren's words: what kind of thing a call is, what to
 * call it and what it's about (a file, a command), and from its result what it printed or,
 * for an edit, the file and the change itself.
 *
 * The shapes read here are Claude Code's own (a call's `input`, a result's
 * `tool_use_result`); anything not recognized still shows, by its name with its text.
 */
import { isAbsolute, relative, sep } from 'node:path'
import type { ChatFile, ChatHunk, ChatQuestion, ChatToolKind } from '@yolren/contracts'

type Fields = Record<string, unknown>

/** The most of a tool's output that's kept, and of a change's lines. */
const OUTPUT_MAX = 12_000
const LINES_MAX = 600

const str = (value: unknown) => (typeof value === 'string' ? value : '')
const fields = (value: unknown): Fields =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {}

/** A path as the chat shows it: from the chat's folder when it's inside it. */
export function shown(path: string, cwd: string) {
  if (!path || !isAbsolute(path)) return path
  const from = relative(cwd, path)
  return from && !from.startsWith('..') && !isAbsolute(from) ? from.split(sep).join('/') : path
}

const oneLine = (text: string, most = 240) => {
  const line = text.trim().split('\n')[0] ?? ''
  const more = text.trim().includes('\n')
  return line.length > most ? `${line.slice(0, most)}…` : more ? `${line} …` : line
}

/** An address without its scheme. */
const site = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '')

/** A tool's name for people when nothing better is known: "mcp__github__list_issues" is
    "List issues". */
function plain(name: string) {
  const last = name.startsWith('mcp__') ? (name.split('__').pop() ?? name) : name
  const words = last.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase()
}

/** What a call is: its kind, a short name for what it does, and what it does it to. */
export function describe(
  name: string,
  input: unknown,
  cwd: string,
): { tool: ChatToolKind; title: string; detail?: string } {
  const args = fields(input)
  const path = shown(str(args['file_path'] || args['notebook_path'] || args['path']), cwd)
  const some = (detail: string) => (detail ? { detail } : {})
  switch (name) {
    case 'Read':
      return { tool: 'read', title: 'Read', ...some(path) }
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return { tool: 'edit', title: 'Edit', ...some(path) }
    case 'Write':
      return { tool: 'edit', title: 'Write', ...some(path) }
    case 'Bash':
    case 'PowerShell':
      return { tool: 'run', title: 'Run', ...some(oneLine(str(args['command']))) }
    case 'Glob':
    case 'Grep':
      return { tool: 'search', title: 'Search', ...some(oneLine(str(args['pattern']))) }
    case 'WebFetch':
      return { tool: 'web', title: 'Fetch', ...some(site(str(args['url']))) }
    case 'WebSearch':
      return { tool: 'web', title: 'Search the web', ...some(oneLine(str(args['query']))) }
    case 'Task':
    case 'Agent':
      return {
        tool: 'agent',
        title: 'Agent',
        ...some(oneLine(str(args['description']) || str(args['prompt']), 120)),
      }
    case 'Skill':
      return { tool: 'other', title: 'Skill', ...some(str(args['skill'])) }
    case 'ToolSearch':
      return { tool: 'other', title: 'Find tools', ...some(oneLine(str(args['query']))) }
    case 'ExitPlanMode':
      return { tool: 'other', title: 'Plan', ...some(oneLine(str(args['plan']), 120)) }
    default: {
      const server = name.startsWith('mcp__') ? (name.split('__')[1] ?? '') : ''
      return { tool: 'other', title: plain(name), ...some(server) }
    }
  }
}

/** Lines as a change of its own: every one added, or every one removed. */
const linesOf = (text: string, mark: '+' | '-') => {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines.map((line) => mark + line)
}

function count(hunks: ChatHunk[]) {
  let added = 0
  let removed = 0
  for (const hunk of hunks)
    for (const line of hunk.lines) {
      if (line.startsWith('+')) added++
      else if (line.startsWith('-')) removed++
    }
  return { added, removed }
}

/** Keeps a change to LINES_MAX lines; the counts are taken before. */
function capped(hunks: ChatHunk[]): ChatHunk[] {
  let room = LINES_MAX
  const kept: ChatHunk[] = []
  for (const hunk of hunks) {
    if (room <= 0) break
    kept.push(hunk.lines.length > room ? { ...hunk, lines: hunk.lines.slice(0, room) } : hunk)
    room -= hunk.lines.length
  }
  return kept
}

/**
 * The change an edit wants to make, from what it was called with: for the ask ("may it
 * change this?"), before anything is written. Line numbers aren't known yet.
 */
export function proposed(
  name: string,
  input: unknown,
  cwd: string,
): { file: ChatFile; hunks: ChatHunk[] } | null {
  const args = fields(input)
  const path = shown(str(args['file_path']), cwd)
  if (!path) return null
  let hunks: ChatHunk[]
  if (name === 'Write') {
    hunks = [{ oldStart: 0, newStart: 1, lines: linesOf(str(args['content']), '+') }]
  } else if (name === 'Edit') {
    hunks = [
      {
        oldStart: 0,
        newStart: 0,
        lines: [...linesOf(str(args['old_string']), '-'), ...linesOf(str(args['new_string']), '+')],
      },
    ]
  } else if (name === 'MultiEdit' && Array.isArray(args['edits'])) {
    hunks = args['edits'].map((edit: unknown) => ({
      oldStart: 0,
      newStart: 0,
      lines: [
        ...linesOf(str(fields(edit)['old_string']), '-'),
        ...linesOf(str(fields(edit)['new_string']), '+'),
      ],
    }))
  } else return null
  return { file: { path, ...count(hunks) }, hunks: capped(hunks) }
}

export type Outcome = {
  output?: string
  cut?: boolean
  file?: ChatFile
  hunks?: ChatHunk[]
}

/** A result's text as the agent got it: a string, or the text blocks of a list. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block: unknown) => (fields(block)['type'] === 'text' ? str(fields(block)['text']) : ''))
    .filter(Boolean)
    .join('\n')
}

function clip(text: string): Pick<Outcome, 'output' | 'cut'> {
  const clean = text.replace(/<\/?tool_use_error>/g, '').trim()
  if (!clean) return {}
  return clean.length > OUTPUT_MAX
    ? { output: clean.slice(0, OUTPUT_MAX), cut: true }
    : { output: clean }
}

/**
 * What a finished call left: for an edit the file and its change, for a command what it
 * printed, otherwise the result's text. `result` is Claude Code's structured result
 * (`tool_use_result`), `content` what the agent itself was given.
 */
export function outcome(
  name: string,
  result: unknown,
  content: unknown,
  failed: boolean,
  cwd: string,
): Outcome {
  if (failed) return clip(typeof result === 'string' ? result : textOf(content))
  const got = fields(result)
  if (name === 'Edit' || name === 'MultiEdit' || name === 'Write' || name === 'NotebookEdit') {
    const path = shown(str(got['filePath'] || got['notebook_path']), cwd)
    const patch = Array.isArray(got['structuredPatch']) ? got['structuredPatch'] : []
    let hunks: ChatHunk[] = patch.map((hunk: unknown) => {
      const one = fields(hunk)
      return {
        oldStart: Number(one['oldStart']) || 0,
        newStart: Number(one['newStart']) || 0,
        lines: Array.isArray(one['lines']) ? one['lines'].map(String) : [],
      }
    })
    const created = got['type'] === 'create'
    if (created) hunks = [{ oldStart: 0, newStart: 1, lines: linesOf(str(got['content']), '+') }]
    if (!path) return clip(textOf(content))
    return {
      file: { path, ...count(hunks), ...(created ? { created } : {}) },
      hunks: capped(hunks),
    }
  }
  if (name === 'Bash' || name === 'PowerShell') {
    const out = str(got['stdout'])
    const err = str(got['stderr'])
    return clip(out && err ? `${out}\n${err}` : out || err)
  }
  if (name === 'Read') {
    const file = fields(got['file'])
    const lines = Number(file['numLines'])
    return lines ? { output: `${lines} ${lines === 1 ? 'line' : 'lines'}` } : {}
  }
  return clip(textOf(content))
}

/** The questions of an AskUserQuestion call, as Yolren shows them. */
export function questionsOf(input: unknown): ChatQuestion[] {
  const list = fields(input)['questions']
  if (!Array.isArray(list)) return []
  return list.flatMap((each: unknown): ChatQuestion[] => {
    const one = fields(each)
    const question = str(one['question'])
    const options = Array.isArray(one['options'])
      ? one['options'].flatMap((option: unknown) => {
          const label = str(fields(option)['label'])
          const detail = str(fields(option)['description'])
          return label ? [{ label, ...(detail ? { detail } : {}) }] : []
        })
      : []
    if (!question) return []
    const header = str(one['header'])
    return [
      { question, ...(header ? { header } : {}), multi: one['multiSelect'] === true, options },
    ]
  })
}

/**
 * What "don't ask again" would cover, from Claude Code's own suggestions for an ask, kept
 * to this chat: whatever it suggests, it's never written to a settings file from here.
 * Returns the words for the button and the permissions to send back with the answer.
 */
export function always(suggestions: unknown): { label: string; updates: unknown[] } | null {
  if (!Array.isArray(suggestions) || suggestions.length === 0) return null
  const updates = suggestions.map((each: unknown) => ({ ...fields(each), destination: 'session' }))
  const first = fields(suggestions[0])
  if (first['type'] === 'setMode' && first['mode'] === 'acceptEdits')
    return { label: 'Allow all edits in this chat', updates }
  if (first['type'] === 'addRules' && Array.isArray(first['rules'])) {
    const rule = fields(first['rules'][0])
    const what = str(rule['ruleContent']) || plain(str(rule['toolName']))
    if (what) return { label: `Always allow ${oneLine(what, 48)}`, updates }
  }
  if (first['type'] === 'addDirectories')
    return { label: 'Allow this folder in this chat', updates }
  return null
}

/** A pull request's address in some text, if there is one. */
export function pullRequestIn(text: string): { url: string; number: number } | null {
  const found = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/.exec(text)
  return found ? { url: found[0], number: Number(found[1]) } : null
}
