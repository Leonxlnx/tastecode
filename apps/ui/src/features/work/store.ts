/**
 * What works beside the chats, gathered: the tasks agents left running (tasks.ts), the runs of
 * schedules, and the subagents and workflows of the open chat and of every other one that is at
 * work. The Tasks tab
 * lists it and its count stands beside the tab's name in the panel's menu, so both say the same.
 */
import { useSyncExternalStore } from 'react'
import type { ChatSummary } from '@yolren/contracts'
import { useChats, useCurrentChat, useSideChats } from '../../chat/store'
import { useTasks } from '../../tasks'
import { useSchedules } from '../schedules/schedules'
import { useHelpersOf } from '../subagents/store'
import { gather, scheduledRuns, type Work } from './list'

const CLEARED = 'yolren.tasks.cleared'
const listeners = new Set<() => void>()
let cleared = Number(localStorage.getItem(CLEARED)) || 0

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Takes the subagents that ended off the list; each keeps its row in its chat. */
export function clearHelpers(now = Date.now()) {
  cleared = now
  try {
    localStorage.setItem(CLEARED, String(now))
  } catch {}
  for (const listener of listeners) listener()
}

const isBusy = (chat: ChatSummary) =>
  chat.state === 'running' || chat.state === 'waiting' || (chat.background?.agents ?? 0) > 0

/** `here`: the chat whose ended ones are listed too. `watch`: it is looked at. */
export function useWork(here: string | null, watch = true): Work[] {
  const tasks = useTasks()
  const chats = useChats()
  const side = useSideChats()
  const schedules = useSchedules()
  const before = useSyncExternalStore(subscribe, () => cleared)
  const all = [...chats, ...side]
  const busy = all.filter(isBusy).map((chat) => chat.id)
  const helpers = useHelpersOf(here && !busy.includes(here) ? [here, ...busy] : busy, watch)
  const byId = new Map(all.map((chat) => [chat.id, chat]))
  const runs = scheduledRuns(schedules.list, byId)
  return gather(tasks, helpers, (chat) => byId.get(chat)?.title || 'A chat', runs).filter(
    (one) => one.running || !one.helper || one.end > before,
  )
}

/** How much runs now, in every chat. */
export function useRunningWork(): number {
  return useWork(useCurrentChat()).filter((one) => one.running).length
}
