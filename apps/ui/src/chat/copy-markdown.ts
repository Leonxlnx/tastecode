/**
 * A chat as Markdown, for "Copy as Markdown" in a chat's menu (ChatList). Built in the window from
 * the items it already holds, so nothing new is asked of the host.
 *
 * What goes in, after Sable's export (server/core/chat-markdown.ts): the title and a line about the
 * chat, then in order what you wrote and what the agent wrote, its questions with your answers, its
 * notes, and under each turn a short list of its steps: commands it ran, files it changed with
 * their line counts, helpers it started, the rest counted. Thinking, tool output and ids stay out.
 */
import { isVoiceMessage } from '@harness/contracts/voice-message'
import type { ChatFile, ChatItem } from '@yolren/contracts'
import { fileMark } from '../engine/chat/voice-messages'
import { letGoWords } from '../features/questions/wait'
import { scriptOf } from './command-words'
import { compactionOf, compactionWords, withCompactions } from './compaction'
import { asOneTurn } from './one-turn'
import { visualsAsMarkdown } from './visualSpec'

export type MarkdownChat = {
  title: string
  /** The agent's name as people know it. */
  agent?: string
  model?: string
  /** The folder it works in ('' : none). */
  cwd: string
  /** Its earliest turns could not be read in time: the copy says so. */
  partial?: boolean
}

type Tool = Extract<ChatItem, { kind: 'tool' }>
type Turn = Extract<ChatItem, { kind: 'turn' }>

/** Inline code that survives backticks inside it. */
export function inlineCode(text: string): string {
  const one = text.replace(/\s*\n\s*/g, ' ').trim()
  let fence = '`'
  while (one.includes(fence)) fence += '`'
  const pad = one.startsWith('`') || one.endsWith('`') ? ' ' : ''
  return `${fence}${pad}${one}${pad}${fence}`
}

/** A path as the chat shows it: inside the chat's folder relative to it, with forward slashes. */
function shownPath(path: string, cwd: string): string {
  const slashes = (value: string) => value.replace(/\\/g, '/')
  const file = slashes(path)
  const root = slashes(cwd).replace(/\/+$/, '')
  if (root && file.toLowerCase().startsWith(`${root.toLowerCase()}/`))
    return file.slice(root.length + 1)
  return file
}

/** "45 s", "1 min 12 s", "2 h 3 min". */
function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`
  const h = Math.floor(m / 60)
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** A message's own text: only the blank lines around it go, never what is inside it. */
const body = (text: string) => text.replace(/^(?:[ \t]*\r?\n)+/, '').replace(/\s+$/, '')

/** A command on one line: its first line, cut when long. */
function commandLine(command: string): string {
  const lines = command.trim().split('\n')
  const first = (lines[0] ?? '').trim()
  const cut = first.length > 160 ? `${first.slice(0, 159).trimEnd()}…` : first
  return lines.length > 1 ? `${cut} …` : cut
}

const OUTCOME: Record<Tool['state'], string> = {
  done: '',
  failed: ' (failed)',
  denied: ' (not allowed)',
  running: ' (did not finish)',
  asking: ' (did not finish)',
}

/** One turn's steps as a short list, with its length; '' when it took none. */
function stepsBlock(tools: Tool[], turn: Turn | undefined, cwd: string): string {
  const lines: string[] = []
  let read = 0
  let searched = 0
  let fetched = 0
  let other = 0
  const edited: ChatFile[] = []
  for (const tool of tools) {
    if (tool.tool === 'run')
      lines.push(
        `- Ran ${inlineCode(commandLine(scriptOf(tool.full ?? tool.detail ?? tool.title)))}${OUTCOME[tool.state]}`,
      )
    else if (tool.tool === 'agent')
      lines.push(`- Started a subagent: ${tool.helper?.task ?? tool.title}${OUTCOME[tool.state]}`)
    else if (tool.tool === 'edit') {
      if (tool.file && !edited.some((file) => file.path === tool.file!.path)) edited.push(tool.file)
    } else if (tool.tool === 'read') read += 1
    else if (tool.tool === 'search') searched += 1
    else if (tool.tool === 'web') fetched += 1
    else other += 1
  }
  // The turn's own list of changed files has the whole turn's counts; a turn still under way
  // has only its edits so far.
  for (const file of turn ? turn.files : edited) {
    const counts = [file.added ? `+${file.added}` : '', file.removed ? `−${file.removed}` : '']
      .filter(Boolean)
      .join(' ')
    lines.push(
      `- ${file.created ? 'Created' : 'Changed'} ${inlineCode(shownPath(file.path, cwd))}${counts ? `: ${counts}` : ''}`,
    )
  }
  const also = [
    read ? `read ${plural(read, 'file')}` : '',
    searched ? `searched ${plural(searched, 'time')}` : '',
    fetched ? `looked on the web ${plural(fetched, 'time')}` : '',
    other ? plural(other, 'other step') : '',
  ].filter(Boolean)
  if (also.length > 0) {
    const words =
      also.length > 1 ? `${also.slice(0, -1).join(', ')} and ${also[also.length - 1]}` : also[0]!
    lines.push(
      lines.length > 0 ? `- Also ${words}` : `- ${words[0]!.toUpperCase()}${words.slice(1)}`,
    )
  }
  if (lines.length === 0) return ''
  const steps = tools.length
  const took = turn && turn.ms >= 1000 ? `, ${duration(turn.ms)}` : ''
  return [`**Steps** (${steps}${took})`, '', ...lines].join('\n')
}

/** What a message of yours says, attachments named where they sat. */
function saidText(item: Extract<ChatItem, { kind: 'user' }>): string {
  return body(
    item.parts
      .map((part) =>
        'text' in part
          ? part.text
          : 'image' in part
            ? `[image: ${part.image}]`
            : isVoiceMessage(part.file)
              ? fileMark(part.file)
              : `[file: ${part.file}]`,
      )
      .join(''),
  )
}

export function chatMarkdown(chat: MarkdownChat, items: readonly ChatItem[]): string {
  const agent = chat.agent || 'Agent'
  const about = [chat.agent, chat.model, chat.cwd ? inlineCode(chat.cwd) : ''].filter(Boolean)
  const out: string[] = [`# ${chat.title.trim() || 'Chat'}`]
  if (about.length > 0) out.push(about.join(' · '))
  if (chat.partial) out.push('*The start of this chat is missing: it could not be read.*')
  let speaker: 'you' | 'agent' | null = null
  let tools: Tool[] = []
  const say = (who: 'you' | 'agent') => {
    if (speaker === who) return
    speaker = who
    out.push(`## ${who === 'you' ? 'You' : agent}`)
  }
  const endTurn = (turn: Turn | undefined) => {
    const steps = stepsBlock(tools, turn, chat.cwd)
    if (steps) {
      say('agent')
      out.push(steps)
    }
    tools = []
    if (turn?.state === 'failed')
      out.push(`*The turn failed${turn.error ? `: ${turn.error.trim()}` : '.'}*`)
    else if (turn?.state === 'stopped') out.push('*Stopped.*')
  }
  for (const item of withCompactions(asOneTurn(items).items)) {
    switch (item.kind) {
      case 'user': {
        // A message still waiting for the turn under way comes after it.
        if (item.queued) break
        const text = saidText(item)
        if (!text) break
        if (tools.length > 0) endTurn(undefined)
        say('you')
        out.push(text)
        break
      }
      case 'text': {
        const text = body(visualsAsMarkdown(item.text))
        if (!text) break
        say('agent')
        out.push(text)
        break
      }
      case 'tool':
        // A helper's own calls belong to the helper's chat.
        if (item.parent === undefined) tools.push(item)
        break
      case 'question': {
        say('agent')
        for (const question of item.questions) {
          const answer = item.answers?.[question.question]
          out.push(
            `**Asked:** ${question.question.trim()}\n\n**Answer:** ${answer?.trim() || (item.letGo ? letGoWords(item.letGo) : item.state === 'skipped' ? 'skipped' : 'none')}`,
          )
        }
        break
      }
      case 'notice': {
        const compacted = compactionOf(item)
        const words = compacted ? compactionWords(compacted, duration) : item.text.trim()
        out.push(`> ${item.tone === 'warn' ? 'Warning' : 'Note'}: ${words}`)
        break
      }
      case 'compact':
        out.push(`> Note: ${compactionWords(item, duration)}`)
        break
      case 'wrap': {
        const recap = body(item.recap)
        if (!recap) break
        say('agent')
        out.push(recap)
        break
      }
      case 'turn':
        endTurn(item)
        break
      case 'thinking':
        break
    }
  }
  if (tools.length > 0) endTurn(undefined)
  for (const queued of items) {
    if (queued.kind !== 'user' || !queued.queued) continue
    const text = saidText(queued)
    if (!text) continue
    speaker = null
    say('you')
    out.push(`*Waiting to be sent:*\n\n${text}`)
  }
  return `${out.join('\n\n')}\n`
}
