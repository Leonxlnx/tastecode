import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  isAllowedLuneriSender,
  parseLuneriNote,
  registerLuneriIpc,
  revealablePagePath,
  trashablePath,
  type LuneriIpcDependencies,
  type SenderFacts,
} from './luneri-ipc.js'
import { LUNERI_CHANNELS } from './luneri-channels.js'

const page: SenderFacts = {
  luneri: true,
  ownPage: true,
  mainFrame: true,
  ownFrameUrl: true,
  type: 'window',
  knownWindow: true,
}

describe('isAllowedLuneriSender', () => {
  it('lets the interface page in its own window through', () => {
    expect(isAllowedLuneriSender(page)).toBe(true)
  })

  it.each([
    ['the classic interface', { luneri: false }],
    ['a page from elsewhere', { ownPage: false }],
    ['a subframe', { mainFrame: false }],
    ['a frame whose own URL is foreign', { ownFrameUrl: false }],
    ['a Browser panel guest', { type: 'webview' }],
    ['a window that is not the interface', { knownWindow: false }],
  ])('refuses %s', (_name, change) => {
    expect(isAllowedLuneriSender({ ...page, ...change })).toBe(false)
  })
})

describe('trashablePath', () => {
  const data = 'C:\\Users\\me\\AppData\\Roaming\\TasteCode'
  const win = path.win32

  it('allows an absolute file outside the app data', () => {
    expect(trashablePath('C:\\work\\app\\old.txt', data, win)).toBe('C:\\work\\app\\old.txt')
    expect(trashablePath('C:/work/app/../app/old.txt', data, win)).toBe('C:\\work\\app\\old.txt')
    expect(trashablePath('D:\\elsewhere', data, win)).toBe('D:\\elsewhere')
  })

  it.each([
    ['a relative path', 'old.txt'],
    ['a drive root', 'C:\\'],
    ['the app data', data],
    ['a file in the app data', `${data}\\window-state.json`],
    ['a folder holding the app data', 'C:\\Users\\me\\AppData'],
    ['a NUL byte', 'C:\\work\\a\0b'],
    ['not a string', 42],
  ])('refuses %s', (_name, value) => {
    expect(trashablePath(value, data, win)).toBeUndefined()
  })

  it('refuses the POSIX root', () => {
    expect(trashablePath('/', '/Users/me/Library/Application Support/TasteCode', path.posix)).toBe(
      undefined,
    )
  })
})

describe('revealablePagePath', () => {
  it('normalises absolute paths and refuses the rest', () => {
    expect(revealablePagePath('C:/work/a/../b', path.win32)).toBe('C:\\work\\b')
    expect(revealablePagePath('b', path.win32)).toBeUndefined()
    expect(revealablePagePath(null, path.win32)).toBeUndefined()
  })
})

describe('parseLuneriNote', () => {
  it('cuts title and body and refuses odd tags', () => {
    expect(parseLuneriNote({ title: 'x'.repeat(200), body: 'y'.repeat(300), tag: 't' })).toEqual({
      title: 'x'.repeat(120),
      body: 'y'.repeat(240),
      tag: 't',
    })
    expect(parseLuneriNote({ title: 'a', body: 'b', tag: '' })).toBeUndefined()
    expect(parseLuneriNote({ title: 'a', body: 1, tag: 't' })).toBeUndefined()
    expect(parseLuneriNote('note')).toBeUndefined()
  })
})

describe('registerLuneriIpc', () => {
  function setup(allowed: boolean) {
    const listeners = new Map<string, (event: unknown, value?: unknown) => unknown>()
    const deps: LuneriIpcDependencies = {
      ipcMain: {
        on: vi.fn((channel: string, listener: (event: unknown, value?: unknown) => unknown) => {
          listeners.set(channel, listener)
        }) as never,
        handle: vi.fn((channel: string, listener: (event: unknown, value?: unknown) => unknown) => {
          listeners.set(channel, listener)
        }) as never,
      },
      isAllowedSender: () => allowed,
      windowOf: () => null,
      connectHost: vi.fn(),
      pickFolder: vi.fn(async () => 'C:\\picked'),
      trash: vi.fn(async () => true),
      reveal: vi.fn(),
      protectedDirectory: path.resolve('app-data'),
      popOut: vi.fn(),
      isSideChatWindow: () => false,
      notify: vi.fn(),
    }
    registerLuneriIpc(deps)
    const sender = { id: 1 }
    const call = (channel: string, value?: unknown) =>
      listeners.get(channel)!({ sender, senderFrame: {} }, value)
    return { deps, call, sender }
  }

  it('hands the host port only to an allowed sender', () => {
    const allowed = setup(true)
    allowed.call(LUNERI_CHANNELS.hostConnect)
    expect(allowed.deps.connectHost).toHaveBeenCalledExactlyOnceWith(allowed.sender)

    const refused = setup(false)
    refused.call(LUNERI_CHANNELS.hostConnect)
    expect(refused.deps.connectHost).not.toHaveBeenCalled()
  })

  it('answers refused invokes with nothing', async () => {
    const refused = setup(false)
    expect(await refused.call(LUNERI_CHANNELS.openFolder)).toBeNull()
    expect(await refused.call(LUNERI_CHANNELS.trash, path.resolve('elsewhere', 'a.txt'))).toBe(
      false,
    )
    expect(refused.deps.trash).not.toHaveBeenCalled()
    refused.call(LUNERI_CHANNELS.reveal, path.resolve('x'))
    refused.call(LUNERI_CHANNELS.notify, { title: 'a', body: 'b', tag: 't' })
    expect(refused.deps.reveal).not.toHaveBeenCalled()
    expect(refused.deps.notify).not.toHaveBeenCalled()
  })

  it('trashes only checked paths for an allowed sender', async () => {
    const allowed = setup(true)
    const file = path.resolve('elsewhere', 'a.txt')
    expect(await allowed.call(LUNERI_CHANNELS.trash, file)).toBe(true)
    expect(allowed.deps.trash).toHaveBeenCalledExactlyOnceWith(file)
    expect(await allowed.call(LUNERI_CHANNELS.trash, path.resolve('app-data', 'x'))).toBe(false)
    expect(allowed.deps.trash).toHaveBeenCalledOnce()
  })
})
