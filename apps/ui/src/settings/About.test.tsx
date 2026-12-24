// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateState } from '../shell'
import type { InstallState } from '../updates'
import { About } from './About'

vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../chat/store', () => ({ openLink: vi.fn() }))
vi.mock('../host', () => ({ host: { engine: undefined } }))
const signals = vi.hoisted(() => ({
  update: { status: 'current', currentVersion: '1.2.3' } as UpdateState,
  install: { phase: 'idle' } as InstallState,
  check: vi.fn(async () => undefined),
  requestInstall: vi.fn(async () => {}),
}))
vi.mock('../signals', () => ({
  updates: {
    check: signals.check,
    source: vi.fn(),
    requestInstall: signals.requestInstall,
  },
  useUpdate: () => signals.update,
  useInstall: () => signals.install,
}))
// Settings' heading and switch only: the whole Settings module would start the window's engine.
vi.mock('../Settings', () => ({
  Heading: ({ title }: { title: string }) => <h2>{title}</h2>,
  Toggle: ({
    label,
    detail,
    on,
    onChange,
  }: {
    label: string
    detail: string
    on: boolean
    onChange: (on: boolean) => void
  }) => (
    <button role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <span className="label">{label}</span>
      <span className="detail">{detail}</span>
    </button>
  ),
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const bridge = () => ({
  isDesktop: true as const,
  getDiagnosticsEnabled: vi.fn(async () => false),
  setDiagnosticsEnabled: vi.fn(async (enabled: boolean) => enabled),
  openDiagnostics: vi.fn(async () => true),
  openLicences: vi.fn(async () => true),
})
let shell: ReturnType<typeof bridge> | undefined

let root: Root
let host: HTMLElement
beforeEach(() => {
  shell = bridge()
  ;(globalThis as { harness?: unknown }).harness = shell
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  signals.update = { status: 'current', currentVersion: '1.2.3' }
  signals.install = { phase: 'idle' }
  act(() => root.unmount())
  host.remove()
  delete (globalThis as { harness?: unknown }).harness
})

const settle = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 0)))
const toggle = () => host.querySelector<HTMLButtonElement>('button[role="switch"]')
const button = (text: string) =>
  [...host.querySelectorAll('button')].find((one) => one.textContent?.trim() === text)

describe('Settings › About › diagnostics', () => {
  it('shows the log switch off, as the shell keeps it, and says what it writes and where', async () => {
    act(() => root.render(<About />))
    await settle()
    expect(shell!.getDiagnosticsEnabled).toHaveBeenCalledOnce()
    expect(toggle()!.getAttribute('aria-checked')).toBe('false')
    // Its own section: two cards in one sheet cut into each other's corners.
    expect([...host.querySelectorAll('h2')].map((one) => one.textContent)).toEqual([
      'About',
      'Diagnostics',
      'Source',
    ])
    for (const sheet of host.querySelectorAll('.yl-set__sheet'))
      expect(sheet.querySelectorAll('.yl-set__card')).toHaveLength(1)
    expect(host.querySelector('.label')!.textContent).toBe(
      'Keep a diagnostics log on this computer',
    )
    expect(host.querySelector('.detail')!.textContent).toBe(
      'Writes crashes, hangs and errors of the app’s window to a file that stays on this computer',
    )
  })

  it('turns the log on through the shell and keeps what the shell answers', async () => {
    act(() => root.render(<About />))
    await settle()
    act(() => toggle()!.click())
    await settle()
    expect(shell!.setDiagnosticsEnabled).toHaveBeenCalledWith(true)
    expect(toggle()!.getAttribute('aria-checked')).toBe('true')
  })

  it('flips back when the shell could not save it', async () => {
    shell!.setDiagnosticsEnabled.mockRejectedValueOnce(new Error('read-only'))
    act(() => root.render(<About />))
    await settle()
    act(() => toggle()!.click())
    await settle()
    expect(toggle()!.getAttribute('aria-checked')).toBe('false')
  })

  it('opens the log’s folder through the shell', async () => {
    act(() => root.render(<About />))
    await settle()
    act(() => button('Open diagnostics folder')!.click())
    await settle()
    expect(shell!.openDiagnostics).toHaveBeenCalledOnce()
  })

  it('shows neither outside the desktop app', async () => {
    delete (globalThis as { harness?: unknown }).harness
    act(() => root.render(<About />))
    await settle()
    expect(toggle()).toBeNull()
    expect(button('Open diagnostics folder')).toBeUndefined()
    expect(host.textContent).toContain('Browser')
  })
})

describe('Settings › About › open-source licences', () => {
  it('has a row under Source whose button opens the licences’ folder through the shell', async () => {
    act(() => root.render(<About />))
    await settle()
    const headings = [...host.querySelectorAll('h2')].map((one) => one.textContent)
    expect(headings.at(-1)).toBe('Source')
    expect(host.textContent).toContain('Open-source licences')
    act(() => button('Open folder')!.click())
    await settle()
    expect(shell!.openLicences).toHaveBeenCalledOnce()
  })

  it('is not there outside the desktop app, or in a shell that cannot open the folder', async () => {
    delete (globalThis as { harness?: unknown }).harness
    act(() => root.render(<About />))
    await settle()
    expect(button('Open folder')).toBeUndefined()
    act(() => root.unmount())
    root = createRoot(host)
    const older = bridge() as Partial<ReturnType<typeof bridge>>
    delete older.openLicences
    ;(globalThis as { harness?: unknown }).harness = older
    act(() => root.render(<About />))
    await settle()
    expect(button('Open folder')).toBeUndefined()
    expect(host.textContent).not.toContain('Open-source licences')
  })
})

describe("Settings › About's updates", () => {
  const draw = (update: UpdateState) => {
    signals.update = update
    act(() => root.render(<About />))
    return [...host.querySelectorAll('button')].find((button) =>
      ['Update', 'Retry', 'Check for updates'].includes(button.textContent ?? ''),
    )!
  }

  it('offers a ready update as Update', async () => {
    const button = draw({ status: 'ready', currentVersion: '1.2.3', version: '1.3.0' })
    expect(button.textContent).toBe('Update')
    await act(async () => button.click())
    expect(signals.requestInstall).toHaveBeenCalledOnce()
  })

  it('says why an update failed, with Retry', async () => {
    const button = draw({
      status: 'error',
      currentVersion: '1.2.3',
      error: 'GitHub answered the update check with HTTP 502.',
    })
    expect(button.textContent).toBe('Retry')
    const line = host.querySelector<HTMLElement>('.yl-set__note--error')!
    expect(line.textContent).toBe(
      'The update didn’t work. GitHub has trouble answering right now. Try again in a few minutes.',
    )
    // The updater's own words stay within reach.
    expect(line.title).toBe('GitHub answered the update check with HTTP 502.')
    await act(async () => button.click())
    expect(signals.check).toHaveBeenCalledOnce()
  })

  it('speaks of one chat when one runs, and of several when they do', () => {
    const said = (install: InstallState) => {
      signals.install = install
      draw({ status: 'ready', currentVersion: '1.2.3', version: '1.3.0' })
      return host.querySelector('.yl-set__account')!.textContent
    }
    const one = said({ phase: 'confirming', running: 1 })
    expect(one).toContain('1 chat still running')
    expect(one).toContain('Restarting stops it.')
    expect(one).toContain('When it finishes')
    const several = said({ phase: 'confirming', running: 2 })
    expect(several).toContain('Restarting stops them.')
    expect(several).toContain('When they finish')
    expect(said({ phase: 'waiting', running: 1 })).toContain('by itself once the chat ends.')
    expect(said({ phase: 'waiting', running: 2 })).toContain('by itself once they end.')
    expect(said({ phase: 'stopping', running: 1 })).toContain('Stopping the chat…')
    expect(said({ phase: 'stopping', running: 2 })).toContain('Stopping chats…')
  })

  it('says that a version did not install the last time', () => {
    draw({ status: 'ready', currentVersion: '1.2.3', version: '1.3.0', installFailed: true })
    expect(host.querySelector('.yl-set__note--error')!.textContent).toBe(
      'Version 1.3.0 didn’t install last time. Press Update to try again.',
    )
  })
})
