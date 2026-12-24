// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ClientMessage, ProjectScript } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  folder: { path: 'E:/work/app' as string | null, display: 'E:/work/app' },
  scripts: {} as Record<string, unknown[]>,
  sent: [] as unknown[],
  /** The terminals on the page, by their id in the host. */
  terminals: new Map<
    string,
    {
      run?: string
      cwd?: string
      takesFocus: boolean
      tookOver?: { typing: boolean } | undefined
      onExit: (code: number, mute: boolean, typing: boolean) => void
    }
  >(),
}))
vi.mock('../host', () => ({
  host: {
    available: true,
    send: (message: ClientMessage) => state.sent.push(message),
    on: () => () => {},
  },
  shellName: () => 'Shell',
  request: async (make: (id: string) => { path: string }) => {
    const { path } = make('q')
    return { type: 'scripts.listed', id: 'q', path, scripts: state.scripts[path] ?? [] }
  },
}))
vi.mock('../Terminal', async () => {
  const { useEffect } = await import('react')
  return {
    Terminal: (props: {
      id: string
      run?: string
      cwd?: string
      takesFocus: boolean
      onExit: (code: number, mute: boolean, typing: boolean) => void
    }) => {
      useEffect(() => {
        state.terminals.set(props.id, props)
        return () => void state.terminals.delete(props.id)
      })
      return null
    },
  }
})
vi.mock('./parts', async () => ({
  useFolder: () => state.folder,
  Empty: () => null,
  PaneHead: ({ children }: { children: React.ReactNode }) => <header>{children}</header>,
  Tool: ({
    label,
    menu,
    onClick,
    children,
    ref,
  }: React.ComponentProps<'button'> & { label: string; menu?: boolean }) => (
    <button ref={ref} aria-label={label} aria-expanded={menu} onClick={onClick}>
      {children}
    </button>
  ),
}))
// Hints open as popovers, which the test page doesn't draw.
vi.mock('../Tip', () => ({ Tip: () => null }))

import { askRun } from './scripts'
import { TerminalPane } from './Terminal'

const dev: ProjectScript = { name: 'dev', run: 'pnpm run dev', does: 'vite' }
const build: ProjectScript = { name: 'build', run: 'make build' }

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel: () => {}, finish: () => {} })

let root: Root
let box: HTMLElement
const show = (active = true) => act(async () => root.render(<TerminalPane active={active} />))
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  state.folder = { path: 'E:/work/app', display: 'E:/work/app' }
  state.scripts = { 'E:/work/app': [dev, build] }
  state.sent = []
  state.terminals.clear()
  box = document.createElement('div')
  // Menus hang in the interface's own root.
  box.className = 'nd'
  document.body.append(box)
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
})
const button = (label: string) => box.querySelector<HTMLElement>(`button[aria-label="${label}"]`)
const click = (label: string) => act(async () => button(label)!.click())
const rows = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
const pick = async (name: string) => {
  await click('Run a script')
  await act(async () =>
    rows()
      .find((row) => row.textContent?.includes(name))!
      .click(),
  )
}
const tabs = () => [...box.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)
const current = () => box.querySelector('[role="tab"][aria-selected="true"]')?.textContent
const runs = () => [...state.terminals.values()].map((one) => one.run)
const ends = (run: string | undefined, code: number, mute = false, typing = false) =>
  act(async () =>
    [...state.terminals.values()].find((one) => one.run === run)!.onExit(code, mute, typing),
  )

describe('Run in a terminal’s head', () => {
  it('offers the folder’s scripts and opens a terminal named after the one picked', async () => {
    await show()
    expect(runs()).toEqual([undefined])
    await click('Run a script')
    expect(rows().map((row) => row.textContent)).toEqual(['devvite', 'buildmake build'])
    expect(button('Run a script')!.getAttribute('aria-expanded')).toBe('true')
    await act(async () => rows()[0]!.click())
    expect(tabs()).toEqual([expect.stringMatching(/^Shell \d+$/), 'dev'])
    expect(current()).toBe('dev')
    expect(button('Run a script')!.getAttribute('aria-expanded')).toBe('false')
    expect([...state.terminals.values()][1]).toMatchObject({
      run: 'pnpm run dev',
      cwd: 'E:/work/app',
    })
  })

  it('brings a script that runs forward instead of starting it twice', async () => {
    await show()
    await pick('dev')
    await pick('build')
    expect(current()).toBe('build')
    await click('Run a script')
    expect(rows()[0]!.textContent).toContain('Running')
    await act(async () => rows()[0]!.click())
    expect(current()).toBe('dev')
    expect(runs()).toEqual([undefined, 'pnpm run dev', 'make build'])
  })

  it('stops it, and runs it again in the same terminal', async () => {
    await show()
    await pick('dev')
    const [, first] = [...state.terminals.keys()]
    await click('Stop dev')
    expect(state.sent).toEqual([{ type: 'pty.close', id: first }])
    await ends('pnpm run dev', 1)
    expect(button('Stop dev')).toBeNull()
    await click('Run dev again')
    expect(tabs()).toHaveLength(2)
    expect(state.terminals.has(first!)).toBe(false)
    expect(runs()).toEqual([undefined, 'pnpm run dev'])
    expect(button('Stop dev')).not.toBeNull()
  })

  it('is not there in a folder without scripts', async () => {
    state.folder = { path: 'E:/work/empty', display: 'E:/work/empty' }
    await show()
    expect(button('Run a script')).toBeNull()
    expect(button('New terminal')).not.toBeNull()
  })
})

describe('a shell that has ended', () => {
  const ids = () => [...state.terminals.keys()]

  it('starts again in its own terminal when asked to', async () => {
    await show()
    const [first] = ids()
    expect(button('Run a script')).not.toBeNull()
    await ends(undefined, 0)
    expect(ids()).toEqual([first])
    const again = [...box.querySelectorAll('button')].find((one) =>
      /^Run Shell \d+ again$/.test(one.getAttribute('aria-label') ?? ''),
    )!
    await act(async () => again.click())
    expect(ids()).toHaveLength(1)
    expect(ids()).not.toEqual([first])
    expect(box.querySelector('button[aria-label$=" again"]')).toBeNull()
  })

  it('starts once more by itself when it never came up, and then says so', async () => {
    await show()
    const [first] = ids()
    await ends(undefined, -1, true)
    const [second] = ids()
    expect(second).not.toBe(first)
    expect(box.querySelector('button[aria-label$=" again"]')).toBeNull()
    await ends(undefined, -1, true)
    expect(ids()).toEqual([second])
    expect(box.querySelector('button[aria-label$=" again"]')).not.toBeNull()
  })

  it('gives the typing to a shell that started by itself only where the last one had it', async () => {
    const shell = () => [...state.terminals.values()][0]!
    // Brought up by the person, who types elsewhere by the time it ends; and the other way round.
    for (const [chosen, typing] of [
      [true, false],
      [false, true],
    ] as const) {
      await act(async () => root.render(<TerminalPane key={`${typing}`} active chosen={chosen} />))
      expect(shell().tookOver).toBeUndefined()
      await ends(undefined, -1, true, typing)
      expect(shell().tookOver).toEqual({ typing })
      // Asked for, it takes the typing whatever the one before it did.
      await ends(undefined, -1, true, false)
      await act(async () => box.querySelector<HTMLElement>('button[aria-label$=" again"]')!.click())
      expect(shell()).toMatchObject({ takesFocus: true })
      expect(shell().tookOver).toBeUndefined()
    }
  })

  it('leaves a script that ends at once alone: it may have done its work', async () => {
    await show()
    await pick('dev')
    const before = ids()
    await ends('pnpm run dev', 0, true)
    expect(ids()).toEqual(before)
    expect(button('Run dev again')).not.toBeNull()
  })
})

describe('the typing', () => {
  const takes = () => [...state.terminals.values()].map((one) => one.takesFocus)
  const beside = (chosen: boolean, active = true) =>
    act(async () => root.render(<TerminalPane active={active} chosen={chosen} />))

  it('stays with the message box when the pane only came with its chat', async () => {
    await beside(false)
    expect(takes()).toEqual([false])
    // Opened or gone to in the pane, a terminal takes it.
    await click('New terminal')
    expect(takes()).toEqual([false, true])
    await act(async () => box.querySelector<HTMLElement>('[role="tab"]')!.click())
    expect(takes()).toEqual([true, false])
    // Until the chat comes back with it.
    await beside(false, false)
    await beside(false)
    expect(takes()).toEqual([false, false])
  })

  it('goes to the terminal when the person brought the pane up', async () => {
    await beside(true)
    expect(takes()).toEqual([true])
  })
})

describe('Run in the palette', () => {
  it('runs in the terminal that comes into view, in place of its first shell', async () => {
    await show(false)
    expect(runs()).toEqual([])
    askRun('E:/work/app', build)
    await show()
    expect(runs()).toEqual(['make build'])
    expect(tabs()).toEqual(['build'])
    await act(async () => askRun('E:/work/app', dev))
    expect(runs()).toEqual(['make build', 'pnpm run dev'])
  })

  it('never runs in another folder’s terminal, nor long after', async () => {
    askRun('E:/work/other', build)
    await show()
    expect(runs()).toEqual([undefined])
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    state.folder = { path: 'E:/work/other', display: 'E:/work/other' }
    await show()
    now.mockRestore()
    expect([...state.terminals.values()].map(({ cwd, run }) => ({ cwd, run }))).toEqual([
      { cwd: 'E:/work/app', run: undefined },
      { cwd: 'E:/work/other', run: undefined },
    ])
  })
})
