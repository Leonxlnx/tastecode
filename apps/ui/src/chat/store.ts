/**
 * The chats as the window knows them: the list (the sidebar's), and for each chat that's
 * been opened its items and details, kept current as the host says what happens. A small
 * store outside React, so the chat on the card, the chat box, the sidebar and the right
 * panel's Info all read one state.
 *
 * The host does the work (its chat service runs the agents); this sends it what you do and
 * applies what it reports. In a plain browser there's no host: a stand-in (demo.ts, loaded
 * only there) plays a scripted agent, so the chat can be seen and tried.
 */
import { useSyncExternalStore } from 'react'
import type {
  ChatCommand,
  ChatEvent,
  ChatHit,
  ChatKind,
  ChatInfo,
  ChatItem,
  ChatPart,
  ChatSetup,
  ChatSummary,
  ChatWhere,
  ClientMessage,
  HostMessage,
} from '@yolren/contracts'
import { host, request } from '../host'
import { PRODUCT_NAME } from '../product'

// Holds the window's state (and its line to the host): swapped in place by the dev
// server's hot update it would start over empty, so the chats and what's open in them
// vanished until a reload. A change here reloads the page instead (the host keeps it all).
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** A chat that's been opened. `loaded`: the host has said what's in it. */
export type ChatData = {
  items: ChatItem[]
  info: ChatInfo | null
  loaded: boolean
  /** The host has no such chat (an example, or one that's gone). */
  missing?: boolean
}

type State = {
  /** False until the host has said which chats there are. */
  known: boolean
  /** Every chat, side chats and the editor's included. */
  chats: ChatSummary[]
  /** The chats the sidebar, the tabs and search show: those of no kind of their own. */
  main: ChatSummary[]
  /** The side chats, for the side chat's History. */
  side: ChatSummary[]
  open: Record<string, ChatData>
  /** The chat on the card, if one is. */
  current: string | null
  /** The slash commands Claude Code offers in each folder ('' : a chat with no folder). */
  commands: Record<string, ChatCommand[]>
}

let state: State = {
  known: false,
  chats: [],
  main: [],
  side: [],
  open: {},
  current: null,
  commands: {},
}
const listeners = new Set<() => void>()

/** Told just before the list of chats changes, while the page still shows the old one: the
    sidebar notes where its rows are, to glide them to where they go (ChatList.tsx). */
const before = new Set<() => void>()
export function beforeChatsChange(listener: () => void) {
  before.add(listener)
  return () => {
    before.delete(listener)
  }
}

function set(change: Partial<State>) {
  if (change.chats) {
    const chats = change.chats
    // Only the sidebar's list glides; a side chat changing doesn't move its rows.
    const main = chats.filter((chat) => !chat.kind)
    const same =
      main.length === state.main.length && main.every((chat, i) => chat === state.main[i])
    if (!same) for (const listener of before) listener()
    change = {
      ...change,
      main: same ? state.main : main,
      side: chats.filter((chat) => chat.kind === 'side'),
    }
  }
  state = { ...state, ...change }
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const BLANK: ChatData = { items: [], info: null, loaded: false }

/** What happened, applied: an item sent again replaces the one with its id. */
function apply(data: ChatData, events: ChatEvent[]): ChatData {
  let items = data.items
  let info = data.info
  const own = () => (items === data.items ? (items = [...items]) : items)
  for (const event of events) {
    if ('item' in event) {
      const at = items.findIndex((item) => item.id === event.item.id)
      if (at < 0) own().push(event.item)
      else own()[at] = event.item
    } else if ('add' in event) {
      const at = items.findIndex((item) => item.id === event.add)
      const item = items[at]
      if (item?.kind === 'text') own()[at] = { ...item, text: item.text + event.text }
    } else if (info) {
      info = { ...info, ...event.info }
    }
  }
  return { ...data, items, info }
}

/** Chats made here that the host hasn't listed yet: a list of its that was already on its
    way mustn't take them out again (the tabs close a chat's tab when the chat is gone). */
const pending = new Set<string>()

/**
 * A message sent in place of an earlier one (an edit), shown where that one stood until the
 * host's copy comes. The host sends the chat cut back first and the message a moment later
 * under an id of its own, so without it the place stood empty for a moment, and the message
 * then rose in again after the edit card had closed onto it (the user's "jump").
 */
const standIns = new Map<string, { item: Said; replaces: string }>()
/** Messages that are simply there, not rising in: an edit's, which the card closed onto. */
const stillOnes = new Set<string>()
export const arrivesQuietly = (id: string) => stillOnes.has(id)

/**
 * A chat that stopped working while the window wasn't looked at (it finished, needs you, or
 * failed): a system notification, which opens it when pressed (`onNotified`). Only once
 * the window has the host's list. In the desktop app they're main's (the app's own, no
 * permission to ask for); in a plain browser the page's, if the browser allows them.
 * Settings' General says which: every one, only when a chat needs you, or none
 * (`yolren.notify`).
 */
export type NotifyLevel = 'all' | 'needs-you' | 'off'
const NOTIFY_KEY = 'yolren.notify'
export function notifyLevel(): NotifyLevel {
  const saved = localStorage.getItem(NOTIFY_KEY)
  return saved === 'needs-you' || saved === 'off' ? saved : 'all'
}
export function setNotifyLevel(level: NotifyLevel) {
  localStorage.setItem(NOTIFY_KEY, level)
}

const notified = new Set<(chat: string) => void>()
export function onNotified(listener: (chat: string) => void) {
  notified.add(listener)
  return () => void notified.delete(listener)
}
const pressed = (tag: string) => {
  window.focus()
  // Settings' test has no chat to open.
  if (tag) for (const listener of notified) listener(tag)
}
window.yolren?.onNotificationClick?.((tag) => pressed(tag))

/** Shows one (`tag`: the chat it opens). False if it couldn't be shown. */
export function showNotification(title: string, body: string, tag: string) {
  if (window.yolren?.notify) {
    window.yolren.notify({ title, body, tag })
    return true
  }
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false
  const shown = new Notification(title, { body, tag })
  shown.onclick = () => pressed(tag)
  return true
}

/** For Settings' Send a test: asks a plain browser for permission first. */
export async function testNotification() {
  if (
    !window.yolren &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'default'
  )
    await Notification.requestPermission()
  return showNotification(
    PRODUCT_NAME,
    'Notifications are on. A chat that needs you shows here.',
    '',
  )
}

function notify(was: ChatSummary[], now: ChatSummary[]) {
  if (!state.known || document.hasFocus()) return
  const level = notifyLevel()
  if (level === 'off') return
  for (const chat of now) {
    // A side chat or the editor's agent is watched where it was asked.
    if (chat.kind) continue
    const before = was.find((one) => one.id === chat.id)
    if (before?.state !== 'running' || chat.state === 'running') continue
    if (level === 'needs-you' && chat.state !== 'waiting') continue
    const body =
      chat.state === 'waiting'
        ? 'Needs you'
        : chat.state === 'failed'
          ? 'Stopped on an error'
          : 'Finished'
    showNotification(chat.title || 'New chat', body, chat.id)
  }
}

function hear(message: HostMessage) {
  if (message.type === 'chat.list') {
    notify(state.chats, message.chats)
    const theirs = new Set(message.chats.map((chat) => chat.id))
    for (const id of pending) if (theirs.has(id)) pending.delete(id)
    const mine = state.chats.filter((chat) => pending.has(chat.id))
    set({ known: true, chats: mine.length ? [...mine, ...message.chats] : message.chats })
    seen()
  } else if (message.type === 'chat.history') {
    // The host didn't make it after all (its folder is gone, say).
    if (message.missing && pending.delete(message.chat))
      set({ chats: state.chats.filter((chat) => chat.id !== message.chat) })
    // An edit's stand-in stays at the end of the chat cut back for it; the chat as it was
    // (the host couldn't go back) has no room for it.
    const standIn = standIns.get(message.chat)
    if (standIn && message.items.some((item) => item.id === standIn.replaces))
      standIns.delete(message.chat)
    const keeps = standIns.has(message.chat)
    set({
      open: {
        ...state.open,
        [message.chat]: {
          items: keeps && standIn ? [...message.items, standIn.item] : message.items,
          info: message.missing ? null : message.info,
          loaded: true,
          ...(message.missing ? { missing: true } : {}),
        },
      },
    })
  } else if (message.type === 'chat.commands') {
    set({ commands: { ...state.commands, [message.cwd]: message.commands } })
  } else if (message.type === 'chat.events') {
    let data = state.open[message.chat]
    // The host's copy of an edit's message takes its stand-in's place, simply there.
    const standIn = standIns.get(message.chat)
    const theirs = message.events.find(
      (event) => 'item' in event && event.item.kind === 'user' && !event.item.queued,
    )
    if (standIn && data && theirs && 'item' in theirs) {
      standIns.delete(message.chat)
      stillOnes.add(theirs.item.id)
      data = { ...data, items: data.items.filter((item) => item !== standIn.item) }
    }
    if (data?.loaded) set({ open: { ...state.open, [message.chat]: apply(data, message.events) } })
  }
}

let send: (message: ClientMessage) => void = (message) => host.send(message)

if (host.available || host.engine) {
  host.on(hear)
  host.send({ type: 'chat.watch' })
} else {
  const waiting: ClientMessage[] = []
  send = (message) => waiting.push(message)
  void import('./demo').then(({ startDemo }) => {
    send = startDemo(hear)
    waiting.forEach(send)
  })
}

/** The chat on the card counts as read while the window is the one you're in. */
function seen() {
  const chat = state.chats.find((one) => one.id === state.current)
  if (chat?.unread && document.hasFocus()) send({ type: 'chat.read', chat: chat.id, unread: false })
}
window.addEventListener('focus', seen)

/** The chats the sidebar, the tabs and search show (not side chats or the editor's). */
export const useChats = () => useSyncExternalStore(subscribe, () => state.main)
/** The side chats, newest first. */
export const useSideChats = () => useSyncExternalStore(subscribe, () => state.side)
export const useChatsKnown = () => useSyncExternalStore(subscribe, () => state.known)
export const useCurrentChat = () => useSyncExternalStore(subscribe, () => state.current)

/**
 * Search's messages (⌘K): your messages and the agents' replies in every chat that have
 * all the words, as the host finds them (it reads chats that aren't open from disk). In a
 * plain browser, the chats opened here.
 */
export async function searchMessages(query: string): Promise<ChatHit[]> {
  if (!host.available && !host.engine) {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
    return Object.entries(state.open).flatMap(([chat, data]) =>
      data.items.flatMap((item): ChatHit[] => {
        const text =
          item.kind === 'user'
            ? item.parts.map((part) => ('text' in part ? part.text : '')).join(' ')
            : item.kind === 'text'
              ? item.text
              : ''
        const lower = text.toLowerCase()
        if (!text || !terms.every((term) => lower.includes(term))) return []
        return [{ chat, item: item.id, who: item.kind === 'user' ? 'you' : 'agent', text }]
      }),
    )
  }
  const { hits } = await request((id) => ({ type: 'chat.search', id, query }), 'chat.found')
  return hits
}

/** A chat to open with its find bar on these words, at this message (search's messages). */
export type FindAsk = { chat: string; query: string; item: string; run: number }
let findAsk: FindAsk | null = null
let findRuns = 0
const findListeners = new Set<() => void>()
export function askFind(chat: string, query: string, item: string) {
  findAsk = { chat, query, item, run: ++findRuns }
  for (const listener of findListeners) listener()
}
/** The chat's find bar has it. */
export function doneFind(run: number) {
  if (findAsk?.run !== run) return
  findAsk = null
  for (const listener of findListeners) listener()
}
export const useFindAsk = (chat: string) =>
  useSyncExternalStore(
    (listener) => {
      findListeners.add(listener)
      return () => findListeners.delete(listener)
    },
    () => (findAsk?.chat === chat ? findAsk : null),
  )
export const useChat = (id: string | null) =>
  useSyncExternalStore(subscribe, () => (id ? (state.open[id] ?? BLANK) : BLANK))
export const useSummary = (id: string | null) =>
  useSyncExternalStore(subscribe, () => state.chats.find((chat) => chat.id === id) ?? null)

const NO_COMMANDS: ChatCommand[] = []
/** The slash commands for a folder, as last read (askCommands reads them). */
export const useCommands = (cwd: string | null) =>
  useSyncExternalStore(subscribe, () =>
    cwd === null ? NO_COMMANDS : (state.commands[cwd] ?? NO_COMMANDS),
  )
const askedAt = new Map<string, number>()
/** Asks the host for a folder's slash commands, at most once a minute. */
export function askCommands(cwd: string) {
  if (Date.now() - (askedAt.get(cwd) ?? -Infinity) < 60_000) return
  askedAt.set(cwd, Date.now())
  send({ type: 'chat.commands', cwd })
}

/** Whether an id is one of the host's chats (not an example in the sidebar). */
export const isChat = (id: string) => state.chats.some((chat) => chat.id === id)

/** Asks the host for a chat's items, the first time it's shown. */
export function openChat(id: string) {
  if (state.open[id]) return
  set({ open: { ...state.open, [id]: BLANK } })
  send({ type: 'chat.open', chat: id })
}

/** The chat on the card (none: another page is). */
export function setCurrentChat(id: string | null) {
  if (state.current === id) return
  set({ current: id })
  if (id) openChat(id)
  seen()
}

/**
 * Sends a message: to `chat`, or (none) to a new chat in `cwd` (empty: a chat with no
 * folder), whose id comes back so it can be shown at once. With `edit` (an earlier message
 * of yours in that chat) it takes that message's place: the chat goes back to before it.
 */
export function sendMessage(
  chat: string | null,
  parts: ChatPart[],
  setup: ChatSetup,
  cwd?: string,
  edit?: string,
  /** A new chat's kind: a side chat, or the editor's agent. */
  kind?: ChatKind,
  /** Where a new chat works: its folder, or a private checkout of it (features/git). */
  where?: ChatWhere,
  /** Sent while a turn runs: to the agent now (TasteCode's, chat/Queued.tsx). */
  steer?: boolean,
  /** A new chat that carries on this earlier one (its conversation goes along). */
  from?: string,
  /** The account a new chat runs as (TasteCode's, chat/accountRoom.ts). */
  account?: string,
): string {
  const id = chat ?? crypto.randomUUID()
  const quiet = kind ?? state.chats.find((one) => one.id === chat)?.kind
  if (!quiet && parts.every((part) => 'text' in part))
    lastSent = parts.map((part) => ('text' in part ? part.text : '')).join('')
  if (chat && edit) {
    // Shown at once as it was before that message, with the new words in its place (a
    // stand-in, until the host's copy comes); the host then sends the chat whole.
    const data = state.open[chat]
    const at = data?.items.findIndex((item) => item.id === edit) ?? -1
    if (data && at >= 0) {
      const item: Said = {
        id: `edit:${edit}`,
        kind: 'user',
        at: Date.now(),
        parts: parts.flatMap((part) => ('text' in part ? [{ text: part.text }] : [])),
      }
      standIns.set(chat, { item, replaces: edit })
      stillOnes.add(item.id)
      set({
        open: { ...state.open, [chat]: { ...data, items: [...data.items.slice(0, at), item] } },
      })
    }
  }
  if (!chat) {
    // Listed at once, where the host will have it in a moment.
    pending.add(id)
    const now = Date.now()
    const words = parts.map((part) => ('text' in part ? part.text : '')).join(' ')
    const title = words.replace(/\s+/g, ' ').trim().slice(0, 64) || 'New chat'
    set({
      chats: [
        {
          id,
          title,
          cwd: cwd ?? '',
          agent: setup.agent,
          created: now,
          updated: now,
          state: 'running',
          unread: false,
          ...(kind ? { kind } : {}),
        },
        ...state.chats,
      ],
    })
  }
  send({
    type: 'chat.send',
    chat: id,
    parts,
    setup,
    ...(cwd === undefined ? {} : { cwd }),
    ...(chat && edit ? { edit } : {}),
    ...(!chat && kind ? { kind } : {}),
    ...(!chat && where ? { where } : {}),
    ...(chat && steer ? { steer: true } : {}),
    ...(!chat && from ? { from } : {}),
    ...(!chat && account ? { account } : {}),
  })
  if (!state.open[id]?.loaded) {
    set({ open: { ...state.open, [id]: BLANK } })
    send({ type: 'chat.open', chat: id })
  }
  return id
}

type Said = Extract<ChatItem, { kind: 'user' }>

/** A message of yours as text: its words, each attachment by its label. */
export function wordsOf(item: Said) {
  let images = 0
  return item.parts
    .map((part) =>
      'text' in part ? part.text : 'image' in part ? `[Image ${++images}]` : `[File: ${part.file}]`,
    )
    .join('')
}

/**
 * Whether the chat can go back to just before the item at `at` (a message of yours), to
 * send it in other words or fork from there: at the chat's start, or right after a turn
 * the agent can go back to (one that ended well, and says where: its `point`). Not a
 * message sent while a turn was under way. The host decides the same way (its
 * `pointBefore`).
 */
export function rewindable(items: ChatItem[], at: number) {
  for (let i = at - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'notice' || item.kind === 'wrap') continue
    return item.kind === 'turn' && item.state === 'done' && Boolean(item.point)
  }
  return true
}

/** The last message sent from this window, for a new chat's ↑. */
let lastSent = ''

/** Your last message, as text only (attachments aren't brought back): in `chat`, else the
    last one sent from this window. ↑ in an empty box puts it back. */
export function lastSaid(chat: string | null) {
  if (!chat) return lastSent
  const items = state.open[chat]?.items ?? []
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'user') return item.parts.every((part) => 'text' in part) ? wordsOf(item) : ''
  }
  return ''
}

/** What a chat's box starts with, once: a fork from a message of yours opens with that
    message in the box, to send it in other words. */
const drafts = new Map<string, string>()
export function takeDraft(chat: string) {
  const draft = drafts.get(chat)
  drafts.delete(chat)
  return draft
}

/**
 * Forks a chat: a new one that starts as a copy of it up to just `before` a message of
 * yours (which goes into the new chat's box), or just `after` a turn's end. Its id comes
 * back, and it's listed at once.
 */
export function forkChat(chat: string, at: { before: string } | { after: string }) {
  const from = state.chats.find((one) => one.id === chat)
  if (!from) return null
  // Its agent can't be forked where it runs: there's no copy to make.
  if (state.open[chat]?.info?.can?.fork === false) return null
  const id = crypto.randomUUID()
  pending.add(id)
  const now = Date.now()
  if ('before' in at) {
    const said = state.open[chat]?.items.find((item) => item.id === at.before)
    const words =
      said?.kind === 'user' ? said.parts.map((part) => ('text' in part ? part.text : '')) : []
    if (words.join('').trim()) drafts.set(id, words.join('').trim())
  }
  set({
    chats: [
      {
        ...from,
        id,
        title: from.title.startsWith('Fork: ') ? from.title : `Fork: ${from.title}`,
        created: now,
        updated: now,
        state: 'idle',
        unread: false,
      },
      ...state.chats,
    ],
  })
  send({ type: 'chat.fork', chat, to: id, ...at })
  return id
}

/** Asks for more of a long chat's earlier turns (`ChatInfo.older`), or with `all` every one. */
export const olderChat = (chat: string, all = false) =>
  send({ type: 'chat.older', chat, ...(all ? { all } : {}) })

/** How long `wholeChat` waits for a long chat's earlier turns before it gives what came. */
const WHOLE_WAIT_MS = 15_000

/**
 * A chat that's open here, with all of its earlier turns: a long one asks the host for the
 * rest first (`chat.older` with `all`). Null for a chat that isn't open here or hasn't loaded;
 * after WHOLE_WAIT_MS, what has come so far. For Copy as Markdown (chat/copy-markdown.ts).
 */
export function wholeChat(id: string): Promise<ChatData | null> {
  const data = state.open[id]
  if (!data?.loaded) return Promise.resolve(null)
  if (!data.info?.older) return Promise.resolve(data)
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      stop()
      resolve(state.open[id] ?? null)
    }
    const timer = setTimeout(done, WHOLE_WAIT_MS)
    const stop = subscribe(() => {
      if (!state.open[id]?.info?.older) done()
    })
    olderChat(id, true)
  })
}

export const stopChat = (chat: string) => send({ type: 'chat.stop', chat })
export const answerAsk = (
  chat: string,
  item: string,
  allow: boolean,
  more: { always?: boolean; answers?: Record<string, string> } = {},
) => send({ type: 'chat.answer', chat, item, allow, ...more })
export const setChatSetup = (chat: string, setup: Partial<ChatSetup>) =>
  send({ type: 'chat.setup', chat, setup })
export const dismissWrap = (chat: string, item: string) =>
  send({ type: 'chat.dismiss', chat, item })
/** Shown at once; the host says the same a moment later. */
const change = (id: string, to: Partial<ChatSummary>) =>
  set({ chats: state.chats.map((one) => (one.id === id ? { ...one, ...to } : one)) })
export function renameChat(chat: string, title: string) {
  change(chat, { title })
  send({ type: 'chat.rename', chat, title })
}
export function markChat(chat: string, unread: boolean) {
  change(chat, { unread })
  send({ type: 'chat.read', chat, unread })
}
export function deleteChat(chat: string) {
  const { [chat]: _gone, ...open } = state.open
  set({ chats: state.chats.filter((one) => one.id !== chat), open })
  send({ type: 'chat.delete', chat })
}

/** Opens a link from a chat in your browser (https only). */
export function openLink(url: string) {
  if (!/^https:\/\//i.test(url)) return
  if (host.available) send({ type: 'link.open', url })
  else window.open(url, '_blank', 'noopener,noreferrer')
}

/* ---------- Words shared by the chat's views ---------- */

/** What Commit and Create PR ask of the agent (the files card's, and Info's). */
export const COMMIT = 'Commit these changes with a clear message. Don’t push.'
export const PULL_REQUEST =
  'Open a pull request for this work: commit what isn’t committed yet (on a new branch if this is the default branch), push it, and open the pull request with gh. Give me its URL.'

/** How long something took: "8s", "1m 12s", "1h 4m". */
export function took(ms: number) {
  const seconds = Math.max(1, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** A count for people: 812, 23.4k, 1.2M. */
export function count(n: number) {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

/** A chat's folder by name; one with no folder says so. */
export const folderOf = (path: string) =>
  path ? (path.split(/[\\/]/).filter(Boolean).pop() ?? path) : 'No folder'
