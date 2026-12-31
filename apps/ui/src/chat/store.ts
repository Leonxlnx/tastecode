import { savePreference } from '../engine/preferences'
import { useEffect, useSyncExternalStore } from 'react'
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
import { draftGoes, settleDraft, settleDrafts } from '../features/drafts/kept'
import { notifySound, playSound } from '../features/notify/sound'
import { isMuted, setMuted } from '../features/sidebar/muted'
import { clearNote } from '../features/sidechat/left'
import { isTalk } from '../features/subagents/talk'
import { fileMark, titleWithout } from '../engine/chat/voice-messages'
import { NOT_READ } from '../engine/chat/words'
import { cleanName } from '../names'
import { host, request } from '../host'
import { PRODUCT_NAME } from '../product'
import { isMainWindow } from '../windowKind'
import { finishedWords, helpersAsking, lostWords } from './background-words'
import { armedNow, CONTINUE, disarmResume } from './resume'
import { withTier } from './setupTier'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

type ChatData = {
  items: ChatItem[]
  info: ChatInfo | null
  loaded: boolean
  missing?: boolean
  /** Its log couldn't be read, and why: `items` says so too, and `openChat` asks again. */
  failed?: string
}

type State = {
  known: boolean
  chats: ChatSummary[]
  main: ChatSummary[]
  side: ChatSummary[]
  open: Record<string, ChatData>
  current: string | null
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

/** Nothing of a chat is here: no row at all, or only the one that says it couldn't be read. */
export const isBlank = (data: ChatData) => data.items.every((item) => item.id === NOT_READ)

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

const pending = new Set<string>()

const standIns = new Map<string, { item: Said; replaces: string }>()
const stillOnes = new Set<string>()
export const arrivesQuietly = (id: string) => stillOnes.has(id)

export type NotifyLevel = 'all' | 'needs-you' | 'off'
const NOTIFY_KEY = 'yolren.notify'
export function notifyLevel(): NotifyLevel {
  const saved = localStorage.getItem(NOTIFY_KEY)
  return saved === 'needs-you' || saved === 'off' ? saved : 'all'
}
const notifyListeners = new Set<() => void>()
export const useNotifyLevel = () =>
  useSyncExternalStore((listener) => {
    notifyListeners.add(listener)
    return () => void notifyListeners.delete(listener)
  }, notifyLevel)
export function setNotifyLevel(level: NotifyLevel) {
  localStorage.setItem(NOTIFY_KEY, level)
  savePreference({ notify: level })
  for (const listener of notifyListeners) listener()
}

const FORMAT_KEY = 'yolren.chat.bullets'
let formatting = localStorage.getItem(FORMAT_KEY) !== 'off'
const formatListeners = new Set<() => void>()
export const useBullets = () =>
  useSyncExternalStore(
    (listener) => {
      formatListeners.add(listener)
      return () => void formatListeners.delete(listener)
    },
    () => formatting,
  )
export function setBullets(on: boolean) {
  formatting = on
  localStorage.setItem(FORMAT_KEY, on ? 'on' : 'off')
  savePreference({ bullets: on })
  for (const listener of formatListeners) listener()
}
addEventListener('storage', (e) => {
  if (e.key === NOTIFY_KEY) for (const listener of notifyListeners) listener()
  if (e.key === WHILE_KEY) for (const listener of whileListeners) listener()
  if (e.key !== FORMAT_KEY) return
  formatting = e.newValue !== 'off'
  for (const listener of formatListeners) listener()
})

export type WhileWorking = 'queue' | 'now'
const WHILE_KEY = 'yolren.chat.whileWorking'
export const whileWorking = (): WhileWorking =>
  localStorage.getItem(WHILE_KEY) === 'now' ? 'now' : 'queue'
const whileListeners = new Set<() => void>()
export const useWhileWorking = () =>
  useSyncExternalStore((listener) => {
    whileListeners.add(listener)
    return () => void whileListeners.delete(listener)
  }, whileWorking)
export function setWhileWorking(how: WhileWorking) {
  localStorage.setItem(WHILE_KEY, how)
  savePreference({ whileWorking: how })
  for (const listener of whileListeners) listener()
}

const notified = new Set<(chat: string) => void>()
export function onNotified(listener: (chat: string) => void) {
  notified.add(listener)
  return () => void notified.delete(listener)
}
const pressed = (tag: string) => {
  window.focus()
  if (tag) for (const listener of notified) listener(tag)
}
window.yolren?.onNotificationClick?.((tag) => pressed(tag))
window.yolren?.onNotificationSound?.(playSound)

export function showNotification(title: string, body: string, tag: string) {
  const silent = notifySound() ? {} : { silent: true }
  if (window.yolren?.notify) {
    window.yolren.notify({ title, body, tag, ...silent })
    return true
  }
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false
  const shown = new Notification(title, { body, tag, ...silent })
  shown.onclick = () => pressed(tag)
  return true
}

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

/** An agent whose helpers end begins a turn of its own within moments, and that one's end is the
    news: "Finished" waits this long for it. */
export const HELPERS_SETTLE_MS = 5_000
/** Chats whose turn ended while helpers went on. "Finished" is owed once those are done, with the
    end of the turn the agent then begins or, when it begins none, of the timer that runs from
    there. */
const finishOwed = new Map<string, ReturnType<typeof setTimeout> | undefined>()

const helping = (chat: ChatSummary) => (chat.background?.agents ?? 0) > 0

/** `asks`: it is told because it waits for you, itself or through a helper of its agent. */
function tellOf(chat: ChatSummary, asks = chat.state === 'waiting') {
  if (document.hasFocus() || isMuted(chat.id)) return
  const level = notifyLevel()
  if (level === 'off' || (level === 'needs-you' && !asks)) return
  // What it asks, and what it answered; the bare words where the chat says neither.
  const asked = chat.waiting?.at(-1)?.text
  const body = asks
    ? asked
      ? `Needs you: ${asked}`
      : 'Needs you'
    : chat.state === 'failed'
      ? 'Stopped on an error'
      : chat.lost
        ? lostWords(chat.lost.count)
        : finishedWords(chat.background, chat.ended?.said)
  showNotification(chat.title || 'New chat', body, chat.id)
}

function notify(was: ChatSummary[], now: ChatSummary[]) {
  // The popped-out side chat holds the same list: the main window says it, once, and knows
  // whether you are looking at it.
  if (!isMainWindow()) return
  if (!state.known) return
  const held = new Map(was.map((chat) => [chat.id, chat]))
  for (const chat of now) {
    if (chat.kind) continue
    const owed = finishOwed.has(chat.id)
    if (owed && (chat.state !== 'idle' || helping(chat))) {
      clearTimeout(finishOwed.get(chat.id))
      finishOwed.set(chat.id, undefined)
    }
    const old = held.get(chat.id)
    const before = old?.state
    if (old && helpersAsking(chat) > helpersAsking(old)) {
      // A helper asks, in a turn of the chat or after it: the chat's own state stays as it is.
      tellOf(chat, true)
    } else if (before === 'running' && chat.state !== 'running') {
      if (chat.state === 'idle' && helping(chat)) finishOwed.set(chat.id, undefined)
      else {
        if (chat.state !== 'waiting') finishOwed.delete(chat.id)
        // A turn the agent began by itself that changed nothing is no news, unless the end of
        // the one before it was not told yet.
        if (chat.state !== 'idle' || !chat.ended?.minor || chat.lost || owed) tellOf(chat)
      }
    } else if (before === 'idle' && chat.state === 'waiting') {
      // A helper that goes on after the turn asks for something.
      tellOf(chat)
    } else if (owed && chat.state === 'idle' && !finishOwed.get(chat.id) && !helping(chat))
      finishOwed.set(
        chat.id,
        setTimeout(() => {
          finishOwed.delete(chat.id)
          const at = state.chats.find((one) => one.id === chat.id)
          if (at) tellOf(at)
        }, HELPERS_SETTLE_MS),
      )
  }
}

/** Whether two values read from the list are the same (plain data: objects, arrays, primitives). */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ak = Object.keys(a)
  const bk = Object.keys(b)
  if (ak.length !== bk.length) return false
  for (const key of ak)
    if (!same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
      return false
  return true
}

/**
 * The list as it comes, with every chat that did not change kept as the object the window
 * already holds (and the whole list kept when nothing changed). The engine builds the list
 * afresh for each change of any one chat; without this, each of those redraws every row and
 * makes the sidebar measure and copy all its rows (beforeChatsChange) for nothing.
 */
function keepSame(was: ChatSummary[], next: ChatSummary[]): ChatSummary[] {
  if (!was.length) return next
  const held = new Map(was.map((chat) => [chat.id, chat]))
  let changed = was.length !== next.length
  const kept = next.map((chat, i) => {
    const old = held.get(chat.id)
    const keep = old !== undefined && same(old, chat)
    if (!keep || was[i] !== old) changed = true
    return keep ? old : chat
  })
  return changed ? kept : was
}

/** Chats deleted here whose Undo is up or whose deletion is on its way (features/sidebar/deleting.ts):
    in no list of the window until it is known what became of them. */
let leaving: ReadonlySet<string> = new Set()
/** The chats as they were told last, those included. */
let told: ChatSummary[] = []
const staying = () => (leaving.size ? told.filter((chat) => !leaving.has(chat.id)) : told)

/** Which chats are leaving from now on; one that no longer is comes back as it was told last. */
export function setLeaving(chats: ReadonlySet<string>) {
  leaving = chats
  if (!state.known) return
  const mine = state.chats.filter((chat) => pending.has(chat.id) && !leaving.has(chat.id))
  const here = keepSame(state.chats, [...mine, ...staying()])
  if (here !== state.chats) set({ chats: here })
}

/** A chat as it was told last, also one that is leaving. */
export const toldChat = (id: string) => told.find((chat) => chat.id === id)

type Told = Extract<HostMessage, { type: 'chat.list' | 'chat.deleted' }>
const tellings = new Set<(message: Told) => void>()
/** Hears each list of the chats and what came of each deletion, once the store has them. */
export function onChatsTold(listener: (message: Told) => void) {
  tellings.add(listener)
  return () => void tellings.delete(listener)
}

function hear(message: HostMessage) {
  take(message)
  if (message.type === 'chat.list' || message.type === 'chat.deleted')
    for (const listener of tellings) listener(message)
}

function take(message: HostMessage) {
  if (message.type === 'chat.list') {
    told = message.chats
    const here = staying()
    notify(state.chats, here)
    const theirs = new Set(told.map((chat) => chat.id))
    if (!state.known) settleDrafts(theirs)
    for (const id of pending) if (theirs.has(id)) pending.delete(id)
    const mine = state.chats.filter((chat) => pending.has(chat.id))
    const chats = keepSame(state.chats, mine.length ? [...mine, ...here] : here)
    if (state.known && chats === state.chats) return seen()
    set({ known: true, chats })
    seen()
  } else if (message.type === 'chat.history') {
    if (closed.has(message.chat) && !message.missing) return
    if (message.missing && pending.delete(message.chat))
      set({ chats: state.chats.filter((chat) => chat.id !== message.chat) })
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
          ...(message.failed === undefined ? {} : { failed: message.failed }),
        },
      },
    })
    cameAhead(message.chat)
  } else if (message.type === 'chat.deleted') {
    settleDraft(message.chat, message.gone)
  } else if (message.type === 'chat.commands') {
    const key = commandKey(
      message.cwd,
      message.agent ?? '',
      message.account ?? '',
      message.chat ?? '',
    )
    set({ commands: { ...state.commands, [key]: message.commands } })
  } else if (message.type === 'chat.events') {
    let data = state.open[message.chat]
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

/**
 * Tells the host the current chat is read. Opening a chat counts as reading it, with or
 * without the window's focus (as 0.5.1 did); otherwise (the list changed, a turn ended in
 * the open chat) only a window with the focus has seen it, and the focus coming back reads it.
 * A chat opened before the list knows it (the one put back as the window starts) counts as
 * opened when the list first brings it.
 */
let opening: string | null = null
function seen() {
  const chat = state.chats.find((one) => one.id === state.current)
  if (!chat) return
  const opened = opening === chat.id
  opening = null
  if (chat.unread && (opened || document.hasFocus()))
    send({ type: 'chat.read', chat: chat.id, unread: false })
}
window.addEventListener('focus', seen)

export const useChats = () => useSyncExternalStore(subscribe, () => state.main)
export const useSideChats = () => useSyncExternalStore(subscribe, () => state.side)
export const useChatsKnown = () => useSyncExternalStore(subscribe, () => state.known)
export const useCurrentChat = () => useSyncExternalStore(subscribe, () => state.current)
export const currentChat = () => state.current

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

type FindAsk = { chat: string; query: string; item: string; turn?: string; run: number }
let findAsk: FindAsk | null = null
let findRuns = 0
const findListeners = new Set<() => void>()
/** Opens Find in a chat at a hit: its message, or its turn where only that is known. */
export function askFind(chat: string, query: string, item: string, turn?: string) {
  findAsk = { chat, query, item, ...(turn ? { turn } : {}), run: ++findRuns }
  for (const listener of findListeners) listener()
}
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

/*
 * An open chat is held twice (its rows here, its whole log in the engine) and read again after
 * every reconnect. So only the chats some view reads are kept for as long as they are, and the
 * last OUT_OF_SIGHT others, which come back at once; an older one is let go when nothing is
 * under way in it, and is read again when it is opened. Helpers' conversations are held here the
 * same way, but no list has them and the engine sends them only while they are looked at: they
 * have a count of their own, so they take no chat's place.
 */
const OUT_OF_SIGHT = 10
/** How many views read a chat. */
const readers = new Map<string, number>()
/** Open chats no view reads any more, the longest out of sight first. */
const outOfSight = new Set<string>()
/** Let go of: what the engine still says about one is not for this window. */
const closed = new Set<string>()
/** Left because the server kept stopping with it in front, or not read when it was read ahead:
    the pointer reads it no more, only opening it does. */
const crashing = new Set<string>()

/** Whether a chat can be read again as it is: at rest, with nothing of it only here. */
function settled(id: string): boolean {
  const data = state.open[id]
  const summary = state.chats.find((chat) => chat.id === id)
  return Boolean(
    data?.loaded &&
    summary &&
    summary.state !== 'running' &&
    summary.state !== 'waiting' &&
    id !== state.current &&
    !pending.has(id) &&
    !standIns.has(id) &&
    !armedNow()[id] &&
    !data.items.some((item) => item.kind === 'user' && item.queued),
  )
}

function letGo() {
  for (const id of outOfSight) if (!state.open[id]) outOfSight.delete(id)
  if (!host.engine || outOfSight.size <= OUT_OF_SIGHT) return
  const listed = new Set(state.chats.map((chat) => chat.id))
  const chats = [...outOfSight].filter((id) => listed.has(id))
  const gone: string[] = []
  for (const id of chats) {
    if (chats.length - gone.length <= OUT_OF_SIGHT) break
    if (settled(id)) gone.push(id)
  }
  const talks = [...outOfSight].filter(isTalk).slice(0, -OUT_OF_SIGHT)
  drop(gone, talks)
}

/** Lets go of chats, and of helpers' conversations, which the engine drops by itself. */
function drop(gone: string[], talks: string[] = []) {
  if (gone.length === 0 && talks.length === 0) return
  const open = { ...state.open }
  for (const id of [...gone, ...talks]) {
    outOfSight.delete(id)
    ahead.delete(id)
    // Opened again, a chat counts as shown until the engine is told otherwise.
    away.delete(id)
    delete open[id]
  }
  for (const id of gone) {
    closed.add(id)
    send({ type: 'chat.close', chat: id })
  }
  set({ open })
}

/** Reading this chat may be what stops the server (NewDesign, `cameAhead`): it is let go of
    whatever is under way in it, and read again only when it is opened again. */
export function leaveCrashedChat(id: string) {
  outOfSight.delete(id)
  ahead.delete(id)
  away.delete(id)
  closed.add(id)
  crashing.add(id)
  const { [id]: _left, ...open } = state.open
  set({ open })
  send({ type: 'chat.close', chat: id, crashed: true })
}

/** The server kept stopping: so are the chats that were read ahead, which nobody asked for. */
export function leaveChatsAhead() {
  for (const id of ahead) leaveCrashedChat(id)
}

/** Counts a view of a chat until the answer is called. */
function reads(id: string): () => void {
  readers.set(id, (readers.get(id) ?? 0) + 1)
  outOfSight.delete(id)
  ahead.delete(id)
  return () => {
    const left = (readers.get(id) ?? 1) - 1
    if (left > 0) return void readers.set(id, left)
    readers.delete(id)
    subscribers.delete(id)
    if (!state.open[id]) return
    outOfSight.add(id)
    // Not inside React's commit: the view that takes this one's place may read it too.
    queueMicrotask(letGo)
  }
}

const subscribers = new Map<string, (listener: () => void) => () => void>()
/** `subscribe` for a view that reads one chat (one function per chat, as React asks). */
function subscribeTo(id: string | null) {
  if (!id) return subscribe
  let made = subscribers.get(id)
  if (!made) {
    made = (listener) => {
      const stop = subscribe(listener)
      const done = reads(id)
      return () => {
        stop()
        done()
      }
    }
    subscribers.set(id, made)
  }
  return made
}

/** How many places on screen show each chat, and the chats the engine was told nothing shows. */
const places = new Map<string, number>()
const away = new Set<string>()
function show(chat: string) {
  places.set(chat, (places.get(chat) ?? 0) + 1)
  if (away.delete(chat)) send({ type: 'chat.shown', chat, shown: true })
  return () => {
    const left = (places.get(chat) ?? 1) - 1
    if (left > 0) return void places.set(chat, left)
    places.delete(chat)
    away.add(chat)
    send({ type: 'chat.shown', chat, shown: false })
  }
}
/** A chat's rows as this window holds them now. */
export const chatData = (id: string | null): ChatData => (id ? (state.open[id] ?? BLANK) : BLANK)
/** `read`: what of the chat the view takes, the same object until it is to be drawn again
    (heldChat.ts); by default all of it. `shown`: whether the view counts as showing it. */
export function useChat(
  id: string | null,
  read: () => ChatData = () => chatData(id),
  shown = true,
) {
  useEffect(() => (id && shown ? show(id) : undefined), [id, shown])
  return useSyncExternalStore(subscribeTo(id), read)
}
/*
 * Narrow reads of an open chat for components outside the chat view. `useChat` hands back a
 * new object on every streamed batch; these return a value that only changes when the part
 * read does (`info` keeps its identity across item-only batches), so a pane beside a working
 * chat does not re-render per delta.
 */
export const useChatInfo = (id: string | null) =>
  useSyncExternalStore(subscribeTo(id), () => (id ? (state.open[id]?.info ?? null) : null))
/** Whether the chat's agent takes pictures (unknown counts as yes). */
export const useChatTakesImages = (id: string | null) =>
  useSyncExternalStore(
    subscribeTo(id),
    () => (id ? state.open[id]?.info?.can?.images : null) !== false,
  )
/** Whether the chat's history is here and the chat exists. */
export const useChatReady = (id: string | null) =>
  useSyncExternalStore(subscribeTo(id), () => {
    const data = id ? state.open[id] : undefined
    return !!data?.loaded && !data.missing
  })
/** A chat as this window holds it now, outside React (resume.ts looks at armed chats). */
export const chatNow = (id: string) => ({
  summary: state.chats.find((chat) => chat.id === id),
  data: state.open[id],
})
export const useSummary = (id: string | null) =>
  useSyncExternalStore(subscribe, () => state.chats.find((chat) => chat.id === id) ?? null)

const NO_COMMANDS: ChatCommand[] = []
const commandKey = (cwd: string, agent = '', account = '', chat = '') =>
  `${cwd}\u0000${agent}\u0000${account}\u0000${chat}`
export const useCommands = (cwd: string | null, agent = '', account = '', chat = '') =>
  useSyncExternalStore(subscribe, () => {
    if (cwd === null) return NO_COMMANDS
    const exact = state.commands[commandKey(cwd, agent, account, chat)]
    if (exact !== undefined) return exact
    return !host.engine ? (state.commands[commandKey(cwd)] ?? NO_COMMANDS) : NO_COMMANDS
  })
const askedAt = new Map<string, number>()
export function askCommands(cwd: string, agent = '', account = '', chat = '') {
  const key = commandKey(cwd, agent, account, chat)
  if (Date.now() - (askedAt.get(key) ?? -Infinity) < 60_000) return
  askedAt.set(key, Date.now())
  send({
    type: 'chat.commands',
    cwd,
    ...(agent ? { agent } : {}),
    ...(account ? { account } : {}),
    ...(chat ? { chat } : {}),
  })
}

export function openChat(id: string) {
  const held = state.open[id]
  ahead.delete(id)
  crashing.delete(id)
  // Asked for by something that isn't a view (yet): it starts as the newest out of sight.
  if (!readers.has(id)) {
    outOfSight.delete(id)
    outOfSight.add(id)
  }
  if (held && held.failed === undefined) return
  closed.delete(id)
  // One whose log could not be read is asked for again each time it is opened; what is here of
  // it stays until the answer comes.
  const { failed: _failed, ...shown } = held && !isBlank(held) ? held : BLANK
  set({ open: { ...state.open, [id]: shown } })
  send({ type: 'chat.open', chat: id })
}

/*
 * Read ahead: the pointer or the focus rests on a chat's row (features/sidebar/rest.ts), and the
 * chat is read before the click, so the click finds it here. One at a time, and the row rested on
 * last goes next. Those nobody opened take no place among the chats out of sight: the last
 * AHEAD of them are held beside those. A chat at work is left out, whose words would then
 * stream here for nobody.
 */
const AHEAD = 4
/** A read that brought nothing for this long keeps no other waiting. */
const AHEAD_WAIT_MS = 10_000
/** Read ahead and not opened, the oldest first. */
const ahead = new Set<string>()
let readingAhead: { id: string; at: number } | null = null
let nextAhead: string | null = null

export function readAhead(id: string) {
  nextAhead = null
  const summary = state.chats.find((chat) => chat.id === id)
  if (!host.engine || !summary || summary.state === 'running') return
  if (state.open[id] || pending.has(id) || crashing.has(id)) return
  if (readingAhead && Date.now() - readingAhead.at < AHEAD_WAIT_MS) {
    nextAhead = id
    return
  }
  readingAhead = { id, at: Date.now() }
  ahead.add(id)
  closed.delete(id)
  away.add(id)
  set({ open: { ...state.open, [id]: BLANK } })
  send({ type: 'chat.open', chat: id, ahead: true })
}

/** A chat's history came: the next one is read ahead, and the oldest nobody opened go. */
function cameAhead(id: string) {
  // One that could not be read isn't kept, and it's asked for again only when it is opened: the
  // server may have gone down over it, and would each time the pointer rests on its row.
  if (ahead.has(id) && state.open[id]?.failed !== undefined) leaveCrashedChat(id)
  for (const one of ahead) {
    if (!state.open[one]) ahead.delete(one)
    else if (ahead.size > AHEAD && settled(one)) drop([one])
  }
  if (readingAhead?.id !== id) return
  readingAhead = null
  if (nextAhead) readAhead(nextAhead)
}

export function setCurrentChat(id: string | null) {
  if (state.current === id) return
  set({ current: id })
  if (id) openChat(id)
  opening = id
  seen()
}

/** Chats a message was sent to here, whose view hasn't gone to its end for it yet. */
const sentHere = new Set<string>()
/** Whether the chat's newest message was sent from this window just now: its view goes to the
    end once for it, also from further up. Not for one that another window sent. */
export const takeSent = (chat: string) => sentHere.delete(chat)

export function sendMessage(
  chat: string | null,
  parts: ChatPart[],
  setup: ChatSetup,
  cwd?: string,
  edit?: string,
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
  const resolvedSetup = withTier(setup)
  sentHere.add(id)
  if (chat) {
    disarmResume(chat)
    // Deleted in another window a moment ago, and used here since: it stays.
    clearNote(chat)
  }
  const quiet = kind ?? state.chats.find((one) => one.id === chat)?.kind
  if (!quiet && parts.every((part) => 'text' in part))
    lastSent = parts.map((part) => ('text' in part ? part.text : '')).join('')
  if (chat && edit) {
    const data = state.open[chat]
    const at = data?.items.findIndex((item) => item.id === edit) ?? -1
    if (data && at >= 0) {
      const was = data.items[at]!
      // Only one that is all text can be edited: one with something attached goes again as it was.
      const again = was.kind === 'user' && was.parts.some((part) => !('text' in part))
      const item: Said = {
        id: `edit:${edit}`,
        kind: 'user',
        at: Date.now(),
        parts: again
          ? was.parts
          : parts.flatMap((part) => ('text' in part ? [{ text: part.text }] : [])),
      }
      standIns.set(chat, { item, replaces: edit })
      stillOnes.add(item.id)
      set({
        open: { ...state.open, [chat]: { ...data, items: [...data.items.slice(0, at), item] } },
      })
    }
  }
  if (!chat) {
    pending.add(id)
    const now = Date.now()
    const words = parts.map((part) => ('text' in part ? part.text : '')).join(' ')
    const title = words.replace(/\s+/g, ' ').trim().slice(0, 64) || titleWithout(parts)
    set({
      chats: [
        {
          id,
          title,
          cwd: cwd ?? '',
          agent: resolvedSetup.agent,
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
  // Continue means the work that was cut off, not a message that has waited since.
  const [only] = parts
  const ahead = !!chat && parts.length === 1 && !!only && 'text' in only && only.text === CONTINUE
  send({
    type: 'chat.send',
    chat: id,
    parts,
    setup: resolvedSetup,
    ...(cwd === undefined ? {} : { cwd }),
    ...(chat && edit ? { edit } : {}),
    ...(!chat && kind ? { kind } : {}),
    ...(!chat && where ? { where } : {}),
    ...(chat && steer ? { steer: true } : {}),
    ...(ahead ? { ahead: true } : {}),
    ...(!chat && from ? { from } : {}),
    ...(!chat && account ? { account } : {}),
  })
  if (!state.open[id]?.loaded) {
    closed.delete(id)
    set({ open: { ...state.open, [id]: BLANK } })
    send({ type: 'chat.open', chat: id })
  }
  return id
}

type Said = Extract<ChatItem, { kind: 'user' }>

export function wordsOf(item: Said) {
  let images = 0
  return item.parts
    .map((part) =>
      'text' in part ? part.text : 'image' in part ? `[Image ${++images}]` : fileMark(part.file),
    )
    .join('')
}

export function rewindable(items: ChatItem[], at: number) {
  for (let i = at - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'notice' || item.kind === 'wrap') continue
    return item.kind === 'turn' && item.state === 'done' && Boolean(item.point)
  }
  return true
}

let lastSent = ''

export function lastSaid(chat: string | null) {
  if (!chat) return lastSent
  const items = state.open[chat]?.items ?? []
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'user' && item.parts.every((part) => 'text' in part)) return wordsOf(item)
  }
  return ''
}

/** What you wrote in a chat, the newest first: its messages of words alone, one said twice in a
    row once. */
export function allSaid(chat: string | null): string[] {
  if (!chat) return lastSent ? [lastSent] : []
  const said: string[] = []
  for (const item of (state.open[chat]?.items ?? []).toReversed()) {
    if (item.kind !== 'user' || !item.parts.every((part) => 'text' in part)) continue
    const words = wordsOf(item)
    if (words && words !== said.at(-1)) said.push(words)
  }
  return said
}

const drafts = new Map<string, string>()
export function takeDraft(chat: string) {
  const draft = drafts.get(chat)
  drafts.delete(chat)
  return draft
}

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

/** Asks for all of a step's text, whose row has only a part of it (`more`); with `file`, for
    all of what a turn did to one of its files. */
export const wholeStep = (chat: string, item: string, file?: string) =>
  send({ type: 'chat.whole', chat, item, ...(file === undefined ? {} : { file }) })

/** How long `wholeChat` waits for a long chat's earlier turns before it gives what came. */
const WHOLE_WAIT_MS = 15_000

/**
 * A chat that's open here, with all of its earlier turns: a long one asks the host for the
 * rest first (`chat.older` with `all`). Null for a chat that isn't open here or hasn't loaded;
 * after WHOLE_WAIT_MS, what has come so far, marked `partial`. For Copy as Markdown
 * (chat/copy-markdown.ts).
 */
export function wholeChat(id: string): Promise<(ChatData & { partial?: boolean }) | null> {
  const data = state.open[id]
  if (!data?.loaded) return Promise.resolve(null)
  if (!data.info?.older) return Promise.resolve(data)
  return new Promise((resolve) => {
    const release = reads(id)
    const done = () => {
      clearTimeout(timer)
      stop()
      release()
      const now = state.open[id]
      resolve(now ? { ...now, ...(now.info?.older ? { partial: true } : {}) } : null)
    }
    const timer = setTimeout(done, WHOLE_WAIT_MS)
    const stop = subscribe(() => {
      if (!state.open[id]?.info?.older) done()
    })
    olderChat(id, true)
  })
}

// A chat armed to carry on at its reset (resume.ts) is dropped by whatever the person does to it
// instead: a stop, another message, a move, its deletion.
// `keep`: a new chat whose agent still starts goes on, as something else follows in it.
export function stopChat(chat: string, keep = false) {
  disarmResume(chat)
  send({ type: 'chat.stop', chat, ...(keep ? { keep } : {}) })
}
/** Chats told to get ready, and when: an agent nobody writes to for long ends again. */
const prepared = new Map<string, number>()
const PREPARED_MS = 60_000
/** Something is being written in a chat that stands still: its agent can start meanwhile. */
export function prepareChat(chat: string) {
  const now = Date.now()
  if (now - (prepared.get(chat) ?? -Infinity) < PREPARED_MS) return
  prepared.set(chat, now)
  send({ type: 'chat.prepare', chat })
}
export function sendQueuedNow(chat: string, item: string) {
  disarmResume(chat)
  send({ type: 'chat.queued', chat, item })
}
export const answerAsk = (
  chat: string,
  item: string,
  allow: boolean,
  more: { always?: boolean; answers?: Record<string, string> } = {},
) => send({ type: 'chat.answer', chat, item, allow, ...more })
/** Your answer to a waiting ask by its own id (`ChatWaiting.id`), where its chat is not open. */
export const answerWaiting = (chat: string, ask: string, allow: boolean) =>
  send({ type: 'chat.answer', chat, item: '', ask, allow })
export function setChatSetup(chat: string, setup: Partial<ChatSetup>) {
  const armed = armedNow()[chat]
  if (
    armed &&
    ((setup.agent !== undefined && setup.agent !== armed.agent) ||
      (setup.account !== undefined && setup.account !== armed.account))
  )
    disarmResume(chat)
  send({ type: 'chat.setup', chat, setup })
}
export const dismissWrap = (chat: string, item: string) =>
  send({ type: 'chat.dismiss', chat, item })
const change = (id: string, to: Partial<ChatSummary>) =>
  set({ chats: state.chats.map((one) => (one.id === id ? { ...one, ...to } : one)) })
export function renameChat(chat: string, name: string) {
  const title = cleanName(name)
  if (!title) return
  change(chat, { title })
  send({ type: 'chat.rename', chat, title })
}
export function markChat(chat: string, unread: boolean) {
  change(chat, { unread })
  send({ type: 'chat.read', chat, unread })
}
/** The same mark for several, in one step. */
export function markChats(chats: readonly string[], unread: boolean) {
  const them = new Set(chats)
  set({ chats: state.chats.map((one) => (them.has(one.id) ? { ...one, unread } : one)) })
  for (const chat of chats) send({ type: 'chat.read', chat, unread })
}
/** Deletes a chat for good, at once. What a person deletes in the lists goes through
    features/sidebar/deleting.ts, which offers Undo first. `quiet`: that says itself what was
    turned down, for all of them together. */
export function deleteChat(chat: string, quiet = false) {
  disarmResume(chat)
  setMuted(chat, false)
  draftGoes(chat)
  const { [chat]: gone, ...open } = state.open
  const chats = state.chats.filter((one) => one.id !== chat)
  if (gone || chats.length < state.chats.length) set({ chats, open })
  send({ type: 'chat.delete', chat, ...(quiet ? { quiet } : {}) })
}

/** Opens a link from a chat in your browser (https only). */
export function openLink(url: string) {
  if (!/^https:\/\//i.test(url)) return
  if (host.available) send({ type: 'link.open', url })
  else window.open(url, '_blank', 'noopener,noreferrer')
}

/* ---------- Words shared by the chat's views ---------- */

export const COMMIT = 'Commit these changes with a clear message. Don’t push.'
export const PULL_REQUEST =
  'Open a pull request for this work: commit what isn’t committed yet (on a new branch if this is the default branch), push it, and open the pull request with gh. Give me its URL.'

export function took(ms: number) {
  const seconds = Math.max(1, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export function count(n: number) {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

export const folderOf = (path: string) =>
  path ? (path.split(/[\\/]/).filter(Boolean).pop() ?? path) : 'No folder'
