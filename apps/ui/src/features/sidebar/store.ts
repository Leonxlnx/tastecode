/**
 * What the sidebar knows from TasteCode's server beyond the chats: its projects (names,
 * pins, those with no chats too), how soon chats are archived by themselves, how the line
 * to the server is doing, and the last thing it turned down. A small store outside React,
 * read with the hooks below; it asks the engine (`places.watch`, `engine.watch`) once, and
 * only where there is one: a plain browser's demo has none of it, and shows what it always
 * did.
 *
 * Your changes (a pin, archiving, a project's new name) show at once: the server's word on
 * them comes a moment later. A wish is dropped once the list says the same, when the server
 * turns something down (`engine.notice`), or after a few seconds whatever happens.
 */
import { setGoneFolders } from './gone'
import { useSyncExternalStore } from 'react'
import type { ChatSummary, EngineState, HostMessage, Place } from '@yolren/contracts'
import { host } from '../../host'
import { cleanName } from '../../names'

// Holds the window's state: a hot update would start it over empty. A change reloads.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** How long a change of yours is shown before only the server's word counts. */
const WISH_MS = 4000

type Wish = { value: boolean | string | number; until: number }

/** Something the sidebar's line says for a few seconds, numbered so the same words show again. */
export type Notice = {
  text: string
  n: number
  /** It says what you just did, and this takes it back. `byKeys`: asked for with the keyboard in
      the notice itself, whose focus then needs a place to go. */
  undo?: (byKeys: boolean) => void
  /** How long it stays, where that is not as long as any other. */
  stays?: number
  /** It is gone, whatever took it away: what it offered to take back can't be any more. Told also
      after `undo`. */
  left?: () => void
}

type State = {
  /** The server's projects; null until it says (or with no server at all). */
  places: Place[] | null
  /** Days of quiet before a chat is archived by itself; null: never; undefined: not told. */
  archiveAfter: number | null | undefined
  engine: EngineState | null
  /** The last thing the server turned down, or you did and can take back. */
  notice: Notice | null
  /** Changes of yours the server hasn't said back yet: `pin:`, `archive:`, `snooze:` (until
      when, or false) and a chat's id; `place-pin:`, `place-name:` and a project's path. */
  wishes: ReadonlyMap<string, Wish>
}

let state: State = {
  places: null,
  archiveAfter: undefined,
  engine: null,
  notice: null,
  wishes: new Map(),
}
const listeners = new Set<() => void>()
let notices = 0
/** Words that wait for an Undo to be over (`show`). */
let waits: Notice | null = null

function set(change: Partial<State>) {
  const was = state.notice
  state = { ...state, ...change }
  if ('places' in change) setGoneFolders(state.places)
  for (const listener of listeners) listener()
  if (was && was.n !== state.notice?.n) was.left?.()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function wish(key: string, value: Wish['value']) {
  wishAll([key], value)
}

/** The same wish for several, in one step: the lists are drawn once for all of them. */
function wishAll(keys: readonly string[], value: Wish['value']) {
  if (!keys.length) return
  const wishes = new Map(state.wishes)
  const until = Date.now() + WISH_MS
  for (const key of keys) wishes.set(key, { value, until })
  set({ wishes })
  setTimeout(() => {
    const now = Date.now()
    // Not those already said back, or wished again since.
    const over = keys.filter((key) => (state.wishes.get(key)?.until ?? Infinity) <= now)
    if (!over.length) return
    const left = new Map(state.wishes)
    for (const key of over) left.delete(key)
    set({ wishes: left })
  }, WISH_MS + 50)
}

/** Drops the wishes a list now says the same as. */
function granted(said: (key: string) => Wish['value'] | undefined) {
  if (state.wishes.size === 0) return
  let left: Map<string, Wish> | undefined
  for (const [key, one] of state.wishes) {
    const now = said(key)
    if (now === undefined || now !== one.value) continue
    left ??= new Map(state.wishes)
    left.delete(key)
  }
  if (left) set({ wishes: left })
}

/** Set once the pins this window kept before the server kept them have gone to it. */
const PINS_MOVED_KEY = 'yolren.chats.pins-moved'
/** The chat list's own record of what you pinned (chats.ts). */
const CHATS_KEY = 'yolren.chats'
/** Set once the folders opened here before have gone to the server. */
const FOLDERS_MOVED_KEY = 'yolren.projects.moved'
/** The folders you've opened, as places.ts keeps them. */
const OPENED_KEY = 'yolren.projects'

function moved(key: string) {
  try {
    return localStorage.getItem(key) !== null
  } catch {
    return true
  }
}

const pinsMoved = () => moved(PINS_MOVED_KEY)
/** Whether the folders opened here before have gone to the server (moveFolders). */
export const foldersMoved = () => moved(FOLDERS_MOVED_KEY)

/**
 * Once, on the first list of projects: the folders opened here before the server kept them
 * all become its projects, so the sidebar lists them as the chat box's project menu does.
 */
function moveFolders(places: Place[]) {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(OPENED_KEY) ?? '[]')
    const known = new Set(places.map((place) => place.path))
    if (Array.isArray(saved))
      for (const one of saved) {
        const path: unknown = one && typeof one === 'object' ? (one as { id?: unknown }).id : null
        if (typeof path === 'string' && path && !known.has(path)) addPlace(path)
      }
    localStorage.setItem(FOLDERS_MOVED_KEY, '1')
  } catch {
    // Unreadable or not kept: nothing to move.
  }
}

/**
 * Once, on the first list: the chats pinned here before the server kept pins are pinned on
 * the server, in the order they had, so nobody's pins are lost on the way.
 */
function movePins(byId: Map<string, ChatSummary>) {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(CHATS_KEY) ?? 'null')
    const ids =
      saved && typeof saved === 'object' && Array.isArray((saved as { pinned?: unknown }).pinned)
        ? (saved as { pinned: unknown[] }).pinned
        : []
    for (const id of ids) {
      if (typeof id !== 'string' || byId.get(id)?.pinned !== false) continue
      wish(`pin:${id}`, true)
      host.send({ type: 'chat.pin', chat: id, pinned: true })
    }
    localStorage.setItem(PINS_MOVED_KEY, '1')
  } catch {
    // Unreadable or not kept: nothing to move.
  }
}

function hear(message: HostMessage) {
  switch (message.type) {
    case 'places.list': {
      set({ places: message.places })
      if (!moved(FOLDERS_MOVED_KEY)) moveFolders(message.places)
      const byPath = new Map(message.places.map((place) => [place.path, place]))
      granted((key) => {
        if (key.startsWith('place-pin:')) return byPath.get(key.slice(10))?.pinned
        if (key.startsWith('place-name:')) return byPath.get(key.slice(11))?.name
        return undefined
      })
      return
    }
    case 'places.settings':
      return set({ archiveAfter: message.archiveAfter })
    case 'engine.state':
      return set({ engine: message.state })
    case 'engine.notice':
      // Turned down: what the server says counts again.
      set({ wishes: new Map() })
      return show({ text: message.text, n: ++notices })
    case 'chat.list': {
      const byId = new Map(message.chats.map((chat) => [chat.id, chat]))
      if (!pinsMoved()) movePins(byId)
      granted((key) => {
        if (key.startsWith('pin:')) return byId.get(key.slice(4))?.pinned
        if (key.startsWith('archive:')) return byId.get(key.slice(8))?.archived
        if (key.startsWith('snooze:')) {
          const chat = byId.get(key.slice(7))
          return chat && (chat.snoozed ?? false)
        }
        return undefined
      })
      return
    }
  }
}

if (host.engine) {
  host.on(hear)
  host.send({ type: 'places.watch' })
  host.send({ type: 'engine.watch' })
}

/* ---------- Reading ---------- */

export const usePlaces = () => useSyncExternalStore(subscribe, () => state.places)

/** Hears the server's projects outside React: now, and on every new list. */
export function watchPlaces(listener: (places: Place[] | null) => void) {
  let last = state.places
  listener(last)
  const hear = () => {
    if (state.places === last) return
    last = state.places
    listener(last)
  }
  listeners.add(hear)
  return () => listeners.delete(hear)
}
export const useArchiveAfter = () => useSyncExternalStore(subscribe, () => state.archiveAfter)
export const useEngineState = () => useSyncExternalStore(subscribe, () => state.engine)
export const useNotice = () => useSyncExternalStore(subscribe, () => state.notice)
/** Changes of yours still on their way: pass them to `shelved` and `placed`, so a list
    drawn from them changes when they do. */
export const useWishes = () => useSyncExternalStore(subscribe, () => state.wishes)

/** A chat as the list should show it: with a pin, an archiving or a snooze of yours over it. */
export function shelved(chat: ChatSummary, wishes: State['wishes']): ChatSummary {
  if (wishes.size === 0) return chat
  const pin = wishes.get(`pin:${chat.id}`)?.value
  const archived = wishes.get(`archive:${chat.id}`)?.value
  const snoozed = wishes.get(`snooze:${chat.id}`)?.value
  if (typeof pin !== 'boolean' && typeof archived !== 'boolean' && snoozed === undefined)
    return chat
  const { snoozed: until, ...rest } = chat
  const shown = typeof snoozed === 'number' ? snoozed : snoozed === false ? undefined : until
  return {
    ...rest,
    ...(typeof pin === 'boolean' ? { pinned: pin } : {}),
    ...(typeof archived === 'boolean' ? { archived } : {}),
    ...(shown === undefined ? {} : { snoozed: shown }),
  }
}

/** The projects as the list should show them: with a pin or a name of yours over them. */
export function placed(places: Place[] | null, wishes: State['wishes']): Place[] | null {
  if (!places || wishes.size === 0) return places
  return places.map((place) => {
    const pinned = wishes.get(`place-pin:${place.path}`)?.value
    const name = wishes.get(`place-name:${place.path}`)?.value
    if (typeof pinned !== 'boolean' && typeof name !== 'string') return place
    return {
      ...place,
      ...(typeof pinned === 'boolean' ? { pinned } : {}),
      ...(typeof name === 'string' ? { name } : {}),
    }
  })
}

/* ---------- Changing ---------- */

export function pinChats(chats: readonly string[], pinned: boolean) {
  wishAll(
    chats.map((chat) => `pin:${chat}`),
    pinned,
  )
  for (const chat of chats) host.send({ type: 'chat.pin', chat, pinned })
}
export const pinChat = (chat: string, pinned: boolean) => pinChats([chat], pinned)

/** `undo`: what you just did is taken back, and the chats have the places in the list they had. */
export function archiveChats(chats: readonly string[], archived: boolean, undo = false) {
  wishAll(
    chats.map((chat) => `archive:${chat}`),
    archived,
  )
  for (const chat of chats)
    host.send({ type: 'chat.archive', chat, archived, ...(undo ? { undo } : {}) })
}
export const archiveChat = (chat: string, archived: boolean, undo = false) =>
  archiveChats([chat], archived, undo)

/** Puts chats away until a time; null: brings them back now. `undo`: as for `archiveChats`. */
export function snoozeChats(chats: readonly string[], until: number | null, undo = false) {
  wishAll(
    chats.map((chat) => `snooze:${chat}`),
    until ?? false,
  )
  for (const chat of chats)
    host.send({ type: 'chat.snooze', chat, until, ...(undo ? { undo } : {}) })
}
export const snoozeChat = (chat: string, until: number | null, undo = false) =>
  snoozeChats([chat], until, undo)

/** A folder opened here (Open folder, New project, a clone) joins the server's projects. */
export function addPlace(path: string) {
  // A folder by its whole path only (a plain browser's examples go by a name).
  if (host.engine && /^(?:[a-zA-Z]:[\\/]|[\\/])/.test(path)) host.send({ type: 'places.add', path })
}

export function renamePlace(path: string, name: string) {
  const next = cleanName(name)
  if (!next) return
  wish(`place-name:${path}`, next)
  host.send({ type: 'places.rename', path, name: next })
}

export function pinPlace(path: string, pinned: boolean) {
  wish(`place-pin:${path}`, pinned)
  host.send({ type: 'places.pin', path, pinned })
}

export function removePlace(path: string) {
  // Gone at once: the engine takes it (and its chats) off the lists it tells.
  if (state.places) set({ places: state.places.filter((place) => place.path !== path) })
  host.send({ type: 'places.remove', path })
}

export function setArchiveAfter(days: number | null) {
  set({ archiveAfter: days })
  host.send({ type: 'places.archiveAfter', days })
}

/** Says something of the window's own on the sidebar's line, for a few seconds; with `undo`,
    something you did that can be taken back while it stays. */
export function sayNotice(
  text: string,
  undo?: Notice['undo'],
  more: Pick<Notice, 'stays' | 'left'> = {},
) {
  show({ text, n: ++notices, ...(undo ? { undo } : {}), ...more })
}

/** Something that can only be taken back while its notice is up (`left`) keeps its place: words
    that offer nothing themselves come after it. */
function show(notice: Notice) {
  if (state.notice?.left && !notice.undo) waits = notice
  else set({ notice })
}

/** The notice has been shown: it goes. */
export function doneNotice(n: number) {
  if (state.notice?.n !== n) return
  const next = waits
  waits = null
  set({ notice: next })
}
