// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatItem, HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Which rows were drawn (by item id), counted as the chat's parts are called. */
const drawn = vi.hoisted(() => new Map<string, number>())
const count = (id: string) => drawn.set(id, (drawn.get(id) ?? 0) + 1)
/** How often the chat itself and the chat box under it were drawn. */
const whole = vi.hoisted(() => ({ chat: 0, box: 0 }))
/** The host the chat store listens to: what it hears is handed to it here. */
const heard = vi.hoisted(() => new Set<(message: unknown) => void>())

vi.mock('../host', async (original) => ({
  ...(await original<typeof import('../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: () => {},
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
// The chat box, the error row, hints and the running mark aren't what's measured (and need
// a browser's popovers and workers).
vi.mock('../Composer', () => ({
  Composer: () => {
    whole.box++
    return null
  },
}))
vi.mock('../Tip', () => ({
  Tip: ({ label }: { label: string }) => {
    // Of the hints only the head's count of changes: this chat has no branch beside it.
    if (label === 'Changes') count('changes')
    return null
  },
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./ErrorActions', () => ({ ContinueRow: () => null }))
vi.mock('./Markdown', () => ({
  Markdown: ({ text }: { text: string }) => {
    count(`md:${text.slice(0, 2)}`)
    return <p>{text}</p>
  },
}))
// The answer's row as it arrives, every batch (smooth.tsx reveals it over frames; not measured here).
vi.mock('./smooth', () => ({
  SayRow: ({ item }: { item: { text: string } }) => {
    count(`md:${item.text.slice(0, 2)}`)
    return <p>{item.text}</p>
  },
}))
// The chat works its rows out once each time it is drawn.
vi.mock('./rows', async (original) => {
  const rows = await original<typeof import('./rows')>()
  return {
    ...rows,
    chatRowsKeeper: () => {
      const rowsNow = rows.chatRowsKeeper()
      return (...list: Parameters<typeof rowsNow>) => {
        whole.chat++
        return rowsNow(...list)
      }
    },
  }
})
vi.mock('./items', async (original) => {
  const items = await original<typeof import('./items')>()
  return {
    ...items,
    // A finished turn's work drawn open, so its steps are rows to find and click.
    Work: ({ children }: { children?: unknown }) => <>{children as never}</>,
    Steps: ({ items: steps }: { items: ChatItem[] }) => {
      count(steps[0]!.id)
      return <div />
    },
    UserMessage: ({ item }: { item: ChatItem }) => {
      count(item.id)
      return <div />
    },
    Turn: ({ item }: { item: ChatItem }) => {
      count(item.id)
      return <div />
    },
  }
})

const { ChatView } = await import('./ChatView')

const tell = (message: unknown) => act(() => heard.forEach((listener) => listener(message)))

const turn = (n: number): ChatItem[] => [
  { id: `u${n}`, kind: 'user', at: 0, parts: [{ text: `ask ${n}` }] },
  { id: `t${n}`, kind: 'tool', tool: 'read', state: 'done', title: 'Read' } as unknown as ChatItem,
  { id: `x${n}`, kind: 'text', text: `${n}0 said` },
  { id: `turn${n}`, kind: 'turn', state: 'done', ms: 1000, files: [] } as unknown as ChatItem,
]

const CHAT = {
  id: 'c1',
  title: 'A chat',
  cwd: '',
  agent: 'codex' as const,
  created: 0,
  updated: 0,
  state: 'running' as const,
  unread: false,
}

let root: Root | null = null

beforeEach(async () => {
  drawn.clear()
  await tell({
    type: 'chat.list',
    chats: [CHAT],
  } satisfies Partial<HostMessage> as unknown as HostMessage)
  await tell({
    type: 'chat.history',
    chat: 'c1',
    items: [
      ...turn(1),
      ...turn(2),
      { id: 'u3', kind: 'user', at: 0, parts: [{ text: 'ask 3' }] },
      { id: 'x3', kind: 'text', text: '30 so far', live: true },
    ],
    info: { setup: {}, tasks: [] },
  })
  const box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
  await act(() =>
    root!.render(
      <ChatView
        id="c1"
        onInfo={() => {}}
        onChanges={() => {}}
        onNew={() => {}}
        onFork={() => {}}
      />,
    ),
  )
})

afterEach(async () => {
  await act(() => root?.unmount())
  root = null
})

describe('the chat column while an answer streams', () => {
  it('draws again only the row the text went into', async () => {
    expect(drawn.get('u1')).toBe(1)
    expect(drawn.get('turn2')).toBe(1)
    drawn.clear()
    for (const piece of [' and', ' more', ' text'])
      await tell({ type: 'chat.events', chat: 'c1', events: [{ add: 'x3', text: piece }] })
    // The streamed answer was drawn once per batch; nothing else was drawn again.
    expect([...drawn.keys()]).toEqual(['md:30'])
    expect(drawn.get('md:30')).toBe(3)
  })

  it('shows the working line in the column, not over the chat box', () => {
    expect(document.querySelector('.yl-thread__dock .yl-thread__now')).toBeNull()
    const line = document.querySelector('.yl-thread__col .yl-thread__now')
    expect(line).not.toBeNull()
    // Under the message being answered: the rows after it are the turn's own.
    expect(line!.closest('[data-turn]')).not.toBeNull()
  })
  it('says Writing while words arrive and Thinking between, without a letter swap', async () => {
    const word = () =>
      document.querySelector('.yl-now__doing .nd-swap__word:not([data-out])')?.textContent
    // The chat's last row is the agent's words arriving.
    expect(word()).toBe('Writing')
    await tell({
      type: 'chat.events',
      chat: 'c1',
      events: [{ item: { id: 'x3', kind: 'text', text: '30 so far' } }],
    })
    expect(word()).toBe('Thinking')
    // The old word is gone at once: no letters of it left flying over the new one.
    const line = document.querySelector('.yl-now__doing')!
    expect(line.querySelectorAll('.nd-swap__word')).toHaveLength(1)
    expect(line.querySelector('[data-out]')).toBeNull()
  })
  it('names the step under way in words that drop whole, its text kept as said', async () => {
    await tell({
      type: 'chat.events',
      chat: 'c1',
      events: [{ info: { doing: 'Running Get-ChildItem -Force -Recurse -Depth 2…', since: 1 } }],
    })
    const words = document.querySelector('.yl-now__doing .yl-now__words')!
    expect([...words.children].map((one) => one.textContent!.trim())).toEqual([
      'Running',
      'Get-ChildItem',
      '-Force',
      '-Recurse',
      '-Depth',
      '2…',
    ])
    expect(words.textContent).toBe('Running Get-ChildItem -Force -Recurse -Depth 2…')
    // The seconds follow it in the same line.
    const line = words.closest('.yl-now')!
    expect(line.querySelector('.yl-now__time')).not.toBeNull()
  })
  it('has the tasks over the box as one line, for as long as there are any', async () => {
    const card = () => document.querySelector('.yl-thread__plan')!
    const scroll = document.querySelector('.yl-thread__scroll')!
    const tasks = (...list: [string, string][]) =>
      tell({
        type: 'chat.events',
        chat: 'c1',
        events: [{ info: { tasks: list.map(([text, state]) => ({ text, state })) } }],
      })
    expect(card().hasAttribute('data-open')).toBe(false)
    await tasks(['Read it', 'done'], ['Write it', 'running'])
    expect(card().hasAttribute('data-open')).toBe(true)
    expect(card().querySelector('.yl-plan__head')!.textContent).toBe('Write it2 of 2')
    expect(card().querySelector('.yl-plan__head')!.getAttribute('aria-expanded')).toBe('false')
    expect(scroll.hasAttribute('data-stacked')).toBe(true)
    // A message into the turn leaves none over: the card folds away with its words in it.
    await tasks()
    expect(card().hasAttribute('data-open')).toBe(false)
    expect(card().querySelector('.yl-plan__now')!.textContent).toBe('Write it')
    expect(scroll.hasAttribute('data-stacked')).toBe(false)
  })
  it('has the tasks of a turn under way again as you come back to its chat', async () => {
    const tasks = (chat: string) =>
      tell({
        type: 'chat.events',
        chat,
        events: [{ info: { tasks: [{ text: 'Write it', state: 'running' }] } }],
      })
    const open = () => document.querySelector('.yl-thread__plan')!.hasAttribute('data-open')
    const view = (key: string) =>
      act(() =>
        root!.render(
          <ChatView
            key={key}
            id="c1"
            onInfo={() => {}}
            onChanges={() => {}}
            onNew={() => {}}
            onFork={() => {}}
          />,
        ),
      )
    await tasks('c1')
    expect(open()).toBe(true)
    await view('again')
    expect(open()).toBe(true)
    // The turn over, they fold away; what was left of them is not the next turn's.
    vi.useFakeTimers()
    try {
      const state = (now: string) => tell({ type: 'chat.list', chats: [{ ...CHAT, state: now }] })
      await state('idle')
      // Going straight on by itself it does not fold away in between.
      await state('running')
      expect(open()).toBe(true)
      await tasks('c1')
      await act(async () => vi.advanceTimersByTime(2000))
      expect(open()).toBe(true)
      await state('idle')
      await act(async () => vi.advanceTimersByTime(2000))
      expect(open()).toBe(false)
      await state('running')
      expect(open()).toBe(false)
      // Told again, word for word: the agent went on by itself and is on it still.
      await tasks('c1')
      expect(open()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
  it('drops the words that do not fit whole, the last one shown ending in an ellipsis', async () => {
    // happy-dom lays nothing out: the fourth word on and every later one wrap to the hidden line.
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) {
        const parent = this.parentElement
        if (!parent?.classList.contains('yl-now__words')) return 0
        return [...parent.children].indexOf(this) >= 3 ? 18 : 0
      },
    })
    try {
      await tell({
        type: 'chat.events',
        chat: 'c1',
        events: [{ info: { doing: 'Searching the web for tide tables in Kiel', since: 1 } }],
      })
      const words = document.querySelector('.yl-now__words')!
      expect([...words.children].map((one) => one.textContent!.trim())).toEqual([
        'Searching',
        'the',
        'web',
      ])
      expect(words.lastElementChild!.hasAttribute('data-cut')).toBe(true)
      expect(words.firstElementChild!.hasAttribute('data-cut')).toBe(false)
    } finally {
      if (was) Object.defineProperty(HTMLElement.prototype, 'offsetTop', was)
    }
  })
  it('draws the chat once for a batch, and the chat box under it not at all', async () => {
    whole.chat = 0
    whole.box = 0
    for (const piece of [' and', ' more', ' text'])
      await tell({ type: 'chat.events', chat: 'c1', events: [{ add: 'x3', text: piece }] })
    expect(whole).toEqual({ chat: 3, box: 0 })
  })

  it('counts the changes in the head again when a turn’s real ones come after its end', async () => {
    const ended = (n: number, added: number, removed: number) => ({
      item: { ...turn(n).at(-1)!, files: [{ path: `src/${n}.ts`, added, removed }] },
    })
    const event = (...events: unknown[]) => tell({ type: 'chat.events', chat: 'c1', events })
    const chip = () => document.querySelector('[aria-label^="Changes: "]')
    expect(chip()).toBeNull()
    // By its steps, a file written whole reads as a new one.
    await event(ended(2, 200, 0))
    expect(chip()?.getAttribute('aria-label')).toBe('Changes: 1 file')
    expect(chip()?.textContent).toContain('+200')
    // The checkpoint's say: the same row, no row more.
    await event(ended(2, 3, 4))
    expect(chip()?.textContent).toContain('+3')
    expect(chip()?.textContent).not.toContain('+200')
    // Those of an earlier turn, with another one over since: the chat's own list says so.
    await event(ended(1, 50, 0), { info: { files: [{ path: 'src/1.ts', added: 50, removed: 0 }] } })
    expect(chip()?.getAttribute('aria-label')).toBe('Changes: 2 files')
    expect(chip()?.textContent).toContain('+53')
    // The last turn's are undone: only the earlier one's are left.
    await event({ item: { ...ended(2, 3, 4).item, undone: true } })
    expect(chip()?.getAttribute('aria-label')).toBe('Changes: 1 file')
    expect(chip()?.textContent).toContain('+50')
    // An answer that streams on is no reason to count again.
    drawn.clear()
    await event({ add: 'x3', text: ' and' })
    expect([...drawn.keys()]).toEqual(['md:30'])
  })

  it('draws a row again when what it shows changed', async () => {
    drawn.clear()
    await tell({
      type: 'chat.events',
      chat: 'c1',
      events: [{ item: { id: 't2', kind: 'tool', tool: 'read', state: 'failed', title: 'Read' } }],
    })
    expect([...drawn.keys()]).toEqual(['t2'])
  })
})
