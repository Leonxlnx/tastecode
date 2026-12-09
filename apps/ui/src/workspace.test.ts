// @vitest-environment happy-dom
import type { Place } from '@yolren/contracts'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Workspace } from './workspace'

const APP = 'E:\\work\\app'
const SITE = 'E:\\work\\site'
const place = (path: string, name: string): Place => ({ path, name, pinned: false, created: 1 })

let unmount = () => {}

/** The workspace store as an app window starts it, with these folders opened here before. */
async function workspace(opened: string[] = []) {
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
    pickFolder: () => Promise.resolve(null),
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
