// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  sent: [] as unknown[],
  setup: { known: true, roster: [] as unknown[], runs: [] as unknown[] },
  agents: { known: true, complete: true, agents: [] as unknown[] },
  imports: {
    known: true,
    scanning: false,
    sources: [] as unknown[],
    chats: [] as unknown[],
    folders: [] as unknown[],
    job: undefined as unknown,
    failed: undefined as string | undefined,
  },
  answered: 0,
  started: 0,
  picked: { label: 'Import 1 chat', disabled: false },
  /** The app's stores say when they change; so do these. */
  listeners: new Set<() => void>(),
}))
const { heard } = vi.hoisted(() => ({
  heard: async <T,>(read: () => T) => {
    const { useSyncExternalStore } = await import('react')
    const subscribe = (listener: () => void) => {
      fake.listeners.add(listener)
      return () => void fake.listeners.delete(listener)
    }
    return () => useSyncExternalStore(subscribe, read)
  },
}))

vi.mock('../../host', () => ({
  host: { engine: true, send: (m: unknown) => fake.sent.push(m), on: () => () => {} },
}))
vi.mock('../../agents', async () => ({
  useAgents: await heard(() => fake.agents),
  nameOf: (_agent: unknown, account: { email?: string }) => account.email ?? 'Default',
  logoFor: () => '',
  signIn: (agent: string) => fake.sent.push({ type: 'signIn', agent }),
  cancelSignIn: (agent: string) => fake.sent.push({ type: 'cancelSignIn', agent }),
}))
vi.mock('../agentset/store', async () => ({
  useSetup: await heard(() => fake.setup),
  installAgent: (agent: string) => fake.sent.push({ type: 'install', agent }),
  stopRun: (agent: string) => fake.sent.push({ type: 'stop', agent }),
  listAgent: (agent: string) => fake.sent.push({ type: 'list', agent }),
  canSetUp: () => true,
}))
vi.mock('../imports/imports', async (real) => ({
  ...(await real<typeof import('../imports/imports')>()),
  useImports: () => fake.imports,
}))
vi.mock('../imports/ImportOffer', () => ({ answerImportOffer: () => (fake.answered += 1) }))
vi.mock('../notify/choices', () => ({
  notifyLevel: () => localStorage.getItem('notify') ?? 'all',
  setNotifyLevel: (level: string) => localStorage.setItem('notify', level),
}))
vi.mock('../notify/system', () => ({
  testNotification: async () => ({ sent: true, state: 'on' }),
}))
vi.mock('../home/BracesFace', () => ({ BracesFace: () => null }))
vi.mock('../../WindowControls', () => ({ WindowControls: () => null }))
vi.mock('../../ProviderLogo', () => ({ ProviderLogo: () => null }))
vi.mock('../imports/ImportPicker', async () => {
  const { useEffect } = await import('react')
  type Actions = { label: string; disabled: boolean; bring: () => void; done: boolean }
  return {
    ImportPicker: (props: { onActions?: (a: Actions) => void; onFinished?: () => void }) => {
      const bring = () => {
        fake.started += 1
      }
      useEffect(() => props.onActions?.({ ...fake.picked, bring, done: false }), [])
      const finish = () => {
        props.onFinished?.()
        props.onActions?.({ label: 'Import', disabled: true, bring, done: true })
      }
      return (
        <div className="picker">
          <button onClick={finish}>finish</button>
        </div>
      )
    },
  }
})
vi.mock('../../settings/SignInScreen', () => ({
  default: ({ terminal }: { terminal: { url?: string } }) => (
    <p className="terminal">{terminal.url}</p>
  ),
}))
vi.mock('../../icons', async (real) => ({
  ...(await real<typeof import('../../icons')>()),
  RunningIcon: () => null,
}))

const { Onboarding } = await import('./Onboarding')
const state = await import('./state')
const { rowState } = await import('./rowState')
const { themeChoice } = await import('../../theme')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// happy-dom has no animations.
Element.prototype.animate = (() => ({ cancel() {}, finished: Promise.resolve() })) as never

let root: Root
let host: HTMLDivElement
let gone = 0

const draw = () => act(() => root.render(<Onboarding onGone={() => (gone += 1)} />))
const change = (part: { setup?: object; agents?: unknown[] }) =>
  act(() => {
    if (part.setup) fake.setup = { ...fake.setup, ...part.setup }
    if (part.agents) fake.agents = { ...fake.agents, agents: part.agents }
    for (const listener of fake.listeners) listener()
  })
const word = () => host.querySelector('h1')?.getAttribute('aria-label')
const now = () => host.querySelector<HTMLElement>('.f-onboard__step:not([data-out])')!
const go = () => host.querySelector<HTMLButtonElement>('button.f-onboard__go')!
const says = () => go().getAttribute('aria-label')
const send = () => act(() => go().click())
const button = (words: string) =>
  [...host.querySelectorAll('button')].find(
    (one) => one.textContent?.trim() === words && !one.closest('[inert]'),
  )
const press = (words: string) => {
  const one = button(words)
  if (!one) throw new Error(`no button "${words}" on "${word()}"`)
  act(() => one.click())
}
const pick = (words: string) =>
  act(() =>
    [...now().querySelectorAll<HTMLElement>('.f-onboard__row')]
      .find((row) => row.querySelector('.yl-dd__label')?.textContent === words)!
      .click(),
  )
const chosen = () =>
  now().querySelector('[aria-checked="true"] .yl-dd__label')?.textContent ?? undefined
const key = (name: string, on: Element = host.querySelector('dialog')!) =>
  act(() => void on.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true })))

const chat = (id: string, source: string, folder: string) => ({
  id: `${source}:${id}`,
  source,
  title: id,
  folder,
  agent: source,
  updatedAt: Date.now(),
  continuation: 'session' as const,
  imported: false,
})
/** One chat of Claude Code's is on this computer. */
const FOUND = {
  sources: [{ id: 'claude', name: 'Claude Code', state: 'ready' }],
  chats: [chat('a', 'claude', 'E:/w/a')],
  folders: [{ path: 'E:/w/a', name: 'a', label: 'E:/w/a', missing: false }],
}
const EMPTY = {
  known: true,
  scanning: false,
  sources: [],
  chats: [],
  folders: [],
  job: undefined,
  failed: undefined,
}
const claude = (account: object, extra: object = {}) => ({
  id: 'claude-code',
  active: 'a',
  login: 'browser',
  accounts: [{ id: 'a', ...account }],
  ...extra,
})

beforeEach(() => {
  localStorage.clear()
  state.resetOnboardForTests()
  state.settle(0, 0)
  Object.assign(fake, {
    sent: [],
    setup: { known: true, roster: [], runs: [] },
    agents: { known: true, complete: true, agents: [] },
    imports: { ...EMPTY },
    answered: 0,
    started: 0,
    picked: { label: 'Import 1 chat', disabled: false },
  })
  gone = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('the steps', () => {
  it('walk from the welcome to the app, and Send says where it goes', () => {
    vi.useFakeTimers()
    fake.imports = { ...EMPTY, ...FOUND }
    draw()
    const seen: [string | null | undefined, string | null][] = []
    for (let i = 0; i < 5; i++) {
      seen.push([word(), says()])
      if (word() === 'Chats') press('Not now')
      else send()
    }
    expect(seen).toEqual([
      ['Syntax', 'Get started'],
      ['Agents', 'Skip for now'],
      ['Look', 'Next'],
      ['Notifications', 'Next'],
      ['Chats', 'Import 1 chat'],
    ])
    expect(gone).toBe(0)
    act(() => vi.advanceTimersByTime(1_000))
    expect(state.onboardKept()).toBe('done')
    expect(gone).toBe(1)
  })

  it('start nothing by themselves: no sign-in, install or import on the way through', () => {
    fake.imports = { ...EMPTY, ...FOUND }
    fake.setup.roster = [{ id: 'codex', name: 'Codex', installed: false, canInstall: true }]
    draw()
    while (word() !== 'Chats') send()
    press('Not now')
    expect(fake.sent).toEqual([])
    expect(fake.started).toBe(0)
  })

  it('leave the chats out where there are none, and the dots know', () => {
    draw()
    send()
    const dots = () => host.querySelector('.f-onboard__dots')!
    expect(dots().getAttribute('aria-label')).toBe('Step 1 of 3')
    act(() => state.goToStep('notify'))
    expect(says()).toBe('Open Syntax')
    expect(dots().getAttribute('aria-label')).toBe('Step 3 of 3')
    expect(dots().children).toHaveLength(3)
  })

  it('go back one by one, and not from the first', () => {
    draw()
    expect(button('Back')).toBeUndefined()
    send()
    send()
    press('Back')
    expect(word()).toBe('Agents')
    press('Back')
    expect(word()).toBe('Syntax')
  })

  it('can all be skipped from every one but the last, for good', () => {
    vi.useFakeTimers()
    draw()
    act(() => state.goToStep('notify'))
    expect(button('Skip setup')).toBeUndefined()
    act(() => state.goToStep('look'))
    press('Skip setup')
    act(() => vi.advanceTimersByTime(1_000))
    expect(state.onboardKept()).toBe('done')
    expect(gone).toBe(1)
  })

  it('go on with Enter, but a focused button does what it says', () => {
    draw()
    key('Enter')
    expect(word()).toBe('Agents')
    key('Enter', button('Skip setup'))
    expect(word()).toBe('Agents')
  })

  it('come back where they were left', () => {
    draw()
    send()
    send()
    act(() => root.unmount())
    state.resetOnboardForTests()
    root = createRoot(host)
    draw()
    expect(word()).toBe('Look')
  })

  it('show one question alone once the one before is gone, and nothing of it can be pressed', () => {
    vi.useFakeTimers()
    draw()
    send()
    const out = host.querySelector('.f-onboard__step[data-out]')
    expect(out?.hasAttribute('inert')).toBe(true)
    act(() => vi.advanceTimersByTime(1_000))
    expect(host.querySelectorAll('.f-onboard__step')).toHaveLength(1)
  })
})

describe('the answers are the app’s own settings', () => {
  it('light or dark, at once', () => {
    state.goToStep('look')
    draw()
    pick('Light')
    expect(themeChoice()).toBe('light')
    expect(chosen()).toBe('Light')
    pick('Same as my computer')
    expect(themeChoice()).toBe('system')
  })

  it('when to be notified', () => {
    state.goToStep('notify')
    draw()
    pick('Never')
    expect(localStorage.getItem('notify')).toBe('off')
    key('2', document.body)
    expect(localStorage.getItem('notify')).toBe('needs-you')
  })
})

describe('setting an agent up', () => {
  const codex = (extra: object) => ({ id: 'codex', name: 'Codex', canInstall: true, ...extra })
  const row = () => now().querySelector('[data-row="codex"]')!

  it('offers only the v1 agents, in their order', () => {
    fake.setup.roster = [
      { id: 'pi', name: 'Pi', installed: false },
      codex({ installed: false }),
      { id: 'acp:gemini', name: 'Gemini', installed: false, through: 'ACP' },
      { id: 'claude-code', name: 'Claude Code', installed: false, canInstall: true },
      { id: 'antigravity', name: 'Antigravity', installed: false, canInstall: true },
    ]
    state.goToStep('agents')
    draw()
    const names = [...now().querySelectorAll('.yl-dd__label')].map((one) => one.textContent)
    expect(names).toEqual(['Claude Code', 'Codex', 'Antigravity'])
  })

  const run = (phase: string) => ({ runs: [{ agent: 'codex', kind: 'install', phase }] })

  it('goes from its install to its sign-in with one press', () => {
    fake.setup.roster = [codex({ installed: false })]
    state.goToStep('agents')
    draw()
    press('Set up')
    expect(fake.sent).toEqual([{ type: 'install', agent: 'codex' }])

    change({ setup: run('running') })
    expect(row().textContent).toContain('Installing…')
    // It goes on behind the next question.
    expect(says()).toBe('Next')
    change({ setup: run('done') })
    expect(row().textContent).toContain('Checking…')

    change({ setup: { roster: [codex({ installed: true, added: false })] } })
    change({ setup: {} })
    expect(fake.sent.slice(1)).toEqual([{ type: 'list', agent: 'codex' }])
    change({
      setup: { roster: [codex({ installed: true, added: true })] },
      agents: [claude({ signedIn: null }, { id: 'codex' })],
    })
    expect(fake.sent).toHaveLength(2)
    change({ agents: [claude({ signedIn: false }, { id: 'codex' })] })
    change({ setup: {} })
    expect(fake.sent.slice(2)).toEqual([{ type: 'signIn', agent: 'codex' }])
  })

  it('opens no browser over a later question', () => {
    fake.setup.roster = [codex({ installed: false })]
    state.goToStep('agents')
    draw()
    press('Set up')
    change({ setup: run('running') })
    send()
    change({
      setup: { ...run('done'), roster: [codex({ installed: true, added: true })] },
      agents: [claude({ signedIn: false }, { id: 'codex' })],
    })
    change({ setup: {} })
    expect(fake.sent).toEqual([{ type: 'install', agent: 'codex' }])
  })

  it('leads to the tool’s terminal when a sign-in goes on for long', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fake.setup.roster = [codex({ installed: true, added: true })]
    fake.agents.agents = [
      claude(
        {
          signedIn: false,
          signingIn: 'browser',
          signInTerminal: { output: 'Go to it', offset: 0, url: 'https://example.test/go' },
        },
        { id: 'codex' },
      ),
    ]
    state.goToStep('agents')
    draw()
    expect(button('Details')).toBeUndefined()
    act(() => vi.advanceTimersByTime(10_000))
    const seen = vi.fn()
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      seen(this.className)
    }
    press('Details')
    await vi.waitFor(() =>
      expect(host.querySelector('.terminal')?.textContent).toBe('https://example.test/go'),
    )
    // It opens under all the rows.
    expect(seen).toHaveBeenCalledWith('f-onboard__terminal')
  })

  // The box grew with the terminal, and Back and Next went out of a small window.
  it('keep the box as high as it is, whatever opens in them', () => {
    const css = readFileSync(
      path.join(import.meta.dirname, '../../styles/features/onboard.css'),
      'utf8',
    )
    expect(css).toMatch(
      /\.f-onboard__step:is\(\[data-step='agents'\], \[data-step='chats'\]\) \{\s*max-height: var\(--f-step-height\);\s*overflow: hidden auto;/,
    )
  })
})

describe('the earlier chats', () => {
  it('are looked for first, with no count that isn’t final', () => {
    fake.imports = { ...EMPTY, scanning: true }
    state.goToStep('chats')
    draw()
    expect(now().textContent).toContain('Looking…')
    expect(says()).toBe('Open Syntax')
  })

  it('come in with Send, and Send then opens the app', () => {
    vi.useFakeTimers()
    fake.imports = { ...EMPTY, ...FOUND }
    state.goToStep('chats')
    draw()
    send()
    expect(fake.started).toBe(1)
    expect(word()).toBe('Chats')
    press('finish')
    expect(fake.answered).toBe(1)
    expect(says()).toBe('Open Syntax')
    expect(button('Not now')).toBeUndefined()
    send()
    act(() => vi.advanceTimersByTime(1_000))
    expect(state.onboardKept()).toBe('done')
  })

  it('are not asked about again after Not now, or with none picked', () => {
    fake.imports = { ...EMPTY, ...FOUND }
    fake.picked = { label: 'Import', disabled: true }
    state.goToStep('chats')
    draw()
    expect(button('Not now')).toBeUndefined()
    expect(says()).toBe('Open Syntax')
    send()
    expect(fake.answered).toBe(1)
    expect(fake.started).toBe(0)
  })

  it('need nobody waiting while they come in', () => {
    vi.useFakeTimers()
    fake.imports = {
      ...EMPTY,
      ...FOUND,
      job: { state: 'running', done: 0, total: 1, imported: 0, failed: 0, projects: [] },
    }
    state.goToStep('chats')
    draw()
    send()
    act(() => vi.advanceTimersByTime(1_000))
    expect(state.onboardKept()).toBe('done')
  })

  it('are the picker’s to explain when the search failed', () => {
    fake.imports = { ...EMPTY, known: false, failed: 'The server is busy.' }
    state.goToStep('chats')
    draw()
    expect(now().textContent).not.toContain('Looking…')
    expect(now().querySelector('.picker')).not.toBeNull()
  })
})

describe('an agent row: few words, one action', () => {
  const choice = (extra: object) => ({ id: 'claude-code', name: 'Claude Code', ...extra }) as never
  const agent = (account: object) => claude(account) as never
  const installed = choice({ installed: true, added: true })

  it('signed in: a check and "Signed in", the account on hover', () => {
    const row = rowState(installed, agent({ signedIn: true, email: 'sam@example.com' }), undefined)
    expect(row).toMatchObject({ tone: 'ready', text: 'Signed in', hint: 'sam@example.com' })
    expect(row.act).toBeUndefined()
  })

  it('signed out offers Sign in only, and does not start it', () => {
    const row = rowState(installed, agent({ signedIn: false }), undefined)
    expect(row.text).toBeUndefined()
    expect(row.act?.label).toBe('Sign in')
    expect(fake.sent).toEqual([])
    row.act!.run()
    expect(fake.sent).toEqual([{ type: 'signIn', agent: 'claude-code' }])
  })

  it('a sign-in under way can be stopped', () => {
    const row = rowState(installed, agent({ signedIn: false, signingIn: 'browser' }), undefined)
    expect(row).toMatchObject({ tone: 'busy', text: 'Finish in your browser' })
    expect(row.act?.label).toBe('Cancel')
  })

  it('a sign-in that could not be checked still offers Sign in', () => {
    const row = rowState(
      installed,
      agent({ signedIn: null, problem: 'Claude Code exited (code 1)' }),
      undefined,
    )
    expect(row).toMatchObject({ tone: 'problem', text: 'Not ready' })
    expect(row.hint).toBeTruthy()
    expect(row.act?.label).toBe('Sign in')
  })

  it('not installed and not installable here: a link to its website, never a command', () => {
    const row = rowState(
      choice({ installed: false, canInstall: false }),
      {
        id: 'claude-code',
        accounts: [],
        install: { command: 'npm i -g x', url: 'https://example.com/get' },
      } as never,
      undefined,
    )
    expect(row.act?.label).toBe('Get it')
    expect(JSON.stringify(row)).not.toContain('npm')
  })

  it('an install: under way it can be stopped, then it is looked for, and no longer than a while', () => {
    const none = choice({ installed: false, canInstall: true })
    const run = (phase: string) => ({ agent: 'claude-code', kind: 'install', phase }) as never
    expect(rowState(none, undefined, undefined).act?.label).toBe('Set up')
    const going = rowState(none, undefined, run('running'))
    expect(going).toMatchObject({ tone: 'busy', text: 'Installing…', act: { label: 'Stop' } })
    expect(rowState(none, undefined, run('failed'))).toMatchObject({
      tone: 'problem',
      act: { label: 'Try again' },
    })
    expect(rowState(none, undefined, run('done'))).toEqual({ tone: 'busy', text: 'Checking…' })
    expect(rowState(none, undefined, run('done'), true)).toMatchObject({
      tone: 'problem',
      act: { label: 'Try again' },
    })
  })
})
