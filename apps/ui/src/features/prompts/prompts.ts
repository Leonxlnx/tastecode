/**
 * Saved prompts as the window knows them: a small store outside React, read with usePrompts(),
 * fed by the engine's `prompts.state` (engine/prompts/service.ts). Asked for the first time
 * when something reads it. In the chat box's `/` menu each is a command of its own whose text
 * goes into the box; it is never sent by itself.
 */
import { useSyncExternalStore } from 'react'
import type { ChatCommand, PromptsState, SavedPrompt } from '@yolren/contracts'
import { host } from '../../host'

// Holds the window's state: a hot update would start it over empty and never ask again.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

let state: PromptsState = { known: !host.engine, available: Boolean(host.engine), list: [] }
let commands: ChatCommand[] = []
let watching = false
const listeners = new Set<() => void>()

/** The name as it is typed after the slash: one word of letters and digits. */
export const typedName = (name: string) =>
  name
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '') || 'prompt'

/** The saved prompts as commands of the `/` menu, two of one name told apart by a number. */
export function promptCommands(list: readonly SavedPrompt[]): ChatCommand[] {
  const taken = new Set<string>()
  return list.map((prompt) => {
    const base = typedName(prompt.name)
    let name = base
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${base}-${n}`
    taken.add(name.toLowerCase())
    const start = prompt.text.slice(0, 240)
    const description = start.length < prompt.text.length ? `${start.trimEnd()}…` : start
    return { name, description, own: true, text: prompt.text }
  })
}

if (host.engine) {
  host.on((message) => {
    if (message.type !== 'prompts.state') return
    if (message.prompts.list !== state.list) commands = promptCommands(message.prompts.list)
    state = message.prompts
    for (const listener of listeners) listener()
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  if (!watching && host.engine) {
    watching = true
    host.send({ type: 'prompts.watch' })
  }
  return () => void listeners.delete(listener)
}

export const usePrompts = () => useSyncExternalStore(subscribe, () => state)
export const usePromptCommands = () => useSyncExternalStore(subscribe, () => commands)

export const savePrompt = (prompt: { id?: string; name: string; text: string }) =>
  host.send({ type: 'prompts.save', prompt })
export const removePrompt = (id: string) => host.send({ type: 'prompts.remove', id })
