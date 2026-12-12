// @vitest-environment happy-dom
import type { ClientMessage } from '@yolren/contracts'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// The desktop host: a made-up project folder, and what the page sends it.
const host = vi.hoisted(() => ({
  sent: [] as ClientMessage[],
  lists: [] as string[],
  reads: [] as string[],
  files: [] as string[],
}))
vi.mock('../host', () => ({
  host: {
    available: true,
    engine: false,
    send: (message: ClientMessage) => void host.sent.push(message),
    on: () => () => {},
  },
  listAllFiles: async (path: string) => {
    host.lists.push(path)
    return { files: host.files }
  },
  listFolder: async (path: string) => {
    host.reads.push(path)
    return { entries: [], error: 'ENOENT' }
  },
}))
vi.mock('../icons', () => ({ PlusIcon: () => null, RunningIcon: () => null }))
vi.mock('../Tip', () => ({ Tip: () => null }))

const { FilesRoot } = await import('../features/links/ChatLinks')
const { usePanelAsk, usePanelAsks } = await import('../features/links/open')
const { forgetFiles } = await import('../features/links/resolve')
const { Markdown } = await import('./Markdown')

const ROOT = '/work/site'
const MAC = /Mac|iP/.test(navigator.platform)

/** The desktop shell's calls, recorded. */
const shell = {
  openExternal: vi.fn(async (_url: string) => undefined),
  revealProjectFile: vi.fn(async (_path: string, _root: string) => undefined),
}

/** A right panel: the tools it was asked to bring up, and the asks waiting for a pane. */
const panel = { opened: [] as string[], files: null as unknown, browser: null as unknown }
function Panel() {
  usePanelAsks((tool) => void panel.opened.push(tool))
  panel.files = usePanelAsk('files')
  panel.browser = usePanelAsk('browser')
  return null
}

let page: HTMLDivElement
let root: Root
const draw = (node: ReactNode) => act(async () => root.render(node))
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 10)))

const reply = (text: string, live = false, withPanel = true) => (
  <FilesRoot value={ROOT}>
    {withPanel && <Panel />}
    <Markdown text={text} live={live} />
  </FilesRoot>
)

const fileLinks = () =>
  [...page.querySelectorAll<HTMLElement>('a[data-file]')].map((a) => [
    a.textContent,
    a.dataset['file'],
    a.title,
  ])

function click(
  el: Element,
  keys: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = {},
) {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...keys }))
  })
}

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(globalThis as { harness?: unknown }).harness = shell
  ;(window as { yolren?: unknown }).yolren = { platform: 'linux' }
})

beforeEach(() => {
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  host.sent = []
  host.lists = []
  host.reads = []
  host.files = ['src/a.ts', 'src/chat/Markdown.tsx', 'README.md']
  panel.opened = []
  shell.openExternal.mockClear()
  shell.revealProjectFile.mockClear()
})

afterEach(() => {
  act(() => root.unmount())
  page.remove()
  forgetFiles()
})

const TEXT = [
  'Changed `src/a.ts:12:5` and [the view](src/chat/Markdown.tsx#L3).',
  'Also src/a.ts:4 in passing, `README.md`, and **`src/a.ts`** in bold.',
  'Not files: `missing.ts`, `../secret.txt`, `/etc/passwd`, `npm test`, `foo()`.',
].join('\n\n')

describe('files named in a reply', () => {
  it('are not looked at while the reply streams', async () => {
    await draw(reply(TEXT, true))
    await settle()
    expect(page.querySelectorAll('a').length).toBe(0)
    expect(page.querySelectorAll('code').length).toBe(8)
    expect(host.lists).toEqual([])
    expect(host.reads).toEqual([])
  })

  it('become links once it has settled, when the folder has them', async () => {
    await draw(reply(TEXT, true))
    await draw(reply(TEXT))
    await settle()
    expect(fileLinks()).toEqual([
      ['src/a.ts:12:5', 'src/a.ts', 'src/a.ts:12:5'],
      ['the view', 'src/chat/Markdown.tsx', 'src/chat/Markdown.tsx:3'],
      ['src/a.ts:4', 'src/a.ts', 'src/a.ts:4'],
      ['README.md', 'README.md', 'README.md'],
      ['src/a.ts', 'src/a.ts', 'src/a.ts'],
    ])
    // The words stay as they were: code stays code inside its link.
    expect(page.querySelector('a[data-file] > code')?.textContent).toBe('src/a.ts:12:5')
    expect(page.querySelector('strong > a[data-file] > code')).not.toBeNull()
    // One read of the folder's list for the whole reply; nothing outside it was read.
    expect(host.lists).toEqual([ROOT])
    for (const read of host.reads)
      expect(read === ROOT || read.startsWith(`${ROOT}/`), read).toBe(true)
  })

  it('are looked at again once a later reply settles (its agent may have made them)', async () => {
    const replies = (second: string, live: boolean) => (
      <FilesRoot value={ROOT}>
        <Markdown text="I'll make `src/new.ts` next." />
        <Markdown text={second} live={live} />
      </FilesRoot>
    )
    await draw(replies('Making it', true))
    await settle()
    expect(fileLinks()).toEqual([])
    // The agent makes it; its next reply streams, then settles.
    host.files = [...host.files, 'src/new.ts']
    await draw(replies('Made `src/new.ts`', true))
    await settle()
    expect(fileLinks()).toEqual([])
    await draw(replies('Made `src/new.ts`', false))
    await settle()
    expect(fileLinks()).toEqual([
      ['src/new.ts', 'src/new.ts', 'src/new.ts'],
      ['src/new.ts', 'src/new.ts', 'src/new.ts'],
    ])
    expect(host.lists).toEqual([ROOT, ROOT])
  })

  it('stay words where the chat has no folder', async () => {
    await draw(
      <FilesRoot value={null}>
        <Markdown text={TEXT} />
      </FilesRoot>,
    )
    await settle()
    expect(page.querySelectorAll('a').length).toBe(0)
    expect(host.lists).toEqual([])
  })

  it('a click opens the file in the panel’s Files at its line', async () => {
    await draw(reply(TEXT))
    await settle()
    click(page.querySelector('a[data-file]')!)
    expect(panel.opened).toEqual(['files'])
    expect(panel.files).toMatchObject({
      tool: 'files',
      root: ROOT,
      path: 'src/a.ts',
      line: 12,
      col: 5,
    })
    expect(shell.revealProjectFile).not.toHaveBeenCalled()
  })

  it('Shift+click shows it in the file manager, inside the project only', async () => {
    await draw(reply(TEXT))
    await settle()
    click(page.querySelectorAll('a[data-file]')[1]!, { shiftKey: true })
    expect(shell.revealProjectFile).toHaveBeenCalledWith(`${ROOT}/src/chat/Markdown.tsx`, ROOT)
    expect(panel.opened).toEqual([])
  })

  it('Enter on a focused file link opens it too', async () => {
    await draw(reply(TEXT))
    await settle()
    const link = page.querySelectorAll<HTMLElement>('a[data-file]')[3]!
    expect(link.tabIndex).toBe(0)
    act(() => {
      link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(panel.files).toMatchObject({ path: 'README.md' })
  })
})

describe('web addresses in a reply', () => {
  const LINKS =
    'Open https://example.com/docs, [the preview](http://localhost:5173/), ' +
    '[plain http](http://example.org/) and [mail](mailto:team@example.com). [bad](javascript:alert(1))'

  const anchor = (text: string) =>
    [...page.querySelectorAll('a')].find((a) => a.textContent === text)!

  it('a click opens https and local pages in the app’s browser', async () => {
    await draw(reply(LINKS))
    click(anchor('https://example.com/docs'))
    expect(panel.opened).toEqual(['browser'])
    expect(panel.browser).toMatchObject({ url: 'https://example.com/docs' })
    click(anchor('the preview'))
    expect(panel.browser).toMatchObject({ url: 'http://localhost:5173/' })
    expect(shell.openExternal).not.toHaveBeenCalled()
  })

  it('Ctrl+click (⌘+click on a Mac) opens it in the system’s browser', async () => {
    await draw(reply(LINKS))
    click(anchor('https://example.com/docs'), MAC ? { metaKey: true } : { ctrlKey: true })
    expect(shell.openExternal).toHaveBeenCalledWith('https://example.com/docs')
    expect(panel.opened).toEqual([])
  })

  it('http to another machine and mailto always go to the system', async () => {
    await draw(reply(LINKS))
    click(anchor('plain http'))
    click(anchor('mail'))
    expect(shell.openExternal.mock.calls).toEqual([
      ['http://example.org/'],
      ['mailto:team@example.com'],
    ])
    expect(panel.opened).toEqual([])
  })

  it('never links another scheme', async () => {
    await draw(reply(LINKS))
    expect(anchor('bad')).toBeUndefined()
    expect(page.textContent).toContain('bad')
  })

  it('without a panel in the window, a click goes to the system’s browser', async () => {
    await draw(reply(LINKS, false, false))
    click(anchor('https://example.com/docs'))
    expect(shell.openExternal).toHaveBeenCalledWith('https://example.com/docs')
  })
})
