import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HarnessBridge } from './preload.js'

const { exposeInMainWorld, getPathForFile, invoke, on, send, sendSync, serverListens } = vi.hoisted(
  () => {
    let serverListens!: () => void
    const listening = new Promise<void>((resolve) => {
      serverListens = resolve
    })
    return {
      exposeInMainWorld: vi.fn(),
      getPathForFile: vi.fn(),
      invoke: vi.fn((channel: string) =>
        channel === 'harness:ownServerListening' ? listening : undefined,
      ),
      on: vi.fn(),
      send: vi.fn(),
      sendSync: vi.fn((channel: string) =>
        channel === 'harness:ownServerToken' ? 'dGhpcy1pcy1hLXRva2VuLWZvci10ZXN0cw' : undefined,
      ),
      serverListens,
    }
  },
)
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld },
  ipcRenderer: { invoke, send, sendSync, on, removeListener: vi.fn() },
  webUtils: { getPathForFile },
}))

await import('./preload.js')
const api = exposeInMainWorld.mock.calls[0]![1] as HarnessBridge

describe('preload own-server token', () => {
  it('asks main once, before the page connects, and exposes the answer', () => {
    expect(sendSync.mock.calls.filter(([channel]) => channel === 'harness:ownServerToken')).toEqual(
      [['harness:ownServerToken']],
    )
    expect(api.ownServerToken).toBe('dGhpcy1pcy1hLXRva2VuLWZvci10ZXN0cw')
  })

  it('says nothing about crashes while main knows of none', () => {
    expect(sendSync).toHaveBeenCalledWith('harness:crashedRepeatedly')
    expect(api.crashedRepeatedly).toBeUndefined()
  })

  it('asks again when the server stopped again, and tells the page only of repeated crashes', () => {
    const listener = vi.fn()
    api.onCrashedRepeatedly(listener)
    const heard = on.mock.calls.find(([channel]) => channel === 'harness:serverCrashedAgain')![1]
    heard()
    expect(listener).not.toHaveBeenCalled()
    // Main counts from the start once it has said yes.
    sendSync.mockImplementationOnce(() => true as never)
    heard()
    heard()
    expect(listener).toHaveBeenCalledOnce()
  })
})

describe('preload own-server listening', () => {
  it('asks main once, at load, and settles for the page only when main answers', async () => {
    expect(invoke).toHaveBeenCalledExactlyOnceWith('harness:ownServerListening')
    let settled = false
    const listening = api.ownServerListening!().then(() => {
      settled = true
    })
    await Promise.resolve()
    expect(settled).toBe(false)
    serverListens()
    await listening
    expect(settled).toBe(true)
    expect(invoke).toHaveBeenCalledOnce()
  })
})

describe('preload dropped files', () => {
  beforeEach(() => {
    getPathForFile.mockReset()
    invoke.mockReset()
    send.mockReset()
  })

  it('asks main to preview the native path of a dropped File', () => {
    const dropped = new File(['png'], 'photo.png')
    getPathForFile.mockImplementation((file: File) =>
      file === dropped ? 'C:\\Users\\Test\\photo.png' : '',
    )
    expect(api.droppedFilePath(dropped)).toBe('C:\\Users\\Test\\photo.png')
    expect(send).toHaveBeenCalledExactlyOnceWith(
      'harness:droppedFile',
      'C:\\Users\\Test\\photo.png',
    )
  })

  it('sends no grant for a File the page made or a path string it names', async () => {
    getPathForFile.mockReturnValue('')
    expect(api.droppedFilePath(new File(['png'], 'C:\\Users\\Test\\private.png'))).toBeUndefined()
    await api.previewViewedImage('C:\\Users\\Test\\private.png')
    expect(send).not.toHaveBeenCalled()
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      'harness:previewViewedImage',
      'C:\\Users\\Test\\private.png',
    )
  })
})

describe('preload computer use', () => {
  beforeEach(() => {
    send.mockReset()
  })

  it('gives the page no way to show or hide the pill: the server tells main directly', () => {
    expect('reportComputerUse' in api).toBe(false)
    expect(typeof api.onStopComputerUse).toBe('function')
  })
})

describe('preload clipboard image', () => {
  beforeEach(() => {
    invoke.mockClear()
  })

  it('hands main a PNG for the clipboard', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])
    await api.writeClipboardImage(png)
    expect(invoke).toHaveBeenCalledExactlyOnceWith('harness:writeClipboardImage', png)
  })

  it('sends main nothing that is not a PNG', () => {
    expect(() => api.writeClipboardImage(new Uint8Array([0xff, 0xd8, 0xff]))).toThrow(
      'Invalid clipboard image',
    )
    expect(invoke).not.toHaveBeenCalled()
  })
})
