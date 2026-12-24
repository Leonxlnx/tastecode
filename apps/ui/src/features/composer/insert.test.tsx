// @vitest-environment happy-dom
import type { Agent, ChatInfo, ChatItem, ChatSummary, ClientMessage } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const state = vi.hoisted(() => ({
  heard: new Set<(message: unknown) => void>(),
  lastPrompt: '',
}))

vi.mock('../../host', async (original) => ({
  ...(await original<typeof import('../../host')>()),
  host: {
    available: true,
    engine: true,
    demo: false,
    send: () => {},
    on: (listener: (message: unknown) => void) => {
      state.heard.add(listener)
      return () => state.heard.delete(listener)
    },
  },
  request: async (make: (id: string) => ClientMessage) => {
    const message = make('ask-1')
    if (message.type === 'chat.unqueue') return { type: 'chat.unqueued', id: 'ask-1', ok: true }
    return { type: 'parallel.state', id: 'ask-1', enabled: false }
  },
}))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Tip', () => ({ Tip: () => null }))
vi.mock('../../chat/store', async (original) => ({
  ...(await original<typeof import('../../chat/store')>()),
  lastSaid: () => state.lastPrompt,
}))

const { Composer } = await import('../../Composer')
const { refill, addWords } = await import('../../chat/refill')
const { editQueued } = await import('../../chat/Queued')
const { insertInField, isInserting } = await import('./insert')

const agent = {
  id: 'claude',
  name: 'Claude Code',
  logo: 'anthropic',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [{ id: 'opus', name: 'Opus', default: true, efforts: ['low', 'high'] }],
  modes: ['ask', 'auto', 'full'],
} as Agent
const summary: ChatSummary = {
  id: 'chat-s071',
  title: 'Long paste',
  cwd: '',
  agent: 'claude',
  created: 1,
  updated: 1,
  state: 'idle',
  unread: false,
}
const info = {
  setup: { agent: 'claude', model: 'opus', effort: 'high', mode: 'ask' },
  tasks: [],
  files: [],
  turns: 1,
  worked: 0,
  tokens: { in: 0, out: 0, cached: 0 },
  cost: 0,
} as ChatInfo

const makeLines = (count: number) =>
  Array.from(
    { length: count },
    (_, i) => `line ${i + 1}: const x = a < b && c > d;  indented`,
  ).join('\n')

let root: Root
let host: HTMLElement
const realExec = document.execCommand

type ExecCall = { command: string; value?: string }

/**
 * Installs an `execCommand` stub that mimics Chromium:
 * - `insertText` splits on newlines and dispatches one `input` event per line & newline.
 * - `insertHTML` (when `allowHtml` is true) inserts parsed plain text in ONE step + ONE event.
 */
function installChromiumLikeExec(allowHtml: boolean) {
  const calls: ExecCall[] = []
  let rawInputEvents = 0
  let syncedInputEvents = 0

  document.execCommand = ((command: string, _ui: boolean, value?: string) => {
    calls.push({ command, value })
    const selection = getSelection()
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null
    const field = document.activeElement as HTMLElement | null
    if (!range || !field) return false

    if (command === 'insertHTML') {
      if (!allowHtml) return false
      range.deleteContents()
      const holder = document.createElement('div')
      holder.innerHTML = value ?? ''
      const frag = document.createDocumentFragment()
      while (holder.firstChild) frag.append(holder.firstChild)
      const last = frag.lastChild
      range.insertNode(frag)
      if (last) {
        range.setStartAfter(last)
        range.collapse(true)
      }
      rawInputEvents += 1
      field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertHTML' }))
      return true
    }

    if (command === 'insertText') {
      range.deleteContents()
      const pieces = (value ?? '').split('\n')
      for (let i = 0; i < pieces.length; i++) {
        if (i > 0) {
          const br = document.createTextNode('\n')
          range.insertNode(br)
          range.setStartAfter(br)
          range.collapse(true)
          rawInputEvents += 1
          field.dispatchEvent(
            new InputEvent('input', { bubbles: true, inputType: 'insertLineBreak' }),
          )
        }
        const chunk = document.createTextNode(pieces[i]!)
        range.insertNode(chunk)
        range.setStartAfter(chunk)
        range.collapse(true)
        rawInputEvents += 1
        field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
      }
      return true
    }

    return false
  }) as typeof document.execCommand

  const trackField = (field: HTMLElement) => {
    field.addEventListener('input', () => {
      if (!isInserting(field)) syncedInputEvents += 1
    })
  }

  return {
    calls,
    trackField,
    get rawInputEvents() {
      return rawInputEvents
    },
    get syncedInputEvents() {
      return syncedInputEvents
    },
  }
}

beforeEach(() => {
  state.lastPrompt = ''
  HTMLElement.prototype.checkVisibility = function () {
    return !this.closest('[inert]')
  }
  host = document.createElement('div')
  host.className = 'yl-thread'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  document.execCommand = realExec
  delete (HTMLElement.prototype as Partial<HTMLElement>).checkVisibility
})

async function drawComposer() {
  await act(async () => root.render(<Composer chat={summary} info={info} />))
  await act(async () => {
    for (const listener of state.heard)
      listener({ type: 'agents.state', complete: true, agents: [agent] })
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  const field = host.querySelector<HTMLElement>('.yl-chat__field')!
  // Match desktop.css `.yl-chat__field { white-space: pre-wrap }`.
  field.style.whiteSpace = 'pre-wrap'
  return field
}

describe('S071 batched programmatic text insertion', () => {
  it('Arrow Up recalls a 1,000-line prompt in one insertHTML step with one sync and escapes HTML', async () => {
    const longText = makeLines(1000)
    state.lastPrompt = longText
    const spy = installChromiumLikeExec(true)
    const field = await drawComposer()
    spy.trackField(field)

    field.focus()
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }),
      )
    })

    expect(field.textContent).toBe(longText)
    // No HTML tags from `< b && c >` were parsed as elements.
    expect(field.children).toHaveLength(0)
    // Used single undoable insertHTML instead of line-by-line insertText.
    expect(spy.calls.map((c) => c.command)).toEqual(['insertHTML'])
    // Composer synced exactly once.
    expect(spy.syncedInputEvents).toBe(1)

    // Escape still takes the recalled prompt back out cleanly.
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    })
    expect(field.textContent).toBe('')
  })

  it('Arrow Up falls back to a single Text node (never line-by-line insertText) when insertHTML is unavailable for 1,000 lines', async () => {
    const longText = makeLines(1000)
    state.lastPrompt = longText
    const spy = installChromiumLikeExec(false)
    const field = await drawComposer()
    spy.trackField(field)

    field.focus()
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }),
      )
    })

    expect(field.textContent).toBe(longText)
    // Must not call line-by-line insertText for 1,000 lines.
    expect(spy.calls.filter((c) => c.command === 'insertText')).toHaveLength(0)
    expect(spy.syncedInputEvents).toBe(1)
  })

  it('suppresses intermediate input events even when short multiline text falls back to insertText', async () => {
    const shortMulti = makeLines(8)
    const spy = installChromiumLikeExec(false)
    const field = await drawComposer()
    spy.trackField(field)

    act(() => {
      insertInField(field, shortMulti, 'replace')
    })

    expect(field.textContent).toBe(shortMulti)
    // Chromium's insertText emitted 15 raw events, but Composer only saw 1 final input event.
    expect(spy.rawInputEvents).toBe(15)
    expect(spy.syncedInputEvents).toBe(1)
  })

  it('batches Edit as new message (refill and addWords) for 1,000 lines', async () => {
    const longText = makeLines(1000)
    const spy = installChromiumLikeExec(true)
    const field = await drawComposer()
    spy.trackField(field)

    const anchor = document.createElement('button')
    host.append(anchor)

    act(() => {
      expect(refill(anchor, longText)).toBe(true)
    })
    expect(field.textContent).toBe(longText)
    expect(spy.calls.map((c) => c.command)).toEqual(['insertHTML'])
    expect(spy.syncedInputEvents).toBe(1)

    act(() => {
      addWords(field, 'follow-up\nsecond line')
    })
    expect(field.textContent).toBe(`${longText}\n\nfollow-up\nsecond line`)
    expect(spy.syncedInputEvents).toBe(2)
  })

  it('batches Edit on a waiting message (Queued editQueued) for 1,000 lines before existing text', async () => {
    const longText = makeLines(1000)
    const spy = installChromiumLikeExec(true)
    const field = await drawComposer()
    spy.trackField(field)
    field.textContent = 'existing draft'

    const item: Extract<ChatItem, { kind: 'user' }> = {
      id: 'q-long',
      kind: 'user',
      at: 1,
      parts: [{ text: longText }],
      queued: true,
    }

    await act(async () => {
      expect(await editQueued('chat-s071', item, field)).toBe(true)
    })

    expect(field.textContent).toBe(`${longText}\n\nexisting draft`)
    expect(spy.calls.map((c) => c.command)).toEqual(['insertHTML'])
    expect(spy.syncedInputEvents).toBe(1)
  })
})
