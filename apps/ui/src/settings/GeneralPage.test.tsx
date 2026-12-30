// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
  revealEntry: () => {},
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../system', () => ({ WINDOWS: true }))
vi.mock('../features/sidebar/ArchiveSetting', () => ({ ArchiveSetting: () => null }))
vi.mock('../chat/store', async (original) => ({
  ...(await original<object>()),
  testNotification: () => Promise.resolve(true),
}))

const { Settings } = await import('../Settings')
const { notifySound } = await import('../features/notify/sound')
const { setNotifyLevel } = await import('../chat/store')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

let root: Root
let page: HTMLElement
beforeEach(() => {
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  act(() => root.render(<Settings section="general" onClose={() => {}} />))
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

describe('Settings › General: Play a sound', () => {
  const row = () =>
    [
      ...page.querySelectorAll<HTMLButtonElement>('button[aria-pressed], button[role="switch"]'),
    ].find((one) => one.textContent?.includes('Play a sound'))
  it('is on until it is switched off, and stays off', () => {
    expect(notifySound()).toBe(true)
    act(() => row()!.click())
    expect(notifySound()).toBe(false)
    act(() => row()!.click())
    expect(notifySound()).toBe(true)
  })

  it('is not asked where no notification is sent', () => {
    act(() => setNotifyLevel('off'))
    const room = row()?.closest('.yl-room')
    expect(!row() || !room?.hasAttribute('data-open')).toBe(true)
    act(() => setNotifyLevel('all'))
    expect(row()).toBeDefined()
  })
})

describe('Settings › General: Try a notification', () => {
  it('says where Windows shows the notification', async () => {
    await act(async () =>
      [...page.querySelectorAll('button')]
        .find((one) => one.textContent?.trim() === 'Send')!
        .click(),
    )
    expect(page.querySelector('[role="status"]')?.textContent).toBe(
      'Sent, at the bottom right of your screen.',
    )
  })
})

describe('Settings › General: Try a notification on a Mac', () => {
  it('says in one line where to allow it', async () => {
    act(() => root.unmount())
    vi.resetModules()
    vi.stubGlobal('navigator', { ...navigator, userAgent: 'Mozilla/5.0 (Macintosh) Mac OS X' })
    const again = (await import('../Settings')).Settings
    vi.unstubAllGlobals()
    root = createRoot(page)
    await act(async () => root.render(createElement(again, { section: 'general', onClose() {} })))
    await act(async () =>
      [...page.querySelectorAll('button')]
        .find((one) => one.textContent?.trim() === 'Send')!
        .click(),
    )
    const said = page.querySelector('[role="status"]')?.textContent ?? ''
    expect(said).toBe('Sent. Not there? Allow it in System Settings.')
    // The room the row has for it, in one line.
    expect(said.length).toBeLessThan(50)
  })
})
