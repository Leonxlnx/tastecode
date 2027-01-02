import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Context, ContextPlace, Contexts, ProjectFolder } from '@harness/contracts'
import { secretLine } from './feedback-redact.js'
import { folderKey } from './provider-history.js'
import type { ProjectFolderTable } from './project-folder-table.js'

/** Why a context is not kept, in words for the person. */
export class ContextRefusedError extends Error {
  override readonly name = 'ContextRefusedError'
}

/** What is told of one place a chat works in. */
export type ContextPart = {
  kind: 'folder' | 'project'
  name: string
  text: string
  files: string[]
}

export interface ContextBookHost {
  table: ProjectFolderTable
  /** Looks up the project a folder on disk is, whatever its spelling; the folder itself when it is
      none. One look-up serves one answer: it can cost a look at every project. */
  projects(): (folder: string) => string
  /** What the person calls the project at this path. */
  nameOf(projectPath: string): string
  /** The folders in the sidebar a project is in, the outermost first. */
  around(projectPath: string): ProjectFolder[]
  changed(contexts: Contexts): void
}

/**
 * What an agent should know before it works somewhere: a text and a few files, for a project or
 * for a folder of projects. An agent is told those of every folder around its project, and then
 * the project's own (context-note.ts).
 */
export class ContextBook {
  readonly #host: ContextBookHost

  constructor(host: ContextBookHost) {
    this.#host = host
  }

  list(): Contexts {
    const project = this.#host.projects()
    return {
      contexts: this.#host.table.contexts().map((context) =>
        'projectPath' in context.place
          ? {
              ...context,
              // As the project is called now: it can have been added anew in another spelling.
              place: { projectPath: project(context.place.projectPath) },
            }
          : context,
      ),
    }
  }

  keepsPaths(): boolean {
    return this.#host.table.contexts().some(({ place }) => 'projectPath' in place)
  }

  /** Projects were added, or taken off the list: what is kept by their paths can go by another
      spelling now. */
  projectsChanged(): void {
    if (this.keepsPaths()) this.#host.changed(this.list())
  }

  /** What holds in a project, in the order agents are told it: the nearest last. `checkout`: the
      copy of the project a chat works in, kept apart from it. Its own files are named there. */
  of(projectPath: string, checkout?: string): ContextPart[] {
    const all = this.#host.table.contexts()
    if (all.length === 0) return []
    const parts: ContextPart[] = []
    for (const folder of this.#host.around(projectPath)) {
      const context = all.find(({ place }) => 'folderId' in place && place.folderId === folder.id)
      if (context) parts.push({ kind: 'folder', name: folder.name, ...wordsOf(context) })
    }
    const project = this.#host.projects()
    const own = ownOf(all, projectPath, project)
    if (own) {
      const name = this.#host.nameOf(project(projectPath))
      parts.push({ kind: 'project', name, ...wordsOf(own) })
    }
    if (checkout === undefined) return parts
    return parts.map((part) => ({
      ...part,
      files: part.files.map((file) => inCheckout(file, projectPath, checkout)),
    }))
  }

  save({ place, text, files }: { place: ContextPlace; text: string; files: string[] }): void {
    const { table } = this.#host
    if ('folderId' in place && !table.folders().some(({ id }) => id === place.folderId))
      throw new ContextRefusedError('This folder is not there any more.')
    const line = secretLine(text)
    // Which line, and not what is in it: this is written to the log as well.
    if (line > 0)
      throw new ContextRefusedError(
        `Line ${line} looks like it has a key or a password in it. Every agent would be told it, so this is not saved.`,
      )
    if (files.some((file) => !path.isAbsolute(file)))
      throw new ContextRefusedError('A file needs its whole path.')
    let kept = place
    if ('projectPath' in place) {
      const project = this.#host.projects()
      // One kept under another spelling of the folder is this one.
      kept = ownOf(table.contexts(), place.projectPath, project)?.place ?? {
        projectPath: project(place.projectPath),
      }
    }
    if (text === '' && files.length === 0) table.removeContext(kept)
    else table.saveContext({ place: kept, text, files: [...new Set(files)], changedAt: Date.now() })
    this.#host.changed(this.list())
  }
}

/** A file of the project where the chat's own copy of it has it; any other as it is. */
function inCheckout(file: string, projectPath: string, checkout: string): string {
  const within = path.relative(projectPath, file)
  if (path.isAbsolute(within) || /^\.\.(?:[\\/]|$)/.test(within)) return file
  const own = path.join(checkout, within)
  return existsSync(own) ? own : file
}

/** What is kept for a project itself. */
function ownOf(
  all: readonly Context[],
  projectPath: string,
  project: (folder: string) => string,
): Context | undefined {
  const key = folderKey(project(projectPath))
  return all.find(
    ({ place }) => 'projectPath' in place && folderKey(project(place.projectPath)) === key,
  )
}

const wordsOf = ({ text, files }: Context) => ({ text, files })
