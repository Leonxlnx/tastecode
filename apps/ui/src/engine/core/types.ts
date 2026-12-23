/**
 * What the two halves of the engine share: the chat half (`engine/chat`) and the agents half
 * (`engine/agents`) are written against these and nothing else of each other's.
 *
 * The engine stands in for the desktop host for two families of messages (`chat.*` and
 * `agents.*`): it takes the window's messages and answers with the host's, backed by
 * TasteCode's server.
 */
import type { ClientMessage, HostMessage } from '@yolren/contracts'
import type { Capabilities, ConnectionState, Model, ProviderId, ResultOf, Transport } from './dev'

/** Tells the window something. Never inside the call that asked: a moment later, in order. */
export type Emit = (message: HostMessage) => void

export type ChatClientMessage = Extract<ClientMessage, { type: `chat.${string}` }>
export type AgentsClientMessage = Extract<ClientMessage, { type: `agents.${string}` }>
/** The sidebar's projects and the line to the server (chat/places.ts). */
export type PlacesClientMessage = Extract<
  ClientMessage,
  { type: `places.${string}` | `engine.${string}` }
>

/**
 * The string the window's protocol carries as `ChatSetup.agent`, `Agent.id` and
 * `ChatSummary.agent`: a provider (`codex`, `claude-code`), one of a provider's agents
 * (`acp:<agent>`) or an API connection (`api:<connection>`). Made and read by `sources.ts`.
 */
export type SourceId = string

/** Where a chat runs on the server. `agent`: an ACP agent or a custom harness. */
export type SourceRef = {
  provider: ProviderId
  agent?: string | undefined
  connectionId?: string | undefined
}

/** The line to the server, with what a reconnect means for whoever keeps state. */
export interface Connection {
  readonly transport: Transport
  readonly state: ConnectionState
  request: Transport['request']
  on: Transport['on']
  onState(listener: (state: ConnectionState) => void): () => void
  /**
   * Told after every connection that follows a lost one, and after pushes were missed (a gap
   * in their numbering): the server replays nothing, so what's kept must be read again.
   * Never on the first connection.
   */
  onResync(listener: () => void): () => void
  /** Dials the server. Listeners for its pushes must be on by then. */
  connect(): void
  close(): void
}

export type ServerProject = ResultOf<'projects.list'>['projects'][number]
export type ServerSession = ServerProject['sessions'][number]
export type SessionEntry = { session: ServerSession; project: ServerProject }

/** The server's projects and their chats (`projects.list`), kept current. */
export interface ProjectsStore {
  /** False until the server has said which projects there are. */
  readonly known: boolean
  projects(): readonly ServerProject[]
  session(threadId: string): SessionEntry | undefined
  /** How many lists and list changes the server has sent so far (read or heard). */
  heard(): number
  /** How many of them the list shown has taken in: it is newer than anything noted when
      `heard()` was lower than this, and may be older than anything noted since. */
  shownHeard(): number
  /** The count (as `heard()`) at which this chat's own record last came, in a list read or a
      change that named it; `undefined` while the list has none. */
  arrived(threadId: string): number | undefined
  /** Reads the list again. Calls made while a read is under way share its answer. */
  refresh(): Promise<void>
  /** A change of ours, shown until the server's list says the same. */
  patch(threadId: string, change: Partial<ServerSession>): void
  /** A chat of ours that's gone: left out even if a list on its way still has it; or
      (`back`) one the server didn't let go after all. */
  remove(threadId: string, back?: boolean): void
  /** A change of ours that the server turned down: what it says is shown again. */
  unpatch(threadId: string, key: keyof ServerSession): void
  /** A change of ours to a project (its name, its pin), shown until the server says the same. */
  patchProject(path: string, change: Partial<Pick<ServerProject, 'name' | 'pinned'>>): void
  /** A project of ours that's gone (with its chats), or (`back`) one whose removal was
      turned down. */
  removeProject(path: string, back?: boolean): void
  subscribe(listener: () => void): () => void
}

/** A source as the engine knows it: what it's called, whether it can run, what it can do. */
export type Source = {
  id: SourceId
  ref: SourceRef
  name: string
  /** null: still looking for it. */
  installed: boolean | null
  version?: string | undefined
  auth: 'authenticated' | 'unauthenticated' | 'unknown'
  /** Undefined: it hasn't said yet. Until it does, nothing it might not do is offered. */
  capabilities: Capabilities | undefined
  models: readonly Model[]
  modelsState: 'loading' | 'ready' | 'failed'
}

/** The sources there are (providers, their agents, API connections), kept current. */
export interface RosterStore {
  /** False until the server has said which providers there are. */
  readonly known: boolean
  sources(): readonly Source[]
  source(id: SourceId): Source | undefined
  /** What a new chat runs on when the window names nothing that can run. */
  defaults(): { source: SourceId; model: string; effort?: string | undefined } | undefined
  /** The account a provider's new chats start on; undefined: its own (default) account. */
  activeAccount(provider: ProviderId): string | undefined
  subscribe(listener: () => void): () => void
}

/** Something the engine keeps between runs (localStorage in the page, a map in tests). */
export type Kept = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  /** Hear the key another window of the app wrote; null when everything may have changed. */
  onWritten?(listener: (key: string | null) => void): void
}
