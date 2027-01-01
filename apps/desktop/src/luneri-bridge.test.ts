import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LUNERI_ARGUMENT } from './interface-mode.js'
import {
  HOST_PORT_MESSAGE,
  LUNERI_CHANNELS,
  MENU_COMMAND_MESSAGE,
  OPEN_TAB_MESSAGE,
} from './luneri-channels.js'

const electron = vi.hoisted(() => {
  const handlers = new Map<string, ((event: unknown, ...args: unknown[]) => void)[]>()
  return {
    handlers,
    exposeInMainWorld: vi.fn(),
    send: vi.fn(),
    sendSync: vi.fn(() => undefined),
    invoke: vi.fn(async (): Promise<unknown> => undefined),
    on: vi.fn((channel: string, handler: (event: unknown, ...args: unknown[]) => void) => {
      handlers.set(channel, [...(handlers.get(channel) ?? []), handler])
    }),
    getZoomFactor: vi.fn(() => 1.25),
    setZoomFactor: vi.fn(),
    getPathForFile: vi.fn((): string => 'C:\\Users\\me\\a.png'),
  }
})
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
  ipcRenderer: {
    send: electron.send,
    sendSync: electron.sendSync,
    invoke: electron.invoke,
    on: electron.on,
    removeListener: vi.fn(),
  },
  webFrame: { getZoomFactor: electron.getZoomFactor, setZoomFactor: electron.setZoomFactor },
  webUtils: { getPathForFile: electron.getPathForFile },
}))

const emit = (channel: string, event: unknown, ...args: unknown[]) => {
  for (const handler of electron.handlers.get(channel) ?? []) handler(event, ...args)
}

const originalArgv = process.argv
const postMessage = vi.fn()

beforeEach(() => {
  vi.resetModules()
  electron.handlers.clear()
  electron.exposeInMainWorld.mockClear()
  electron.send.mockClear()
  postMessage.mockClear()
  vi.stubGlobal('postMessage', postMessage)
  vi.stubGlobal('document', { activeElement: null, body: new EventTarget() })
  vi.stubGlobal('KeyboardEvent', class extends Event {})
})
afterEach(() => {
  process.argv = originalArgv
  vi.unstubAllGlobals()
})

async function loadPreload(argv: string[]) {
  process.argv = ['electron', ...argv]
  await import('./preload.js')
  return new Map(electron.exposeInMainWorld.mock.calls.map(([name, api]) => [name, api]))
}

describe('preload bridges per interface', () => {
  it('exposes both bridges to the luneri interface', async () => {
    const exposed = await loadPreload([LUNERI_ARGUMENT])
    expect([...exposed.keys()]).toEqual(['harness', 'yolren'])
  })

  it('keeps the classic renderer on window.harness alone', async () => {
    const exposed = await loadPreload([])
    expect([...exposed.keys()]).toEqual(['harness'])
  })
})

describe('createLuneriBridge', () => {
  async function bridge() {
    const { createLuneriBridge } = await import('./luneri-bridge.js')
    return createLuneriBridge()
  }

  it('asks main for a host port and hands the one it gets to the page', async () => {
    const api = await bridge()
    api.connect()
    expect(electron.send).toHaveBeenCalledExactlyOnceWith(LUNERI_CHANNELS.hostConnect)
    const port = { name: 'port' }
    emit(LUNERI_CHANNELS.hostPort, { ports: [port] })
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(HOST_PORT_MESSAGE, '*', [port])
  })

  it('hands a known page command to the page and drops anything else', async () => {
    await bridge()
    emit(LUNERI_CHANNELS.command, {}, 'openPullRequests')
    emit(LUNERI_CHANNELS.command, {}, 'rollback')
    emit(LUNERI_CHANNELS.command, {}, { command: 'nextChat' })
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(
      { type: MENU_COMMAND_MESSAGE, command: 'openPullRequests' },
      '*',
      [],
    )
  })

  it('presses the key of a menu item, told apart from a real press', async () => {
    // Node's own events drop what a keyboard event has: kept here to be read.
    class Pressed extends Event {
      constructor(
        type: string,
        readonly init: Record<string, unknown>,
      ) {
        super(type, init)
      }
    }
    vi.stubGlobal('KeyboardEvent', Pressed)
    const body = new EventTarget()
    vi.stubGlobal('document', { activeElement: null, body })
    const pressed = vi.fn()
    body.addEventListener('keydown', pressed)
    await bridge()
    emit(LUNERI_CHANNELS.key, {}, { key: 'b', code: 'KeyB', primary: true })
    expect(pressed).toHaveBeenCalledOnce()
    // The interface does the item's command by it, whatever key the person gave the shortcut.
    expect(pressed.mock.calls[0]![0].init).toMatchObject({ key: 'b', code: 'KeyB', detail: 1 })
  })

  it('hands a web address to open in a tab to the page and drops anything else', async () => {
    await bridge()
    emit(LUNERI_CHANNELS.openTab, {}, 'https://example.com/a')
    emit(LUNERI_CHANNELS.openTab, {}, 'file:///C:/Windows')
    emit(LUNERI_CHANNELS.openTab, {}, { url: 'https://example.com/' })
    emit(LUNERI_CHANNELS.openTab, {}, `https://example.com/${'x'.repeat(5000)}`)
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(
      { type: OPEN_TAB_MESSAGE, url: 'https://example.com/a' },
      '*',
      [],
    )
  })

  it('tells the page when a notification that has no sound of its own is shown', async () => {
    const { createLuneriBridge } = await import('./luneri-bridge.js')
    const play = vi.fn()
    const bridge = createLuneriBridge()
    bridge.onNotificationSound?.(play)
    expect(play).not.toHaveBeenCalled()
    emit(LUNERI_CHANNELS.notificationSound, {})
    expect(play).toHaveBeenCalledOnce()
    expect(play).toHaveBeenCalledWith()
    bridge.notify({ title: 'a', body: 'b', tag: 'c', silent: true })
    expect(electron.send).toHaveBeenLastCalledWith(LUNERI_CHANNELS.notify, {
      title: 'a',
      body: 'b',
      tag: 'c',
      silent: true,
    })
  })

  it('says whether the window is in front, also to a page that listens after the first word', async () => {
    const { notifications } = await bridge()
    const early = vi.fn()
    notifications!.onFront(early)
    expect(early).not.toHaveBeenCalled()
    emit(LUNERI_CHANNELS.front, {}, true)
    const late = vi.fn()
    notifications!.onFront(late)
    expect(early).toHaveBeenCalledExactlyOnceWith(true)
    expect(late).toHaveBeenCalledExactlyOnceWith(true)
    emit(LUNERI_CHANNELS.front, {}, false)
    expect(late).toHaveBeenLastCalledWith(false)
    notifications!.seen(['a'])
    expect(electron.send).toHaveBeenLastCalledWith(LUNERI_CHANNELS.notificationsSeen, ['a'])
  })

  it('reports no native material', async () => {
    expect((await bridge()).material).toBe('none')
  })

  it('replays the last maximised state to a new listener and stops on request', async () => {
    const api = await bridge()
    emit(LUNERI_CHANNELS.maximized, {}, true)
    const listener = vi.fn()
    const stop = api.frame.onMaximized(listener)
    expect(listener).toHaveBeenCalledExactlyOnceWith(true)
    emit(LUNERI_CHANNELS.maximized, {}, false)
    expect(listener).toHaveBeenLastCalledWith(false)
    stop()
    emit(LUNERI_CHANNELS.maximized, {}, true)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('answers folder and trash requests with the contract types only', async () => {
    const api = await bridge()
    electron.invoke.mockResolvedValueOnce({ not: 'a path' })
    expect(await api.openFolder()).toBeNull()
    electron.invoke.mockResolvedValueOnce('yes')
    expect(await api.trash('C:\\x')).toBe(false)
  })

  it('asks for several folders, and what was dropped by its paths', async () => {
    const api = await bridge()
    electron.invoke.mockResolvedValueOnce(['C:\\a', 4, 'C:\\b'])
    expect(await api.openFolders!()).toEqual(['C:\\a', 'C:\\b'])
    electron.invoke.mockResolvedValueOnce(undefined)
    expect(await api.openFolders!()).toEqual([])
    const things = [{ name: 'a.png', why: 'file' }]
    electron.invoke.mockResolvedValueOnce(things)
    expect(await api.dropped!([{} as File])).toEqual(things)
    expect(electron.invoke).toHaveBeenLastCalledWith('luneri:dropped', ['C:\\Users\\me\\a.png'])
  })

  it('reads a dropped file path, and "" when there is none', async () => {
    const api = await bridge()
    expect(api.pathForFile({} as File)).toBe('C:\\Users\\me\\a.png')
    electron.getPathForFile.mockImplementationOnce(() => {
      throw new Error('not a file')
    })
    expect(api.pathForFile({} as File)).toBe('')
  })

  it('has a picture opened by the path of the file itself, and takes only a picture back', async () => {
    const api = await bridge()
    electron.invoke.mockResolvedValueOnce('data:image/jpeg;base64,AAAA')
    expect(await api.pictureOf!({} as File)).toBe('data:image/jpeg;base64,AAAA')
    expect(electron.invoke).toHaveBeenLastCalledWith(
      LUNERI_CHANNELS.picture,
      'C:\\Users\\me\\a.png',
    )
    electron.invoke.mockResolvedValueOnce('https://example.com/a.png')
    expect(await api.pictureOf!({} as File)).toBeNull()
    electron.invoke.mockClear()
    // A file that is on no disk (pasted) has no path to open.
    electron.getPathForFile.mockImplementationOnce(() => '')
    expect(await api.pictureOf!({} as File)).toBeNull()
    expect(electron.invoke).not.toHaveBeenCalled()
  })

  it('asks for the window of glass, sets it, and hears when the system changes its mind', async () => {
    const { glass } = await bridge()
    electron.invoke.mockClear()
    electron.invoke.mockResolvedValue({ on: true, can: 'yes' })
    expect(await glass!.state()).toEqual({ on: true, can: 'yes' })
    expect(await glass!.set(true)).toEqual({ on: true, can: 'yes' })
    expect(electron.invoke.mock.calls).toEqual([
      [LUNERI_CHANNELS.glass],
      [LUNERI_CHANNELS.glass, true],
    ])
    const heard = vi.fn()
    glass!.onChange(heard)
    emit(LUNERI_CHANNELS.glassChanged, {}, { on: true, can: 'off' })
    expect(heard).toHaveBeenCalledExactlyOnceWith({ on: true, can: 'off' })
    electron.invoke.mockResolvedValue(undefined)
  })

  it('ignores zoom factors outside what a page may set', async () => {
    const api = await bridge()
    expect(api.zoom.get()).toBe(1.25)
    api.zoom.set(1.5)
    api.zoom.set(Number.NaN)
    api.zoom.set(40)
    expect(electron.setZoomFactor).toHaveBeenCalledExactlyOnceWith(1.5)
  })

  it('tells main each zoom it applies, so the traffic lights can follow the top row', async () => {
    const api = await bridge()
    api.zoom.set(1.5)
    api.zoom.set(Number.NaN)
    expect(electron.send).toHaveBeenCalledExactlyOnceWith(LUNERI_CHANNELS.zoom, 1.5)
  })
})
