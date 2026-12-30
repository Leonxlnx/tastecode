// @vitest-environment happy-dom
import type { ClientMessage, HostMessage } from '@yolren/contracts'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const at = vi.hoisted(() => ({
  build: undefined as number | undefined,
  options: {} as { windowsPty?: { buildNumber?: number } },
  listeners: new Set<(message: HostMessage) => void>(),
  focused: 0,
  typed: undefined as ((data: string) => void) | undefined,
  sent: [] as ClientMessage[],
}))
vi.mock('./host', () => ({
  host: {
    available: true,
    send: (message: ClientMessage) => void at.sent.push(message),
    on: (listener: (message: HostMessage) => void) => {
      at.listeners.add(listener)
      return () => at.listeners.delete(listener)
    },
  },
  windowsPty: () =>
    at.build === undefined ? undefined : { backend: 'conpty', buildNumber: at.build },
}))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80
    rows = 24
    unicode = { activeVersion: '6' }
    options: typeof at.options
    constructor(options: typeof at.options) {
      this.options = at.options = { ...options }
    }
    attachCustomKeyEventHandler() {}
    loadAddon() {}
    open() {}
    focus() {
      at.focused += 1
    }
    write() {}
    dispose() {}
    onData(typed: (data: string) => void) {
      at.typed = typed
      return { dispose() {} }
    }
    onResize() {
      return { dispose() {} }
    }
  },
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}))
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    onContextLoss() {}
    dispose() {}
  },
}))
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))

const { Terminal } = await import('./Terminal')

const show = () =>
  act(async () => {
    createRoot(document.body.appendChild(document.createElement('div'))).render(<Terminal active />)
  })

beforeEach(() => {
  at.build = undefined
  at.focused = 0
  at.listeners.clear()
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { load: () => Promise.resolve([]) },
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
})
afterEach(() => vi.unstubAllGlobals())

it('tells the terminal the build of Windows, so a taller one keeps its scrollback', async () => {
  at.build = 26100
  await show()
  expect(at.options.windowsPty).toEqual({ backend: 'conpty', buildNumber: 26100 })
})

it('tells it later when the host answers only then', async () => {
  await show()
  expect(at.options.windowsPty).toEqual({})
  at.build = 26100
  const ready = {
    type: 'ready',
    platform: 'win32',
    shell: 'pwsh.exe',
    windowsBuild: 26100,
  } as const
  for (const listener of at.listeners) listener(ready)
  expect(at.options.windowsPty).toEqual({ backend: 'conpty', buildNumber: 26100 })
})

it('says of a shell that ended whether it ever came up', async () => {
  const ended = vi.fn()
  const draw = (id: string) =>
    act(async () => {
      createRoot(document.body.appendChild(document.createElement('div'))).render(
        <Terminal id={id} active onExit={ended} />,
      )
    })
  const hear = (message: HostMessage) => {
    for (const listener of at.listeners) listener(message)
  }
  // Windows sets its terminal up before the shell writes a word.
  await draw('one')
  hear({ type: 'pty.data', id: 'one', data: '\x1b[?9001h\x1b[?1004h\x1b[2J\x1b]0;pwsh.exe\x07' })
  hear({ type: 'pty.exit', id: 'one', code: -1 })
  expect(ended).toHaveBeenLastCalledWith(-1, true, false)
  await draw('two')
  hear({ type: 'pty.data', id: 'two', data: 'PS E:\\p> exit' })
  hear({ type: 'pty.exit', id: 'two', code: 0 })
  expect(ended).toHaveBeenLastCalledWith(0, false, false)
  // Nothing written for a while is a shell that waits, not one that never came up.
  await draw('three')
  const later = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 60_000)
  hear({ type: 'pty.exit', id: 'three', code: 1 })
  later.mockRestore()
  expect(ended).toHaveBeenLastCalledWith(1, false, false)
})

it('starts again on Enter once it ended, and sends nothing more to what is gone', async () => {
  const again = vi.fn()
  await act(async () => {
    createRoot(document.body.appendChild(document.createElement('div'))).render(
      <Terminal id="gone" active onAgain={again} />,
    )
  })
  const inputs = () => at.sent.filter((one) => one.type === 'pty.input')
  at.sent = []
  at.typed!('\r')
  expect(inputs()).toHaveLength(1)
  expect(again).not.toHaveBeenCalled()
  for (const listener of at.listeners) listener({ type: 'pty.exit', id: 'gone', code: 1 })
  at.typed!('a')
  expect(again).not.toHaveBeenCalled()
  at.typed!('\r')
  expect(again).toHaveBeenCalledTimes(1)
  expect(inputs()).toHaveLength(1)
})

it('says whether it had the typing as it ended, and takes it in the place of one that had', async () => {
  const ended = vi.fn()
  const page = document.body.appendChild(document.createElement('div'))
  const root = createRoot(page)
  const draw = (id: string, takesFocus: boolean, tookOver?: { typing: boolean }) =>
    act(async () =>
      root.render(<Terminal key={id} {...{ id, takesFocus, tookOver }} active onExit={ended} />),
    )
  const ends = (id: string) => {
    for (const listener of at.listeners) listener({ type: 'pty.exit', id, code: -1 })
  }
  // The field xterm types into.
  const field = document.createElement('textarea')
  await draw('one', true)
  page.querySelector('.terminal')!.append(field)
  field.focus()
  ends('one')
  expect(ended).toHaveBeenLastCalledWith(-1, true, true)
  const box = document.body.appendChild(document.createElement('textarea'))
  box.focus()
  ends('one')
  expect(ended).toHaveBeenLastCalledWith(-1, true, false)

  at.focused = 0
  await draw('two', true, { typing: false })
  expect(at.focused).toBe(0)
  await draw('three', false, { typing: true })
  expect(at.focused).toBe(1)
})

it('takes the typing as it comes up, unless it is told to leave it', async () => {
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  const draw = (active: boolean, takesFocus: boolean) =>
    act(async () => root.render(<Terminal active={active} takesFocus={takesFocus} />))
  await draw(true, false)
  await draw(false, false)
  await draw(true, false)
  expect(at.focused).toBe(0)
  await draw(false, false)
  await draw(true, true)
  expect(at.focused).toBe(1)
  await show()
  expect(at.focused).toBeGreaterThan(1)
})

it('cancels delayed focus if the user moves focus elsewhere while fonts load', async () => {
  let resolveFonts!: () => void
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: {
      load: () =>
        new Promise<unknown[]>((resolve) => {
          resolveFonts = () => resolve([])
        }),
    },
  })
  const input = document.body.appendChild(document.createElement('textarea'))
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(<Terminal active takesFocus />))
  // User clicks into the chat box before the terminal font finishes loading.
  await act(async () => {
    input.focus()
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  })
  await act(async () => {
    resolveFonts()
    await Promise.resolve()
  })
  expect(at.focused).toBe(0)

  // Contrast: when focus did not move while fonts loaded, the terminal takes focus once ready.
  let resolveSecond!: () => void
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: {
      load: () =>
        new Promise<unknown[]>((resolve) => {
          resolveSecond = () => resolve([])
        }),
    },
  })
  const second = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => second.render(<Terminal active takesFocus />))
  await act(async () => {
    resolveSecond()
    await Promise.resolve()
  })
  expect(at.focused).toBe(1)
})
