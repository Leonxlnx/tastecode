// @vitest-environment happy-dom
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
  started: [] as string[][],
  newProject: { open: false },
  workspace: { project: '__none__' },
  picker: [] as { onActions?: unknown }[],
}))

vi.mock('../../host', () => ({
  host: { engine: true, send: (m: unknown) => fake.sent.push(m), on: () => () => {} },
  pickFolder: async () => null,
}))
vi.mock('../../agents', () => ({
  useAgents: () => fake.agents,
  nameOf: (_agent: unknown, account: { email?: string }) => account.email ?? 'Default',
  logoFor: () => '',
  signIn: (agent: string) => fake.sent.push({ type: 'signIn', agent }),
  cancelSignIn: (agent: string) => fake.sent.push({ type: 'cancelSignIn', agent }),
}))
vi.mock('../agentset/store', () => ({
  useSetup: () => fake.setup,
  installAgent: (agent: string) => fake.sent.push({ type: 'install', agent }),
  listAgent: () => {},
  canSetUp: () => true,
}))
vi.mock('../imports/imports', async (real) => {
  const actual = await real<typeof import('../imports/imports')>()
  return {
    ...actual,
    useImports: () => fake.imports,
    startImport: (ids: string[]) => fake.started.push(ids),
  }
})
vi.mock('../imports/ImportOffer', () => ({ answerImportOffer: () => (fake.answered += 1) }))
vi.mock('../../projectDialog', () => ({
  useNewProject: () => fake.newProject,
  openNewProject: () => {},
}))
vi.mock('../../workspace', () => ({
  useWorkspace: () => fake.workspace,
  addFolder: async () => {},
  chooseProject: async () => {},
}))
vi.mock('../backdrop/home', () => ({ HomeBackdrop: () => null }))
vi.mock('../../WindowControls', () => ({ WindowControls: () => null }))
vi.mock('../../ProviderLogo', () => ({ ProviderLogo: () => null }))
/** What is picked in the chats step, as it comes up. */
const PICKED = { label: 'Import 1 chat', disabled: false }
let picked = PICKED
vi.mock('../imports/ImportPicker', async () => {
  const { useEffect } = await import('react')
  type Actions = { label: string; disabled: boolean; bring: () => void; done: boolean }
  return {
    ImportPicker: (props: {
      onActions?: (a: Actions) => void
      onFinished?: (job: unknown) => void
    }) => {
      fake.picker.push(props)
      const bring = () => fake.started.push(['picked'])
      useEffect(() => {
        props.onActions?.({ ...picked, bring, done: false })
      }, [])
      return (
        <div className="picker">
          <button
            onClick={() => {
              props.onFinished?.({ state: 'finished' })
              props.onActions?.({ label: 'Import', disabled: true, bring, done: true })
            }}
          >
            finish
          </button>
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
const { PRODUCT_NAME } = await import('../../product')
const state = await import('./state')
const { inPlace, rowState } = await import('./steps')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
let done = 0

function draw() {
  act(() => root.render(<Onboarding onDone={() => (done += 1)} />))
}
const title = () => host.querySelector('h1')?.textContent
const button = (words: string) =>
  [...host.querySelectorAll('button')].find((one) => one.textContent?.trim() === words)
const press = (words: string) => {
  const one = button(words)
  if (!one) throw new Error(`no button "${words}" on "${title()}"`)
  act(() => one.click())
}
const enter = () =>
  act(() => {
    host
      .querySelector('.f-onboard__step')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })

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

beforeEach(() => {
  localStorage.clear()
  state.resetOnboardForTests()
  state.settle(0, 0)
  fake.sent = []
  fake.started = []
  fake.answered = 0
  fake.picker = []
  fake.imports = {
    known: true,
    scanning: false,
    sources: [],
    chats: [],
    folders: [],
    job: undefined,
    failed: undefined,
  }
  done = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('the steps', () => {
  it('walks welcome, agents, earlier chats and first project when chats were found', () => {
    fake.imports = {
      ...fake.imports,
      sources: [{ id: 'claude', name: 'Claude Code', state: 'ready' }],
      chats: [chat('a', 'claude', 'E:/w/a')],
      folders: [{ path: 'E:/w/a', name: 'a', label: 'E:/w/a', missing: false }],
    }
    draw()
    expect(title()).toBe('Every coding agent you use, in one calm place.')
    // A space in a word's own box would push a line that ends with it off the middle.
    for (const word of host.querySelectorAll('.f-onboard__word'))
      expect(word.textContent).toMatch(/^\S+$/)
    expect(host.textContent).toContain('Step 1 of 4')
    press('Get started')
    expect(title()).toBe('Your agents')
    press('Continue')
    expect(title()).toBe('Bring your chats along')
    press('Skip')
    expect(title()).toBe('Pick a first project')
    expect(host.textContent).toContain('Step 4 of 4')
    press('Skip')
    expect(state.onboardKept()).toBe('done')
    expect(done).toBe(1)
  })

  it('leaves the chats step out when nothing was found, and the count follows', () => {
    draw()
    expect(host.textContent).toContain('Step 1 of 3')
    press('Get started')
    press('Continue')
    expect(title()).toBe('Pick a first project')
    expect(host.textContent).toContain('Step 3 of 3')
    expect(host.querySelectorAll('.f-onboard__dot')).toHaveLength(3)
  })

  it('keeps the place of the way on while nothing is chosen, so Not now stays where it is', () => {
    picked = { label: 'Import', disabled: true }
    fake.imports = {
      ...fake.imports,
      sources: [{ id: 'claude', name: 'Claude Code', state: 'ready' }],
      chats: [chat('a', 'claude', 'E:/w/a')],
      folders: [{ path: 'E:/w/a', name: 'a', label: 'E:/w/a', missing: false }],
    }
    draw()
    press('Get started')
    press('Continue')
    picked = PICKED
    expect(host.querySelector('.f-onboard__end .f-onboard__go')).toBeNull()
    expect(host.querySelectorAll('.f-onboard__end .f-onboard__go-slot')).toHaveLength(1)
  })

  it('every step has one main action in the same place, and a way past it where it is not the same', () => {
    fake.imports = {
      ...fake.imports,
      sources: [{ id: 'claude', name: 'Claude Code', state: 'ready' }],
      chats: [chat('a', 'claude', 'E:/w/a')],
      folders: [{ path: 'E:/w/a', name: 'a', label: 'E:/w/a', missing: false }],
    }
    draw()
    const check = (skips = 1, goes = 1) => {
      const end = host.querySelector('.f-onboard__end, .f-onboard__hero-acts')!
      expect(end.querySelectorAll('.f-onboard__go')).toHaveLength(goes)
      expect(end.querySelectorAll('.f-onboard__skip')).toHaveLength(skips)
    }
    check()
    press('Get started')
    // The agents step's Skip did what Continue does: it has only Continue.
    check(0)
    press('Continue')
    check()
    press('Skip')
    // The project step: choosing is the action, so only the quiet way past.
    check(1, 0)
  })

  it('Back on steps 2 to 4, not on the first', () => {
    fake.imports = {
      ...fake.imports,
      sources: [{ id: 'claude', name: 'Claude Code', state: 'ready' }],
      chats: [chat('a', 'claude', 'E:/w/a')],
      folders: [{ path: 'E:/w/a', name: 'a', label: 'E:/w/a', missing: false }],
    }
    draw()
    expect(button('Back')).toBeUndefined()
    press('Get started')
    press('Back')
    expect(title()).toBe('Every coding agent you use, in one calm place.')
    press('Get started')
    press('Continue')
    press('Back')
    expect(title()).toBe('Your agents')
  })

  it('the last step has no Start: choosing a way in is the action, Skip stays', () => {
    state.goToStep('project')
    draw()
    expect(button('Start')).toBeUndefined()
    expect(button('Skip')).toBeDefined()
    expect(host.querySelectorAll('.f-onboard__choice')).toHaveLength(3)
  })

  it('shows where a recent folder is, with the slashes this computer uses', () => {
    fake.imports = {
      ...fake.imports,
      chats: [
        { ...chat('a', 'claude', '/home/me/work/a'), imported: true },
        { ...chat('b', 'claude', 'E:\\w\\b'), imported: true, updatedAt: 1 },
      ],
      folders: [
        { path: '/home/me/work/a', name: 'a', label: '~/work/a', missing: false },
        { path: 'E:\\w\\b', name: 'b', label: 'E:\\w\\b', missing: false },
      ],
    }
    state.goToStep('project')
    draw()
    const where = [...host.querySelectorAll('.f-onboard__pick-path')].map((one) => one.textContent)
    expect(where).toEqual(['~/work', 'E:\\w'])
  })

  it('Skip setup on the welcome skips the whole flow, for good', () => {
    draw()
    press('Skip setup')
    expect(state.onboardKept()).toBe('done')
    expect(done).toBe(1)
  })

  it('Enter runs the main action', () => {
    draw()
    enter()
    expect(title()).toBe('Your agents')
    enter()
    expect(title()).toBe('Pick a first project')
  })

  it('the step is kept, so the flow comes back where it was left', () => {
    fake.imports = {
      ...fake.imports,
      sources: [{ id: 'claude', name: 'Claude Code', state: 'ready' }],
      chats: [chat('a', 'claude', 'E:/w/a')],
      folders: [{ path: 'E:/w/a', name: 'a', label: 'E:/w/a', missing: false }],
    }
    draw()
    press('Get started')
    press('Continue')
    act(() => root.unmount())
    state.resetOnboardForTests()
    root = createRoot(host)
    draw()
    expect(title()).toBe('Bring your chats along')
  })

  it('starts nothing by itself: no sign-in, install or import while walking through', () => {
    fake.imports = {
      ...fake.imports,
      sources: [{ id: 'claude', name: 'Claude Code', state: 'ready' }],
      chats: [chat('a', 'claude', 'E:/w/a')],
      folders: [{ path: 'E:/w/a', name: 'a', label: 'E:/w/a', missing: false }],
    }
    draw()
    press('Get started')
    press('Continue')
    press('Skip')
    press('Skip')
    expect(fake.sent).toEqual([])
    expect(fake.started).toEqual([])
  })
})

describe('the earlier chats step', () => {
  it('says Looking… while the scan runs, and shows no count as if it were final', () => {
    fake.imports = { ...fake.imports, known: true, scanning: true }
    state.goToStep('chats')
    draw()
    expect(host.textContent).toContain('Looking…')
    expect(host.textContent).not.toMatch(/\d+ chats?/)
    expect(button('Skip')).toBeDefined()
  })

  it('hands a search that failed to the picker, which says so, instead of looking on', () => {
    fake.imports = { ...fake.imports, known: false, failed: 'The server is busy.' }
    state.goToStep('chats')
    draw()
    expect(host.textContent).not.toContain('Looking…')
    expect(host.textContent).not.toContain('No chats from other agents')
    expect(host.querySelector('.picker')).not.toBeNull()
    expect(button('Skip')).toBeDefined()
  })

  it('does not take a search that failed after its first answer for one that found nothing', () => {
    // The first answer named a source still listing, then a read failed.
    fake.imports = {
      ...fake.imports,
      known: true,
      scanning: false,
      sources: [{ id: 'codex', name: 'Codex', agent: 'codex', state: 'scanning' }],
      failed: 'The server is busy.',
    }
    draw()
    expect(host.textContent).toContain('Step 1 of 4')
    act(() => state.goToStep('chats'))
    draw()
    expect(host.textContent).not.toContain('No chats from other agents')
    expect(button('Continue')).toBeUndefined()
    expect(host.querySelector('.picker')).not.toBeNull()
    expect(fake.answered).toBe(0)
  })

  it("hosts the picker: its Import is the step's main action, and nothing starts by itself", () => {
    fake.imports = {
      ...fake.imports,
      sources: [{ id: 'claude', name: 'Claude Code', state: 'ready' }],
      chats: [chat('a', 'claude', 'E:/w/a')],
      folders: [{ path: 'E:/w/a', name: 'a', label: 'E:/w/a', missing: false }],
    }
    state.goToStep('chats')
    draw()
    expect(host.querySelector('.picker')).not.toBeNull()
    expect(fake.started).toEqual([])
    press('Import 1 chat')
    expect(fake.started).toEqual([['picked']])
    press('finish')
    expect(fake.answered).toBe(1)
    press('Continue')
    expect(title()).toBe('Pick a first project')
  })

  it('lets the person go on while chats come in: the server brings in the rest behind it', () => {
    fake.imports = {
      ...fake.imports,
      sources: [{ id: 'claude', name: 'Claude Code', state: 'ready' }],
      chats: [chat('a', 'claude', 'E:/w/a')],
      folders: [{ path: 'E:/w/a', name: 'a', label: 'E:/w/a', missing: false }],
      job: { state: 'running', done: 0, total: 1, imported: 0, failed: 0, projects: [] },
    }
    state.goToStep('chats')
    draw()
    expect(button('Skip')).toBeUndefined()
    press('Continue')
    expect(title()).toBe('Pick a first project')
    // Answered: the sidebar's card does not ask again for what is already coming in.
    expect(fake.answered).toBe(1)
  })

  it('keeps the step and its picker mounted when the chats are in: nothing enters again', () => {
    fake.imports = {
      ...fake.imports,
      sources: [{ id: 'claude', name: 'Claude Code', state: 'ready' }],
      chats: [chat('a', 'claude', 'E:/w/a')],
      folders: [{ path: 'E:/w/a', name: 'a', label: 'E:/w/a', missing: false }],
    }
    state.goToStep('chats')
    draw()
    const step = host.querySelector('.f-onboard__step')
    const picker = host.querySelector('.picker')
    const entered = (step as HTMLElement).dataset.enter
    press('Import 1 chat')
    // The chats are in: nothing is left to offer, and the picker shows its done state itself.
    fake.imports = {
      ...fake.imports,
      chats: [{ ...chat('a', 'claude', 'E:/w/a'), imported: true }],
    }
    draw()
    press('finish')
    expect(host.querySelector('.f-onboard__step')).toBe(step)
    expect(host.querySelector('.picker')).toBe(picker)
    expect((step as HTMLElement).dataset.enter).toBe(entered)
    expect(button('Continue')).toBeDefined()
  })

  it('offers only the v1 agents, in their order: no Pi, no agents through ACP', () => {
    const was = fake.setup
    try {
      fake.setup = {
        ...was,
        roster: [
          { id: 'pi', name: 'Pi', installed: false },
          { id: 'codex', name: 'Codex', installed: false, canInstall: true },
          { id: 'acp:gemini', name: 'Gemini', installed: false, through: 'ACP' },
          { id: 'claude-code', name: 'Claude Code', installed: false, canInstall: true },
          { id: 'antigravity', name: 'Antigravity', installed: false, canInstall: true },
        ],
      }
      state.goToStep('agents')
      draw()
      const names = [...host.querySelectorAll('.f-onboard__name')].map((one) => one.textContent)
      expect(names).toEqual(['Claude Code', 'Codex', 'Antigravity'])
      expect(host.textContent).not.toContain('Pi')
      expect(host.textContent).not.toContain('ACP')
      expect(host.textContent).not.toContain('terminal')
      // Install is one button per agent, and nothing installs until it is pressed.
      expect(fake.sent).toEqual([])
      act(() => host.querySelector<HTMLButtonElement>('[aria-label="Codex, Install"]')!.click())
      expect(fake.sent).toEqual([{ type: 'install', agent: 'codex' }])
    } finally {
      fake.setup = was
    }
  })

  it('shows an install under way, and a failed one can be tried again', () => {
    const was = fake.setup
    try {
      const roster = [{ id: 'codex', name: 'Codex', installed: false, canInstall: true }]
      fake.setup = { ...was, roster, runs: [{ agent: 'codex', kind: 'install', phase: 'running' }] }
      state.goToStep('agents')
      draw()
      expect(host.textContent).toContain('Installing')
      expect(host.querySelector('[role="progressbar"]')).not.toBeNull()
      fake.setup = { ...was, roster, runs: [{ agent: 'codex', kind: 'install', phase: 'failed' }] }
      act(() => root.unmount())
      root = createRoot(host)
      draw()
      expect(host.querySelector('[role="progressbar"]')).toBeNull()
      expect(host.querySelector('[aria-label="Codex, Try again"]')).not.toBeNull()
    } finally {
      fake.setup = was
    }
  })
})

describe('a sign-in that goes on for long', () => {
  // The page can end in a code to paste back: the tile offered the page again and nothing else.
  it('leads to the tool’s terminal, with the page it printed over it', async () => {
    const was = { setup: fake.setup, agents: fake.agents }
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      fake.setup = {
        ...was.setup,
        roster: [{ id: 'codex', name: 'Codex', installed: true, added: true }],
      }
      fake.agents = {
        ...was.agents,
        agents: [
          {
            id: 'codex',
            active: 'a',
            login: 'terminal',
            accounts: [
              {
                id: 'a',
                signedIn: false,
                signingIn: 'browser',
                signInTerminal: { output: 'Go to it', offset: 0, url: 'https://example.test/go' },
              },
            ],
          },
        ],
      }
      state.goToStep('agents')
      draw()
      expect(button('Details')).toBeUndefined()
      act(() => vi.advanceTimersByTime(10_000))
      press('Details')
      await vi.waitFor(() =>
        expect(host.querySelector('.terminal')?.textContent).toBe('https://example.test/go'),
      )
    } finally {
      vi.useRealTimers()
      fake.setup = was.setup
      fake.agents = was.agents
    }
  })
})

describe('an agent row: few words, one action', () => {
  const choice = (extra: object) => ({ id: 'claude-code', name: 'Claude Code', ...extra }) as never
  const agent = (account: object, extra: object = {}) =>
    ({
      id: 'claude-code',
      active: 'a',
      login: 'browser',
      accounts: [{ id: 'a', ...account }],
      ...extra,
    }) as never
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
})

describe('the recent folders of the project step', () => {
  const folder = (path: string) => ({ path })
  it('stay where they are while more chats come in', () => {
    const first = inPlace([], [folder('/a'), folder('/b')])
    expect(first.map((one) => one.path)).toEqual(['/a', '/b'])
    // A newer chat of another folder came in: it goes under the two, not over them.
    const later = inPlace(
      first.map((one) => one.path),
      [folder('/new'), folder('/b'), folder('/a'), folder('/c'), folder('/d')],
    )
    expect(later.map((one) => one.path)).toEqual(['/a', '/b', '/new', '/c'])
  })
  it('leave out one that is gone', () => {
    expect(inPlace(['/a', '/b'], [folder('/b')])).toEqual([folder('/b')])
  })
})

describe('the welcome', () => {
  it('shows the v1 agents as marks instead of three paragraphs, and one main action', () => {
    const was = fake.setup
    try {
      fake.setup = {
        ...was,
        roster: [
          { id: 'pi', name: 'Pi', installed: true },
          { id: 'codex', name: 'Codex', installed: true },
          { id: 'acp:gemini', name: 'Gemini', installed: false, through: 'ACP' },
          { id: 'claude-code', name: 'Claude Code', installed: true },
        ],
      }
      draw()
      const marks = [...host.querySelectorAll('.f-onboard__mark-agent')].map((one) =>
        one.getAttribute('title'),
      )
      expect(marks).toEqual(['Claude Code', 'Codex'])
      expect(host.querySelectorAll('.f-onboard__go')).toHaveLength(1)
      expect(host.textContent).not.toContain('side by side')
    } finally {
      fake.setup = was
    }
  })
})
