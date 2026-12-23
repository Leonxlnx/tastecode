// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PaletteItem } from '../Palette'

// The window's shell with stand-ins for everything but the search: what it hands the palette
// is NewDesign's own.
const nothing = () => null
const given = vi.hoisted(() => ({
  find: undefined as ((query: string) => Promise<PaletteItem[]>) | undefined,
}))
vi.mock('../Palette', () => ({
  Palette: ({ findMessages }: { findMessages: (query: string) => Promise<PaletteItem[]> }) => {
    given.find = findMessages
    return null
  },
}))
vi.mock('../chat/store', async (real) => {
  const chats = [{ id: 'old', title: 'An old chat', project: '/work/app', at: 1, state: 'idle' }]
  return {
    ...(await real<typeof import('../chat/store')>()),
    useChats: () => chats,
    searchMessages: async () => [
      { chat: 'old', item: '', who: 'agent', text: 'the first ring' },
      { chat: 'old', item: '', who: 'agent', text: 'the second ring' },
      { chat: 'old', item: 'i7', who: 'you', text: 'the third ring' },
    ],
  }
})
vi.mock('../chat/ChatView', () => ({ ChatView: nothing }))
vi.mock('../Composer', () => ({ Composer: nothing }))
vi.mock('../ChatList', () => ({ ChatList: nothing }))
vi.mock('../AgentsCard', () => ({ AgentsCard: nothing }))
vi.mock('../features/upgrade/NewLook', () => ({ NewLook: nothing }))
vi.mock('../Welcome', () => ({ Welcome: nothing }))
vi.mock('../ModuleNav', () => ({ ModuleNav: nothing }))
vi.mock('../Settings', () => ({ Settings: nothing }))
vi.mock('../features/sidebar/ConnectionLine', () => ({ ConnectionLine: nothing }))
vi.mock('../ZoomPill', () => ({ ZoomPill: nothing }))
vi.mock('../ImagePeek', () => ({ ImagePeek: nothing }))
vi.mock('../ProfileMenu', () => ({ ProfileMenu: nothing }))
vi.mock('../features/sidebar/UpdateRow', () => ({ UpdateRow: nothing }))
vi.mock('../WindowControls', () => ({ WindowControls: nothing }))
vi.mock('../Tip', () => ({ Tip: nothing }))

const { NewDesign } = await import('./NewDesign')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

beforeEach(() => {
  localStorage.clear()
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

it('gives every message found in a chat that is not loaded a row of its own', async () => {
  const mac = /Mac/.test(navigator.platform)
  await act(async () => root.render(<NewDesign />))
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'k',
        code: 'KeyK',
        ctrlKey: !mac,
        metaKey: mac,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
  await vi.waitFor(() => expect(given.find).toBeDefined(), { timeout: 10_000 })
  const rows = await given.find!('ring')
  expect(rows.map((row) => row.label)).toEqual([
    'the first ring',
    'the second ring',
    'the third ring',
  ])
  expect(new Set(rows.map((row) => row.id)).size).toBe(3)
})
