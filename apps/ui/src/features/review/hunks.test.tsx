// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClientMessage, ReviewFile } from '@yolren/contracts'
import type { Changes } from '../../host'

const CHANGES: Changes = {
  repo: true,
  root: 'E:/work/app',
  branch: 'feature',
  files: [{ file: 'src/app.ts', status: 'modified', added: 3, removed: 3 }],
}
// Three hunks, as the host's diff draws them; the second has a function name after its numbers.
const PATCH = [
  '@@ -3,1 +3,1 @@',
  '-one',
  '+first edit',
  '@@ -20,1 +20,1 @@ function middle() {',
  '-two',
  '+second edit',
  '@@ -37 +37 @@',
  '-three',
  '+third edit',
].join('\n')
/** What the server says of the file's hunks; a test can mark one kept. */
const server = {
  file: (): ReviewFile => ({
    path: 'src/app.ts',
    status: 'modified',
    binary: false,
    hunks: [
      { id: 'h1', header: '@@ -3 +3 @@' },
      { id: 'h2', header: '@@ -20 +20 @@ function middle() {', ...server.second },
      { id: 'h3', header: '@@ -37 +37 @@' },
    ],
  }),
  second: {} as { decision?: 'accept' },
  answer: { ok: true, undo: 'u-1' } as { ok: boolean; undo?: string; error?: string },
}
const sent: ClientMessage[] = []
const chat = { state: 'idle' }

vi.mock('../../host', () => ({
  host: { engine: true, available: true },
  readChanges: async () => CHANGES,
  readPatch: async () => ({ patch: PATCH }),
  request: async (make: (id: string) => ClientMessage, reply: string) => {
    const message = make('ask-1')
    sent.push(message)
    if (reply === 'chat.review') return { type: reply, id: 'ask-1', files: [server.file()] }
    return { type: reply, id: 'ask-1', files: [server.file()], ...server.answer }
  },
}))
vi.mock('../../chat/store', () => ({
  useCurrentChat: () => 'c1',
  useSummary: (id: string | null) =>
    id ? { id, cwd: CHANGES.root, title: 'A chat', state: chat.state } : null,
  useChat: () => ({ info: null }),
  sendMessage: () => 'c1',
}))
vi.mock('../../workspace', () => ({
  useWorkspace: () => ({}),
  projectOf: () => ({ id: '', name: '', path: '', opened: false }),
  openFolder: async () => {},
}))
vi.mock('../../flip', () => ({ snapshot: () => null, play: () => {} }))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Tip', () => ({ Tip: () => null }))

const { ChangesPane } = await import('../../panel/Changes')
const { HUNK_WORDS, hunkSpan, hunkWhere } = await import('./hunks')

let root: Root
let place: HTMLDivElement
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
const $$ = (selector: string) => [...place.querySelectorAll<HTMLElement>(selector)]
const buttons = (words: string) => $$('button').filter((one) => one.textContent === words)
const click = (target: HTMLElement | undefined) =>
  act(async () => {
    target!.click()
  })
const draw = async () => {
  await act(async () => root.render(<ChangesPane active close={() => {}} open={() => {}} />))
  await settle()
  await click(place.querySelector<HTMLElement>('.yl-chg__row')!)
  await settle()
}

beforeEach(() => {
  place = document.createElement('div')
  document.body.append(place)
  root = createRoot(place)
  sent.length = 0
  server.second = {}
  server.answer = { ok: true, undo: 'u-1' }
  chat.state = 'idle'
})

afterEach(async () => {
  await act(async () => root.unmount())
  place.remove()
})

describe('keeping or undoing a hunk in Changes', () => {
  it('matches the host’s headers to the server’s by their numbers', () => {
    expect(hunkSpan('@@ -37 +37 @@')).toBe(hunkSpan('@@ -37,1 +37,1 @@'))
    expect(hunkSpan('@@ -0,0 +1,3 @@')).toBe('0,0,1,3')
    expect(hunkSpan('not a header')).toBeNull()
    expect(hunkWhere('@@ -20,3 +20,3 @@ fn')).toBe('lines 20–22')
    expect(hunkWhere('@@ -1,2 +0,0 @@')).toBe('lines 1–2')
    expect(hunkWhere('@@ -0,0 +1 @@')).toBe('line 1')
  })

  it('gives each hunk Keep and Undo, and the file its own two', async () => {
    await draw()
    expect(buttons(HUNK_WORDS.keep)).toHaveLength(3)
    expect(buttons(HUNK_WORDS.undo)).toHaveLength(3)
    expect(buttons(HUNK_WORDS.keepFile)).toHaveLength(1)
    expect(buttons(HUNK_WORDS.undoFile)).toHaveLength(1)
  })

  it('undoes the second hunk only, says so, and puts it back', async () => {
    await draw()
    await click(buttons(HUNK_WORDS.undo)[1])
    await settle()
    expect(sent.at(-1)).toEqual({
      type: 'chat.reviewHunk',
      id: 'ask-1',
      chat: 'c1',
      path: 'src/app.ts',
      hunk: 'h2',
      decision: 'reject',
    })
    expect(place.textContent).toContain(HUNK_WORDS.undid('line 20', 'app.ts'))

    await click(buttons(HUNK_WORDS.putBack)[0])
    await settle()
    expect(sent.at(-1)).toEqual({ type: 'chat.undoReview', id: 'ask-1', chat: 'c1', undo: 'u-1' })
    expect(buttons(HUNK_WORDS.putBack)).toHaveLength(0)
  })

  it('says why when the server refused, and offers nothing to put back', async () => {
    server.answer = { ok: false, error: 'These files changed since. Nothing was undone.' }
    await draw()
    await click(buttons(HUNK_WORDS.undo)[0])
    await settle()
    expect(place.textContent).toContain('These files changed since. Nothing was undone.')
    expect(buttons(HUNK_WORDS.putBack)).toHaveLength(0)
  })

  it('folds a kept hunk to its header, counts it, and shows it again on Show', async () => {
    server.second = { decision: 'accept' }
    await draw()
    expect(place.textContent).not.toContain('second edit')
    expect(place.textContent).toContain(HUNK_WORDS.reviewed(1, 3))
    expect(buttons(HUNK_WORDS.keep)).toHaveLength(2)

    await click(buttons(HUNK_WORDS.show)[0])
    expect(place.textContent).toContain('second edit')
  })

  it('waits while the agent works: the actions are there but do nothing', async () => {
    chat.state = 'running'
    await draw()
    const undo = buttons(HUNK_WORDS.undo)[0] as HTMLButtonElement
    expect(undo.disabled).toBe(true)
    expect(undo.title).toBe(HUNK_WORDS.waits)
    const before = sent.length
    await click(undo)
    expect(sent.length).toBe(before)
  })
})
