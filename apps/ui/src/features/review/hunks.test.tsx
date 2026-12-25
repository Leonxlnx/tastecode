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
/** What the folder holds: all three edits, or one of them undone (by the server's actions). */
const folder = { undone: null as null | 'h1' | 'h2' | 'h3' }
// Three hunks, as the host's diff draws them; the second has a function name after its numbers.
const HUNKS = {
  h1: ['@@ -3,1 +3,1 @@', '-one', '+first edit'],
  h2: ['@@ -20,1 +20,1 @@ function middle() {', '-two', '+second edit'],
  h3: ['@@ -37 +37 @@', '-three', '+third edit'],
}
const patchNow = () =>
  Object.entries(HUNKS)
    .filter(([id]) => id !== folder.undone)
    .flatMap(([, lines]) => lines)
    .join('\n')
const changesNow = (): Changes => {
  const count = folder.undone ? 2 : 3
  return { ...CHANGES, files: [{ ...CHANGES.files[0]!, added: count, removed: count }] }
}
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
    ].filter((hunk) => hunk.id !== folder.undone),
  }),
  second: {} as { decision?: 'accept' },
  answer: { ok: true, undo: 'u-1' } as { ok: boolean; undo?: string; error?: string },
  /** The lines of the files an action changed, as the answer brings them. */
  patches: undefined as Record<string, string> | undefined,
}
/** Holds the host's reads of a file's diff until released (a slow Git on the host). */
const hostGate = { hold: false, fail: false, waiting: [] as Array<() => void> }
const release = () => {
  hostGate.hold = false
  for (const go of hostGate.waiting.splice(0)) go()
}
const sent: ClientMessage[] = []
const chat = { state: 'idle' }

/** How often the window read the folder's list and a file's diff from the host. */
const hostReads = { changes: 0, patch: 0 }
vi.mock('../../host', () => ({
  host: { engine: true, available: true, on: () => () => {}, send: () => {} },
  readChanges: async () => {
    hostReads.changes++
    return changesNow()
  },
  readPatch: async () => {
    hostReads.patch++
    if (hostGate.hold) await new Promise<void>((go) => hostGate.waiting.push(go))
    if (hostGate.fail) throw new Error('git failed')
    return { patch: patchNow() }
  },
  request: async (make: (id: string) => ClientMessage, reply: string) => {
    const message = make('ask-1')
    // What was looked at isn't told here: Changes lists everything (panel/Changes.seen.test.tsx).
    if (reply === 'chat.seenFiles') return { type: reply, id: 'ask-1' }
    sent.push(message)
    if (reply === 'chat.review') return { type: reply, id: 'ask-1', files: [server.file()] }
    if (server.answer.ok && message.type === 'chat.reviewHunk' && message.decision === 'reject')
      folder.undone = message.hunk as 'h1' | 'h2' | 'h3'
    if (server.answer.ok && message.type === 'chat.undoReview') folder.undone = null
    const patches = server.patches && server.answer.ok ? { patches: server.patches } : {}
    return { type: reply, id: 'ask-1', files: [server.file()], ...server.answer, ...patches }
  },
}))
vi.mock('../../chat/store', () => ({
  useCurrentChat: () => 'c1',
  useSummary: (id: string | null) =>
    id ? { id, cwd: CHANGES.root, title: 'A chat', state: chat.state } : null,
  useChatInfo: () => null,
  chatNow: () => ({}),
  sendMessage: () => 'c1',
}))
vi.mock('../../workspace', () => ({
  useWorkspace: () => ({}),
  projectOf: () => ({ id: '', name: '', path: '', opened: false }),
  openFolder: async () => {},
  placeName: (path: string) => path,
}))
vi.mock('../../flip', () => ({ snapshot: () => null, play: () => {} }))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Tip', () => ({ Tip: () => null }))

const { ChangesPane } = await import('../../panel/Changes')
const { HUNK_WORDS, clearHunkNotes, hunkSpan, hunkWhere } = await import('./hunks')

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
  clearHunkNotes()
  place = document.createElement('div')
  document.body.append(place)
  root = createRoot(place)
  sent.length = 0
  server.second = {}
  server.answer = { ok: true, undo: 'u-1' }
  server.patches = undefined
  release()
  hostGate.fail = false
  folder.undone = null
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
    expect(sent.findLast((one) => one.type === 'chat.reviewHunk')).toEqual({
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
    expect(sent.findLast((one) => one.type === 'chat.undoReview')).toEqual({
      type: 'chat.undoReview',
      id: 'ask-1',
      chat: 'c1',
      undo: 'u-1',
    })
    expect(buttons(HUNK_WORDS.putBack)).toHaveLength(0)
  })

  it('reads the server’s list once per undo and put back: the answer is that read', async () => {
    await draw()
    sent.length = 0
    hostReads.changes = hostReads.patch = 0
    await click(buttons(HUNK_WORDS.undo)[1])
    await settle()
    await settle()
    // The row changed on the answer, and the folder's list changing after it is not read again.
    expect(place.textContent).not.toContain('second edit')
    expect(buttons(HUNK_WORDS.undo)).toHaveLength(2)
    expect(sent.map((one) => one.type)).toEqual(['chat.reviewHunk'])
    expect(hostReads.changes).toBe(1)

    await click(buttons(HUNK_WORDS.putBack)[0])
    await settle()
    await settle()
    expect(place.textContent).toContain('second edit')
    expect(buttons(HUNK_WORDS.undo)).toHaveLength(3)
    expect(sent.map((one) => one.type)).toEqual(['chat.reviewHunk', 'chat.undoReview'])
    expect(hostReads.changes).toBe(2)
  })

  it('drops the lines an answer brought when the panel’s own read of the file fails', async () => {
    await draw()
    hostGate.hold = true
    server.patches = { 'src/app.ts': [...HUNKS.h1, ...HUNKS.h3].join('\n') + '\n' }
    await click(buttons(HUNK_WORDS.undo)[1])
    await settle()
    expect(place.textContent).toContain('first edit')
    hostGate.fail = true
    release()
    await settle()
    await settle()
    // Neither those lines nor the older read stand unchecked: the row waits.
    expect(place.textContent).not.toContain('first edit')
    expect(place.querySelector('.yl-diff--wait')).not.toBeNull()
  })

  it('shows the lines an answer brings at once, before the host has read the file again', async () => {
    await draw()
    hostGate.hold = true
    server.patches = { 'src/app.ts': [...HUNKS.h1, ...HUNKS.h3].join('\n') + '\n' }
    await click(buttons(HUNK_WORDS.undo)[1])
    await settle()
    expect(hostGate.waiting.length).toBeGreaterThan(0)
    expect(place.textContent).not.toContain('second edit')
    expect(place.textContent).toContain('first edit')
    expect(buttons(HUNK_WORDS.undo)).toHaveLength(2)

    server.patches = {
      'src/app.ts': [...HUNKS.h1, ...HUNKS.h2, ...HUNKS.h3].join('\n') + '\n',
    }
    await click(buttons(HUNK_WORDS.putBack)[0])
    await settle()
    expect(place.textContent).toContain('second edit')
    expect(buttons(HUNK_WORDS.undo)).toHaveLength(3)

    // The host's own read, asked after the answer, takes over when it arrives.
    release()
    await settle()
    await settle()
    expect(place.textContent).toContain('second edit')
    expect(buttons(HUNK_WORDS.undo)).toHaveLength(3)
  })

  it('still reads the server’s list when the folder changes later, not by an action', async () => {
    await draw()
    await click(buttons(HUNK_WORDS.undo)[1])
    await settle()
    await settle()
    sent.length = 0
    // Later, the folder changes by itself (the user, an editor): Refresh reads it.
    folder.undone = null
    const later = performance.now() + 4000
    const clock = vi.spyOn(performance, 'now').mockReturnValue(later)
    try {
      await click(place.querySelector<HTMLElement>('button[aria-label="Refresh"]') ?? undefined)
      await settle()
      await settle()
    } finally {
      clock.mockRestore()
    }
    expect(sent.map((one) => one.type)).toEqual(['chat.diff'])
    expect(place.textContent).toContain('second edit')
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

  it('shows the folder as it is after an undo, a put back and another undo', async () => {
    // Changes keeps a file's diff by its counts. Undo the second hunk (2 of 3 left), put it back,
    // undo the first: the counts are those of the first undo again, and check build H2-08 showed
    // that first undo's diff, whose first hunk then had no actions.
    await draw()
    await click(buttons(HUNK_WORDS.undo)[1])
    await settle()
    expect(place.textContent).not.toContain('second edit')
    await click(buttons(HUNK_WORDS.putBack)[0])
    await settle()
    expect(place.textContent).toContain('second edit')
    await click(buttons(HUNK_WORDS.undo)[0])
    await settle()
    await settle()
    expect(place.textContent).not.toContain('first edit')
    expect(place.textContent).toContain('second edit')
    expect(buttons(HUNK_WORDS.undo)).toHaveLength(2)
    expect(buttons(HUNK_WORDS.keep)).toHaveLength(2)
  })
})
