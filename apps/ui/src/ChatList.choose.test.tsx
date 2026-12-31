// @vitest-environment happy-dom
import type { ChatSummary, ClientMessage, HostMessage } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { freeEscape } from './chat/escape'

// Several chats chosen in the sidebar, and what is done with all of them, over an engine that
// hears what the window asks for.
const line = vi.hoisted(() => ({
  listeners: new Set<(message: never) => void>(),
  sent: [] as unknown[],
  unsaved: new Set<string>(),
}))
vi.mock('./host', async (original) => {
  const real = await original<typeof import('./host')>()
  return {
    ...real,
    host: {
      ...real.host,
      demo: false,
      available: true,
      engine: true,
      on: (listener: (message: never) => void) => {
        line.listeners.add(listener)
        return () => void line.listeners.delete(listener)
      },
      send: (message: unknown) => void line.sent.push(message),
    },
  }
})
vi.mock('./features/git/where', async (original) => ({
  ...(await original<typeof import('./features/git/where')>()),
  real: () => true,
  checkoutOf: async (chat: string) => ({
    isolated: true,
    uncommitted: line.unsaved.has(chat),
    unchecked: false,
  }),
  discardCheckout: async (chat: string) => {
    line.sent.push({ type: 'checkout.discard', chat })
    return { ok: true }
  },
}))
vi.mock('./running', () => ({ drawRunning: () => {} }))

const { ChatList } = await import('./ChatList')
const { ConnectionLine } = await import('./features/sidebar/ConnectionLine')
const { startDeleting, DELETE_UNDO_MS, AT_ONCE } = await import('./features/sidebar/deleting')
startDeleting()

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['showPopover'] ??= () => {}
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

const NOW = Date.UTC(2026, 11, 31, 6, 0)
const chat = (id: string, more: Partial<ChatSummary> = {}): ChatSummary =>
  ({
    id,
    title: id,
    cwd: 'E:/web',
    agent: 'claude',
    created: NOW - 1000 * Number(id.slice(1)),
    updated: NOW - 1000 * Number(id.slice(1)),
    state: 'idle',
    unread: false,
    pinned: false,
    archived: false,
    ...more,
  }) as ChatSummary

let listed: ChatSummary[] = []
const tell = (message: HostMessage) => {
  for (const listener of line.listeners) listener(message as never)
}
const list = (chats: ChatSummary[]) => {
  listed = chats
  tell({ type: 'chat.list', chats } as HostMessage)
}
const sent = <K extends ClientMessage['type']>(type: K) =>
  (line.sent as ClientMessage[]).filter(
    (one): one is Extract<ClientMessage, { type: K }> => one.type === type,
  )

let root: Root
let host: HTMLElement
const onSelect = vi.fn()
const onGone = vi.fn()

async function show(selected: string | null = null) {
  await act(async () =>
    root.render(
      <>
        <ChatList selected={selected} onSelect={onSelect} onNewChat={() => {}} onGone={onGone} />
        <ConnectionLine />
      </>,
    ),
  )
}

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW })
  localStorage.clear()
  line.sent.length = 0
  line.unsaved.clear()
  onSelect.mockReset()
  onGone.mockReset()
  host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    tell({ type: 'engine.state', state: 'open' } as HostMessage)
    tell({
      type: 'places.list',
      places: [
        { path: 'E:/web', name: 'web', pinned: false, created: 1 },
        { path: 'E:/api', name: 'api', pinned: false, created: 2 },
      ],
    } as HostMessage)
  })
})

afterEach(async () => {
  // An Undo still up goes with its time, so the next test begins with none.
  await act(async () => vi.advanceTimersByTimeAsync(DELETE_UNDO_MS + 1000))
  await deleteAll()
  // Nobody is at the list any more: it lets go of the places it kept.
  await act(async () => {
    host
      .querySelector('.yl-chats')!
      .dispatchEvent(new PointerEvent('pointerout', { bubbles: true }))
  })
  await pass(60_000)
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.useRealTimers()
})

const rows = () => [...host.querySelectorAll<HTMLElement>('.yl-crow')]
const titles = () => rows().map((one) => one.querySelector('.yl-crow__text')?.textContent)
const row = (id: string) => rows().find((one) => one.dataset['flip'] === `chat:${id}`)!
const main = (id: string) => row(id).querySelector<HTMLButtonElement>('.yl-crow__main')!
const picked = () =>
  rows()
    .filter((one) => one.dataset['chosen'])
    .map((one) => one.dataset['flip']!.slice(5))
const bar = () => host.querySelector<HTMLElement>('.f-choose-fold')!
const barOpen = () => !bar().hasAttribute('inert')
const count = () => bar().querySelector('.f-choose__count')!.textContent
const tool = (name: string) => bar().querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!
const notice = () => host.querySelector('.f-sidebar-line__text')?.textContent

const click = (el: Element, more: MouseEventInit = {}) =>
  act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...more }))
  })
const key = (el: Element, name: string, more: KeyboardEventInit = {}) =>
  act(async () => {
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more }),
    )
  })
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const undo = () => click(host.querySelector('.f-sidebar-line__undo')!)

/** The engine deletes what it is asked to, and answers. */
async function deleteAll(refuse: Record<string, string> = {}) {
  const done = new Set<string>()
  for (let round = 0; round < 100; round++) {
    const next = sent('chat.delete').filter((one) => !done.has(one.chat))
    if (!next.length) return
    await act(async () => {
      for (const { chat } of next) {
        done.add(chat)
        const why = refuse[chat]
        if (why === undefined) list(listed.filter((one) => one.id !== chat))
        tell({ type: 'chat.deleted', chat, gone: why === undefined, ...(why ? { why } : {}) })
      }
    })
  }
}

describe('choosing several chats', () => {
  beforeEach(async () => {
    list([
      chat('c1'),
      chat('c2'),
      chat('c3', { cwd: 'E:/api' }),
      chat('c4'),
      chat('c5', { cwd: 'E:/api' }),
      chat('c6'),
      chat('c7'),
      chat('c8'),
      chat('c9'),
    ])
    await show()
  })

  it('Ctrl click adds one and takes it out again; the last one out ends it', async () => {
    expect(barOpen()).toBe(false)
    await click(main('c2'), { ctrlKey: true })
    await click(main('c5'), { metaKey: true })
    expect(picked()).toEqual(['c2', 'c5'])
    expect(count()).toBe('2 selected')
    expect(onSelect).not.toHaveBeenCalled()
    // While several are chosen a plain click chooses too.
    await click(main('c1'))
    expect(picked()).toEqual(['c1', 'c2', 'c5'])
    expect(onSelect).not.toHaveBeenCalled()
    for (const id of ['c1', 'c2', 'c5']) await click(main(id), { ctrlKey: true })
    expect(barOpen()).toBe(false)
    await click(main('c1'))
    expect(onSelect).toHaveBeenCalledWith('c1', false)
  })

  it('Shift click takes the rows between, over projects, and a second one moves the end', async () => {
    await click(main('c2'), { ctrlKey: true })
    await click(main('c5'), { shiftKey: true })
    // c1 c2 c4 c6 | c3 c5: what "Show more" hides is not taken.
    expect(picked()).toEqual(['c2', 'c4', 'c6', 'c3', 'c5'])
    await click(main('c4'), { shiftKey: true })
    expect(picked()).toEqual(['c2', 'c4'])
  })

  it('Shift click with none chosen begins at the chat that is up', async () => {
    await show('c1')
    await click(main('c4'), { shiftKey: true })
    expect(picked()).toEqual(['c1', 'c2', 'c4'])
  })

  it('says it as check boxes, and how many', async () => {
    await click(main('c2'), { ctrlKey: true })
    expect(main('c2').getAttribute('role')).toBe('checkbox')
    expect(main('c2').getAttribute('aria-checked')).toBe('true')
    expect(main('c1').getAttribute('aria-checked')).toBe('false')
    expect(bar().querySelector('[role="status"]')!.textContent).toBe('1 selected')
    await key(main('c2'), 'Escape')
    expect(main('c2').getAttribute('role')).toBeNull()
    expect(barOpen()).toBe(false)
  })

  it('goes by the keyboard: Ctrl Space, Shift and the arrows, Ctrl A, Escape', async () => {
    main('c1').focus()
    await key(main('c1'), ' ', { ctrlKey: true })
    expect(picked()).toEqual(['c1'])
    await key(main('c1'), 'ArrowDown', { shiftKey: true })
    expect(document.activeElement).toBe(main('c2'))
    await key(main('c2'), 'ArrowDown', { shiftKey: true })
    expect(picked()).toEqual(['c1', 'c2', 'c4'])
    await key(main('c4'), 'ArrowUp', { shiftKey: true })
    expect(picked()).toEqual(['c1', 'c2'])
    await key(main('c2'), 'a', { ctrlKey: true })
    // The whole project, what "Show more" hid as well: it is open now.
    expect(picked()).toEqual(['c1', 'c2', 'c4', 'c6', 'c7', 'c8', 'c9'])
    expect(count()).toBe('7 selected')
    await key(main('c2'), 'Escape')
    expect(picked()).toEqual([])
  })

  it('Escape ends it from the sidebar’s other rows too, and not from the page', async () => {
    const beside = document.createElement('div')
    beside.innerHTML = '<aside class="nd-rail"><button></button></aside><main><input /></main>'
    document.body.append(beside)
    await click(main('c1'), { ctrlKey: true })
    await key(beside.querySelector('input')!, 'Escape')
    expect(picked()).toEqual(['c1'])
    await key(beside.querySelector('button')!, 'Escape')
    expect(picked()).toEqual([])
  })

  it('takes an Escape pressed nowhere before the chat stops its agent, and after a menu', async () => {
    // The chat at work was there first and listens on the window, as Find does (ChatView, FindBar).
    let stopped = 0
    const stop = (e: KeyboardEvent) => void (freeEscape(e) && stopped++)
    window.addEventListener('keydown', stop)
    const menu = document.createElement('div')
    menu.className = 'yl-dd'
    await click(main('c1'), { ctrlKey: true })
    document.body.append(menu)
    await key(document.body, 'Escape')
    expect(picked()).toEqual(['c1'])
    menu.remove()
    await key(document.body, 'Escape')
    expect(picked()).toEqual([])
    expect(stopped).toBe(0)
    await key(document.body, 'Escape')
    expect(stopped).toBe(1)
    window.removeEventListener('keydown', stop)
  })

  it('a folded project says how many of its chats are chosen', async () => {
    await click(main('c1'), { ctrlKey: true })
    await click(main('c2'))
    const project = host.querySelector<HTMLElement>('[data-flip="project:E:/web"] .yl-cproj')!
    await click(project)
    expect(project.querySelector('.f-choose__n')!.textContent).toBe('2 selected')
    expect(count()).toBe('2 selected')
  })

  it('leaves the ones that left the list out of what is counted and done', async () => {
    await click(main('c1'), { ctrlKey: true })
    await click(main('c2'))
    await act(async () => list(listed.filter((one) => one.id !== 'c1')))
    expect(count()).toBe('1 selected')
    await act(async () => list(listed.filter((one) => one.id !== 'c2')))
    expect(barOpen()).toBe(false)
  })
})

describe('what is done with all of them', () => {
  it('archives those it can with one Undo, and says that the others stay', async () => {
    list([
      chat('c1'),
      chat('c2', { state: 'running' }),
      chat('c3', { state: 'waiting' }),
      chat('c4', { pinned: true }),
      chat('c5'),
    ])
    await show()
    for (const id of ['c1', 'c2', 'c3', 'c4', 'c5']) await click(main(id), { ctrlKey: true })
    await click(tool('Archive'))
    expect(sent('chat.archive').map((one) => one.chat)).toEqual(['c1', 'c5'])
    expect(notice()).toBe('2 chats archived. 3 stay: pinned or at work')
    expect(barOpen()).toBe(false)
    line.sent.length = 0
    await undo()
    expect(sent('chat.archive')).toEqual([
      { type: 'chat.archive', chat: 'c1', archived: false, undo: true },
      { type: 'chat.archive', chat: 'c5', archived: false, undo: true },
    ])
  })

  it('pins the ones that are not pinned, and unpins once all are', async () => {
    list([chat('c1'), chat('c2', { pinned: true }), chat('c3')])
    await show()
    for (const id of ['c1', 'c2', 'c3']) await click(main(id), { ctrlKey: true })
    await click(tool('Pin'))
    expect(sent('chat.pin').map((one) => [one.chat, one.pinned])).toEqual([
      ['c1', true],
      ['c3', true],
    ])
    await act(async () => list(listed.map((one) => ({ ...one, pinned: true }))))
    line.sent.length = 0
    for (const id of ['c1', 'c2']) await click(main(id), { ctrlKey: true })
    await click(tool('Unpin'))
    expect(sent('chat.pin').map((one) => [one.chat, one.pinned])).toEqual([
      ['c2', false],
      ['c1', false],
    ])
  })

  it('marks all of them read, or unread when none is new', async () => {
    list([chat('c1', { unread: true }), chat('c2'), chat('c3', { state: 'running' })])
    await show()
    for (const id of ['c1', 'c2', 'c3']) await click(main(id), { ctrlKey: true })
    await click(tool('Mark as read'))
    expect(sent('chat.read')).toEqual([{ type: 'chat.read', chat: 'c1', unread: false }])
    line.sent.length = 0
    for (const id of ['c1', 'c2']) await click(main(id), { ctrlKey: true })
    await click(tool('Mark as unread'))
    expect(sent('chat.read').map((one) => [one.chat, one.unread])).toEqual([
      ['c1', true],
      ['c2', true],
    ])
  })
})

describe('deleting several chats', () => {
  it('takes them off at once, and deletes them only once Undo is over', async () => {
    list([chat('c1'), chat('c2'), chat('c3'), chat('c4')])
    await show()
    for (const id of ['c1', 'c2', 'c3']) await click(main(id), { ctrlKey: true })
    await key(main('c3'), 'Delete')
    expect(titles()).toEqual(['c4'])
    expect(notice()).toBe('3 chats deleted')
    expect(onGone.mock.calls.map(([id]) => id)).toEqual(['c1', 'c2', 'c3'])
    // The engine lists them still: they stay away.
    await act(async () => list([...listed]))
    expect(titles()).toEqual(['c4'])
    await pass(DELETE_UNDO_MS - 100)
    expect(sent('chat.delete')).toEqual([])
    await pass(200)
    expect(sent('chat.delete')).toEqual(
      ['c1', 'c2', 'c3'].map((chat) => ({ type: 'chat.delete', chat, quiet: true })),
    )
    await deleteAll()
    expect(titles()).toEqual(['c4'])
  })

  it('one Undo brings all of them back, and the chat that was up comes up again', async () => {
    list([chat('c1'), chat('c2'), chat('c3')])
    await show('c2')
    for (const id of ['c1', 'c2']) await click(main(id), { ctrlKey: true })
    await click(tool('Delete'))
    expect(titles()).toEqual(['c3'])
    await undo()
    expect(titles()).toEqual(['c1', 'c2', 'c3'])
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('c2')
    await pass(DELETE_UNDO_MS * 2)
    expect(sent('chat.delete')).toEqual([])
    expect(localStorage.getItem('tastecode.chats.deleting')).toBeNull()
  })

  it('Undo puts a pinned chat back where it stood among the pinned ones', async () => {
    list(['c1', 'c2', 'c3', 'c4'].map((id) => chat(id, { pinned: id !== 'c4' })))
    await show()
    await key(main('c3'), 'ArrowUp', { altKey: true })
    expect(titles()).toEqual(['c1', 'c3', 'c2', 'c4'])
    for (const id of ['c1', 'c3', 'c4']) await click(main(id), { ctrlKey: true })
    await click(tool('Delete'))
    expect(titles()).toEqual(['c2'])
    await undo()
    expect(titles()).toEqual(['c1', 'c3', 'c2', 'c4'])
  })

  it('stops the helpers a chat goes on with, and what they end does not keep it', async () => {
    const background = { agents: 1, commands: 0, since: NOW, busy: true }
    list([chat('c1', { background }), chat('c2')])
    await show()
    await key(main('c1'), 'Delete')
    const answers = [...bar().querySelectorAll('.f-choose__answers button')]
    await click(answers.at(-1)!)
    expect(sent('chat.stop')).toEqual([{ type: 'chat.stop', chat: 'c1' }])
    // Its agent still says a word about them.
    await act(async () => list([chat('c1', { state: 'running', updated: NOW + 600 }), chat('c2')]))
    await pass(DELETE_UNDO_MS + 100)
    await deleteAll()
    expect(sent('chat.delete').map((one) => one.chat)).toEqual(['c1'])
    expect(titles()).toEqual(['c2'])
  })

  it('words that come meanwhile wait for the Undo, which is the only way back', async () => {
    list([chat('c1'), chat('c2')])
    await show()
    await key(main('c1'), 'Delete')
    await act(async () => tell({ type: 'engine.notice', text: 'The disk is full.' }))
    expect(notice()).toBe('Chat deleted')
    await pass(DELETE_UNDO_MS / 2)
    expect(sent('chat.delete')).toEqual([])
    await undo()
    expect(titles()).toEqual(['c1', 'c2'])
    expect(notice()).toBe('The disk is full.')
  })

  it('one chat’s own work goes only once its Undo is over', async () => {
    list([chat('c1'), chat('c2', { checkout: 'E:/trees/c2', branch: 'fix' })])
    line.unsaved.add('c2')
    await show()
    const discarded = () =>
      (line.sent as { type: string }[]).filter((one) => one.type === 'checkout.discard')
    const press = async (words: string, among = '.nd-menu [role="button"]') => {
      const all = [...document.querySelectorAll<HTMLElement>(among)]
      await click(all.find((one) => one.textContent === words)!)
    }
    for (const taken of [true, false]) {
      await click(row('c2').querySelector('[aria-haspopup]')!)
      await press('Delete chat')
      expect(document.body.textContent).toContain('changes nobody committed')
      await press('Delete', '.yl-cm__btn--ink')
      expect(titles()).toEqual(['c1'])
      expect(discarded()).toEqual([])
      if (!taken) break
      await undo()
      await pass(DELETE_UNDO_MS * 2)
      expect(titles()).toEqual(['c1', 'c2'])
      expect(discarded()).toEqual([])
    }
    await pass(DELETE_UNDO_MS + 100)
    expect(discarded()).toEqual([{ type: 'checkout.discard', chat: 'c2' }])
    expect(sent('chat.delete').map((one) => one.chat)).toEqual(['c2'])
  })

  it('asks once when a chat is at work or has unsaved work in its own folder', async () => {
    list([
      chat('c1'),
      chat('c2', { state: 'running' }),
      chat('c3', { checkout: 'E:/trees/c3', branch: 'fix' }),
      chat('c4', { checkout: 'E:/trees/c4', branch: 'more' }),
    ])
    line.unsaved.add('c3')
    await show()
    for (const id of ['c1', 'c2', 'c3', 'c4']) await click(main(id), { ctrlKey: true })
    await click(tool('Delete'))
    const question = bar().querySelector<HTMLElement>('[role="alertdialog"]')!
    expect(question.getAttribute('aria-label')).toBe('Delete 4 chats?')
    expect(question.querySelector('.f-choose__detail')!.textContent).toBe(
      '1 is still at work and will stop. 1 has unsaved work in its own folder. It goes too.',
    )
    expect(titles()).toHaveLength(4)
    expect(sent('chat.stop')).toEqual([])
    // Escape takes the question back, and keeps what is chosen.
    await key(question, 'Escape')
    expect(picked()).toHaveLength(4)
    await click(tool('Delete'))
    const answers = [...bar().querySelectorAll('.f-choose__answers button')]
    await click(answers.at(-1)!)
    expect(titles()).toEqual([])
    expect(sent('chat.stop')).toEqual([{ type: 'chat.stop', chat: 'c2' }])
    await pass(DELETE_UNDO_MS + 100)
    await deleteAll()
    // Only the one it was said about, and before the chat goes.
    const order = (line.sent as { type: string; chat?: string }[]).filter((one) =>
      /checkout.discard|chat.delete/.test(one.type),
    )
    expect(order.filter((one) => one.type === 'checkout.discard')).toEqual([
      { type: 'checkout.discard', chat: 'c3' },
    ])
    expect(order.findIndex((one) => one.type === 'checkout.discard')).toBeLessThan(
      order.findIndex((one) => one.type === 'chat.delete' && one.chat === 'c3'),
    )
  })

  it('asks for two hundred a few at a time, and shows once what the server kept', async () => {
    const many = Array.from({ length: 200 }, (_, i) => chat(`c${i + 1}`))
    list([...many, chat('c300')])
    await show()
    await key(main('c1'), 'a', { ctrlKey: true })
    expect(count()).toBe('201 selected')
    await key(main('c1'), 'Delete')
    expect(titles()).toEqual([])
    await pass(DELETE_UNDO_MS + 100)
    expect(sent('chat.delete')).toHaveLength(AT_ONCE)
    await deleteAll({ c7: 'Work in its own folder isn’t committed.', c9: 'It is locked.' })
    expect(sent('chat.delete')).toHaveLength(201)
    expect(titles().sort()).toEqual(['c7', 'c9'])
    expect(notice()).toBe('2 chats weren’t deleted. They could not all be deleted.')
  })

  it('keeps a chat that was used from elsewhere meanwhile', async () => {
    list([chat('c1'), chat('c2')])
    await show()
    for (const id of ['c1', 'c2']) await click(main(id), { ctrlKey: true })
    await click(tool('Delete'))
    await act(async () => list([chat('c1', { state: 'running', updated: NOW + 5000 }), chat('c2')]))
    await pass(DELETE_UNDO_MS + 100)
    await deleteAll()
    expect(sent('chat.delete').map((one) => one.chat)).toEqual(['c2'])
    expect(titles()).toEqual(['c1'])
    expect(notice()).toBe('“c1” was used meanwhile, so it stays.')
  })

  it('Delete on a row with none chosen is for that chat', async () => {
    list([chat('c1'), chat('c2')])
    await show()
    main('c1').focus()
    await key(main('c1'), 'Delete')
    expect(titles()).toEqual(['c2'])
    expect(notice()).toBe('Chat deleted')
    expect(document.activeElement).toBe(main('c2'))
  })
})

describe('renaming a project', () => {
  const project = () => host.querySelector<HTMLElement>('.yl-chats__group--project .yl-cproj')!
  const field = () => host.querySelector<HTMLInputElement>('input[aria-label="Project name"]')

  it('is a double click or F2 away, and stands as it stood', async () => {
    list([chat('c1'), chat('c2')])
    await show()
    const open = project().getAttribute('aria-expanded')
    for (const detail of [1, 2]) await click(project(), { detail })
    await act(async () => {
      project().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    expect(project().getAttribute('aria-expanded')).toBe(open)
    field()!.value = '  Meine  Seite 🎉 '
    await key(field()!, 'Enter')
    expect(sent('places.rename')).toEqual([
      { type: 'places.rename', path: 'E:/web', name: 'Meine Seite 🎉' },
    ])
    expect(document.activeElement).toBe(project())

    await key(project(), 'F2')
    field()!.value = ' '
    await key(field()!, 'Enter')
    await key(project(), 'F2')
    field()!.value = 'Other'
    await key(field()!, 'Escape')
    expect(sent('places.rename')).toHaveLength(1)
  })
})
