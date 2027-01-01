/**
 * The server's items, put into the chat's rows: what an agent wrote, thought, ran, changed
 * and called, as the interface draws them. The server's model is the same for every provider
 * (an adapter per provider translates into it), so nothing here knows which one it was: a
 * tool is told by its name, a change by its diff.
 *
 * The words for tools and their details follow the desktop host's (host/chat/describe.ts),
 * which this stands in for.
 */
import type { ChatHunk, ChatItem, ChatToolKind } from '@yolren/contracts'
import { scriptOf, shownCommand, withoutProject } from '../../chat/command-words'
import { PRODUCT_NAME } from '../../product'
import { parseToolCall, toolArgumentSnippet, type Item, type Subagent } from '../core/dev'
import { parseJsonSequence } from '../lib/tool-call-text.js'
import { plainOutput } from './ansi'
import { capped, parseDiff, type FileDiff } from './diff'
import { failureOf } from './failure'
import { helperOf } from './helpers'
import { knownTool, labelledTool, patchedFile, scriptCalls } from './known-tools'
import { globWords, grepWords } from './search-words'
import { servedPage } from './served'
import { withoutT3Marks } from './t3-text'
import { fileMark } from './voice-messages'
import { plainName } from '../../features/work/names'
import { HOME_WORDS, notKeptWords, TOOL, turnSiteOf } from './words'

export type UserRow = Extract<ChatItem, { kind: 'user' }>
export type TextRow = Extract<ChatItem, { kind: 'text' }>
export type ToolRow = Extract<ChatItem, { kind: 'tool' }>
export type QuestionRow = Extract<ChatItem, { kind: 'question' }>
export type TurnRow = Extract<ChatItem, { kind: 'turn' }>
export type ShownPart = UserRow['parts'][number]

/** The most of a tool's output that's kept (the host's limit). */
const OUTPUT_MAX = 12_000
/** The most of it that's read for that: a terminal's codes take part of it away. */
const READ_MAX = 48_000

export const IMAGE = /\.(png|jpe?g|gif|webp|bmp|avif|heic|tiff?)$/i

const slashes = (path: string) => path.replace(/\\/g, '/')
export const baseName = (path: string) => slashes(path).split('/').filter(Boolean).pop() ?? path

/** A path as the chat shows it: from the chat's folder when it's inside it. */
export function shown(path: string, cwd: string): string {
  if (!path || !cwd) return path
  const full = slashes(path)
  const base = slashes(cwd).replace(/\/+$/, '')
  // A drive letter's case and a folder's don't matter on Windows; elsewhere they do.
  const loose = /^[a-zA-Z]:\//.test(base)
  const inside = loose
    ? full.toLowerCase().startsWith(`${base.toLowerCase()}/`)
    : full.startsWith(`${base}/`)
  return inside ? full.slice(base.length + 1) : path
}

/** A path as a row shows it: inside the chat's folder from there; outside it (an agent's own
    folder under the account, say) by its name alone, never the folders above it. */
export function label(path: string, cwd: string): string {
  const inside = shown(path, cwd)
  const absolute = /^([a-zA-Z]:)?[\\/]/.test(path)
  if (!absolute || (cwd && inside !== path)) return inside
  return slashes(path).split('/').filter(Boolean).pop() ?? path
}

/** What a tool search asked for: `select:A,B` loads tools by name, read as their names. */
const toolQuery = (query: string) =>
  query.startsWith('select:')
    ? query
        .slice('select:'.length)
        .split(',')
        .map((name) => plain(name.trim()))
        .filter(Boolean)
        .join(', ')
    : oneLine(query)

/** Whether two paths name the same file, however their slashes and case are written. */
export const samePath = (a: string, b: string) =>
  slashes(a).toLowerCase() === slashes(b).toLowerCase()

export function oneLine(text: string, most = 240): string {
  const clean = text.trim()
  const end = clean.indexOf('\n')
  const line = end < 0 ? clean : clean.slice(0, end)
  if (line.length > most) return `${line.slice(0, most)}…`
  return end < 0 ? line : `${line} …`
}

/** A command that is only the name of the tool that would run it (its call said no more yet). */
const NO_COMMAND =
  /^(?:command|commands|terminal|shell|execute|run_?(?:terminal_?)?(?:command|cmd))$/i

/** A command as a row carries it: the first line of what is really run, in the words a person
    would type (chat/command-words.ts), and all of it as it came when that isn't all. */
export function commandWords(
  command: string | undefined,
  cwd: string,
): { detail?: string; full?: string } {
  const whole = command?.trim() ?? ''
  if (!whole || NO_COMMAND.test(whole)) return {}
  const detail = oneLine(shownCommand(whole, cwd))
  return { detail, ...(whole !== detail ? { full: whole } : {}) }
}

/** What an agent says a command is for, as its row says it: its first line, without the full stop
    a line of the chat has not got. */
const purposeOf = (said: string | undefined): { about?: string } => {
  const about = oneLine(said ?? '', 120).replace(/([^.])\.$/, '$1')
  return about ? { about } : {}
}

/** An address without its scheme. */
const site = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '')

/**
 * The id of the app's own MCP server, the one its agent tools come from (the server's
 * AGENT_TOOLS_SERVER_ID, which no other server may take). Agents name its tools after it
 * (`mcp__tastecode__browser_read_text`, `tastecode.browser_read_text`,
 * `tastecode_browser_read_text`) and keep permissions under those names, so the id stays as
 * it is; a row shows the product's name for it. The iOS simulator's server (the server's
 * SIMULATOR_MCP_SERVER_ID) is the app's too and is shown the same way.
 */
const OWN_SERVERS = ['tastecode', 'tastecode-simulator']

/**
 * The skills that come with the app carry its Claude Code plugin's name (`tastecode:cinetic`,
 * the server's DEFAULT_SKILL_ID_PREFIX); a row shows the skill's own name, as Settings does.
 */
const OWN_SKILL_PREFIX = 'tastecode:'

/** A tool of the app's own servers named `<server>.<tool>` or `<server>_<tool>`: the tool. */
/** The tool's own name when it is one of the app's own servers' tools, else undefined. */
const ownToolName = (name: string): string | undefined => {
  const server = name.startsWith('mcp__') ? (name.split('__')[1] ?? '') : ''
  return ownTool(name) ?? (OWN_SERVERS.includes(server) ? name.split('__')[2] : undefined)
}

const ownTool = (name: string) => {
  for (const server of OWN_SERVERS) {
    if (name.startsWith(`${server}.`) || name.startsWith(`${server}_`))
      return name.slice(server.length + 1)
  }
  return undefined
}

const shownSkill = (skill: string) =>
  skill.startsWith(OWN_SKILL_PREFIX) ? skill.slice(OWN_SKILL_PREFIX.length) : skill

/** A page on this computer (a dev server, say): opening it is not going online. */
function onThisComputer(url: string): boolean {
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return false
  }
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '[::1]' ||
    host === '0.0.0.0' ||
    /^127(\.\d{1,3}){3}$/.test(host)
  )
}

/** What a call of the app's own tools does, with what it does it to. */
function ownToolWords(
  tool: string,
  fields: Record<string, unknown>,
): { tool: ChatToolKind; title: string; detail?: string } | undefined {
  const url = str(fields['url'])
  const selector = oneLine(str(fields['selector']), 120)
  const point =
    typeof fields['x'] === 'number' && typeof fields['y'] === 'number'
      ? `${fields['x']}, ${fields['y']}`
      : ''
  const words = (kind: ChatToolKind, title: string, detail = '') => ({
    tool: kind,
    title,
    ...(detail ? { detail } : {}),
  })
  // Opening a page goes online unless the page is on this computer; the rest act on the page
  // already open in the app's Browser.
  const opens = url && !onThisComputer(url) ? 'web' : 'other'
  switch (tool) {
    case 'start_thread':
      return words(
        'other',
        TOOL.startThread,
        oneLine(
          [
            str(fields['title']),
            str(fields['agent']) || str(fields['provider']),
            str(fields['model']),
          ]
            .filter(Boolean)
            .join(' · '),
          160,
        ),
      )
    case 'browser_open':
    case 'browser_navigate':
      return words(opens, TOOL.browserOpen, site(url))
    case 'browser_click':
      return words('other', TOOL.browserClick, selector || point)
    case 'browser_type':
      return words('other', TOOL.browserType, selector)
    case 'browser_scroll':
      return words('other', TOOL.browserScroll)
    case 'browser_read_text':
      return words('other', TOOL.browserRead, selector)
    case 'browser_screenshot':
      return words('other', TOOL.browserLook)
    case 'browser_console':
      return words('other', TOOL.browserConsole)
    case 'computer_screenshot':
      return words('other', TOOL.computerLook)
    case 'computer_click':
      return words('other', TOOL.computerClick, point)
    case 'computer_type':
      return words('other', TOOL.computerType)
    case 'computer_key':
      return words('other', TOOL.computerKey, oneLine(str(fields['keys']), 60))
    case 'computer_scroll':
      return words('other', TOOL.computerScroll, point)
    case 'ping_user':
      return words('other', TOOL.ping, oneLine(str(fields['message']), 160))
    case 'remember':
      return words('other', TOOL.remember, oneLine(str(fields['text']), 160))
    case 'app_read':
      return words('read', TOOL.appRead)
    case 'app_change':
      return words(
        'other',
        TOOL.appChange,
        `${fields['key'] === 'homeWords' ? HOME_WORDS : oneLine(str(fields['key']), 40)}: ${oneLine(String(fields['value'] ?? ''), 40)}`,
      )
    case 'theme_list':
      return words('read', TOOL.themeRead)
    case 'theme_read':
      return words('read', TOOL.themeRead, oneLine(str(fields['id']), 40))
    case 'theme_write': {
      const theme = fields['theme']
      const name = typeof theme === 'object' && theme !== null && 'name' in theme ? theme.name : ''
      return words('other', TOOL.themeWrite, oneLine(str(name) || str(fields['id']), 60))
    }
    case 'theme_use':
      return words('other', TOOL.themeUse, oneLine(str(fields['id']), 40))
  }
  return undefined
}

/**
 * The tool call an ask is about, when its words name one the way a tool call's own text does
 * (items' convention, lib/tool-call-text.ts): the tool's id alone on the first line, its input
 * as a JSON line after it. Any provider whose ask is written so reads like the call's row.
 */
export function askedTool(text: string | undefined): AskedTool | undefined {
  const lines = (text ?? '').split('\n')
  // The server's own mark for the card, none of the ask's words.
  if (turnSiteOf(text)) lines.pop()
  const name = lines[0]?.trim() ?? ''
  if (!/^[\w.:-]+$/.test(name)) return undefined
  const rest = lines.slice(1).join('\n').trim()
  for (let index = lines.length - 1; index > 0; index -= 1) {
    const line = lines[index]!.trim()
    if (!line.startsWith('{')) continue
    const { args } = parseToolCall(`${name}\n${line}`)
    if (args && !Array.isArray(args)) return { name, args, rest }
    // The input comes last: a cut one is not made up for by braces in the words before it.
    if (line.startsWith('{"')) return { name, args: undefined, rest, cut: line }
  }
  return { name, args: undefined, rest }
}

export type AskedTool = {
  name: string
  args: Record<string, unknown> | undefined
  /** All that stands under the name, as it came. */
  rest: string
  /** What there is of an input that did not come whole. */
  cut?: string
}

/**
 * What a call an ask is about was given, as far as its row's words don't already say it: one
 * line per field, each value whole. A row names the tool and what it works on, cut to a line;
 * nobody can allow what they can't see.
 */
export function askedWith(
  args: Record<string, unknown> | undefined,
  detail: string | undefined,
  cwd: string,
): { full?: string } {
  const lines = Object.entries(args ?? {}).flatMap(([name, value]) => {
    const said = typeof value === 'string' ? value : (JSON.stringify(value) ?? '')
    const known = [said, site(said), shown(said, cwd)].some((one) => one === (detail ?? ''))
    return !said || known ? [] : [`${name}: ${said}`]
  })
  return lines.length > 0 ? { full: lines.join('\n') } : {}
}

/** Names that are letters, not words. */
const LETTERS =
  /\b(?:ai|api|ci|cpu|css|csv|gpu|html|http|id|ip|json|mcp|pdf|pr|sql|ssh|ui|url|xml)\b/g

/** A tool's name for people when nothing better is known: "mcp__github__list_issues" is
    "List issues". */
function plain(name: string): string {
  const last = name.startsWith('mcp__') ? (name.split('__').pop() ?? name) : name
  const words = last
    .replace(/[._-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase()
    .replace(LETTERS, (letters) => letters.toUpperCase())
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** An MCP server's name for people: "claude_ai_Gmail" is "Gmail"; none for one that is an id. */
const serverName = (server: string) =>
  isId(server) ? '' : server.replace(/^claude_ai_/, '').replace(/[_-]+/g, ' ')

/** What only programs read: an id, a key, a number of one. */
function isId(value: string): boolean {
  const text = value.trim()
  return (
    /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(text) ||
    /^(?:[a-z]{2,10}[_-])?(?=\S*\d)[\da-z]{16,}$/i.test(text) ||
    /^(?:call|toolu|msg|item|cell|sess|session|thread|bash|shell|task|agent|req|resp|run)[_-]\w*\d\w*$/i.test(
      text,
    ) ||
    /^\d+$/.test(text)
  )
}

/** Fields that name no thing a person reads, or one that nobody should. */
const NOT_ABOUT =
  /(?:^|_)ids?$|(?<=[a-z])Ids?$|^id$|[Tt]oken|[Cc]ursor|[Ss]ecret|[Pp]assw(?:or)?d|(?:api|API)_?[Kk]ey|[Cc]redential/

/** The one thing a call of an unknown tool is about, in words: no id, no data in its place, and
    the project's files by their place in it. */
function about(args: Record<string, unknown> | unknown[] | undefined, cwd: string): string {
  if (!args) return ''
  const said = (value: unknown) =>
    typeof value === 'string' && value.trim() && !isId(value) && !/^\s*[[{<]/.test(value)
  const kept = Array.isArray(args)
    ? args.filter(said)
    : Object.fromEntries(
        Object.entries(args).filter(([name, value]) => said(value) && !NOT_ABOUT.test(name)),
      )
  return withoutProject(toolArgumentSnippet(kept) ?? '', cwd)
}

/** What a step gave, to read: of a long text its start. */
export function clip(text: string | undefined): { output?: string; cut?: boolean } {
  const clean = text && plainOutput(text.slice(0, READ_MAX)).trim()
  if (!clean) return {}
  return clean.length > OUTPUT_MAX || text.length > READ_MAX
    ? { output: clean.slice(0, OUTPUT_MAX), cut: true }
    : { output: clean }
}

/** What a command printed, to read: of a long one its end, where it says how it went. */
export function clipEnd(text: string | undefined): { output?: string; cut?: boolean } {
  const clean = text && plainOutput(lastLines(text, READ_MAX)).trim()
  if (!clean) return {}
  return clean.length > OUTPUT_MAX || text.length > READ_MAX
    ? { output: lastLines(clean, OUTPUT_MAX), cut: true }
    : { output: clean }
}

/** The end of a text, from the start of a line where one starts near enough. */
function lastLines(text: string, most: number): string {
  if (text.length <= most) return text
  const from = text.length - most
  const line = text.indexOf('\n', from - 1) + 1
  return text.slice(line > 0 && line - from < most / 4 ? line : from)
}

/** A command's output as it is kept while it grows: enough of its end to read (`clipEnd`), and
    to know that there was more. */
export const keptOutput = (text: string) =>
  text.length > 4 * READ_MAX ? text.slice(-2 * READ_MAX) : text

const str = (value: unknown) => (typeof value === 'string' ? value : '')

/** The tools that run a command, by the names agents give them: each reads as a command does. */
const SHELL =
  /^(?:bash|sh|zsh|(?:local_?)?shell|(?:shell|terminal)_?command|powershell|pwsh|cmd|terminal|exec|execute|(?:exec|run|execute)_?(?:shell_?|terminal_?)?(?:command|cmd))$/i

/** The command of such a call: one text, or its words in a list. */
function commandIn(fields: Record<string, unknown>): string {
  const said = fields['command'] ?? fields['cmd'] ?? fields['script']
  return Array.isArray(said) ? said.filter((part) => typeof part === 'string').join(' ') : str(said)
}

/** Whether a call gives a script to run where another gives a command: some agents run all their
    tools from one. */
const isScript = (call: { name: string; args: unknown }) =>
  call.args === undefined && /^(?:functions\.)?(?:exec|execute)$/i.test(call.name)

/** A command by its letters alone: a script and a shell write the same one with other quotes. */
const lettersOf = (command: string) => command.replace(/[^\p{L}\p{N}]+/gu, '')

/** Tells the steps an agent's script starts, each of which has a row of its own once it is told of
    (mirror.ts), from any other; undefined for a step that is no such script. */
export function startedBy(item: Item): ((step: Item) => boolean) | undefined {
  if (item.type !== 'tool_call' || item.subagent || !item.text) return undefined
  if (!isScript(parseToolCall(item.text))) return undefined
  const calls = scriptCalls(item.text)
  if (!calls) return undefined
  const kinds = calls.tools.map((name): Item['type'] =>
    SHELL.test(name) ? 'command' : /^apply_?patch$/i.test(name) ? 'file_change' : 'tool_call',
  )
  // Its commands, each as far as the script itself says it (`npm run ${name}`).
  const commands = calls.commands.map((one) => lettersOf(one.split('${')[0]!).slice(0, 200))
  const saysAll = commands.length >= kinds.filter((kind) => kind === 'command').length
  return (step) => {
    if (!kinds.includes(step.type)) return false
    if (step.type !== 'command' || !step.command || !saysAll) return true
    const run = lettersOf(scriptOf(step.command))
    // Either can say more: a folder to go to first, or a shell around it.
    return commands.some((one) => run.includes(one) || one.includes(run))
  }
}

/** What went wrong in a script, as a step of its own; undefined where it doesn't say. */
export function brokenScript(item: Item): Item | undefined {
  const { text = '' } = item
  const at = item.status === 'failed' ? text.lastIndexOf('\nScript failed\n') : -1
  if (at < 0 || !startedBy(item)) return undefined
  return { ...item, id: `${item.id}:end`, text: `exec\n${text.slice(at, at + 4000)}` }
}

/** What a call is: its kind, a short name for what it does, and what it does it to. The row
    of a call and an ask about it both read from here. */
export function describe(
  name: string,
  args: Record<string, unknown> | unknown[] | undefined,
  cwd: string,
): { tool: ChatToolKind; title: string; detail?: string; full?: string; about?: string } {
  const fields: Record<string, unknown> = args && !Array.isArray(args) ? args : {}
  const path = label(str(fields['file_path'] || fields['notebook_path'] || fields['path']), cwd)
  const some = (detail: string) => (detail ? { detail } : {})
  // A search whose pattern hasn't streamed in yet says what it does, not "for in the folder".
  const pattern = str(fields['pattern'])
  switch (name) {
    case 'Read':
      return { tool: 'read', title: TOOL.read, ...some(path) }
    case 'Glob':
      return {
        tool: 'search',
        title: TOOL.search,
        ...some(pattern && oneLine(globWords(pattern, str(fields['path']), cwd))),
      }
    case 'Grep':
      return {
        tool: 'search',
        title: TOOL.search,
        ...some(
          pattern &&
            oneLine(
              grepWords(pattern, str(fields['path']), cwd, {
                glob: str(fields['glob']),
                type: str(fields['type']),
              }),
            ),
        ),
      }
    case 'WebFetch':
      return { tool: 'web', title: TOOL.fetch, ...some(site(str(fields['url']))) }
    case 'WebSearch':
      return { tool: 'web', title: TOOL.webSearch, ...some(oneLine(str(fields['query']))) }
    case 'Task':
    case 'Agent':
      return {
        tool: 'agent',
        title: TOOL.agent,
        ...some(oneLine(str(fields['description']) || str(fields['prompt']), 120)),
      }
    case 'Workflow':
      // Its script says what it is for; the script itself is no line for a row.
      return {
        tool: 'agent',
        title: TOOL.workflow,
        ...some(
          oneLine(
            saidInScript(str(fields['script']), 'description') ||
              str(fields['name']) ||
              saidInScript(str(fields['script']), 'name'),
            120,
          ),
        ),
      }
    case 'Skill':
      return { tool: 'other', title: TOOL.skill, ...some(shownSkill(str(fields['skill']))) }
    case 'ToolSearch':
      return { tool: 'other', title: TOOL.findTools, ...some(toolQuery(str(fields['query']))) }
    case 'AskUserQuestion':
      return { tool: 'other', title: TOOL.question }
    case 'ExitPlanMode':
      return { tool: 'other', title: TOOL.plan, ...some(oneLine(str(fields['plan']), 120)) }
    case 'TodoWrite':
      return { tool: 'other', title: TOOL.todos }
    case 'ping_user':
      return { tool: 'other', title: TOOL.ping, ...some(oneLine(str(fields['message']), 160)) }
    case 'plan_file':
      return { tool: 'other', title: TOOL.planFile, ...some(baseName(str(fields['file_path']))) }
  }
  const call = name.replace(/^functions\./, '')
  if (SHELL.test(call))
    return {
      tool: 'run',
      title: TOOL.run,
      ...commandWords(commandIn(fields), cwd),
      ...purposeOf(str(fields['description'])),
    }
  const say = {
    cwd,
    file: (path: string) => label(path, cwd),
    site: (url: string) => oneLine(site(url)),
    line: (text: string) => oneLine(text, 120),
  }
  const known = knownTool(call, fields, say) ?? labelledTool(call, fields, say)
  if (known) return known
  // Any other agent's tool: told by what its name says it does.
  const lower = name.toLowerCase()
  const tool: ChatToolKind = /web|fetch|browse|url|http/.test(lower)
    ? 'web'
    : /^(read|view|cat|open)|read_?file/.test(lower)
      ? 'read'
      : /grep|glob|search|find|^ls$|list/.test(lower)
        ? 'search'
        : 'other'
  const server = name.startsWith('mcp__') ? (name.split('__')[1] ?? '') : ''
  const own = ownToolName(name)
  if (own) {
    const words = ownToolWords(own, fields)
    if (words) return words
    return { tool, title: plain(own) || own, detail: PRODUCT_NAME }
  }
  // A call without a name is told by what stands in its place: an id, or its data.
  if (!server && (isId(name) || /^\s*[[{"]/.test(name)))
    return { tool: 'other', title: TOOL.some, ...some(about(args, cwd)) }
  // Words already, which the agent chose for its step ("Reading src/App.tsx"): as they are.
  if (!server && /\s/.test(name))
    return { tool, title: capital(labelWords(name, cwd)), ...some(about(args, cwd)) }
  // `server.tool` or `server__tool`, as some agents name an MCP server's.
  const parts = server ? undefined : /^([\w-]+?)(?:\.|__)([\w-]+)$/.exec(name)
  const [, from = server, last = name] = parts ?? []
  return {
    tool,
    title: plain(last) || name.trim() || TOOL.some,
    ...some(serverName(from) || (server ? '' : about(args, cwd))),
  }
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** An agent's own words for a step, on one line: without the marks around code, and with the
    project's files by their place in it. */
const labelWords = (text: string, cwd: string) =>
  withoutProject(oneLine(text, 160).replace(/`([^`]*)`/g, '$1'), cwd)

/** The words of a script that calls the tools itself: the command it runs, else what it does
    with the first of them. */
function scriptWords(
  text: string,
  cwd: string,
): { tool: ChatToolKind; title: string; detail?: string; full?: string } {
  const calls = scriptCalls(text)
  const [command, ...others] = calls?.commands ?? []
  if (command) {
    const { detail = '', full } = commandWords(command, cwd)
    const all = [full ?? detail, ...others].join('\n')
    return {
      tool: 'run',
      title: TOOL.run,
      detail: others.length > 0 ? `${detail} and ${others.length} more` : detail,
      ...(all === detail ? {} : { full: all }),
    }
  }
  if (calls?.patched) return { tool: 'edit', title: TOOL.edit, detail: label(calls.patched, cwd) }
  const [name] = calls?.tools ?? []
  if (!name || SHELL.test(name)) return { tool: 'other', title: TOOL.script }
  return describe(name, undefined, cwd)
}

/** The record of an answer with a value before it, wherever its envelope put it (text in JSON). */
function changedIn(value: unknown, depth = 0): { key?: unknown; before?: unknown } | undefined {
  if (depth > 6 || value === null || value === undefined) return undefined
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined
    try {
      return changedIn(JSON.parse(trimmed) as unknown, depth + 1)
    } catch {
      return undefined
    }
  }
  if (typeof value !== 'object') return undefined
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = changedIn(entry, depth + 1)
      if (found) return found
    }
    return undefined
  }
  const record = value as Record<string, unknown>
  if (record['changed'] && typeof record['changed'] === 'object')
    return record['changed'] as { key?: unknown; before?: unknown }
  if (record['before'] && typeof record['before'] === 'object')
    return { key: 'themes', before: JSON.stringify(record['before']) }
  for (const entry of Object.values(record)) {
    const found = changedIn(entry, depth + 1)
    if (found) return found
  }
  return undefined
}

/**
 * A finished `app_change` or `theme_use` of the app's own tools: the value its Undo puts back, read
 * from the tool's raw answer (`{"changed":{"key","before","after"}}`, or the themes chosen
 * `before`). Only these tools' text is parsed, once when their call completes.
 */
function appUndo(
  name: string,
  text: string | undefined,
  status: Item['status'],
): { undo?: { key: string; value: string | boolean } } {
  const own = ownToolName(name)
  if (status !== 'completed' || !text || (own !== 'app_change' && own !== 'theme_use')) return {}
  const rest = text.slice(text.indexOf('\n') + 1)
  const changed = changedIn(parseJsonSequence(rest) ?? [])
  const before = changed?.before
  if (
    typeof changed?.key === 'string' &&
    (own === 'theme_use') === (changed.key === 'themes') &&
    (typeof before === 'string' || typeof before === 'boolean')
  )
    return { undo: { key: changed.key, value: before } }
  return {}
}

/** The server's answer where it kept nothing, in the agent's log as text or within data. */
const NOT_KEPT = /\bNot kept: ([^"\n\\]+)/
/** It was there before, so the server wrote no line in the chat. */
const KEPT_BEFORE = /\\*"already\\*"\s*:\s*true/

const isRemember = (item: Item): boolean =>
  item.type === 'tool_call' &&
  // Read for every step: most are told apart without taking them to pieces.
  /remember\b/.test(item.text?.slice(0, 80) ?? '') &&
  ownToolName(parseToolCall(item.text).name) === 'remember'

/** A `remember` that is at work or kept something: the line in the chat says what, with Undo, and
    the step has nothing to add to it. */
export const keepsQuietly = (item: Item): boolean =>
  item.status !== 'failed' &&
  isRemember(item) &&
  !NOT_KEPT.test(item.text!) &&
  !KEPT_BEFORE.test(item.text!)

/** A `remember` that kept nothing says why in a few words, not in those the agent got. */
function rememberRow(row: ToolRow, item: Item, call: ReturnType<typeof parseToolCall>): ToolRow {
  if (ownToolName(call.name) !== 'remember') return row
  const { output: _, cut: __, ...rest } = row
  if (KEPT_BEFORE.test(item.text ?? '')) return { ...rest, title: TOOL.rememberedBefore }
  const why = NOT_KEPT.exec(item.text ?? '')?.[1]
  if (!why) return row
  const text = Array.isArray(call.args) ? '' : str(call.args?.['text'])
  return {
    ...rest,
    // Its title says it already: no "Failed" behind the reason.
    state: 'done',
    title: TOOL.notRemembered,
    detail: notKeptWords(why.trim()),
    ...(text ? { full: text } : {}),
  }
}

const stateOf = (item: Item): ToolRow['state'] =>
  item.status === 'started' ? 'running' : item.status === 'failed' ? 'failed' : 'done'

/** What a workflow's script says of itself, in the plain words its first lines must begin with. */
const saidInScript = (script: string, key: string) =>
  new RegExp(`\\b${key}:\\s*(['"\`])((?:\\\\.|(?!\\1)[^\\\\\\n])+)\\1`)
    .exec(script.slice(0, 4000))?.[2]
    ?.replace(/\\(.)/g, '$1')
    .trim() ?? ''

function helper(id: string, item: Item, agent: Subagent): ToolRow {
  // A workflow goes by its own name, as in the Tasks tab.
  const flow = agent.workflow?.name
  const about = flow ? plainName(flow) : agent.description || agent.name
  const output = clip(agent.summary)
  const name = parseToolCall(item.text).name || 'agent'
  return {
    id,
    kind: 'tool',
    tool: 'agent',
    name,
    title: name === 'Workflow' ? TOOL.workflow : TOOL.agent,
    ...(about ? { detail: oneLine(about, 120) } : {}),
    state:
      agent.state === 'running'
        ? 'running'
        : // One that was stopped, by you or as the app closed, did not fail: `helper` says so.
          agent.state === 'interrupted' || (agent.state === 'completed' && item.status !== 'failed')
          ? 'done'
          : 'failed',
    ...output,
    helper: helperOf(item, agent),
  }
}

const withLines = (hunks: ChatHunk[]): { hunks?: ChatHunk[] } => {
  const shown = hunks.filter((hunk) => hunk.lines.length > 0)
  return shown.length > 0 ? { hunks: capped(shown) } : {}
}

function decorateToolRow(row: ToolRow, item: Item): ToolRow {
  // The log gave the first and last part of a long text. One that still runs changes anyway.
  const { text, summary, command } = item.shortened ?? {}
  if ((text ?? summary ?? command) !== undefined && item.status !== 'started') row.more = true
  if (row.helper) return row
  if (row.state === 'running') return { ...row, at: item.createdAt }
  if (item.durationMs !== undefined) row.ms = Math.round(item.durationMs)
  if (row.state !== 'failed') return row
  if (item.exitCode) row.exit = item.exitCode
  // A command that came as a tool's call says what went wrong as one, not by its first line.
  const type = row.tool === 'run' ? 'command' : item.type
  const why = failureOf(type, type === 'file_change' ? item.text : row.output)
  if (why) row.why = why
  return row
}

/** Merges multiple diff sections that touch the same file into one entry, preserving order. */
function mergeParsedFiles(files: FileDiff[]): FileDiff[] {
  if (files.length <= 1) return files
  const byPath = new Map<string, FileDiff>()
  for (const file of files) {
    const key = slashes(file.path).toLowerCase()
    const existing = byPath.get(key)
    if (!existing) {
      byPath.set(key, { ...file, hunks: [...file.hunks] })
    } else {
      existing.added += file.added
      existing.removed += file.removed
      if (file.created) existing.created = true
      existing.hunks.push(...file.hunks)
    }
  }
  return [...byPath.values()]
}

function fileChangeRow(id: string, item: Item, cwd: string, file: FileDiff): ToolRow {
  const path = shown(file.path, cwd)
  return {
    id,
    kind: 'tool',
    tool: 'edit',
    name: 'edit',
    title: file.created ? TOOL.write : TOOL.edit,
    ...(path ? { detail: label(file.path, cwd) } : {}),
    state: stateOf(item),
    ...(path
      ? {
          file: {
            path,
            added: file.added,
            removed: file.removed,
            ...(file.created ? { created: true } : {}),
          },
        }
      : {}),
    ...withLines(file.hunks),
  }
}

/**
 * A command, a file change, a tool call, or something the adapter didn't recognise, as a
 * tool row under `id`. Anything with no row of its own still shows, by its name with its text.
 * It says how it went without being opened: since when it runs or how long it took, and of one
 * that failed its exit code and a line of why (a helper's row says its own).
 */
export function toolRow(id: string, item: Item, cwd: string): ToolRow {
  return decorateToolRow(rowOf(id, item, cwd), item)
}

/**
 * Like `toolRow`, but expands a multi-file `file_change` item (e.g. a Codex patch touching
 * several files) into one row per file so each file carries its own name, counts and hunks.
 */
export function toolRows(id: string, item: Item, cwd: string): ToolRow[] {
  if (item.type === 'file_change' && item.text) {
    const files = mergeParsedFiles(parseDiff(item.text))
    if (files.length > 1) {
      return files.map((file, index) =>
        decorateToolRow(
          fileChangeRow(index === 0 ? id : `${id}:file:${index}`, item, cwd, file),
          item,
        ),
      )
    }
  }
  return [toolRow(id, item, cwd)]
}

/** The exit code a command's output starts with where an agent says it there: the row says it. */
const EXIT_LINE = /^Exit code \d+(?:\r?\n|$)/

function rowOf(id: string, item: Item, cwd: string): ToolRow {
  if (item.type === 'command') {
    const failed = item.status === 'completed' && !!item.exitCode
    const page = failed || !item.text ? undefined : servedPage(item.command, item.text)
    return {
      id,
      kind: 'tool',
      tool: 'run',
      name: 'shell',
      title: TOOL.run,
      ...commandWords(item.command, cwd),
      ...purposeOf(item.purpose),
      state: failed ? 'failed' : stateOf(item),
      ...clipEnd(item.exitCode ? item.text?.replace(EXIT_LINE, '') : item.text),
      ...(page ? { page } : {}),
    }
  }
  if (item.type === 'file_change') {
    const files = item.text ? parseDiff(item.text) : []
    const created = files.length > 0 && files.every((file) => file.created)
    const path = shown(item.path || files[0]?.path || '', cwd)
    const added = item.linesAdded ?? files.reduce((sum, file) => sum + file.added, 0)
    const removed = item.linesRemoved ?? files.reduce((sum, file) => sum + file.removed, 0)
    return {
      id,
      kind: 'tool',
      tool: 'edit',
      name: 'edit',
      title: created ? TOOL.write : TOOL.edit,
      ...(path ? { detail: label(item.path || files[0]?.path || '', cwd) } : {}),
      state: stateOf(item),
      ...(path ? { file: { path, added, removed, ...(created ? { created } : {}) } } : {}),
      // A file still being written has a header and no lines yet: nothing to open.
      ...(files.length > 0 ? withLines(files.flatMap((file) => file.hunks)) : clip(item.text)),
    }
  }
  if (item.type === 'tool_call') {
    if (item.subagent) return helper(id, item, item.subagent)
    const call = parseToolCall(item.text)
    const patched = /^apply_?patch$/i.test(call.name) ? patchedFile(item.text ?? '') : undefined
    const said = isScript(call)
      ? scriptWords(item.text!, cwd)
      : patched
        ? { tool: 'edit' as const, title: TOOL.edit, detail: label(patched, cwd) }
        : describe(call.name, call.args, cwd)
    // Some name what they look at after the call, where its answer stands.
    const named =
      said.title === TOOL.picture && !said.detail && /^[^\n]{1,120}$/.test(call.output ?? '')
    const row: ToolRow = {
      id,
      kind: 'tool',
      name: call.name,
      ...said,
      ...(named ? { detail: baseName(call.output!) } : {}),
      state: stateOf(item),
      ...(named ? {} : (said.tool === 'run' ? clipEnd : clip)(call.output)),
      ...appUndo(call.name, item.text, item.status),
    }
    return rememberRow(row, item, call)
  }
  return {
    id,
    kind: 'tool',
    tool: 'other',
    name: item.type,
    ...unnamed(item.text?.trim() ?? ''),
    state: stateOf(item),
  }
}

/** A step no reader knew, in one plain line. It comes as the agent's own record of it: what
    that calls itself is its title, the record itself (names of fields, ids) is nobody's words. */
function unnamed(text: string): Pick<ToolRow, 'title' | 'detail' | 'output' | 'cut'> {
  if (/^[[{]/.test(text)) {
    let record: Record<string, unknown> = {}
    try {
      const read: unknown = JSON.parse(text)
      if (read && !Array.isArray(read)) record = read as Record<string, unknown>
    } catch {
      // Cut short on its way here: its type stands near its start.
      record = { type: /"type"\s*:\s*"([^"\\]+)"/.exec(text)?.[1] }
    }
    const [title, detail] = [record['type'], record['kind'], record['name']]
      .map(str)
      .filter((word) => /^[\w. -]{1,60}$/.test(word))
      .map(plain)
    return { title: title ?? TOOL.event, ...(detail && detail !== title ? { detail } : {}) }
  }
  const line = oneLine(text, 120)
  return {
    title: TOOL.event,
    ...(line ? { detail: line } : {}),
    ...(line === text ? {} : clip(text)),
  }
}

/** What was attached: by its path, or as a data URL where the app the chat is from kept none. */
function attached(path: string): ShownPart {
  if (path.startsWith('data:'))
    return path.startsWith('data:image/') ? { image: 'Image', thumb: path } : { file: 'File' }
  return IMAGE.test(path) ? { image: baseName(path), path } : { file: baseName(path), path }
}

/** The names of a message's attachments in its words, one per part (none for words): what the
    chat box calls each. */
function namesOf(parts: readonly ShownPart[]): string[] {
  let images = 0
  return parts.map((part) =>
    'text' in part ? '' : 'image' in part ? `[Image ${++images}]` : fileMark(part.file),
  )
}

/**
 * What stands in a message's words for each of its parts that isn't words: the server and the
 * agents take the words and the attachments apart, so "use the logo from [Image 1] in [Image 2]"
 * would reach them with holes in it. Nothing stands there when everything attached comes before
 * the words, or after them: then nothing is lost.
 */
export function marksOf(parts: readonly ShownPart[]): string[] {
  const words = parts.map((part) => 'text' in part && part.text.trim() !== '')
  const first = words.indexOf(true)
  const last = words.lastIndexOf(true)
  const files = parts.flatMap((part, at) => ('text' in part ? [] : [at]))
  const among = files.some((at) => at > first) && files.some((at) => at < last)
  return among ? namesOf(parts) : parts.map(() => '')
}

/** A message's words as they were sent, with what stands there for its attachments. */
export function sentWords(parts: readonly ShownPart[]): string {
  const marks = marksOf(parts)
  return parts.map((part, at) => ('text' in part ? part.text : marks[at])).join('')
}

/**
 * A message of yours as the chat shows it, read from the server, which keeps the words and the
 * attachments apart. What the words name (`marksOf`) goes back to its place among them. Else
 * what was attached comes first, then the words: in front (where the classic client showed
 * them, above the words), a picture pasted before the question reads after a relaunch as it
 * did when it was sent; one set after the words moves in front of them.
 */
export function userParts(item: Pick<Item, 'text' | 'attachments'>): ShownPart[] {
  const files = (item.attachments ?? []).map(attached)
  const text = withoutT3Marks(item.text ?? '')
  const parts: ShownPart[] = []
  let from = 0
  for (const [index, name] of namesOf(files).entries()) {
    const at = text.indexOf(name, from)
    // One of them isn't named, or not in this order: the names are only words.
    if (at < 0) return [...files, ...(text ? [{ text }] : [])]
    if (at > from) parts.push({ text: text.slice(from, at) })
    parts.push(files[index]!)
    from = at + name.length
  }
  if (from < text.length) parts.push({ text: text.slice(from) })
  return parts.length ? parts : [{ text: '' }]
}
