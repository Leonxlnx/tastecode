import { MEMORIES_MAX, type Memories, type Memory } from '@harness/contracts'
import { holdsSecret } from './feedback-redact.js'
import { folderKey } from './provider-history.js'
import type { Store } from './store.js'

const GONE = 'This one is not remembered any more.'

/** Why one is not kept or changed, in words for the person. */
export class MemoryRefusedError extends Error {
  override readonly name = 'MemoryRefusedError'
}

export interface MemoryBookHost {
  store: Pick<
    Store,
    'memories' | 'addMemory' | 'changeMemory' | 'removeMemory' | 'memoryOn' | 'setMemoryOn'
  >
  /** The path of the project a folder is, whatever its spelling; the folder itself when it is none. */
  project(folder: string): string
  /** Whether the folder of a project is not there any more, as far as anyone has looked. */
  folderGone(projectPath: string): boolean
  changed(memories: Memories): void
}

/**
 * What the person wants every agent to hold to: short sentences, for one project or for every
 * one. Agents are told all of them (memory-note.ts), which is why there is only so much room.
 */
export class MemoryBook {
  readonly #host: MemoryBookHost

  constructor(host: MemoryBookHost) {
    this.#host = host
  }

  get on(): boolean {
    return this.#host.store.memoryOn()
  }

  list(): Memories {
    const project = this.#projects()
    return {
      on: this.on,
      memories: this.#host.store.memories().map((memory) => {
        if (memory.projectPath === undefined) return memory
        // As the project is called now: it can have been added anew in another spelling.
        const projectPath = project(memory.projectPath)
        const gone = this.#host.folderGone(projectPath)
        return { ...memory, projectPath, ...(gone ? { folderGone: true as const } : {}) }
      }),
    }
  }

  /** What holds in a project, in the order agents are told it: for every project first. */
  of(projectPath: string): Memory[] {
    if (!this.on) return []
    const all = this.#host.store.memories()
    const everywhere = all.filter((memory) => memory.projectPath === undefined)
    if (everywhere.length === all.length) return all
    const project = this.#projects()
    const here = folderKey(project(projectPath))
    return [
      ...everywhere,
      ...all.filter(
        (one) => one.projectPath !== undefined && folderKey(project(one.projectPath)) === here,
      ),
    ]
  }

  /** Keeps a new one, or changes the one `id` names: its words, and the project it holds for. */
  save(request: {
    id?: number | undefined
    text: string
    projectPath?: string | undefined
    /** The chat it was said in. */
    threadId?: string | undefined
  }): Memory {
    const { id, text, threadId } = request
    const { store } = this.#host
    const project = this.#projects()
    /** What tells one project from another; undefined stands for every project. */
    const keyOf = (folder: string | undefined) =>
      folder === undefined ? undefined : folderKey(project(folder))
    const all = store.memories()
    const before = all.find((memory) => memory.id === id)
    if (id !== undefined && !before) throw new MemoryRefusedError(GONE)
    if (id === undefined && !this.on)
      throw new MemoryRefusedError('Memory is off. Turn it on first.')
    if (holdsSecret(text))
      throw new MemoryRefusedError(
        'This looks like a key or a password. Every agent would be told it, so it is not kept.',
      )
    const projectPath = request.projectPath === undefined ? undefined : project(request.projectPath)
    const key = keyOf(projectPath)
    const beside = all.filter((one) => one !== before && keyOf(one.projectPath) === key)
    const same = before ? undefined : beside.find((memory) => memory.text === text)
    if (same) return same
    // One that stays where it is takes no more room, also where a merge brought in too many.
    const stays = before !== undefined && keyOf(before.projectPath) === key
    if (!stays && beside.length >= MEMORIES_MAX)
      throw new MemoryRefusedError(
        key === undefined
          ? `There is room for ${MEMORIES_MAX} that hold for every project. Remove one first.`
          : `There is room for ${MEMORIES_MAX} in each project. Remove one first.`,
      )
    const at = Date.now()
    const kept = before
      ? store.changeMemory(before.id, { text, projectPath, at })
      : store.addMemory({ text, projectPath, threadId, at })
    if (!kept) throw new MemoryRefusedError(GONE)
    this.#tell()
    return kept
  }

  remove(id: number): void {
    if (this.#host.store.removeMemory(id)) this.#tell()
  }

  setOn(on: boolean): void {
    if (on === this.on) return
    this.#host.store.setMemoryOn(on)
    this.#tell()
  }

  /** The folders they hold for, each once: someone has to look whether they are still there. */
  folders(): string[] {
    return [...new Set(this.#host.store.memories().flatMap(({ projectPath }) => projectPath ?? []))]
  }

  /** A folder went or came back. */
  foldersChanged(): void {
    if (this.folders().length > 0) this.#tell()
  }

  #tell(): void {
    this.#host.changed(this.list())
  }

  /** The project of a folder, looked up once for as long as one answer takes: it can cost a look
      at every project, and this is asked for every message. */
  #projects(): (folder: string) => string {
    const known = new Map<string, string>()
    return (folder) => {
      const project = known.get(folder) ?? this.#host.project(folder)
      known.set(folder, project)
      return project
    }
  }
}
