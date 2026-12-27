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
  it('stands above a single composer, with the page’s name for who cannot see it', async () => {
    await act(async () => root.render(<NewDesign />))
    const page = host.querySelector('.f-home-line')!.parentElement!
    expect(page.querySelector('h1')?.textContent).toBe('New chat')
    expect(page.querySelectorAll('.f-home-line .f-face')).toHaveLength(1)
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

describe('the Settings pop-up', () => {
  it('closes with the close key while only one tab is open', async () => {
    await act(async () => root.render(<NewDesign />))
    await press(',')
    await within(host).findByRole('dialog', { name: 'Settings' })
    expect(host.querySelectorAll('.yl-mtabs [role="tab"]').length).toBe(1)
    await press('w')
    expect(host.querySelector('.f-set')!.hasAttribute('data-closing')).toBe(true)
    expect(host.querySelectorAll('.yl-mtabs [role="tab"]').length).toBe(1)
  })

  it('keeps its page and its place when it is closed, and the tabs under it stay', async () => {
    await act(async () => root.render(<NewDesign />))
    const ui = within(host)
    await press('t')
    const count = ui.getAllByRole('tab').length
    await press(',')
    const sheet = within(await ui.findByRole('dialog', { name: 'Settings' }))
    fireEvent.click(sheet.getByRole('tab', { name: 'Appearance' }))
    expect(sheet.getByRole('heading', { name: 'New chat' })).toBeTruthy()
    expect(sheet.queryByText('Make your own')).toBeNull()
    expect(sheet.queryByText('Colour bands')).toBeNull()
    const body = host.querySelector('.f-set__body')!
    body.scrollTop = 120
    fireEvent.scroll(body)

    // The close key closes the pop-up, not the tab under it.
    await press('w')
    expect(tabs.closed).toBe(0)
    expect(host.querySelector('.f-set')!.hasAttribute('data-closing')).toBe(true)
    await press(',')
    expect(sheet.getByRole('tab', { name: 'Appearance', selected: true })).toBeTruthy()
    expect(body.scrollTop).toBe(120)

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(host.querySelector('.f-set')!.hasAttribute('data-closing')).toBe(true)
    await press('/')
    expect(sheet.getByRole('tab', { name: 'Shortcuts', selected: true })).toBeTruthy()
    expect(body.scrollTop).toBe(0)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(tabs.closed).toBe(0)
    expect(host.querySelectorAll('.yl-mtabs [role="tab"]').length).toBe(count)
  })
})
