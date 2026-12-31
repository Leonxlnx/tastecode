// @vitest-environment happy-dom
import type { Place } from '@yolren/contracts'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const APP = 'E:\\work\\app'
const SITE = 'E:\\work\\site'
const NEW = 'E:\\work\\new'
const OTHER = 'E:\\work\\other'

beforeAll(() => import('./places'), 60_000)

/** The workspace store with these folders already projects, and what it told the server. */
async function workspace(opened: string[], listed: string[] = []) {
  vi.resetModules()
  localStorage.setItem(
    'yolren.projects',
    JSON.stringify(
      opened.map((id) => ({ id, name: id, path: id, main: 'main', branches: ['main'] })),
    ),
  )
  const added: string[] = []
  const picked: string[] = []
  vi.doMock('./host', () => ({
    host: { demo: false, engine: true, available: true },
    pickFolders: () => Promise.resolve(picked),
    readGit: async (path: string) => {
      if (path === NEW) await new Promise((done) => setTimeout(done, 5))
      return { path, display: path, branch: 'main', branches: ['main'] }
    },
  }))
  vi.doMock('./features/sidebar/store', () => ({
    addPlace: (path: string) => added.push(path),
    foldersMoved: () => true,
    watchPlaces: (listener: (places: Place[] | null) => void) => {
      listener(
        [...opened, ...listed].map((path) => ({ path, name: path, pinned: false, created: 1 })),
      )
      return () => {}
    },
  }))
  const store = await import('./workspace')
  return { store, added, picked }
}

/** What a component reads of the store now. */
function watched(store: typeof import('./workspace')) {
  let now: ReturnType<typeof store.useWorkspace>
  const root = createRoot(document.createElement('div'))
  function Reads() {
    now = store.useWorkspace()
    return null
  }
  act(() => root.render(createElement(Reads)))
  return { result: () => now, stop: () => act(() => root.unmount()) }
}

describe('folders opened together', () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    localStorage.clear()
  })

  it('makes a new folder a project and chooses it', async () => {
    const { store, added } = await workspace([APP])
    let chosen: string | undefined
    await act(async () => {
      chosen = await store.openFolders([NEW])
    })
    expect(chosen).toBe(NEW)
    expect(added).toEqual([NEW])
    expect(store.projectAt(NEW)).toBe(NEW)
  })

  it('chooses a folder that already is a project instead of adding it twice', async () => {
    const { store, added } = await workspace([APP], [SITE])
    let chosen: string | undefined
    await act(async () => {
      chosen = await store.openFolders(['e:\\WORK\\site\\'])
    })
    expect(chosen).toBe(SITE)
    expect(added).toEqual([])
    // Only shown: it is brought into sight, and once more when it is dropped again.
    const { result, stop } = watched(store)
    expect(result().show).toEqual({ id: SITE, n: 1 })
    await act(async () => void (await store.openFolders([SITE])))
    expect(result().show).toEqual({ id: SITE, n: 2 })
    stop()
  })

  it('adds each of several folders once, and chooses the first', async () => {
    const { store, added } = await workspace([APP])
    let chosen: string | undefined
    await act(async () => {
      chosen = await store.openFolders([NEW, APP, OTHER])
    })
    expect(chosen).toBe(NEW)
    expect(added).toEqual([OTHER, NEW])
    expect(store.projectAt(OTHER)).toBe(OTHER)
  })

  it('keeps the order they were given in, and takes one given twice once', async () => {
    const { store, added } = await workspace([APP])
    // The first is the slowest to read: that changes nothing about the order.
    await act(async () => void (await store.openFolders([NEW, OTHER, NEW.toUpperCase(), SITE])))
    expect([...added].sort()).toEqual([NEW, OTHER, SITE])
    const { result, stop } = watched(store)
    expect(result().fresh).toEqual([NEW, OTHER, SITE])
    expect(result().opened.map((one) => one.id)).toEqual([NEW, OTHER, SITE, APP])
    expect(result().project).toBe(NEW)
    stop()
  })

  it('opens all the folders picked in one go, as those dropped', async () => {
    const { store, added, picked } = await workspace([APP])
    picked.push(NEW, OTHER)
    let opened: boolean | undefined
    await act(async () => {
      opened = await store.openFolder()
    })
    expect(opened).toBe(true)
    expect([...added].sort()).toEqual([NEW, OTHER])
  })

  it('does nothing for a drop with no folder in it', async () => {
    const { store, added } = await workspace([APP])
    let chosen: string | undefined = 'x'
    await act(async () => {
      chosen = await store.openFolders([])
    })
    expect(chosen).toBeUndefined()
    expect(added).toEqual([])
  })
})
