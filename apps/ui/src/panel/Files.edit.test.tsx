// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { EditorView } from '@codemirror/view'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Done, FileView } from '../host'

const A = 'E:/work/a'

type OnDisk = Pick<FileView, 'kind' | 'text' | 'encoding' | 'mtime' | 'why' | 'truncated'>
/** The files as the host sees them, and what was written to them. */
const disk = new Map<string, OnDisk>()
type Written = [path: string, text: string, mtime?: number, encoding?: FileView['encoding']]
const written: Written[] = []
/** Folders that can't be read. */
const shut = new Set<string>()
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

/** The desktop is there: an agent can be asked from the editor. */
const desktop = vi.hoisted(() => ({
  engine: false,
  available: false,
  on: () => () => {},
  send: () => {},
}))
/** What git says of a folder; of one that is not in here, that it is no repository. */
const git = new Map<string, object>()
/** A disk that takes its time, and how often it was asked for a folder. */
const slow = { ms: 0, asked: 0 }
vi.mock('../host', () => ({
  host: desktop,
  // The code editors on this computer: none.
  request: async () => ({ editors: [] }),
  listFolder: async (dir: string) => {
    slow.asked++
    if (slow.ms) await new Promise((done) => setTimeout(done, slow.ms))
    return {
      ...(shut.has(dir) ? { error: 'EACCES' } : {}),
      entries: [
        ...new Map(
          [...disk.keys()]
            .filter((path) => path.startsWith(`${dir}/`))
            .map((path) => path.slice(dir.length + 1).split('/'))
            .map(([name, ...more]) => [
              name!,
              { name: name!, dir: more.length > 0, ignored: false },
            ]),
        ).values(),
      ],
    }
  },
  listAllFiles: async (dir: string) => ({
    files: [...disk.keys()]
      .filter((path) => path.startsWith(`${dir}/`))
      .map((path) => path.slice(dir.length + 1)),
    truncated: false,
  }),
  readChanges: async (root: string) => ({
    repo: false,
    root,
    branch: null,
    files: [],
    ...git.get(root),
  }),
  readFile: async (path: string) => {
    const now = disk.get(path)
    return now ? { path, size: now.text?.length ?? 0, ...now } : { path, kind: 'missing', size: 0 }
  },
  createEntry: async (path: string) => {
    if (disk.has(path)) return { ok: false, error: 'exists' }
    if (!path.endsWith('fresh.md')) return { ok: false, error: 'name' }
    put(path, '')
    return { ok: true }
  },
  trashEntry: async (path: string) => disk.delete(path),
  writeFile: async (...asked: Written) => {
    written.push(asked)
    return answers.write ? answers.write(...asked) : writeNow(...asked)
  },
}))
/** `items`: what the chat asked from the editor holds. */
const chat = { cwd: A, state: 'idle', items: [] as { kind: string; state: string }[] }
const chatListeners = new Set<() => void>()
vi.mock('../chat/store', async () => {
  const { useSyncExternalStore } = await import('react')
  const listen = (listener: () => void) => {
    chatListeners.add(listener)
    return () => chatListeners.delete(listener)
  }
  const useCwd = () => useSyncExternalStore(listen, () => chat.cwd)
  const useWork = () => useSyncExternalStore(listen, () => chat.state)
  return {
    useCurrentChat: () => 'c1',
    useSummary: (id: string | null) => {
      const cwd = useCwd()
      const state = useWork()
      return id ? { id, cwd, title: 'A chat', state } : null
    },
    chatNow: () => ({ data: { items: [] } }),
    useChat: () => ({ items: useSyncExternalStore(listen, () => chat.items) }),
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
  return <FilesPane active place="t1 files" />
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
  await tell()
}
const tell = async () => {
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
  git.clear()
  chat.cwd = A
  chat.state = 'idle'
  chat.items = []
  desktop.available = false
  place = document.createElement('div')
  document.body.append(place)
  root = createRoot(place)
})
afterEach(async () => {
  await act(async () => root.unmount())
  place.remove()
})

it('finds in a file too long to edit, with what says so in sight', async () => {
  put(`${A}/big.ts`, 'const needle = 1\n'.repeat(50), { truncated: true })
  await draw()
  await openFile(`${A}/big.ts`)
  const text = place.querySelector<HTMLElement>('.cm-content')!
  // Pressed, it takes the focus as any text here does, and with it Ctrl F.
  text.focus()
  expect(document.activeElement).toBe(text)
  const key = { key: 'f', keyCode: 70, ctrlKey: true, bubbles: true, cancelable: true }
  await act(async () => text.dispatchEvent(new KeyboardEvent('keydown', key)))
  expect(place.querySelector('.yl-edfind')).not.toBeNull()
  // Nothing in it can be replaced, so that is not offered.
  expect(place.querySelector('.yl-edfind')!.textContent).not.toContain('Replace')
  // The text scrolls in the room it has: its foot and that note do not lie under its last line.
  expect(place.querySelector('.yl-view__body')!.hasAttribute('data-editor')).toBe(true)
  expect(place.querySelector('.yl-view__note')!.textContent).toContain('Too long to edit here')
  expect(editor().state.readOnly).toBe(true)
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
    expect(question()).toContain('Some letters don’t fit')
    expect(edited()).toBe(true)
    await press(button('Save as UTF-8'))
    expect(disk.get(`${A}/old.ini`)).toMatchObject({ text: 'Grüße Łódź' })
    expect(disk.get(`${A}/old.ini`)?.encoding).toBeUndefined()
    expect(place.querySelector('.yl-status')?.textContent).not.toContain('Windows-1252')
    expect(edited()).toBe(false)
  })
})

describe('a file without text', () => {
  const shell = globalThis as { harness?: unknown }
  afterEach(() => void delete shell.harness)

  it('opens where it can be looked at: a PDF in the Browser, or else in its own app', async () => {
    disk.set(`${A}/plan.pdf`, { kind: 'binary' })
    shell.harness = { pageForProjectFile: async () => undefined }
    await draw()
    await press(row(`${A}/plan.pdf`))
    const offered = () => place.querySelector('.yl-empty .yl-button')?.textContent
    expect(offered()).toBe('Open in Browser')
    delete shell.harness
    await restart()
    await press(row(`${A}/plan.pdf`))
    expect(offered()).toBe('Open with default app')
  })
})

it('says that the folder can’t be read, and tries again', async () => {
  put(`${A}/old.ini`, 'x')
  shut.add(A)
  await draw()
  expect(place.querySelector('.yl-empty__title')?.textContent).toBe('Can’t read this folder')
  shut.delete(A)
  await press(button('Try again'))
  expect(row(`${A}/old.ini`)).not.toBeNull()
})

it('says where a deleted file is', async () => {
  put(`${A}/old.ini`, 'x')
  await draw()
  await act(async () =>
    row(`${A}/old.ini`)!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }),
    ),
  )
  await settle()
  expect(row(`${A}/old.ini`)).toBeNull()
  expect(place.querySelector('.yl-files__notice')?.textContent).toMatch(/^“old\.ini” is in the /)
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
    // React overlooks a value set through the field it watches.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, name)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  )
  await settle()
  expect(place.textContent).toContain(reason)
})

it('a new file named as another chat is clicked is made in its own folder and not opened there', async () => {
  const other = 'E:/work/b'
  put(`${A}/one.md`, 'one')
  put(`${other}/else.md`, 'else')
  await draw()
  await press(button('New file'))
  const field = place.querySelector<HTMLInputElement>('.yl-tree input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      field,
      'fresh.md',
    )
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  // The click on the other chat takes the field's focus, then its folder comes up.
  act(() => field.blur())
  await turnTo(other)
  await settle(700)
  expect(disk.has(`${A}/fresh.md`)).toBe(true)
  expect(row(`${other}/else.md`)).not.toBeNull()
  expect(place.querySelector('.cm-editor')).toBeNull()
  expect(place.textContent).not.toContain('fresh.md')
})

describe('the field a new file or folder is named in', () => {
  const field = () => place.querySelector<HTMLInputElement>('.yl-tree input')
  const write = (name: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), name)
      field()!.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const key = async (name: string) => {
    await act(async () =>
      field()!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true })),
    )
    await settle()
  }

  it('turns from a file’s into a folder’s with what was typed, and stays', async () => {
    put(`${A}/one.md`, 'one')
    await draw()
    await press(button('New file'))
    const was = field()
    await write('drafts')
    await press(button('New folder'))
    expect(field()).toBe(was)
    expect(field()!.value).toBe('drafts')
    expect(field()!.getAttribute('aria-label')).toBe('New folder name')
    // Longer than a field that was let go takes to close.
    await settle(300)
    expect(field()).toBe(was)
  })

  it('is there again when it is asked for while it closes', async () => {
    put(`${A}/one.md`, 'one')
    await draw()
    await press(button('New file'))
    await key('Escape')
    await press(button('New folder'))
    await settle(300)
    expect(field()?.getAttribute('aria-label')).toBe('New folder name')
  })

  it('makes nothing any more once Escape was pressed', async () => {
    put(`${A}/one.md`, 'one')
    await draw()
    await press(button('New file'))
    await write('fresh.md')
    await key('Escape')
    act(() => field()?.blur())
    await settle(300)
    expect(field()).toBeNull()
    expect(disk.has(`${A}/fresh.md`)).toBe(false)
  })

  it('takes the place of “No files yet”, which is back after Escape', async () => {
    await draw()
    await press(button('New file'))
    expect(field()).not.toBeNull()
    expect(place.querySelector('.yl-empty')).toBeNull()
    await key('Escape')
    await settle(300)
    expect(place.querySelector('.yl-empty__title')?.textContent).toBe('No files yet')
  })

  it('says that a name is taken, until another one is typed', async () => {
    put(`${A}/fresh.md`, 'x')
    await draw()
    await press(button('New file'))
    await write('fresh.md')
    await key('Enter')
    expect(field()!.getAttribute('aria-invalid')).toBe('true')
    expect(place.querySelector('.yl-tree__error')?.textContent).toBe('“fresh.md” is already here.')
    await write('fresher.md')
    expect(field()!.getAttribute('aria-invalid')).toBe('false')
  })

  it('shows the file made in a folder that was there, open or shut', async () => {
    put(`${A}/docs/one.md`, 'one')
    await draw()
    // Read once, then shut.
    await press(row(`${A}/docs`))
    await press(row(`${A}/docs`))
    await press(button('New file'))
    await write('docs/fresh.md')
    await key('Enter')
    await settle(50)
    // Pressing the folder chose it, so the name was for a file inside it.
    expect(disk.has(`${A}/docs/docs/fresh.md`)).toBe(true)
    expect(row(`${A}/docs/docs/fresh.md`)).not.toBeNull()
  })

  it('brings the tree back from a filter', async () => {
    put(`${A}/one.md`, 'one')
    await draw()
    const filter = place.querySelector<HTMLInputElement>('.yl-filter__bar input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filter, 'zz')
      filter.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(place.querySelector('.yl-tree')).toBeNull()
    await press(button('New file'))
    expect(field()).not.toBeNull()
    expect(filter.value).toBe('')
  })

  it('lets a found file keep its name where its folder is long', async () => {
    const deep = `${A}/packages/application-shell/src/features/authentication`
    put(`${deep}/confirmation-dialog.tsx`, 'one')
    put(`${A}/confirm.md`, 'two')
    await draw()
    const filter = place.querySelector<HTMLInputElement>('.yl-filter__bar input')!
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(filter, 'confirm')
      filter.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle(300)
    const named = (text: string) =>
      [...place.querySelectorAll('.yl-filter__list .yl-tree__name')].find(
        (one) => one.textContent === text,
      )!
    // The folder gives way first; a file with none beside it has the whole row.
    expect(named('confirmation-dialog.tsx').classList.contains('yl-filter__name')).toBe(true)
    expect(named('confirm.md').classList.contains('yl-filter__name')).toBe(false)
    const css = readFileSync(join(import.meta.dirname, '../styles/panel.css'), 'utf8')
    expect(css.match(/\.yl-filter__name \{([^}]*)\}/)?.[1]).toMatch(/flex:\s*none/)
  })
})

describe('back in a folder', () => {
  const B = 'E:/work/b'
  beforeEach(() => {
    put(`${A}/src/lib/one.ts`, 'one')
    put(`${A}/readme.md`, 'read me')
    put(`${B}/two.ts`, 'two')
  })

  it('has its folders open as they were left, and what came there since', async () => {
    await draw()
    await press(row(`${A}/src`))
    await press(row(`${A}/src/lib`))
    await turnTo(B)
    expect(row(`${B}/two.ts`)).not.toBeNull()
    expect(row(`${A}/src`)).toBeNull()
    put(`${A}/src/lib/new.ts`, 'new')
    await turnTo(A)
    await settle()
    expect(row(`${A}/src/lib`)!.getAttribute('aria-expanded')).toBe('true')
    expect(row(`${A}/src/lib/one.ts`)).not.toBeNull()
    expect(row(`${A}/src/lib/new.ts`)).not.toBeNull()
  })

  it('says how much changed there, and not in the folder before where git gives no answer', async () => {
    const changed = () => place.querySelector('.yl-filter__changed')?.textContent
    const one = { file: 'readme.md', status: 'modified', added: 1, removed: 0 }
    git.set(A, { repo: true, files: [one] })
    git.set(B, { git: 'failed' })
    await draw()
    expect(changed()).toBe('Changed1')
    await turnTo(B)
    expect(changed()).toBeUndefined()
    // Back, and git gives none here either now: what it said last stands.
    git.set(A, { git: 'failed' })
    await turnTo(A)
    expect(changed()).toBe('Changed1')
  })

  it('has the file open that was read there, or the tree where that is gone', async () => {
    await draw()
    await openFile(`${A}/readme.md`)
    await turnTo(B)
    expect(place.querySelector('.yl-fs[data-viewing]')).toBeNull()
    await turnTo(A)
    await editorUp()
    expect(words()).toBe('read me')
    await turnTo(B)
    disk.delete(`${A}/readme.md`)
    await turnTo(A)
    await settle()
    expect(place.querySelector('.yl-fs[data-viewing]')).toBeNull()
    expect(row(`${A}/src`)).not.toBeNull()
  })
})

it('shows what the agent makes while its turn is still at work', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))
  try {
    put(`${A}/plan.md`, 'plan')
    chat.state = 'running'
    await act(async () => root.render(<Panel />))
    await pass(0)
    expect(row(`${A}/plan.md`)).not.toBeNull()
    put(`${A}/made.ts`, 'made')
    await pass(4500)
    expect(row(`${A}/made.ts`)).not.toBeNull()
    // Nobody at work: nothing is asked of the disk again and again.
    chat.state = 'idle'
    await act(async () => chatListeners.forEach((listener) => listener()))
    await pass(0)
    put(`${A}/later.ts`, 'later')
    await pass(20_000)
    expect(row(`${A}/later.ts`)).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it('waits longer between two looks where the open folders are slow to read', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))
  try {
    put(`${A}/plan.md`, 'plan')
    chat.state = 'running'
    slow.ms = 6000
    slow.asked = 0
    await act(async () => root.render(<Panel />))
    await pass(20_000)
    // The next look comes four times as long after the first as that one took.
    expect(slow.asked).toBe(1)
    await pass(11_000)
    expect(slow.asked).toBe(2)
  } finally {
    slow.ms = 0
    vi.useRealTimers()
  }
})

it('shows what was made elsewhere once the window is back', async () => {
  await draw()
  expect(place.querySelector('.yl-empty')).not.toBeNull()
  put(`${A}/agent.md`, 'made')
  await act(async () => window.dispatchEvent(new Event('focus')))
  await settle()
  expect(row(`${A}/agent.md`)).not.toBeNull()
  expect(place.querySelector('.yl-empty')).toBeNull()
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

  it('says why it could not be written', async () => {
    await draw()
    await openFile(file)
    await type('two')
    answers.write = async () => ({ ok: false, error: 'ENOSPC: no space left on device, write' })
    await press(button('Save'))
    expect(place.querySelector('.yl-view__failed')?.textContent).toBe(
      'Couldn’t save: the disk is full',
    )
    answers.write = async () => ({ ok: false, error: 'something else' })
    await press(button('Save'))
    expect(place.querySelector('.yl-view__failed')?.textContent).toBe('Couldn’t save')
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

  it('is not asked about any more after Escape, and its tab does not close later', async () => {
    await draw()
    await openFile(file)
    await type('two')
    let closed = 0
    await act(async () => expect(askToClose('t1 files', () => closed++)).toBe(true))
    await settle()
    expect(question()).toContain('Save changes?')
    const escape = async (target: Element) => {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      await act(async () => target.dispatchEvent(event))
      return event.defaultPrevented
    }
    // One meant for something outside the panel is left to that.
    const outside = document.createElement('input')
    document.body.append(outside)
    outside.focus()
    expect(await escape(outside)).toBe(false)
    outside.remove()
    expect(question()).toContain('Save changes?')
    editor().focus()
    expect(await escape(editor().contentDOM)).toBe(true)
    expect(question()).toBe('')
    expect(words()).toBe('one\ntwo')
    expect(edited()).toBe(true)
    await press(button('Save'))
    expect(disk.get(file)?.text).toBe('one\r\ntwo')
    expect(closed).toBe(0)
    expect(place.querySelector('.cm-editor')).not.toBeNull()
  })

  it('is not asked about any more once the typing goes on', async () => {
    await draw()
    await openFile(file)
    await type('two')
    let closed = 0
    await act(async () => expect(askToClose('t1 files', () => closed++)).toBe(true))
    await settle()
    await type(' three')
    expect(question()).toBe('')
    expect(edited()).toBe(true)
    // Asked again, and answered: it closes.
    await act(async () => expect(askToClose('t1 files', () => closed++)).toBe(true))
    await settle()
    await press(button('Discard'))
    expect(closed).toBe(1)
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

const MAC = /Mac/.test(navigator.platform)
const saveKey = () =>
  act(
    async () =>
      void editor().contentDOM.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 's',
          code: 'KeyS',
          bubbles: true,
          cancelable: true,
          ...(MAC ? { metaKey: true } : { ctrlKey: true }),
        }),
      ),
  )

it('saves one time after the other, never against itself', async () => {
  const file = `${A}/notes.md`
  put(file, 'one')
  const release: (() => void)[] = []
  answers.write = (...asked) =>
    new Promise((resolve) => release.push(() => resolve(writeNow(...asked))))
  await draw()
  await openFile(file)
  await type(' two')
  await saveKey()
  await saveKey()
  await type(' three')
  await saveKey()
  expect(written).toHaveLength(1)
  await act(async () => release.shift()!())
  await settle()
  expect(written).toHaveLength(2)
  await act(async () => release.shift()!())
  await settle()
  expect(question()).toBe('')
  expect(disk.get(file)?.text).toBe('one two three')
  expect(edited()).toBe(false)
  // Nothing was typed since: a second press has nothing to write after the first.
  await type('!')
  await saveKey()
  await saveKey()
  await act(async () => release.shift()!())
  await settle()
  expect(written).toHaveLength(3)
})

describe('an open file that is written elsewhere', () => {
  const file = `${A}/notes.md`
  beforeEach(() => put(file, 'one'))

  it('shows it as it is now, without the window losing the focus', async () => {
    await draw()
    await openFile(file)
    put(file, 'one\nand the agent’s line')
    await settle(2500)
    expect(words()).toBe('one\nand the agent’s line')
    expect(edited()).toBe(false)
    put(file, 'again')
    await press(button('Refresh'))
    expect(words()).toBe('again')
  })

  it('asks when something is typed in it, and replaces nothing', async () => {
    await draw()
    await openFile(file)
    await type(' mine')
    put(file, 'theirs')
    await press(button('Refresh'))
    expect(question()).toContain('Changed on disk')
    expect(words()).toBe('one mine')
  })

  it.each<[string, Partial<OnDisk>, string]>([
    ['past the limit', { truncated: true }, 'Too long to edit here'],
    ['into no text', { kind: 'binary' }, 'This file can’t be shown here'],
  ])('is no longer edited once it grew %s', async (_how, more, says) => {
    await draw()
    await openFile(file)
    await type(' mine')
    put(file, 'the first part', more)
    await press(button('Save'))
    expect(question()).toContain('Changed on disk')
    await press(button('Reload'))
    await vi.waitFor(async () => {
      await settle()
      expect(place.textContent).toContain(says)
    })
    expect(question()).toBe('')
    expect(edited()).toBe(false)
    expect(button('Save')).toBeUndefined()
    if (more.truncated) {
      await editorUp()
      expect(words()).toBe('the first part')
      expect(editor().state.readOnly).toBe(true)
    }
    // Nothing typed is left to come back over it, and nothing was written.
    await settle(700)
    expect(fileDraft(file)).toBeNull()
    expect(disk.get(file)).toMatchObject({ text: 'the first part', ...more })
  })
})

describe('a change an agent was asked for in the editor', () => {
  const file = `${A}/notes.md`
  beforeEach(() => {
    desktop.available = true
    put(file, 'one\ntwo')
  })
  const askFor = async () => {
    await draw()
    await openFile(file)
    await press(button('Ask an agent to edit'))
    const field = place.querySelector<HTMLTextAreaElement>('.yl-ask textarea')!
    await act(async () => {
      const proto = Object.getPrototypeOf(field) as object
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, 'Shout')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await settle()
  }
  /** The agent wrote the file, and its turn ends. */
  const answered = async (text: string) => {
    put(file, text)
    chat.items = [{ kind: 'turn', state: 'done' }]
    await tell()
    await settle()
  }
  const card = () => place.querySelector('.yl-ask')?.textContent ?? ''

  it('never replaces what was typed meanwhile', async () => {
    await askFor()
    await type(' mine')
    await answered('ONE\ntwo')
    expect(words()).toBe('one\ntwo mine')
    expect(edited()).toBe(true)
    expect(question()).toContain('Changed on disk')
    await press(button('Undo'))
    expect(card()).toContain('The file was changed since')
    expect(disk.get(file)?.text).toBe('ONE\ntwo')
  })

  it('is put back by Undo while the file is as the agent left it', async () => {
    await askFor()
    await answered('ONE\ntwo')
    expect(words()).toBe('ONE\ntwo')
    await press(button('Undo'))
    expect(card()).toContain('Put back as it was.')
    expect(words()).toBe('one\ntwo')
    expect(disk.get(file)?.text).toBe('one\ntwo')
  })

  it('stays when the file was edited and saved, or written elsewhere, after it', async () => {
    await askFor()
    await answered('ONE\ntwo')
    put(file, 'ONE\ntwo\nelsewhere')
    await press(button('Undo'))
    expect(card()).toContain('The file was changed since')
    expect(disk.get(file)?.text).toBe('ONE\ntwo\nelsewhere')
    await press(button('Refresh'))
    await type('\nmine')
    await press(button('Save'))
    await press(button('Undo'))
    expect(disk.get(file)?.text).toBe('ONE\ntwo\nelsewhere\nmine')
  })
})
