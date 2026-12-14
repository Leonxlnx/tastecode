// @vitest-environment happy-dom
import { act, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { partsOf, type Part } from '../../message'
import { keepDraft, keptDraft, takeClassicDrafts, useKeptDraft } from './kept'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => localStorage.clear())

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

describe('the classic client’s drafts', () => {
  const classic = {
    'thread-a': { text: 'unsent in 0.5.1', attachments: [], resources: [] },
    'new-chat': { text: 'a new chat in 0.5.1', attachments: [], resources: [] },
    'pending:x': { text: 'being started', attachments: [], resources: [] },
    'thread-b': { text: '   ', attachments: ['C:\\a.png'], resources: [] },
    'thread-c': { text: 'older', attachments: [], resources: [] },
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
    // The classic key is left as it was, for a rollback to 0.5.1.
    expect(localStorage.getItem('harness.composerDrafts.v1')).toBe(saved)
    // Once: a classic draft sent here (forgotten) doesn't come back.
    keepDraft('thread-a', '')
    takeClassicDrafts()
    expect(keptDraft('thread-a')).toBe('')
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

  function Box({ chat }: { chat: string | null }) {
    const field = useRef<HTMLDivElement>(null)
    const [parts, setParts] = useState<Part[]>([])
    set = setParts
    useKeptDraft(field, chat, parts, setParts)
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
    const [parts, setParts] = useState<Part[]>([])
    const fill = (node: HTMLDivElement | null) => {
      field.current = node
      box = node
      if (node && node.textContent === '') node.textContent = text
    }
    useKeptDraft(field, chat, parts, setParts)
    return <div ref={fill} contentEditable />
  }
})
