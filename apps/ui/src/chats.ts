/**
 * The sidebar's chats (ChatList.tsx): the host's chats as the list shows them (`listed`),
 * example chats for a plain browser, where there's no host, how they're organized into
 * sections, and what you changed (pins and their order; for the examples, names and what
 * you've read) and how you like the list shown, kept in localStorage.
 */
import type { ChatSummary, Place } from '@yolren/contracts'
import type { RunningKind } from './icons'
import { EXAMPLE_PROJECTS, NO_FOLDER, type Project } from './places'

/**
 * idle: nothing new. running: the agent is working. waiting: it needs you (an approval or
 * an answer). failed: it stopped on an error. ready: it finished and you haven't looked.
 */
export type ChatStatus = 'idle' | 'running' | 'waiting' | 'failed' | 'ready'

export type Chat = {
  id: string
  title: string
  /** A project's id (places.ts). */
  project: string
  /** Epoch ms. */
  created: number
  /** Epoch ms: the last thing that happened in it. */
  updated: number
  status: ChatStatus
  /** One of the host's chats (not an example): its project is the folder it runs in. */
  real?: boolean
  /** Pinned, as TasteCode's server keeps it (every client shows it). None: the host keeps no
      pins, the list's own say. */
  pinned?: boolean
  /** Archived: listed under Archived, at the end, not in its project. */
  archived?: boolean
}

/** One of the host's chats as the list shows it. Finished and not looked at, it's ready. */
export function listed(chat: ChatSummary): Chat {
  return {
    id: chat.id,
    title: chat.title,
    project: chat.cwd,
    created: chat.created,
    updated: chat.updated,
    status: chat.state === 'idle' ? (chat.unread ? 'ready' : 'idle') : chat.state,
    real: true,
    ...(chat.pinned === undefined ? {} : { pinned: chat.pinned }),
    ...(chat.archived === undefined ? {} : { archived: chat.archived }),
  }
}

/** The pinned chats in your order: those the server says are pinned (the ones it hasn't
    heard of from here go last), and those whose pins are kept here. */
export function pinsOf(kept: string[], chats: Chat[]): string[] {
  const byId = new Map(chats.map((chat) => [chat.id, chat]))
  const own = kept.filter((id) => {
    const chat = byId.get(id)
    return chat !== undefined && chat.pinned !== false
  })
  const more = chats.filter((chat) => chat.pinned && !own.includes(chat.id)).map((one) => one.id)
  return more.length ? [...own, ...more] : own
}

/** The projects the chats are in: a folder for each place the host's chats run, by name
    (so they don't swap places as chats move), No folder for those that have none, then
    the examples' projects. With the server's projects (`places`), those too (with no
    chats as well), by their names there, the pinned ones first. */
export function projectsOf(chats: Chat[], examples: boolean, places?: Place[] | null): Project[] {
  const folders = new Map<string, Project>()
  for (const place of places ?? [])
    folders.set(place.path, {
      id: place.path,
      name: place.name,
      path: place.path,
      main: '',
      branches: [],
      opened: true,
    })
  for (const chat of chats) {
    if (!chat.real || folders.has(chat.project)) continue
    // In a plain browser a chat started in an example project is listed in it.
    if (examples && EXAMPLE_PROJECTS.some((project) => project.id === chat.project)) continue
    const name = chat.project.split(/[\\/]/).filter(Boolean).pop() ?? chat.project
    folders.set(chat.project, {
      id: chat.project,
      name,
      path: chat.project,
      main: '',
      branches: [],
      opened: true,
    })
  }
  // Chats with no folder are a project of their own, after the folders.
  const none = folders.delete(NO_FOLDER.id)
  const pinned = new Set(places?.filter((place) => place.pinned).map((place) => place.path))
  const named = [...folders.values()].sort(
    (a, b) =>
      Number(pinned.has(b.id)) - Number(pinned.has(a.id)) || a.name.localeCompare(b.name),
  )
  return [...named, ...(none ? [NO_FOLDER] : []), ...(examples ? EXAMPLE_PROJECTS : [])]
}

/** How the list is organized: by project, by what needs you, by day, or one list. */
export type Organize = 'project' | 'activity' | 'date' | 'list'
export type Sort = 'updated' | 'created'

const LOADED_AT = Date.now()
const M = 60_000
const H = 60 * M
const D = 24 * H

type Example = [id: string, title: string, created: number, updated: number, status?: ChatStatus]

/** By project; times are how long before the app loaded. */
const EXAMPLES: Record<string, Example[]> = {
  yolren: [
    ['agent-sessions', 'Wire agent sessions to the host', 40 * M, 1 * M, 'running'],
    ['batch-output', 'Batch terminal output in the host', 25 * M, 2 * M, 'running'],
    ['open-folder', 'Open folder reads git branches', 3 * H, 12 * M, 'waiting'],
    ['permissions-copy', 'Permissions menu copy', 2 * H, 6 * M, 'ready'],
    ['info-card', 'Model picker info card glide', 2 * D, 2 * H],
    ['inline-images', 'Inline image chips in the composer', 3 * D, 1 * D],
    ['peek-flicker', 'Sidebar peek flicker on Windows', 5 * D, 3 * D],
    ['effort-close', 'Effort slider close timing', 9 * D, 6 * D],
    ['squircles', 'Squircle tokens audit', 14 * D, 12 * D],
  ],
  tastecode: [
    ['release-notes', 'Release notes for v0.5.0', 6 * H, 5 * H],
    ['worktree-crash', 'Crash when a worktree is deleted mid-turn', 2 * D, 40 * M, 'failed'],
    ['focus-ring', 'Soften the prompt bar focus ring', 4 * H, 3 * M, 'ready'],
    ['diff-viewer', 'Split diff viewer for large files', 1 * H, 1 * M, 'running'],
    ['cmd-shims', 'Fix Windows .cmd shim escaping', 4 * D, 2 * D],
    ['transcript-jump', 'Why does the transcript jump on resize?', 9 * D, 9 * D],
  ],
  mobile: [
    ['push-done', 'Push notifications when a turn finishes', 3 * H, 4 * M, 'running'],
    ['qr-pairing', 'Pair a phone with a QR code', 12 * D, 30 * M, 'waiting'],
    ['offline-cache', 'Offline transcript cache', 31 * D, 20 * D],
  ],
  infra: [
    ['notarize', 'Sign and notarize the macOS build', 2 * D, 1 * D],
    ['feed-404', 'Nightly update feed returns 404', 50 * M, 50 * M, 'ready'],
    ['appimage', 'Speed up the Linux AppImage build', 5 * D, 9 * M, 'running'],
    ['signing-key', 'Rotate the release signing key', 120 * D, 60 * D],
  ],
}

const EXAMPLE_CHATS: Chat[] = Object.entries(EXAMPLES).flatMap(([project, list]) =>
  list.map(([id, title, created, updated, status = 'idle']) => ({
    id,
    title,
    project,
    created: LOADED_AT - created,
    updated: LOADED_AT - updated,
    status,
  })),
)

const EXAMPLE_PINS = ['info-card', 'release-notes']

/* ---------- What you changed ---------- */

const CHATS_KEY = 'yolren.chats'

type Saved = {
  pinned: string[]
  titles: Record<string, string>
  status: Record<string, ChatStatus>
}

function read<T>(key: string): Partial<T> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    return saved && typeof saved === 'object' ? (saved as Partial<T>) : {}
  } catch {
    return {}
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Not saved: it lasts until the app closes.
  }
}

/**
 * The example chats with your changes over them (`examples`: a plain browser; the desktop
 * app lists only the host's), and the pinned chats in your order: every id that was
 * pinned, the host's chats' among them, which the list drops once it knows a chat is gone.
 */
export function loadChats(examples: boolean): { chats: Chat[]; pinned: string[] } {
  const saved = read<Saved>(CHATS_KEY)
  const titles = saved.titles ?? {}
  const status = saved.status ?? {}
  const chats = examples
    ? EXAMPLE_CHATS.map((chat) => ({
        ...chat,
        title: titles[chat.id] ?? chat.title,
        status: status[chat.id] ?? chat.status,
      }))
    : []
  const pinned = Array.isArray(saved.pinned)
    ? saved.pinned.filter((id): id is string => typeof id === 'string')
    : examples
      ? EXAMPLE_PINS
      : []
  return { chats, pinned }
}

/** Keeps what differs from the examples: the pins, new names, what you've read. */
export function saveChats(chats: Chat[], pinned: string[]) {
  const titles: Record<string, string> = {}
  const status: Record<string, ChatStatus> = {}
  for (const chat of chats) {
    const first = EXAMPLE_CHATS.find((one) => one.id === chat.id)
    if (first && chat.title !== first.title) titles[chat.id] = chat.title
    if (first && chat.status !== first.status) status[chat.id] = chat.status
  }
  write(CHATS_KEY, { pinned, titles, status })
}

/* ---------- How it's shown ---------- */

export type View = {
  organize: Organize
  sort: Sort
  /** Projects folded shut. */
  collapsed: string[]
  /** Groups showing all their chats, not just the first few. */
  more: string[]
}

const VIEW_KEY = 'yolren.chats.view'
const ORGANIZE: Organize[] = ['project', 'activity', 'date', 'list']

export function loadView(): View {
  const saved = read<View>(VIEW_KEY)
  const strings = (list: unknown) =>
    Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : []
  return {
    organize: ORGANIZE.includes(saved.organize as Organize) ? saved.organize! : 'project',
    sort: saved.sort === 'created' ? 'created' : 'updated',
    collapsed: strings(saved.collapsed),
    more: strings(saved.more),
  }
}

export function saveView(view: View) {
  write(VIEW_KEY, view)
}

/* ---------- Organizing ---------- */

/** One part of the list under its heading: a project (a folder that folds), a group of
    chats under a quiet label (activity, date), or the one flat list. */
export type Section =
  | { kind: 'project'; key: string; project: Project; chats: Chat[] }
  | { kind: 'group'; key: string; label: string; chats: Chat[] }
  | { kind: 'flat'; key: string; chats: Chat[] }

/** A chat that keeps the status it had, for where it's listed, until you move on: so
    opening a finished chat under Activity doesn't send it off from under the pointer. */
export type Hold = { id: string; status: ChatStatus }

/** How many chats a group shows before "Show more": a project past four folds the rest
    away (the user's ask). */
export const FIRST = { project: 4, group: 8 } as const

/** The time a chat sorts by, and its row shows. */
export const timeOf = (chat: Chat, sort: Sort) => (sort === 'created' ? chat.created : chat.updated)

const ACTIVITY: { key: string; label: string; holds: ChatStatus[] }[] = [
  { key: 'needs', label: 'Needs you', holds: ['waiting', 'failed'] },
  { key: 'running', label: 'Running', holds: ['running'] },
  { key: 'ready', label: 'Ready', holds: ['ready'] },
  { key: 'earlier', label: 'Earlier', holds: ['idle'] },
]

const DAYS = ['Today', 'Yesterday', 'Previous 7 days', 'Earlier'] as const

function dayOf(time: number, now: number): (typeof DAYS)[number] {
  const today = new Date(now).setHours(0, 0, 0, 0)
  if (time >= today) return 'Today'
  if (time >= today - D) return 'Yesterday'
  if (time >= today - 7 * D) return 'Previous 7 days'
  return 'Earlier'
}

/**
 * The list as it's drawn: the pinned chats (in your order, whatever the organizing), then
 * the rest in sections, newest first by the sort, then the archived ones. Projects keep
 * their own order (the project menu's), so they don't swap places as chats move.
 */
export function organize(
  chats: Chat[],
  pinned: string[],
  view: View,
  now: number,
  hold: Hold | null,
  projects: Project[],
): { pinned: Chat[]; sections: Section[]; archived: Chat[] } {
  const pins = pinned.flatMap((id) => chats.find((chat) => chat.id === id) ?? [])
  const all = chats
    .filter((chat) => !pinned.includes(chat.id))
    .sort((a, b) => timeOf(b, view.sort) - timeOf(a, view.sort) || a.id.localeCompare(b.id))
  // Archived ones wait at the end, whatever the organizing (a pinned one stays pinned).
  const rest = all.filter((chat) => !chat.archived)
  const archived = all.filter((chat) => chat.archived)
  const statusOf = (chat: Chat) => (hold?.id === chat.id ? hold.status : chat.status)

  let sections: Section[]
  if (view.organize === 'project') {
    sections = projects.map((project) => ({
      kind: 'project',
      key: `project:${project.id}`,
      project,
      chats: rest.filter((chat) => chat.project === project.id),
    }))
  } else if (view.organize === 'activity') {
    sections = ACTIVITY.map(({ key, label, holds }) => ({
      kind: 'group' as const,
      key: `activity:${key}`,
      label,
      chats: rest.filter((chat) => holds.includes(statusOf(chat))),
    })).filter((section) => section.chats.length > 0)
  } else if (view.organize === 'date') {
    sections = DAYS.map((label) => ({
      kind: 'group' as const,
      key: `date:${label}`,
      label,
      chats: rest.filter((chat) => dayOf(timeOf(chat, view.sort), now) === label),
    })).filter((section) => section.chats.length > 0)
  } else {
    sections = rest.length ? [{ kind: 'flat', key: 'list', chats: rest }] : []
  }
  return { pinned: pins, sections, archived }
}

/* ---------- Running marks ---------- */

/** How a running chat's mark looks: which mark, where in its turn it starts, and how fast
    it goes (a factor on its turn). */
export type RunningLook = { kind: RunningKind; phase: number; pace: number }

const KINDS: RunningKind[] = ['loop', 'chase', 'knot', 'helix', 'grid']
const looks = new Map<string, RunningLook>()
let bag: RunningKind[] = []
let lastKind: RunningKind | null = null

/**
 * The look of a running mark (a chat's, or a folded project's, by id): picked at random the
 * first time it's asked for and kept while the app is open, so a chat keeps its mark as the
 * list moves round it. Marks are dealt from a shuffled hand, so chats running together get
 * different ones before any comes round again, and each starts at its own point in its turn
 * at a slightly different pace, so no two keep step.
 */
export function runningLook(id: string): RunningLook {
  let look = looks.get(id)
  if (!look) {
    if (!bag.length) {
      bag = [...KINDS]
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[bag[i], bag[j]] = [bag[j]!, bag[i]!]
      }
      // Not the one just dealt again, straight away.
      if (bag.at(-1) === lastKind) bag.unshift(bag.pop()!)
    }
    lastKind = bag.pop()!
    look = { kind: lastKind, phase: Math.random(), pace: 0.9 + Math.random() * 0.2 }
    looks.set(id, look)
  }
  return look
}

/** Compact relative time: now, 4m, 3h, 2d, 3w, 5mo, 1y. */
export function ago(time: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - time) / M))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days}d`
  if (days < 30) return `${Math.round(days / 7)}w`
  if (days < 365) return `${Math.round(days / 30)}mo`
  return `${Math.round(days / 365)}y`
}
