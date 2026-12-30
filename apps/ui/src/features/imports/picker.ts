/**
 * What the import picker (ImportPicker.tsx) is made of, kept apart from React so a long list
 * costs one pass per change: the chats that can still be brought in, grouped by the agent that
 * saved them and inside an agent by folder (newest first), filtered by a time window and a
 * search, and flattened into the rows the virtual list draws.
 *
 * A choice is a set of chat ids. What is brought in is the chosen chats inside the time window,
 * so the window is itself a choice: "Last 30 days" with everything ticked brings in the last
 * 30 days. Search only narrows what is shown; it never changes what is chosen.
 */
import type { ImportChat, ImportFolder, ImportsState, ImportSource } from '@yolren/contracts'
import { plainYear, WORDS } from '../../locale'

export type Span = 'week' | 'month' | 'year' | 'all'

export const SPANS: { id: Span; label: string }[] = [
  { id: 'week', label: 'Last 7 days' },
  { id: 'month', label: 'Last 30 days' },
  { id: 'year', label: 'This year' },
  { id: 'all', label: 'Everything' },
]

const DAY = 24 * 60 * 60 * 1000

/** The oldest `updatedAt` a span lets in. */
export function sinceOf(span: Span, now: number): number {
  if (span === 'week') return now - 7 * DAY
  if (span === 'month') return now - 30 * DAY
  if (span === 'year') return new Date(new Date(now).getFullYear(), 0, 1).getTime()
  return -Infinity
}

/** The newest `updatedAt` of every chat in the groups (-Infinity with none). */
export function newestOf(groups: readonly PickAgent[]): number {
  let newest = -Infinity
  for (const agent of groups) if (agent.updatedAt > newest) newest = agent.updatedAt
  return newest
}

/** Whether a span lets in at least one chat, given the newest chat's time. */
export const spanHasChats = (span: Span, newest: number, now: number) =>
  newest >= sinceOf(span, now)

export type PickProject = {
  /** Unique across agents: the same folder can hold chats of two agents. */
  key: string
  folder: ImportFolder
  /** Newest first. */
  chats: ImportChat[]
  updatedAt: number
}

export type PickAgent = {
  source: ImportSource
  projects: PickProject[]
  chats: number
  updatedAt: number
}

const projectKey = (source: string, folder: string) => `${source}\u0000${folder}`

/** The agents' own names, for chats another app saved for an agent that has no source of its own. */
const AGENT_NAMES: Record<string, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  grok: 'Grok',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
}

/**
 * Every chat that can still be brought in, by agent (most chats first) and folder. Chats are
 * grouped by the agent that continues them, so a chat another app saved (T3 Code's Claude Code
 * chats) sits under that agent: the picker offers agents, never other apps.
 */
export function groupsOf(
  imports: Pick<ImportsState, 'chats' | 'folders' | 'sources'>,
): PickAgent[] {
  const sources = new Map(imports.sources.map((source) => [source.id, source]))
  const folders = new Map(imports.folders.map((folder) => [folder.path, folder]))
  const agents = new Map<string, Map<string, ImportChat[]>>()
  const viaApp = new Map<string, ImportSource>()
  for (const chat of imports.chats) {
    if (chat.imported || chat.archived) continue
    const agent = chat.agent || chat.source
    if (agent !== chat.source && !viaApp.has(agent)) {
      const app = sources.get(chat.source)
      viaApp.set(agent, {
        id: agent,
        name: AGENT_NAMES[agent] ?? app?.name ?? agent,
        agent,
        state: app?.state ?? 'ready',
      })
    }
    let byFolder = agents.get(agent)
    if (!byFolder) agents.set(agent, (byFolder = new Map()))
    const list = byFolder.get(chat.folder)
    if (list) list.push(chat)
    else byFolder.set(chat.folder, [chat])
  }
  const result: PickAgent[] = []
  for (const [id, byFolder] of agents) {
    const projects: PickProject[] = []
    let chats = 0
    let newest = -Infinity
    for (const [path, list] of byFolder) {
      list.sort((a, b) => b.updatedAt - a.updatedAt)
      const updatedAt = list[0]!.updatedAt
      projects.push({
        key: projectKey(id, path),
        folder: folders.get(path) ?? {
          path,
          name: path,
          label: path,
          isProject: false,
          missing: false,
        },
        chats: list,
        updatedAt,
      })
      chats += list.length
      if (updatedAt > newest) newest = updatedAt
    }
    projects.sort((a, b) => b.updatedAt - a.updatedAt || a.folder.path.localeCompare(b.folder.path))
    result.push({
      source: sources.get(id) ?? viaApp.get(id) ?? { id, name: id, state: 'ready' },
      projects,
      chats,
      updatedAt: newest,
    })
  }
  result.sort((a, b) => b.chats - a.chats || a.source.name.localeCompare(b.source.name))
  return result
}

/** Every chat id in the groups whose chat is inside the window. */
export function idsIn(groups: readonly PickAgent[], since: number): string[] {
  const ids: string[] = []
  for (const agent of groups)
    for (const project of agent.projects)
      for (const chat of project.chats) if (chat.updatedAt >= since) ids.push(chat.id)
  return ids
}

export type Mark = 'all' | 'some' | 'none'

const markOf = (chosen: number, total: number): Mark =>
  chosen === 0 ? 'none' : chosen === total ? 'all' : 'some'

export type Row =
  | {
      kind: 'agent'
      key: string
      agent: PickAgent
      /** The chats its rows stand for: inside the window and matching the search. */
      ids: string[]
      shown: number
      mark: Mark
    }
  | {
      kind: 'project'
      key: string
      agent: PickAgent
      project: PickProject
      /** The chats this row stands for: inside the window and matching the search. */
      ids: string[]
      shown: number
      chosen: number
      mark: Mark
      open: boolean
    }
  | { kind: 'chat'; key: string; chat: ImportChat; chosen: boolean }

type Heights = Record<Row['kind'], number>
export const ROW_HEIGHT: Heights = { agent: 40, project: 44, chat: 32 }
/** Every row one line, as in the first start's box. */
export const LINE_HEIGHT: Heights = { agent: 32, project: 32, chat: 32 }

export type Listing = {
  rows: Row[]
  /** Chosen chats the list shows (inside the window, matching the search): what Import sends. */
  chosen: string[]
  /** Folders those chats are in (one per folder, whichever agent). */
  folders: number
  /** Chats the list shows, chosen or not. */
  inWindow: number
}

const matches = (text: string, query: string) => text.toLowerCase().includes(query)

/**
 * The rows to draw and what is chosen. The time window and the search both narrow what is
 * brought in: only chosen chats the list shows count. A folder whose name or path matches the
 * search stands for all its chats in the window; one where only some chats' titles match opens
 * on those chats and stands for them alone. A folder is open when `open` holds its key.
 */
export function listingOf(
  groups: readonly PickAgent[],
  options: {
    since: number
    query: string
    chosen: ReadonlySet<string>
    open: ReadonlySet<string>
  },
): Listing {
  const { since, chosen, open } = options
  const query = options.query.trim().toLowerCase()
  const rows: Row[] = []
  const picked: string[] = []
  const folders = new Set<string>()
  let inWindow = 0
  for (const agent of groups) {
    const agentMatch = query !== '' && matches(agent.source.name, query)
    const projectRows: Row[] = []
    const agentIds: string[] = []
    let agentChosen = 0
    for (const project of agent.projects) {
      const inside = project.chats.filter((chat) => chat.updatedAt >= since)
      if (!inside.length) continue
      const folderMatch =
        query === '' ||
        agentMatch ||
        matches(project.folder.name, query) ||
        matches(project.folder.label, query)
      const titled = folderMatch ? inside : inside.filter((chat) => matches(chat.title, query))
      if (!titled.length) continue
      const ids = titled.map((chat) => chat.id)
      let chosenHere = 0
      for (const id of ids) {
        if (!chosen.has(id)) continue
        chosenHere += 1
        picked.push(id)
        folders.add(project.folder.path)
      }
      inWindow += ids.length
      agentIds.push(...ids)
      agentChosen += chosenHere
      const isOpen = open.has(project.key) || (!folderMatch && query !== '')
      projectRows.push({
        kind: 'project',
        key: project.key,
        agent,
        project,
        ids,
        shown: ids.length,
        chosen: chosenHere,
        mark: markOf(chosenHere, ids.length),
        open: isOpen,
      })
      if (isOpen)
        for (const chat of titled)
          projectRows.push({ kind: 'chat', key: chat.id, chat, chosen: chosen.has(chat.id) })
    }
    if (!projectRows.length) continue
    rows.push({
      kind: 'agent',
      key: agent.source.id,
      agent,
      ids: agentIds,
      shown: agentIds.length,
      mark: markOf(agentChosen, agentIds.length),
    })
    rows.push(...projectRows)
  }
  return { rows, chosen: picked, folders: folders.size, inWindow }
}

/**
 * The window the list is drawn in, and its listing. It never shows an empty list while chats
 * exist: it starts at the window asked for (`span`, or the narrowest one with none asked) and
 * passes over every window with no chat in it; and when a search finds nothing in that window
 * but does in a wider one, it shows the narrowest wider one that has a match. A search that
 * matches nothing anywhere stays in its window and says so.
 */
export function windowOf(
  groups: readonly PickAgent[],
  options: {
    span: Span | null
    now: number
    query: string
    chosen: ReadonlySet<string>
    open: ReadonlySet<string>
  },
): { span: Span; listing: Listing } {
  const { now } = options
  const newest = newestOf(groups)
  const from = Math.max(
    0,
    SPANS.findIndex((one) => one.id === (options.span ?? SPANS[0]!.id)),
  )
  const spans = SPANS.slice(from)
    .map((one) => one.id)
    .filter((id) => spanHasChats(id, newest, now))
  if (!spans.length) spans.push('all')
  const listingIn = (span: Span) => listingOf(groups, { ...options, since: sinceOf(span, now) })
  const base = { span: spans[0]!, listing: listingIn(spans[0]!) }
  if (base.listing.rows.length || !options.query.trim()) return base
  for (const span of spans.slice(1)) {
    const listing = listingIn(span)
    if (listing.rows.length) return { span, listing }
  }
  return base
}
/** The chosen set with these ids all in (`on`) or all out. */
export function flipped(chosen: ReadonlySet<string>, ids: readonly string[], on: boolean) {
  const next = new Set(chosen)
  for (const id of ids) {
    if (on) next.add(id)
    else next.delete(id)
  }
  return next
}

/** The ids of an agent's or a folder's chats inside the window. */
export function idsOf(projects: readonly PickProject[], since: number): string[] {
  return projects.flatMap((project) =>
    project.chats.filter((chat) => chat.updatedAt >= since).map((chat) => chat.id),
  )
}

/** Offsets of each row's top, and the whole height, for the virtual list. */
export function offsetsOf(
  rows: readonly Row[],
  heights = ROW_HEIGHT,
): { tops: number[]; height: number } {
  const tops: number[] = Array.from({ length: rows.length })
  let y = 0
  for (let i = 0; i < rows.length; i++) {
    tops[i] = y
    y += heights[rows[i]!.kind]
  }
  return { tops, height: y }
}

/** The first row whose bottom is below `y`. */
export function firstBelow(
  tops: readonly number[],
  rows: readonly Row[],
  y: number,
  heights = ROW_HEIGHT,
): number {
  let lo = 0
  let hi = tops.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (tops[mid]! + heights[rows[mid]!.kind] <= y) lo = mid + 1
    else hi = mid
  }
  return Math.max(0, lo)
}

/** A folder an app made for one chat by itself: Claude's scratch spaces, a chat's own folder. */
const SCRATCH_NAME = /^(scratch-|\d{4}-\d{2}-\d{2}-[a-z]+-[a-z]+$)/i
const SCRATCH_PLACE = /[\\/](scratch-workspaces|\.tastecode[\\/]threads)[\\/]/i

/**
 * How a folder reads in the list: a person's name for it and where it is, short. A scratch
 * folder an app named by itself ("scratch-2026-10-12-f927b5") is headed by its newest chat's
 * title instead, and is placed where its chat will stand: under No folder.
 */
export function placeOf(project: Pick<PickProject, 'folder' | 'chats'>): {
  name: string
  place: string
  scratch: boolean
} {
  const { folder } = project
  if (SCRATCH_NAME.test(folder.name) || SCRATCH_PLACE.test(folder.path)) {
    const title = project.chats[0]?.title.trim()
    return { name: title || 'Untitled chat', place: 'No folder', scratch: true }
  }
  return { name: folder.name, place: shortPath(folder.label), scratch: false }
}

export const grouped = (count: number) => count.toLocaleString('en-US')
export const plural = (count: number, one: string, many = `${one}s`) =>
  `${grouped(count)} ${count === 1 ? one : many}`

/** "~\Code\shop\api" stays; a deep path keeps its first part and its last two. */
export function shortPath(label: string): string {
  const sep = label.includes('\\') ? '\\' : '/'
  const parts = label.split(sep)
  if (parts.length <= 4) return label
  return [parts[0], '…', ...parts.slice(-2)].join(sep)
}

/** "Dec 3", or "Dec 3 2024" outside this year. */
export function dayOf(time: number, now: number): string {
  const date = new Date(time)
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return plainYear(
    date.toLocaleDateString(WORDS, {
      day: 'numeric',
      month: 'short',
      ...(sameYear ? {} : { year: 'numeric' }),
    }),
  )
}
