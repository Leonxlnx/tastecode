/**
 * Which of your agents' models is asked for what stands over the box, a drawing or words (quiet.ts).
 * It is the one new chats start on until you choose another one here, and that choice is this
 * page's own: new chats go on starting on theirs.
 */
import { useMemo, useSyncExternalStore } from 'react'
import { agentOf, modelById, modelKey, parseModelKey, type Entry } from '../../models'
import { agentsNow, useAgents } from '../../agents'
import { newSetup, runs } from '../../chat/outgoing'
import { fixedNow, startOn, useFixed } from '../defaults/fixed'

const KEY = 'yolren.home.model'

/** As the ones that made or are making something keep it. */
export interface Who {
  /** The model picker's key for it. */
  model: string
  name: string
}

const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}

export function pickedModel(): string {
  try {
    return localStorage.getItem(KEY) ?? ''
  } catch {
    return ''
  }
}

export function pickModel(id: string) {
  try {
    localStorage.setItem(KEY, id)
  } catch {
    // Then it stays the one new chats start on.
  }
  tell()
}

/** The one that would be asked now; none as long as no agent is there to be asked. */
export function whoIsAsked(
  picked = pickedModel(),
  roster = agentsNow(),
  fixed = fixedNow(),
): Entry | undefined {
  // One that was signed out or is no longer listed is not asked, and none in its name.
  const there = !!picked && modelById(picked).id === picked && !!runs(picked)
  const own = newSetup(there ? picked : startOn(roster, fixed))
  return own.agent ? modelById(modelKey(own.agent, own.model)) : undefined
}

export const whoOf = (entry: Entry | undefined): Who | undefined =>
  entry && { model: entry.id, name: entry.name }

/** The agent a kept model is of. */
export const agentIn = (who: Who | undefined) => (who ? parseModelKey(who.model)?.agent : undefined)

/** Whether it can look at a picture; as long as its agent hasn't said it can't, it can. */
export const seesPictures = (entry: Entry | undefined) =>
  !entry || agentOf(entry.provider.id)?.can?.images !== false

export function useWhoIsAsked(): Entry | undefined {
  const picked = useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }, pickedModel)
  const roster = useAgents()
  const fixed = useFixed()
  return useMemo(() => whoIsAsked(picked, roster, fixed), [picked, roster, fixed])
}

// Another window of the app chose another one.
if (typeof addEventListener === 'function')
  addEventListener('storage', (e) => {
    if (e.key === KEY) tell()
  })
