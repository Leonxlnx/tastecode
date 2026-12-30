// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel: () => {}, finish: () => {} })

const APP = 'E:/work/app'

/** The folder as git has it, and what the window asked of the host and the server. */
const world = vi.hoisted(() => ({
  branch: 'main' as string | null,
  /** Whether the folder is a repository. */
  repo: true,
  sent: [] as { type: string; [key: string]: unknown }[],
  heard: new Set<(message: unknown) => void>(),
  /** The branches it asked to be switched to, or started. */
  moves: [] as string[],
  /** Ends the switch asked for last. */
  answer: (_done: { ok: boolean; error?: string }) => {},
}))

vi.mock('../../host', async (original) => ({
  ...(await original<typeof import('../../host')>()),
  host: {
    available: true,
    engine: true,
    demo: false,
    send: (message: { type: string }) => world.sent.push(message),
    on: (listener: (message: unknown) => void) => {
      world.heard.add(listener)
      return () => world.heard.delete(listener)
    },
  },
  readGit: async (path: string) => ({
    path,
    display: path,
    branch: world.branch,
    branches: world.repo ? ['feature', 'main', 'old'] : [],
  }),
  readChanges: async () => ({
    repo: world.repo,
    root: APP,
    branch: world.branch,
    files: [],
  }),
  request: (make: (id: string) => { type: string; branch?: string }) => {
    const { type, branch } = make('1')
    if (type !== 'branch.switch' && type !== 'repo.branch') return new Promise(() => {})
    world.moves.push(`${type} ${branch}`)
    return new Promise((resolve) => {
      world.answer = (done) => {
        if (done.ok) world.branch = branch!
        resolve({ ...done, branch: world.branch })
      }
    })
  },
}))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Tip', () => ({ Tip: () => null }))

// Opened here before, on the branch it was on when the app was last closed.
localStorage.setItem(
  'yolren.projects',
  JSON.stringify([
    { id: APP, name: 'app', path: APP, main: 'old', branches: ['main', 'old'], opened: true },
  ]),
)
const { Composer } = await import('../../Composer')
const { setFixed } = await import('../defaults/fixed')

const claude = {
  id: 'claude',
  name: 'Claude Code',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [{ id: 'opus', name: 'Opus', default: true, efforts: ['high'] }],
} as Agent

let root: Root
let host: HTMLElement

const flush = () =>
  act(async () => {
    for (let i = 0; i < 40; i += 1) await Promise.resolve()
  })

async function draw(visible = true) {
  await act(async () => root.render(<Composer visible={visible} />))
  await act(async () => {
    for (const listener of world.heard)
      listener({ type: 'agents.state', complete: true, agents: [claude] })
  })
  await flush()
}

const chip = () => host.querySelector('[aria-label^="Branch:"]')!
const branch = () => chip().getAttribute('aria-label')!.replace('Branch: ', '')

async function pick(menu: string, row: RegExp) {
  await act(async () => host.querySelector<HTMLElement>(`[aria-label^="${menu}:"]`)!.click())
  await flush()
  const rows = [
    ...document.querySelectorAll<HTMLElement>('[role="option"], [role="menuitemradio"]'),
  ]
  const found = rows.find((one) => row.test(one.textContent ?? ''))
  if (!found) throw new Error(`no ${row} in: ${rows.map((one) => one.textContent).join(' | ')}`)
  await act(async () => found.click())
  await flush()
}

async function send(text: string) {
  const field = host.querySelector<HTMLElement>('[contenteditable]')!
  await act(async () => {
    field.textContent = text
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  await flush()
  return world.sent.filter((message) => message.type === 'chat.send').at(-1)
}

beforeEach(() => {
  world.branch = 'main'
  world.repo = true
  world.sent.length = 0
  world.moves.length = 0
  host = document.createElement('div')
  // The menus open inside the page's own frame.
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('a worktree chosen for every new chat (Settings)', () => {
  const runs = () => host.querySelector('[aria-label^="Runs:"]')!.getAttribute('aria-label')
  afterEach(() => setFixed({ place: undefined }))

  it('is what a new chat is sent to, and one box can say otherwise', async () => {
    setFixed({ place: 'worktree' })
    await draw()
    expect(runs()).toBe('Runs: Worktree')
    expect(await send('do it')).toMatchObject({ where: { isolate: true } })
    await pick('Runs', /^Local/)
    expect((await send('and this here'))!['where']).toBeUndefined()

    await act(async () => root.unmount())
    root = createRoot(host)
    await draw()
    expect(runs()).toBe('Runs: Worktree')
  })

  it('gives way to the folder itself where there is no Git', async () => {
    world.repo = false
    world.branch = null
    setFixed({ place: 'worktree' })
    await draw()
    expect(runs()).toBe('Runs: Local')
    const sent = await send('do it')
    expect(sent).toBeDefined()
    expect(sent!['where']).toBeUndefined()
  })
})

describe('the branch a new chat shows', () => {
  it('is the one git has the folder on, not the one saved when the app was last open', async () => {
    await draw()
    expect(branch()).toBe('main')
  })

  it('follows a checkout made outside the app: on focus, and when its tab comes up', async () => {
    await draw()
    world.branch = 'feature'
    await act(async () => void window.dispatchEvent(new Event('focus')))
    await flush()
    expect(branch()).toBe('feature')

    await draw(false)
    world.branch = 'main'
    await act(async () => void window.dispatchEvent(new Event('focus')))
    await flush()
    // Behind another tab it reads nothing.
    expect(branch()).toBe('feature')
    await draw(true)
    expect(branch()).toBe('main')
  })

  it('stays the folder’s after a worktree base was picked in another new chat', async () => {
    await draw()
    await pick('Runs', /worktree/i)
    await pick('Branch', /^feature/)
    expect(branch()).toBe('feature')
    expect(await send('do it')).toMatchObject({ where: { isolate: true, base: 'feature' } })

    await act(async () => root.unmount())
    root = createRoot(host)
    await draw()
    expect(branch()).toBe('main')
    const local = await send('and this here')
    expect(local).toBeDefined()
    expect(local!['where']).toBeUndefined()
  })

  it('shows the branch picked while the folder switches, and the real one if it cannot', async () => {
    await draw()
    await pick('Branch', /^feature/)
    expect(branch()).toBe('feature')
    // A read in the meantime still finds the old branch.
    await act(async () => void window.dispatchEvent(new Event('focus')))
    await flush()
    expect(branch()).toBe('feature')
    await act(async () => world.answer({ ok: true }))
    await flush()
    expect(branch()).toBe('feature')

    await pick('Branch', /^main/)
    expect(branch()).toBe('main')
    await act(async () => world.answer({ ok: false, error: 'Commit your changes first.' }))
    await flush()
    expect(branch()).toBe('feature')
    expect(host.textContent).toContain('Commit your changes first.')
  })
})

describe('a branch that is not there yet', () => {
  /** Opens the menu, types in its field and presses Enter. */
  async function find(text: string) {
    await act(async () => host.querySelector<HTMLElement>('[aria-label^="Branch:"]')!.click())
    await flush()
    const field = document.querySelector<HTMLInputElement>('input[placeholder*="branch"]')!
    const placeholder = field.placeholder
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    await flush()
    return placeholder
  }

  it('is started in the folder, and says why when git won’t', async () => {
    await draw()
    expect(await find('new idea')).toBe('Find or create a branch')
    expect(world.moves).toEqual(['repo.branch new-idea'])
    expect(branch()).toBe('new-idea')
    await act(async () => world.answer({ ok: true }))
    await flush()
    expect(branch()).toBe('new-idea')

    await find('bad..name')
    await act(async () => world.answer({ ok: false, error: '“bad..name” can’t be a branch name.' }))
    await flush()
    expect(branch()).toBe('new-idea')
    expect(host.textContent).toContain('can’t be a branch name')
  })

  it('is not made of the first letters of one that is there', async () => {
    await draw()
    await find('feat')
    expect(world.moves).toEqual(['branch.switch feature'])
  })

  it('is not offered where a private checkout starts', async () => {
    await draw()
    await pick('Runs', /worktree/i)
    expect(await find('new-idea')).toBe('Find a branch')
    expect(world.moves).toEqual([])
  })
})

describe('a folder on no branch (a tag or a commit checked out)', () => {
  it('starts a private checkout at that commit, unless a branch was picked', async () => {
    world.branch = null
    await draw()
    expect(branch()).toBe('No branch')
    await pick('Runs', /worktree/i)
    const plain = await send('look at this version')
    expect(plain).toBeDefined()
    expect(plain!['where']).toEqual({ isolate: true })

    await pick('Runs', /worktree/i).catch(() => undefined)
    await pick('Branch', /^main/)
    expect(await send('and at main')).toMatchObject({ where: { isolate: true, base: 'main' } })
  })
})
