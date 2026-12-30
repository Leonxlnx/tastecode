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
  ThreadSettings,
} from '@harness/contracts'
import { withKeptPictures } from './imported-pictures.js'
import {
  importedEventsInSlices,
  folderKey,
  ProjectFolders,
  savedFolder,
  type ProviderHistory,
} from './provider-history.js'
import type { SavedPrompt, Store } from './store.js'

/** A chat another app saved, in the shape provider history already uses. */
export type SavedChat = ProviderHistorySession & {
  /** The provider that continues it. */
  provider: ProviderId
  agent?: string
  pinOrder?: string
  archivedAt?: number | undefined
  /** When the app last wrote the chat, which can be long after its last message. */
  touchedAt?: number
  /** When its last message was begun, to tell whether an imported copy has it. */
  lastMessageAt?: number
  settings?: Pick<ThreadSettings, 'model' | 'effort' | 'serviceTier'>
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

export type SavedProject = {
  path: string
  name: string
  createdAt: number | undefined
  pinned: boolean
  archivedAt: number | undefined
}

/** An app's own store of chats. A reader only ever reads it. */
export type ChatImportReader = {
  id: string
  name: string
  /** Set when the app is also a provider, for its mark. */
  provider?: ProviderId
  /** Whether the app's store is on this computer at all. */
  present(): boolean
  /** An independent project list can include folders with no chats. */
  projects?(): SavedProject[]
  list(): Promise<SavedChat[]>
  read(chat: SavedChat): Promise<DomainEvent[]>
}

/** Where a listed chat comes from: a provider's saved session, an app's own copy, or both. */
type Listed = {
  chat: ChatImportChat
  session?: ProviderHistorySession
  saved?: SavedChat
  reader?: ChatImportReader
  project?: SavedProject
  existing?: string
}

type Workspace = { projects: Map<string, SavedProject>; chats: Listed[] }

type Dependencies = {
  store: Store
  history(): Promise<ProviderHistory>
  /** Names of the providers whose saved sessions provider history reads. */
  providerNames: ReadonlyMap<ProviderId, string>
  /** Providers whose saved sessions TasteCode cannot reopen: their chats go on as copies. */
  copiedProviders?: ReadonlySet<ProviderId>
  /** The selective picker lists offered agents. A workspace can also include read-only copies. */
  offered?(provider: ProviderId): boolean
  readers: readonly ChatImportReader[]
  /** Where the pictures of saved prompts are kept. Absent: they stay in the chat's rows. */
  attachmentsDir?: string
  /** A chat with a turn under way, or a prompt on its way, is left as it is. */
  isBusy?(threadId: string): boolean
  /** Deletes a chat as a user would: its saved session stays on disk and out of the list. */
  remove?(threadId: string): Promise<void>
  changed(threadIds: string[]): void
  progress(job: ChatImportJob): void
  log(message: string): void
}

/** How often a running import reports. Each report repaints a progress bar. */
const REPORT_EVERY_MS = 120

/** What a message says in place of a file that could not be copied, before its name. */
export const UNAVAILABLE_ATTACHMENT = '[Attachment unavailable:'
/** Prompts this close together are one, whatever words each app saved for it. */
const SENT_AS_ONE_MS = 5_000
/** How far apart two apps may date the same message. */
const SAME_MESSAGE_MS = 60_000

/** A prompt this long is the same one in both apps by its words alone; "go on" is not. */
const TELLING_CHARACTERS = 24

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
  #workspaces = new Map<string, Workspace>()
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
    const workspaces = new Map<string, Workspace>()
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
      for (const { session, imported, threadId } of sessions) {
        listed.set(`${provider}:${session.id}`, {
          session,
          ...(threadId ? { existing: threadId } : {}),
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
      const catalog = await reader
        .list()
        .then((chats) => ({ chats, projects: reader.projects?.() }))
        .catch(() => {
          // Never log what a malformed store held.
          this.deps.log(`${reader.name} chats could not be listed`)
          return undefined
        })
      if (!catalog) {
        sources.push({ ...named, state: 'failed' })
        continue
      }
      const { chats, projects } = catalog
      const workspace: Workspace = { projects: new Map(), chats: [] }
      for (const project of projects ?? []) {
        const folder = fileUnder(project.path)
        const previous = workspace.projects.get(folder)
        workspace.projects.set(folder, {
          ...project,
          path: folder,
          pinned: project.pinned || !!previous?.pinned,
        })
      }
      for (const found of chats) {
        const supported = offered(found.provider)
        if (!supported && !projects) continue
        const folder = fileUnder(found.workspacePath)
        const project = workspace.projects.get(folder)
        const saved = {
          ...found,
          workspacePath: folder,
          ...(project?.archivedAt !== undefined
            ? { archived: true, archivedAt: found.archivedAt ?? project.archivedAt }
            : {}),
        }
        const id = `${reader.id}:${saved.id}`
        const isMultiSession = (saved.mergedSessions?.length ?? 0) > 0
        const mirrored = saved.nativeSession
          ? `${saved.provider}:${saved.nativeSession}`
          : undefined
        const native = mirrored ? listed.get(mirrored) : undefined
        if (native) listed.delete(mirrored!)
        const alsoIn = new Set<ProviderId>()
        if (native) alsoIn.add(saved.provider)
        for (const merged of saved.mergedSessions ?? []) {
          const key = `${merged.provider}:${merged.sessionId}`
          if (listed.delete(key)) alsoIn.add(merged.provider)
        }
        // A session that ran in a checkout of its own cannot resume from the project folder,
        // and a chat that spanned multiple provider sessions must be copied whole from the reader.
        const sameFolder =
          !isMultiSession &&
          native?.session !== undefined &&
          !native.session.archived &&
          samePath(native.session.workspacePath, saved.workspacePath)
        const existing = this.#existing(reader.id, saved, native?.existing)
        const row: Listed = {
          saved: saved,
          ...(project ? { project } : {}),
          ...(existing ? { existing } : {}),
          reader,
          ...(sameFolder ? { session: native.session! } : {}),
          chat: {
            id,
            source: reader.id,
            ...(alsoIn.size ? { alsoIn: [...alsoIn] } : {}),
            title: saved.title,
            folder: saved.workspacePath,
            provider: saved.provider,
            createdAt: saved.createdAt,
            updatedAt: saved.updatedAt,
            continuation: sameFolder || saved.resumes ? 'session' : 'copy',
            imported: !!existing,
            ...(saved.pinOrder ? { pinned: true } : {}),
            ...(saved.archived ? { archived: true } : {}),
          },
        }
        if (supported) listed.set(id, row)
        workspace.chats.push(row)
      }
      if (projects) workspaces.set(reader.id, workspace)
      if (workspace.chats.length || workspace.projects.size)
        sources.push({
          ...named,
          state: 'ready',
          ...(projects
            ? {
                workspace: {
                  projects: workspace.projects.size,
                  chats: workspace.chats.length,
                  pinned: workspace.chats.filter(({ chat }) => chat.pinned).length,
                  archived: workspace.chats.filter(({ chat }) => chat.archived).length,
                  unavailable: workspace.chats.filter(({ chat }) => !offered(chat.provider)).length,
                },
              }
            : {}),
        })
    }
    this.#workspaces = workspaces
    this.#listed = listed
    const chats = [...listed.values()].map(({ chat }) => chat)
    return {
      sources,
      chats,
      folders: folderList(store, chats, workspaces),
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
    return this.#start(chosen)
  }

  /** Only the server's last scan can supply project paths, never the request. */
  startWorkspace(source: string): ChatImportJob {
    if (this.#job?.state === 'running') throw new Error('An import is already running.')
    const workspace = this.#workspaces.get(source)
    if (!workspace || (!workspace.projects.size && !workspace.chats.length))
      throw new Error('This workspace is no longer listed. Scan again.')
    // Newest first, so the chats in use are there while the rest still come in. Chosen chats
    // keep the order they were sent in: the window tells its rows apart by it.
    const chats = [...workspace.chats].sort((a, b) => b.chat.updatedAt - a.chat.updatedAt)
    return this.#start(chats, source, workspace.projects)
  }

  #start(chosen: Listed[], source?: string, projects?: Map<string, SavedProject>): ChatImportJob {
    const job: ChatImportJob = {
      ...(source ? { workspace: source, matched: 0 } : {}),
      state: 'running',
      done: 0,
      total: chosen.length,
      imported: 0,
      failed: 0,
      projects: [],
    }
    this.#job = job
    this.#stopping = false
    void this.#run(chosen, job, projects)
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

  /**
   * Brings a chat imported earlier up to what its app has now. One used here since keeps its
   * own turns and date, as one the provider dated keeps that date.
   */
  async #update(threadId: string, saved: SavedChat, reader?: ChatImportReader): Promise<void> {
    // A file that was locked or not on this computer can be there now.
    const lacksFile = () =>
      this.deps.store
        .importedPrompts(threadId)
        .some(({ text }) => text.includes(UNAVAILABLE_ATTACHMENT))
    const { store } = this.deps
    const at = store.thread(threadId)?.lastActiveAt
    if (at === undefined || this.deps.isBusy?.(threadId) || store.hasLocalHistory(threadId)) return
    const copy = reader && threadId === importedThreadId(reader.id, saved.id)
    if (
      copy &&
      (at !== saved.updatedAt ||
        (store.importedUntil(threadId) ?? 0) < (saved.lastMessageAt ?? saved.updatedAt) ||
        lacksFile())
    ) {
      const entries = await this.#entries(reader, saved, threadId)
      const proceed = () => !this.#closed && !this.deps.isBusy?.(threadId)
      // An app that lost a chat's messages must not empty the copy.
      if (!entries.length || !proceed()) return
      // Its app went back to an older state, as from a backup: the copy keeps what came after.
      const newest = entries.reduce(
        (last, { event }) =>
          event.type === 'item.completed' && event.item.type === 'message'
            ? Math.max(last, event.item.createdAt)
            : last,
        0,
      )
      if ((store.importedUntil(threadId) ?? 0) > newest + SAME_MESSAGE_MS) return
      const merged = await store.mergeProviderHistoryInSlices(threadId, saved.revision, entries, {
        proceed,
      })
      if (!merged.finished) return
    }
    // Earlier imports dated a chat by when its app last wrote it, which put old chats on top.
    if (at !== saved.updatedAt && (copy || at === saved.touchedAt))
      store.setThreadLastActive(threadId, saved.updatedAt)
  }

  /**
   * Provider history lists each session of a folder as a chat, and a chat of another app can
   * have run on several. Those an imported copy holds in full are taken off the list. One
   * answered here, or with a prompt the copy lacks, has more and stays. Each goes right after
   * it was judged: over many chats, minutes later, the person can have written in it.
   */
  async #removeDuplicates(
    copies: ReadonlyMap<string, SavedChat>,
    used: ReadonlySet<string>,
    history: ProviderHistory,
  ): Promise<number> {
    const { store, remove } = this.deps
    if (!remove || !copies.size) return 0
    // A turn that ended elsewhere since the last listing is in no list and no chat yet.
    await history.refresh()
    let removed = 0
    for (const [copy, saved] of copies) {
      if (this.#closed || this.#stopping) break
      const sessions = [
        ...(saved.mergedSessions ?? []),
        ...(saved.nativeSession
          ? [{ provider: saved.provider, sessionId: saved.nativeSession }]
          : []),
      ]
      // A copy answered here was not brought up to what its app has now.
      const read = store.importedUntil(copy) ?? 0
      const whole = read + SAME_MESSAGE_MS >= (saved.lastMessageAt ?? saved.updatedAt)
      const until = (whole ? saved.updatedAt : read) + SAME_MESSAGE_MS
      let prompts: SavedPrompt[] | undefined
      for (const { provider, sessionId } of sessions) {
        const id = `external:${provider}:${sessionId}`
        const thread = store.thread(id)
        const kept = () =>
          this.deps.isBusy?.(id) || store.queuedTurns(id).length > 0 || store.hasLocalHistory(id)
        if (!thread || thread.worktreePath || used.has(id) || kept()) continue
        // Its messages decide, not its date: a provider also writes to a session when it only
        // closes it, and the person can have gone on in it elsewhere before the copy ends.
        const loaded = await history.load(id).then(
          () => true,
          () => false,
        )
        const last = store.importedUntil(id)
        // Its file was deleted before it was ever read: the copy is all there is of it.
        const lost =
          !loaded &&
          last === undefined &&
          history.savedSessions(provider)?.every(({ session }) => session.id !== sessionId)
        if (!lost) {
          if (!loaded || !history.isReadInFull(id) || last === undefined || last > until) continue
          prompts ??= store.importedPrompts(copy)
          if (!holdsPrompts(prompts, store.importedPrompts(id))) continue
        }
        const pinned = store.thread(id)?.pinned
        if (this.#closed || kept()) continue
        await remove(id)
        removed += 1
        if (pinned) store.setThreadPinned(copy, true, saved.pinOrder)
      }
      await nextTurn()
    }
    return removed
  }

  /** A repeat import can precede a rescan or outlive the provider's source file. */
  #existing(source: string, saved: SavedChat, known?: string): string | undefined {
    const { store } = this.deps
    const copy = importedThreadId(source, saved.id)
    if (store.hasImportedChat(copy)) return copy
    // A session archived at its provider is a closed chat here, in no list, and cannot be gone on
    // with. A chat its app still shows is not here with that: it comes in as a copy.
    const hidden = (id: string) =>
      !saved.archived &&
      store.thread(id)?.closedAt !== undefined &&
      id.startsWith('external:') &&
      !store.hasLocalHistory(id)
    if (known && store.thread(known)) return hidden(known) ? undefined : known
    if (!saved.nativeSession || saved.mergedSessions?.length) return undefined
    const external = store.thread(`external:${saved.provider}:${saved.nativeSession}`)
    return external &&
      samePath(external.projectPath, saved.workspacePath) &&
      store.hasImportedChat(external.id) &&
      !hidden(external.id)
      ? external.id
      : undefined
  }

  #deletedHere(source: string, saved: SavedChat): boolean {
    return this.deps.store.wasChatDeleted(
      importedThreadId(source, saved.id),
      saved.nativeSession && !saved.mergedSessions?.length
        ? { provider: saved.provider, sessionId: saved.nativeSession }
        : undefined,
    )
  }

  async #run(
    chosen: Listed[],
    job: ChatImportJob,
    projects?: Map<string, SavedProject>,
  ): Promise<void> {
    const changed: string[] = []
    const flush = () => {
      if (changed.length) this.deps.changed(changed.splice(0))
    }
    try {
      const history = await this.deps.history()
      // A folder that becomes a project must not bring in what was left unchosen,
      // and only a finished scan can say what was saved in it.
      await Promise.all(history.providers().map((provider) => history.scanned(provider)))
      if (this.#stopping || this.#closed) job.stopped = true
      else this.#adoptFolders(chosen, job, history, projects)
      let reported = Date.now()
      let newest = -Infinity
      const copies = new Map<string, SavedChat>()
      const used = new Set<string>()
      for (const listed of chosen) {
        if (this.#closed) break
        if (this.#stopping) {
          job.stopped = true
          break
        }
        try {
          const { store } = this.deps
          const { saved, chat, session } = listed
          const existing =
            projects && saved ? this.#existing(chat.source, saved, listed.existing) : undefined
          // Everything again adds what is new. A chat deleted here stays deleted; choosing it
          // by itself still brings it back.
          if (projects && saved && !existing && this.#deletedHere(chat.source, saved)) {
            job.deleted = (job.deleted ?? 0) + 1
            job.done += 1
            continue
          }
          if (existing) history.choose(existing)
          const thread = existing ?? (await this.#importChat(listed, history))
          if (saved?.pinOrder) store.setThreadPinned(thread, true, saved.pinOrder)
          // Legacy copies were closed and invisible. Archived chats belong in the
          // sidebar's manual archive. Leave an existing chat the user reopened alone.
          if (
            projects &&
            saved?.archived &&
            (!existing || store.thread(thread)?.closedAt !== undefined)
          ) {
            store.reopenThread(thread)
            store.settleThread(thread, 'manual', saved.archivedAt ?? saved.updatedAt)
          }
          if (existing) {
            if (saved) await this.#update(existing, saved, listed.reader)
            job.matched = (job.matched ?? 0) + 1
            // A provider can discover a chat before T3 is imported. Upgrade
            // its automatic title only if it still has the provider's name.
            if (
              session &&
              saved?.title &&
              existing === `external:${chat.provider}:${session.id}` &&
              store.thread(existing)?.title === session.title
            )
              store.renameThread(existing, saved.title)
          } else {
            job.imported++
            if (!chat.archived && chat.updatedAt > newest) {
              newest = chat.updatedAt
              job.thread = thread
            }
          }
          if (saved?.settings && (!existing || !store.threadSettings(thread).model))
            store.setThreadSettings(thread, saved.settings)
          if (projects && saved && thread === importedThreadId(chat.source, saved.id))
            copies.set(thread, saved)
          else if (projects) used.add(thread)
          if (!existing || saved?.pinOrder || session || saved?.settings) changed.push(thread)
          if (!projects) flush()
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
          flush()
          this.deps.progress({ ...job })
        }
        // A large import must not hold every open chat's streaming behind it.
        await nextTurn()
      }
      if (projects && !job.stopped) {
        const duplicates = await this.#removeDuplicates(copies, used, history)
        if (duplicates) job.duplicates = duplicates
      }
    } catch (error) {
      job.failed += job.total - job.done
      job.done = job.total
      this.deps.log(`chat import stopped: ${describe(error)}`)
    }
    flush()
    if (job.stopped && !projects) this.#dropEmptyProjects(job)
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
  #adoptFolders(
    chosen: Listed[],
    job: ChatImportJob,
    history: ProviderHistory,
    workspace?: Map<string, SavedProject>,
  ): void {
    const { store } = this.deps
    const folders = new ProjectFolders(store)
    const added = new Set<string>()
    const requested = new Map<string, SavedProject | undefined>(workspace)
    for (const { chat, project } of chosen) {
      if (!requested.has(chat.folder) || project) requested.set(chat.folder, project)
    }
    for (const [folder, project] of requested) {
      const existing = folders.project(folder)
      if (!existing) {
        store.addProject(folder, project?.name, project?.createdAt)
        added.add(folder)
      } else if (
        project &&
        store.project(existing)?.name === path.basename(existing) &&
        project.name !== path.basename(existing)
      ) {
        // Upgrade the default name left by earlier imports, never a local rename.
        store.renameProject(existing, project.name)
      }
      if (project?.pinned) store.setPinned(existing ?? folder, true)
    }
    const chosenSessions = new Set(
      chosen.flatMap(({ session, chat }) => (session ? [`${chat.provider}:${session.id}`] : [])),
    )
    job.projects = [...added]
    if (!added.size) {
      if (workspace || chosen.some((one) => one.project)) this.deps.changed([])
      return
    }
    // Asked again, so a session saved with another spelling of a new folder counts too.
    const projects = new ProjectFolders(store)
    for (const provider of history.providers()) {
      for (const { session, imported } of history.savedSessions(provider) ?? []) {
        if (imported || chosenSessions.has(`${provider}:${session.id}`)) continue
        if (added.has(projects.project(session.workspacePath) ?? '')) {
          history.holdBack(provider, session)
        }
      }
    }
    if (workspace) this.deps.changed([])
  }

  async #importChat(
    { chat, session, saved, reader }: Listed,
    history: ProviderHistory,
  ): Promise<string> {
    const { store } = this.deps
    const projectPath = new ProjectFolders(store).project(chat.folder) ?? chat.folder
    if (session) {
      const { threadId, created } = history.adopt(chat.provider, session, projectPath, saved)
      try {
        // Read now, so a transcript that cannot be read fails here and not on opening.
        await history.load(threadId)
      } catch (error) {
        // A list from an earlier scan can offer a session that became a chat since.
        // That chat, and what it holds, is not this import's to remove.
        if (!created) throw error
        store.deleteThread(threadId)
        if (!saved || !reader) throw error
        // The native transcript may have moved after the scan. Use the app's copy.
        return this.#copyChat(reader, saved, projectPath)
      }
      return threadId
    }
    if (!saved || !reader) throw new Error('This chat has no readable source.')
    return this.#copyChat(reader, saved, projectPath)
  }

  async #entries(reader: ChatImportReader, saved: SavedChat, threadId: string) {
    return withKeptPictures(
      await importedEventsInSlices(await reader.read(saved), threadId, []),
      this.deps.attachmentsDir,
      this.deps.log,
    )
  }

  async #copyChat(
    reader: ChatImportReader,
    saved: SavedChat,
    projectPath: string,
  ): Promise<string> {
    const { store } = this.deps
    const threadId = importedThreadId(reader.id, saved.id)
    if (store.hasImportedChat(threadId)) return threadId
    const entries = await this.#entries(reader, saved, threadId)
    if (!entries.length) throw new Error('This chat has nothing to import.')
    store.addImportedThread(
      threadId,
      saved.provider,
      {
        title: saved.title,
        agent: saved.agent,
        projectPath,
        createdAt: saved.createdAt,
        updatedAt: saved.updatedAt,
        archived: saved.archived,
        revision: saved.revision,
        ...(saved.resumes ? { providerSessionId: saved.id } : {}),
      },
      entries,
    )
    return threadId
  }
}

function folderList(
  store: Store,
  chats: ChatImportChat[],
  workspaces: Map<string, Workspace>,
): ChatImportFolder[] {
  const projects = new ProjectFolders(store)
  const folders = new Map<string, ChatImportFolder>()
  const all = new Map<string, string>()
  for (const workspace of workspaces.values())
    for (const project of workspace.projects.values()) all.set(project.path, project.name)
  for (const { folder } of chats)
    if (!all.has(folder)) all.set(folder, path.basename(folder) || folder)
  for (const [folder, name] of all) {
    folders.set(folder, {
      path: folder,
      name,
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

/** Whether each prompt of a saved session has one of its own in the copy. */
function holdsPrompts(copy: readonly SavedPrompt[], session: readonly SavedPrompt[]): boolean {
  const free = [...copy]
  const without = (
    prompts: readonly SavedPrompt[],
    same: (left: SavedPrompt, right: SavedPrompt) => boolean,
  ) =>
    prompts.filter((prompt) => {
      // A picture the copy lost is still in the session.
      const at = free.findIndex((one) => one.files >= prompt.files && same(one, prompt))
      if (at !== -1) free.splice(at, 1)
      return at === -1
    })
  const near = (left: SavedPrompt, right: SavedPrompt) =>
    Math.abs(left.at - right.at) <= SAME_MESSAGE_MS
  const words = (left: SavedPrompt, right: SavedPrompt) => left.text.trim() === right.text.trim()
  const within = (left: SavedPrompt, right: SavedPrompt) =>
    left.text.includes(right.text.trim()) || right.text.includes(left.text.trim())
  let rest = without(session, (left, right) => near(left, right) && words(left, right))
  // The other app puts context around what it sends, and can word a short request anew.
  rest = without(rest, (left, right) => near(left, right) && within(left, right))
  rest = without(rest, (left, right) => Math.abs(left.at - right.at) <= SENT_AS_ONE_MS)
  // It can also hold a prompt back for longer, such as while it sets up a checkout.
  rest = without(
    rest,
    (left, right) => right.text.trim().length >= TELLING_CHARACTERS && words(left, right),
  )
  return !rest.length
}

function samePath(left: string, right: string): boolean {
  return folderKey(left) === folderKey(right)
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
