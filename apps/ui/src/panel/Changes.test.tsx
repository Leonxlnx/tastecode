// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClientMessage } from '@yolren/contracts'
import type { Changes, Done, Patch } from '../host'

const FOLDER = 'E:/work/notes'
const NO_REPO: Changes = { repo: false, root: FOLDER, branch: null, files: [] }
const STARTED: Changes = {
  repo: true,
  root: FOLDER,
  branch: 'main',
  files: [{ file: 'todo.md', status: 'untracked', added: 3, removed: 0 }],
}

/** What the host answers: the folder's changes, and how starting a repository goes. */
const answers = {
  changes: NO_REPO as Changes,
  start: { ok: true } as Done,
  patch: '' as string,
  nothing: undefined as Patch['nothing'],
  /** The diff was longer than is read. */
  cut: false,
  /** The files of the chat's review, with their hunks. */
  review: undefined as unknown,
}
/** Set: git takes until this is done to answer. */
const hold: { wait?: (() => Promise<void>) | undefined } = {}
const started: string[] = []
/** The folders Changes read, and the chat's own checkout when it has one. */
const read: string[] = []
const chat: { checkout?: string } = {}

/** The server is there: what Changes lists can be committed. */
const desktop = vi.hoisted(() => ({ engine: false, available: true }))
vi.mock('../host', () => ({
  host: desktop,
  readChanges: async (path: string) => {
    read.push(path)
    await hold.wait?.()
    return answers.changes
  },
  readPatch: async (): Promise<Patch> => ({
    patch: answers.patch,
    ...(answers.cut ? { truncated: true } : {}),
    ...(answers.nothing ? { nothing: answers.nothing } : {}),
  }),
  request: async (make: (id: string) => ClientMessage) => {
    const { type } = make('ask')
    if (type === 'repo.draft') return { message: 'fix: keep the thing' }
    return type === 'chat.diff' ? { files: answers.review } : {}
  },
  startRepository: async (path: string) => {
    started.push(path)
    if (answers.start.ok) answers.changes = STARTED
    return answers.start
  },
}))
vi.mock('../chat/store', () => ({
  useCurrentChat: () => 'c1',
  useSummary: (id: string | null) =>
    id ? { id, cwd: FOLDER, title: 'A chat', state: 'idle', ...chat } : null,
  useChatInfo: () => null,
  chatNow: () => ({ data: null }),
  sendMessage: () => 'c1',
}))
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
const { footOf, forgetFeet } = await import('../features/commit/foot')

let root: Root
let place: HTMLDivElement
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
const text = () => place.textContent ?? ''
const button = (words: string) =>
  [...place.querySelectorAll('button')].find((one) => one.textContent === words)
const draw = async () => {
  await act(async () => root.render(<ChangesPane active close={() => {}} open={() => {}} />))
  await settle()
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  desktop.engine = false
  answers.changes = NO_REPO
  answers.start = { ok: true }
  answers.patch = ''
  answers.nothing = undefined
  answers.cut = false
  answers.review = undefined
  started.length = 0
  read.length = 0
  delete chat.checkout
  hold.wait = undefined
  place = document.createElement('div')
  document.body.append(place)
  root = createRoot(place)
})
afterEach(async () => {
  await act(async () => root.unmount())
  place.remove()
})

describe('Changes in a folder git cannot read', () => {
  it('says git is not installed, with the line that installs it, and offers no repository', async () => {
    answers.changes = { ...NO_REPO, git: 'missing' }
    await draw()
    expect(text()).toContain('Git isn’t installed')
    const line = place.querySelector('code')?.textContent
    expect(line).toBe(
      navigator.userAgent.includes('Mac') ? 'xcode-select --install' : 'winget install Git.Git',
    )
    expect(text()).not.toContain('Not a git repository')
    expect(button('Start a repository here')).toBeUndefined()
    answers.changes = STARTED
    await act(async () => button('Check again')!.click())
    await settle()
    expect(place.querySelector('.yl-chg__name')?.textContent).toBe('todo.md')
  })

  it('says how a folder of another user can be read, and tries again when asked', async () => {
    const error = "fatal: detected dubious ownership in repository at 'E:/work/notes'"
    answers.changes = { ...NO_REPO, git: 'failed', error }
    await draw()
    expect(text()).not.toContain('dubious')
    expect(place.querySelector('code')?.textContent).toBe(
      'git config --global --add safe.directory "E:/work/notes"',
    )
    answers.changes = { ...answers.changes, error: 'fatal: bad object HEAD' }
    await act(async () => button('Try again')!.click())
    await settle()
    expect(place.querySelector('.yl-empty__detail')?.textContent).toBe('bad object HEAD')
  })

  it('starts a repository in a folder that has none, then lists its files', async () => {
    await draw()
    expect(text()).toContain('Not a git repository')
    await act(async () => button('Start a repository here')!.click())
    await settle()
    expect(started).toEqual([FOLDER])
    expect(text()).not.toContain('Not a git repository')
    expect(place.querySelector('.yl-chg__name')?.textContent).toBe('todo.md')
    expect(place.querySelector('.yl-chg__letter')?.textContent).toBe('U')
  })

  it('shows why a repository could not be started, and stays as it was', async () => {
    answers.start = { ok: false, error: 'Permission denied' }
    await draw()
    await act(async () => button('Start a repository here')!.click())
    await settle()
    expect(started).toEqual([FOLDER])
    expect(text()).toContain('Not a git repository')
    expect(text()).toContain('Permission denied')
  })
})

describe('Changes while git gives no answer', () => {
  const SILENT: Changes = { ...NO_REPO, git: 'failed' }
  const look = async () => {
    await act(async () => window.dispatchEvent(new Event('focus')))
    await settle()
    await settle()
  }

  it('never says that everything is committed, or that there is no repository', async () => {
    answers.changes = SILENT
    await draw()
    expect(text()).toContain('Git couldn’t read the changes')
    expect(text()).not.toContain('No changes')
    expect(text()).not.toContain('Not a git repository')
    answers.changes = { ...SILENT, error: 'detected dubious ownership' }
    await look()
    expect(text()).toContain('detected dubious ownership')
    answers.changes = STARTED
    await look()
    expect(text()).not.toContain('Git couldn’t read the changes')
    expect(place.querySelector('.yl-chg__name')?.textContent).toBe('todo.md')
  })

  it('keeps the list it had, and says that it is not up to date', async () => {
    answers.changes = STARTED
    await draw()
    answers.changes = SILENT
    await look()
    expect(place.querySelector('.yl-chg__name')?.textContent).toBe('todo.md')
    expect(text()).toContain('Git couldn’t read the changes')
  })

  it('never has two looks at a folder under way at once', async () => {
    let answer = () => {}
    hold.wait = () => new Promise<void>((resolve) => (answer = resolve))
    await draw()
    await look()
    await look()
    expect(read).toHaveLength(1)
    // What came in the meantime is asked once more, at once.
    hold.wait = undefined
    answer()
    await settle()
    await settle()
    await settle()
    expect(read).toHaveLength(2)
  })
})

describe('Changes of a chat with its own checkout', () => {
  it('lists the checkout, never the project folder', async () => {
    chat.checkout = 'E:/checkouts/c1/notes'
    await draw()
    expect(read.length).toBeGreaterThan(0)
    expect(new Set(read)).toEqual(new Set(['E:/checkouts/c1/notes']))
  })

  it('lists the project folder for a chat that works there', async () => {
    await draw()
    expect(new Set(read)).toEqual(new Set([FOLDER]))
  })
})

describe('A diff without lines', () => {
  it.each([
    ['renamed', 'Renamed from old.md. No lines changed.'],
    ['empty', 'An empty file'],
    ['mode', 'Only its permissions changed.'],
    ['unread', 'Couldn’t read this file’s changes.'],
  ] as const)('says so for %s, and does not look as if it still loads', async (nothing, words) => {
    const change = { file: 'new.md', from: 'old.md', status: 'renamed', added: 0, removed: 0 }
    answers.changes = { ...STARTED, files: [change as Changes['files'][number]] }
    answers.nothing = nothing
    await draw()
    await act(async () => place.querySelector<HTMLButtonElement>('.yl-chg__row')!.click())
    await settle()
    expect(text()).toContain(words)
    expect(place.querySelector('[aria-busy]')).toBeNull()
  })
})

it('groups the digits of a large rest, as it does in its count', async () => {
  const file = (_: unknown, i: number) =>
    ({ file: `photo-${i}.png`, status: 'untracked', added: 1, removed: 0 }) as const
  answers.changes = { ...STARTED, files: Array.from({ length: 1500 }, file) }
  await draw()
  expect(text()).toContain('1,500 files')
  expect(button('Show 1,100 more')).toBeDefined()
})

it('says that the rest is too long, also where few lines came', async () => {
  // A bundled file is one line: what is cut off are its characters, not its lines.
  answers.changes = STARTED
  answers.patch = '@@ -1 +1 @@\n-short'
  answers.cut = true
  await draw()
  await act(async () => place.querySelector<HTMLButtonElement>('.yl-chg__row')!.click())
  await settle()
  expect(text()).toContain('The rest is too long to show.')
})

describe('back in a folder', () => {
  const lines = () => [...place.querySelectorAll('.yl-diff__text')].map((one) => one.textContent)

  it('has its list and its open diff at once, before git has answered again', async () => {
    answers.changes = STARTED
    answers.patch = '@@ -1 +1 @@\n-old\n+new\n'
    await draw()
    await act(async () => place.querySelector<HTMLButtonElement>('.yl-chg__row')!.click())
    await settle()
    chat.checkout = 'E:/checkouts/c1/notes'
    answers.changes = { ...STARTED, files: [{ ...STARTED.files[0]!, file: 'other.md' }] }
    await draw()
    expect(text()).toContain('other.md')
    // Git takes its time.
    let answer = () => {}
    hold.wait = () => new Promise<void>((done) => (answer = done))
    delete chat.checkout
    await draw()
    expect(text()).toContain('todo.md')
    expect(text()).not.toContain('other.md')
    expect(lines()).toContain('new')
    // What changed there meanwhile comes with its answer.
    answers.changes = { ...STARTED, files: [{ ...STARTED.files[0]!, file: 'later.md' }] }
    hold.wait = undefined
    answer()
    await settle()
    await settle()
    expect(text()).toContain('later.md')
    expect(text()).not.toContain('todo.md')
  })
})

describe('A diff edited outside the app', () => {
  const ONE: Changes = {
    repo: true,
    root: FOLDER,
    branch: 'main',
    files: [{ file: 'notes.md', status: 'modified', added: 1, removed: 1 }],
  }
  const diffText = () =>
    [...place.querySelectorAll('.yl-diff__text')].map((line) => line.textContent).join('\n')

  it('shows the lines on disk when an edit keeps the +/- counts', async () => {
    answers.changes = ONE
    answers.patch = '@@ -1 +1 @@\n-old line\n+the agnet wrote this\n'
    await draw()
    await act(async () => place.querySelector<HTMLButtonElement>('.yl-chg__row')!.click())
    await settle()
    expect(diffText()).toContain('the agnet wrote this')
    // Fixed in an editor: still +1 −1, so the folder's list reads exactly as before.
    answers.patch = '@@ -1 +1 @@\n-old line\n+the agent wrote this\n'
    await act(async () => window.dispatchEvent(new Event('focus')))
    await settle()
    await settle()
    expect(diffText()).toContain('the agent wrote this')
    expect(diffText()).not.toContain('the agnet wrote this')
  })
})

it('leaves files out of the commit, one by one or all that is listed', async () => {
  desktop.engine = true
  const files = ['a.ts', 'b.ts'].map((file) => ({ ...STARTED.files[0]!, file }))
  answers.changes = { ...STARTED, files }
  await draw()
  const picks = () => [...place.querySelectorAll<HTMLElement>('.yl-chg [role=checkbox]')]
  const ticked = () => picks().map((one) => one.getAttribute('aria-checked'))
  const press = (one: HTMLElement) => act(async () => one.click())
  expect(ticked()).toEqual(['true', 'true'])
  await press(picks()[0]!)
  expect(ticked()).toEqual(['false', 'true'])
  expect(button('Commit 1 of 2')).toBeDefined()
  // Ticking says nothing about opening the file.
  expect(place.querySelector('.yl-chg__row')?.getAttribute('aria-expanded')).toBe('false')
  await press(picks()[0]!)
  expect(button('Commit 2 files')).toBeDefined()
})

it('takes hunks out of the commit one by one, and the file with the last of them', async () => {
  desktop.engine = true
  const two = '@@ -1,1 +1,1 @@\n-a\n+b\n@@ -20,1 +20,1 @@\n-c\n+d\n'
  const hunk = (id: string, header: string) => ({ id, header, added: 1, removed: 1 })
  answers.review = [
    {
      path: 'a.ts',
      status: 'modified',
      binary: false,
      hunks: [hunk('h1', '@@ -1,1 +1,1 @@'), hunk('h2', '@@ -20,1 +20,1 @@')],
    },
  ]
  answers.changes = { ...STARTED, files: [{ ...STARTED.files[0]!, file: 'a.ts' }] }
  answers.patch = two
  await draw()
  await act(async () => place.querySelector<HTMLElement>('.yl-chg__row')!.click())
  await act(async () => undefined)
  const boxes = (where: string) => [...place.querySelectorAll<HTMLElement>(`${where} .f-pick`)]
  const ticks = (where: string) => boxes(where).map((one) => one.getAttribute('aria-checked'))
  const press = (one: HTMLElement) => act(async () => one.click())
  expect(ticks('.yl-diff')).toEqual(['true', 'true'])
  await press(boxes('.yl-diff')[1]!)
  expect(ticks('.yl-diff')).toEqual(['true', 'false'])
  expect(ticks('.yl-chg')[0]).toBe('mixed')
  expect(button('Commit selected')).toBeDefined()
  await press(boxes('.yl-diff')[0]!)
  expect(ticks('.yl-chg')).toEqual(['false', 'false', 'false'])
  await press(boxes('.yl-diff')[0]!)
  expect(ticks('.yl-chg')).toEqual(['mixed', 'true', 'false'])
})

it('keeps what was left out while a chat in another folder is looked at', async () => {
  desktop.engine = true
  localStorage.clear()
  forgetFeet()
  const file = (name: string) => ({ ...STARTED.files[0]!, file: name })
  const reviewed = (ids: string[]) => [
    {
      path: 'a.ts',
      status: 'modified',
      binary: false,
      hunks: ids.map((id, n) => ({
        id,
        header: `@@ -${n * 19 + 1},1 +${n * 19 + 1},1 @@`,
        added: 1,
        removed: 1,
      })),
    },
  ]
  const openDiff = async () => {
    await act(async () => place.querySelector<HTMLElement>('.yl-chg__row')!.click())
    await settle()
  }
  const press = (selector: string) =>
    act(async () => [...place.querySelectorAll<HTMLElement>(selector)].at(-1)!.click())
  answers.patch = '@@ -1,1 +1,1 @@\n-a\n+b\n@@ -20,1 +20,1 @@\n-c\n+d\n'
  answers.changes = { ...STARTED, files: [file('a.ts'), file('b.ts')] }
  answers.review = reviewed(['h1', 'h2'])
  await draw()
  await press('.yl-chg [role=checkbox]')
  await openDiff()
  await press('.yl-diff .f-pick')
  const left = { out: ['b.ts'], parts: { 'a.ts': ['h2'] } }
  expect(footOf(FOLDER)).toMatchObject(left)
  // The same file in another copy of the project, its diff open, and no b.ts there.
  chat.checkout = 'E:/checkouts/c1/notes'
  answers.changes = { ...STARTED, files: [file('a.ts')] }
  answers.review = reviewed(['x1', 'x2'])
  await draw()
  await openDiff()
  expect(footOf(FOLDER)).toMatchObject(left)
  delete chat.checkout
  answers.changes = { ...STARTED, files: [file('a.ts'), file('b.ts')] }
  answers.review = reviewed(['h1', 'h2'])
  await draw()
  expect(footOf(FOLDER)).toMatchObject(left)
})

it('a drafted message outlives a switch to a window tab whose Changes has an older list', async () => {
  desktop.engine = true
  answers.changes = STARTED
  const tabs = async (front: 'first' | 'second') => {
    await act(async () =>
      root.render(
        ['first', 'second'].map((key) => (
          <section key={key} id={key}>
            <ChangesPane active={key === front} close={() => {}} open={() => {}} />
          </section>
        )),
      ),
    )
    await settle()
  }
  const message = () => place.querySelector<HTMLTextAreaElement>('#second textarea')!.value
  await tabs('first')
  answers.changes = { ...STARTED, files: [{ ...STARTED.files[0]!, added: 4 }] }
  await tabs('second')
  await act(async () =>
    place.querySelector<HTMLElement>('#second [aria-label="Draft a message"]')!.click(),
  )
  await settle()
  expect(message()).toBe('fix: keep the thing')
  await tabs('first')
  expect(message()).toBe('fix: keep the thing')
  // The changes moved on: now it goes.
  answers.changes = STARTED
  await act(async () => window.dispatchEvent(new Event('focus')))
  await settle()
  expect(message()).toBe('')
})

it('a drafted message outlives a switch to a chat in another folder', async () => {
  desktop.engine = true
  answers.changes = STARTED
  await draw()
  await act(async () => place.querySelector<HTMLElement>('[aria-label="Draft a message"]')!.click())
  await settle()
  const message = () => place.querySelector<HTMLTextAreaElement>('textarea')?.value
  expect(message()).toBe('fix: keep the thing')
  chat.checkout = 'E:/checkouts/c1/notes'
  answers.changes = { ...STARTED, files: [{ ...STARTED.files[0]!, added: 9 }] }
  await draw()
  expect(message()).toBe('')
  // Back: the other folder's list still stands for a moment, and says nothing about this one.
  delete chat.checkout
  answers.changes = STARTED
  await draw()
  expect(message()).toBe('fix: keep the thing')
})
