/**
 * The chats, for every window: each a conversation with an agent working in a folder. One
 * service for the whole host; windows watch the list and open the chats they show.
 *
 * A chat's agent is Claude Code, started the first time the chat has something for it and
 * kept while it's in use (session.ts); it's let go after IDLE_MS with nothing to do and
 * picked up again, where it was, by its own conversation id. What it does is read from its
 * stream (reader.ts) into the chat's items, which go to the windows a few at a time
 * (FLUSH_MS) and are kept on disk (store.ts).
 *
 * A turn: your message goes in, the agent works, and it ends with a turn item (how it
 * went, what it changed) and maybe an end-of-turn box (tools.ts: the agent's own recap, or
 * Claude Code's when it changed files or needs you). A message sent while a turn is under
 * way waits for it to end. When the agent wants to use a tool it has to ask for, the call
 * waits as `asking` until a window answers.
 *
 * Accounts: a chat runs on the account the agents service says work goes to, the one you
 * chose. When its limit runs out mid-turn the turn ends there, saying so, and the service
 * reads that account again; work never moves to another account by itself (the user:
 * switching accounts at a limit breaks the agents' rules).
 *
 * Going back, and forking: a turn that ended well keeps where the agent's conversation
 * stood (its `point`). Editing a message of yours cuts the chat back to just before it and
 * sends the new one; forking makes a new chat with the items up to a point. Either way the
 * agent next starts as a copy of the conversation up to that point (`from`: Claude Code's
 * own fork, under a new id), so the original conversation is never changed.
 */
import { execFile } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type {
  AgentId,
  ChatCommand,
  ChatEvent,
  ChatHit,
  ChatInfo,
  ChatItem,
  ChatPart,
  ChatSetup,
  ChatState,
  ChatSummary,
  ChatTask,
  ClientMessage,
  HostMessage,
} from '@yolren/contracts'
import { JsonLines, oneAtATime, openInBrowser, within, type Tool } from '../agents/cli'
import { always, describe, proposed, questionsOf } from './describe'
import { Reader, toolId, type TurnEnd } from './reader'
import { MODES, Session } from './session'
import {
  blankInfo,
  carry,
  deleteChat,
  loadChat,
  loadList,
  saveChat,
  saveList,
  setupOf,
  startFiles,
  validId,
  validSession,
  workDir,
  workFolder,
  workRoot,
  type Origin,
} from './store'
import { answer, isOwnTool, SERVER, type Wrap } from './tools'

/** Events are gathered this long before they cross to the windows. */
const FLUSH_MS = 24
/** A chat is written to disk this long after it last changed (at once when a turn ends). */
const SAVE_MS = 2000
/** An agent with nothing to do is let go after this; the chat picks it up again later. */
const IDLE_MS = 10 * 60_000
/** After Stop, how long the agent has to end the turn itself. */
const STOP_MS = 5000
const TITLE_MAX = 64
/** The most of an image that's passed on (base64 characters; about 5 MB of image). */
const IMAGE_MAX = 7_000_000
const IMAGES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/** The account work goes to, and what's needed to start its agent there. */
export type Seat = {
  account: string
  /** Its name for people (an address). */
  name: string
  /** An added account's folder; none for the agent's own sign-in. */
  dir?: string
  tool: Tool
  /** What starts on this sign-in queue behind (cli.ts: oneAtATime). */
  key: string
}

/** What the chats need from the agents service. */
export type Seats = {
  seat: (agent: AgentId) => Promise<Seat | { problem: string }>
  /** An account ran out under a chat: read it again now, so what's shown of it is fresh. */
  spent: (agent: AgentId, account: string) => Promise<void>
  /** An account's folder and name, by its id (it may be gone). */
  account: (agent: AgentId, account: string) => { dir?: string; name: string } | null
}

type Send = (message: HostMessage) => void

type Ask = {
  /** The agent's request to answer. */
  request: string
  input: unknown
  question: boolean
  /** The permissions "don't ask again" would grant. */
  updates?: unknown[]
}

type Chat = {
  summary: ChatSummary
  /** Where its agent works, once worked out (`dirOf`). */
  dir?: string
  info: ChatInfo
  items: ChatItem[]
  loaded: boolean
  session?: Session
  /** What the running agent was started with. */
  running?: { account: string; effort: string; model: string; mode: ChatSetup['mode'] }
  reader?: Reader
  /** Messages sent while a turn was under way, with their items. */
  queue: { parts: ChatPart[]; item: string }[]
  /** The turn under way. `said`: its message has gone to the agent (an end that comes
      before that is left over from the agent's start, not this turn's). */
  turn?: { since: number; wrap?: Wrap; stopping?: boolean; said?: boolean }
  asks: Map<string, Ask>
  events: ChatEvent[]
  flushing?: NodeJS.Timeout
  saving?: NodeJS.Timeout
  idle?: NodeJS.Timeout
  /** What earlier agents of this chat had cost, before the one running now. */
  costBefore: number
  /** You named it, or the agent has: it isn't named again. */
  named: boolean
  serial: number
  /** Its agent next starts as a copy of this conversation, up to `at` when that's given: a
      fork that hasn't been spoken to yet, or a chat that went back to an earlier message.
      `tried`: it was started that way and stopped before it got going. */
  from?: Origin & { tried?: boolean }
  /** A fork of a chat with no folder works in that chat's folder (the agent finds a
      conversation by the folder it runs in): the chat whose folder it is. */
  home?: string
  /** The conversation changed under its agent (a message was edited): the one running
      isn't used again. */
  restart?: boolean
}

const text = (value: unknown) => (typeof value === 'string' ? value : '')
const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

/** What the agent is told when it asks something with questions turned off. */
const NO_QUESTIONS =
  "The user has turned questions off for this chat, so don't ask them anything. Make the " +
  'call yourself with the most sensible choice, carry on, and say briefly what you chose.'

/** A chat's first name: the start of its first message. */
function titleFrom(parts: ChatPart[]) {
  const words = parts
    .map((part) => ('text' in part ? part.text : ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!words) return 'New chat'
  return words.length > TITLE_MAX ? `${words.slice(0, TITLE_MAX - 1).trimEnd()}…` : words
}

/** Why something failed, short, with nobody's address in it. */
const why = (error: unknown) =>
  (error instanceof Error ? error.message : String(error))
    .split('\n')[0]!
    .replace(/[\w.+-]+@[\w.-]+/g, 'an account')
    .slice(0, 200)

/** The folder a chat's agent works in: the chat's own, or for a chat with no folder the
    one Yolren keeps for it (a fork of such a chat: the one kept for the chat it came from).
    For a chat that's been loaded. */
const dirOf = (chat: Chat) =>
  (chat.dir ??= chat.summary.cwd || workDir(chat.home ?? chat.summary.id))

/**
 * Where the agent's conversation stood just before the item at `at` (a message of yours):
 * 'start' at the chat's beginning, the point of the turn that ended right before it, or
 * nothing when the agent can't go back to there (that turn didn't end well, or the message
 * was sent while a turn was under way).
 */
function pointBefore(items: ChatItem[], at: number): string | null {
  for (let i = at - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'notice' || item.kind === 'wrap') continue
    return item.kind === 'turn' && item.state === 'done' && item.point ? item.point : null
  }
  return 'start'
}

const isFolder = (path: string) => {
  try {
    return isAbsolute(path) && statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** The branch a folder is on, if it's a repository. */
function branchOf(cwd: string): Promise<string | undefined> {
  return new Promise((done) => {
    execFile(
      'git',
      ['symbolic-ref', '--short', '-q', 'HEAD'],
      { cwd, timeout: 3000, encoding: 'utf8', windowsHide: true },
      (error, stdout) => done(error ? undefined : stdout.trim() || undefined),
    )
  })
}

/**
 * Messages as the agent gets them: the text with each attachment's label where it sits
 * ("[Image 1]", "[File: notes.md]"), each image right after the text that names it, and
 * the files' paths (or, for one with no path, its text) listed at the end.
 */
function contentOf(batch: ChatPart[][]): unknown[] {
  const blocks: unknown[] = []
  let words = ''
  let images = 0
  const files: string[] = []
  const flush = () => {
    if (words) blocks.push({ type: 'text', text: words })
    words = ''
  }
  batch.forEach((parts, at) => {
    if (at > 0) words += '\n\n'
    for (const part of parts) {
      if ('text' in part) words += part.text
      else if ('image' in part) {
        const { mime, data } = part.image
        const label = `[Image ${++images}]`
        if (!IMAGES.has(mime) || typeof data !== 'string' || data.length > IMAGE_MAX) {
          words += `${label} (not attached: only PNG, JPEG, GIF and WebP images up to 5 MB can be)`
          continue
        }
        words += label
        flush()
        blocks.push({ type: 'image', source: { type: 'base64', media_type: mime, data } })
      } else {
        const { name, path, text: body } = part.file
        words += `[File: ${name}]`
        if (path) files.push(`- ${name}: ${path}`)
        else if (body) files.push(`- ${name}, its text:\n\`\`\`\n${body.slice(0, 200_000)}\n\`\`\``)
        else files.push(`- ${name}: it couldn't be attached`)
      }
    }
  })
  if (files.length) words += `\n\nAttached files:\n${files.join('\n')}`
  flush()
  return blocks.length ? blocks : [{ type: 'text', text: '' }]
}

/** A message as the chat shows it: the same order, without the attachments themselves. */
const shownParts = (parts: ChatPart[]) =>
  parts.map((part) =>
    'text' in part
      ? { text: part.text }
      : 'image' in part
        ? {
            image: part.image.name,
            ...(part.image.thumb?.startsWith('data:image/') && part.image.thumb.length < 60_000
              ? { thumb: part.image.thumb }
              : {}),
          }
        : { file: part.file.name },
  )

/** A folder's slash commands are read again after this. */
const COMMANDS_MS = 5 * 60_000

/** Claude Code's commands as it lists them (its `initialize` answer), as the window shows
    them. */
function commandsOf(answer: Record<string, unknown>): ChatCommand[] {
  const list = Array.isArray(answer['commands']) ? answer['commands'] : []
  return list.flatMap((each: unknown): ChatCommand[] => {
    const one = fields(each)
    const name = text(one['name'])
    if (!/^[\w:.-]{1,64}$/.test(name)) return []
    const about = text(one['menuDescription']) || text(one['description'])
    const hint = text(one['argumentHint']).trim()
    return [
      {
        name,
        description: about.replace(/\s+/g, ' ').trim().slice(0, 200),
        ...(hint ? { hint: hint.slice(0, 60) } : {}),
        ...(one['builtin'] === true ? {} : { own: true }),
      },
    ]
  })
}

/** The parts a window sent, with anything of the wrong shape left out. */
function partsOf(value: unknown): ChatPart[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((each: unknown): ChatPart[] => {
    const part = fields(each)
    if (typeof part['text'] === 'string') return [{ text: part['text'] }]
    const image = fields(part['image'])
    if (typeof image['data'] === 'string')
      return [
        {
          image: {
            name: text(image['name']) || 'Image',
            mime: text(image['mime']),
            data: image['data'],
            ...(text(image['thumb']) ? { thumb: text(image['thumb']) } : {}),
          },
        },
      ]
    const file = fields(part['file'])
    if (typeof file['name'] === 'string')
      return [
        {
          file: {
            name: file['name'],
            ...(text(file['path']) && isAbsolute(text(file['path']))
              ? { path: text(file['path']) }
              : {}),
            ...(text(file['text']) ? { text: text(file['text']) } : {}),
          },
        },
      ]
    return []
  })
}

export function chatService(seats: Seats) {
  const chats = new Map<string, Chat>()
  for (const summary of loadList())
    chats.set(summary.id, {
      summary,
      info: blankInfo(setupOf(null)),
      items: [],
      loaded: false,
      queue: [],
      asks: new Map(),
      events: [],
      costBefore: 0,
      named: true,
      serial: 0,
    })

  /** Each folder's slash commands, as last read, and a reading under way. */
  const commandsBy = new Map<string, { at: number; list: ChatCommand[] }>()
  const reading = new Map<string, Promise<ChatCommand[]>>()

  const watchers = new Set<Send>()
  /** The windows showing each chat. */
  const viewers = new Map<string, Set<Send>>()
  let telling = false
  let keeping: NodeJS.Timeout | undefined
  let files: ReturnType<typeof startFiles> | undefined

  /* ---------- Telling the windows, and keeping ---------- */

  const list = (): HostMessage => ({
    type: 'chat.list',
    chats: [...chats.values()]
      .map((chat) => {
        if (chat.summary.cwd) return chat.summary
        // A chat with no folder: where it works, for the right panel, once it's there.
        const work = workFolder(chat.home ?? chat.summary.id)
        return existsSync(work) ? { ...chat.summary, work } : chat.summary
      })
      .sort((a, b) => b.updated - a.updated),
  })

  /** Tells every window the list, once for however many changes came together. */
  function tellList(now = false) {
    clearTimeout(keeping)
    const write = () => saveList([...chats.values()].map((chat) => chat.summary))
    // A chat made, named or let go is written at once; the rest of what changes (states,
    // times) a moment later, together.
    if (now) write()
    else keeping = setTimeout(write, 600)
    if (telling) return
    telling = true
    setImmediate(() => {
      telling = false
      const message = list()
      for (const send of watchers) send(message)
    })
  }

  /** A chat's items and details, read from disk the first time they're wanted. */
  function load(chat: Chat) {
    if (chat.loaded) return
    const kept = loadChat(chat.summary.id, chat.info.setup)
    chat.items = kept.items
    chat.info = kept.info
    chat.costBefore = kept.info.cost
    chat.serial = kept.items.length
    chat.loaded = true
    if (kept.from) chat.from = kept.from
    if (kept.home) chat.home = kept.home
  }

  function keep(chat: Chat, now = false) {
    clearTimeout(chat.saving)
    delete chat.saving
    const write = () => {
      delete chat.saving
      saveChat(chat.summary.id, chat.items, chat.info, { from: chat.from, home: chat.home })
    }
    if (now) write()
    else chat.saving = setTimeout(write, SAVE_MS)
  }

  function flush(chat: Chat) {
    clearTimeout(chat.flushing)
    delete chat.flushing
    if (chat.events.length === 0) return
    const message: HostMessage = {
      type: 'chat.events',
      chat: chat.summary.id,
      events: chat.events,
    }
    chat.events = []
    for (const send of viewers.get(chat.summary.id) ?? []) send(message)
  }

  /** Something happened in a chat: it's applied to the chat, and goes to its windows with
      whatever else happens in the next moment. */
  function emit(chat: Chat, event: ChatEvent) {
    if ('item' in event) {
      // A copy: the chat's own item goes on changing (its text grows) after this one has
      // been queued for the windows.
      const at = chat.items.findIndex((item) => item.id === event.item.id)
      if (at < 0) chat.items.push({ ...event.item })
      else chat.items[at] = { ...event.item }
    } else if ('add' in event) {
      const item = chat.items.find((one) => one.id === event.add)
      if (item?.kind !== 'text') return
      item.text += event.text
      // More of the same text joins what's already waiting to go.
      const last = chat.events.at(-1)
      if (last && 'add' in last && last.add === event.add) {
        last.text += event.text
        return
      }
    } else {
      Object.assign(chat.info, event.info)
    }
    chat.events.push(event)
    chat.flushing ??= setTimeout(() => flush(chat), FLUSH_MS)
    keep(chat)
  }

  const itemOf = (chat: Chat, id: string) => chat.items.find((item) => item.id === id)
  const note = (chat: Chat, words: string, tone?: 'warn') =>
    emit(chat, {
      item: {
        id: `note:${++chat.serial}:${Date.now()}`,
        kind: 'notice',
        text: words,
        ...(tone ? { tone } : {}),
      },
    })

  function setState(chat: Chat, state: ChatState, unread?: boolean) {
    chat.summary.state = state
    chat.summary.updated = Date.now()
    if (unread !== undefined) chat.summary.unread = unread
    tellList()
  }

  /* ---------- The agent ---------- */

  const sink = (chat: Chat) => ({
    item: (item: ChatItem) => emit(chat, { item }),
    add: (id: string, more: string) => emit(chat, { add: id, text: more }),
    info: (info: Partial<ChatInfo>) => {
      // Its agent has started as the copy it was to be: from here on the conversation is
      // its own.
      if (info.session && chat.from && info.session !== chat.from.session) delete chat.from
      emit(chat, { info })
    },
    get: (id: string) => itemOf(chat, id),
  })

  /** The agent asks something of us: a message for Yolren's tools, or whether it may use
      a tool. */
  function asked(chat: Chat, session: Session, id: string, request: Record<string, unknown>) {
    if (request['subtype'] === 'mcp_message') {
      if (request['server_name'] !== SERVER) return session.answer(id, {})
      const reply = answer(request['message'], {
        plan: (tasks: ChatTask[]) => emit(chat, { info: { tasks } }),
        wrap: (wrap) => {
          if (chat.turn) chat.turn.wrap = wrap
        },
      })
      return session.answer(id, { mcp_response: reply })
    }
    if (request['subtype'] === 'cancelled') {
      // It took a request back (the turn was stopped while it waited for an answer).
      for (const [item, ask] of chat.asks) if (ask.request === id) settleAsk(chat, item, false)
      return
    }
    if (request['subtype'] !== 'can_use_tool') return session.answer(id, {})
    const name = text(request['tool_name'])
    const input = request['input']
    const use = text(request['tool_use_id'])
    // Yolren's own tools only show things: no need to ask.
    if (isOwnTool(name)) return session.answer(id, { behavior: 'allow', updatedInput: input })
    // Questions turned off for this chat (the user's switch in the permissions menu): the
    // agent is told to make the call itself, and nothing waits for you.
    if (name === 'AskUserQuestion' && chat.info.setup.questions === false)
      return session.answer(id, { behavior: 'deny', message: NO_QUESTIONS })
    if (name === 'AskUserQuestion') {
      const item = `q:${use}`
      chat.asks.set(item, { request: id, input, question: true })
      emit(chat, {
        item: { id: item, kind: 'question', questions: questionsOf(input), state: 'open' },
      })
    } else {
      const item = toolId(use)
      const offer = always(request['permission_suggestions'])
      chat.asks.set(item, {
        request: id,
        input,
        question: false,
        ...(offer ? { updates: offer.updates } : {}),
      })
      const was = itemOf(chat, item)
      const change = proposed(name, input, dirOf(chat))
      emit(chat, {
        item: {
          ...(was?.kind === 'tool' ? was : {}),
          id: item,
          kind: 'tool',
          name,
          ...describe(name, input, dirOf(chat)),
          state: 'asking',
          ...(offer ? { always: offer.label } : {}),
          ...change,
        },
      })
    }
    setState(chat, 'waiting', true)
  }

  /** Answers an ask: the agent is told, and the item says how it went. */
  function settleAsk(
    chat: Chat,
    id: string,
    allow: boolean,
    forGood = false,
    answers?: Record<string, string>,
  ) {
    const ask = chat.asks.get(id)
    if (!ask) return
    chat.asks.delete(id)
    const item = itemOf(chat, id)
    const session = chat.session
    if (ask.question) {
      const picked = allow && answers && Object.keys(answers).length > 0
      session?.answer(
        ask.request,
        picked
          ? { behavior: 'allow', updatedInput: { ...fields(ask.input), answers } }
          : { behavior: 'deny', message: 'The user skipped the question.' },
      )
      if (item?.kind === 'question')
        emit(chat, {
          item: picked ? { ...item, state: 'answered', answers } : { ...item, state: 'skipped' },
        })
    } else {
      session?.answer(
        ask.request,
        allow
          ? {
              behavior: 'allow',
              updatedInput: ask.input,
              ...(forGood && ask.updates ? { updatedPermissions: ask.updates } : {}),
            }
          : { behavior: 'deny', message: 'The user said no to this.' },
      )
      if (item?.kind === 'tool') {
        const { always: _always, ...rest } = item
        emit(chat, { item: { ...rest, state: allow ? 'running' : 'denied' } })
      }
    }
    if (chat.asks.size === 0 && chat.turn) setState(chat, 'running')
  }

  /**
   * The chat's agent, ready for a message: the one running if it still fits (same account,
   * same effort; a new model or mode is just told to it), else a new one, carrying the
   * conversation on. Returns why not, when it can't be had.
   */
  async function ensure(chat: Chat): Promise<Session | { problem: string }> {
    const seat = await seats.seat('claude')
    if ('problem' in seat) return seat
    const { model, effort, mode } = chat.info.setup
    const was = chat.running
    if (
      !chat.restart &&
      !chat.from &&
      chat.session?.alive &&
      was &&
      was.account === seat.account &&
      was.effort === effort
    ) {
      try {
        if (was.model !== model) await chat.session.ask({ subtype: 'set_model', model })
        if (was.mode !== mode)
          await chat.session.ask({ subtype: 'set_permission_mode', mode: MODES[mode] })
        chat.running = { ...was, model, mode }
        return chat.session
      } catch {
        // It wouldn't take the change: a fresh one is started with it instead.
      }
    }
    if (chat.session) {
      const old = chat.session
      delete chat.session
      await old.close()
    }
    delete chat.restart

    // A copy that was started and never got going can't be made: from here the agent
    // starts with nothing behind it.
    if (chat.from?.tried) {
      delete chat.from
      delete chat.info.session
      note(chat, 'The earlier conversation couldn’t be picked up, so the agent starts fresh.')
    }
    // What it carries on: the conversation it's to start as a copy of, else its own. That
    // goes along to another account's folder.
    const from = chat.from
    let resume = from?.session ?? chat.info.session
    if (resume && chat.info.account && chat.info.account !== seat.account) {
      const from = seats.account('claude', chat.info.account)
      if (!carry(resume, from?.dir, seat.dir)) {
        resume = undefined
        note(chat, `${seat.name} can’t see what came before, so the agent starts fresh from here.`)
      }
    }

    files ??= startFiles()
    const begin = async (carryOn: string | undefined) => {
      const copying = Boolean(from && carryOn)
      const session = new Session(seat.tool, {
        cwd: dirOf(chat),
        ...(seat.dir ? { dir: seat.dir } : {}),
        model,
        effort,
        mode,
        ...(carryOn ? { resume: carryOn } : {}),
        ...(from && copying ? { fork: from.at ? { at: from.at } : {} } : {}),
        ...files!,
        server: SERVER,
      })
      const reader = new Reader(dirOf(chat), sink(chat))
      // A new agent in the middle of a turn (work moved to another account) keeps what
      // the turn has changed so far.
      if (chat.turn)
        for (const [path, file] of chat.reader?.files ?? []) reader.files.set(path, file)
      let ready = false
      reader.onMode = (now) => {
        if (chat.running) chat.running.mode = now
        if (chat.info.setup.mode !== now)
          emit(chat, { info: { setup: { ...chat.info.setup, mode: now } } })
      }
      session.onMessage = (message) => {
        if (chat.session !== session) return
        const end = reader.take(message)
        // A result before the turn's message was even sent is the agent's own, from
        // starting up (it once ended a turn the moment it began, before its answer came).
        if (end && chat.turn?.said) void finish(chat, end)
      }
      session.onRequest = (id, request) => {
        if (chat.session === session) asked(chat, session, id, request)
      }
      session.onExit = (_code, said) => {
        if (chat.session !== session) return
        delete chat.session
        delete chat.running
        // Gone before it had started as the copy it was to be: not tried that way again.
        if (from && copying && chat.from === from) from.tried = true
        // Gone in the middle of a turn: the turn ends there. (One that never got going is
        // dealt with where it was started.)
        if (chat.turn && ready)
          void finish(chat, {
            state: chat.turn.stopping ? 'stopped' : 'failed',
            tokens: { in: 0, out: 0, cached: 0 },
            cost: 0,
            error: `Claude Code stopped. ${why(said.trim().split('\n').pop() ?? '')}`.trim(),
            limit: false,
          })
      }
      chat.session = session
      chat.reader = reader
      // One start at a time on a sign-in: a start renews it. Its answer lists the folder's
      // slash commands, kept for the chat box.
      const hello = await oneAtATime(seat.key, () => session.hello())
      ready = true
      const listed = commandsOf(hello)
      if (listed.length) commandsBy.set(chat.summary.cwd, { at: Date.now(), list: listed })
      return session
    }

    try {
      let session: Session
      try {
        session = await begin(resume)
      } catch (error) {
        // The conversation it was to carry on may be gone: once more, from here.
        if (!resume) throw error
        delete chat.session
        note(chat, 'The earlier conversation couldn’t be picked up, so the agent starts fresh.')
        session = await begin(undefined)
        if (chat.from === from) delete chat.from
      }
      chat.running = { account: seat.account, effort, model, mode }
      chat.costBefore = chat.info.cost
      emit(chat, { info: { account: seat.account } })
      return session
    } catch (error) {
      const failed = chat.session as Session | undefined
      delete chat.session
      void failed?.close()
      return { problem: why(error) }
    }
  }

  /** A turn: the messages go to the agent, and the chat is running until it says it's done. */
  async function run(chat: Chat, batch: ChatPart[][]): Promise<void> {
    clearTimeout(chat.idle)
    chat.turn = { since: Date.now() }
    emit(chat, { info: { since: chat.turn.since, doing: '' } })
    setState(chat, 'running')
    // A chat with no folder has no branch to show.
    if (chat.summary.cwd)
      void branchOf(chat.summary.cwd).then((branch) => {
        if (!branch || branch === chat.summary.branch) return
        chat.summary.branch = branch
        tellList()
      })
    const turn = chat.turn
    turn.said = false
    const session = await ensure(chat)
    // Stopped, or deleted, while its agent was starting.
    if (chat.turn !== turn) return
    const none = { tokens: { in: 0, out: 0, cached: 0 }, cost: 0, limit: false }
    if ('problem' in session)
      return finish(chat, { ...none, state: 'failed', error: session.problem })
    if (turn.stopping) return finish(chat, { ...none, state: 'stopped' })
    chat.reader?.begin()
    turn.said = true
    session.say(contentOf(batch))
  }

  /** Every file a chat changed, with a turn's added in. */
  function merged(all: ChatInfo['files'], more: ChatInfo['files']) {
    const byPath = new Map(all.map((file) => [file.path, { ...file }]))
    for (const file of more) {
      const was = byPath.get(file.path)
      byPath.set(file.path, {
        path: file.path,
        added: (was?.added ?? 0) + file.added,
        removed: (was?.removed ?? 0) + file.removed,
        ...(was?.created || file.created ? { created: true } : {}),
      })
    }
    return [...byPath.values()]
  }

  /** A turn is over: what's left open is closed, the turn says how it went, and whatever
      was sent meanwhile goes next. */
  async function finish(chat: Chat, end: TurnEnd): Promise<void> {
    const turn = chat.turn
    if (!turn) return
    delete chat.turn
    // Out of its limit: the account is read again, so what's shown of it is fresh. The chat
    // stays on it.
    const account = chat.running?.account ?? chat.info.account
    if (end.limit && account) void seats.spent('claude', account)

    const reader = chat.reader
    reader?.settleAll()
    for (const id of chat.asks.keys()) settleAsk(chat, id, false)
    for (const item of chat.items) {
      if (item.kind === 'tool' && item.state === 'running')
        emit(chat, { item: { ...item, state: 'failed' } })
    }
    const state = turn.stopping && end.state !== 'done' ? 'stopped' : end.state
    const changed = [...(reader?.files.values() ?? [])]
    const ms = Date.now() - turn.since
    emit(chat, {
      item: {
        id: `turn:${++chat.serial}:${turn.since}`,
        kind: 'turn',
        state,
        ms,
        ...(end.tokens.out > 0 ? { tokens: end.tokens.out } : {}),
        files: changed,
        ...(state === 'failed' && end.error ? { error: end.error } : {}),
        ...(state === 'done' && validSession(reader?.point) ? { point: reader.point } : {}),
      },
    })
    // The end-of-turn box, only where it's earned (on every turn it was noise: a greeting
    // got a box saying "Needs you: What would you like to work on?"). The agent's own
    // whenever it called wrap_up (its instructions keep it off greetings and answers; a
    // turn that only talked used to lose a recap with no question, so asking the agent for
    // the card showed nothing, the user's report); else, for a turn that changed files,
    // Claude Code's own line on it as the recap. What Claude Code says "needs you" is
    // never shown: it says so after every turn.
    if (state === 'done') {
      const said = reader?.summary?.detail
      const wrap: Wrap | null = turn.wrap ?? (said && changed.length > 0 ? { recap: said } : null)
      if (wrap) emit(chat, { item: { id: `wrap:${turn.since}`, kind: 'wrap', ...wrap } })
    }
    const { tokens } = chat.info
    emit(chat, {
      info: {
        doing: '',
        since: 0,
        turns: chat.info.turns + 1,
        worked: chat.info.worked + ms,
        tokens: {
          in: tokens.in + end.tokens.in,
          out: tokens.out + end.tokens.out,
          cached: tokens.cached + end.tokens.cached,
        },
        cost: end.cost > 0 ? chat.costBefore + end.cost : chat.info.cost,
        files: merged(chat.info.files, changed),
      },
    })
    setState(chat, state === 'failed' ? 'failed' : 'idle', true)
    flush(chat)
    keep(chat, true)

    const session = chat.session
    if (session?.alive) {
      // How full its context is now, and, after its first turn, a name for the chat.
      void session
        .ask({ subtype: 'get_context_usage' })
        .then((usage) => {
          const used = Number(usage['totalTokens'])
          const max = Number(usage['maxTokens'])
          if (used > 0 && max > 0) emit(chat, { info: { context: { used, max } } })
        })
        .catch(() => {})
      if (!chat.named && state === 'done') {
        chat.named = true
        const first = chat.items.find((item) => item.kind === 'user')
        const about =
          first?.kind === 'user'
            ? first.parts.map((part) => ('text' in part ? part.text : '')).join(' ')
            : ''
        if (about.trim())
          void session
            .ask(
              {
                subtype: 'generate_session_title',
                description: about.slice(0, 2000),
                persist: false,
              },
              30_000,
            )
            .then((named) => {
              const title = text(named['title']).trim()
              if (!title || !chats.has(chat.summary.id)) return
              chat.summary.title = title.slice(0, 80)
              tellList()
            })
            .catch(() => {})
      }
    }

    // What was sent while it worked goes next, as one message.
    if (chat.queue.length > 0) {
      const next = chat.queue.splice(0)
      for (const { item } of next) {
        const queued = itemOf(chat, item)
        if (queued?.kind === 'user') emit(chat, { item: { ...queued, queued: false } })
      }
      return run(
        chat,
        next.map((each) => each.parts),
      )
    }
    chat.idle = setTimeout(() => {
      if (chat.turn || !chat.session) return
      const session = chat.session
      delete chat.session
      delete chat.running
      void session.close()
    }, IDLE_MS)
    chat.idle.unref()
  }

  function stop(chat: Chat) {
    const turn = chat.turn
    if (!turn || turn.stopping) return
    turn.stopping = true
    emit(chat, { info: { doing: 'Stopping' } })
    for (const id of chat.asks.keys()) settleAsk(chat, id, false)
    void chat.session?.stop()
    // It ends the turn itself; one that doesn't is ended here.
    setTimeout(() => {
      if (chat.turn !== turn) return
      void finish(chat, {
        state: 'stopped',
        tokens: { in: 0, out: 0, cached: 0 },
        cost: 0,
        limit: false,
      })
    }, STOP_MS).unref()
  }

  /* ---------- Slash commands ---------- */

  /**
   * A folder's slash commands: Claude Code started there with nothing sent (so nothing is
   * spent) and asked who it is, which answers with them; kept a while. A chat's agent
   * starting in the folder says the same, and is kept too.
   */
  function commandsIn(cwd: string): Promise<ChatCommand[]> {
    const kept = commandsBy.get(cwd)
    if (kept && Date.now() - kept.at < COMMANDS_MS) return Promise.resolve(kept.list)
    const under = reading.get(cwd)
    if (under) return under
    const read = (async () => {
      const seat = await seats.seat('claude')
      if ('problem' in seat) return kept?.list ?? []
      try {
        // Started in its turn on the sign-in (a start renews it), and let go before the
        // next start there.
        const answer = await oneAtATime(seat.key, async () => {
          const lines = new JsonLines(
            seat.tool,
            ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
            {
              cwd: cwd || workRoot(),
              ...(seat.dir ? { env: { CLAUDE_CONFIG_DIR: seat.dir } } : {}),
            },
          )
          try {
            const answered = new Promise<Record<string, unknown>>((done) => {
              lines.onMessage = (message) => {
                if (message['type'] === 'control_response')
                  done(fields(fields(message['response'])['response']))
              }
            })
            lines.write({
              type: 'control_request',
              request_id: 'commands',
              request: { subtype: 'initialize' },
            })
            // Gone without answering (signed out, say): nothing to list.
            const gone = lines.exited.then(() => ({}))
            return await within(Promise.race([answered, gone]), 20_000, 'Reading the commands')
          } finally {
            await lines.close()
          }
        })
        const list = commandsOf(answer)
        if (list.length) commandsBy.set(cwd, { at: Date.now(), list })
        return list.length ? list : (kept?.list ?? [])
      } catch {
        return kept?.list ?? []
      }
    })().finally(() => reading.delete(cwd))
    reading.set(cwd, read)
    return read
  }

  /* ---------- Going back, and forking ---------- */

  /** What a chat's turns add up to (a chat cut back, or a fork's copy of one). */
  function tally(items: ChatItem[]) {
    let turns = 0
    let worked = 0
    let changed: ChatInfo['files'] = []
    for (const item of items) {
      if (item.kind !== 'turn') continue
      turns++
      worked += item.ms
      changed = merged(changed, item.files)
    }
    return { turns, worked, files: changed }
  }

  const history = (chat: Chat): HostMessage => ({
    type: 'chat.history',
    chat: chat.summary.id,
    items: chat.items,
    info: chat.info,
  })

  /**
   * Takes a chat back to just before a message of yours (`id`), to send another in its
   * place: what came from there on goes, and the agent next starts as a copy of its
   * conversation up to there. Says whether it could (not while a turn is under way, nor to
   * a place the agent can't go back to).
   */
  function rewind(chat: Chat, id: string): boolean {
    load(chat)
    if (chat.turn) return false
    const at = chat.items.findIndex((item) => item.id === id && item.kind === 'user')
    const point = at < 0 ? null : pointBefore(chat.items, at)
    const base = chat.from?.session ?? chat.info.session
    if (!point || (point !== 'start' && !base)) return false
    flush(chat)
    chat.items = chat.items.slice(0, at)
    Object.assign(chat.info, tally(chat.items), { tasks: [] })
    delete chat.info.context
    if (point === 'start' || !base) {
      // Before its first message: nothing to carry on.
      delete chat.from
      delete chat.info.session
    } else chat.from = { session: base, at: point }
    chat.restart = true
    // Items went, which events can't say: its windows get the chat whole.
    const message = history(chat)
    for (const tell of viewers.get(chat.summary.id) ?? []) tell(message)
    return true
  }

  /**
   * A new chat that starts as a copy of another up to a point (just before a message of
   * yours, or just after a turn's end): the items up to there are copied, it works in the
   * same folder, and its agent starts as a copy of the other's conversation up to there.
   */
  function fork(message: Extract<ClientMessage, { type: 'chat.fork' }>) {
    const source = chats.get(message.chat)
    if (!source || !validId(message.to) || chats.has(message.to)) return
    load(source)
    const base = source.from?.session ?? source.info.session
    let end: number
    let from: Origin | undefined
    if (typeof message.before === 'string') {
      const at = source.items.findIndex(
        (item) => item.id === message.before && item.kind === 'user',
      )
      const point = at < 0 ? null : pointBefore(source.items, at)
      if (!point || (point !== 'start' && !base)) return
      if (point !== 'start' && base) from = { session: base, at: point }
      end = at
    } else {
      const at = source.items.findIndex((item) => item.id === message.after)
      const turn = source.items[at]
      if (turn?.kind !== 'turn' || !base) return
      const rest = source.items.slice(at + 1)
      if (turn.state === 'done' && turn.point) from = { session: base, at: turn.point }
      // Its newest turn, with nothing under way: the conversation as it stands.
      else if (!source.turn && rest.every((item) => item.kind === 'notice' || item.kind === 'wrap'))
        from = { session: base, ...(source.from?.at ? { at: source.from.at } : {}) }
      else return
      end = at + 1
    }
    const now = Date.now()
    const items = structuredClone(source.items.slice(0, end))
    const name = source.summary.title
    const chat: Chat = {
      summary: {
        id: message.to,
        title: (name.startsWith('Fork: ') ? name : `Fork: ${name}`).slice(0, 120),
        cwd: source.summary.cwd,
        ...(source.summary.branch ? { branch: source.summary.branch } : {}),
        agent: 'claude',
        created: now,
        updated: now,
        state: 'idle',
        unread: false,
      },
      info: {
        ...blankInfo({ ...source.info.setup }),
        ...tally(items),
        // The account that has the conversation, so it can be taken along to another.
        ...(source.info.account ? { account: source.info.account } : {}),
        ...(source.info.model ? { model: source.info.model } : {}),
      },
      items,
      loaded: true,
      queue: [],
      asks: new Map(),
      events: [],
      costBefore: 0,
      named: true,
      serial: source.serial,
      ...(from ? { from } : {}),
      ...(source.summary.cwd ? {} : { home: source.home ?? source.summary.id }),
    }
    chats.set(chat.summary.id, chat)
    note(chat, `Forked from “${name}”.`)
    keep(chat, true)
    tellList(true)
  }

  /* ---------- What the windows ask ---------- */

  function send(message: Extract<ClientMessage, { type: 'chat.send' }>, to: Send) {
    const parts = partsOf(message.parts)
    if (parts.length === 0 || !validId(message.chat)) return
    let chat = chats.get(message.chat)
    if (message.edit !== undefined) {
      // In place of an earlier message: the chat goes back to before it first. Where it
      // can't, the window (which has shown it done) gets the chat as it stands.
      if (!chat) return
      if (!rewind(chat, text(message.edit))) {
        flush(chat)
        return to(history(chat))
      }
    }
    if (!chat) {
      // A new chat says where it works: a folder that's there, or (empty) none of its own.
      const cwd = message.cwd
      if (typeof cwd !== 'string' || (cwd !== '' && !isFolder(cwd))) return
      const now = Date.now()
      chat = {
        summary: {
          id: message.chat,
          title: titleFrom(parts),
          cwd,
          agent: 'claude',
          created: now,
          updated: now,
          state: 'idle',
          unread: false,
          ...(message.kind === 'side' || message.kind === 'inline' ? { kind: message.kind } : {}),
        },
        info: blankInfo(setupOf(message.setup)),
        items: [],
        loaded: true,
        queue: [],
        asks: new Map(),
        events: [],
        costBefore: 0,
        named: false,
        serial: 0,
      }
      chats.set(chat.summary.id, chat)
      tellList(true)
    }
    load(chat)
    const setup = setupOf(message.setup, chat.info.setup)
    emit(chat, { info: { setup } })
    // A new message answers whatever the last turn left open.
    for (const item of chat.items)
      if (item.kind === 'wrap' && !item.closed) emit(chat, { item: { ...item, closed: true } })
    const item = `user:${++chat.serial}:${Date.now()}`
    const waits = Boolean(chat.turn)
    emit(chat, {
      item: {
        id: item,
        kind: 'user',
        at: Date.now(),
        parts: shownParts(parts),
        ...(waits ? { queued: true } : {}),
      },
    })
    // What you said is kept at once, whatever happens next.
    keep(chat, true)
    if (waits) {
      chat.queue.push({ parts, item })
      chat.summary.updated = Date.now()
      return tellList()
    }
    void run(chat, [parts])
  }

  /**
   * The words of a chat's messages and the agent's replies, for search: from the chat as it
   * is while it's loaded, else read from its file (nothing about the chat changes), kept
   * until the chat changes.
   */
  const words = new Map<string, { updated: number; lines: Omit<ChatHit, 'chat'>[] }>()
  function wordsOf(chat: Chat) {
    const kept = words.get(chat.summary.id)
    if (kept && kept.updated === chat.summary.updated && !chat.turn) return kept.lines
    const items = chat.loaded ? chat.items : loadChat(chat.summary.id, chat.info.setup).items
    const lines = items.flatMap((item): Omit<ChatHit, 'chat'>[] =>
      item.kind === 'user'
        ? [
            {
              item: item.id,
              who: 'you',
              text: item.parts.map((part) => ('text' in part ? part.text : '')).join(' '),
            },
          ]
        : item.kind === 'text'
          ? [{ item: item.id, who: 'agent', text: item.text }]
          : [],
    )
    words.set(chat.summary.id, { updated: chat.summary.updated, lines })
    return lines
  }

  /** The words around where a match starts, on one line, without Markdown's marks. */
  function around(words: string, at: number) {
    const from = Math.max(0, at - 36)
    const cut = words
      .slice(from, at + 140)
      .replace(/[`*_#>|]+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    return `${from > 0 ? '…' : ''}${cut}${at + 140 < words.length ? '…' : ''}`
  }

  /** Every chat's messages with all the words (newest chats first, three a chat, 30 in all). */
  function search(query: string): ChatHit[] {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (!terms.length || query.length < 2) return []
    const hits: ChatHit[] = []
    const newest = [...chats.values()].sort((a, b) => b.summary.updated - a.summary.updated)
    for (const chat of newest) {
      if (chat.summary.kind) continue
      let found = 0
      for (const line of wordsOf(chat)) {
        const lower = line.text.toLowerCase()
        if (!terms.every((term) => lower.includes(term))) continue
        hits.push({
          ...line,
          chat: chat.summary.id,
          text: around(line.text, lower.indexOf(terms[0]!)),
        })
        if (++found >= 3) break
      }
      if (hits.length >= 30) break
    }
    return hits
  }

  function handle(message: ClientMessage, to: Send) {
    if (message.type === 'link.open') return void openInBrowser(text(message.url))
    if (message.type === 'chat.search')
      return to({
        type: 'chat.found',
        id: text(message.id),
        hits: search(text(message.query).trim().slice(0, 200)),
      })
    if (message.type === 'chat.send') return send(message, to)
    if (message.type === 'chat.fork') return fork(message)
    if (message.type === 'chat.commands') {
      const cwd = text(message.cwd)
      if (cwd !== '' && !isFolder(cwd)) return to({ type: 'chat.commands', cwd, commands: [] })
      return void commandsIn(cwd).then((commands) => to({ type: 'chat.commands', cwd, commands }))
    }
    if (!('chat' in message) || !message.type.startsWith('chat.')) return
    const chat = chats.get(message.chat)
    if (message.type === 'chat.open') {
      if (!chat)
        return to({
          type: 'chat.history',
          chat: message.chat,
          items: [],
          info: blankInfo(setupOf(null)),
          missing: true,
        })
      load(chat)
      const seeing = viewers.get(chat.summary.id) ?? new Set()
      seeing.add(to)
      viewers.set(chat.summary.id, seeing)
      // What's waiting to go would otherwise arrive twice.
      flush(chat)
      return to(history(chat))
    }
    if (!chat) return
    switch (message.type) {
      case 'chat.stop':
        stop(chat)
        break
      case 'chat.answer':
        settleAsk(
          chat,
          text(message.item),
          message.allow === true,
          message.always === true,
          Object.fromEntries(
            Object.entries(fields(message.answers)).flatMap(([question, picked]) =>
              typeof picked === 'string' ? [[question, picked.slice(0, 2000)]] : [],
            ),
          ),
        )
        break
      case 'chat.setup': {
        load(chat)
        const setup = setupOf({ ...chat.info.setup, ...fields(message.setup) }, chat.info.setup)
        emit(chat, { info: { setup } })
        // The permissions change at once, in the middle of a turn too.
        const running = chat.running
        if (chat.session?.alive && running && running.mode !== setup.mode)
          void chat.session
            .ask({ subtype: 'set_permission_mode', mode: MODES[setup.mode] })
            .then(() => (running.mode = setup.mode))
            .catch(() => {})
        break
      }
      case 'chat.dismiss': {
        load(chat)
        const item = itemOf(chat, text(message.item))
        if (item?.kind === 'wrap') emit(chat, { item: { ...item, closed: true } })
        break
      }
      case 'chat.rename': {
        const title = text(message.title).replace(/\s+/g, ' ').trim().slice(0, 120)
        if (!title) break
        chat.summary.title = title
        chat.named = true
        tellList(true)
        break
      }
      case 'chat.read':
        if (chat.summary.unread === (message.unread === true)) break
        chat.summary.unread = message.unread === true
        tellList()
        break
      case 'chat.delete': {
        chats.delete(chat.summary.id)
        viewers.delete(chat.summary.id)
        delete chat.turn
        clearTimeout(chat.saving)
        clearTimeout(chat.flushing)
        clearTimeout(chat.idle)
        const session = chat.session
        delete chat.session
        void session?.close()
        deleteChat(chat.summary.id)
        tellList(true)
        break
      }
    }
  }

  /** Everything waiting to be written is written now (the host is going). */
  function save() {
    clearTimeout(keeping)
    saveList([...chats.values()].map((chat) => chat.summary))
    for (const chat of chats.values()) if (chat.saving) keep(chat, true)
  }

  return {
    save,
    /** A window starts watching the chats: it hears the list now and on every change.
        Returns how to stop (its opened chats are let go with it). */
    watch(send: Send): () => void {
      watchers.add(send)
      send(list())
      return () => {
        watchers.delete(send)
        for (const seeing of viewers.values()) seeing.delete(send)
      }
    },
    handle,
  }
}
