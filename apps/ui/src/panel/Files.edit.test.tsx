// @vitest-environment happy-dom
import { EditorView } from '@codemirror/view'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Done, FileView } from '../host'

const A = 'E:/work/a'

type OnDisk = Pick<FileView, 'kind' | 'text' | 'encoding' | 'mtime'>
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
await import('./CodeEditor')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let place: HTMLDivElement
const settle = (ms = 0) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)))
const draw = async () => {
  await act(async () => root.render(<FilesPane active />))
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
const openFile = async (path: string) => {
  await press(row(path))
  await vi.waitFor(async () => {
    await settle()
    if (!place.querySelector('.cm-editor')) throw new Error('no editor yet')
  })
}
const editor = () => EditorView.findFromDOM(place.querySelector<HTMLElement>('.cm-editor')!)!
const type = (insert: string, from = editor().state.doc.length) =>
  act(async () => editor().dispatch({ changes: { from, insert } }))
const edited = () => !!place.querySelector('.yl-view__dot[data-shown]')
const question = () => place.querySelector('.yl-view__question')?.textContent ?? ''

beforeEach(() => {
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
