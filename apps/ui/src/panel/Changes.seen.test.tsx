// @vitest-environment happy-dom
/** What you have looked at in Changes: the lists New, This turn and All, and a file that changed
    again. The server's side is a small stand-in: a file is what `disk` says it holds. */
import type { ChatItem, ClientMessage, ReviewFile, SeenFile } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Changes } from '../host'

const ROOT = 'E:/work/site'
const server = vi.hoisted(() => ({
  /** What each changed file holds, by path. */
  disk: {} as Record<string, string>,
  /** What was looked at in chat c1. */
  seen: {} as Record<string, string>,
  /** What was looked at in the other chats. */
  others: {} as Record<string, Record<string, string>>,
  /** What each mark replaced, by what takes it back. */
  undos: {} as Record<string, Record<string, string>>,
  mute: false,
  /** Holds the answers to marks until they are let go. */
  held: null as null | (() => void)[],
  /** Holds the answers to what was looked at until they are let go. */
  asked: null as null | (() => void)[],
  /** What is new since then is asked, and nothing answers. */
  lost: false,
  items: [] as ChatItem[],
  /** The hunks Keep and Undo stand for. */
  hunks: [] as ReviewFile[],
  since: '',
  whole: '',
}))
/** The chat on the card, and those who follow it (the store's subscription). */
const chat = vi.hoisted(() => ({ current: 'c1', followers: new Set<() => void>() }))
const seenIn = (id: string) => (id === 'c1' ? server.seen : (server.others[id] ??= {}))
const told = (path: string, seen = server.seen): SeenFile => {
  const id = server.disk[path]!
  const was = seen[path]
  return was === undefined
    ? { path, id, state: 'new' }
    : was === id
      ? { path, id, state: 'seen' }
      : { path, id, state: 'again', since: true }
}

vi.mock('../host', () => ({
  host: { engine: true, available: true, on: () => () => {}, send: () => {} },
  readChanges: async (): Promise<Changes> => ({
    repo: true,
    root: ROOT,
    branch: 'main',
    files: Object.keys(server.disk).map((file) => ({
      file,
      status: 'modified',
      added: 1,
      removed: 1,
    })),
  }),
  readPatch: async () => ({ patch: server.whole }),
  request: async (make: (id: string) => ClientMessage, reply: string) => {
    const message = make('q')
    if (server.mute && reply === 'chat.seenFiles') return { type: reply, id: 'q' }
    if (message.type === 'chat.seen') {
      const seen = seenIn(message.chat)
      if (server.asked) await new Promise<void>((go) => server.asked!.push(go))
      return { type: reply, id: 'q', files: message.paths.map((path) => told(path, seen)) }
    }
    if (message.type === 'chat.markSeen') {
      const seen = seenIn(message.chat)
      const undo = `u${Object.keys(server.undos).length}`
      const before = message.undo === undefined ? undefined : server.undos[message.undo]
      if (!before) server.undos[undo] = { ...seen }
      for (const one of message.seen) if (server.disk[one.path] === one.id) seen[one.path] = one.id
      for (const path of message.unseen) {
        delete seen[path]
        if (before?.[path] !== undefined) seen[path] = before[path]
      }
      const named = [...message.seen.map((one) => one.path), ...message.unseen]
      const files = named.map((path) => told(path, seen))
      if (server.held) await new Promise<void>((go) => server.held!.push(go))
      return { type: reply, id: 'q', files, ...(before ? {} : { undo }) }
    }
    if (reply === 'chat.review') return { type: reply, id: 'q', files: server.hunks }
    if (message.type === 'chat.since' && server.lost) return new Promise(() => {})
    if (message.type === 'chat.since') return { type: reply, id: 'q', patch: server.since }
    return { type: reply, id: 'q', files: [] }
  },
}))
vi.mock('../chat/store', async () => {
  const { useSyncExternalStore } = await import('react')
  const follow = (follower: () => void) => {
    chat.followers.add(follower)
    return () => chat.followers.delete(follower)
  }
  return {
    useCurrentChat: () => useSyncExternalStore(follow, () => chat.current),
    useSummary: (id: string | null) =>
      id ? { id, cwd: ROOT, title: 'A chat', state: 'idle' } : null,
    useChatInfo: () => null,
    chatNow: () => ({ data: { items: server.items } }),
    sendMessage: () => 'c1',
  }
})
vi.mock('../workspace', () => ({
  useWorkspace: () => ({}),
  projectOf: () => ({ id: '', name: '', path: '', opened: false }),
  openFolder: async () => {},
  placeName: (path: string) => path,
}))
vi.mock('../flip', () => ({ snapshot: () => null, play: () => {} }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../Tip', () => ({ Tip: () => null }))

const { ChangesPane } = await import('./Changes')
const { among, turnFiles } = await import('../features/review/seen')

const file = (path: string) => ({ path, added: 1, removed: 0 })

let root: Root
let place: HTMLDivElement
let clock = 0
const settle = (ms = 0) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)))
const $$ = (selector: string) => [...place.querySelectorAll<HTMLElement>(selector)]
const listed = () => $$('.yl-chg__name').map((one) => one.textContent)
const lines = () => $$('.yl-diff__text').map((one) => one.textContent)
const press = async (words: string) => {
  const target = $$('button').find(
    (one) => one.textContent === words || one.getAttribute('aria-label') === words,
  )
  if (!target) throw new Error(`no button ${words}`)
  await act(async () => target.click())
  await settle()
}
const scope = async (name: string) => {
  await act(async () =>
    $$('[role="radio"]')
      .find((o) => o.textContent!.startsWith(name))!
      .click(),
  )
  await settle()
}
/** Those that can be chosen, not ones on their way out. */
const scopes = () =>
  $$('[role="radio"]')
    .filter((one) => !one.closest('[inert]'))
    .map((one) => one.textContent)
/** Opens or closes a file's row; `after`: how long it stood. */
const row = async (name: string, after = 0) => {
  clock += after
  await act(async () =>
    $$('.yl-chg__row')
      .find((one) => one.querySelector('.yl-chg__name')?.textContent === name)!
      .click(),
  )
  await settle()
}

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  server.disk = { 'a.ts': 'a1', 'b.ts': 'b1', 'lib/c.ts': 'c1' }
  server.seen = {}
  server.others = {}
  server.undos = {}
  server.mute = false
  server.held = null
  server.asked = null
  server.lost = false
  server.items = []
  server.hunks = []
  server.since = '@@ -1,1 +1,1 @@\n-seen\n+since\n'
  server.whole = '@@ -1,2 +1,2 @@\n one\n-old\n+whole\n'
  chat.current = 'c1'
  localStorage.clear()
  place = document.createElement('div')
  document.body.append(place)
  root = createRoot(place)
})
afterEach(async () => {
  await act(async () => root.unmount())
  place.remove()
  vi.restoreAllMocks()
})
const draw = async () => {
  await act(async () => root.render(<ChangesPane active close={() => {}} open={() => {}} />))
  await settle()
  await settle()
}
const turnTo = async (id: string) => {
  chat.current = id
  await act(async () => chat.followers.forEach((follower) => follower()))
  await settle()
}
/** Holds what waits for a closed diff to fold until it is let go, however slow the computer is. */
const holdFolds = () => {
  const start = window.setTimeout
  const waiting: (() => void)[] = []
  vi.spyOn(window, 'setTimeout').mockImplementation(((run: () => void, ms?: number) =>
    ms === 240 ? waiting.push(run) : start(run, ms)) as typeof window.setTimeout)
  return async () => {
    await act(async () => waiting.splice(0).forEach((run) => run()))
    await settle()
  }
}
/** What has the keyboard's focus, by its words. */
const focused = () =>
  document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent
const rowButton = (name: string) =>
  $$('.yl-chg__row').find((one) => one.querySelector('.yl-chg__name')?.textContent === name)!

describe('New', () => {
  it('lists what was not looked at, and a diff read and closed leaves it', async () => {
    server.seen = { 'b.ts': 'b1' }
    await draw()
    expect(scopes()).toEqual(['New2', 'This turn0', 'All3'])
    expect(listed()).toEqual(['a.ts', 'c.ts'])
    await row('a.ts')
    await row('a.ts', 2500)
    await settle(300)
    expect(server.seen).toEqual({ 'b.ts': 'b1', 'a.ts': 'a1' })
    expect(listed()).toEqual(['c.ts'])
    expect(scopes()[0]).toBe('New1')
  })

  it('does not take a diff that only flashed by for read', async () => {
    await draw()
    await row('a.ts')
    await row('a.ts', 400)
    await settle(300)
    expect(server.seen).toEqual({})
    expect(listed()).toHaveLength(3)
  })

  it('opens a file that changed again on what is new in it, with the whole diff at hand', async () => {
    server.seen = { 'a.ts': 'a0', 'b.ts': 'b1', 'lib/c.ts': 'c1' }
    await draw()
    expect(listed()).toEqual(['a.ts'])
    await row('a.ts')
    expect(lines()).toEqual(['Line 1', 'seen', 'since'])
    expect(place.textContent).toContain('New since you looked')
    await press('Show all')
    expect(lines()).toEqual(['Lines 1–2', 'one', 'old', 'whole'])
    await press('Only what’s new')
    expect(lines()).toEqual(['Line 1', 'seen', 'since'])
  })

  it('shows the whole diff when what is new in it never comes', async () => {
    server.seen = { 'a.ts': 'a0' }
    server.lost = true
    await draw()
    await row('a.ts')
    expect(lines()).toEqual([])
    await settle(3200)
    expect(lines()).toEqual(['Lines 1–2', 'one', 'old', 'whole'])
  })

  it('is cleared at once, says so, and can be taken back', async () => {
    await draw()
    await press('Mark all seen')
    expect(place.textContent).toContain('Marked 3 files as seen')
    expect(place.textContent).toContain('Nothing new')
    expect(Object.keys(server.seen)).toHaveLength(3)
    await press('Undo')
    expect(server.seen).toEqual({})
    expect(listed()).toHaveLength(3)
  })

  it('taken back, still knows what is new in a file that had changed again', async () => {
    server.seen = { 'a.ts': 'a0' }
    await draw()
    await press('Mark all seen')
    expect(server.seen).toMatchObject({ 'a.ts': 'a1', 'b.ts': 'b1' })
    await press('Undo')
    expect(server.seen).toEqual({ 'a.ts': 'a0' })
    await row('a.ts')
    expect(lines()).toEqual(['Line 1', 'seen', 'since'])
  })

  it('takes a mark back also while the server is still noting it', async () => {
    server.seen = { 'a.ts': 'a0' }
    await draw()
    server.held = []
    await press('Mark all seen')
    await press('Undo')
    expect(listed()).toHaveLength(3)
    const held = server.held
    server.held = null
    await act(async () => held.forEach((go) => go()))
    await settle()
    expect(server.seen).toEqual({ 'a.ts': 'a0' })
    expect(listed()).toHaveLength(3)
  })

  it('keeps a file that was written again while its diff was folding', async () => {
    await draw()
    const folded = holdFolds()
    await row('a.ts')
    await row('a.ts', 2500)
    // The agent writes it, and the folder is looked at again, before the row has left.
    server.disk = { ...server.disk, 'a.ts': 'a2', 'd.ts': 'd1' }
    await act(async () => window.dispatchEvent(new Event('focus')))
    await settle()
    await settle()
    expect(listed()).toEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts'])
    await folded()
    expect(server.seen).toEqual({})
    expect(listed()).toEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts'])
  })

  it('marks a closed diff in the chat it was read in, not in the one shown by then', async () => {
    await draw()
    const folded = holdFolds()
    await row('a.ts')
    await row('a.ts', 2500)
    await turnTo('c2')
    await folded()
    expect(server.seen).toEqual({ 'a.ts': 'a1' })
    expect(server.others['c2'] ?? {}).toEqual({})
    expect(listed()).toEqual(['a.ts', 'b.ts', 'c.ts'])
  })

  it('stands as it was when its chat is back, until it is told anew', async () => {
    server.seen = { 'a.ts': 'a1' }
    await draw()
    expect(listed()).toEqual(['b.ts', 'c.ts'])
    await turnTo('c2')
    expect(listed()).toEqual(['a.ts', 'b.ts', 'c.ts'])
    // Looked at meanwhile, in another window; the server takes its time to say so.
    server.seen = { 'a.ts': 'a1', 'b.ts': 'b1' }
    server.asked = []
    await turnTo('c1')
    expect($$('.yl-skel')).toHaveLength(0)
    expect(listed()).toEqual(['b.ts', 'c.ts'])
    const answers = server.asked
    server.asked = null
    await act(async () => answers.forEach((go) => go()))
    await settle()
    expect(listed()).toEqual(['c.ts'])
  })

  it('leaves another chat’s list alone when the answer to a mark comes late', async () => {
    await draw()
    server.held = []
    await press('Mark all seen')
    await turnTo('c2')
    expect(listed()).toHaveLength(3)
    const held = server.held
    server.held = null
    await act(async () => held.forEach((go) => go()))
    await settle()
    expect(listed()).toHaveLength(3)
  })

  it('offers to undo a file only over all of its changes', async () => {
    server.seen = { 'a.ts': 'a0' }
    server.hunks = [
      {
        path: 'a.ts',
        status: 'modified',
        binary: false,
        hunks: [{ id: 'h1', header: '@@ -1,2 +1,2 @@' }],
      },
    ]
    const offered = () =>
      $$('.f-hunk-file button, .f-hunk-acts button').map((one) => one.textContent)
    await draw()
    await row('a.ts')
    expect(lines()).toEqual(['Line 1', 'seen', 'since'])
    expect(offered()).toEqual(['Mark seen', 'Show all'])
    await press('Show all')
    expect(offered()).toEqual(['Mark seen', 'Keep file', 'Undo file', 'Only what’s new'])
  })

  it('hands the keyboard on to the next file as one that was read leaves', async () => {
    await draw()
    const folded = holdFolds()
    rowButton('b.ts').focus()
    await row('b.ts')
    await row('b.ts', 2500)
    expect(document.activeElement).toBe(rowButton('b.ts'))
    await folded()
    expect(listed()).toEqual(['a.ts', 'c.ts'])
    expect(document.activeElement).toBe(rowButton('c.ts'))

    // The last of the list: the one before it. Its own button goes with it, too.
    await row('c.ts')
    $$('button')
      .find((one) => one.textContent === 'Mark seen')!
      .focus()
    await press('Mark seen')
    expect(document.activeElement).toBe(rowButton('c.ts'))
    await folded()
    expect(document.activeElement).toBe(rowButton('a.ts'))

    // None left: the choice of list.
    await row('a.ts')
    await row('a.ts', 2500)
    await folded()
    expect(listed()).toEqual([])
    expect(focused()).toBe('New0')
  })

  it('leaves the focus where it is when a file read by mouse leaves', async () => {
    await draw()
    const folded = holdFolds()
    await row('a.ts')
    await row('a.ts', 2500)
    rowButton('c.ts').focus()
    await folded()
    expect(document.activeElement).toBe(rowButton('c.ts'))
  })

  it('keeps the keyboard’s place as everything is marked and taken back', async () => {
    await draw()
    $$('[aria-label="Mark all seen"]')[0]!.focus()
    await press('Mark all seen')
    expect(focused()).toBe('Undo')
    await press('Undo')
    expect(focused()).toBe('New3')
  })
})

describe('a comment on a line', () => {
  const type = async (text: string) => {
    const field = $$('.f-review-box textarea')[0] as HTMLTextAreaElement
    const proto = Object.getPrototypeOf(field) as object
    await act(async () => {
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  /** The line the open box, or a kept comment, stands under. */
  const over = (selector: string) =>
    $$(selector)[0]?.previousElementSibling?.querySelector('.yl-diff__text')?.textContent
  const quoted = () => $$('.f-review-where').map((one) => one.textContent)

  beforeEach(() => {
    server.seen = { 'a.ts': 'a0' }
    // What was seen: one, whole, gone. What is there now: one, whole, since.
    server.since = '@@ -2,2 +2,2 @@\n whole\n-gone\n+since\n'
    server.whole = '@@ -1,3 +1,3 @@\n one\n-old\n-older\n+whole\n+since\n'
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
  })

  it('stays with its line when the whole diff is shown', async () => {
    await draw()
    await row('a.ts')
    await press('Comment on line 3')
    // The removed line and the new one are both a line 3; the first is the removed one.
    await press('Cancel')
    await act(async () => $$('.f-review-n').at(-1)!.click())
    await type('Say since when')
    expect(over('.f-review-box')).toBe('since')
    await press('Show all')
    expect(over('.f-review-box')).toBe('since')
    expect(quoted()).toEqual(['Line 3'])
    await press('Comment')
    expect(over('.f-review-card')).toBe('since')
    const kept = JSON.parse(localStorage.getItem('yolren.review')!)
    expect(kept.c1.comments).toMatchObject([
      { file: 'a.ts', text: 'Say since when', lines: [{ kind: 'add', n: 3, text: 'since' }] },
    ])
    await press('Only what’s new')
    expect(over('.f-review-card')).toBe('since')
  })

  it('keeps its words and its line when that line is not drawn, and is not put under another', async () => {
    await draw()
    await row('a.ts')
    await press('Comment on line 3')
    await type('Why is this gone?')
    expect(over('.f-review-box')).toBe('gone')
    // Line 3 before the chat was another one ("older").
    await press('Show all')
    expect(($$('.f-review-box textarea')[0] as HTMLTextAreaElement).value).toBe('Why is this gone?')
    expect($$('.f-review-box')[0]!.nextElementSibling).toBeNull()
    expect(quoted()).toEqual(['Removed line 3'])
    await press('Comment')
    expect($$('.f-review-card')[0]!.nextElementSibling).toBeNull()
    const kept = JSON.parse(localStorage.getItem('yolren.review')!)
    expect(kept.c1.comments[0].lines).toEqual([{ kind: 'del', n: 3, text: 'gone' }])
    await press('Only what’s new')
    expect(over('.f-review-card')).toBe('gone')
  })
})

describe('the other lists', () => {
  it('This turn has the files of the newest turn alone', async () => {
    server.items = [
      { id: 't1', kind: 'turn', state: 'done', ms: 1, files: [file('E:/work/site/a.ts')] },
      { id: 't2', kind: 'turn', state: 'done', ms: 1, files: [file('lib/c.ts')] },
    ]
    await draw()
    await scope('This turn')
    expect(listed()).toEqual(['c.ts'])
  })

  it('All has every file, the seen ones marked, and one can be made new again', async () => {
    server.seen = { 'b.ts': 'b1' }
    await draw()
    await scope('All')
    expect(listed()).toEqual(['a.ts', 'b.ts', 'c.ts'])
    expect($$('.yl-chg[data-seen]')).toHaveLength(1)
    await row('b.ts')
    await press('Mark as new')
    expect(server.seen).toEqual({})
    expect(scopes()[0]).toBe('New3')
  })

  it('lists everything, with nothing to choose, where it cannot be told', async () => {
    server.mute = true
    await draw()
    expect(scopes()).toEqual([])
    expect(listed()).toHaveLength(3)
  })
})

describe('the files of a turn', () => {
  const edit = (id: string, path: string): ChatItem => ({
    id,
    kind: 'tool',
    tool: 'edit',
    name: 'edit',
    title: 'Edited',
    state: 'done',
    file: file(path),
  })
  const ended: ChatItem = { id: 'e', kind: 'turn', state: 'done', ms: 1, files: [file('old.ts')] }
  const said = (id: string, queued = false): ChatItem => ({
    id,
    kind: 'user',
    at: 1,
    parts: [{ text: 'Go on' }],
    queued,
  })

  it('are those of the turn at work, else of the one that ended last', () => {
    const paths = (items: ChatItem[]) => turnFiles(items).map((one) => one.path)
    expect(paths([ended])).toEqual(['old.ts'])
    expect(paths([ended, said('u1', true)])).toEqual(['old.ts'])
    expect(paths([ended, said('u2')])).toEqual([])
    expect(paths([ended, said('u2'), edit('x', 'new.ts')])).toEqual(['new.ts'])
    expect(paths([])).toEqual([])
    // A note after the turn (a message that couldn't be sent, say) is no turn.
    const note: ChatItem = { id: 'n', kind: 'notice', text: 'Not sent', tone: 'warn' }
    const recap: ChatItem = { id: 'w', kind: 'wrap', recap: 'Done' }
    expect(paths([ended, note])).toEqual(['old.ts'])
    expect(paths([ended, recap, note, said('u1', true)])).toEqual(['old.ts'])
    expect(paths([ended, said('u2'), edit('x', 'new.ts'), note])).toEqual(['new.ts'])
  })

  it('are found among the folder’s, from a folder inside the repository too', () => {
    const isIn = among(['src/a.ts', 'E:\\Work\\site\\b.ts'], 'E:/work', 'e:\\work\\site')
    expect(isIn('site/src/a.ts')).toBe(true)
    expect(isIn('site/b.ts')).toBe(true)
    expect(isIn('src/a.ts')).toBe(false)
    const there = among(['/home/me/site/A.ts'], '/home/me/site', '/home/me/site')
    expect(there('A.ts')).toBe(true)
    expect(there('a.ts')).toBe(false)
  })
})
