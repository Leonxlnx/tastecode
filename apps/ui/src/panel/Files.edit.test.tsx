// @vitest-environment happy-dom
import { EditorView } from '@codemirror/view'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Done, FileView } from '../host'

const A = 'E:/work/a'

type OnDisk = Pick<FileView, 'kind' | 'text' | 'encoding' | 'mtime' | 'why'>
/** The files as the host sees them, and what was written to them. */
const disk = new Map<string, OnDisk>()
type Written = [path: string, text: string, mtime?: number, encoding?: FileView['encoding']]
const written: Written[] = []
const answers: { write?: ((...asked: Written) => Promise<Done>) | undefined } = {}
let clock = 1000

const put = (path: string, text: string, more: Partial<OnDisk> = {}) =>
  disk.set(path, { kind: 'text', text, mtime: ++clock, ...more })

const writeNow = (path: string, text: string, mtime?: number, encoding?: FileView['encoding']) => {
  const now = disk.get(path)
  if (now && mtime !== undefined && now.mtime !== mtime) return { ok: false, error: 'changed' }
  put(path, text, encoding ? { encoding } : {})
  return { ok: true, mtime: clock }
}

vi.mock('../host', () => ({
  host: { engine: false, available: false, on: () => () => {}, send: () => {} },
  listFolder: async (dir: string) => ({
    entries: [...disk.keys()]
      .filter((path) => path.startsWith(`${dir}/`) && !path.slice(dir.length + 1).includes('/'))
      .map((path) => ({ name: path.slice(dir.length + 1), dir: false, ignored: false })),
  }),
  listAllFiles: async () => ({ files: [], truncated: false }),
  readChanges: async (root: string) => ({ repo: false, root, branch: null, files: [] }),
  readFile: async (path: string) => {
    const now = disk.get(path)
    return now ? { path, size: now.text?.length ?? 0, ...now } : { path, kind: 'missing', size: 0 }
  },
  createEntry: async () => ({ ok: false, error: 'name' }),
  writeFile: async (...asked: Written) => {
    written.push(asked)
    return answers.write ? answers.write(...asked) : writeNow(...asked)
  },
}))
const chat = { cwd: A }
const chatListeners = new Set<() => void>()
vi.mock('../chat/store', async () => {
  const { useSyncExternalStore } = await import('react')
  const useCwd = () =>
    useSyncExternalStore(
      (listener) => {
        chatListeners.add(listener)
        return () => chatListeners.delete(listener)
      },
      () => chat.cwd,
    )
  return {
    useCurrentChat: () => 'c1',
    useSummary: (id: string | null) => {
      const cwd = useCwd()
      return id ? { id, cwd, title: 'A chat', state: 'idle' } : null
    },
    useChat: () => ({ items: [] }),
    useChatInfo: () => null,
    sendMessage: () => 'c1',
    openChat: () => {},
    stopChat: () => {},
    answerAsk: () => {},
  }
})
vi.mock('../flip', () => ({
  snapshot: () => null,
  play: () => {},
  stillCopy: (el: HTMLElement) => el.cloneNode(true),
  QUICK_LEAVE: {},
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../Tip', () => ({ Tip: () => null }))

const { FilesPane } = await import('./Files')
const { askPanel, usePanelAsks } = await import('../features/links/open')
const { askToClose } = await import('./leave')
const { fileDraft, fileDraftsIn, keepFileDraft } = await import('../features/drafts/files')
await import('./CodeEditor')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let place: HTMLDivElement
const settle = (ms = 0) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)))
function Panel() {
  usePanelAsks(() => {})
  return <FilesPane active paneId="t1 files" />
}
const draw = async () => {
  await act(async () => root.render(<Panel />))
  await settle()
}
const row = (path: string) =>
  place.querySelector<HTMLElement>(`.yl-tree__row[data-path="${CSS.escape(path)}"]`)
const button = (words: string) =>
  [...place.querySelectorAll('button')].find(
    (one) => one.textContent === words || one.getAttribute('aria-label') === words,
  )
const press = async (el: Element | null | undefined) => {
  if (!el) throw new Error('nothing to press')
  await act(async () => el.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  await settle()
}
const editorUp = () =>
  vi.waitFor(async () => {
    await settle()
    if (!place.querySelector('.cm-editor')) throw new Error('no editor yet')
  })
const openFile = async (path: string) => {
  await press(row(path))
  await editorUp()
}
/** The chat on the card works in this folder now. */
const turnTo = async (cwd: string) => {
  chat.cwd = cwd
  await act(async () => {
    for (const listener of chatListeners) listener()
  })
  await settle()
}
/** The window goes and comes back: all that is left is what it stored. */
const restart = async () => {
  await act(async () => root.unmount())
  root = createRoot(place)
  await draw()
}
const editor = () => EditorView.findFromDOM(place.querySelector<HTMLElement>('.cm-editor')!)!
const type = (insert: string, from = editor().state.doc.length) =>
  act(async () => editor().dispatch({ changes: { from, insert } }))
const edited = () => !!place.querySelector('.yl-view__dot[data-shown]')
const question = () => place.querySelector('.yl-view__question')?.textContent ?? ''
const words = () => editor().state.doc.toString()

beforeEach(() => {
  Element.prototype.animate = (() => ({ finished: Promise.resolve() })) as never
  localStorage.clear()
  disk.clear()
  written.length = 0
  delete answers.write
  chat.cwd = A
  place = document.createElement('div')
  document.body.append(place)
  root = createRoot(place)
})
afterEach(async () => {
  await act(async () => root.unmount())
  place.remove()
})

describe('a file that isn’t UTF-8', () => {
  it('is saved in the encoding it was read in, and says which', async () => {
    put(`${A}/old.ini`, 'Grüße', { encoding: 'windows-1252' })
    await draw()
    await openFile(`${A}/old.ini`)
    expect(place.querySelector('.yl-status')?.textContent).toContain('Windows-1252')
    await type('!')
    await press(button('Save'))
    expect(written.map(([, text, , encoding]) => [text, encoding])).toEqual([
      ['Grüße!', 'windows-1252'],
    ])
    expect(edited()).toBe(false)
  })

  it('asks before it becomes UTF-8 for a letter it can’t hold', async () => {
    put(`${A}/old.ini`, 'Grüße', { encoding: 'windows-1252' })
    answers.write = async (path, text, mtime, encoding) =>
      encoding ? { ok: false, error: 'letters' } : writeNow(path, text, mtime)
    await draw()
    await openFile(`${A}/old.ini`)
    await type(' Łódź')
    await press(button('Save'))
    expect(question()).toContain("Some letters don't fit")
    expect(edited()).toBe(true)
    await press(button('Save as UTF-8'))
    expect(disk.get(`${A}/old.ini`)).toMatchObject({ text: 'Grüße Łódź' })
    expect(disk.get(`${A}/old.ini`)?.encoding).toBeUndefined()
    expect(place.querySelector('.yl-status')?.textContent).not.toContain('Windows-1252')
    expect(edited()).toBe(false)
  })
})

describe('a file another program holds', () => {
  it('says so, and opens once it is let go', async () => {
    disk.set(`${A}/held.md`, { kind: 'missing', why: 'locked' })
    await draw()
    await press(row(`${A}/held.md`))
    expect(place.textContent).toContain('Another program has it open.')
    put(`${A}/held.md`, 'one')
    await press(button('Try again'))
    await editorUp()
    expect(words()).toBe('one')
  })

  it('keeps what was typed in it', async () => {
    const file = `${A}/held.md`
    put(file, 'one')
    await draw()
    await openFile(file)
    await type(' two')
    await turnTo('E:/work/b')
    disk.set(file, { kind: 'missing', why: 'locked' })
    await turnTo(A)
    expect(fileDraft(file)?.text).toBe('one two')
    put(file, 'one')
    await press(button('Try again'))
    await editorUp()
    expect(words()).toBe('one two')
  })
})

it.each([
  ['notes: today.md', 'A name can’t have a : in it.'],
  ['NUL', 'Windows can’t use this name.'],
])('%s is refused with the reason', async (name, reason) => {
  put(`${A}/one.md`, 'one')
  await draw()
  await press(button('New file'))
  const field = place.querySelector<HTMLInputElement>('.yl-tree input')!
  await act(async () => {
    field.value = name
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  await settle()
  expect(place.textContent).toContain(reason)
})

describe('text typed in a file and not saved', () => {
  const file = `${A}/notes.md`
  const other = 'E:/work/b'
  beforeEach(() => {
    put(file, 'one\r\n')
    put(`${other}/else.md`, 'else')
  })

  it('is there again after a switch to a chat of another folder and back', async () => {
    await draw()
    await openFile(file)
    await type('two\n')
    await turnTo(other)
    expect(place.querySelector('.cm-editor')).toBeNull()
    await turnTo(A)
    await editorUp()
    expect(words()).toBe('one\ntwo\n')
    expect(edited()).toBe(true)
    await press(button('Save'))
    expect(disk.get(file)?.text).toBe('one\r\ntwo\r\n')
    expect(fileDraft(file)).toBeNull()
  })

  it('is there again after a closed tab or a restart, and taken back it is gone', async () => {
    await draw()
    await openFile(file)
    await type('two')
    await restart()
    await editorUp()
    expect(words()).toBe('one\ntwo')
    expect(edited()).toBe(true)
    // Taken back by hand: nothing is unsaved any more.
    await act(async () => editor().dispatch({ changes: { from: 4, to: 7 } }))
    expect(edited()).toBe(false)
    await restart()
    expect(fileDraft(file)).toBeNull()
    expect(place.querySelector('.cm-editor')).toBeNull()
  })

  it('is kept while the typing goes on, for a crash', async () => {
    await draw()
    await openFile(file)
    await type('two')
    await settle(700)
    const stored = Object.keys(localStorage).filter((key) => key.startsWith('yolren.files.draft:'))
    expect(stored.map((key) => JSON.parse(localStorage.getItem(key)!).text)).toEqual(['one\r\ntwo'])
  })

  it('is kept before the file is written, until that went well', async () => {
    await draw()
    await openFile(file)
    await type('two')
    let before: string | undefined
    answers.write = async () => {
      before = fileDraft(file)?.text
      return { ok: false, error: 'no room' }
    }
    await press(button('Save'))
    expect(before).toBe('one\r\ntwo')
    await restart()
    await editorUp()
    expect(words()).toBe('one\ntwo')
  })

  it('asks when the file changed on disk meanwhile, and overwrites nothing by itself', async () => {
    await draw()
    await openFile(file)
    await type('mine')
    await turnTo(other)
    put(file, 'theirs\r\n')
    await turnTo(A)
    await editorUp()
    expect(words()).toBe('one\nmine')
    expect(question()).toContain('Changed on disk')
    await press(button('Reload'))
    expect(words()).toBe('theirs\n')
    expect(edited()).toBe(false)
    expect(fileDraft(file)).toBeNull()
    expect(written).toEqual([])
  })

  it('is let go by Discard only', async () => {
    await draw()
    await openFile(file)
    await type('two')
    await press(button('Back to files'))
    expect(question()).toContain('Save changes?')
    expect(place.querySelector('.cm-editor')).not.toBeNull()
    await press(button('Discard'))
    await restart()
    expect(fileDraft(file)).toBeNull()
    expect(place.querySelector('.cm-editor')).toBeNull()
  })

  it('is asked about before a folder link takes its place, and before its tab closes', async () => {
    await draw()
    await openFile(file)
    let closed = 0
    expect(askToClose('t1 files', () => closed++)).toBe(false)
    await type('two')
    await act(async () => void askPanel({ tool: 'files', root: A, path: 'src', dir: true }))
    await settle()
    expect(question()).toContain('Save changes?')
    await act(async () => expect(askToClose('t1 files', () => closed++)).toBe(true))
    expect(closed).toBe(0)
    await press([...place.querySelectorAll('.yl-view__question button')].at(-1))
    expect(closed).toBe(1)
    expect(disk.get(file)?.text).toBe('one\r\ntwo')
  })

  it('stays to be saved when the file is gone', async () => {
    await draw()
    await openFile(file)
    await type('two')
    await turnTo(other)
    disk.delete(file)
    await turnTo(A)
    await editorUp()
    expect(words()).toBe('one\ntwo')
    await press(button('Save'))
    expect(disk.get(file)?.text).toBe('one\r\ntwo')
  })

  it('is kept newest first, and past the room there is for it in this window', () => {
    const long = 'x'.repeat(900_000)
    for (const name of ['a', 'b', 'c', 'd']) keepFileDraft(`${A}/${name}`, long + name, 1)
    keepFileDraft('E:/work/ab/elsewhere', 'z', 1)
    for (const name of ['a', 'b', 'c', 'd'])
      expect(fileDraft(`${A}/${name}`)?.text).toBe(long + name)
    expect(fileDraftsIn(A)).toHaveLength(4)
    const stored = Object.keys(localStorage).filter((key) => key.startsWith('yolren.files.draft:'))
    expect(stored.length).toBeLessThan(4)
  })
})
