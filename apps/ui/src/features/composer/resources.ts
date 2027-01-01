/**
 * The skills and MCP servers the chat box's `$` lists (ResourceMenu.tsx), as the
 * engine last read them for an agent and a folder (engine/resources/service.ts, from
 * TasteCode's server). A small store outside React: a list shows at once as last read, and is
 * asked for again behind it (at most every few seconds), as the classic client's menus did
 * (apps/web `composer-inventory.ts`). The engine tells changes unasked.
 *
 * Without a server to ask (a plain browser with no engine) there are none.
 */
import { useSyncExternalStore } from 'react'
import type { ResourceKind, ResourceList } from '@yolren/contracts'
import { host } from '../../host'
import { learn } from './picks'

// Holds the window's state: a hot update would start it over empty.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** How long a list read stays fresh enough not to ask again. */
const FRESH_MS = 8_000

const lists = new Map<string, ResourceList>()
const askedAt = new Map<string, number>()
const listeners = new Set<() => void>()
/** What a plain browser lists: nothing. */
const NONE: Record<ResourceKind, ResourceList> = {
  skills: { cwd: '', agent: '', kind: 'skills', items: [] },
  servers: { cwd: '', agent: '', kind: 'servers', items: [] },
}

const keyOf = (kind: ResourceKind, agent: string, cwd: string, account: string) =>
  `${kind}\u0000${agent}\u0000${cwd}\u0000${account}`

if (host.engine) {
  host.on((message) => {
    if (message.type !== 'resources.list') return
    const { type: _type, ...list } = message
    lists.set(keyOf(list.kind, list.agent, list.cwd, list.account ?? ''), list)
    learn(list)
    for (const listener of listeners) listener()
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Asks the engine for a list, unless it was asked for a moment ago (`again`: also then, after
    something in it was changed from here). `account`: the account of the agent the message goes
    to ('': the one its new chats start on). */
export function askResources(
  kind: ResourceKind,
  cwd: string,
  agent: string,
  account = '',
  again = false,
) {
  if (!host.engine) return
  const key = keyOf(kind, agent, cwd, account)
  if (!again && Date.now() - (askedAt.get(key) ?? -Infinity) < FRESH_MS) return
  askedAt.set(key, Date.now())
  host.send({
    type: 'resources.read',
    cwd,
    kind,
    ...(agent ? { agent } : {}),
    ...(account ? { account } : {}),
  })
}

/** A list as last read; null while it's never been, and always with no engine to ask. */
export const useResources = (kind: ResourceKind, cwd: string, agent: string, account = '') =>
  useSyncExternalStore(subscribe, () =>
    host.engine ? (lists.get(keyOf(kind, agent, cwd, account)) ?? null) : NONE[kind],
  )
