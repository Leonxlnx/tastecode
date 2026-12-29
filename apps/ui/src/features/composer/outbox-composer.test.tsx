// @vitest-environment happy-dom
// Integration tests for Composer offline guard (S024) and Worktree git-check hold/block (S034 Report 2).
import type { Agent } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const sent = vi.hoisted(() => [] as { type: string; [key: string]: unknown }[])
const gitMock = vi.hoisted(() => ({
  readGit: vi.fn(),
  readChanges: vi.fn(),
}))

vi.mock('../../host', async (original) => ({
  ...(await original<typeof import('../../host')>()),
  host: {
    available: true,
    engine: true,
    demo: false,
    send: (message: { type: string }) => sent.push(message),
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
  readGit: (...args: unknown[]) => gitMock.readGit(...args),
  readChanges: (...args: unknown[]) => gitMock.readChanges(...args),
}))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Tip', () => ({ Tip: () => null }))

const { Composer } = await import('../../Composer')
const { switchProject } = await import('../../workspace')
const { LINE_WAIT_MS } = await import('../../engine/chat/outbox')

const tell = async (message: unknown) => {
  await act(async () => {
    for (const listener of heard) listener(message)
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
  })
}

const codex = {
  id: 'codex',
  name: 'Codex',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [{ id: 'gpt-5', name: 'GPT-5', default: true, efforts: ['high'] }],
} as Agent

let root: Root
let container: HTMLElement

beforeEach(() => {
  sent.length = 0
  gitMock.readGit.mockReset()
  gitMock.readChanges.mockReset()
  Element.prototype.animate ??= (() => ({
    cancel: () => {},
    finished: Promise.resolve(),
  })) as unknown as typeof Element.prototype.animate
  container = document.createElement('div')
  container.className = 'nd'
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const flush = () =>
  act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
  })

async function enter(field: HTMLElement) {
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  await flush()
}

async function typeAndEnter(text: string) {
  const field = container.querySelector<HTMLElement>('[contenteditable]')!
  await act(async () => {
    field.textContent = text
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await enter(field)
  return field
}

const sends = () => sent.filter((m) => m.type === 'chat.send')

describe('Composer S024 offline guard & S034 worktree git hold', () => {
  const alert = () => container.querySelector('[role="alert"]')?.textContent
  const status = () => container.querySelector('.yl-chat__note[role="status"]')?.textContent
  const ready = async (state: string) => {
    gitMock.readGit.mockResolvedValue({ branch: 'main', branches: ['main'] })
    gitMock.readChanges.mockResolvedValue({ repo: true, branch: 'main', files: [] })

    await act(async () => root.render(<Composer />))
    await tell({ type: 'agents.state', complete: true, agents: [codex] })
    await tell({ type: 'engine.state', state })
  }

  // The chat keeps it, shows it and brings it back (engine/chat/service.sent.test.ts).
  it('hands a message to its chat while the connection is only away, once', async () => {
    await ready('open')
    await tell({ type: 'engine.state', state: 'reconnecting' })
    const field = await typeAndEnter('goes by itself')
    expect(sends()).toEqual([expect.objectContaining({ parts: [{ text: 'goes by itself' }] })])
    expect(field.textContent).toBe('')
    expect(alert()).toBeUndefined()

    await tell({ type: 'engine.state', state: 'open' })
    await flush()
    expect(sends()).toHaveLength(1)
  })

  it('S024: keeps the words in the box when no server is there to come back, and sends nothing later', async () => {
    await ready('gone')
    const field = await typeAndEnter('do not vanish offline')
    expect(sends()).toEqual([])
    expect(field.textContent).toBe('do not vanish offline')
    expect(alert()).toContain('wasn’t sent')

    await tell({ type: 'engine.state', state: 'open' })
    await flush()
    expect(sends()).toEqual([])
    expect(field.textContent).toBe('do not vanish offline')
    expect(alert()).toBeUndefined()
  })

  it('holds a message in the box until the first connection, says so, and sends it once', async () => {
    vi.useFakeTimers()
    try {
      await ready('connecting')
      const field = await typeAndEnter('early bird')
      expect(sends()).toEqual([])
      expect(status()).toBeUndefined()
      await act(async () => vi.advanceTimersByTimeAsync(4000))
      expect(status()).toBe('Waiting for the connection')
      expect(field.textContent).toBe('early bird')

      await tell({ type: 'engine.state', state: 'open' })
      await flush()
      expect(sends()).toHaveLength(1)
      expect(field.textContent).toBe('')
      expect(status()).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('holds it no longer than a chat does, and says that it was not sent', async () => {
    vi.useFakeTimers()
    try {
      await ready('connecting')
      const field = await typeAndEnter('too late')
      await act(async () => vi.advanceTimersByTimeAsync(LINE_WAIT_MS + 1000))
      expect(status()).toBeUndefined()
      expect(alert()).toContain('wasn’t sent')

      await tell({ type: 'engine.state', state: 'open' })
      await flush()
      expect(sends()).toEqual([])
      expect(field.textContent).toBe('too late')
    } finally {
      vi.useRealTimers()
    }
  })

  it('no longer says so when it is sent once more, and waits again', async () => {
    vi.useFakeTimers()
    try {
      await ready('connecting')
      const field = await typeAndEnter('once more')
      await act(async () => vi.advanceTimersByTimeAsync(LINE_WAIT_MS + 1000))
      expect(alert()).toContain('wasn’t sent')
      await enter(field)
      expect(alert()).toBeUndefined()

      await tell({ type: 'engine.state', state: 'open' })
      await flush()
      expect(sends()).toHaveLength(1)
      expect(field.textContent).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('S034 Report 2: holds a Worktree send while git is pending and sends with isolate:true once git confirms repo', async () => {
    const repoA = 'E:/work/repo-a'
    const repoB = 'E:/work/repo-b'

    let resolveBGit!: (v: unknown) => void
    let resolveBChanges!: (v: unknown) => void
    gitMock.readGit.mockImplementation((p: string) =>
      p === repoB
        ? new Promise((r) => (resolveBGit = r))
        : Promise.resolve({ branch: 'main', branches: ['main'] }),
    )
    gitMock.readChanges.mockImplementation((p: string) =>
      p === repoB
        ? new Promise((r) => (resolveBChanges = r))
        : Promise.resolve({ repo: true, branch: 'main', files: [] }),
    )

    await act(async () => {
      root.render(<Composer />)
    })
    await tell({
      type: 'places.list',
      places: [
        { path: repoA, name: 'repo-a', pinned: false, created: 1 },
        { path: repoB, name: 'repo-b', pinned: false, created: 2 },
      ],
    })
    await act(async () => switchProject(repoA, 'main'))
    await tell({ type: 'agents.state', complete: true, agents: [codex] })
    await tell({ type: 'engine.state', state: 'open' })
    await flush()

    // Pick Worktree in repoA.
    const wsBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Runs:"]')!
    await act(async () => wsBtn.click())
    await flush()
    const wtChoice = [
      ...document.body.querySelectorAll<HTMLElement>('[role="option"], [role="menuitem"], button'),
    ].find((b) => b.textContent?.includes('Worktree'))!
    await act(async () => wtChoice.click())
    await flush()

    // Switch to repoB while git is still pending.
    await act(async () => switchProject(repoB, 'main'))
    await flush()

    const field = await typeAndEnter('run in private worktree')
    // Held while git is pending: must NOT send without isolate!
    expect(sends()).toEqual([])
    expect(field.textContent).toBe('run in private worktree')

    // Now git resolves repoB as a git repo: held send fires WITH isolate: true!
    await act(async () => {
      resolveBGit({ branch: 'main', branches: ['main'] })
      resolveBChanges({ repo: true, branch: 'main', files: [] })
    })
    await flush()

    expect(sends()).toHaveLength(1)
    expect(sends()[0]).toMatchObject({
      cwd: repoB,
      where: { isolate: true },
    })
  })

  it('S034 Report 2: blocks Worktree send with an explicit alert if git fails or folder is not a repo', async () => {
    const repoA = 'E:/work/repo-ok'
    const plainDir = 'E:/work/plain-dir'

    gitMock.readGit.mockImplementation((p: string) =>
      Promise.resolve(
        p === plainDir ? { branch: null, branches: [] } : { branch: 'main', branches: ['main'] },
      ),
    )
    gitMock.readChanges.mockImplementation((p: string) =>
      Promise.resolve(
        p === plainDir
          ? { repo: false, branch: null, files: [], git: 'failed' }
          : { repo: true, branch: 'main', files: [] },
      ),
    )

    await act(async () => {
      root.render(<Composer />)
    })
    await tell({
      type: 'places.list',
      places: [
        { path: repoA, name: 'repo-ok', pinned: false, created: 1 },
        { path: plainDir, name: 'plain-dir', pinned: false, created: 2 },
      ],
    })
    await act(async () => switchProject(repoA, 'main'))
    await tell({ type: 'agents.state', complete: true, agents: [codex] })
    await tell({ type: 'engine.state', state: 'open' })
    await flush()

    // Pick Worktree.
    const wsBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Runs:"]')!
    await act(async () => wsBtn.click())
    const wtChoice = [
      ...document.body.querySelectorAll<HTMLElement>('[role="option"], [role="menuitem"], button'),
    ].find((b) => b.textContent?.includes('Worktree'))!
    await act(async () => wtChoice.click())
    await flush()

    // Switch to folder where git check fails.
    await act(async () => switchProject(plainDir, 'main'))
    await flush()

    const field = await typeAndEnter('do not touch my folder silently')
    expect(sends()).toEqual([])
    expect(field.textContent).toBe('do not touch my folder silently')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('worktree')

    // Explicitly switching to Local clears the block and allows sending in the folder itself.
    const wsBtn2 = container.querySelector<HTMLButtonElement>('button[aria-label^="Runs:"]')!
    await act(async () => wsBtn2.click())
    await flush()
    const localChoice = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (b) => b.textContent?.includes('Local'),
    )!
    await act(async () => localChoice.click())
    await flush()
    expect(container.querySelector('[role="alert"]')).toBeNull()
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flush()
    expect(sends()).toHaveLength(1)
    expect(sends()[0]).toMatchObject({ cwd: plainDir })
    expect(sends()[0]).not.toHaveProperty('where')
  })
})
