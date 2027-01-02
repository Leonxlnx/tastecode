/**
 * The sidebar's chats (ChatList.tsx): the host's chats as the list shows them (`listed`),
 * example chats for a plain browser, where there's no host, how they're organized into
 * sections, and what you changed (pins and their order; for the examples, names and what
 * you've read) and how you like the list shown, kept in localStorage.
 */
import type { ChatState, ChatSummary, Place } from '@yolren/contracts'
import { helpersAsking } from './chat/background-words'
import { applyChatOrder, applyProjectOrder, type ChatOrder } from './features/sidebar/order'
import type { RunningKind } from './icons'
import { EXAMPLE_PROJECTS, NO_FOLDER, type Project } from './places'
import { shortAge, SPANS, spanOf } from './when'

/** stopped: at rest after its last turn was cut when the app closed (not new, not failed). */
export type ChatStatus = 'idle' | 'running' | 'waiting' | 'failed' | 'ready' | 'stopped'

export type Chat = {
  id: string
  title: string
  project: string
  created: number
  updated: number
  status: ChatStatus
  /** What the chat itself is at, whatever its row shows: `status` also says what goes on after
      its turn, and what was lost. None (an example): `status` says it. */
  state?: ChatState
  /** Helpers of its agent work, also after its turn. */
  helping?: true
  /** Since when it waits for you. */
  waits?: number
  /** What its row's menu marks it as. None: nothing to mark while it works, waits or failed, or
      once its turn was cut. */
  marks?: 'read' | 'unread'
  /** The agent the chat talks to: its mark shows on the row while a turn runs. */
  agent?: string
  /** A failed chat can still be unread even though its mark shows the error. */
  unread?: boolean
  real?: boolean
  /** Pinned, as TasteCode's server keeps it (every client shows it). None: the host keeps no
      pins, the list's own say. */
  pinned?: boolean
  pinOrder?: string
  /** Archived: listed under Archived, at the end, not in its project. */
  archived?: boolean
  /** Snoozed until then: listed under Snoozed, at the end, not in its project. */
  snoozed?: number
}

/** What its row says. One of its helpers waiting for you is the chat waiting for you, whatever
    its agent does. Helpers that go on after its turn keep it at work; a command does once
    the answer before it was read. Work that was lost reads as a turn cut off does, once that
    answer was read: a turn that was cut has none, work after a turn comes with one. */
function statusOf(chat: ChatSummary): ChatStatus {
  if (helpersAsking(chat) > 0) return 'waiting'
  if (chat.state !== 'idle') return chat.state
  if (chat.background?.agents || (chat.background?.busy && !chat.unread)) return 'running'
  // Cut off with the app, it is at work again in a moment: it never stopped for the person.
  if (chat.goesOnSoon) return 'running'
  if (chat.stopped) return 'stopped'
  if (chat.unread) return 'ready'
  return chat.lost ? 'stopped' : 'idle'
}

/** At rest, a chat can be marked whatever goes on after its turn; a cut turn shows no mark. */
function marksOf(chat: ChatSummary): 'read' | 'unread' | undefined {
  if (chat.state !== 'idle' || chat.stopped) return undefined
  return chat.unread ? 'read' : 'unread'
}

/** The same for any of the list's chats, the examples (which only have a status) included. */
export const marked = ({ marks, status }: Pick<Chat, 'marks' | 'status'>) =>
  marks ?? (status === 'ready' ? 'read' : status === 'idle' ? 'unread' : undefined)

export function listed(chat: ChatSummary): Chat {
  const marks = marksOf(chat)
  return {
    id: chat.id,
    title: chat.title,
    project: chat.cwd,
    created: chat.created,
    updated: chat.updated,
    status: statusOf(chat),
    state: chat.state,
    ...(chat.background?.agents ? { helping: true as const } : {}),
    ...(chat.waiting?.length ? { waits: Math.min(...chat.waiting.map((one) => one.since)) } : {}),
    ...(marks ? { marks } : {}),
    unread: chat.unread,
    ...(chat.agent ? { agent: chat.agent } : {}),
    real: true,
    ...(chat.pinned === undefined ? {} : { pinned: chat.pinned }),
    ...(chat.pinOrder ? { pinOrder: chat.pinOrder } : {}),
    ...(chat.archived === undefined ? {} : { archived: chat.archived }),
    ...(chat.snoozed === undefined ? {} : { snoozed: chat.snoozed }),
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
  const placed = new Set(own)
  const more = chats
    .filter((chat) => chat.pinned && !placed.has(chat.id))
    .sort((a, b) => {
      if (!a.pinOrder || !b.pinOrder) return Number(!!a.pinOrder) - Number(!!b.pinOrder)
      return a.pinOrder < b.pinOrder ? -1 : a.pinOrder > b.pinOrder ? 1 : 0
    })
    .map((one) => one.id)
  return more.length ? [...own, ...more] : own
}

/** Put away: archived or snoozed, so not in its project. */
export const isPutAway = (chat: Pick<Chat, 'archived' | 'snoozed'>) =>
  chat.archived === true || chat.snoozed !== undefined

/** The projects the chats are in: a folder for each place the host's chats run, the one with
    the first chat by the `sort` first (`rankOf`), No folder for those that have none, then
    the examples' projects. With the server's projects (`places`), those too (with no
    chats as well, at the end by name), the pinned ones first. A folder just opened (`fresh`,
    workspace.ts) stands before them until it has chats, where a new project is looked for. Once
    you've moved one, each group keeps your `order` (features/sidebar/order). */
export function projectsOf(
  chats: Chat[],
  examples: boolean,
  places?: Place[] | null,
  order: readonly string[] = [],
  sort: Sort = 'updated',
  held: Places | null = null,
  fresh: readonly string[] = [],
): Project[] {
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
  const none = folders.delete(NO_FOLDER.id)
  const pinned = new Set(places?.filter((place) => place.pinned).map((place) => place.path))
  const newest = new Map<string, number>()
  for (const chat of chats)
    if (!isPutAway(chat))
      newest.set(chat.project, Math.max(newest.get(chat.project) ?? 0, rankOf(chat, sort, held)))
  const justOpened = new Map(fresh.filter((id) => !newest.has(id)).map((id, at) => [id, at]))
  const freshAt = (project: Project) => justOpened.get(project.id) ?? justOpened.size
  const named = [...folders.values()].sort(
    (a, b) =>
      freshAt(a) - freshAt(b) ||
      (newest.get(b.id) ?? 0) - (newest.get(a.id) ?? 0) ||
      a.name.localeCompare(b.name),
  )
  return [
    ...applyProjectOrder(
      named.filter((project) => pinned.has(project.id)),
      order,
    ),
    ...applyProjectOrder(
      named.filter((project) => !pinned.has(project.id)),
      order,
    ),
    ...(none ? [NO_FOLDER] : []),
    ...(examples ? applyProjectOrder(EXAMPLE_PROJECTS, order) : []),
  ]
}

/** Which projects trade places with each other: pinned ones among themselves, the rest
    among themselves, the examples among themselves. No folder stays where it is. */
export function projectGroupOf(
  project: Project,
  places?: Place[] | null,
): 'pinned' | 'rest' | 'examples' | null {
  if (project === NO_FOLDER) return null
  if (EXAMPLE_PROJECTS.includes(project)) return 'examples'
  return places?.some((place) => place.path === project.id && place.pinned) ? 'pinned' : 'rest'
}

export type Organize = 'project' | 'activity' | 'date' | 'list'
export type Sort = 'updated' | 'created'

const LOADED_AT = Date.now()
const M = 60_000
const H = 60 * M
const D = 24 * H

type Example = [id: string, title: string, created: number, updated: number, status?: ChatStatus]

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
  } catch {}
}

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

export type View = {
  organize: Organize
  sort: Sort
  collapsed: string[]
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

export type Section =
  | { kind: 'project'; key: string; project: Project; chats: Chat[] }
  | { kind: 'group'; key: string; label: string; chats: Chat[] }
  | { kind: 'flat'; key: string; chats: Chat[] }

export type Hold = { id: string; status: ChatStatus }

export const FIRST = { project: 4, group: 8 } as const

/**
 * Fold consecutive quiet chats together so Show more preserves the chosen sort order. `lifted`:
 * what goes on now was put on top (`rankOf`). It then takes no room from the chats it came past:
 * the ones last used are in sight as they were. `held`: while someone is at the list, what was in
 * sight stays so; a row that folded away would pull up all below it.
 */
export function foldChats(
  chats: Chat[],
  first: number,
  selected: string | null,
  lifted = false,
  held: Places | null = null,
) {
  const rows: (Chat | Chat[])[] = []
  const going: Used[] = []
  let hidden = 0
  for (const [index, chat] of chats.entries()) {
    const rank = rankOf(chat, 'updated', held)
    const used = { id: chat.id, at: rank % NOW }
    const past = index < first + going.length ? going.filter((one) => cameLater(used, one)) : []
    if (
      index - past.length < first ||
      chat.id === selected ||
      IN_SIGHT.has(chat.status) ||
      IN_SIGHT.has(held?.get(chat.id)?.status ?? chat.status) ||
      chat.unread
    ) {
      rows.push(chat)
    } else {
      const last = rows.at(-1)
      if (Array.isArray(last)) last.push(chat)
      else rows.push([chat])
      hidden++
    }
    if (lifted && rank >= NOW) going.push(used)
  }
  return { rows, hidden }
}

/** Never folded away, however old. */
const IN_SIGHT: ReadonlySet<ChatStatus> = new Set(['running', 'waiting', 'ready'])

type Used = { id: string; at: number }
/** Whether `a` was used after `b`, by their times alone. */
const cameLater = (a: Used, b: Used) =>
  a.at > b.at || (a.at === b.at && a.id.localeCompare(b.id) < 0)

/** Its agent works, or stands still until you answer. A command left running after a turn (a
    local server) is no work to look for. */
export const isGoing = (chat: Pick<Chat, 'status' | 'state' | 'helping'>) =>
  chat.status === 'waiting' || (chat.state ?? chat.status) === 'running' || chat.helping === true

/** More than any time: what goes on now is ahead of all that is over. */
const NOW = 1e14

/** Where the chats stood, and in which state, when someone came to the list
    (features/sidebar/still.ts). */
export type Places = ReadonlyMap<string, { rank: number; status: ChatStatus }>

/**
 * What the lists sort by, highest first. By last use, that is what goes on now, in the order it
 * began (a turn of ten hours is no chat from ten hours ago), then the rest by when it ended. By
 * creation nothing ever moves.
 */
export function rankOf(chat: Chat, sort: Sort, held?: Places | null): number {
  if (sort === 'created') return chat.created
  return held?.get(chat.id)?.rank ?? chat.updated + (isGoing(chat) ? NOW : 0)
}

/** The host's chats as the lists have them, for one with no sections: what goes on now, then the
    newest. Two of the same moment always the same way round. */
export const latestChats = (chats: readonly ChatSummary[]): ChatSummary[] =>
  chats
    .map((chat) => ({ chat, rank: rankOf(listed(chat), 'updated') }))
    .sort((a, b) => b.rank - a.rank || a.chat.id.localeCompare(b.chat.id))
    .map((one) => one.chat)

/** Where every chat stands now, to be kept for a moment. */
export const placesNow = (chats: readonly Chat[]): Places =>
  new Map(chats.map((chat) => [chat.id, { rank: rankOf(chat, 'updated'), status: chat.status }]))

/** The time its row tells: since when it waits for you, none while it works, else its time by the
    sort. */
export function rowTime(chat: Chat, sort: Sort): number | undefined {
  if (sort === 'created') return chat.created
  if (chat.status === 'waiting' && chat.waits !== undefined) return chat.waits
  return isGoing(chat) ? undefined : chat.updated
}

/** That time in the few letters the row's end has room for. */
export function rowAge(chat: Chat, sort: Sort, now: number): string {
  const at = rowTime(chat, sort)
  return at === undefined ? 'now' : shortAge(at, now)
}

const ACTIVITY: { key: string; label: string; holds: ChatStatus[] }[] = [
  { key: 'needs', label: 'Needs you', holds: ['waiting', 'failed'] },
  { key: 'running', label: 'Running', holds: ['running'] },
  { key: 'ready', label: 'Ready', holds: ['ready'] },
  { key: 'earlier', label: 'Earlier', holds: ['idle', 'stopped'] },
]

/** At rest: only a mark of yours takes such a chat from one to another. */
const RESTS: ChatStatus[] = ['idle', 'ready', 'failed', 'stopped']

/**
 * The list as it's drawn: the pinned chats (in your order, whatever the organizing), then
 * the rest in sections, highest first by the sort (`rankOf`), then the snoozed ones (the next to come back
 * first) and the archived ones. Projects come in
 * the order `projectsOf` gives them. In the
 * Projects view, a project whose chats you moved keeps your `order` (features/sidebar/order), and
 * one with nothing to list because its chats are pinned has no heading: those say their project and
 * lead to it. One that you pinned itself (`stays`) has it always.
 */
export function organize(
  chats: Chat[],
  pinned: string[],
  view: View,
  now: number,
  hold: Hold | null,
  projects: Project[],
  order: ChatOrder = {},
  held: Places | null = null,
  stays: (project: Project) => boolean = () => false,
): { pinned: Chat[]; sections: Section[]; snoozed: Chat[]; archived: Chat[] } {
  const rank = (chat: Chat) => rankOf(chat, view.sort, held)
  const pins = pinned.flatMap((id) => chats.find((chat) => chat.id === id) ?? [])
  const all = chats
    .filter((chat) => !pinned.includes(chat.id))
    .sort((a, b) => rank(b) - rank(a) || a.id.localeCompare(b.id))
  // Those put away wait at the end, whatever the organizing (a pinned one stays pinned).
  const rest = all.filter((chat) => !isPutAway(chat))
  const archived = all.filter((chat) => chat.archived)
  const snoozed = all
    .filter((chat) => !chat.archived && chat.snoozed !== undefined)
    .sort((a, b) => a.snoozed! - b.snoozed!)
  const statusOf = (chat: Chat) => {
    if (hold?.id === chat.id) return hold.status
    const was = held?.get(chat.id)?.status ?? chat.status
    return RESTS.includes(was) && RESTS.includes(chat.status) ? chat.status : was
  }

  let sections: Section[]
  if (view.organize === 'project') {
    const byProject = new Map<string, Chat[]>()
    for (const chat of rest) {
      const list = byProject.get(chat.project)
      if (list) list.push(chat)
      else byProject.set(chat.project, [chat])
    }
    const above = new Set(pins.map((chat) => chat.project))
    sections = projects
      .filter((one) => byProject.has(one.id) || !above.has(one.id) || stays(one))
      .map((project) => ({
        kind: 'project',
        key: `project:${project.id}`,
        project,
        chats: applyChatOrder(byProject.get(project.id) ?? [], order[project.id], rank),
      }))
  } else if (view.organize === 'activity') {
    sections = ACTIVITY.map(({ key, label, holds }) => ({
      kind: 'group' as const,
      key: `activity:${key}`,
      label,
      chats: rest.filter((chat) => holds.includes(statusOf(chat))),
    })).filter((section) => section.chats.length > 0)
  } else if (view.organize === 'date') {
    // What goes on now is today's, whenever it began.
    const spans = new Map(rest.map((chat) => [chat.id, spanOf(Math.min(rank(chat), now), now)]))
    sections = SPANS.map((label) => ({
      kind: 'group' as const,
      key: `date:${label}`,
      label,
      chats: rest.filter((chat) => spans.get(chat.id) === label),
    })).filter((section) => section.chats.length > 0)
  } else {
    sections = rest.length ? [{ kind: 'flat', key: 'list', chats: rest }] : []
  }
  return { pinned: pins, sections, snoozed, archived }
}

export type RunningLook = { kind: RunningKind; phase: number; pace: number }

const KINDS: RunningKind[] = ['loop', 'chase', 'knot', 'helix', 'grid']
const looks = new Map<string, RunningLook>()
let bag: RunningKind[] = []
let lastKind: RunningKind | null = null

export function runningLook(id: string): RunningLook {
  let look = looks.get(id)
  if (!look) {
    if (!bag.length) {
      bag = [...KINDS]
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[bag[i], bag[j]] = [bag[j]!, bag[i]!]
      }
      if (bag.at(-1) === lastKind) bag.unshift(bag.pop()!)
    }
    lastKind = bag.pop()!
    look = { kind: lastKind, phase: Math.random(), pace: 0.9 + Math.random() * 0.2 }
    looks.set(id, look)
  }
  return look
}
