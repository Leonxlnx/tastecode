/**
 * Where the work happens, shared by the chat box (its project and branch chips) and the
 * right panel (Files, Changes and Terminal follow the project): the folders you've opened,
 * the project you're on and its branch. A small store outside React, read with
 * useWorkspace(), so both see one project however they come and go.
 */
import { useSyncExternalStore } from 'react'
import type { Place } from '@yolren/contracts'
import { addPlace, watchPlaces } from './features/sidebar/store'
import { host, pickFolder, readGit } from './host'
import {
  EXAMPLE_PROJECTS,
  folderName,
  loadOpened,
  NO_FOLDER,
  saveOpened,
  type Project,
} from './places'

// Holds the window's state (and its line to the host): swapped in place by the dev
// server's hot update it would start over empty, so the chats and what's open in them
// vanished until a reload. A change here reloads the page instead (the host keeps it all).
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

export type Workspace = {
  /** Folders you've opened, newest first (kept on this machine). */
  opened: Project[]
  /** The project you're on: an opened folder's path, a placeholder's name, or empty for
      No folder. */
  project: string
  branch: string
  /** TasteCode's server's projects that weren't opened here (kept by the server, not on
      this machine): an upgraded install's projects, and those another window added. */
  known: Project[]
}

const firstOpened = loadOpened()
// With no folder opened yet, the app starts on No folder (a chat can be sent at once);
// the designer's demo (a plain browser with no server) starts on an example.
const start = firstOpened[0] ?? (host.demo ? EXAMPLE_PROJECTS[0]! : NO_FOLDER)
let state: Workspace = { opened: firstOpened, project: start.id, branch: start.main, known: [] }
const listeners = new Set<() => void>()

function set(change: Partial<Workspace>) {
  state = { ...state, ...change }
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useWorkspace = () => useSyncExternalStore(subscribe, () => state)

/**
 * Every project: the folders you've opened, then the server's other projects (and in the
 * designer's demo, the examples).
 */
export const allProjects = (opened: Project[]) =>
  host.demo
    ? [...opened, ...EXAMPLE_PROJECTS]
    : [...opened, ...state.known.filter((one) => !opened.some((mine) => mine.id === one.id))]

/**
 * The server's projects as the project menu lists them, in the server's order. Its git
 * state is read when one is chosen (refreshProject); until then it's on `main`, as a folder
 * git can't read is when it's opened (addFolder). One read before keeps what it read.
 */
export function knownOf(places: Place[], was: Project[]): Project[] {
  return places.map((place) => {
    const before = was.find((one) => one.id === place.path)
    if (before) return { ...before, name: place.name }
    return {
      id: place.path,
      name: place.name,
      path: place.path,
      main: 'main',
      branches: ['main'],
      opened: true,
    }
  })
}

// Kept up to date with the server's list (the sidebar's store asks for it once).
watchPlaces((places) => set({ known: places ? knownOf(places, state.known) : [] }))

/** The project you're on (No folder is one too, though it isn't in the list). */
export const projectOf = (workspace: Workspace) => {
  if (workspace.project === NO_FOLDER.id) return NO_FOLDER
  const all = allProjects(workspace.opened)
  return all.find((one) => one.id === workspace.project) ?? all[0] ?? NO_FOLDER
}

/** Another project, on the branch it starts on. */
export function switchProject(id: string, main: string) {
  set({ project: id, branch: main })
}

export function setBranch(branch: string) {
  set({ branch })
}

/** Keeps the opened folders, here and on this machine. */
function keepOpened(change: (all: Project[]) => Project[]) {
  const opened = change(state.opened)
  saveOpened(opened)
  set({ opened })
}

/**
 * Reads an opened folder's git state again (its branches may have changed since), and
 * with `follow` moves to the branch it's on now.
 */
export async function refreshProject(id: string, follow: boolean) {
  const mine = state.opened.some((one) => one.id === id)
  // One of the server's projects is read the same way, and kept only while it's listed.
  if (!mine && !state.known.some((one) => one.id === id)) return
  const git = await readGit(id)
  if (!git.branch && git.branches.length === 0) return
  const read = (all: Project[]) =>
    all.map((one) =>
      one.id === id
        ? {
            ...one,
            path: git.display,
            main: git.branch ?? one.main,
            branches: git.branches.length ? git.branches : one.branches,
          }
        : one,
    )
  if (mine) keepOpened(read)
  else set({ known: read(state.known) })
  if (follow && git.branch && state.project === id) setBranch(git.branch)
}

/**
 * A folder becomes a project (first in the list, on the branch it's on) and the one you're
 * on; already there, it's just chosen (and wears `icon` and `color`, if they're given).
 */
export async function addFolder(path: string, icon?: string, color?: string) {
  const git = await readGit(path)
  const main = git.branch ?? 'main'
  const was = state.opened.find((one) => one.id === path)
  const folder: Project = {
    id: path,
    name: folderName(path),
    path: git.display,
    main,
    branches: git.branches.length ? git.branches : [main],
    opened: true,
    ...((icon ?? was?.icon) ? { icon: icon ?? was?.icon } : {}),
    ...(color || was?.color ? { color: color || was?.color } : {}),
  }
  keepOpened((all) => [folder, ...all.filter((one) => one.id !== path)])
  // And one of TasteCode's server's projects, which the sidebar lists (features/sidebar).
  addPlace(path)
  switchProject(path, main)
}

/**
 * The chat list's + on a project: that project becomes the one you're on, on the branch
 * it's on (No folder and the placeholders too), without moving it in the list; a folder
 * only the chats know (none opened it here) joins as an opened one would.
 */
export async function chooseProject(id: string) {
  const known =
    id === NO_FOLDER.id ? NO_FOLDER : allProjects(state.opened).find((one) => one.id === id)
  if (!known) return addFolder(id)
  switchProject(known.id, known === NO_FOLDER ? state.branch : known.main)
  if (known.opened) await refreshProject(known.id, true)
}

/** Open folder: the system's folder picker, then the folder joins as a project. */
export async function openFolder() {
  const path = await pickFolder()
  if (path) await addFolder(path)
}

/** A project's icon (one of `PROJECT_ICONS`' ids; `folder` or none is the folder) or its
    colour (one of `PROJECT_COLORS`' ids; empty is none). A folder the chats know but none
    opened here joins the list to keep it. */
export async function setProjectLook(id: string, look: { icon?: string; color?: string }) {
  if (!state.opened.some((one) => one.id === id)) {
    const git = await readGit(id)
    const main = git.branch ?? 'main'
    keepOpened((all) => [
      ...all,
      {
        id,
        name: folderName(id),
        path: git.display,
        main,
        branches: git.branches.length ? git.branches : [main],
        opened: true,
      },
    ])
  }
  keepOpened((all) =>
    all.map((one) => {
      if (one.id !== id) return one
      const next = { ...one }
      if (look.icon !== undefined) {
        if (look.icon && look.icon !== 'folder') next.icon = look.icon
        else delete next.icon
      }
      if (look.color !== undefined) {
        if (look.color) next.color = look.color
        else delete next.color
      }
      return next
    }),
  )
}
