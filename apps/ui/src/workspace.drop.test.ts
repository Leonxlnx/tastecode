// @vitest-environment happy-dom
import type { Place } from '@yolren/contracts'
import { act } from 'react'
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
  vi.doMock('./host', () => ({
    host: { demo: false, engine: true, available: true },
    pickFolder: () => Promise.resolve(null),
    readGit: (path: string) =>
      Promise.resolve({ path, display: path, branch: 'main', branches: ['main'] }),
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
  return { store, added }
}

describe('folders dropped on the sidebar', () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    localStorage.clear()
  })

  it('makes a new folder a project and chooses it', async () => {
    const { store, added } = await workspace([APP])
    let chosen: string | undefined
    await act(async () => {
      chosen = await store.addDroppedFolders([NEW])
    })
    expect(chosen).toBe(NEW)
    expect(added).toEqual([NEW])
    expect(store.projectAt(NEW)).toBe(NEW)
  })

  it('chooses a folder that already is a project instead of adding it twice', async () => {
    const { store, added } = await workspace([APP], [SITE])
    let chosen: string | undefined
    await act(async () => {
      chosen = await store.addDroppedFolders(['e:\\WORK\\site\\'])
    })
    expect(chosen).toBe(SITE)
    expect(added).toEqual([])
  })

  it('adds each of several folders once, and chooses the first', async () => {
    const { store, added } = await workspace([APP])
    let chosen: string | undefined
    await act(async () => {
      chosen = await store.addDroppedFolders([NEW, APP, OTHER])
    })
    expect(chosen).toBe(NEW)
    expect(added).toEqual([OTHER, NEW])
    expect(store.projectAt(OTHER)).toBe(OTHER)
  })

  it('does nothing for a drop with no folder in it', async () => {
    const { store, added } = await workspace([APP])
    let chosen: string | undefined = 'x'
    await act(async () => {
      chosen = await store.addDroppedFolders([])
    })
    expect(chosen).toBeUndefined()
    expect(added).toEqual([])
  })
})
