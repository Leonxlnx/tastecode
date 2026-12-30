// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { UpdateState } from '../../shell'

vi.mock('../../running', () => ({ drawRunning: () => () => {} }))

// The real update logic (updates.ts) behind a stand-in shell bridge and server gate.
const fake = vi.hoisted(() => ({
  state: { status: 'current', currentVersion: '0.4.2' } as UpdateState,
  listeners: new Set<(state: UpdateState) => void>(),
  running: 0,
  goOn: false,
  stopped: 0,
  installUpdate: undefined as unknown as Mock,
  checkForUpdates: undefined as unknown as Mock,
}))
vi.mock('../../signals', async () => {
  const { createUpdates } = await import('../../updates')
  const { useSyncExternalStore } = await import('react')
  fake.installUpdate = vi.fn(async () => false)
  fake.checkForUpdates = vi.fn(async () => fake.state)
  const updates = createUpdates({
    bridge: {
      getUpdateState: async () => fake.state,
      checkForUpdates: fake.checkForUpdates as () => Promise<UpdateState>,
      installUpdate: fake.installUpdate as () => Promise<boolean>,
      onUpdateState: (listener) => {
        fake.listeners.add(listener)
        return () => fake.listeners.delete(listener)
      },
    },
    gate: {
      runningChats: async () => ({ count: fake.running, goOn: fake.goOn }),
      stopRunningChats: async () => void (fake.stopped += 1),
    },
  })
  return {
    updates,
    useUpdate: () => useSyncExternalStore(updates.subscribe, updates.update),
    useInstall: () => useSyncExternalStore(updates.subscribe, updates.install),
  }
})

import { updates } from '../../signals'
import { SettingsRow } from './SettingsRow'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const READY: UpdateState = { status: 'ready', currentVersion: '0.4.2', version: '0.5.0' }
const push = (state: UpdateState) =>
  act(() => {
    fake.state = state
    for (const listener of fake.listeners) listener(state)
  })
const settle = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 0)))

let root: Root
let host: HTMLElement
const row = () => host.querySelector<HTMLButtonElement>('.yl-foot__update')
const settings = () => host.querySelector<HTMLButtonElement>('.yl-foot__settings')!
/** The line over the row, when something went wrong. */
/** The reason on screen, not one whose room is closing (Fold.tsx). */
const why = () =>
  [...host.querySelectorAll('[role="alert"]')]
    .find((one) => !one.closest('[inert]'))
    ?.textContent?.trim()
const menuText = () => document.body.textContent ?? ''
const toggle = vi.fn()

beforeEach(async () => {
  host = document.createElement('div')
  // The window's shell, where the question's menu is laid (ChoiceMenu.tsx).
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
  fake.running = 0
  fake.goOn = false
  fake.stopped = 0
  fake.installUpdate.mockClear()
  fake.checkForUpdates.mockClear()
  toggle.mockClear()
  act(() => root.render(<SettingsRow open={false} onToggle={toggle} />))
  await settle()
})
afterEach(async () => {
  act(() => updates.cancelInstall())
  act(() => updates.reportRunningChats(0))
  await push({ status: 'current', currentVersion: '0.4.2' })
  act(() => root.unmount())
  host.remove()
})

describe('the update row at the sidebar foot', () => {
  it('is not there without news, and Settings is the foot alone', async () => {
    await push({ status: 'current', currentVersion: '0.4.2' })
    expect(row()).toBeNull()
    expect(host.querySelectorAll('.yl-foot button')).toHaveLength(1)
  })

  it('offers a ready update over Settings, with its version, and installs at once on a press', async () => {
    await push(READY)
    const buttons = [...host.querySelectorAll('.yl-foot button')]
    expect(buttons[0]).toBe(row())
    expect(buttons[1]).toBe(settings())
    expect(row()!.dataset.state).toBe('ready')
    expect(row()!.querySelector('.yl-foot__text')!.textContent).toBe('Update')
    expect(row()!.querySelector('.yl-foot__version')!.textContent).toBe('0.5.0')
    expect(row()!.getAttribute('aria-label')).toBe('Update Syntax to 0.5.0 and restart')
    await act(async () => row()!.click())
    await settle()
    expect(fake.installUpdate).toHaveBeenCalledTimes(1)
  })

  it('closes its place when the news is gone, and cannot be pressed meanwhile', async () => {
    await push(READY)
    await push({ status: 'current', currentVersion: '0.4.2' })
    expect(row()!.closest<HTMLElement>('.yl-room')!.inert).toBe(true)
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 260)))
    expect(row()).toBeNull()
  })

  it('says how far a download is, and cannot be pressed meanwhile', async () => {
    await push({ ...READY, status: 'downloading', progress: 42 })
    expect(row()!.querySelector('.yl-foot__text')!.textContent).toBe('Downloading update')
    expect(row()!.querySelector('.yl-foot__version')!.textContent).toBe('42%')
    expect(row()!.getAttribute('aria-label')).toBe('Downloading update · 42%')
    expect(row()!.dataset.state).toBe('busy')
    expect(row()!.disabled).toBe(true)
  })

  it('says it is getting the update ready', async () => {
    await push({ ...READY, status: 'preparing' })
    expect(row()!.textContent).toBe('Getting the update ready')
    expect(row()!.disabled).toBe(true)
  })

  it('asks while chats run, then waits for them and says for how many', async () => {
    await push(READY)
    act(() => updates.reportRunningChats(2))
    await act(async () => row()!.click())
    await settle()
    expect(fake.installUpdate).not.toHaveBeenCalled()
    expect(row()!.getAttribute('aria-expanded')).toBe('true')
    expect(menuText()).toContain('Update when they finish')
    expect(menuText()).toContain('Stop 2 chats and update')
    act(() => updates.installWhenChatsFinish())
    expect(row()!.dataset.state).toBe('waiting')
    expect(row()!.querySelector('.yl-foot__text')!.textContent).toBe('Waits for 2 chats')
    expect(row()!.getAttribute('aria-label')).toBe('Installs when 2 chats finish. Update options')
    expect(row()!.disabled).toBe(false)
  })

  it('speaks of one chat when one runs, and of several when they do', async () => {
    await push(READY)
    act(() => updates.reportRunningChats(1))
    await act(async () => row()!.click())
    await settle()
    expect(menuText()).toContain('Update when it finishes')
    expect(menuText()).toContain('Installs by itself once 1 chat ends')
    expect(menuText()).toContain('Its turn ends now and Syntax restarts.')
    act(() => updates.cancelInstall())
    await settle()

    act(() => updates.reportRunningChats(2))
    await act(async () => row()!.click())
    await settle()
    expect(menuText()).toContain('Update when they finish')
    expect(menuText()).toContain('Their turns end now and Syntax restarts.')
  })

  it('updates now without stopping chats that go on after it, and says so', async () => {
    fake.goOn = true
    await push(READY)
    act(() => updates.reportRunningChats(3))
    await act(async () => row()!.click())
    await settle()
    expect(menuText()).toContain('Update when they finish')
    expect(menuText()).toContain('They go on after the update')
    expect(menuText()).not.toMatch(/stop|turns? ends?/i)
    const now = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"], [role="option"]')]
      .filter((one) => one.textContent?.includes('Update now'))
      .at(-1)!
    await act(async () => now.click())
    await settle()
    expect(fake.installUpdate).toHaveBeenCalledTimes(1)
    expect(fake.stopped).toBe(0)
  })

  it('asks again when Update now would stop chats after all, and goes on waiting', async () => {
    // The menu's mark moves to the choice that is on, which this DOM can't draw.
    Element.prototype.animate ??= (() => ({
      cancel() {},
      finished: Promise.resolve(),
    })) as unknown as typeof Element.prototype.animate
    fake.goOn = true
    fake.running = 1
    await push(READY)
    act(() => updates.reportRunningChats(1))
    await act(async () => row()!.click())
    await settle()
    act(() => updates.installWhenChatsFinish())
    // "Continue after a restart" was switched off since the menu said that they go on.
    fake.goOn = false
    const now = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"], [role="option"]')]
      .filter((one) => one.textContent?.includes('Update now'))
      .at(-1)!
    await act(async () => now.click())
    await settle()
    expect(fake.installUpdate).not.toHaveBeenCalled()
    expect(row()!.getAttribute('aria-expanded')).toBe('true')
    expect(menuText()).toContain('Stop 1 chat and update')
    expect(row()!.querySelector('.yl-foot__text')!.textContent).toBe('Waits for 1 chat')
  })

  it('says why it failed, and retries', async () => {
    await push({
      status: 'error',
      currentVersion: '0.4.2',
      error: 'ENOSPC: no space left on device, write',
    })
    expect(row()!.dataset.state).toBe('error')
    expect(row()!.textContent).toBe('Try the update again')
    expect(why()).toBe('There isn’t enough free disk space for the update.')
    await act(async () => row()!.click())
    await settle()
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(fake.installUpdate).not.toHaveBeenCalled()
  })

  it('can be pressed again after an install that failed once it had started', async () => {
    fake.installUpdate.mockImplementationOnce(async () => true)
    await push(READY)
    await act(async () => row()!.click())
    await settle()
    expect(row()!.disabled).toBe(true)
    await push({ status: 'error', currentVersion: '0.4.2', error: 'net::ERR_FAILED' })
    expect(row()!.disabled).toBe(false)
    expect(row()!.textContent).toBe('Try the update again')
    expect(why()).toBe('Check your connection, then try again.')
  })

  it('installs a ready update again when it did not start, without another download', async () => {
    await push(READY)
    await act(async () => row()!.click())
    await settle()
    expect(why()).toBe('The update couldn’t be installed. Try again.')
    await act(async () => row()!.click())
    await settle()
    expect(fake.installUpdate).toHaveBeenCalledTimes(2)
    expect(fake.checkForUpdates).not.toHaveBeenCalled()
  })

  it('says that the last install did not take, and still offers it', async () => {
    await push({ ...READY, installFailed: true })
    expect(why()).toBe('Version 0.5.0 didn’t install last time. Press Update to try again.')
    expect(row()!.dataset.state).toBe('ready')
    await push(READY)
    expect(why()).toBeUndefined()
  })

  it('leaves Settings opening Settings, by pointer and by keyboard', async () => {
    await push(READY)
    await act(async () => settings().click())
    expect(toggle).toHaveBeenCalledTimes(1)
    settings().focus()
    expect(document.activeElement).toBe(settings())
    // A button's keyboard press arrives as a click with no pointer detail.
    await act(async () =>
      settings().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })),
    )
    expect(toggle).toHaveBeenCalledTimes(2)
  })
})
