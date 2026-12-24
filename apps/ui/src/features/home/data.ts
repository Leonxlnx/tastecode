/**
 * What New chat shows, from the lists the window already holds: the sidebar's chats with their
 * folders' names and the one line each has to say. Reads no chat.
 */
import { useEffect, useState } from 'react'
import type { ChatSummary, Place } from '@yolren/contracts'
import { ago, listed } from '../../chats'
import { useChats, useChatsKnown } from '../../chat/store'
import { folderName, NO_FOLDER } from '../../places'
import { useWorkspace } from '../../workspace'
import { host } from '../../host'
import { placed, shelved, usePlaces, useWishes } from '../sidebar/store'
import { heldOrder, homeOrder, isAway, isOld, reasonOf, type HomeChat, type Reason } from './order'
import { HOME_WORDS, STARTS, type Start } from './words'

export type HomeEntry =
  | {
      kind: 'chat'
      id: string
      title: string
      reason: Reason
      age: string
      /** Of another folder than the one chosen in the chat box, and nothing in it wants you. */
      away: boolean
      /** Nothing has happened in it for a day, and nothing in it wants you. */
      old: boolean
      chat: HomeChat
    }
  | ({ kind: 'start' } & Start)

/** The page never shows fewer than this many bands: ways to begin fill it up. */
const LEAST = 3

export function homeChat(summary: ChatSummary, names: ReadonlyMap<string, string>): HomeChat {
  const chat: HomeChat = listed(summary)
  if (summary.unread) chat.unread = true
  if (chat.project !== NO_FOLDER.id)
    chat.folder = names.get(chat.project) ?? folderName(chat.project)
  // What it asks, while it asks; else what the agent said last.
  const first = summary.waiting?.[0]
  const line = first?.text || summary.said
  if (line) chat.line = line
  // A helper's line is its name and its task, not what it asks: it stands as plain words.
  if (first?.text && first.helper === undefined) chat.ask = first.kind
  if (first?.kind === 'approval' && first.whole) chat.request = first.id
  return chat
}

export const folderNames = (places: readonly Place[] | null) =>
  new Map((places ?? []).map((place) => [place.path, place.name]))

/** The chats, then as many ways to begin as the page has room left for. */
export function entriesOf(
  chats: readonly HomeChat[],
  now: number,
  folder: string | null = null,
): HomeEntry[] {
  const shown: HomeEntry[] = chats.map((chat) => ({
    kind: 'chat',
    id: chat.id,
    title: chat.title.trim() || HOME_WORDS.untitled,
    reason: reasonOf(chat, now),
    age: ago(chat.updated, now),
    away: isAway(chat, folder, now),
    old: isOld(chat, now),
    chat,
  }))
  // Chats are brought in through the server; without one, an empty project takes its place.
  const starts = STARTS.filter((one) => one.id !== 'import' || host.engine).slice(
    0,
    Math.max(0, LEAST - shown.length),
  )
  return [...shown, ...starts.map((start): HomeEntry => ({ kind: 'start', ...start }))]
}

/** The time, a minute at a time, while the page is up and its window can be seen. */
function useMinute(on: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    let timer = 0
    const tick = () => {
      clearInterval(timer)
      if (document.hidden) return
      setNow((was) => (Date.now() - was > 20_000 ? Date.now() : was))
      timer = window.setInterval(() => setNow(Date.now()), 60_000)
    }
    tick()
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [on])
  return now
}

/**
 * The page's entries. `held`: the pointer or the focus is among them, so none of them moves now.
 * `known` is false until the server has said which chats there are.
 */
export function useHomeEntries(
  on: boolean,
  held: boolean,
  most: number,
): { known: boolean; entries: HomeEntry[] } {
  const summaries = useChats()
  const known = useChatsKnown()
  const wishes = useWishes()
  const places = placed(usePlaces(), wishes)
  const { project } = useWorkspace()
  const minute = useMinute(on)
  const [shown, setShown] = useState<{ ids: string[]; folder: string }>({ ids: [], folder: '' })

  const names = folderNames(places)
  const all = summaries.map((one) => homeChat(shelved(one, wishes), names))
  const folder = project === NO_FOLDER.id ? null : project
  const next = homeOrder(all, { folder, now: minute, most })
  // Another folder chosen is your own doing: the page follows it at once.
  const kept = held && shown.folder === project ? heldOrder(shown.ids, next, all) : null
  const chats = kept ?? next
  if (shown.folder !== project || shown.ids.join() !== chats.map((chat) => chat.id).join())
    setShown({ ids: chats.map((chat) => chat.id), folder: project })
  return { known, entries: entriesOf(chats, minute, folder) }
}
