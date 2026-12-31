// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fieldIn } from './Form.test-support'
import type { Agent, AgentChoice, AgentRun, AgentsSetup, AgentUpdate } from '@yolren/contracts'

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
  revealEntry: () => {},
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./AgentGroups', () => ({ AgentGroups: () => null, AccountGroups: () => null }))

const state = vi.hoisted(() => ({
  agents: [] as Agent[],
  setup: {} as AgentsSetup,
  heard: new Set<() => void>(),
}))
const done = vi.hoisted(() => [] as string[])
const own = vi.hoisted(() => ({ error: undefined as string | undefined, silent: false }))
vi.mock('../agents', async (original) => ({
  ...(await original<object>()),
  useAgents: () => ({ known: true, complete: true, agents: state.agents }),
  useNow: () => 1_000_000,
  readLimits: () => {},
  signIn: (agent: string) => done.push(`sign in ${agent}`),
}))
vi.mock('../features/agentset/store', async () => ({
  canSetUp: () => true,
  useSetup: await import('react').then(
    ({ useSyncExternalStore }) =>
      () =>
        useSyncExternalStore(
          (hear) => {
            state.heard.add(hear)
            return () => state.heard.delete(hear)
          },
          () => state.setup,
        ),
  ),
  listAgent: (agent: string, on: boolean) => done.push(`${on ? 'list' : 'drop'} ${agent}`),
  installAgent: (agent: string) => done.push(`install ${agent}`),
  updateAgent: (agent: string) => done.push(`update ${agent}`),
  stopRun: (agent: string, forget?: boolean) => done.push(`${forget ? 'ok' : 'stop'} ${agent}`),
  checkUpdates: () => done.push('look'),
  addOwnAgent: (name: string, command: string, left: AbortSignal) => {
    done.push(`own ${name}: ${command}`)
    left.addEventListener('abort', () => done.push(`left ${name}`))
    if (own.silent) return new Promise(() => {})
    return Promise.resolve(own.error)
  },
  dropOwnAgent: (agent: string) => {
    done.push(`remove ${agent}`)
    return Promise.resolve(undefined)
  },
}))

const { Settings } = await import('../Settings')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

const agent = (id: string, name: string, more: Partial<Agent> = {}): Agent => ({
  id,
  name,
  installed: true,
  active: 'default',
  chosen: 'default',
  login: 'browser',
  accounts: [
    { id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready', email: 'a@b.c' },
  ],
  ...more,
})
const choice = (id: string, name: string, more: Partial<AgentChoice> = {}): AgentChoice => ({
  id,
  name,
  added: true,
  installed: true,
  ...more,
})
const claude = agent('claude-code', 'Claude Code')
const opencode = agent('opencode', 'OpenCode', { installed: false })
const kiro = agent('acp:kiro', 'Kiro', { installed: false })
const roster = [
  choice('claude-code', 'Claude Code', { about: 'Claude models, with your Claude plan' }),
  choice('opencode', 'OpenCode', {
    installed: false,
    canInstall: true,
    about: 'Models from many makers, some of them free',
  }),
  choice('acp:kiro', 'Kiro', {
    added: false,
    installed: false,
    canInstall: true,
    about: 'Amazon’s agent, with your Kiro account',
  }),
]

let root: Root
let page: HTMLElement
const show = () => {
  page = document.createElement('div')
  page.className = 'nd'
  document.body.append(page)
  root = createRoot(page)
  act(() => root.render(<Settings section="agents" onClose={() => {}} />))
}
beforeEach(() => {
  done.length = 0
  own.error = undefined
  state.agents = [claude, opencode]
  state.setup = {
    known: true,
    roster,
    runs: [],
    updates: [],
    connections: null,
    found: [],
    own: [],
  }
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

const names = () =>
  [...page.querySelectorAll('.f-set-agent .yl-set__label')].map((one) => one.textContent)
const press = (el: Element | null | undefined) => act(() => (el as HTMLElement).click())
const menuRow = (name: string) =>
  [...page.querySelectorAll<HTMLElement>('[role="option"]')].find((one) =>
    one.textContent?.includes(name),
  )
/** The engine tells what goes on now. */
const become = (setup: Partial<AgentsSetup>) =>
  act(() => {
    state.setup = { ...state.setup, ...setup }
    for (const hear of state.heard) hear()
  })
const openMenu = () => press(page.querySelector('button[aria-label="Add agents"]'))

describe('Settings › Agents: what stands on the page', () => {
  it('has only what is installed; the rest waits in the menu, saying what it is', () => {
    show()
    expect(names()).toEqual(['Claude Code'])
    expect(page.textContent).not.toContain('Not installed')
    openMenu()
    expect(menuRow('OpenCode')?.textContent).toBe(
      'OpenCodeModels from many makers, some of them free',
    )
    // Nothing to switch on in one that isn't here.
    expect(menuRow('OpenCode')?.querySelector('.yl-switch')).toBeNull()
    expect(menuRow('Claude Code')?.querySelector('.yl-switch')).not.toBeNull()
  })

  it('sets one up from the menu once asked, listing it first where it was not', () => {
    const yes = () =>
      press([...page.querySelectorAll('button')].find((one) => one.textContent === 'Install'))
    show()
    openMenu()
    press(menuRow('OpenCode'))
    // Nothing runs before the person has seen what.
    expect(done).toEqual([])
    yes()
    expect(done).toEqual(['install opencode'])
    done.length = 0
    openMenu()
    press(menuRow('Kiro'))
    yes()
    expect(done).toEqual(['list acp:kiro', 'install acp:kiro'])
  })

  it('shows one while it installs', () => {
    state.setup = {
      ...state.setup,
      runs: [{ agent: 'opencode', kind: 'install', phase: 'running' }],
    }
    show()
    expect(names()).toEqual(['Claude Code', 'OpenCode'])
    expect(page.textContent).toContain('Installing…')
  })

  it('says what one that was asked for is, and lets it go again', () => {
    state.agents = [claude, opencode, kiro]
    state.setup = {
      ...state.setup,
      roster: roster.map((one) =>
        one.id === 'acp:kiro' ? { ...one, added: true, asked: true as const } : one,
      ),
    }
    show()
    expect(names()).toEqual(['Claude Code', 'Kiro'])
    const row = page.querySelector('[data-flip="acp:kiro"]')!
    expect(row.querySelector('.yl-set__about')?.textContent).toBe(
      'Amazon’s agent, with your Kiro account',
    )
    expect(row.querySelector('button[aria-label^="Set up"]')).not.toBeNull()
    press(row.querySelector('button[aria-label="Take Kiro off this page"]'))
    expect(done).toEqual(['drop acp:kiro'])
  })

  it('offers all there is while nothing is installed', () => {
    state.agents = [agent('claude-code', 'Claude Code', { installed: false }), opencode]
    show()
    expect(names()).toEqual(['Claude Code', 'OpenCode'])
    expect(page.textContent).toContain('Set one up to begin')
    expect(page.textContent).toContain('Models from many makers, some of them free')
  })
})

describe('Settings › Agents: a row', () => {
  const row = (id: string) => page.querySelector(`[data-agent="${id}"]`)!

  it('says the version and nothing of the accounts, with its switch and its arrow', () => {
    state.agents = [{ ...claude, version: '2.1.350 (Claude Code)' }]
    show()
    expect(row('claude-code').querySelector('.yl-set__about')?.textContent).toBe('2.1.350')
    expect(row('claude-code').textContent).not.toContain('a@b.c')
    const on = row('claude-code').querySelector('[role="switch"]')!
    expect(on.getAttribute('aria-checked')).toBe('true')
    press(on)
    expect(done).toEqual(['drop claude-code'])
  })

  it('keeps one that is switched off in the list, where it is switched on again', () => {
    state.setup = {
      ...state.setup,
      roster: [...roster, choice('codex', 'Codex', { added: false })],
    }
    show()
    expect(names()).toEqual(['Claude Code', 'Codex'])
    // It opens nothing: there is only its switch.
    expect(row('codex').querySelector('button.f-set__go')).toBeNull()
    expect(row('claude-code').querySelector('button.f-set__go')).not.toBeNull()
    press(row('codex').querySelector('[role="switch"]'))
    expect(done).toEqual(['list codex'])
  })

  it('leads to its Sign in on the Accounts page while nobody is signed in to it', () => {
    state.agents = [
      agent('claude-code', 'Claude Code', {
        accounts: [{ id: 'default', builtIn: true, signedIn: false, limits: [], standing: 'off' }],
      }),
    ]
    // A newer version of it doesn't take the button away.
    state.setup = {
      ...state.setup,
      updates: [{ agent: 'claude-code', latest: '2.2.0', canUpdate: true, url: 'https://e.com' }],
    }
    show()
    press(row('claude-code').querySelector('[aria-label="Sign in to Claude Code"]'))
    expect(page.querySelector('[data-section]')?.getAttribute('data-section')).toBe('accounts')
    // Nothing was started by itself.
    expect(done).toEqual([])
  })

  it('says in place what an update waits for, how it goes and how it ended', () => {
    const during = (run: AgentRun) => become({ runs: [run] })
    const text = () => row('claude-code').querySelector('.yl-set__about')?.textContent
    const acts = () =>
      [...row('claude-code').querySelectorAll('.yl-set__btn')].map((one) => one.textContent)
    show()
    during({ agent: 'claude-code', kind: 'update', phase: 'waiting', chats: 2 })
    expect(text()).toBe('Waits for 2 chats to finish')
    // It is called off over the list, as all of them are.
    expect(acts()).toEqual([])
    during({
      agent: 'claude-code',
      kind: 'update',
      phase: 'running',
      version: '2.2.0',
      line: 'added 1',
    })
    expect(text()).toBe('Updating to 2.2.0…added 1')
    expect(acts()).toEqual([])
    during({ agent: 'claude-code', kind: 'update', phase: 'done', version: '2.2.0' })
    expect(text()).toBe('Updated to 2.2.0')
    expect(acts()).toEqual([])
    during({ agent: 'claude-code', kind: 'update', phase: 'failed' })
    expect(text()).toBe('The update didn’t finish')
    expect(acts()).toEqual(['Try again'])
    press(row('claude-code').querySelector('[aria-label="OK: Claude Code"]'))
    expect(done).toEqual(['ok claude-code'])
  })
})

describe('Settings › Agents: newer versions', () => {
  const codex = agent('codex', 'Codex')
  const update = (id: string, latest: string, more: Partial<AgentUpdate> = {}): AgentUpdate => ({
    agent: id,
    latest,
    canUpdate: true,
    url: 'https://example.com',
    ...more,
  })
  const line = () => page.querySelector('.f-agent-updates')

  it('are one line over the list, taken with one press, and a mark in each row', () => {
    state.agents = [{ ...claude, version: '2.1.350' }, codex]
    state.setup = {
      ...state.setup,
      updates: [
        update('claude-code', '2.1.358', { notes: 'https://example.com/news' }),
        update('codex', '0.150.0'),
      ],
    }
    show()
    expect(line()?.querySelector('.yl-set__label')?.textContent).toBe('2 updates')
    expect(line()?.querySelector('.yl-set__about')?.textContent).toBe(
      'Claude Code 2.1.358 · Codex 0.150.0',
    )
    const mark = page.querySelector('[data-agent="claude-code"] .f-agent__run')
    expect(mark?.textContent).toBe('2.1.3502.1.358 is out')
    // Its button is over the list; the row has none that would stand elsewhere.
    expect(page.querySelector('[data-agent="claude-code"] .yl-set__btn')).toBeNull()
    press(line()!.querySelector('.yl-set__btn'))
    expect(done).toEqual(['update claude-code', 'update codex'])
  })

  it('say in the same line what runs, what comes after it, and end it all', () => {
    state.agents = [claude, codex]
    show()
    become({
      runs: [
        { agent: 'codex', kind: 'update', phase: 'waiting', chats: 1, version: '0.150.0' },
        { agent: 'claude-code', kind: 'update', phase: 'running', version: '2.1.358' },
      ],
    })
    expect(line()?.querySelector('.yl-set__label')?.textContent).toBe(
      'Updating Claude Code 2.1.358',
    )
    expect(line()?.querySelector('.yl-set__about')?.textContent).toBe(
      'Codex waits for 1 chat to finish',
    )
    press(line()!.querySelector('.yl-set__btn'))
    expect(done).toEqual(['stop claude-code', 'stop codex'])
    become({ runs: [{ agent: 'claude-code', kind: 'update', phase: 'done', version: '2.1.358' }] })
    expect(line()?.textContent).toBe('Claude Code updated to 2.1.358')
  })

  it('are not said to be none while there is no network to look with', () => {
    state.agents = [{ ...claude, version: '2.1.350' }]
    show()
    press(page.querySelector('[data-agent="claude-code"] button.f-set__go'))
    const look = () => press(page.querySelector('[aria-label="Look for an update of Claude Code"]'))
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      look()
      expect(page.textContent).toContain('No internet connection')
      // Nothing was asked: an answer without a network would take away what is known to be out.
      expect(done).toEqual([])
    } finally {
      online.mockRestore()
    }
    look()
    expect(page.textContent).toContain('Looking for a newer one')
    become({})
    expect(page.textContent).toContain('No newer one found')
  })

  it('that can’t be put in from here lead to their page', () => {
    state.agents = [claude]
    state.setup = {
      ...state.setup,
      updates: [update('claude-code', '2.1.358', { canUpdate: false, current: '2.1.350' })],
    }
    show()
    expect(line()?.querySelector('.yl-set__label')?.textContent).toBe('Claude Code 2.1.358 is out')
    expect(line()?.querySelector('.yl-set__btn')?.textContent).toBe('How to update')
  })
})

describe('Settings › Agents: one of your own', () => {
  const type = (label: string, value: string) => {
    const input = fieldIn(page, label)
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const openForm = () => {
    show()
    openMenu()
    press(
      [...page.querySelectorAll('.yl-dd__tray [role="button"]')].find((one) =>
        one.textContent?.includes('Add your own'),
      ),
    )
  }

  it('is added by its name and command, or says why it was not', async () => {
    own.error = 'It ended before it answered.'
    openForm()
    const add = () => page.querySelector<HTMLButtonElement>('form [type="submit"]')!
    expect(add().disabled).toBe(true)
    type('Name', 'My agent')
    type('Command', 'my-agent --acp')
    await act(async () => add().click())
    expect(done).toEqual(['own My agent: my-agent --acp'])
    expect(page.querySelector('form [role="alert"]')?.textContent).toBe(own.error)
    own.error = undefined
    await act(async () => add().click())
    expect(page.querySelector('.yl-acc[data-open] form, .yl-room[data-open] form')).toBeNull()
  })

  it('can be left while the agent is asked, which may take minutes', async () => {
    own.silent = true
    openForm()
    type('Name', 'Silent')
    type('Command', 'silent')
    await act(async () => page.querySelector<HTMLButtonElement>('form [type="submit"]')!.click())
    const cancel = [...page.querySelectorAll<HTMLButtonElement>('form button')].find(
      (one) => one.textContent === 'Cancel',
    )!
    expect(cancel.disabled).toBe(false)
    await act(async () => cancel.click())
    own.silent = false
    expect(done).toEqual(['own Silent: silent', 'left Silent'])
    expect(page.querySelector('.yl-acc[data-open] form, .yl-room[data-open] form')).toBeNull()
  })

  it('gives the keyboard back to Add agents, which opened its form', async () => {
    openForm()
    const cancel = [...page.querySelectorAll<HTMLElement>('form button')].find(
      (one) => one.textContent === 'Cancel',
    )!
    cancel.focus()
    press(cancel)
    // Its room closes first (Fold.tsx).
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 280)))
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Add agents')
  })

  it('says how it is started, in the list and on its page, where it can be removed', async () => {
    state.agents = [claude, agent('acp:mine', 'Mine', { login: undefined, accounts: [] })]
    state.setup = {
      ...state.setup,
      own: [{ id: 'acp:mine', name: 'Mine', command: 'my-agent --acp' }],
    }
    show()
    expect(page.querySelector('[data-flip="acp:mine"] .yl-set__about')?.textContent).toBe(
      'my-agent --acp',
    )
    press(page.querySelector('[data-agent="acp:mine"] .f-set__go'))
    expect(page.textContent).toContain('my-agent --acp')
    const button = (text: string) =>
      [...page.querySelectorAll<HTMLButtonElement>('.yl-set__ask button')].find(
        (one) => one.textContent === text,
      )
    press(button('Remove'))
    expect(page.textContent).toContain('Remove Mine?')
    await act(async () => button('Remove')!.click())
    expect(done).toEqual(['remove acp:mine'])
    // Back on the list.
    expect(page.querySelector('[data-flip="claude-code"]')).not.toBeNull()
  })
})
