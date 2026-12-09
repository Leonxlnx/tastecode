/**
 * Where the work happens, shared by the chat box (its project and branch chips) and the
 * right panel (Files, Changes and Terminal follow the project): the folders you've opened,
 * the project you're on and its branch. A small store outside React, read with
 * useWorkspace(), so both see one project however they come and go.
 */
import { useSyncExternalStore } from 'react'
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
}

const firstOpened = loadOpened()
// With no folder opened yet, the app starts on No folder (a chat can be sent at once);
// the designer's demo (a plain browser with no server) starts on an example.
const start = firstOpened[0] ?? (host.demo ? EXAMPLE_PROJECTS[0]! : NO_FOLDER)
let state: Workspace = { opened: firstOpened, project: start.id, branch: start.main }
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

/** Every project: the folders you've opened (and in the designer's demo, the examples). */
export const allProjects = (opened: Project[]) =>
  host.demo ? [...opened, ...EXAMPLE_PROJECTS] : opened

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
  if (!state.opened.some((one) => one.id === id)) return
  const git = await readGit(id)
  if (!git.branch && git.branches.length === 0) return
  keepOpened((all) =>
    all.map((one) =>
      one.id === id
        ? {
            ...one,
            path: git.display,
            main: git.branch ?? one.main,
            branches: git.branches.length ? git.branches : one.branches,
          }
        : one,
    ),
  )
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

export function forgetFolder(id: string) {
  keepOpened((all) => all.filter((one) => one.id !== id))
  if (state.project !== id) return
  const next = state.opened[0] ?? NO_FOLDER
  switchProject(next.id, next.main)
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
