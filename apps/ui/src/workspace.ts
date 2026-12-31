import { useSyncExternalStore } from 'react'
import type { Place } from '@yolren/contracts'
import { eachFew } from './each-few'
import { addPlace, foldersMoved, watchPlaces } from './features/sidebar/store'
import { host, pickFolders, readGit } from './host'
import {
  EXAMPLE_PROJECTS,
  folderName,
  loadOpened,
  loadPicked,
  NO_FOLDER,
  savePicked,
  saveOpened,
  type Project,
} from './places'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

export type Workspace = {
  opened: Project[]
  project: string
  branch: string
  /** TasteCode's server's projects that weren't opened here (kept by the server, not on
      this machine): an upgraded install's projects, and those another window added. */
  known: Project[]
  /** The folders opened while this window runs, those opened last first and those opened together
      in the order they were given: until they have chats nothing else says where they belong. */
  fresh: string[]
  /** The project to bring into sight in the sidebar, counted: the same one can be asked for again. */
  show: { id: string; n: number }
}

const firstOpened = loadOpened()
/** The projects you picked, the last first (kept over a relaunch). */
let picked = loadPicked()
const PICKS_KEPT = 10
const lastPick = picked[0]
// With no folder opened yet, the app starts on No folder (a chat can be sent at once);
// the designer's demo (a plain browser with no server) starts on an example. Once you've
// picked one, on the one you picked last (a server project's branch is read once it's listed).
const start =
  lastPick === undefined
    ? (firstOpened[0] ?? (host.demo ? EXAMPLE_PROJECTS[0]! : NO_FOLDER))
    : lastPick === NO_FOLDER.id
      ? NO_FOLDER
      : (firstOpened.find((one) => one.id === lastPick) ?? { id: lastPick, main: 'main' })
let state: Workspace = {
  opened: firstOpened,
  project: start.id,
  branch: start.main,
  known: [],
  fresh: [],
  show: { id: '', n: 0 },
}
/** Whether the server's list of projects has come (with no server it never does). */
let listed = false
/** The listed projects whose folder is gone (moved or deleted). */
let gone: ReadonlySet<string> = new Set()
/** Folders opened here that the server hasn't listed yet: just opened, or (before the
    folders opened here moved to the server, sidebar store) every one of them. Shown until
    it lists them; one it stops listing after that was removed. */
const waiting = new Set(foldersMoved() ? [] : firstOpened.map((one) => one.id))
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
 * designer's demo, the examples). Once the server has listed its projects, a folder opened
 * here that it no longer lists (removed from the sidebar) is left out, and the others have the
 * name it gives them, as the sidebar does (a project renamed there, or brought in from another
 * app under its own name).
 */
export const allProjects = (opened: Project[]) =>
  host.demo
    ? [...opened, ...EXAMPLE_PROJECTS]
    : [
        ...opened
          .filter(
            (mine) =>
              !listed || waiting.has(mine.id) || state.known.some((one) => one.id === mine.id),
          )
          .map((mine) => {
            const name = state.known.find((one) => one.id === mine.id)?.name
            return name && name !== mine.name ? { ...mine, name } : mine
          }),
        ...state.known.filter((one) => !opened.some((mine) => mine.id === one.id)),
      ]

/** What a folder is called: the name of the project in it, as the sidebar has it, else its own. */
export const placeName = (path: string) =>
  path ? (state.known.find((one) => one.id === path)?.name ?? folderName(path)) : NO_FOLDER.name

/** The same, for what stays on screen while a project is renamed. */
export const usePlaceName = (path: string) => useSyncExternalStore(subscribe, () => placeName(path))

/**
 * The folders in which a repository can be opened here: those of every project, however it came
 * to the sidebar, the ones opened in this window first. Not the designer's examples.
 */
export const projectFolders = (workspace: Workspace) =>
  (host.demo ? workspace.opened : allProjects(workspace.opened))
    .map((one) => one.id)
    .filter((id) => id !== NO_FOLDER.id && !gone.has(id))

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
watchPlaces((places) => {
  if (!places) return set({ known: [] })
  const first = !listed
  listed = true
  for (const place of places) waiting.delete(place.path)
  gone = new Set(places.filter((place) => place.gone).map((place) => place.path))
  set({ known: knownOf(places, state.known) })
  if (state.project === NO_FOLDER.id || host.demo) return
  // A project whose folder is gone (moved or deleted) is listed, but a new chat there could
  // not start: it is never the one New chat and Ctrl+T start in by themselves.
  const all = allProjects(state.opened)
  if (!all.some((one) => one.id === state.project) || gone.has(state.project)) {
    // Removed (here, in another window, or before this launch) or gone from the disk: never
    // a new chat's project or Settings' "here". The project you picked before it that's still
    // there, else the folder opened here last that's still there, else No folder. Not kept as
    // your pick.
    const next =
      [...picked, ...state.opened.map((one) => one.id)]
        .filter((id) => !gone.has(id))
        .map((id) => all.find((one) => one.id === id))
        .find((one) => one !== undefined) ?? NO_FOLDER
    set({ project: next.id, branch: next === NO_FOLDER ? state.branch : next.main })
    if (next.opened) void refreshProject(next.id, true)
  } else if (first)
    // The branch as it is now, not as it was when the app was last open.
    void refreshProject(state.project, true)
})

export const projectOf = (workspace: Workspace) => {
  if (workspace.project === NO_FOLDER.id) return NO_FOLDER
  const all = allProjects(workspace.opened)
  return all.find((one) => one.id === workspace.project) ?? all[0] ?? NO_FOLDER
}

/**
 * The project Settings › Skills and Settings › Connections read: the one of the chat in front
 * (`cwd`), else the one picked for a new chat, else (No folder picked) the first project the
 * sidebar lists. Clicking a project in the sidebar only folds it, so asking for a pick there left
 * those pages empty. None without a project.
 */
export const settingsProjectOf = (workspace: Workspace, cwd?: string): Project | null => {
  const front = allProjects(workspace.opened).find((one) => one.opened && one.id === cwd)
  if (front) return front
  const project = projectOf(workspace)
  if (project.opened) return project
  return allProjects(workspace.opened).find((one) => one.opened) ?? null
}

export function switchProject(id: string, main: string) {
  picked = [id, ...picked.filter((one) => one !== id)].slice(0, PICKS_KEPT)
  savePicked(picked)
  set({ project: id, branch: main })
}

export function setBranch(branch: string) {
  set({ branch })
}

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

/** An opened folder joins the list, and the server's. */
function keepFolder(
  path: string,
  git: Awaited<ReturnType<typeof readGit>>,
  look: Partial<Project>,
) {
  const main = git.branch ?? 'main'
  const was = state.opened.find((one) => one.id === path)
  const icon = look.icon ?? was?.icon
  const color = look.color || was?.color
  const folder: Project = {
    id: path,
    name: folderName(path),
    path: git.display,
    main,
    branches: git.branches.length ? git.branches : [main],
    opened: true,
    ...(icon ? { icon } : {}),
    ...(color ? { color } : {}),
  }
  // Shown before the server lists it (and, if it can't add it, for as long as this window runs).
  if (!state.known.some((one) => one.id === path)) waiting.add(path)
  keepOpened((all) => [folder, ...all.filter((one) => one.id !== path)])
  // And one of TasteCode's server's projects, which the sidebar lists (features/sidebar).
  addPlace(path)
  return main
}

/** These stand first among the projects without chats, and the first of them comes into sight. */
const bringUp = (ids: readonly string[]) =>
  set({
    fresh: [...new Set([...ids, ...state.fresh])],
    show: { id: ids[0]!, n: state.show.n + 1 },
  })

export async function addFolder(path: string, icon?: string, color?: string) {
  const main = keepFolder(path, await readGit(path), { icon, color })
  bringUp([path])
  switchProject(path, main)
}

export async function chooseProject(id: string) {
  const known =
    id === NO_FOLDER.id ? NO_FOLDER : allProjects(state.opened).find((one) => one.id === id)
  if (!known) return addFolder(id)
  switchProject(known.id, known === NO_FOLDER ? state.branch : known.main)
  if (known.opened) await refreshProject(known.id, true)
}

/** Windows paths match whatever their case and a trailing separator; others only exactly. */
const samePath = (one: string, other: string) => {
  const trim = (path: string) => path.replace(/[\\/]+$/, '')
  return /^[a-z]:[\\/]/i.test(one) || one.startsWith('\\\\')
    ? trim(one).replaceAll('/', '\\').toLowerCase() ===
        trim(other).replaceAll('/', '\\').toLowerCase()
    : trim(one) === trim(other)
}

/** The project a folder already is (opened here or listed by the server), if it is one. */
export const projectAt = (path: string): string | undefined =>
  allProjects(state.opened).find((one) => one.id !== NO_FOLDER.id && samePath(one.id, path))?.id

/** Folders read at a time: on a drive that sleeps or a network each can take seconds. */
const AT_ONCE = 4

/**
 * Opens folders, dropped or picked together: each becomes a project, in the order given, one that
 * already is a project is not added twice, and the first one is shown. Answers that project's id.
 */
export async function openFolders(paths: readonly string[]): Promise<string | undefined> {
  const first = paths[0]
  if (first === undefined) return undefined
  const added = paths.filter(
    (path, at) => !projectAt(path) && !paths.slice(0, at).some((one) => samePath(one, path)),
  )
  const read = await eachFew(added, AT_ONCE, readGit)
  // The last one first: each goes on top of the list of opened folders.
  for (let at = added.length - 1; at >= 0; at--) keepFolder(added[at]!, read[at]!, {})
  const ids = paths.map((path) => projectAt(path) ?? path)
  bringUp(ids)
  await chooseProject(ids[0]!)
  return ids[0]
}

/** Asks for folders and makes each a project. False when none was chosen. */
export async function openFolder(): Promise<boolean> {
  return (await openFolders(await pickFolders())) !== undefined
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
