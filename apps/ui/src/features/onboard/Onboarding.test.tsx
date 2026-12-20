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
        props.onActions?.({ label: 'Bring in 1 chat', disabled: false, bring, done: false })
      }, [])
      return (
        <div className="picker">
          <button
            onClick={() => {
              props.onFinished?.({ state: 'finished' })
              props.onActions?.({ label: 'Bring in', disabled: true, bring, done: true })
            }}
          >
            finish
          </button>
        </div>
      )
    },
  }
})
vi.mock('../../settings/SignInScreen', () => ({ default: () => null }))
vi.mock('../../icons', async (real) => ({
  ...(await real<typeof import('../../icons')>()),
  RunningIcon: () => null,
}))

const { Onboarding } = await import('./Onboarding')
const { PRODUCT_NAME } = await import('../../product')
const state = await import('./state')
const { rowState } = await import('./steps')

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
    expect(title()).toBe(PRODUCT_NAME)
    expect(host.textContent).toContain('Step 1 of 4')
    press('Get started')
    expect(title()).toBe('Your agents')
    press('Continue')
    expect(title()).toBe('Bring your chats along')
    press('Not now')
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

  it('every step has one main action and a quiet way past it in the same place', () => {
    fake.imports = {
      ...fake.imports,
      sources: [{ id: 'claude', name: 'Claude Code', state: 'ready' }],
      chats: [chat('a', 'claude', 'E:/w/a')],
      folders: [{ path: 'E:/w/a', name: 'a', label: 'E:/w/a', missing: false }],
    }
    draw()
    const check = () => {
      const end = host.querySelector('.f-onboard__end')!
      expect(end.querySelectorAll('.f-onboard__go')).toHaveLength(1)
      expect(end.querySelectorAll('.f-onboard__skip')).toHaveLength(1)
    }
    check()
    press('Get started')
    check()
    press('Continue')
    check()
    press('Not now')
    check()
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
    expect(title()).toBe(PRODUCT_NAME)
    press('Get started')
    press('Continue')
    press('Back')
    expect(title()).toBe('Your agents')
  })

  it('the last step ends on Start once a project is picked', () => {
    state.goToStep('project')
    draw()
    expect(button('Start')?.disabled).toBe(true)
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
    press('Not now')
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
    expect(button('Not now')).toBeDefined()
  })

  it("hosts the picker: its Bring in is the step's main action, and nothing starts by itself", () => {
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
    press('Bring in 1 chat')
    expect(fake.started).toEqual([['picked']])
    press('finish')
    expect(fake.answered).toBe(1)
    press('Continue')
    expect(title()).toBe('Pick a first project')
  })

  it('with no agent on this computer, the agents step does not say they were found', () => {
    const roster = [
      { id: 'claude', name: 'Claude Code', installed: false, canInstall: true },
      { id: 'codex', name: 'Codex', installed: false, canInstall: true },
    ]
    const was = fake.setup
    try {
      fake.setup = { ...was, roster }
      state.goToStep('agents')
      draw()
      expect(host.textContent).not.toContain('Found on this computer.')
      expect(host.textContent).toContain('None found on this computer yet. Install one below.')
      expect(host.textContent).toContain('Not installed')
      fake.setup = { ...was, roster: [{ ...roster[0]!, installed: true }, roster[1]!] }
      draw()
      expect(host.textContent).toContain('Found on this computer.')
    } finally {
      fake.setup = was
    }
  })
})

describe('an agent row says what Settings › Agents says', () => {
  const choice = (extra: object) => ({ id: 'claude', name: 'Claude Code', ...extra }) as never
  it('signed in, with the account name', () => {
    const agent = {
      id: 'claude',
      active: 'a',
      login: true,
      accounts: [{ id: 'a', signedIn: true, email: 'sam@example.com' }],
    } as never
    expect(rowState(choice({ installed: true, added: true }), agent, false).text).toBe(
      'Signed in · sam@example.com',
    )
  })
  it('installed and signed out offers Sign in, and does not start it', () => {
    const agent = {
      id: 'claude',
      active: 'a',
      login: true,
      accounts: [{ id: 'a', signedIn: false }],
    } as never
    const row = rowState(choice({ installed: true, added: true }), agent, false)
    expect(row.text).toBe('Signed out')
    expect(row.act?.label).toBe('Sign in')
    expect(fake.sent).toEqual([])
  })
  it('a tool that could not start says so, as Settings does', () => {
    const agent = {
      id: 'grok',
      active: 'a',
      login: true,
      accounts: [{ id: 'a', signedIn: null, problem: 'Grok CLI could not start' }],
    } as never
    expect(rowState(choice({ installed: true, added: true }), agent, false).text).not.toBe(
      'Installed',
    )
  })
  it('not installed says what to do', () => {
    const agent = { id: 'claude', accounts: [], install: { command: 'npm i -g x' } } as never
    const row = rowState(choice({ installed: false, canInstall: false }), agent, false)
    expect(row).toEqual({ text: 'Not installed', install: 'npm i -g x' })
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
