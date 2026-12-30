// @vitest-environment happy-dom
import type { Place } from '@yolren/contracts'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Workspace } from './workspace'

const APP = 'E:\\work\\app'
const SITE = 'E:\\work\\site'
const place = (path: string, name: string): Place => ({ path, name, pinned: false, created: 1 })

let unmount = () => {}
/** The folder the system's dialog answers with; null when it was closed. */
let chosen: string | null = null

// The store pulls in places.ts and the icons: compiled once here, so the first test does not
// spend its 5 s on that (on a busy machine it did, and the rest of the file failed after it).
beforeAll(() => import('./places'), 60_000)

/** The workspace store as an app window starts it, with these folders opened here before. */
async function workspace(opened: string[] = [], { moved = true } = {}) {
  vi.resetModules()
  localStorage.setItem(
    'yolren.projects',
    JSON.stringify(
      opened.map((id) => ({
        id,
        name: id,
        path: id,
        main: 'main',
        branches: ['main'],
        opened: true,
      })),
    ),
  )
  let tell: (places: Place[] | null) => void = () => {}
  vi.doMock('./host', () => ({
    host: { demo: false, engine: true, available: true },
    pickFolder: () => Promise.resolve(chosen),
    readGit: (path: string) =>
      Promise.resolve({
        path,
        display: path.replace('E:\\work', '~'),
        branch: 'dev',
        branches: ['dev', 'main'],
      }),
  }))
  vi.doMock('./features/sidebar/store', () => ({
    addPlace: () => {},
    // Whether the folders opened here before have gone to the server already.
    foldersMoved: () => moved,
    watchPlaces: (listener: (places: Place[] | null) => void) => {
      tell = listener
      listener(null)
      return () => {}
    },
  }))
  const store = await import('./workspace')
  // The window's view of it, as the chat box reads it.
  const seen: { now: Workspace | null } = { now: null }
  function Probe() {
    seen.now = store.useWorkspace()
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(createElement(Probe)))
  unmount = () => act(() => root.unmount())
  const menu = () => store.allProjects(seen.now!.opened)
  return {
    store,
    seen,
    menu,
    tell: (places: Place[] | null) => act(() => tell(places)),
  }
}

describe('the project menu', () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    localStorage.clear()
  })
  afterEach(() => unmount())

  it('says whether a folder was chosen, and adds only one that was', async () => {
    const { store, menu } = await workspace()
    chosen = null
    await act(async () => expect(await store.openFolder()).toBe(false))
    expect(menu()).toEqual([])
    chosen = SITE
    await act(async () => expect(await store.openFolder()).toBe(true))
    expect(menu().map((one) => one.id)).toEqual([SITE])
  })

  it("lists the server's projects for an upgraded install that opened none here", async () => {
    const { menu, tell } = await workspace()
    expect(menu()).toEqual([])
    tell([place(APP, 'The app'), place(SITE, 'site')])
    expect(menu().map((one) => [one.id, one.name])).toEqual([
      [APP, 'The app'],
      [SITE, 'site'],
    ])
  })

  it('lists a folder opened here once, first, and drops one the server no longer has', async () => {
    const { menu, tell } = await workspace([SITE])
    tell([place(APP, 'The app'), place(SITE, 'site')])
    expect(menu().map((one) => one.id)).toEqual([SITE, APP])
    tell([place(SITE, 'site')])
    expect(menu().map((one) => one.id)).toEqual([SITE])
  })

  it('calls a folder opened here what the sidebar calls it', async () => {
    const { store, seen, tell } = await workspace([SITE])
    expect(store.projectOf(seen.now!).name).toBe(SITE)
    tell([place(SITE, 'Garden')])
    expect(store.projectOf(seen.now!)).toMatchObject({ id: SITE, name: 'Garden', main: 'main' })
    tell([place(SITE, 'Orchard')])
    expect(store.projectOf(seen.now!).name).toBe('Orchard')
    // So do a chat's head, the chat box, the palette and the panel for a chat in it.
    expect(store.placeName(SITE)).toBe('Orchard')
    expect(store.placeName(APP)).toBe('app')
    expect(store.placeName('')).toBe('No folder')
  })

  it("reads a server project's branches when it's chosen, and keeps it off this machine", async () => {
    const { store, seen, menu, tell } = await workspace()
    tell([place(APP, 'The app')])
    await act(() => store.chooseProject(APP))
    expect(menu()).toEqual([
      {
        id: APP,
        name: 'The app',
        path: '~\\app',
        main: 'dev',
        branches: ['dev', 'main'],
        opened: true,
      },
    ])
    expect(store.projectOf(seen.now!).id).toBe(APP)
    expect(seen.now!.branch).toBe('dev')
    expect(localStorage.getItem('yolren.projects')).toBe('[]')
  })
})

describe('the folders a repository is looked for in', () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    localStorage.clear()
  })
  afterEach(() => unmount())

  it('are those of every project listed, also one that came with imported chats', async () => {
    const { store, seen, tell } = await workspace([SITE])
    expect(store.projectFolders(seen.now!)).toEqual([SITE])
    tell([place(APP, 'The app'), place(SITE, 'site')])
    expect(store.projectFolders(seen.now!)).toEqual([SITE, APP])
  })

  it('leave out a project whose folder is gone', async () => {
    const { store, seen, tell } = await workspace([SITE])
    tell([{ ...place(APP, 'The app'), gone: true }, place(SITE, 'site')])
    expect(store.projectFolders(seen.now!)).toEqual([SITE])
    tell([place(APP, 'The app'), place(SITE, 'site')])
    expect(store.projectFolders(seen.now!)).toEqual([SITE, APP])
  })
})

describe('the project a new chat starts in (QA bugs 42 and 44)', () => {
  const R5 = 'E:\\work\\r5'
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    localStorage.clear()
  })
  afterEach(() => unmount())

  it('moves off a folder removed from the sidebar, and leaves it out of the menu', async () => {
    const { store, seen, menu, tell } = await workspace([R5, SITE])
    tell([place(R5, 'r5'), place(SITE, 'site')])
    expect(store.projectOf(seen.now!).id).toBe(R5)
    // Remove from sidebar: the server lists it no more.
    tell([place(SITE, 'site')])
    expect(menu().map((one) => one.id)).toEqual([SITE])
    expect(store.projectOf(seen.now!).id).toBe(SITE)
    // On the branch git has it on now.
    await act(() => Promise.resolve())
    expect(seen.now!.branch).toBe('dev')
  })

  it('never starts a relaunch on a folder removed before it', async () => {
    // Opened here last, then removed from the sidebar: the server doesn't list it.
    const { store, seen, menu, tell } = await workspace([R5, SITE])
    tell([place(SITE, 'site'), place(APP, 'The app')])
    expect(menu().map((one) => one.id)).toEqual([SITE, APP])
    expect(store.projectOf(seen.now!).id).toBe(SITE)
    // Not your pick: it isn't kept as one.
    expect(localStorage.getItem('yolren.projects.picked')).toBeNull()
    await act(() => Promise.resolve())
    expect(seen.now!.branch).toBe('dev')
  })

  it('falls back to the project picked before the removed one, else to No folder', async () => {
    const first = await workspace([R5])
    first.tell([place(R5, 'r5'), place(APP, 'The app')])
    await act(() => first.store.chooseProject(APP))
    await act(() => first.store.chooseProject(R5))
    first.tell([place(APP, 'The app')])
    expect(first.store.projectOf(first.seen.now!).id).toBe(APP)
    unmount()
    first.tell([])
    expect(first.store.projectOf(first.seen.now!).id).toBe('')
  })

  it('never starts a new chat in a project whose folder is gone, and keeps it listed', async () => {
    const { store, seen, menu, tell } = await workspace([R5, SITE])
    tell([place(R5, 'r5'), place(SITE, 'site')])
    expect(store.projectOf(seen.now!).id).toBe(R5)
    tell([{ ...place(R5, 'r5'), gone: true }, place(SITE, 'site')])
    expect(menu().map((one) => one.id)).toEqual([R5, SITE])
    expect(store.projectOf(seen.now!).id).toBe(SITE)
    // Every project gone: No folder.
    tell([
      { ...place(R5, 'r5'), gone: true },
      { ...place(SITE, 'site'), gone: true },
    ])
    expect(store.projectOf(seen.now!).id).toBe('')
  })

  it('starts a relaunch on the project you picked last', async () => {
    const first = await workspace([R5, SITE])
    first.tell([place(R5, 'r5'), place(SITE, 'site'), place(APP, 'The app')])
    await act(() => first.store.chooseProject(APP))
    unmount()
    // The same folders opened here; the store starts again.
    const again = await workspace([R5, SITE])
    again.tell([place(R5, 'r5'), place(SITE, 'site'), place(APP, 'The app')])
    expect(again.store.projectOf(again.seen.now!).id).toBe(APP)
    // Its branch as git has it now (read once it's listed).
    await act(() => Promise.resolve())
    expect(again.seen.now!.branch).toBe('dev')
  })

  it('keeps folders opened here that the server has not listed yet', async () => {
    // Before they moved to the server (sidebar store) its first list lacks them.
    const { store, seen, menu, tell } = await workspace([R5], { moved: false })
    tell([place(APP, 'The app')])
    expect(menu().map((one) => one.id)).toEqual([R5, APP])
    expect(store.projectOf(seen.now!).id).toBe(R5)
    // A folder opened now, before the server lists it.
    await act(() => store.addFolder(SITE))
    tell([place(APP, 'The app'), place(R5, 'r5')])
    expect(menu().map((one) => one.id)).toEqual([SITE, R5, APP])
    expect(store.projectOf(seen.now!).id).toBe(SITE)
  })
})

describe("the project Settings' Skills and Connections pages read", () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    localStorage.clear()
  })
  afterEach(() => unmount())

  it('is the first project listed while No folder is picked', async () => {
    // An install that opened no folder here starts on No folder, with the server's projects.
    const { store, seen, tell } = await workspace()
    tell([place(APP, 'The app'), place(SITE, 'site')])
    expect(store.projectOf(seen.now!).id).toBe('')
    expect(store.settingsProjectOf(seen.now!)?.id).toBe(APP)
  })

  it('is the project of the chat in front, whichever was picked for a new one', async () => {
    const { store, seen, tell } = await workspace()
    tell([place(APP, 'The app'), place(SITE, 'site')])
    await act(() => store.chooseProject(APP))
    expect(store.settingsProjectOf(seen.now!, SITE)?.id).toBe(SITE)
    // A chat in a folder that is no project, or in none.
    expect(store.settingsProjectOf(seen.now!, 'E:\\elsewhere')?.id).toBe(APP)
    expect(store.settingsProjectOf(seen.now!, '')?.id).toBe(APP)
  })

  it('is the picked project, and none without any project', async () => {
    const { store, seen, tell } = await workspace()
    tell([])
    expect(store.settingsProjectOf(seen.now!)).toBeNull()
    tell([place(APP, 'The app'), place(SITE, 'site')])
    await act(() => store.chooseProject(SITE))
    expect(store.settingsProjectOf(seen.now!)?.id).toBe(SITE)
  })
})

describe("a project's icon", () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    localStorage.clear()
  })
  afterEach(() => {
    unmount()
    delete (globalThis as { harness?: unknown }).harness
  })

  it('is kept, asked onto the disk at once, and there after the next start', async () => {
    const keepStorage = vi.fn()
    ;(globalThis as { harness?: unknown }).harness = { keepStorage }
    const { store, tell } = await workspace()
    tell([place(APP, 'The app')])
    await act(() => store.setProjectLook(APP, { icon: 'bookmark' }))
    expect(keepStorage).toHaveBeenCalled()
    const saved = JSON.parse(localStorage.getItem('yolren.projects')!) as { icon?: string }[]
    expect(saved.map((one) => one.icon)).toEqual(['bookmark'])
    // Added once more, as a dropped folder is: the icon stays.
    await act(() => store.addFolder(APP))
    vi.resetModules()
    const again = await import('./places')
    expect(again.loadOpened().map((one) => one.icon)).toEqual(['bookmark'])
  })
})
