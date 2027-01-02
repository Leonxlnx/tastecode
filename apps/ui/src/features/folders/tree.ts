/**
 * The folders in the sidebar as a tree: what is in what, where one may go, and what the list looks
 * like once something has moved. No state of its own (folders.ts has it).
 */
import type { ProjectFolder } from '@yolren/contracts'

/** As the server takes them (packages/contracts, `FOLDER_DEPTH_MAX`, `FOLDER_NAME_MAX`). */
export const DEEPEST = 4
export const LONGEST_NAME = 60

export type Folders = readonly ProjectFolder[]

/** Those in a folder; null: those at the top. In the order they are shown. */
export const foldersIn = (folders: Folders, parent: string | null) =>
  folders.filter((one) => (one.parent ?? null) === parent)

/** The folder and those it is in, the outermost first; nothing for one that is not there. */
export function pathTo(folders: Folders, id: string | null | undefined): ProjectFolder[] {
  const path: ProjectFolder[] = []
  for (let next = id ?? undefined; next !== undefined;) {
    const folder = folders.find((one) => one.id === next)
    if (!folder || path.includes(folder)) break
    path.unshift(folder)
    next = folder.parent
  }
  return path
}

/** How many levels it has with those in it: 1 when there is none. */
export const levelsOf = (folders: Folders, id: string): number =>
  1 + Math.max(0, ...foldersIn(folders, id).map((one) => levelsOf(folders, one.id)))

/** Whether a folder fits there: not into itself or what is in it, and not too deep. */
export function fitsInto(folders: Folders, id: string, into: string | null): boolean {
  if (into === null) return true
  const path = pathTo(folders, into)
  return (
    path.length > 0 &&
    !path.some((one) => one.id === id) &&
    path.length + levelsOf(folders, id) <= DEEPEST
  )
}

/** Whether there can be another folder in this one. */
export const hasRoomIn = (folders: Folders, id: string | null) =>
  pathTo(folders, id).length < DEEPEST

/** With a folder put into another one or to the top: before a folder there, or behind them all. */
export function withMoved(
  folders: Folders,
  id: string,
  into: string | null,
  before?: string,
): ProjectFolder[] {
  const folder = folders.find((one) => one.id === id)
  if (!folder) return [...folders]
  const { parent: _, ...rest } = folder
  const others = folders.filter((one) => one !== folder)
  const at = others.findIndex((one) => one.id === before)
  others.splice(at < 0 ? others.length : at, 0, {
    ...rest,
    ...(into === null ? {} : { parent: into }),
  })
  return others
}

/** Every folder with what it is under, in the order of the list: for a menu of them. */
export function inOrder(
  folders: Folders,
  parent: string | null = null,
  depth = 0,
): { folder: ProjectFolder; depth: number }[] {
  if (depth >= DEEPEST) return []
  return foldersIn(folders, parent).flatMap((folder) => [
    { folder, depth },
    ...inOrder(folders, folder.id, depth + 1),
  ])
}

/** A name no folder beside it has: "New folder", "New folder 2". */
export function newName(folders: Folders, parent: string | null): string {
  const taken = new Set(foldersIn(folders, parent).map((one) => one.name))
  for (let n = 1; ; n += 1) {
    const name = n === 1 ? 'New folder' : `New folder ${n}`
    if (!taken.has(name)) return name
  }
}
