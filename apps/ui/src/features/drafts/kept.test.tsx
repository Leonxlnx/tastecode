// @vitest-environment happy-dom
import { act, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attachmentOf, chipFor, partsOf, type Attachment, type Part } from '../../message'
import { keepPath, pathOf } from '../answers/paths'
import {
  draftGoes,
  holdsDraft,
  keepDraft,
  keptDraft,
  settleDraft,
  settleDrafts,
  takeClassicDrafts,
  useKeptDraft,
} from './kept'
import type { Shelf } from './shelf'

/** What is on the shelf, which outlives a box as the disk does a window. */
const onShelf = vi.hoisted(() => new Map<string, unknown>())
vi.mock('./shelf', () => ({
  shelf: (): Shelf<unknown> => ({
    get: async (key) => onShelf.get(key),
    put: async (key, value) => !!onShelf.set(key, value),
    drop: async (key) => void onShelf.delete(key),
    keys: async () => [...onShelf.keys()],
  }),
}))

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  localStorage.clear()
  onShelf.clear()
})

describe('a chat box’s kept draft', () => {
  it('is kept per chat, New chat’s apart, and forgotten once empty', () => {
    keepDraft('c1', 'half a thought')
    keepDraft(null, 'a new chat')
    expect(keptDraft('c1')).toBe('half a thought')
    expect(keptDraft(null)).toBe('a new chat')
    expect(keptDraft('c2')).toBe('')
    keepDraft('c1', '')
    expect(keptDraft('c1')).toBe('')
    expect(Object.keys(JSON.parse(localStorage.getItem('yolren.drafts')!))).toEqual([''])
  })

  it('keeps the newest hundred chats’ drafts', () => {
    for (let i = 0; i < 105; i++) keepDraft(`c${i}`, `draft ${i}`)
    const kept = JSON.parse(localStorage.getItem('yolren.drafts')!) as Record<string, unknown>
    expect(Object.keys(kept)).toHaveLength(100)
    expect(keptDraft('c104')).toBe('draft 104')
  })

  it('reads storage it can’t parse as no drafts', () => {
    localStorage.setItem('yolren.drafts', '{not json')
    expect(keptDraft('c1')).toBe('')
    keepDraft('c1', 'again')
    expect(keptDraft('c1')).toBe('again')
  })
})

describe('the draft of a chat that is being deleted', () => {
  const stored = () => localStorage.getItem('yolren.drafts') ?? ''

  it('stays until the server has said that the chat is gone', () => {
    keepDraft('gone-1', 'half a thought')
    draftGoes('gone-1')
    expect(keptDraft('gone-1')).toBe('half a thought')
    settleDraft('gone-1', true)
    expect(keptDraft('gone-1')).toBe('')
    // A box of its that goes only now keeps nothing.
    keepDraft('gone-1', 'half a thought')
    expect(keptDraft('gone-1')).toBe('')
  })

  it('stays, unmarked, when the server keeps the chat', () => {
    keepDraft('kept-1', 'half a thought')
    draftGoes('kept-1')
    expect(stored()).toContain('going')
    settleDraft('kept-1', false)
    expect(stored()).not.toContain('going')
    settleDrafts(new Set())
    expect(keptDraft('kept-1')).toBe('half a thought')
  })

  it('goes at the next start when the app closed first, unless the chat is still there', () => {
    for (const chat of ['left-1', 'left-2', 'other']) keepDraft(chat, chat)
    draftGoes('left-1')
    draftGoes('left-2')
    // Its box goes after that, with a word more in it.
    keepDraft('left-1', 'left-1 more')
    // `other` isn't listed either: its project was only taken out of the sidebar.
    settleDrafts(new Set(['left-2']))
    expect(['left-1', 'left-2', 'other'].map(keptDraft)).toEqual(['', 'left-2', 'other'])
    settleDrafts(new Set())
    expect(keptDraft('left-2')).toBe('left-2')
  })
})

describe('the classic client’s drafts', () => {
  const classic = {
    'thread-a': { text: 'unsent in 0.5.1', attachments: [], resources: [] },
    'new-chat': { text: 'a new chat in 0.5.1', attachments: [], resources: [] },
    'pending:x': { text: 'being started', attachments: [], resources: [] },
    'thread-b': { text: '   ', attachments: ['C:\\a.png'], resources: [] },
    'thread-c': { text: 'older', attachments: [], resources: [] },
    'thread-d': { text: '', attachments: [], resources: [{ kind: 'skill', token: '$docs' }] },
    'thread-e': { text: '\u2003\u2060\u2061docs\u2060 go', attachments: [], resources: [] },
  }

  it('are taken over once, read only, never over a draft made here', () => {
    const saved = JSON.stringify(classic)
    localStorage.setItem('harness.composerDrafts.v1', saved)
    keepDraft('thread-c', 'newer, typed here')
    expect(keptDraft('thread-a')).toBe('unsent in 0.5.1')
    expect(keptDraft(null)).toBe('a new chat in 0.5.1')
    expect(keptDraft('pending:x')).toBe('')
    expect(keptDraft('thread-b')).toBe('')
    expect(keptDraft('thread-c')).toBe('newer, typed here')
    // What was only picked, beside the words or in them, comes with its sign.
    expect(keptDraft('thread-d')).toBe('$docs ')
    expect(keptDraft('thread-e')).toBe('$docs go')
    // The classic key is left as it was, for a rollback to 0.5.1.
    expect(localStorage.getItem('harness.composerDrafts.v1')).toBe(saved)
    // Once: a classic draft sent here (forgotten) doesn't come back.
    keepDraft('thread-a', '')
    takeClassicDrafts()
    expect(keptDraft('thread-a')).toBe('')
  })

  it('that 0.6.0 took over as they were get their signs when they are read', () => {
    const text = '\u2003\u2060\u2061docs\u2060 go'
    localStorage.setItem('yolren.drafts.classic', '1')
    localStorage.setItem('yolren.drafts', JSON.stringify({ 'thread-f': { text, at: 0 } }))
    expect(keptDraft('thread-f')).toBe('$docs go')
  })

  it('that can’t be read are left alone', () => {
    localStorage.setItem('harness.composerDrafts.v1', '[1,2]')
    expect(keptDraft(null)).toBe('')
    expect(localStorage.getItem('harness.composerDrafts.v1')).toBe('[1,2]')
  })
})

describe('useKeptDraft in a box', () => {
  let root: Root | null = null
  let host: HTMLDivElement
  let box: HTMLDivElement | null = null
  /** The box's parts setter, for typing. */
  let set: ((parts: Part[]) => void) | null = null
  /** The files its chips stand for. */
  let files: Map<number, Attachment>

  function useBox(field: RefObject<HTMLElement | null>, chat: string | null) {
    const [parts, setParts] = useState<Part[]>([])
    const all = useRef(new Map<number, Attachment>())
    set = setParts
    useKeptDraft(field, chat, parts, setParts, all, useRef(new Set<number>()))
    useLayoutEffect(() => {
      files = all.current
    }, [])
  }

  function Box({ chat }: { chat: string | null }) {
    const field = useRef<HTMLDivElement>(null)
    useBox(field, chat)
    return (
      <div
        ref={(node) => {
          field.current = node
          box = node
        }}
        contentEditable
      />
    )
  }

  // A chat's box is drawn anew for each chat (ChatView is keyed by the chat).
  async function show(chat: string | null) {
    await act(async () => root!.render(<Box key={chat ?? 'new'} chat={chat} />))
  }

  async function type(text: string) {
    await act(async () => {
      box!.textContent = text
      set!(partsOf(box!))
    })
  }

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root?.unmount())
    host.remove()
  })

  it('is there again when the chat’s box is drawn again', async () => {
    await show('c1')
    await type('half a thought')
    await show('c2')
    expect(box!.textContent).toBe('')
    await show('c1')
    expect(box!.textContent).toBe('half a thought')
  })

  it('is forgotten when the box is emptied (sent)', async () => {
    await show('c1')
    await type('to send')
    await type('')
    await show('c2')
    await show('c1')
    expect(box!.textContent).toBe('')
    expect(keptDraft('c1')).toBe('')
  })

  // QA round 6, bug 48: "/clear" came back in the old chat's box and went out with the next
  // message, because the command empties the box and turns the tab in the same render.
  it('is forgotten when a command empties the box as its chat goes', async () => {
    await show('c1')
    await type('/clear')
    await act(async () => {
      box!.replaceChildren()
      set!([])
      root!.render(<Box key="new" chat={null} />)
    })
    expect(keptDraft('c1')).toBe('')
    await show('c1')
    expect(box!.textContent).toBe('')
  })

  it('is New chat’s own in New chat’s box', async () => {
    keepDraft('c1', 'not this one')
    await show(null)
    await type('a new chat')
    await show('c1')
    await show(null)
    expect(box!.textContent).toBe('a new chat')
  })

  // A ref callback runs before layout effects, as a fork's message is put in first.
  it('doesn’t replace what the box opened with', async () => {
    keepDraft('c1', 'an old draft')
    await act(async () => {
      root!.render(<Filled chat="c1" text="a fork’s message" />)
    })
    expect(box!.textContent).toBe('a fork’s message')
  })

  function Filled({ chat, text }: { chat: string; text: string }) {
    const field = useRef<HTMLDivElement>(null)
    useBox(field, chat)
    const fill = (node: HTMLDivElement | null) => {
      field.current = node
      box = node
      if (node && node.textContent === '') node.textContent = text
    }
    return <div ref={fill} contentEditable />
  }

  /** Puts words and files in the box, as they stand there. */
  async function put(...held: (string | File)[]) {
    await act(async () => {
      box!.replaceChildren(
        ...held.map((one) => {
          if (typeof one === 'string') return one
          const item = attachmentOf(one)
          files.set(item.id, item)
          return chipFor(item)
        }),
      )
      set!(partsOf(box!))
    })
  }
  const png = (name: string) => new File([name], name, { type: 'image/png' })
  /** The box as it reads, a chip as its file's name in brackets. */
  const reads = () =>
    partsOf(box!)
      .map((part) => ('text' in part ? part.text : `[${files.get(part.attachment)?.name}]`))
      .join('')

  it('has the files a draft had in 0.5.1, also when they were all there was', async () => {
    const kept = {
      'thread-a': { text: 'look at', attachments: ['C:/work/plan.pdf'], resources: [] },
      'thread-b': { text: ' ', attachments: ['C:/work/a.png', 'C:/work/b.txt'], resources: [] },
    }
    localStorage.setItem('harness.composerDrafts.v1', JSON.stringify(kept))
    await show('thread-a')
    expect(reads()).toBe('look at[plan.pdf]')
    await show('thread-b')
    expect(reads()).toBe('[a.png][b.txt]')
    const paths = [...files.values()].map((item) => 'file' in item && pathOf(item.file))
    expect(paths.toSorted()).toEqual(['C:/work/a.png', 'C:/work/b.txt'])
  })

  // Walk through 0.6.9, W069-8: a restart gave the words back and not the picture beside them.
  it('has its files and pictures again, each where it stood', async () => {
    await show('c1')
    await put('like ', png('a.png'), png('b.png'), ' but\n', new File(['x'], 'n.txt'), ' blue')
    await show('c2')
    expect(reads()).toBe('')
    await show('c1')
    expect(reads()).toBe('like [a.png][b.png] but\n[n.txt] blue')
    const texts = [...files.values()].map((item) => ('file' in item ? item.file.text() : ''))
    expect((await Promise.all(texts)).toSorted()).toEqual(['a.png', 'b.png', 'x'])
  })

  it('has a picture again that was all there was', async () => {
    await show('c1')
    await put(png('a.png'))
    expect(holdsDraft('c1')).toBe(true)
    await show('c2')
    await show('c1')
    expect(reads()).toBe('[a.png]')
  })

  it('puts a file in its place also when you type before it is back', async () => {
    await show('c1')
    await put('like ', png('a.png'), ' but blue')
    await show('c2')
    // Not awaited: the shelf hasn't answered yet.
    act(() => root!.render(<Box key="c1" chat="c1" />))
    box!.prepend('just ')
    act(() => set!(partsOf(box!)))
    expect(reads()).toBe('just like  but blue')
    await act(async () => {})
    expect(reads()).toBe('just like [a.png] but blue')
  })

  it('keeps a file of the disk that goes by its path as that path, a picture whole', async () => {
    const film = new File(['a long film'], 'film.mp4', { type: 'video/mp4' })
    const photo = png('photo.png')
    keepPath(film, 'C:/films/film.mp4')
    keepPath(photo, 'C:/photos/photo.png')
    await show('c1')
    await put('cut ', film, ' to ', photo)
    const sizes = [...onShelf.values()].map((one) => (one as { file: File }).file.size)
    expect(sizes).toEqual([0, 'photo.png'.length])
    await show('c2')
    await show('c1')
    expect(reads()).toBe('cut [film.mp4] to [photo.png]')
    const again = [...files.values()].map((item) => [
      item.name,
      item.size,
      'file' in item && pathOf(item.file),
    ])
    expect(again.toSorted()).toEqual([
      ['film.mp4', '11 B', 'C:/films/film.mp4'],
      ['photo.png', '9 B', 'C:/photos/photo.png'],
    ])
  })

  it('lets go of the files of a message that went', async () => {
    await show('c1')
    await put('like ', png('a.png'))
    await show('c2')
    await put('this ', png('b.png'))
    expect(onShelf.size).toBe(2)
    await put()
    expect(onShelf.size).toBe(1)
    await show('c1')
    expect(reads()).toBe('like [a.png]')
  })

  it('keeps its files when words are kept for it while it isn’t drawn', async () => {
    await show('c1')
    await put('like ', png('a.png'))
    await show('c2')
    keepDraft('c1', `${keptDraft('c1')}\n\nand this`)
    await show('c1')
    expect(reads()).toBe('like [a.png]\n\nand this')
  })

  it('gives its words back though a file is no longer there', async () => {
    await show('c1')
    await put('like ', png('a.png'), ' this')
    await show('c2')
    onShelf.clear()
    await show('c1')
    expect(reads()).toBe('like  this')
    expect(localStorage.getItem('yolren.drafts')).not.toContain('files')
  })
})
