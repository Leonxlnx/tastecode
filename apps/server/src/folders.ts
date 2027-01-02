import {
  FOLDER_DEPTH_MAX,
  FOLDERS_MAX,
  type ProjectFolder,
  type ProjectFolders,
} from '@harness/contracts'
import { folderKey } from './provider-history.js'
import type { ProjectFolderTable } from './project-folder-table.js'

const GONE = 'This folder is not there any more.'

/** Why a folder is not made, changed or moved, in words for the person. */
export class FolderRefusedError extends Error {
  override readonly name = 'FolderRefusedError'
}

export interface FolderBookHost {
  table: ProjectFolderTable
  /** Looks up the project a folder on disk is, whatever its spelling; the folder itself when it is
      none. One look-up serves one answer: it can cost a look at every project. */
  projects(): (folder: string) => string
  changed(folders: ProjectFolders): void
}

/**
 * The folders the person keeps projects in, folders inside of folders as well. They are in the
 * app alone: nothing moves on disk, and taking one away takes no project and no chat with it.
 */
export class FolderBook {
  readonly #host: FolderBookHost

  constructor(host: FolderBookHost) {
    this.#host = host
  }

  list(): ProjectFolders {
    const { table } = this.#host
    const project = this.#host.projects()
    // As each project is called now: it can have been added anew in another spelling.
    const places = new Map(
      table.places().map(({ projectPath, folderId }) => [project(projectPath), folderId]),
    )
    return {
      folders: table.folders(),
      places: [...places].map(([projectPath, folderId]) => ({ projectPath, folderId })),
    }
  }

  keepsPaths(): boolean {
    return this.#host.table.places().length > 0
  }

  /** Projects were added, or taken off the list: one in a folder can go by another spelling now. */
  projectsChanged(): void {
    if (this.keepsPaths()) this.#tell()
  }

  /** The folders a project is in, the outermost first. */
  around(projectPath: string): ProjectFolder[] {
    const places = this.#host.table.places()
    if (places.length === 0) return []
    const keyOf = this.#keys()
    const key = keyOf(projectPath)
    const place = places.find((one) => keyOf(one.projectPath) === key)
    return place ? pathTo(this.#host.table.folders(), place.folderId) : []
  }

  save(request: {
    id?: string | undefined
    name: string
    parentId?: string | undefined
    icon?: string | undefined
    color?: string | undefined
  }): ProjectFolder {
    const { table } = this.#host
    const all = table.folders()
    const { id, name, icon, color, parentId } = request
    const look = { ...(icon ? { icon } : {}), ...(color ? { color } : {}) }
    const before = all.find((folder) => folder.id === id)
    if (id !== undefined && !before) throw new FolderRefusedError(GONE)
    if (!before) {
      if (all.length >= FOLDERS_MAX)
        throw new FolderRefusedError(`There is room for ${FOLDERS_MAX} folders. Remove one first.`)
      if (parentId !== undefined) this.#fits(all, parentId, 1)
    }
    // One that is there stays where it is: `move` is what takes it somewhere else.
    const parent = before ? before.parentId : parentId
    const folder: ProjectFolder = {
      id: before?.id ?? crypto.randomUUID(),
      name,
      ...(parent === undefined ? {} : { parentId: parent }),
      ...look,
      createdAt: before?.createdAt ?? Date.now(),
    }
    table.save(folder)
    this.#tell()
    return folder
  }

  /** Puts a folder, with everything in it, into another one or to the top. */
  move(id: string, into: string | null, before?: string): void {
    const { table } = this.#host
    const all = table.folders()
    const folder = all.find((one) => one.id === id)
    if (!folder) throw new FolderRefusedError(GONE)
    if (into !== null) {
      if (pathTo(all, into).some((one) => one.id === id))
        throw new FolderRefusedError('A folder cannot go into itself.')
      this.#fits(all, into, heightOf(all, id))
    }
    const beside = all.filter((one) => one.id !== id && (one.parentId ?? null) === into)
    const at = beside.findIndex((one) => one.id === before)
    beside.splice(at === -1 ? beside.length : at, 0, folder)
    table.arrange(
      into,
      beside.map((one) => one.id),
    )
    this.#tell()
  }

  /** Puts projects into a folder or, with null, to the top of the list. */
  place(projectPaths: readonly string[], into: string | null): void {
    const { table } = this.#host
    if (into !== null && !table.folders().some((folder) => folder.id === into))
      throw new FolderRefusedError(GONE)
    const project = this.#host.projects()
    const keyOf = this.#keys(project)
    const keys = new Set(projectPaths.map(keyOf))
    table.place(
      // Under the name it was put there by, which may be another spelling.
      table
        .places()
        .map((one) => one.projectPath)
        .filter((one) => keys.has(keyOf(one))),
      [...new Set(projectPaths.map(project))],
      into,
    )
    this.#tell()
  }

  /** What is in it goes to where it was. */
  remove(id: string): void {
    if (this.#host.table.remove(id)) this.#tell()
  }

  /** `levels`: how many levels what goes in there has, itself included. */
  #fits(all: readonly ProjectFolder[], into: string, levels: number): void {
    const path = pathTo(all, into)
    if (path.length === 0) throw new FolderRefusedError(GONE)
    if (path.length + levels > FOLDER_DEPTH_MAX)
      throw new FolderRefusedError(`Folders go ${FOLDER_DEPTH_MAX} levels deep, no deeper.`)
  }

  /** What tells one project from another. */
  #keys(project = this.#host.projects()): (projectPath: string) => string {
    return (projectPath) => folderKey(project(projectPath))
  }

  #tell(): void {
    this.#host.changed(this.list())
  }
}

/** The folder and every one it is in, the outermost first; nothing when there is none of this id. */
function pathTo(all: readonly ProjectFolder[], id: string): ProjectFolder[] {
  const path: ProjectFolder[] = []
  for (let next: string | undefined = id; next !== undefined;) {
    const folder = all.find((one) => one.id === next)
    if (!folder || path.includes(folder)) break
    path.unshift(folder)
    next = folder.parentId
  }
  return path
}

/** How many levels a folder has with those in it: 1 when there is none. */
function heightOf(all: readonly ProjectFolder[], id: string): number {
  const inside = all.filter((one) => one.parentId === id)
  return 1 + Math.max(0, ...inside.map((one) => heightOf(all, one.id)))
}
