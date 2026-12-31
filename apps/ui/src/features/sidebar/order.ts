/**
 * The order you dragged a project's chats into, and the projects themselves (ChatList.tsx),
 * kept in localStorage.
 *
 * Only projects whose chats you moved have an order; the rest stay newest first by the
 * list's sort. The classic interface (0.5.1 and before, the same window storage) kept the
 * same thing under `harness.sessionOrder.dragged`, with the same shape: a project's folder
 * to its chats' ids. Until you move a chat here, that order is read as it is (read only: an
 * older version reads it again after a rollback), so an update keeps the order you made.
 */

/** A project's folder (a chat's `project`) to its chats' ids, top first. */
export type ChatOrder = Record<string, string[]>

export const CHAT_ORDER_KEY = 'yolren.chats.order'
export const CLASSIC_CHAT_ORDER_KEY = 'harness.sessionOrder.dragged'

const isIds = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((one) => typeof one === 'string')

/** A saved order as it's written, or nothing when it's missing or isn't one. */
export function parseChatOrder(raw: string | null): ChatOrder | null {
  if (raw === null) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const order: ChatOrder = {}
    for (const [project, ids] of Object.entries(value)) if (isIds(ids)) order[project] = ids
    return order
  } catch {
    return null
  }
}

export function loadChatOrder(storage: Storage = localStorage): ChatOrder {
  try {
    return (
      parseChatOrder(storage.getItem(CHAT_ORDER_KEY)) ??
      parseChatOrder(storage.getItem(CLASSIC_CHAT_ORDER_KEY)) ??
      {}
    )
  } catch {
    return {}
  }
}

export function saveChatOrder(order: ChatOrder, storage: Storage = localStorage) {
  try {
    storage.setItem(CHAT_ORDER_KEY, JSON.stringify(order))
  } catch {
    // Storage refused: the order holds until the window closes.
  }
}

/**
 * A project's chats (newest first, as the list sorts them) in your order. A chat that
 * isn't in the order (new since, or back from Pinned or Archived) goes ahead of the first
 * one in the order that isn't newer than it, so it lands by date instead of above them all
 * (the classic interface's rule). `time`: the date the list sorts by.
 */
export function applyChatOrder<T extends { id: string; created: number }>(
  chats: T[],
  order: readonly string[] | undefined,
  time: (chat: T) => number = (chat) => chat.created,
): T[] {
  if (!order || order.length === 0) return chats
  const byId = new Map(chats.map((chat) => [chat.id, chat]))
  const known: T[] = []
  for (const id of order) {
    const chat = byId.get(id)
    if (!chat) continue
    known.push(chat)
    byId.delete(id)
  }
  if (known.length === 0) return chats
  const unknown = [...byId.values()]
  const result: T[] = []
  let next = 0
  for (const chat of known) {
    while (next < unknown.length && time(unknown[next]!) >= time(chat))
      result.push(unknown[next++]!)
    result.push(chat)
  }
  while (next < unknown.length) result.push(unknown[next++]!)
  return result
}

/** `ids` with `id` taken out and put back at `to` (an index in the list without it). */
export function moveId(ids: readonly string[], id: string, to: number): string[] {
  const rest = ids.filter((one) => one !== id)
  if (rest.length === ids.length) return [...ids]
  const at = Math.max(0, Math.min(to, rest.length))
  return [...rest.slice(0, at), id, ...rest.slice(at)]
}

/** The same for several: they land together, in the order they had, before the one that is at
    `to` in the list without `id` (the one held), or behind all of them. */
export function moveIds(
  ids: readonly string[],
  id: string,
  others: readonly string[],
  to: number,
): string[] {
  const held = new Set([id, ...others])
  const rest = ids.filter((one) => one !== id)
  const before = rest.slice(Math.max(0, to)).find((one) => !held.has(one))
  const stays = ids.filter((one) => !held.has(one))
  const at = before === undefined ? stays.length : stays.indexOf(before)
  return [...stays.slice(0, at), ...ids.filter((one) => held.has(one)), ...stays.slice(at)]
}

/* ---------- Projects ---------- */

/** The projects' folders, top first. */
export const PROJECT_ORDER_KEY = 'yolren.projects.order'
/** 0.5.1's, the same shape: read as it is until an order is saved here. */
export const CLASSIC_PROJECT_ORDER_KEY = 'harness.projectOrder'

export function parseProjectOrder(raw: string | null): string[] | null {
  if (raw === null) return null
  try {
    const value: unknown = JSON.parse(raw)
    return isIds(value) ? value : null
  } catch {
    return null
  }
}

export function loadProjectOrder(storage: Storage = localStorage): string[] {
  try {
    return (
      parseProjectOrder(storage.getItem(PROJECT_ORDER_KEY)) ??
      parseProjectOrder(storage.getItem(CLASSIC_PROJECT_ORDER_KEY)) ??
      []
    )
  } catch {
    return []
  }
}

export function saveProjectOrder(order: string[], storage: Storage = localStorage) {
  try {
    storage.setItem(PROJECT_ORDER_KEY, JSON.stringify(order))
  } catch {
    // Storage refused: the order holds until the window closes.
  }
}

/**
 * Projects in your order. Ones that aren't in it (added since) go first, in the order
 * they came, as 0.5.1 put them; ids of projects that are gone are passed over.
 */
export function applyProjectOrder<T extends { id: string }>(
  projects: T[],
  order: readonly string[],
): T[] {
  if (order.length === 0 || projects.length < 2) return projects
  const byId = new Map(projects.map((project) => [project.id, project]))
  const known: T[] = []
  for (const id of order) {
    const project = byId.get(id)
    if (!project) continue
    known.push(project)
    byId.delete(id)
  }
  if (known.length === 0) return projects
  return [...byId.values(), ...known]
}
