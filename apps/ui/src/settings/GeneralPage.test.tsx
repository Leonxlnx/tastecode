// @vitest-environment happy-dom
import { act } from 'react'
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
const system = vi.hoisted(() => ({
  state: 'on',
  tried: { sent: true, state: 'on' },
  opened: 0,
}))
vi.mock('../features/notify/system', () => ({
  notificationState: async () => system.state,
  testNotification: async () => system.tried,
  canOpenNotificationSettings: () => true,
  openNotificationSettings: () => (system.opened += 1),
  showNotification: () => true,
  showUrgent: async () => system.tried,
  takeBack: () => {},
}))

const { Settings } = await import('../Settings')
const { notifySound } = await import('../features/notify/sound')
const { notifyAbout, setNotifyLevel } = await import('../features/notify/choices')
const { heldWords } = await import('../features/notify/words')
const { triedWords } = await import('./Notifications')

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

const press = (name: string) =>
  act(async () =>
    [...page.querySelectorAll('button')]
      .find((one) =>
        (one.getAttribute('aria-label') ?? one.textContent ?? '').trim().startsWith(name),
      )!
      .click(),
  )

describe('Settings › General: what you are told about', () => {
  it('has a switch for each, and asks about no sound once all are off', async () => {
    expect(notifyAbout()).toEqual({ done: true, needs: true, failed: true })
    await press('When a chat is done')
    expect(notifyAbout()).toEqual({ done: false, needs: true, failed: true })
    await press('When a chat needs you')
    await press('When a chat hits an error')
    expect(notifyAbout()).toEqual({ done: false, needs: false, failed: false })
    act(() => setNotifyLevel('all'))
  })
})

describe('Settings › General: Try a notification', () => {
  it('says where Windows shows it', async () => {
    await press('Send a test')
    expect(page.querySelector('[role="status"]')?.textContent).toBe(
      'Sent, at the bottom right of your screen.',
    )
  })

  it('says that Windows keeps it quiet, and leads to where that is set', async () => {
    system.tried = { sent: true, state: 'quiet' }
    await press('Send a test')
    system.tried = { sent: true, state: 'on' }
    expect(page.querySelector('[role="status"]')?.textContent).toBe(
      'Sent, quietly: look in the list of notifications.',
    )
    expect(page.textContent).toContain('Do not disturb is on')
    await press('Open the notification settings of Windows')
    expect(system.opened).toBe(1)
  })
})

describe('Settings › General: a system that holds notifications back', () => {
  it('is read as the page opens, and again when the window comes back from the system’s page', async () => {
    act(() => root.unmount())
    system.state = 'app-off'
    root = createRoot(page)
    await act(async () => root.render(<Settings section="general" onClose={() => {}} />))
    expect(page.textContent).toContain('Windows blocks notifications from')
    system.state = 'on'
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    await act(async () => void window.dispatchEvent(new Event('focus')))
    const line = [...page.querySelectorAll('.yl-room')].find((one) =>
      one.textContent?.includes('Windows blocks'),
    )
    expect(!line || !line.hasAttribute('data-open')).toBe(true)
    vi.restoreAllMocks()
  })

  it('is said in one short line for each way, and not where nobody can say', () => {
    for (const state of [
      'quiet',
      'urgent-only',
      'list-only',
      'app-off',
      'all-off',
      'unasked',
    ] as const) {
      const said = heldWords(state, 'Windows')!
      expect(said.label.length).toBeLessThan(50)
      expect(said.info.length).toBeLessThan(60)
      expect(triedWords({ sent: true, state }, 'Windows', false).length).toBeLessThan(52)
    }
    expect(heldWords('on')).toBeNull()
    expect(heldWords('unknown')).toBeNull()
  })

  it('may be a Focus on a Mac, which tells no app', () => {
    expect(triedWords({ sent: true, state: 'on' }, 'macOS', true)).toBe(
      'Sent. Not there? A Focus may hold it back.',
    )
  })
})
