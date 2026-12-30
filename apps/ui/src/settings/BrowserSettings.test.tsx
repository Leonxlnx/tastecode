// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserExtension, ExtensionsAnswer } from '../features/browser/shell'
import { BrowserSettings } from './BrowserSettings'
import { closeInnermost } from './escape'

vi.mock('../running', () => ({ drawRunning: () => () => {} }))
// Settings' heading only: the whole Settings module would start the window's demo engine.
vi.mock('../Settings', () => ({ Heading: ({ title }: { title: string }) => <h2>{title}</h2> }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const helper: BrowserExtension = {
  folder: 'helper-1a2b3c4d',
  name: 'Helper',
  version: '1.0',
  description: 'Marks pages',
  enabled: true,
}

const shell = {
  browserExtensions: vi.fn(async (): Promise<ExtensionsAnswer> => ({ extensions: [helper] })),
  addBrowserExtension: vi.fn(async (): Promise<ExtensionsAnswer> => ({
    extensions: [helper],
    error: 'This folder has no readable manifest.json.',
  })),
  setBrowserExtensionEnabled: vi.fn(
    async (_folder: string, enabled: boolean): Promise<ExtensionsAnswer> => ({
      extensions: [{ ...helper, enabled }],
    }),
  ),
  removeBrowserExtension: vi.fn(async (): Promise<ExtensionsAnswer> => ({ extensions: [] })),
  browserSitePermissions: vi.fn(async () => [
    { site: 'https://meet.example', permissions: { camera: 'allow', notifications: 'block' } },
  ]),
  forgetBrowserSite: vi.fn(async () => []),
  clearBrowserData: vi.fn(async () => undefined),
}
;(globalThis as { harness?: unknown }).harness = shell

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const button = (text: string) =>
  [...host.querySelectorAll('button')].find((one) => one.textContent?.trim() === text)!
const settle = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 0)))

describe('Settings › Browser', () => {
  it('lists the extensions and the sites, and turns an extension off', async () => {
    act(() => root.render(<BrowserSettings />))
    await settle()
    expect(host.textContent).toContain('Helper')
    expect(host.textContent).toContain('Version 1.0 · Marks pages')
    expect(host.textContent).toContain('meet.example')
    expect(host.textContent).toContain('Camera allowed · Notifications blocked')

    const toggle = host.querySelector<HTMLButtonElement>('button[role="switch"]')!
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    act(() => toggle.click())
    await settle()
    expect(shell.setBrowserExtensionEnabled).toHaveBeenCalledWith('helper-1a2b3c4d', false)
    expect(host.querySelector('button[role="switch"]')!.getAttribute('aria-checked')).toBe('false')
  })

  it('says in full under its row why one did not load, where the row cuts it', async () => {
    const error =
      'Manifest version 2 is no longer supported. Ask its maker for a version 3 package.'
    shell.browserExtensions.mockResolvedValueOnce({ extensions: [{ ...helper, error }] })
    act(() => root.render(<BrowserSettings />))
    await settle()
    expect(host.querySelector('.yl-set__detail .yl-set__note')?.textContent).toBe(
      `Didn’t load: ${error}`,
    )
  })

  it('says why an extension was not added', async () => {
    act(() => root.render(<BrowserSettings />))
    await settle()
    act(() => button('Add from a folder…').click())
    await settle()
    expect(host.textContent).toContain('This folder has no readable manifest.json.')
  })

  it('asks before removing an extension and before clearing the data', async () => {
    act(() => root.render(<BrowserSettings />))
    await settle()
    act(() => button('Remove').click())
    expect(shell.removeBrowserExtension).not.toHaveBeenCalled()
    act(() => host.querySelectorAll<HTMLButtonElement>('button[data-ink]')[0]!.click())
    await settle()
    expect(shell.removeBrowserExtension).toHaveBeenCalledWith('helper-1a2b3c4d')
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 260)))
    // The row that adds one says enough by itself.
    expect(host.textContent).toContain('Chrome extensionsAdd from a folder…')

    act(() =>
      [...host.querySelectorAll('button')]
        .find((b) => b.textContent === 'Clear browsing data')!
        .click(),
    )
    expect(shell.clearBrowserData).not.toHaveBeenCalled()
    act(() => button('Clear').click())
    await settle()
    expect(shell.clearBrowserData).toHaveBeenCalledOnce()
    expect(host.querySelector('.yl-set__end')!.textContent).toBe('Cleared')

    act(() => button('Forget').click())
    await settle()
    expect(shell.forgetBrowserSite).toHaveBeenCalledWith('https://meet.example')
    expect(host.textContent).toContain('Sites that ask for your camera')
  })

  it('reads the site permissions again after clearing the data, which forgets them', async () => {
    act(() => root.render(<BrowserSettings />))
    await settle()
    expect(host.textContent).toContain('meet.example')
    shell.browserSitePermissions.mockResolvedValueOnce([])
    act(() =>
      [...host.querySelectorAll('button')]
        .find((b) => b.textContent === 'Clear browsing data')!
        .click(),
    )
    act(() => button('Clear').click())
    await settle()
    expect(host.querySelector('.yl-set__end')!.textContent).toBe('Cleared')
    // The row closes its place first (Fold.tsx): nothing in it can be pressed by then.
    const row = [...host.querySelectorAll('.yl-room')].find((one) =>
      one.textContent!.includes('meet.example'),
    )
    expect(row!.matches('[inert]:not([data-open])')).toBe(true)
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 260)))
    expect(host.textContent).not.toContain('meet.example')
    expect(host.textContent).toContain('Sites that ask for your camera')
  })

  it('asks under its row, which keeps the keyboard, and Escape closes only the question', async () => {
    shell.clearBrowserData.mockClear()
    act(() => root.render(<BrowserSettings />))
    await settle()
    const row = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === 'Clear browsing data',
    )!
    expect(closeInnermost()).toBe(false)
    row.focus()
    act(() => row.click())
    expect(row.isConnected).toBe(true)
    expect(document.activeElement).toBe(row)
    button('Clear').focus()
    act(() => expect(closeInnermost()).toBe(true))
    expect(document.activeElement).toBe(row)
    expect(shell.clearBrowserData).not.toHaveBeenCalled()
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 260)))
    expect(host.textContent).not.toContain('Sign out of every site')
  })

  it('reads them again also when clearing a session failed, and keeps Cleared when only that read fails', async () => {
    const openClear = () => {
      act(() =>
        [...host.querySelectorAll('button')]
          .find((b) => b.textContent === 'Clear browsing data')!
          .click(),
      )
      act(() => button('Clear').click())
    }
    act(() => root.render(<BrowserSettings />))
    await settle()
    shell.clearBrowserData.mockRejectedValueOnce(new Error('busy'))
    shell.browserSitePermissions.mockResolvedValueOnce([])
    openClear()
    await settle()
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(
      'Not everything could be cleared. Try again.',
    )
    expect(host.querySelector('.yl-set__end')).toBeNull()
    expect(host.textContent).toContain('Sites that ask for your camera')

    shell.browserSitePermissions.mockRejectedValueOnce(new Error('gone'))
    openClear()
    await settle()
    expect(host.querySelector('.yl-set__end')!.textContent).toBe('Cleared')
  })
})
