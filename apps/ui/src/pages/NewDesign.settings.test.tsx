// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The window's shell with a Settings stand-in that keeps its section as the real one does (its
// own state, started from `section`, moved by a new `run`) and picks one with its buttons.
// Which section Settings shows when it comes back is NewDesign's.
const nothing = () => null
vi.mock('../chat/ChatView', () => ({ ChatView: () => <div id="chat" /> }))
vi.mock('../Composer', () => ({ Composer: nothing }))
vi.mock('../ChatList', () => ({ ChatList: nothing }))
vi.mock('../AgentsCard', () => ({
  AgentsCard: ({ onOpen }: { onOpen: (page: string) => void }) => (
    <button id="limit-accounts" onClick={() => onOpen('accounts')}>
      Accounts
    </button>
  ),
}))
vi.mock('../features/upgrade/NewLook', () => ({ NewLook: nothing }))
vi.mock('../Welcome', () => ({ Welcome: nothing }))
vi.mock('../ModuleNav', () => ({ ModuleNav: nothing }))
vi.mock('../Settings', () => ({
  Settings: function Settings({
    section: asked = 'general',
    run = 0,
    closing,
    onClose,
    onSection,
  }: {
    section?: string
    run?: number
    closing?: boolean
    onClose: () => void
    onSection?: (section: string) => void
  }) {
    const [section, setSection] = useState(asked)
    const [taken, setTaken] = useState(run)
    if (run !== taken) {
      setTaken(run)
      setSection(asked)
    }
    const pick = (id: string) => {
      setSection(id)
      onSection?.(id)
    }
    return (
      <div id="settings" data-section={section} data-closing={closing}>
        <button id="close" onClick={onClose} />
        <button id="pick-appearance" onClick={() => pick('appearance')} />
        <button id="pick-usage" onClick={() => pick('usage')} />
      </div>
    )
  },
}))
vi.mock('../Palette', () => ({ Palette: nothing }))
vi.mock('../features/sidebar/ConnectionLine', () => ({ ConnectionLine: nothing }))
vi.mock('../ZoomPill', () => ({ ZoomPill: nothing }))
vi.mock('../ImagePeek', () => ({ ImagePeek: nothing }))
vi.mock('../ProfileMenu', () => ({ ProfileMenu: nothing }))
vi.mock('../features/sidebar/UpdateRow', () => ({ UpdateRow: nothing }))
vi.mock('../WindowControls', () => ({ WindowControls: nothing }))
vi.mock('../Tip', () => ({ Tip: nothing }))

vi.mock('../RightPanel', async (original) => ({
  ...(await original<typeof import('../RightPanel')>()),
  RightPanel: ({ open, pane }: { open: boolean; pane: string | null }) => (
    <div id="panel" data-pane={open ? pane : undefined} />
  ),
}))

const { NewDesign } = await import('./NewDesign')
const { pressed } = await import('../features/notify/system')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement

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
  localStorage.setItem('yolren.tabs', JSON.stringify({ tabs: [{ page: 'chat:abc' }], on: 0 }))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const MAC = /Mac/.test(navigator.platform)
const settingsKey = () =>
  act(async () => {
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: ',',
        code: 'Comma',
        ctrlKey: !MAC,
        metaKey: MAC,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
/** Longer than a page that leaves is drawn (PAGE_OUT_MS). */
const settle = () => act(async () => new Promise((done) => setTimeout(done, 160)))
const click = async (el: Element | null) => {
  expect(el).toBeTruthy()
  await act(async () => (el as HTMLElement).click())
  await settle()
}
/** The section on screen: closed, the pop-up is kept, hidden. */
const shown = () => {
  const settings = document.getElementById('settings')
  return (settings?.style.display !== 'none' && settings?.dataset['section']) || 'closed'
}

const start = async () => {
  await act(async () => root.render(<NewDesign />))
  await settle()
  await settingsKey()
  await settle()
  expect(shown()).toBe('general')
  await click(document.getElementById('pick-appearance'))
  expect(shown()).toBe('appearance')
}

const tabs = () => document.querySelectorAll('.yl-mtabs [role="tab"]').length

describe('Settings is a pop-up over the window', () => {
  it('takes no tab, and leaves the page under it', async () => {
    await act(async () => root.render(<NewDesign />))
    await settle()
    const before = tabs()
    await settingsKey()
    await settle()
    expect(shown()).toBe('general')
    expect(tabs()).toBe(before)
    expect(document.getElementById('chat')).not.toBeNull()
    await click(document.getElementById('close'))
    expect(shown()).toBe('closed')
    expect(tabs()).toBe(before)
  })

  it('makes way for a page that is asked for', async () => {
    await start()
    await click(document.querySelector('[data-nav="pull-requests"], [aria-label="New tab"]'))
    expect(shown()).toBe('closed')
  })
})

describe('Settings comes back on the section the user was on', () => {
  it('closed and opened again with the key', async () => {
    await start()
    await settingsKey()
    await settle()
    expect(shown()).toBe('closed')
    await settingsKey()
    await settle()
    expect(shown()).toBe('appearance')
  })

  it('but a place that names a section goes there: the limit card’s Accounts', async () => {
    await start()
    await settingsKey()
    await settle()
    await click(document.getElementById('limit-accounts'))
    expect(shown()).toBe('accounts')
    // and the section picked after that is the one kept
    await click(document.getElementById('pick-usage'))
    await settingsKey()
    await settle()
    await settingsKey()
    await settle()
    expect(shown()).toBe('usage')
  })

  it('makes way for what a pressed note is about', async () => {
    const on = () => document.querySelector('.yl-mtabs [aria-selected="true"]')?.textContent
    await start()
    await act(async () => pressed('at:agents'))
    await settle()
    expect(shown()).toBe('agents')
    // A side chat comes up beside the chat, in its place in the panel.
    const chat = on()
    await act(async () => pressed('side:s1'))
    await settle()
    expect(shown()).toBe('closed')
    expect(document.getElementById('panel')?.dataset['pane']).toMatch(/^chat/)
    expect(on()).toBe(chat)
    // What waits has a page of its own.
    await act(async () => pressed('at:waiting'))
    await settle()
    expect(on()).toContain('Waiting')
  })

  it('a new start opens General', async () => {
    await start()
    await act(async () => root.unmount())
    root = createRoot(host)
    await act(async () => root.render(<NewDesign />))
    await settle()
    expect(shown()).toBe('closed')
    await settingsKey()
    await settle()
    expect(shown()).toBe('general')
  })
})
