/**
 * Setting the agents up, as the engine reports it (`agents.setup`): which agents are listed
 * and which could be, installs and updates under way, newer releases, whether agents may start
 * sub-agents on other agents, API connections, and account folders found on this computer. A
 * small store outside React, read with useSetup(); asked for only once something shows it, so
 * the slow reads (release pages, account folders) wait for Settings or the welcome.
 *
 * Only TasteCode's server has these: without the engine (a plain browser's demo) the store
 * stays unknown and every control that needs it stays away.
 */
import { useSyncExternalStore } from 'react'
import type { AgentId, AgentsSetup, ApiConnection } from '@yolren/contracts'
import { markOf } from '../../brands'
import { warmMarks } from '../../engine/agents/logos'
import { host } from '../../host'

// Holds the window's state: a hot update would start it over empty. Reload instead.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

const EMPTY: AgentsSetup = {
  known: false,
  roster: [],
  runs: [],
  updates: [],
  connections: null,
  found: [],
}

let state: AgentsSetup = EMPTY
let watching = false
const listeners = new Set<() => void>()
/** Asks waiting for their `agents.done`, by id. */
const waiting = new Map<string, (error: string | undefined) => void>()

if (host.engine) {
  // Marks without a picture are drawn before the agents wearing them are shown (as agents.ts
  // does), in order, so an older state never lands last.
  let shown = Promise.resolve()
  host.on((message) => {
    if (message.type === 'agents.setup') {
      const setup = message.setup
      shown = shown
        .then(() =>
          warmMarks(setup.roster.map((one) => one.logo ?? '').filter((key) => !markOf(key))),
        )
        .catch(() => {
          // Not drawn: those agents go without a mark.
        })
        .then(() => {
          state = setup
          for (const listener of listeners) listener()
        })
    } else if (message.type === 'agents.done') {
      waiting.get(message.id)?.(message.ok ? undefined : (message.error ?? ''))
      waiting.delete(message.id)
    }
  })
}

function subscribe(listener: () => void) {
  if (host.engine && !watching) {
    watching = true
    host.send({ type: 'agents.setup.watch' })
  }
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useSetup = () => useSyncExternalStore(subscribe, () => state)

/** Whether this window can set agents up at all (TasteCode's server through the engine). */
export const canSetUp = () => host.engine

let asks = 0
/** Sends an ask that's answered by `agents.done`: resolves with the error, if any. */
function ask(make: (id: string) => Parameters<typeof host.send>[0]): Promise<string | undefined> {
  const id = `setup-${++asks}`
  return new Promise((resolve) => {
    waiting.set(id, resolve)
    host.send(make(id))
  })
}

export const listAgent = (agent: AgentId, on: boolean) =>
  host.send({ type: 'agents.list', agent, on })
export const installAgent = (agent: AgentId) => host.send({ type: 'agents.install', agent })
export const updateAgent = (agent: AgentId) => host.send({ type: 'agents.update', agent })
export const stopRun = (agent: AgentId, forget = false) =>
  host.send({ type: 'agents.stopRun', agent, ...(forget ? { forget } : {}) })
export const checkUpdates = () => host.send({ type: 'agents.checkUpdates' })
export const allowHelpers = (on: boolean) => host.send({ type: 'agents.helpers', on })
export const allowHelperAccounts = (on: boolean) => host.send({ type: 'agents.helperAccounts', on })
export const letHelpersGoOn = (on: boolean) => host.send({ type: 'agents.helpersGoOn', on })
export const setReplyFirst = (on: boolean) => host.send({ type: 'agents.replyFirst', on })
export const hideModels = (keys: string[], hidden: boolean) =>
  host.send({ type: 'agents.hide', keys, hidden })

export const saveConnection = (
  connection: Omit<ApiConnection, 'keySaved' | 'problem'>,
  key?: string,
) => ask((id) => ({ type: 'agents.connection', id, connection, ...(key ? { key } : {}) }))
export const dropConnection = (connection: string) =>
  ask((id) => ({ type: 'agents.dropConnection', id, connection }))
/** An agent of your own, by the command that starts it: kept once it has answered. */
export const addOwnAgent = (name: string, command: string, left?: AbortSignal) =>
  ask((id) => {
    left?.addEventListener('abort', () => host.send({ type: 'agents.leaveOwn', id }))
    return { type: 'agents.addOwn', id, name, command }
  })
export const dropOwnAgent = (agent: AgentId) => ask((id) => ({ type: 'agents.dropOwn', id, agent }))
export const renameAccount = (agent: AgentId, account: string, name: string) =>
  ask((id) => ({ type: 'agents.rename', id, agent, account, name }))
export const adoptAccount = (agent: AgentId, home: string, name: string) =>
  ask((id) => ({ type: 'agents.adopt', id, agent, home, name }))
