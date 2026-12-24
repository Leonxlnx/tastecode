/**
 * The chats other agents saved on this computer, as the window knows them: a small store
 * outside React, read with useImports(), fed by the engine's `imports.state`
 * (engine/imports/service.ts), which answers from TasteCode's server. Asked for the first time
 * when something reads it, so a window that never offers an import never scans.
 *
 * Also what the list is made of (`offerOf`): the chats that can still be brought in, by folder
 * and by source, newest folder first. Archived chats and chats already here are left out.
 */
import { useSyncExternalStore } from 'react'
import type { ImportChat, ImportFolder, ImportsState, ImportSource } from '@yolren/contracts'
import { host } from '../../host'

// Holds the window's state: a hot update would start it over empty and never ask again.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

const NOTHING: ImportsState = { known: false, scanning: false, sources: [], chats: [], folders: [] }

let state: ImportsState = host.engine ? NOTHING : { ...NOTHING, known: true }
let watching = false
const listeners = new Set<() => void>()

if (host.engine) {
  host.on((message) => {
    if (message.type !== 'imports.state') return
    state = message.imports
    for (const listener of listeners) listener()
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  if (!watching && host.engine) {
    watching = true
    host.send({ type: 'imports.watch' })
  }
  return () => void listeners.delete(listener)
}

export const useImports = () => useSyncExternalStore(subscribe, () => state)

export const scanImports = () => host.send({ type: 'imports.scan' })
export const startImport = (chats: string[]) => host.send({ type: 'imports.start', chats })
export const importT3Workspace = () =>
  host.send({ type: 'imports.workspace', workspace: 't3-code' })
export const t3Workspace = (imports: ImportsState) =>
  imports.sources.find((source) => source.id === 't3-code')?.workspace
export const stopImport = () => host.send({ type: 'imports.stop' })

/** The search is under way. One that failed isn't: it says why, and Try again asks anew. */
export const stillLooking = (imports: Pick<ImportsState, 'known' | 'scanning' | 'failed'>) =>
  imports.scanning || (!imports.known && !imports.failed)

/** Whether a source hasn't said yet what it has. A read that fails ends the search under way
    (`scanning`), not the listing of a source that was still at it. */
export const stillListing = (imports: Pick<ImportsState, 'scanning' | 'sources'>) =>
  imports.scanning || imports.sources.some((source) => source.state === 'scanning')

/** A source's chats in one folder. */
export type SourceCount = { source: ImportSource; count: number }

export type OfferFolder = {
  folder: ImportFolder
  chats: ImportChat[]
  /** By source, most chats first. */
  sources: SourceCount[]
  updatedAt: number
}

export type Offer = {
  folders: OfferFolder[]
  /** Every source with chats to bring in, most chats first. */
  sources: SourceCount[]
  total: number
  /** Archived chats that are left out. */
  archived: number
}

const bySize = (a: SourceCount, b: SourceCount) =>
  b.count - a.count || a.source.name.localeCompare(b.source.name)

function counted(chats: readonly ImportChat[], sources: Map<string, ImportSource>): SourceCount[] {
  const counts = new Map<string, number>()
  for (const chat of chats) counts.set(chat.source, (counts.get(chat.source) ?? 0) + 1)
  return [...counts]
    .map(([id, count]) => ({ source: sources.get(id) ?? { id, name: id, state: 'ready' }, count }))
    .sort(bySize)
}

/** What can still be brought in, folder by folder. */
export function offerOf(imports: Pick<ImportsState, 'chats' | 'folders' | 'sources'>): Offer {
  const sources = new Map(imports.sources.map((source) => [source.id, source]))
  const folders = new Map(imports.folders.map((folder) => [folder.path, folder]))
  const byFolder = new Map<string, ImportChat[]>()
  let archived = 0
  for (const chat of imports.chats) {
    if (chat.imported) continue
    if (chat.archived) {
      archived += 1
      continue
    }
    const list = byFolder.get(chat.folder)
    if (list) list.push(chat)
    else byFolder.set(chat.folder, [chat])
  }
  const list: OfferFolder[] = [...byFolder].map(([path, chats]) => ({
    folder: folders.get(path) ?? {
      path,
      name: path,
      label: path,
      isProject: false,
      missing: false,
    },
    chats,
    sources: counted(chats, sources),
    updatedAt: Math.max(...chats.map((chat) => chat.updatedAt)),
  }))
  list.sort((a, b) => b.updatedAt - a.updatedAt || a.folder.path.localeCompare(b.folder.path))
  const all = list.flatMap((folder) => folder.chats)
  return { folders: list, sources: counted(all, sources), total: all.length, archived }
}

/** Whether the search is done and there is nothing to bring in. One that failed isn't done,
    whatever an earlier answer listed. */
export const foundNone = (imports: ImportsState) =>
  imports.known &&
  !imports.failed &&
  !stillListing(imports) &&
  !t3Workspace(imports) &&
  offerOf(imports).total === 0

/** "12 Claude Code and 3 Codex", "12 Claude Code, 3 Codex and 1 OpenCode". */
export function countsOf(sources: readonly SourceCount[]): string {
  // Grouped as the picker writes its counts ("1,524").
  const parts = sources.map(
    ({ source, count }) => `${count.toLocaleString('en-US')} ${source.name}`,
  )
  return parts.length < 2
    ? (parts[0] ?? '')
    : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
}
