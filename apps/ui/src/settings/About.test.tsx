// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateState } from '../shell'
import type { InstallState } from '../updates'
import { About } from './About'
import { closeInnermost } from './escape'

vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../chat/store', () => ({ openLink: vi.fn() }))
const feedback = vi.hoisted(() => ({ enabled: false, open: vi.fn() }))
vi.mock('../features/feedback/feedback', () => ({
  useCanSendFeedback: () => feedback.enabled,
  openFeedback: feedback.open,
}))
vi.mock('../host', () => ({ host: { engine: true, on: () => () => {}, send: () => {} } }))
const signals = vi.hoisted(() => ({
  update: { status: 'current', currentVersion: '1.2.3' } as UpdateState,
  install: { phase: 'idle' } as InstallState,
  check: vi.fn(async () => undefined),
  source: vi.fn(async () => ({ localCommit: '123456789', upToDate: true })),
  requestInstall: vi.fn(async () => {}),
  cancelInstall: vi.fn(),
}))
vi.mock('../signals', () => ({
  updates: {
    check: signals.check,
    source: signals.source,
    requestInstall: signals.requestInstall,
    cancelInstall: signals.cancelInstall,
    install: () => signals.install,
    // "Continue after a restart" was switched off since: nothing is done, it waits as before.
    updateNow: async () => void (signals.install = { phase: 'waiting', running: 1 }),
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
HTMLElement.prototype.showPopover ??= () => {}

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
const labelled = (label: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
const LICENCES = 'Open the folder of the open-source licenses'

describe('Settings › About › diagnostics', () => {
  it('shows the log switch off, as the shell keeps it, and says where it stays', async () => {
    act(() => root.render(<About />))
    await settle()
    expect(shell!.getDiagnosticsEnabled).toHaveBeenCalledOnce()
    expect(toggle()!.getAttribute('aria-checked')).toBe('false')
    expect(toggle()!.getAttribute('aria-label')).toBe('Keep an error log')
    expect(host.textContent).toContain('Only on this computer')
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
    act(() => labelled('Open the folder of the error log')!.click())
    await settle()
    expect(shell!.openDiagnostics).toHaveBeenCalledOnce()
  })

  it('shows neither outside the desktop app', async () => {
    delete (globalThis as { harness?: unknown }).harness
    act(() => root.render(<About />))
    await settle()
    expect(toggle()).toBeNull()
    expect(labelled('Open the folder of the error log')).toBeNull()
    expect(host.textContent).toContain('In the browser')
  })
})

describe('Settings › About › open-source licences', () => {
  it('has a row whose button opens the licences’ folder through the shell', async () => {
    act(() => root.render(<About />))
    await settle()
    expect(host.textContent).toContain('Open-source licenses')
    act(() => labelled(LICENCES)!.click())
    await settle()
    expect(shell!.openLicences).toHaveBeenCalledOnce()
  })

  it('is not there outside the desktop app, or in a shell that cannot open the folder', async () => {
    delete (globalThis as { harness?: unknown }).harness
    act(() => root.render(<About />))
    await settle()
    expect(labelled(LICENCES)).toBeNull()
    act(() => root.unmount())
    root = createRoot(host)
    const older = bridge() as Partial<ReturnType<typeof bridge>>
    delete older.openLicences
    ;(globalThis as { harness?: unknown }).harness = older
    act(() => root.render(<About />))
    await settle()
    expect(labelled(LICENCES)).toBeNull()
    expect(host.textContent).not.toContain('Open-source licenses')
  })
})

describe("Settings › About's updates", () => {
  beforeEach(() => {
    signals.check.mockClear()
    signals.source.mockClear()
  })

  const draw = (update: UpdateState) => {
    signals.update = update
    act(() => root.render(<About />))
    return [...host.querySelectorAll('button')].find((button) =>
      /^(Update now|Try again|Check for updates)/.test(button.getAttribute('aria-label') ?? ''),
    )!
  }

  it('shows only the version of a packaged test build even with a server', async () => {
    Object.assign(shell!, { testBuild: true })
    const currentVersion = '0.6.0-test.2986+8ae3709'
    draw({ status: 'unsupported', currentVersion })
    await settle()
    expect(host.querySelector('.f-about__app p')!.textContent).toBe(`Version ${currentVersion}`)
    expect(labelled('Check for updates')).toBeNull()
    expect(signals.source).not.toHaveBeenCalled()
    expect(signals.check).not.toHaveBeenCalled()
  })

  it('compares a source checkout with GitHub through the server', async () => {
    const button = draw({ status: 'unsupported', currentVersion: '0.6.0' })
    await act(async () => button.click())
    expect(signals.source).toHaveBeenCalledOnce()
    expect(signals.check).not.toHaveBeenCalled()
    expect(host.querySelector('.f-about__app p')!.textContent).toContain('1234567 · Up to date')
  })

  it('uses the app updater for a release', async () => {
    const button = draw({ status: 'idle', currentVersion: '0.6.0' })
    await act(async () => button.click())
    expect(signals.check).toHaveBeenCalledOnce()
    expect(signals.source).not.toHaveBeenCalled()
  })

  it('is one button from the check to the update, and says which version', async () => {
    const first = draw({ status: 'idle', currentVersion: '1.2.3' })
    expect(first.getAttribute('aria-label')).toBe('Check for updates')
    signals.update = {
      status: 'downloading',
      currentVersion: '1.2.3',
      version: '1.3.0',
      progress: 40,
    }
    act(() => root.render(<About />))
    expect(first.getAttribute('aria-label')).toBe('Downloading 1.3.0')
    expect(first.getAttribute('aria-disabled')).toBe('true')
    expect(first.querySelector<HTMLElement>('.f-about__fill')!.style.width).toBe('40%')
    expect(draw({ status: 'ready', currentVersion: '1.2.3', version: '1.3.0' })).toBe(first)
  })

  it('offers a ready update as Update now', async () => {
    const button = draw({ status: 'ready', currentVersion: '1.2.3', version: '1.3.0' })
    expect(button.getAttribute('aria-label')).toBe('Update now to version 1.3.0')
    await act(async () => button.click())
    expect(signals.requestInstall).toHaveBeenCalledOnce()
  })

  it('says why an update failed, with Try again', async () => {
    const button = draw({
      status: 'error',
      currentVersion: '1.2.3',
      error: 'GitHub answered the update check with HTTP 502.',
    })
    expect(button.getAttribute('aria-label')).toBe('Try again')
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
      return host.textContent
    }
    const one = said({ phase: 'confirming', running: 1 })
    expect(one).toContain('1 chat still running')
    expect(one).toContain('Restarting stops it.')
    expect(one).toContain('When it finishes')
    const several = said({ phase: 'confirming', running: 2 })
    expect(several).toContain('Restarting stops them.')
    expect(several).toContain('When they finish')
    const goesOn = said({ phase: 'confirming', running: 3, goOn: 3 })
    expect(goesOn).toContain('They go on after the update.')
    expect(goesOn).toContain('Update now')
    expect(goesOn).not.toMatch(/stop/i)
    expect(said({ phase: 'waiting', running: 1 })).toContain('by itself once the chat ends.')
    expect(said({ phase: 'waiting', running: 2 })).toContain('by itself once they end.')
    expect(said({ phase: 'stopping', running: 1 })).toContain('Stopping the chat…')
    expect(said({ phase: 'stopping', running: 2 })).toContain('Stopping chats…')
  })

  it('closes its question with Escape, and not all of Settings', () => {
    signals.install = { phase: 'confirming', running: 1 }
    draw({ status: 'ready', currentVersion: '1.2.3', version: '1.3.0' })
    act(() => void expect(closeInnermost()).toBe(true))
    expect(signals.cancelInstall).toHaveBeenCalledOnce()

    signals.install = { phase: 'waiting', running: 1 }
    draw({ status: 'ready', currentVersion: '1.2.3', version: '1.3.0' })
    const now = [...host.querySelectorAll('button')].find(
      (one) => one.textContent === 'Install now',
    )
    act(() => now!.click())
    expect(host.textContent).toContain('Keep waiting')
    act(() => void expect(closeInnermost()).toBe(true))
    // It goes on waiting: only the second question is gone, and the next Escape is Settings' own.
    expect(host.textContent).not.toContain('Keep waiting')
    expect(signals.cancelInstall).toHaveBeenCalledOnce()
    expect(closeInnermost()).toBe(false)
  })

  it('asks when Install now would stop a chat that was to go on', async () => {
    signals.install = { phase: 'waiting', running: 1, goOn: 1 }
    draw({ status: 'ready', currentVersion: '1.2.3', version: '1.3.0' })
    const now = [...host.querySelectorAll('button')].find(
      (one) => one.textContent === 'Install now',
    )
    await act(async () => now!.click())
    expect(host.textContent).toContain('Stop 1 chat now?')
    expect(host.textContent).toContain('Keep waiting')
  })

  it('says that a version did not install the last time', () => {
    draw({ status: 'ready', currentVersion: '1.2.3', version: '1.3.0', installFailed: true })
    expect(host.querySelector('.yl-set__note--error')!.textContent).toBe(
      'Version 1.3.0 didn’t install last time. Press Update to try again.',
    )
  })
})

describe('Settings › About › its links', () => {
  afterEach(() => {
    feedback.enabled = false
  })

  it('opens the feedback sheet in the app only with an inbox', async () => {
    const { openLink } = await import('../chat/store')
    vi.mocked(openLink).mockClear()
    feedback.enabled = true
    await act(async () => root.render(<About />))
    const rows = [...host.querySelectorAll<HTMLButtonElement>('.f-set__go')]
    const labels = rows.map((row) => row.querySelector('.yl-set__label')?.textContent)
    expect(labels.slice(0, 3)).toEqual(['Documentation', 'Send feedback', 'What’s new'])
    act(() => rows[1]!.click())
    expect(feedback.open).toHaveBeenCalledWith('account_menu')
    expect(openLink).not.toHaveBeenCalled()
  })

  it('opens the help pages and the source in the browser', async () => {
    const { openLink } = await import('../chat/store')
    act(() => root.render(<About />))
    expect(host.textContent).not.toContain('Send feedback')
    for (const [name, url] of [
      ['Documentation', /#readme$/],
      ['What’s new', /releases$/],
    ] as const) {
      const row = [...host.querySelectorAll('button')].find((one) =>
        one.textContent?.startsWith(name),
      )!
      act(() => row.click())
      expect(openLink).toHaveBeenLastCalledWith(expect.stringMatching(url))
    }
    act(() => labelled('Open the source on GitHub')!.click())
    expect(openLink).toHaveBeenLastCalledWith('https://github.com/Leonxlnx/tastecode')
  })

  it('says which app and which version it is', () => {
    act(() => root.render(<About />))
    expect(host.querySelector('.f-about__app h3')!.textContent).toBe('Syntax')
    expect(host.querySelector('.f-about__app p')!.textContent).toContain('1.2.3')
  })
})
