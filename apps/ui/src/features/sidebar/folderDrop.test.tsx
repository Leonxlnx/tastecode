// @vitest-environment happy-dom
import type { DroppedThing } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const opened = vi.hoisted(() => ({ paths: [] as string[][] }))
vi.mock('../../workspace', () => ({
  openFolders: async (paths: string[]) => {
    if (paths.length) opened.paths.push(paths)
    return paths[0]
  },
  projectAt: (path: string) => (path === 'E:\\drop\\f1' ? 'e:/drop/f1' : undefined),
}))
const folders = vi.hoisted(() => ({
  placeProjects: vi.fn<(paths: string[], folder: string | null) => void>(),
  setDropFolder: vi.fn<(id: string | null) => void>(),
}))
vi.mock('../folders/folders', () => folders)
const notices = vi.hoisted(() => [] as string[])
vi.mock('./store', () => ({ sayNotice: (words: string) => notices.push(words) }))

const { foldersIn, foldersOf, giveFiles, notOpenedWords, dropWords, takesFiles, useFolderDrop } =
  await import('./folderDrop')
const { FolderDropArea } = await import('./FolderDropArea')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Item = { kind: string; type: string; webkitGetAsEntry?: () => { isDirectory: boolean } | null }
/** What the system hands a drag from its file manager: a folder is an item with no type. */
const transfer = (items: Item[], types = ['Files']) =>
  ({
    types,
    items,
    files: items.map((item, i) => new File([''], `f${i}`, { type: item.type })),
    dropEffect: 'none',
  }) as unknown as DataTransfer

const FOLDER = { kind: 'file', type: '' }
const PICTURE = { kind: 'file', type: 'image/png' }
/** A folder called `three.js`: typed as a script, and only once it is dropped known as a folder. */
const NAMED = { kind: 'file', type: 'text/javascript', webkitGetAsEntry: () => null }
const NAMED_DROPPED = { ...NAMED, webkitGetAsEntry: () => ({ isDirectory: true }) }

let look: (files: File[]) => Promise<DroppedThing[]>
const bridge = () => (window as unknown as { yolren?: { dropped?: unknown } }).yolren
beforeEach(() => {
  opened.paths = []
  notices.length = 0
  look = async (files) =>
    files.map((file) =>
      file.type
        ? { name: file.name, why: 'file' }
        : { name: file.name, folder: `E:\\drop\\${file.name}` },
    )
  ;(window as unknown as { yolren?: unknown }).yolren = { dropped: (files: File[]) => look(files) }
})
afterEach(() => {
  delete (window as unknown as { yolren?: unknown }).yolren
  document.body.replaceChildren()
})

describe('what a drag may carry', () => {
  it('counts the things that may be folders', () => {
    expect(foldersIn(transfer([FOLDER]))).toBe(1)
    expect(foldersIn(transfer([PICTURE, FOLDER, FOLDER]))).toBe(2)
  })

  it('knows a folder that is named like a file once it is dropped, and may take it where files have no use', () => {
    expect(foldersIn(transfer([NAMED]))).toBe(0)
    expect(foldersIn(transfer([NAMED]), true)).toBe(1)
    expect(foldersIn(transfer([PICTURE]), true)).toBe(0)
    expect(foldersIn(transfer([NAMED_DROPPED, PICTURE]))).toBe(1)
  })

  it('is nothing for typed files only, a drag of text, and outside the desktop app', () => {
    expect(foldersIn(transfer([PICTURE]))).toBe(0)
    expect(foldersIn(transfer([], ['text/plain']))).toBe(0)
    expect(foldersIn(null)).toBe(0)
    delete bridge()!.dropped
    expect(foldersIn(transfer([FOLDER]))).toBe(0)
  })
})

describe('folders dropped on the window', () => {
  let root: Root
  let page: HTMLElement
  const onDropped = vi.fn<(project: string | undefined, files: File[]) => boolean>()
  function Page() {
    const drop = useFolderDrop(onDropped)
    return (
      <div {...drop.handlers}>
        <aside className="nd-rail">
          <button id="side" />
          <div data-folder="f-clients">
            <span className="yl-cproj__name">Clients</span>
          </div>
        </aside>
        <main className="yl-page" data-on="">
          <p id="words" />
          <form className="yl-chat" onDrop={(e) => e.preventDefault()}>
            <textarea className="yl-chat__field" onDragOver={(e) => e.preventDefault()} />
          </form>
        </main>
        <FolderDropArea over={drop.over} />
      </div>
    )
  }
  beforeEach(() => {
    onDropped.mockReset().mockReturnValue(true)
    folders.placeProjects.mockClear()
    folders.setDropFolder.mockClear()
    page = document.createElement('div')
    document.body.append(page)
    root = createRoot(page)
    act(() => root.render(<Page />))
  })
  afterEach(() => act(() => root.unmount()))

  const at = (selector: string) => page.querySelector<HTMLElement>(selector)!
  const fire = (
    type: string,
    on: Element,
    dataTransfer: DataTransfer,
    to: Element | null = null,
  ) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.assign(event, { dataTransfer })
    Object.defineProperty(event, 'relatedTarget', { value: to })
    act(() => void on.dispatchEvent(event))
    return event
  }
  const drop = async (on: Element, dataTransfer: DataTransfer) => {
    const event = fire('drop', on, dataTransfer)
    await act(async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    return event
  }
  const area = () => page.querySelector<HTMLElement>('.f-drop[data-on]')

  it('says what a drop does, over the page and over the sidebar', () => {
    expect(area()).toBeNull()
    const two = transfer([FOLDER, FOLDER, PICTURE])
    expect(fire('dragover', at('#words'), two).defaultPrevented).toBe(true)
    expect(two.dropEffect).toBe('copy')
    expect(area()!.textContent).toBe('Open 2 foldersor attach on the chat box')
    expect(area()!.hasAttribute('data-side')).toBe(false)
    fire('dragover', at('#side'), two)
    expect(area()!.textContent).toBe('Open 2 folders')
    expect(area()!.hasAttribute('data-side')).toBe(true)
    fire('dragover', at('#side'), transfer([FOLDER]))
    expect(area()!.textContent).toBe('Open folder')
  })

  it('files them in the folder of the sidebar they are dropped on', async () => {
    const two = transfer([FOLDER, FOLDER])
    fire('dragover', at('[data-folder]'), two)
    expect(area()!.textContent).toBe('Open 2 folders in Clients')
    expect(folders.setDropFolder).toHaveBeenLastCalledWith('f-clients')
    await drop(at('[data-folder]'), two)
    // By the path a project already has, so that it moves and does not come twice.
    expect(folders.placeProjects).toHaveBeenCalledExactlyOnceWith(
      ['E:\\drop\\f0', 'e:/drop/f1'],
      'f-clients',
    )
    expect(opened.paths).toEqual([['E:\\drop\\f0', 'E:\\drop\\f1']])
    expect(folders.setDropFolder).toHaveBeenLastCalledWith(null)
  })

  it('leaves projects where they are when the drop is on no folder', async () => {
    fire('dragover', at('#side'), transfer([FOLDER]))
    await drop(at('#side'), transfer([FOLDER]))
    expect(opened.paths).toEqual([['E:\\drop\\f0']])
    expect(folders.placeProjects).not.toHaveBeenCalled()
  })

  it('opens all of them, in their order, and shows the first', async () => {
    fire('dragover', at('#words'), transfer([FOLDER, FOLDER, FOLDER]))
    const event = await drop(at('#words'), transfer([FOLDER, FOLDER, FOLDER]))
    expect(event.defaultPrevented).toBe(true)
    expect(opened.paths).toEqual([['E:\\drop\\f0', 'E:\\drop\\f1', 'E:\\drop\\f2']])
    expect(onDropped).toHaveBeenCalledExactlyOnceWith('E:\\drop\\f0', [])
    expect(notices).toEqual([])
    expect(area()).toBeNull()
  })

  it('leaves the chat box its drops, and says that it attaches them', async () => {
    fire('dragover', at('#words'), transfer([FOLDER]))
    // Before the box has said that it takes them (it does so as they move over it).
    fire('dragenter', at('textarea'), transfer([FOLDER]))
    expect(area()!.textContent).toBe('Attach folder')
    fire('dragover', at('textarea'), transfer([FOLDER, FOLDER]))
    expect(area()!.textContent).toBe('Attach 2 folders')
    expect(area()!.hasAttribute('data-attach')).toBe(true)
    await drop(at('textarea'), transfer([FOLDER]))
    expect(area()).toBeNull()
    expect(opened.paths).toEqual([])
    expect(onDropped).not.toHaveBeenCalled()
  })

  it('gives the files among them to the chat box, and says so of none', async () => {
    await drop(at('#words'), transfer([PICTURE, FOLDER]))
    expect(opened.paths).toEqual([['E:\\drop\\f1']])
    expect(onDropped.mock.calls[0]![0]).toBe('E:\\drop\\f1')
    expect(onDropped.mock.calls[0]![1].map((file) => file.name)).toEqual(['f0'])
    expect(notices).toEqual([])
  })

  it('opens a folder that is named like a file, beside the chat box and on the sidebar', async () => {
    look = async (files) => files.map((file) => ({ name: file.name, folder: '/work/three.js' }))
    await drop(at('#words'), transfer([NAMED_DROPPED]))
    fire('dragover', at('#side'), transfer([NAMED]))
    expect(area()!.textContent).toBe('Open folder')
    await drop(at('#side'), transfer([NAMED_DROPPED]))
    expect(opened.paths).toEqual([['/work/three.js'], ['/work/three.js']])
  })

  it('has no use for a file on the sidebar, and says which it left', async () => {
    await drop(at('#side'), transfer([PICTURE, FOLDER]))
    expect(opened.paths).toEqual([['E:\\drop\\f1']])
    expect(onDropped).toHaveBeenCalledExactlyOnceWith('E:\\drop\\f1', [])
    expect(notices).toEqual(['“f0” is a file, not a folder.'])
  })

  it('says in words what could not be opened, and opens the rest', async () => {
    look = async () => [
      { name: 'Z:', why: 'unreadable' },
      { name: 'site', folder: 'E:\\site' },
    ]
    await drop(at('#words'), transfer([FOLDER, FOLDER]))
    expect(opened.paths).toEqual([['E:\\site']])
    expect(notices).toEqual(['“Z:” couldn’t be opened. Check its drive, network or permissions.'])
  })

  it('opens more folders than the shell looks at in one go', async () => {
    const all = look
    look = (files) => all(files.slice(0, 128))
    await drop(at('#words'), transfer(Array.from({ length: 300 }, () => FOLDER)))
    expect(opened.paths).toHaveLength(1)
    expect(opened.paths[0]).toHaveLength(300)
    expect(opened.paths[0]!.at(-1)).toBe('E:\\drop\\f299')
    // None of them is a file for the chat box.
    expect(onDropped).toHaveBeenCalledExactlyOnceWith('E:\\drop\\f0', [])
    expect(notices).toEqual([])
  })

  it('does not fail when the shell cannot look at them', async () => {
    look = async () => Promise.reject(new Error('gone'))
    onDropped.mockReturnValue(false)
    await drop(at('#words'), transfer([FOLDER]))
    expect(opened.paths).toEqual([])
    expect(onDropped.mock.calls[0]![1].map((file) => file.name)).toEqual(['f0'])
    expect(notices).toEqual(['“f0” is a file, not a folder.'])
  })

  it('stops saying so when the drag leaves the window, not when it moves within it', () => {
    fire('dragenter', at('#words'), transfer([FOLDER]))
    fire('dragleave', at('#words'), transfer([FOLDER]), at('#side'))
    expect(area()).not.toBeNull()
    fire('dragleave', at('#words'), transfer([FOLDER]))
    expect(area()).toBeNull()
  })

  it('stops saying so when the drag ended without a word', () => {
    fire('dragover', at('#words'), transfer([FOLDER]))
    expect(area()).not.toBeNull()
    act(() => void window.dispatchEvent(new Event('pointermove')))
    expect(area()).toBeNull()
  })

  it('refuses a drag of typed files and one while a sheet covers the window', async () => {
    expect(fire('dragover', at('#words'), transfer([PICTURE])).defaultPrevented).toBe(false)
    expect(area()).toBeNull()
    const sheet = document.createElement('div')
    sheet.className = 'yl-np'
    document.body.append(sheet)
    expect(fire('dragover', at('#words'), transfer([FOLDER])).defaultPrevented).toBe(false)
    await drop(at('#words'), transfer([FOLDER]))
    expect(area()).toBeNull()
    expect(opened.paths).toEqual([])
  })
})

it('finds the folders among dropped files for a place that takes only those', async () => {
  const files = [new File([''], 'a'), new File([''], 'b.png', { type: 'image/png' })]
  expect(await foldersOf(files)).toEqual(['E:\\drop\\a'])
  look = async () => Promise.reject(new Error('gone'))
  expect(await foldersOf(files)).toEqual([])
})

it('gives files to the chat box a drop beside it belongs to, for as long as it takes them', () => {
  const field = document.createElement('div')
  const take = vi.fn()
  expect(giveFiles(field, [])).toBe(false)
  const stop = takesFiles(field, take)
  const files = [new File([''], 'a')]
  expect(giveFiles(field, files)).toBe(true)
  expect(take).toHaveBeenCalledExactlyOnceWith(files)
  stop()
  expect(giveFiles(field, files)).toBe(false)
})

it('has plain words for every count and reason', () => {
  expect(
    [1, 3].flatMap((folders) => [
      dropWords({ folders, attach: false }),
      dropWords({ folders, attach: true }),
    ]),
  ).toEqual(['Open folder', 'Attach folder', 'Open 3 folders', 'Attach 3 folders'])
  expect(notOpenedWords([{ name: 'a', folder: '/a' }])).toBe('')
  expect(notOpenedWords([{ name: 'a', why: 'missing' }])).toBe('“a” isn’t there any more.')
  expect(notOpenedWords([{ name: 'x'.repeat(60), why: 'file' }])).toBe(
    `“${'x'.repeat(39)}…” is a file, not a folder.`,
  )
  const two = (why: DroppedThing['why'], other = why): DroppedThing[] => [
    { name: 'a', why: why! },
    { name: 'b', why: other! },
  ]
  expect(notOpenedWords(two('file'))).toBe('2 of them are files, not folders.')
  expect(notOpenedWords(two('file', 'missing'))).toBe(
    '2 of them couldn’t be opened: they are files, gone or can’t be read.',
  )
})
