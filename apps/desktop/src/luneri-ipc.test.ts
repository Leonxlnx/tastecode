import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import {
  isAllowedLuneriSender,
  pagePlaysSound,
  parseLuneriNote,
  registerLuneriIpc,
  reportLuneriFrame,
  revealablePagePath,
  trashablePath,
  type LuneriIpcDependencies,
  type SenderFacts,
} from './luneri-ipc.js'
import { LUNERI_CHANNELS } from './luneri-channels.js'

const page: SenderFacts = {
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
  const home = 'C:\\Users\\me'
  const win = path.win32

  it('allows an absolute file outside the app data', () => {
    expect(trashablePath('C:\\work\\app\\old.txt', data, home, win)).toBe('C:\\work\\app\\old.txt')
    expect(trashablePath('C:/work/app/../app/old.txt', data, home, win)).toBe(
      'C:\\work\\app\\old.txt',
    )
    expect(trashablePath('D:\\elsewhere', data, home, win)).toBe('D:\\elsewhere')
  })

  it('allows what is inside the home folder, and other users’ folders', () => {
    expect(trashablePath('C:\\Users\\me\\Desktop\\old', data, home, win)).toBe(
      'C:\\Users\\me\\Desktop\\old',
    )
    expect(trashablePath('C:\\Users\\other', data, home, win)).toBe('C:\\Users\\other')
  })

  it.each([
    ['a relative path', 'old.txt'],
    ['a drive root', 'C:\\'],
    ['another drive root', 'D:\\'],
    ['a UNC share root', '\\\\server\\share'],
    ['the app data', data],
    ['a file in the app data', `${data}\\window-state.json`],
    ['a dot-dot prefixed file in the app data', `${data}\\..secret`],
    ['the trees folder itself', `${data}\\trees`],
    ['the trees folder with trailing slash', `${data}\\trees\\`],
    ['a checkout root in trees', `${data}\\trees\\chat-1`],
    ['a checkout root with trailing slash', `${data}\\trees\\chat-1\\`],
    ['a checkout root through ..', `${data}\\trees\\chat-1\\src\\..`],
    ['the trees folder through ..', `${data}\\trees\\chat-1\\..`],
    ['git metadata in a checkout', `${data}\\trees\\chat-1\\.git`],
    ['git metadata in another case', `${data}\\trees\\chat-1\\.GIT`],
    ['a file inside git metadata', `${data}\\trees\\chat-1\\.git\\HEAD`],
    ['a nested git metadata directory', `${data}\\trees\\chat-1\\sub\\.git`],
    ['a sibling folder named like trees', `${data}\\trees-backup\\chat-1\\old.txt`],
    ['a folder holding the app data', 'C:\\Users\\me\\AppData'],
    ['the home folder', home],
    ['the home folder in another case and with a trailing slash', 'c:\\users\\ME\\'],
    ['the home folder through ..', 'C:\\Users\\me\\Desktop\\..'],
    ['the folder holding the home folder', 'C:\\Users'],
    ['a NUL byte', 'C:\\work\\a\0b'],
    ['not a string', 42],
  ])('refuses %s', (_name, value) => {
    expect(trashablePath(value, data, home, win)).toBeUndefined()
  })

  it('allows files and folders strictly inside a chat checkout under trees', () => {
    expect(trashablePath(`${data}\\trees\\chat-1\\old.txt`, data, home, win)).toBe(
      `${data}\\trees\\chat-1\\old.txt`,
    )
    expect(trashablePath(`${data}\\TREES\\chat-1\\src\\index.ts`, data, home, win)).toBe(
      `${data}\\TREES\\chat-1\\src\\index.ts`,
    )
    expect(trashablePath(`${data}\\trees\\chat-1\\.gitignore`, data, home, win)).toBe(
      `${data}\\trees\\chat-1\\.gitignore`,
    )
    expect(trashablePath(`${data}\\trees\\chat-1\\.github\\ci.yml`, data, home, win)).toBe(
      `${data}\\trees\\chat-1\\.github\\ci.yml`,
    )
  })

  it('refuses the POSIX root, the home folder and every folder holding it', () => {
    const mac = '/Users/me/Library/Application Support/TasteCode'
    for (const value of [
      '/',
      '/Users',
      '/Users/me',
      '/users/me/',
      '/Users/me/work/..',
      `${mac}/trees`,
      `${mac}/trees/chat-1`,
      `${mac}/trees/chat-1/.git`,
      `${mac}/trees/chat-1/.git/HEAD`,
    ])
      expect(trashablePath(value, mac, '/Users/me', path.posix)).toBeUndefined()
    expect(trashablePath('/Users/me/work/old', mac, '/Users/me', path.posix)).toBe(
      '/Users/me/work/old',
    )
    expect(trashablePath(`${mac}/trees/chat-1/src/file.ts`, mac, '/Users/me', path.posix)).toBe(
      `${mac}/trees/chat-1/src/file.ts`,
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
  it('cuts title and body, allows empty tags, and refuses invalid or overlong tags', () => {
    expect(parseLuneriNote({ title: 'x'.repeat(200), body: 'y'.repeat(300), tag: 't' })).toEqual({
      title: 'x'.repeat(120),
      body: 'y'.repeat(240),
      tag: 't',
    })
    expect(parseLuneriNote({ title: 'Syntax', body: 'Notifications are on.', tag: '' })).toEqual({
      title: 'Syntax',
      body: 'Notifications are on.',
      tag: '',
    })
    expect(parseLuneriNote({ title: 'a', body: 'b', tag: 't'.repeat(257) })).toBeUndefined()
    expect(parseLuneriNote({ title: 'a', body: 1, tag: 't' })).toBeUndefined()
    expect(parseLuneriNote('note')).toBeUndefined()
  })

  it('takes silence only when it is asked for outright', () => {
    const note = { title: 'a', body: 'b', tag: '' }
    expect(parseLuneriNote({ ...note, silent: true })).toEqual({ ...note, silent: true })
    for (const silent of [false, 'yes', 1, undefined])
      expect(parseLuneriNote({ ...note, silent })).toEqual(note)
  })
})

describe('pagePlaysSound', () => {
  const note = { title: 'a', body: 'b', tag: '' }
  it('leaves the sound to Windows and macOS, so there is one and not two', () => {
    expect(pagePlaysSound(note, 'win32')).toBe(false)
    expect(pagePlaysSound(note, 'darwin')).toBe(false)
  })
  it('has the page play it on Linux, and none that is silent', () => {
    expect(pagePlaysSound(note, 'linux')).toBe(true)
    expect(pagePlaysSound({ ...note, silent: true }, 'linux')).toBe(false)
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
      pickFolders: vi.fn(async () => ['C:\\picked']),
      dropped: vi.fn(async () => []),
      trash: vi.fn(async () => true),
      reveal: vi.fn(),
      protectedDirectory: path.resolve('app-data'),
      homeDirectory: path.resolve('home', 'me'),
      popOut: vi.fn(),
      isSideChatWindow: () => false,
      notify: vi.fn(),
      notificationsSeen: vi.fn(),
      notificationState: vi.fn(async () => 'quiet' as const),
      testNotification: vi.fn(async () => ({ sent: true, state: 'on' as const })),
      openNotificationSettings: vi.fn(),
      terminalMenu: vi.fn(),
      setTheme: vi.fn(() => true),
      setGrounds: vi.fn(),
      glass: vi.fn((on?: boolean) => ({ on: on === true, can: 'yes' as const })),
      picture: vi.fn(async () => 'data:image/jpeg;base64,AAAA'),
      followZoom: vi.fn(),
    }
    registerLuneriIpc(deps)
    const sender = { id: 1 }
    const call = (channel: string, value?: unknown) =>
      listeners.get(channel)!({ sender, senderFrame: {} }, value)
    return { deps, call, sender }
  }

  it('shows the menu of a terminal only for an allowed sender', () => {
    const allowed = setup(true)
    allowed.call(LUNERI_CHANNELS.terminalMenu, true)
    allowed.call(LUNERI_CHANNELS.terminalMenu, 'yes')
    expect(allowed.deps.terminalMenu).toHaveBeenNthCalledWith(1, allowed.sender, true)
    expect(allowed.deps.terminalMenu).toHaveBeenNthCalledWith(2, allowed.sender, false)

    const refused = setup(false)
    refused.call(LUNERI_CHANNELS.terminalMenu, true)
    expect(refused.deps.terminalMenu).not.toHaveBeenCalled()
  })

  it('says what the system does with notifications, tries one and forgets seen ones', async () => {
    const allowed = setup(true)
    const note = { title: 'a', body: 'b', tag: '', urgent: true }
    expect(await allowed.call(LUNERI_CHANNELS.notificationState, true)).toBe('quiet')
    expect(allowed.deps.notificationState).toHaveBeenLastCalledWith(true)
    expect(await allowed.call(LUNERI_CHANNELS.notificationTest, note)).toEqual({
      sent: true,
      state: 'on',
    })
    expect(allowed.deps.testNotification).toHaveBeenCalledWith(note, allowed.sender)
    allowed.call(LUNERI_CHANNELS.notificationsSeen, ['a', 'b'])
    expect(allowed.deps.notificationsSeen).toHaveBeenCalledExactlyOnceWith(['a', 'b'])
    allowed.call(LUNERI_CHANNELS.notificationSettings)
    expect(allowed.deps.openNotificationSettings).toHaveBeenCalledOnce()

    // Anything malformed is ignored whole.
    for (const bad of ['a', [1], ['x'.repeat(300)], Array.from({ length: 5001 }, () => 'a')])
      allowed.call(LUNERI_CHANNELS.notificationsSeen, bad)
    expect(allowed.deps.notificationsSeen).toHaveBeenCalledOnce()
    expect(await allowed.call(LUNERI_CHANNELS.notificationTest, { title: 1 })).toEqual({
      sent: false,
      state: 'unknown',
    })

    const refused = setup(false)
    expect(await refused.call(LUNERI_CHANNELS.notificationState)).toBe('unknown')
    expect(await refused.call(LUNERI_CHANNELS.notificationTest, note)).toMatchObject({
      sent: false,
    })
    refused.call(LUNERI_CHANNELS.notificationSettings)
    refused.call(LUNERI_CHANNELS.notificationsSeen, ['a'])
    expect(refused.deps.testNotification).not.toHaveBeenCalled()
    expect(refused.deps.openNotificationSettings).not.toHaveBeenCalled()
    expect(refused.deps.notificationsSeen).not.toHaveBeenCalled()
  })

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
    expect(await refused.call(LUNERI_CHANNELS.picture, path.resolve('a.heic'))).toBeNull()
    expect(refused.deps.picture).not.toHaveBeenCalled()
    expect(await refused.call(LUNERI_CHANNELS.openFolders)).toEqual([])
    expect(await refused.call(LUNERI_CHANNELS.dropped, ['C:\\x'])).toEqual([])
    expect(refused.deps.pickFolders).not.toHaveBeenCalled()
    expect(refused.deps.dropped).not.toHaveBeenCalled()
    expect(await refused.call(LUNERI_CHANNELS.trash, path.resolve('elsewhere', 'a.txt'))).toBe(
      false,
    )
    expect(refused.deps.trash).not.toHaveBeenCalled()
    refused.call(LUNERI_CHANNELS.reveal, path.resolve('x'))
    refused.call(LUNERI_CHANNELS.notify, { title: 'a', body: 'b', tag: 't' })
    expect(refused.deps.reveal).not.toHaveBeenCalled()
    expect(refused.deps.notify).not.toHaveBeenCalled()
  })

  it('asks for one folder or for several with one dialog', async () => {
    const allowed = setup(true)
    vi.mocked(allowed.deps.pickFolders).mockResolvedValue(['C:\\a', 'C:\\b'])
    expect(await allowed.call(LUNERI_CHANNELS.openFolder)).toBe('C:\\a')
    expect(await allowed.call(LUNERI_CHANNELS.openFolders)).toEqual(['C:\\a', 'C:\\b'])
    expect(vi.mocked(allowed.deps.pickFolders).mock.calls.map((call) => call[1])).toEqual([
      false,
      true,
    ])
    vi.mocked(allowed.deps.pickFolders).mockResolvedValue([])
    expect(await allowed.call(LUNERI_CHANNELS.openFolder)).toBeNull()
  })

  it('looks at dropped paths only when they are paths, and not too many', async () => {
    const allowed = setup(true)
    vi.mocked(allowed.deps.dropped).mockResolvedValue([])
    await allowed.call(LUNERI_CHANNELS.dropped, ['C:\\a', ''])
    await allowed.call(LUNERI_CHANNELS.dropped, ['C:\\a', 3])
    await allowed.call(LUNERI_CHANNELS.dropped, 'C:\\a')
    await allowed.call(LUNERI_CHANNELS.dropped, Array(200).fill('C:\\a'))
    expect(vi.mocked(allowed.deps.dropped).mock.calls).toEqual([[['C:\\a', '']], [[]], [[]], [[]]])
  })

  it('trashes only checked paths for an allowed sender', async () => {
    const allowed = setup(true)
    const file = path.resolve('elsewhere', 'a.txt')
    expect(await allowed.call(LUNERI_CHANNELS.trash, file)).toBe(true)
    expect(allowed.deps.trash).toHaveBeenCalledExactlyOnceWith(file)
    expect(await allowed.call(LUNERI_CHANNELS.trash, path.resolve('app-data', 'x'))).toBe(false)
    expect(await allowed.call(LUNERI_CHANNELS.trash, path.resolve('home', 'me'))).toBe(false)
    expect(await allowed.call(LUNERI_CHANNELS.trash, path.resolve('home'))).toBe(false)
    expect(allowed.deps.trash).toHaveBeenCalledOnce()
  })

  it('delivers empty-tag test and limit notifications only for an allowed sender', () => {
    const allowed = setup(true)
    allowed.call(LUNERI_CHANNELS.notify, {
      title: 'Syntax',
      body: 'Notifications are on.',
      tag: '',
    })
    allowed.call(LUNERI_CHANNELS.notify, {
      title: 'Claude reached its limit',
      body: 'Account reached its weekly limit.',
      tag: '',
    })
    allowed.call(LUNERI_CHANNELS.notify, { title: 'a', body: 'b', tag: 'x'.repeat(257) })
    expect(allowed.deps.notify).toHaveBeenCalledTimes(2)
    expect(allowed.deps.notify).toHaveBeenNthCalledWith(
      1,
      { title: 'Syntax', body: 'Notifications are on.', tag: '' },
      allowed.sender,
    )
    expect(allowed.deps.notify).toHaveBeenNthCalledWith(
      2,
      {
        title: 'Claude reached its limit',
        body: 'Account reached its weekly limit.',
        tag: '',
      },
      allowed.sender,
    )

    const refused = setup(false)
    refused.call(LUNERI_CHANNELS.notify, { title: 'Syntax', body: 'Test', tag: '' })
    expect(refused.deps.notify).not.toHaveBeenCalled()
  })

  it('trashes descendants of a real worktree under app data while blocking escapes and metadata', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'luneri-trash-'))
    const homeDir = path.join(root, 'home')
    const dataDir = path.join(homeDir, 'Library', 'Application Support', 'TasteCode')
    const treesDir = path.join(dataDir, 'trees')
    const checkoutOne = path.join(treesDir, 'chat-1')
    const checkoutTwo = path.join(treesDir, 'chat-2')
    const notWorktree = path.join(treesDir, 'plain-dir')
    const outsideDir = path.join(homeDir, 'work')
    try {
      await mkdir(path.join(checkoutOne, 'src'), { recursive: true })
      await mkdir(checkoutTwo, { recursive: true })
      await mkdir(notWorktree, { recursive: true })
      await mkdir(outsideDir, { recursive: true })
      await writeFile(path.join(dataDir, 'window-state.json'), '{}')
      await writeFile(path.join(checkoutOne, '.git'), 'gitdir: /repo/.git/worktrees/chat-1\n')
      await writeFile(path.join(checkoutTwo, '.git'), 'gitdir: /repo/.git/worktrees/chat-2\n')
      const checkoutFile = path.join(checkoutOne, 'src', 'agent.ts')
      const checkoutSubdir = path.join(checkoutOne, 'src')
      await writeFile(checkoutFile, 'export {}')
      await writeFile(path.join(checkoutTwo, 'other.ts'), 'export {}')
      await writeFile(path.join(notWorktree, 'file.txt'), 'hi')
      await writeFile(path.join(outsideDir, 'keep.txt'), 'keep')

      await symlink(dataDir, path.join(checkoutOne, 'escape-data'))
      await symlink(checkoutTwo, path.join(checkoutOne, 'escape-other'))
      await symlink(outsideDir, path.join(checkoutOne, 'escape-out'))
      await symlink(dataDir, path.join(outsideDir, 'link-to-data'))
      await symlink(checkoutOne, path.join(treesDir, 'linked-checkout'))

      const listeners = new Map<string, (event: unknown, value?: unknown) => unknown>()
      const trash = vi.fn(async () => true)
      registerLuneriIpc({
        ipcMain: {
          on: vi.fn((channel: string, listener: (event: unknown, value?: unknown) => unknown) => {
            listeners.set(channel, listener)
          }) as never,
          handle: vi.fn(
            (channel: string, listener: (event: unknown, value?: unknown) => unknown) => {
              listeners.set(channel, listener)
            },
          ) as never,
        },
        isAllowedSender: () => true,
        windowOf: () => null,
        connectHost: vi.fn(),
        pickFolders: vi.fn(async () => []),
        dropped: vi.fn(async () => []),
        trash,
        reveal: vi.fn(),
        protectedDirectory: dataDir,
        homeDirectory: homeDir,
        popOut: vi.fn(),
        isSideChatWindow: () => false,
        notify: vi.fn(),
        notificationsSeen: vi.fn(),
        notificationState: vi.fn(async () => 'quiet' as const),
        testNotification: vi.fn(async () => ({ sent: true, state: 'on' as const })),
        openNotificationSettings: vi.fn(),
        terminalMenu: vi.fn(),
        setTheme: vi.fn(() => true),
        setGrounds: vi.fn(),
        glass: vi.fn(() => ({ on: false, can: 'no' as const })),
        picture: vi.fn(),
      })
      const callTrash = (value: string) =>
        listeners.get(LUNERI_CHANNELS.trash)!({ sender: { id: 1 }, senderFrame: {} }, value)

      // Descendants of a real worktree (including a symlink entry itself) are allowed.
      expect(await callTrash(checkoutFile)).toBe(true)
      expect(await callTrash(checkoutSubdir)).toBe(true)
      expect(await callTrash(path.join(checkoutOne, 'escape-data'))).toBe(true)
      expect(trash).toHaveBeenCalledTimes(3)

      // Roots, Git metadata, non-worktree folders, and symlink escapes are all refused.
      for (const refused of [
        dataDir,
        path.join(dataDir, 'window-state.json'),
        treesDir,
        checkoutOne,
        path.join(checkoutOne, '.git'),
        path.join(notWorktree, 'file.txt'),
        path.join(checkoutOne, 'escape-data', 'window-state.json'),
        path.join(checkoutOne, 'escape-other', 'other.ts'),
        path.join(checkoutOne, 'escape-out', 'keep.txt'),
        path.join(outsideDir, 'link-to-data', 'window-state.json'),
        path.join(treesDir, 'linked-checkout', 'src', 'agent.ts'),
      ]) {
        expect(await callTrash(refused)).toBe(false)
      }
      expect(trash).toHaveBeenCalledTimes(3)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('sets the theme only for an allowed sender, and only to a known choice', async () => {
    const allowed = setup(true)
    expect(await allowed.call(LUNERI_CHANNELS.theme, 'dark')).toBe(true)
    expect(allowed.deps.setTheme).toHaveBeenLastCalledWith('dark')
    await allowed.call(LUNERI_CHANNELS.theme, 'sepia')
    expect(allowed.deps.setTheme).toHaveBeenLastCalledWith(undefined)

    const refused = setup(false)
    expect(await refused.call(LUNERI_CHANNELS.theme, 'dark')).toBe(false)
    expect(refused.deps.setTheme).not.toHaveBeenCalled()
  })

  it('answers how the glass is, sets it only with a yes or a no, and only for an allowed sender', () => {
    const allowed = setup(true)
    expect(allowed.call(LUNERI_CHANNELS.glass)).toEqual({ on: false, can: 'yes' })
    expect(allowed.call(LUNERI_CHANNELS.glass, true)).toEqual({ on: true, can: 'yes' })
    allowed.call(LUNERI_CHANNELS.glass, 'acrylic')
    expect(allowed.deps.glass.mock.calls).toEqual([[undefined], [true], [undefined]])
    const refused = setup(false)
    expect(refused.call(LUNERI_CHANNELS.glass, true)).toEqual({ on: false, can: 'no' })
    expect(refused.deps.glass).not.toHaveBeenCalled()
  })

  it('takes a theme’s grounds only from an allowed sender, and only as plain colours', () => {
    const allowed = setup(true)
    allowed.call(LUNERI_CHANNELS.grounds, { dark: '#0E0F17', light: 'url(x)', more: '#ffffff' })
    expect(allowed.deps.setGrounds).toHaveBeenLastCalledWith({ dark: '#0e0f17' })
    allowed.call(LUNERI_CHANNELS.grounds, {})
    expect(allowed.deps.setGrounds).toHaveBeenLastCalledWith({})
    allowed.call(LUNERI_CHANNELS.grounds, 'red')
    expect(allowed.deps.setGrounds).toHaveBeenCalledTimes(2)

    const refused = setup(false)
    refused.call(LUNERI_CHANNELS.grounds, { dark: '#0e0f17' })
    expect(refused.deps.setGrounds).not.toHaveBeenCalled()
  })

  it('moves the traffic lights only for an allowed sender and a zoom a page may set', () => {
    const window = { id: 7 } as unknown as BrowserWindow
    const allowed = setup(true)
    allowed.deps.windowOf = () => window
    allowed.call(LUNERI_CHANNELS.zoom, 1.5)
    allowed.call(LUNERI_CHANNELS.zoom, Number.NaN)
    allowed.call(LUNERI_CHANNELS.zoom, 40)
    allowed.call(LUNERI_CHANNELS.zoom, '1.5')
    expect(allowed.deps.followZoom).toHaveBeenCalledExactlyOnceWith(window, 1.5)

    const refused = setup(false)
    refused.deps.windowOf = () => window
    refused.call(LUNERI_CHANNELS.zoom, 1.5)
    expect(refused.deps.followZoom).not.toHaveBeenCalled()
  })
})

describe('reportLuneriFrame', () => {
  it('tells the page of full screen as it will be, while the window still answers with before', () => {
    const on = new Map<string, () => void>()
    const loaded = new Map<string, () => void>()
    const said: unknown[] = []
    let full = false
    reportLuneriFrame({
      isDestroyed: () => false,
      isMaximized: () => false,
      isFullScreen: () => full,
      on: (event: string, listener: () => void) => on.set(event, listener),
      webContents: {
        on: (event: string, listener: () => void) => loaded.set(event, listener),
        send: (channel: string, value: unknown) => {
          if (channel === LUNERI_CHANNELS.fullScreen) said.push(value)
        },
      },
    } as unknown as BrowserWindow)

    // As Windows does it: the event first, and only then the window's own answer.
    on.get('enter-full-screen')!()
    full = true
    expect(said).toEqual([true])
    loaded.get('did-finish-load')!()
    on.get('leave-full-screen')!()
    full = false
    expect(said).toEqual([true, true, false])
    on.get('maximize')!()
    expect(said.at(-1)).toBe(false)
  })
})
