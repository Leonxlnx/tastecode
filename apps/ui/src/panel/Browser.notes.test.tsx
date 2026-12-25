// @vitest-environment happy-dom
import { act, type MouseEvent, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatPart } from '@yolren/contracts'
import { BrowserPane } from './Browser'
import { resetNoteNumbers } from '../features/browser/PageNotes'

// Notes on the page, in the desktop app's Browser: the page is a fake <webview> that answers
// the notes' page reads, and the chat box is the drafts module's handToBox.
vi.mock('../host', () => ({
  host: { available: true, engine: true, send: () => undefined, on: () => () => undefined },
  listPorts: async () => [],
}))
const chat = vi.hoisted(() => ({ images: true as boolean, shown: null as string | null }))
vi.mock('../chat/store', () => ({
  useCurrentChat: () => chat.shown,
  useChatTakesImages: () => chat.images,
}))
const box = vi.hoisted(() => ({ handed: [] as { chat: string | null; parts: ChatPart[] }[] }))
vi.mock('../features/answers/drafts', () => ({
  handToBox: (to: string | null, parts: ChatPart[]) => box.handed.push({ chat: to, parts }),
}))
// The menu is a dialog of the app's page, which these tests don't draw.
vi.mock('../ChoiceMenu', () => ({
  ChoiceMenu: ({
    open,
    choices,
    onPick,
  }: {
    open: boolean
    choices: { id: string; label: string; detail?: string }[]
    onPick: (id: string) => void
  }) =>
    open
      ? choices.map((one) => (
          <button key={one.id} aria-label={one.label} onClick={() => onPick(one.id)}>
            {one.detail}
          </button>
        ))
      : null,
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
// Critique's picture (no canvas in this test's window): a stand-in, or a failure when asked.
const shot = vi.hoisted(() => ({ fail: false, asked: [] as unknown[] }))
vi.mock('../features/browser/PageNotes', async (original) => ({
  ...(await original<typeof import('../features/browser/PageNotes')>()),
  pagePicture: async (...args: unknown[]) => {
    shot.asked.push(args)
    if (shot.fail) throw new Error('capture failed')
    return 'UElDVFVSRQ=='
  },
}))
vi.mock('./parts', () => ({
  Tool: ({
    label,
    onClick,
    pressed,
    children,
  }: {
    label: string
    onClick: (e: MouseEvent) => void
    pressed?: boolean
    children: ReactNode
  }) => (
    <button aria-label={label} aria-pressed={pressed} onClick={onClick}>
      {children}
    </button>
  ),
  Empty: ({ title }: { title: string }) => <p>{title}</p>,
}))
vi.mock('./AgentBrowser', async (original) => ({
  ...(await original<typeof import('./AgentBrowser')>()),
  useAgentBrowser: () => ({ use: null, stop: () => {} }),
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** What the page says is under the pointer: a button, then whatever a test puts here. */
let hit: Record<string, unknown> = {
  selector: 'body > main > button.buy',
  tag: 'button',
  text: ' Buy now ',
  box: { x: 16, y: 230, width: 120, height: 40 },
}

const pageReads: string[] = []
let widthHangs = false
const made = new WeakSet<Element>()
function fakeView(el: Element) {
  if (made.has(el)) return el
  made.add(el)
  Object.assign(el, {
    getWebContentsId: () => 7,
    getZoomFactor: () => 1,
    canGoBack: () => false,
    canGoForward: () => false,
    loadURL: vi.fn(async () => undefined),
    reload: vi.fn(),
    stop: vi.fn(),
    getURL: () => 'http://127.0.0.1:5137/shop',
    getTitle: () => 'Shop',
    executeJavaScript: vi.fn(async (code: string) => {
      // A page whose innerWidth is a promise that never settles: Electron waits for it.
      if (code === 'innerWidth' && widthHangs) return new Promise(() => {})
      if (code === 'innerWidth') return 760
      pageReads.push(code)
      return { width: 760, height: 900, targets: [], hit }
    }),
    // The capture fails here (no canvas in this test's window): the note goes without one.
    capturePage: vi.fn(async () => {
      throw new Error('no capture in tests')
    }),
  })
  return el
}

let root: Root
let host: HTMLElement

beforeEach(() => {
  chat.images = true
  chat.shown = 'chat-1'
  box.handed = []
  shot.fail = false
  shot.asked = []
  widthHangs = false
  resetNoteNumbers()
  pageReads.length = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const view = () => fakeView(host.querySelector('webview')!) as HTMLElement
const button = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)
/** Something of the bar's menu. */
const choose = async (label: string) => {
  await act(async () => button('More')!.click())
  await act(async () => button(label)!.click())
}
const bar = () => host.querySelector('[data-notes] .f-browser-agent__words')?.textContent ?? ''
const layer = () => host.querySelector<HTMLElement>('.f-browser-notes')

async function openPage() {
  await act(async () => root.render(<BrowserPane active />))
  await act(async () => {
    const input = host.querySelector<HTMLInputElement>('input.yl-address__field')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      '127.0.0.1:5137/shop',
    )
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    host
      .querySelector('form.yl-address')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  const el = view()
  await act(async () => el.dispatchEvent(new Event('dom-ready')))
  return el
}

/** Clicks the page and writes a note, without adding it. */
async function write(words: string) {
  await act(async () => {
    layer()!.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 40, clientY: 250 }))
  })
  const field = host.querySelector<HTMLTextAreaElement>('.f-browser-notes__field textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return field
}

/** Clicks the page, writes a note and presses Enter. */
async function note(words: string) {
  const field = await write(words)
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
}

/** The words of everything handed to the chat box. */
const handedWords = () =>
  box.handed.flatMap(({ parts }) =>
    parts.filter((part) => 'text' in part).map((part) => (part as { text: string }).text),
  )

describe('notes on the page', () => {
  it('collects three notes and puts them into the box of the chat on screen, sending nothing', async () => {
    await openPage()
    expect(button('Notes on the page')).not.toBeNull()
    await act(async () => button('Notes on the page')!.click())
    expect(layer()).not.toBeNull()
    expect(bar()).toBe('Click an element to add a note')
    await note('Make this bigger')
    expect(bar()).toBe('1 note')
    await note('Less padding')
    await note('Darker')
    expect(bar()).toBe('3 notes')
    expect(box.handed).toEqual([])
    await act(async () =>
      [...host.querySelectorAll<HTMLButtonElement>('.f-browser-agent__stop')]
        .find((one) => one.textContent === 'Add to chat')!
        .click(),
    )
    expect(layer()).toBeNull()
    expect(box.handed).toHaveLength(1)
    const { chat: to, parts } = box.handed[0]!
    expect(to).toBe('chat-1')
    const words = parts
      .filter((part) => 'text' in part)
      .map((part) => (part as { text: string }).text)
    expect(words).toEqual([
      'Note 1: Make this bigger ',
      '\n',
      'Note 2: Less padding ',
      '\n',
      'Note 3: Darker ',
    ])
    const data = parts.find((part) => 'file' in part) as { file: { name: string; text: string } }
    expect(data.file.name).toBe('page-note-1.txt')
    expect(data.file.text).toContain('Selector: body > main > button.buy')
    expect(data.file.text).toContain('Text: "Buy now"')
    expect(data.file.text).toContain('Page: http://127.0.0.1:5137/shop')
    expect(bar()).toBe('3 notes added to the chat box')
  })

  it('reads only what is under the pointer and changes nothing in the page', async () => {
    await openPage()
    await act(async () => button('Notes on the page')!.click())
    await note('x')
    // Every read is the probe, which only reads (notes.test.ts checks it adds nothing).
    expect(pageReads.length).toBeGreaterThan(0)
    for (const code of pageReads) expect(code).not.toMatch(/insertCSS|appendChild|\.style\./)
  })

  it('ends on Escape: its notes go into the box, and none means nothing goes', async () => {
    await openPage()
    await act(async () => button('Notes on the page')!.click())
    await act(async () =>
      layer()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    )
    expect(layer()).toBeNull()
    expect(box.handed).toEqual([])
    // The bar folds away with its words in it, not empty.
    expect(host.querySelector('[data-notes]')!.hasAttribute('inert')).toBe(true)
    expect(bar()).toBe('Click an element to add a note')
    await act(async () => button('Notes on the page')!.click())
    await note('Keep me')
    await act(async () =>
      layer()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    )
    expect(layer()).toBeNull()
    expect(box.handed).toHaveLength(1)
  })

  it('takes the note still being written along when the round ends', async () => {
    await openPage()
    await act(async () => button('Notes on the page')!.click())
    await write('  ')
    const done = () =>
      [...host.querySelectorAll<HTMLButtonElement>('.f-browser-agent__stop')].find((one) =>
        layer()?.isConnected ? /^(Done|Add to chat)$/.test(one.textContent ?? '') : false,
      )!
    expect(done().textContent).toBe('Done')
    await act(async () =>
      host
        .querySelector('.f-browser-notes__field textarea')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    )
    await write('Make this blue')
    expect(done().textContent).toBe('Add to chat')
    await act(async () => done().click())
    expect(layer()).toBeNull()
    expect(handedWords()).toEqual(['Note 2: Make this blue '])
  })

  it('goes on when the same page is loaded again, with the note being written', async () => {
    const el = await openPage()
    await act(async () => button('Notes on the page')!.click())
    await note('Before')
    const field = await write('Half a no')
    await act(async () =>
      el.dispatchEvent(
        Object.assign(new Event('did-navigate'), {
          url: 'http://127.0.0.1:5137/shop',
          isMainFrame: true,
        }),
      ),
    )
    expect(box.handed).toEqual([])
    expect(field.isConnected).toBe(true)
    expect(field.value).toBe('Half a no')
  })

  it('Escape in the note field closes the field, not the mode', async () => {
    await openPage()
    await act(async () => button('Notes on the page')!.click())
    await act(async () => {
      layer()!.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 4, clientY: 4 }))
    })
    const field = host.querySelector('.f-browser-notes__field textarea')!
    await act(async () =>
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    )
    expect(host.querySelector('.f-browser-notes__field')).toBeNull()
    expect(layer()).not.toBeNull()
  })

  it('is off after the page goes to another address, with the notes taken in the box', async () => {
    const el = await openPage()
    await act(async () => button('Notes on the page')!.click())
    await note('Before')
    await act(async () =>
      el.dispatchEvent(
        Object.assign(new Event('did-navigate'), {
          url: 'http://127.0.0.1:5137/next',
          isMainFrame: true,
        }),
      ),
    )
    expect(layer()).toBeNull()
    expect(box.handed).toHaveLength(1)
    expect(button('Notes on the page')!.getAttribute('aria-pressed')).toBe('false')
  })

  it('says a frame of another site is noted as a whole', async () => {
    hit = { ...hit, tag: 'iframe', selector: '#ad', text: '', otherSite: 'https://ads.example.net' }
    await openPage()
    await act(async () => button('Notes on the page')!.click())
    await act(async () => {
      layer()!.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 4, clientY: 4 }))
    })
    expect(host.querySelector('.f-browser-notes__about')!.textContent).toContain(
      'A frame from another site',
    )
    hit = { ...hit, tag: 'button', selector: 'body > main > button.buy', text: ' Buy now ' }
    delete hit['otherSite']
  })

  it('takes no picture for a chat whose agent takes none, and says so', async () => {
    chat.images = false
    const el = await openPage()
    await act(async () => button('Notes on the page')!.click())
    expect(bar()).toContain('Text only')
    await note('Words only')
    expect(
      (el as unknown as { capturePage: ReturnType<typeof vi.fn> }).capturePage,
    ).not.toHaveBeenCalled()
  })

  it('goes to New chat’s box from New chat', async () => {
    chat.shown = null
    await openPage()
    await act(async () => button('Notes on the page')!.click())
    await note('Here')
    await act(async () => button('Stop taking notes')!.click())
    expect(box.handed[0]!.chat).toBeNull()
  })

  it('flushes saved and in-progress notes once to the owning chat when the Browser tab closes', async () => {
    await openPage()
    await act(async () => button('Notes on the page')!.click())
    await note('First note')
    await write('Draft still being typed')
    expect(box.handed).toEqual([])
    await act(async () => root.unmount())
    expect(box.handed).toHaveLength(1)
    expect(box.handed[0]!.chat).toBe('chat-1')
    expect(handedWords()).toEqual(['Note 1: First note ', '\n', 'Note 2: Draft still being typed '])
  })

  it('does not double-flush on unmount after notes already ended, or flush when empty', async () => {
    await openPage()
    await act(async () => button('Notes on the page')!.click())
    await note('Already sent')
    await act(async () => button('Stop taking notes')!.click())
    expect(box.handed).toHaveLength(1)
    await act(async () => root.unmount())
    expect(box.handed).toHaveLength(1)

    // Re-mount with notes mode enabled but no notes written.
    root = createRoot(host)
    await openPage()
    await act(async () => button('Notes on the page')!.click())
    await act(async () => root.unmount())
    expect(box.handed).toHaveLength(1)
  })

  it('flushes notes to the tab’s owning chat when a top-level Browser tab closes', async () => {
    const tab = {
      start: { url: 'http://127.0.0.1:5137/shop', session: 'user' as const },
      onPage: vi.fn(),
      chat: 'chat-tab',
    }
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    const el = view()
    await act(async () => el.dispatchEvent(new Event('dom-ready')))
    await act(async () => button('Notes on the page')!.click())
    await note('Top tab note')
    await act(async () => root.unmount())
    expect(box.handed).toHaveLength(1)
    expect(box.handed[0]!.chat).toBe('chat-tab')
    expect(handedWords()).toEqual(['Note 1: Top tab note '])
  })

  it('flushes to the original owning chat even if another chat tab was shown before closing', async () => {
    await openPage()
    await act(async () => button('Notes on the page')!.click())
    await note('Belongs to chat-1')
    // User switches to chat-2 while chat-1's Browser pane stays mounted, then closes chat-1's tab.
    chat.shown = 'chat-2'
    await act(async () => root.render(<BrowserPane active={false} />))
    await act(async () => root.unmount())
    expect(box.handed).toHaveLength(1)
    expect(box.handed[0]!.chat).toBe('chat-1')
    expect(handedWords()).toEqual(['Note 1: Belongs to chat-1 '])
  })
})

describe('Critique', () => {
  it('puts the page’s picture and a request naming the taste skill into the box, sending nothing', async () => {
    await openPage()
    await choose('Critique')
    expect(box.handed).toHaveLength(1)
    expect(box.handed[0]).toEqual({
      chat: 'chat-1',
      parts: [
        { image: { name: 'page.png', mime: 'image/png', data: 'UElDVFVSRQ==' } },
        {
          text: ' Critique this page with the design-taste-frontend skill. The picture shows http://127.0.0.1:5137/shop at 760 px wide. Say what looks off, then fix it in the code.',
        },
      ],
    })
    expect(bar()).toBe('Critique added to the chat box')
  })

  it('says so for a chat whose agent takes no pictures, and takes none', async () => {
    chat.images = false
    await openPage()
    await act(async () => button('More')!.click())
    expect(button('Critique')!.textContent).toBe('Needs an agent that takes pictures')
    await act(async () => button('Critique')!.click())
    expect(shot.asked).toEqual([])
    expect(box.handed).toEqual([])
    expect(bar()).toBe('Critique needs an agent that takes pictures')
  })

  it('goes on without the width when the page never answers for it, and can be used again', async () => {
    widthHangs = true
    await openPage()
    vi.useFakeTimers()
    try {
      await choose('Critique')
      expect(box.handed).toEqual([])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })
      expect(box.handed).toHaveLength(1)
      expect(bar()).toBe('Critique added to the chat box')
      // Not left busy: a second press is taken.
      await choose('Critique')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })
      expect(box.handed).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('says it when the picture can’t be taken, and puts nothing in the box', async () => {
    shot.fail = true
    await openPage()
    await choose('Critique')
    expect(box.handed).toEqual([])
    expect(bar()).toBe('Couldn’t take a picture of this page')
  })
})

describe('note numbers', () => {
  it('go on from one round to the next, so one box never holds two of a number', async () => {
    await openPage()
    await act(async () => button('Notes on the page')!.click())
    await note('First round')
    await act(async () => button('Stop taking notes')!.click())
    await act(async () => button('Notes on the page')!.click())
    await note('Second round')
    await act(async () => button('Stop taking notes')!.click())
    expect(handedWords()).toEqual(['Note 1: First round ', 'Note 2: Second round '])
  })
})
