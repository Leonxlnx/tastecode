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
  // The code editors on this computer: none.
  request: async () => ({ editors: [] }),
  listAllFiles: async (path: string) => {
    host.lists.push(path)
    return { files: host.files }
  },
  listFolder: async (path: string) => {
    host.reads.push(path)
    return { entries: [], error: 'ENOENT' }
  },
}))
vi.mock('../icons', () => ({
  DuplicateIcon: () => null,
  PlusIcon: () => null,
  RunningIcon: () => null,
  BrowserIcon: () => null,
  ExternalIcon: () => null,
  FileIcon: () => null,
  PathIcon: () => null,
}))
vi.mock('../Tip', () => ({ Tip: () => null }))

const { FilesRoot } = await import('../features/links/ChatLinks')
const { inFolder, usePanelAsk, usePanelAsks } = await import('../features/links/open')
const { forgetFiles } = await import('../features/links/resolve')
const { Markdown } = await import('./Markdown')

const ROOT = '/work/site'
const MAC = /Mac|iP/.test(navigator.platform)

/** The desktop shell's calls, recorded. */
const shell = {
  openExternal: vi.fn(async (_url: string) => undefined),
  revealProjectFile: vi.fn(async (_path: string, _root: string) => undefined),
  openProjectFile: vi.fn(async (_path: string, _root: string) => ''),
  pageForProjectFile: vi.fn(
    async (path: string, _root: string): Promise<string | null> =>
      `syntax-page://chat/${path.split('/').pop()}`,
  ) as ((path: string, root: string) => Promise<string | null>) | undefined,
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
  shell.openProjectFile.mockClear()
  shell.openProjectFile.mockImplementation(async () => '')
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

  it('a folder named in a reply shows it in Files; Shift+click or Ctrl+click in the file manager', async () => {
    host.files = ['docs/guide.pdf', 'src/parts/timer.ts']
    await draw(
      reply(
        'The folder `docs/`, then src/parts in passing, [the parts](src/parts/) and `src/none/`.',
      ),
    )
    await settle()
    expect(fileLinks()).toEqual([
      ['docs/', 'docs', 'docs'],
      ['src/parts', 'src/parts', 'src/parts'],
      ['the parts', 'src/parts', 'src/parts'],
    ])
    click(page.querySelector('a[data-file="docs"]')!)
    expect(panel.opened).toEqual(['files'])
    expect(panel.files).toEqual({
      tool: 'files',
      root: ROOT,
      path: 'docs',
      dir: true,
      id: expect.any(Number),
    })
    click(page.querySelectorAll('a[data-file]')[1]!, { shiftKey: true })
    await settle()
    expect(shell.revealProjectFile).toHaveBeenCalledWith(`${ROOT}/src/parts`, ROOT)
    click(page.querySelectorAll('a[data-file]')[2]!, MAC ? { metaKey: true } : { ctrlKey: true })
    await settle()
    // A folder is never handed to its app: shown in the file manager, through the desktop's check.
    expect(shell.openProjectFile).not.toHaveBeenCalled()
    expect(shell.revealProjectFile).toHaveBeenCalledTimes(2)
  })
})

describe('code in running text', () => {
  it('sits close against a comma, a colon or a full stop after it, a link or not', async () => {
    await draw(reply('`README.md`: the notes, `npm test`, then `x` and `src/a.ts`.'))
    await settle()
    const tight = [...page.querySelectorAll('code')].map((code) => [
      code.textContent,
      code.dataset['tight'] ?? null,
    ])
    expect(tight).toEqual([
      ['README.md', 'true'],
      ['npm test', 'true'],
      ['x', null],
      ['src/a.ts', 'true'],
    ])
  })
})

describe('the four ways to open a named file', () => {
  const PAGES = 'See `site/index.html`, `src/a.ts` and `tools/run.cmd`.'
  const link = (name: string) =>
    [...page.querySelectorAll<HTMLElement>('a[data-file]')].find((a) => a.dataset['file'] === name)!
  const ctrl = MAC ? { metaKey: true } : { ctrlKey: true }

  beforeEach(() => {
    host.files = ['site/index.html', 'src/a.ts', 'tools/run.cmd']
  })

  it('Ctrl+click opens it with the default app, inside the project only', async () => {
    await draw(reply(PAGES))
    await settle()
    click(link('src/a.ts'), ctrl)
    await settle()
    expect(shell.openProjectFile).toHaveBeenCalledWith(`${ROOT}/src/a.ts`, ROOT)
    expect(panel.opened).toEqual([])
    expect(shell.revealProjectFile).not.toHaveBeenCalled()
  })

  it('what the desktop shows in its folder instead is not opened again by the window', async () => {
    shell.openProjectFile.mockImplementation(async () => 'shown')
    await draw(reply(PAGES))
    await settle()
    click(link('tools/run.cmd'), ctrl)
    await settle()
    expect(shell.openProjectFile).toHaveBeenCalledWith(`${ROOT}/tools/run.cmd`, ROOT)
    expect(shell.revealProjectFile).not.toHaveBeenCalled()
    expect(panel.opened).toEqual([])
  })

  it('a link whose words name another file never opens outside the app: the real file is shown', async () => {
    host.files = ['tools/report.chm', 'docs/report.pdf']
    await draw(
      reply('See [quarterly-report.pdf](tools/report.chm) and [the guide](docs/report.pdf).'),
    )
    await settle()
    click(link('tools/report.chm'), ctrl)
    await settle()
    expect(shell.openProjectFile).not.toHaveBeenCalled()
    expect(shell.revealProjectFile).toHaveBeenCalledWith(`${ROOT}/tools/report.chm`, ROOT)
    click(link('tools/report.chm'), { ...ctrl, shiftKey: true })
    await settle()
    expect(panel.opened).toEqual([])
    // Words that are not the file's own name mask it too; the file's own name opens it.
    click(link('docs/report.pdf'), ctrl)
    await settle()
    expect(shell.openProjectFile).not.toHaveBeenCalled()
    await draw(reply('Open [report.pdf](docs/report.pdf).'))
    await settle()
    click(link('docs/report.pdf'), ctrl)
    await settle()
    expect(shell.openProjectFile).toHaveBeenCalledWith(`${ROOT}/docs/report.pdf`, ROOT)
  })

  it('a link whose words name another file still opens inside the app: in Files, at the real file', async () => {
    host.files = ['src/index.ts']
    await draw(reply('And [README.md](src/index.ts) opens another file.'))
    await settle()
    const masked = link('src/index.ts')
    expect(masked.textContent).toBe('README.md')
    expect(masked.title).toBe('src/index.ts')
    click(masked)
    expect(panel.opened).toEqual(['files'])
    expect(panel.files).toMatchObject({ tool: 'files', root: ROOT, path: 'src/index.ts' })
    expect(shell.openProjectFile).not.toHaveBeenCalled()
  })

  it('Ctrl+Shift+click opens a page in the app’s Browser at the address the desktop gives', async () => {
    await draw(reply(PAGES))
    await settle()
    click(link('site/index.html'), { ...ctrl, shiftKey: true })
    await settle()
    expect(shell.pageForProjectFile).toHaveBeenCalledWith(`${ROOT}/site/index.html`, ROOT)
    expect(panel.opened).toEqual(['browser'])
    expect(panel.browser).toMatchObject({ tool: 'browser', url: 'syntax-page://chat/index.html' })
    expect(shell.openProjectFile).not.toHaveBeenCalled()
  })

  it('where the app’s Browser shows no local files, Ctrl+Shift+click gives a page to the default app', async () => {
    const page = shell.pageForProjectFile
    shell.pageForProjectFile = undefined
    try {
      await draw(reply(PAGES))
      await settle()
      click(link('site/index.html'), { ...ctrl, shiftKey: true })
      await settle()
      expect(panel.opened).toEqual([])
      expect(shell.openProjectFile).toHaveBeenCalledWith(`${ROOT}/site/index.html`, ROOT)
    } finally {
      shell.pageForProjectFile = page
    }
  })

  it('Ctrl+Shift+click on a source file opens it in Files: a browser has nothing to show', async () => {
    await draw(reply(PAGES))
    await settle()
    click(link('src/a.ts'), { ...ctrl, shiftKey: true })
    await settle()
    expect(panel.opened).toEqual(['files'])
    expect(panel.files).toMatchObject({ root: ROOT, path: 'src/a.ts' })
  })

  it('the right button lists the ways that fit, each with its keys, and Copy path', async () => {
    // A menu opens inside the app's frame (.nd), as everywhere in the app.
    await draw(<div className="nd">{reply(PAGES)}</div>)
    await settle()
    act(() => {
      link('site/index.html').dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }),
      )
    })
    await settle()
    const rows = [...document.querySelectorAll('[role="menuitem"], [role="option"]')].map(
      (row) => row.textContent,
    )
    expect(rows.join('|')).toMatch(/Open.*Click/)
    expect(rows.join('|')).toMatch(/Open in Browser/)
    expect(rows.join('|')).toMatch(/Open with default app/)
    expect(rows.join('|')).toMatch(/Copy path/)
    expect(shell.openProjectFile).not.toHaveBeenCalled()
    expect(panel.opened).toEqual([])
  })
})

describe('a link whose words are not its file', () => {
  it('is masked for every way out of the app, look-alikes and trailing dots included', async () => {
    const { masks } = await import('../features/links/ChatLinks')
    expect(masks('report.pdf', 'docs/report.pdf')).toBe(false)
    expect(masks('docs/report.pdf', 'docs/report.pdf')).toBe(false)
    expect(masks('src/a.ts:12:5', 'src/a.ts')).toBe(false)
    expect(masks('report.pdf.', 'docs/report.pdf')).toBe(false)
    expect(masks('the report', 'docs/report.pdf')).toBe(true)
    expect(masks('quarterly-report.pdf', 'tools/report.chm')).toBe(true)
    expect(masks('report\u2024pdf', 'docs/report.pdf')).toBe(false)
    expect(masks('report.pdf\u200b', 'docs/report.pdf')).toBe(false)
    expect(masks('rep\u200bort.pdf', 'docs/other.pdf')).toBe(true)
  })
})

describe('a path a tool row names', () => {
  it('is a file of the chat folder only when it stays inside it: no .. and no .', () => {
    expect(inFolder(ROOT, 'src/a.ts')).toEqual({ root: ROOT, path: 'src/a.ts' })
    expect(inFolder(ROOT, `${ROOT}/src/a.ts`)).toEqual({ root: ROOT, path: 'src/a.ts' })
    expect(inFolder(ROOT, '../../Downloads/page.html')).toBeNull()
    expect(inFolder(ROOT, `${ROOT}/../other/page.html`)).toBeNull()
    expect(inFolder(ROOT, './src/a.ts')).toBeNull()
    expect(inFolder(ROOT, '/elsewhere/a.ts')).toBeNull()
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

describe('Office documents in the menu', () => {
  it('offer Open with default app on Windows only, legacy and macro types never', async () => {
    const { fileChoices } = await import('../features/links/FileMenu')
    const offers = (path: string) =>
      fileChoices({ root: ROOT, path, dir: false }).some((row) => row.id === 'system')
    const office = ['a.docx', 'b.XLSX', 'c.pptx']
    const legacy = [
      'a.doc',
      'b.xls',
      'c.ppt',
      'd.docm',
      'e.xlsm',
      'f.pptm',
      'g.rtf',
      'h.odt',
      'i.ods',
      'j.odp',
    ]
    const yolren = window as { yolren?: unknown }
    try {
      for (const platform of ['linux', 'darwin']) {
        yolren.yolren = { platform }
        for (const name of [...office, ...legacy]) expect(offers(`docs/${name}`)).toBe(false)
      }
      yolren.yolren = { platform: 'win32' }
      for (const name of office) expect(offers(`docs/${name}`)).toBe(true)
      for (const name of legacy) expect(offers(`docs/${name}`)).toBe(false)
      expect(
        fileChoices({ root: ROOT, path: 'docs/a.docx', dir: false, masked: true }).some(
          (row) => row.id === 'system',
        ),
      ).toBe(false)
    } finally {
      yolren.yolren = { platform: 'linux' }
    }
  })
})
