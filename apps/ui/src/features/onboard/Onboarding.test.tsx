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
  picker: [] as { onSkip?: () => void }[],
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
vi.mock('../imports/ImportPicker', () => ({
  ImportPicker: (props: {
    onSkip?: () => void
    skipLabel?: string
    onFinished?: (job: unknown) => void
  }) => {
    fake.picker.push(props)
    return (
      <div className="picker">
        {props.onSkip && <button onClick={props.onSkip}>{props.skipLabel ?? 'Not now'}</button>}
        <button onClick={() => fake.started.push(['picked'])}>Bring in</button>
        <button onClick={() => props.onFinished?.({ state: 'finished' })}>finish</button>
      </div>
    )
  },
}))
vi.mock('../../settings/SignInScreen', () => ({ default: () => null }))
vi.mock('../../icons', async (real) => ({
  ...(await real<typeof import('../../icons')>()),
  RunningIcon: () => null,
}))

const { Onboarding } = await import('./Onboarding')
const state = await import('./state')
const { rowState } = await import('./steps')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
let done = 0

function draw(shell: 'page' | 'window' = 'page') {
  act(() => root.render(<Onboarding shell={shell} onDone={() => (done += 1)} />))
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
  updatedAt: 1,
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

describe('the four steps', () => {
  it('walks welcome, agents, earlier chats and first project, each with its name', () => {
    draw()
    expect(title()).toMatch(/^Welcome to /)
    expect(host.textContent).toContain('Step 1 of 4')
    press('Continue')
    expect(title()).toBe('Your agents')
    press('Continue')
    expect(title()).toBe('Your earlier chats')
    press('Continue')
    expect(title()).toBe('Your first project')
    press('Skip')
    expect(state.onboardKept()).toBe('done')
    expect(done).toBe(1)
  })

  it('Skip on the welcome skips the whole flow, for good', () => {
    draw()
    press('Skip')
    expect(state.onboardKept()).toBe('done')
    expect(done).toBe(1)
  })

  it('each step is skippable on its own', () => {
    draw()
    press('Continue')
    press('Skip')
    expect(title()).toBe('Your earlier chats')
  })

  it('Enter continues', () => {
    draw()
    enter()
    expect(title()).toBe('Your agents')
    enter()
    expect(title()).toBe('Your earlier chats')
  })

  it('the step is kept, so the flow comes back where it was left', () => {
    draw()
    press('Continue')
    press('Continue')
    act(() => root.unmount())
    state.resetOnboardForTests()
    root = createRoot(host)
    draw()
    expect(title()).toBe('Your earlier chats')
  })

  it('draws the same steps in the window shell', () => {
    draw('window')
    expect(host.querySelector('dialog.f-onboard--window')).not.toBeNull()
    expect(title()).toMatch(/^Welcome to /)
  })

  it('starts nothing by itself: no sign-in, install or import while walking through', () => {
    fake.imports = {
      ...fake.imports,
      sources: [{ id: 'claude', name: 'Claude Code', state: 'ready' }],
      chats: [chat('a', 'claude', 'E:/w/a')],
      folders: [{ path: 'E:/w/a', name: 'a', label: 'E:/w/a', missing: false }],
    }
    draw()
    press('Continue')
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

  it('says so when nothing was found', () => {
    state.goToStep('chats')
    draw()
    expect(host.textContent).toContain('No chats from other agents')
    press('Continue')
    expect(title()).toBe('Your first project')
    expect(fake.answered).toBe(1)
  })

  it('embeds the picker, which brings in nothing by itself; Continue after it finished', () => {
    fake.imports = {
      ...fake.imports,
      sources: [{ id: 'claude', name: 'Claude Code', state: 'ready' }],
      chats: [chat('a', 'claude', 'E:/w/a')],
      folders: [{ path: 'E:/w/a', name: 'a', label: 'E:/w/a', missing: false }],
    }
    state.goToStep('chats')
    draw()
    expect(host.querySelector('.picker')).not.toBeNull()
    expect(fake.picker.at(-1)?.onSkip).toBeDefined()
    expect(fake.started).toEqual([])
    press('finish')
    expect(fake.answered).toBe(1)
    press('Continue')
    expect(title()).toBe('Your first project')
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
  it('not installed says what to do', () => {
    const agent = { id: 'claude', accounts: [], install: { command: 'npm i -g x' } } as never
    const row = rowState(choice({ installed: false, canInstall: false }), agent, false)
    expect(row).toEqual({ text: 'Not installed', install: 'npm i -g x' })
  })
})
