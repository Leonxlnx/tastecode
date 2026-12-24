// @vitest-environment happy-dom
import { fireEvent, within } from '@testing-library/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Keep the real tab strip, Settings and the window's key handling.
const nothing = () => null
vi.mock('../chat/ChatView', () => ({ ChatView: nothing }))
vi.mock('../Composer', () => ({ Composer: () => <form className="yl-chat" /> }))
vi.mock('../ChatList', () => ({ ChatList: nothing }))
vi.mock('../AgentsCard', () => ({ AgentsCard: nothing }))
vi.mock('../features/upgrade/NewLook', () => ({ NewLook: nothing }))
vi.mock('../Welcome', () => ({ Welcome: nothing }))
vi.mock('../ModuleNav', () => ({ ModuleNav: nothing }))
vi.mock('../Palette', () => ({ Palette: nothing }))
vi.mock('../features/sidebar/ConnectionLine', () => ({ ConnectionLine: nothing }))
vi.mock('../ZoomPill', () => ({ ZoomPill: nothing }))
vi.mock('../ImagePeek', () => ({ ImagePeek: nothing }))
vi.mock('../ProfileMenu', () => ({ ProfileMenu: nothing }))
vi.mock('../features/sidebar/UpdateRow', () => ({ UpdateRow: () => <span data-update-row /> }))
vi.mock('../WindowControls', () => ({ WindowControls: nothing }))
vi.mock('../Tip', () => ({ Tip: nothing }))
const tabs = vi.hoisted(() => ({ closed: 0 }))
vi.mock('../PageTabs', async (original) => {
  const real = await original<typeof import('../PageTabs')>()
  return {
    ...real,
    closeTab: (...args: Parameters<typeof real.closeTab>) => {
      tabs.closed += 1
      return real.closeTab(...args)
    },
  }
})

const { NewDesign } = await import('./NewDesign')
// Load the lazy module before the first Settings query starts its timeout.
await import('../Settings')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement

// happy-dom has no Web Animations: the tab strip's slides finish at once.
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
  tabs.closed = 0
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const MAC = /Mac/.test(navigator.platform)
const press = (key: string, repeat = false) =>
  act(async () => {
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        code: `Key${key.toUpperCase()}`,
        ctrlKey: !MAC,
        metaKey: MAC,
        repeat,
        bubbles: true,
        cancelable: true,
      }),
    )
  })

describe('the update', () => {
  it('is offered at the foot over Settings, not in the top bar, in the sidebar that shows both', async () => {
    await act(async () => root.render(<NewDesign />))
    const top = host.querySelector('.nd-top__actions')!
    expect(
      [...top.querySelectorAll('button')].map((one) => one.getAttribute('aria-label')),
    ).toEqual(['Search'])
    const row = host.querySelector('[data-update-row]')!
    expect(row.parentElement!.classList.contains('yl-foot')).toBe(true)
    expect(row.nextElementSibling!.textContent).toContain('Settings')
    // The top bar and the foot sit in one sidebar, closed and peeked together.
    expect(row.closest('.nd-rail')).toBe(top.closest('.nd-rail'))
  })

  it('stays in the sidebar while it is closed, for the peek to show', async () => {
    await act(async () => root.render(<NewDesign />))
    const toggle = host.querySelector<HTMLButtonElement>('.nd-toggle')!
    await act(async () => toggle.click())
    expect(host.querySelector('.nd')!.getAttribute('data-rail')).toBe('closed')
    expect(host.querySelector('.nd-rail [data-update-row]')).toBeTruthy()
  })
})

describe('New chat heading', () => {
  it('shows the original question above a single composer', async () => {
    await act(async () => root.render(<NewDesign />))
    const page = host.querySelector('.f-home-line')!.parentElement!
    expect(page.querySelector('h1')?.textContent).toBe('What are we building?')
    expect(page.querySelector('.f-home')).toBeNull()
    expect(page.matches('.nd-body')).toBe(true)
    expect(page.querySelectorAll(':scope > .yl-chat')).toHaveLength(1)
  })

  it('is absent in an open chat', async () => {
    localStorage.setItem('yolren.tabs', JSON.stringify({ tabs: [{ page: 'chat:abc' }], on: 0 }))
    await act(async () => root.render(<NewDesign />))
    expect(host.querySelector('.nd-body[data-page="chat"]')).toBeTruthy()
    expect(host.querySelector('.f-home-line')).toBeNull()
  })
})

describe('the window’s close key', () => {
  it('closes one thing per press: a held key’s repeats close nothing more', async () => {
    await act(async () => root.render(<NewDesign />))
    // Three tabs.
    await press('t')
    await press('t')
    await press('w')
    expect(tabs.closed).toBe(1)
    // The same key still held (as after it closed a pop-up window): its repeats close nothing.
    await press('w', true)
    await press('w', true)
    expect(tabs.closed).toBe(1)
    // The next press closes the next one.
    await press('w')
    expect(tabs.closed).toBe(2)
  })
})

describe('the Settings tab', () => {
  it('keeps the selected section when switching tabs and only handles Escape while active', async () => {
    await act(async () => root.render(<NewDesign />))
    const ui = within(host)
    await press(',')
    fireEvent.click(await ui.findByRole('button', { name: 'Appearance' }))
    const newChat = ui.getByRole('tab', { selected: false })
    const settings = ui.getByRole('tab', { selected: true })
    const body = ui.getByRole('region', { name: 'Settings' }).closest('.nd-body')!
    body.scrollTop = 120
    fireEvent.click(newChat)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(tabs.closed).toBe(0)
    fireEvent.click(settings)
    expect(ui.getByRole('button', { name: 'Appearance', current: 'page' })).toBeTruthy()
    expect(ui.getByRole('heading', { name: 'New chat page' })).toBeTruthy()
    expect(body.scrollTop).toBe(120)
    expect(ui.queryByText('Make your own')).toBeNull()
    expect(ui.queryByText('Colour bands')).toBeNull()
    expect(ui.getByRole('heading', { name: 'Theme' })).toBeTruthy()

    fireEvent.click(newChat)
    await press('/')
    expect(ui.getByRole('button', { name: 'Keyboard shortcuts', current: 'page' })).toBeTruthy()
    expect(body.scrollTop).toBe(0)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(tabs.closed).toBe(1)
  })
})
