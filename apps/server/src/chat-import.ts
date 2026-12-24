import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import type {
  ChatImportChat,
  ChatImportFolder,
  ChatImportJob,
  ChatImportScan,
  ChatImportSource,
  DomainEvent,
  ProviderHistorySession,
  ProviderId,
} from '@harness/contracts'
import { withKeptPictures } from './imported-pictures.js'
import {
  importedEvents,
  folderKey,
  ProjectFolders,
  savedFolder,
  type ProviderHistory,
} from './provider-history.js'
import type { Store } from './store.js'

/** A chat another app saved, in the shape provider history already uses. */
export type SavedChat = ProviderHistorySession & {
  /** The provider that continues it. */
  provider: ProviderId
  /** The session this chat runs on in that provider's own history, when it has one. */
  nativeSession?: string
  /**
   * Underlying provider sessions spanned by a multi-session chat (e.g. a chat that switched
   * agents or had a context handoff). Such chats are copied whole from the reader rather than
   * adopting a single partial provider session, while suppressing all underlying sessions from
   * the scan list to avoid duplicates.
   */
  mergedSessions?: ReadonlyArray<{ provider: ProviderId; sessionId: string }>
  /** That provider can resume `id` itself, so the chat needs no copy of its context. */
  resumes?: boolean
}

/** An app's own store of chats. A reader only ever reads it. */
export type ChatImportReader = {
  id: string
  name: string
  /** Set when the app is also a provider, for its mark. */
  provider?: ProviderId
  /** Whether the app's store is on this computer at all. */
  present(): boolean
  list(): Promise<SavedChat[]>
  read(chat: SavedChat): Promise<DomainEvent[]>
}

/** Where a listed chat comes from: a provider's saved session, an app's own copy, or both. */
type Listed = {
  chat: ChatImportChat
  session?: ProviderHistorySession
  saved?: SavedChat
  reader?: ChatImportReader
}

type Dependencies = {
  store: Store
  history(): Promise<ProviderHistory>
  /** Names of the providers whose saved sessions provider history reads. */
  providerNames: ReadonlyMap<ProviderId, string>
  /** Providers whose saved sessions TasteCode cannot reopen: their chats go on as copies. */
  copiedProviders?: ReadonlySet<ProviderId>
  /** Whether this build offers a provider (provider-edition.ts). Absent: every one. A release
      build lists no chats of the agents it leaves out, so it never offers to bring them in. */
  offered?(provider: ProviderId): boolean
  readers: readonly ChatImportReader[]
  /** Where the pictures of saved prompts are kept. Absent: they stay in the chat's rows. */
  attachmentsDir?: string
  changed(threadIds: string[]): void
  progress(job: ChatImportJob): void
  log(message: string): void
}

/** How often a running import reports. Each report repaints a progress bar. */
const REPORT_EVERY_MS = 120

/** How many chats that could not be imported a job names; `failed` counts them all. */
const FAILED_NAMED = 50

export function importedThreadId(sourceId: string, chatId: string): string {
  return `imported:${sourceId}:${chatId}`
}

/**
 * Lists what other apps saved on this computer and turns chosen chats into
 * chats here. Nothing it reads is written to. A chat a provider can pick up
 * joins provider history, so it stays one conversation; any other chat is
 * copied, and its next prompt hands the transcript to a new session.
 */
export class ChatImportService {
  #listed = new Map<string, Listed>()
  #job: ChatImportJob | undefined
  #closed = false
  /** Set by stop(): the import under way ends after the chat it is on. */
  #stopping = false

  constructor(private deps: Dependencies) {}

  async scan(): Promise<ChatImportScan> {
    const { store } = this.deps
    const history = await this.deps.history().catch(() => undefined)
    const sources: ChatImportSource[] = []
    const listed = new Map<string, Listed>()
    // One string per folder, the first spelling seen, so the list groups it once and an
    // import adds it as one project, however each app spelled it.
    const spellings = new Map<string, string>()
    const fileUnder = (folder: string) => {
      const key = folderKey(folder)
      const known = spellings.get(key)
      if (known !== undefined) return known
      const spelled = savedFolder(folder)
      spellings.set(key, spelled)
      return spelled
    }
    const saved = new Map<ProviderId, Map<string, ProviderHistorySession>>()
    const offered = (provider: ProviderId) => this.deps.offered?.(provider) ?? true
    for (const [provider, name] of this.deps.providerNames) {
      if (!offered(provider)) continue
      const sessions = history?.providers().includes(provider)
        ? history.savedSessions(provider)
        : undefined
      if (!sessions) {
        const unavailable = !history || history.listFailed(provider)
        sources.push({ id: provider, name, provider, state: unavailable ? 'failed' : 'scanning' })
        continue
      }
      if (sessions.length) sources.push({ id: provider, name, provider, state: 'ready' })
      saved.set(provider, new Map(sessions.map(({ session }) => [session.id, session])))
      for (const { session, imported } of sessions) {
        listed.set(`${provider}:${session.id}`, {
          session,
          chat: {
            id: `${provider}:${session.id}`,
            source: provider,
            title: session.title,
            folder: fileUnder(session.workspacePath),
            provider,
            createdAt: session.createdAt,
            updatedAt: session.updatedAt,
            continuation: this.deps.copiedProviders?.has(provider) ? 'copy' : 'session',
            imported,
            ...(session.archived ? { archived: true } : {}),
          },
        })
      }
    }
    for (const reader of this.deps.readers) {
      if (!reader.present()) continue
      const base = { id: reader.id, name: reader.name }
      const named = reader.provider ? { ...base, provider: reader.provider } : base
      const chats = await reader.list().catch(() => {
        // Never log what a malformed store held.
        this.deps.log(`${reader.name} chats could not be listed`)
        return undefined
      })
      if (!chats) {
        sources.push({ ...named, state: 'failed' })
        continue
      }
      const kept = chats.filter((found) => offered(found.provider))
      if (kept.length) sources.push({ ...named, state: 'ready' })
      for (const found of kept) {
        const saved_ = { ...found, workspacePath: fileUnder(found.workspacePath) }
        const id = `${reader.id}:${saved_.id}`
        const isMultiSession = (saved_.mergedSessions?.length ?? 0) > 0
        const mirrored = saved_.nativeSession
          ? `${saved_.provider}:${saved_.nativeSession}`
          : undefined
        const native = mirrored ? listed.get(mirrored) : undefined
        if (native) listed.delete(mirrored!)
        const alsoIn = new Set<ProviderId>()
        if (native) alsoIn.add(saved_.provider)
        for (const merged of saved_.mergedSessions ?? []) {
          const key = `${merged.provider}:${merged.sessionId}`
          if (listed.delete(key)) alsoIn.add(merged.provider)
        }
        // A session that ran in a checkout of its own cannot resume from the project folder,
        // and a chat that spanned multiple provider sessions must be copied whole from the reader.
        const sameFolder =
          !isMultiSession &&
          native?.session !== undefined &&
          samePath(native.session.workspacePath, saved_.workspacePath)
        listed.set(id, {
          saved: saved_,
          reader,
          ...(sameFolder ? { session: native.session! } : {}),
          chat: {
            id,
            source: reader.id,
            ...(alsoIn.size ? { alsoIn: [...alsoIn] } : {}),
            title: saved_.title,
            folder: saved_.workspacePath,
            provider: saved_.provider,
            createdAt: saved_.createdAt,
            updatedAt: saved_.updatedAt,
            continuation: sameFolder || saved_.resumes ? 'session' : 'copy',
            imported:
              store.hasImportedChat(importedThreadId(reader.id, saved_.id)) ||
              (!isMultiSession && (native?.chat.imported ?? false)),
            ...(saved_.archived ? { archived: true } : {}),
          },
        })
      }
    }
    this.#listed = listed
    const chats = [...listed.values()].map(({ chat }) => chat)
    return {
      sources,
      chats,
      folders: folderList(store, chats),
      ...(this.#job ? { job: this.#job } : {}),
    }
  }

  start(ids: readonly string[]): ChatImportJob {
    if (this.#job?.state === 'running') throw new Error('An import is already running.')
    const chosen = [...new Set(ids)].flatMap((id) => {
      const listed = this.#listed.get(id)
      return listed && !listed.chat.imported ? [listed] : []
    })
    if (!chosen.length) throw new Error('Those chats are no longer listed. Scan again.')
    const job: ChatImportJob = {
      state: 'running',
      done: 0,
      total: chosen.length,
      imported: 0,
      failed: 0,
      projects: [],
    }
    this.#job = job
    this.#stopping = false
    void this.#run(chosen, job)
    return { ...job }
  }

  /** Stops the import under way after the chat it is on; what came in stays. */
  stop(): ChatImportJob | null {
    if (this.#job?.state !== 'running') return null
    this.#stopping = true
    return { ...this.#job }
  }

  close(): void {
    this.#closed = true
  }

  async #run(chosen: Listed[], job: ChatImportJob): Promise<void> {
    try {
      const history = await this.deps.history()
      // A folder that becomes a project must not bring in what was left unchosen,
      // and only a finished scan can say what was saved in it.
      await Promise.all(history.providers().map((provider) => history.scanned(provider)))
      this.#adoptFolders(chosen, job, history)
      let reported = Date.now()
      let newest = -Infinity
      for (const listed of chosen) {
        if (this.#closed) break
        if (this.#stopping) {
          job.stopped = true
          break
        }
        try {
          const thread = await this.#importChat(listed, history)
          job.imported += 1
          if (listed.chat.updatedAt > newest) {
            newest = listed.chat.updatedAt
            job.thread = thread
          }
        } catch (error) {
          job.failed += 1
          // Named, so a person can tell which ones stayed out; the count goes on past the list.
          if ((job.failedChats ??= []).length < FAILED_NAMED)
            job.failedChats.push({ id: listed.chat.id, title: listed.chat.title })
          this.deps.log(`a ${listed.chat.source} chat could not be imported: ${describe(error)}`)
        }
        job.done += 1
        if (Date.now() - reported >= REPORT_EVERY_MS) {
          reported = Date.now()
          this.deps.progress({ ...job })
        }
        // A large import must not hold every open chat's streaming behind it.
        await nextTurn()
      }
    } catch (error) {
      job.failed += job.total - job.done
      job.done = job.total
      this.deps.log(`chat import stopped: ${describe(error)}`)
    }
    if (job.stopped) this.#dropEmptyProjects(job)
    job.state = 'finished'
    this.deps.progress({ ...job })
  }

  /**
   * A stop leaves folders made projects up front that got no chat before it: they would sit in
   * the sidebar as empty projects. Those are taken away again; a later import adds them anew.
   */
  #dropEmptyProjects(job: ChatImportJob): void {
    const { store } = this.deps
    const empty = job.projects.filter((folder) => store.threads(folder).length === 0)
    if (!empty.length) return
    for (const folder of empty) store.removeProject(folder)
    job.projects = job.projects.filter((folder) => !empty.includes(folder))
    this.deps.changed([])
  }

  /** Runs in one turn, so a scan never sees a new project before its hold-backs. */
  #adoptFolders(chosen: Listed[], job: ChatImportJob, history: ProviderHistory): void {
    const { store } = this.deps
    const folders = new ProjectFolders(store)
    const added = new Set<string>()
    for (const { chat } of chosen) {
      if (folders.project(chat.folder) !== undefined || added.has(chat.folder)) continue
      added.add(chat.folder)
    }
    const chosenSessions = new Set(chosen.flatMap(({ session }) => (session ? [session.id] : [])))
    for (const folder of added) store.addProject(folder)
    job.projects = [...added]
    // Asked again, so a session saved with another spelling of a new folder counts too.
    const projects = new ProjectFolders(store)
    for (const provider of history.providers()) {
      for (const { session, imported } of history.savedSessions(provider) ?? []) {
        if (imported || chosenSessions.has(session.id)) continue
        if (added.has(projects.project(session.workspacePath) ?? '')) {
          history.holdBack(provider, session)
        }
      }
    }
  }

  async #importChat(
    { chat, session, saved, reader }: Listed,
    history: ProviderHistory,
  ): Promise<string> {
    const { store } = this.deps
    const projectPath = new ProjectFolders(store).project(chat.folder) ?? chat.folder
    if (session) {
      const { threadId, created } = history.adopt(
        chat.provider,
        session,
        projectPath,
        saved ? chat.title : undefined,
      )
      try {
        // Read now, so a transcript that cannot be read fails here and not on opening.
        await history.load(threadId)
      } catch (error) {
        // A list from an earlier scan can offer a session that became a chat since.
        // That chat, and what it holds, is not this import's to remove.
        if (created) store.deleteThread(threadId)
        throw error
      }
      this.deps.changed([threadId])
      return threadId
    }
    if (!saved || !reader) throw new Error('This chat has no readable source.')
    const threadId = importedThreadId(reader.id, saved.id)
    if (store.hasImportedChat(threadId)) return threadId
    const entries = await withKeptPictures(
      importedEvents(await reader.read(saved), threadId, []),
      this.deps.attachmentsDir,
      this.deps.log,
    )
    if (!entries.length) throw new Error('This chat has nothing to import.')
    store.addImportedThread(
      threadId,
      saved.provider,
      {
        title: saved.title,
        projectPath,
        createdAt: saved.createdAt,
        updatedAt: saved.updatedAt,
        archived: saved.archived,
        revision: saved.revision,
        ...(saved.resumes ? { providerSessionId: saved.id } : {}),
      },
      entries,
    )
    this.deps.changed([threadId])
    return threadId
  }
}

function folderList(store: Store, chats: ChatImportChat[]): ChatImportFolder[] {
  const projects = new ProjectFolders(store)
  const folders = new Map<string, ChatImportFolder>()
  for (const { folder } of chats) {
    if (folders.has(folder)) continue
    folders.set(folder, {
      path: folder,
      name: path.basename(folder) || folder,
      label: folderLabel(folder),
      isProject: projects.project(folder) !== undefined,
      missing: !existsSync(folder),
    })
  }
  return [...folders.values()]
}

function folderLabel(folder: string, home = os.homedir()): string {
  const relative = path.relative(home, folder)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return folder
  return path.join('~', relative)
}

function samePath(left: string, right: string): boolean {
  return folderKey(left) === folderKey(right)
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
