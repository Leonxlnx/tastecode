// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClientMessage, HostMessage, ReviewFile } from '@yolren/contracts'
import type { Changes } from '../../host'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type ChatId = 'c1' | 'c2'

const state = {
  current: 'c1' as ChatId,
  folders: { c1: 'E:/work/chat1', c2: 'E:/work/chat2' } as Record<ChatId, string>,
  running: { c1: false, c2: false } as Record<ChatId, boolean>,
  files: {
    c1: [{ file: 'new.ts', status: 'untracked' as const, added: 1, removed: 0 }],
    c2: [{ file: 'other.ts', status: 'modified' as const, added: 1, removed: 1 }],
  } as Record<ChatId, Changes['files']>,
  reviewFiles: {
    c1: [
      {
        path: 'new.ts',
        status: 'added' as const,
        binary: false,
        hunks: [{ id: 'h1', header: '@@ -0,0 +1 @@' }],
      },
    ],
    c2: [
      {
        path: 'other.ts',
        status: 'modified' as const,
        binary: false,
        hunks: [{ id: 'h2', header: '@@ -1 +1 @@' }],
      },
    ],
  } as Record<ChatId, ReviewFile[]>,
  undoError: null as string | null,
  holdReview: false,
  deferred: [] as Array<() => void>,
}

const hostListeners = new Set<(message: HostMessage) => void>()
const sent: ClientMessage[] = []

vi.mock('../../host', () => ({
  host: {
    engine: true,
    available: true,
    on: (listener: (message: HostMessage) => void) => {
      hostListeners.add(listener)
      return () => hostListeners.delete(listener)
    },
    send: () => {},
  },
  readChanges: async (path: string): Promise<Changes> => {
    const id: ChatId = path === state.folders.c1 ? 'c1' : 'c2'
    return { repo: true, root: path, branch: 'main', files: state.files[id] }
  },
  readPatch: async () => ({ patch: '@@ -0,0 +1 @@\n+export const x = 1\n' }),
  request: async (make: (id: string) => ClientMessage, reply: string) => {
    const message = make('req-1')
    if (reply === 'chat.seenFiles') return { type: reply, id: 'req-1' }
    sent.push(message)
    if (reply === 'chat.review') {
      const id = (message as { chat: ChatId }).chat
      return { type: reply, id: 'req-1', files: state.reviewFiles[id] }
    }
    if (state.holdReview) {
      await new Promise<void>((resolve) => state.deferred.push(resolve))
    }
    if (message.type === 'chat.reviewFile' && message.decision === 'reject') {
      const id = message.chat as ChatId
      state.files[id] = []
      state.reviewFiles[id] = []
      return { type: reply, id: 'req-1', ok: true, undo: `undo-${id}`, files: [] }
    }
    if (message.type === 'chat.undoReview') {
      const id = message.chat as ChatId
      if (state.undoError) {
        return { type: reply, id: 'req-1', ok: false, error: state.undoError }
      }
      state.files[id] = [{ file: 'new.ts', status: 'untracked', added: 1, removed: 0 }]
      state.reviewFiles[id] = [
        {
          path: 'new.ts',
          status: 'added',
          binary: false,
          hunks: [{ id: 'h1', header: '@@ -0,0 +1 @@' }],
        },
      ]
      return { type: reply, id: 'req-1', ok: true, files: state.reviewFiles[id] }
    }
    return { type: reply, id: 'req-1', ok: true, files: [] }
  },
}))

vi.mock('../../chat/store', () => ({
  useCurrentChat: () => state.current,
  useSummary: (id: string | null) =>
    id
      ? {
          id,
          cwd: state.folders[id as ChatId],
          title: id,
          state: state.running[id as ChatId] ? 'running' : 'idle',
        }
      : null,
  useChatInfo: () => null,
  chatNow: () => ({}),
  sendMessage: () => state.current,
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
const { HUNK_WORDS, clearHunkNotes } = await import('./hunks')

let root: Root
let place: HTMLDivElement
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
const buttons = (label: string) =>
  [...place.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.textContent === label)

async function renderPane() {
  await act(async () => root.render(<ChangesPane active close={() => {}} open={() => {}} />))
  await settle()
}

beforeEach(() => {
  clearHunkNotes()
  state.current = 'c1'
  state.running = { c1: false, c2: false }
  state.files = {
    c1: [{ file: 'new.ts', status: 'untracked', added: 1, removed: 0 }],
    c2: [{ file: 'other.ts', status: 'modified', added: 1, removed: 1 }],
  }
  state.reviewFiles = {
    c1: [
      {
        path: 'new.ts',
        status: 'added',
        binary: false,
        hunks: [{ id: 'h1', header: '@@ -0,0 +1 @@' }],
      },
    ],
    c2: [
      {
        path: 'other.ts',
        status: 'modified',
        binary: false,
        hunks: [{ id: 'h2', header: '@@ -1 +1 @@' }],
      },
    ],
  }
  state.undoError = null
  state.holdReview = false
  state.deferred.length = 0
  sent.length = 0
  place = document.createElement('div')
  document.body.append(place)
  root = createRoot(place)
})

afterEach(async () => {
  await act(async () => root.unmount())
  place.remove()
  clearHunkNotes()
})

describe('Put back survives chat switches and pane remounts (S045)', () => {
  it('keeps Put back per chat even when 0 files remain after Undo file, and restores the file', async () => {
    await renderPane()
    await act(async () => {
      place.querySelector<HTMLElement>('.yl-chg__row')!.click()
    })
    await settle()

    // Undo the newly created file: 0 changed files remain.
    await act(async () => buttons(HUNK_WORDS.undoFile)[0]!.click())
    await settle()
    expect(place.textContent).toContain(HUNK_WORDS.undidFile('new.ts'))
    expect(buttons(HUNK_WORDS.putBack)).toHaveLength(1)

    // Switch to c2: c1's note must NOT appear in c2.
    state.current = 'c2'
    await renderPane()
    expect(place.textContent).not.toContain(HUNK_WORDS.undidFile('new.ts'))
    expect(buttons(HUNK_WORDS.putBack)).toHaveLength(0)

    // Switch back to c1 (still 0 files left): Put back is still offered!
    state.current = 'c1'
    await renderPane()
    expect(place.textContent).toContain(HUNK_WORDS.undidFile('new.ts'))
    expect(buttons(HUNK_WORDS.putBack)).toHaveLength(1)

    // Close and reopen Changes pane: Put back is STILL offered!
    await act(async () => root.unmount())
    root = createRoot(place)
    await renderPane()
    expect(place.textContent).toContain(HUNK_WORDS.undidFile('new.ts'))
    expect(buttons(HUNK_WORDS.putBack)).toHaveLength(1)

    // Click Put back: restores new.ts with the original undo token.
    await act(async () => buttons(HUNK_WORDS.putBack)[0]!.click())
    await settle()
    expect(sent.findLast((m) => m.type === 'chat.undoReview')).toEqual({
      type: 'chat.undoReview',
      id: 'req-1',
      chat: 'c1',
      undo: 'undo-c1',
    })
    expect(buttons(HUNK_WORDS.putBack)).toHaveLength(0)
    expect(place.textContent).toContain('new.ts')
  })

  it('keeps an in-flight undo tied to its originating chat when switching chats before it resolves', async () => {
    await renderPane()
    await act(async () => {
      place.querySelector<HTMLElement>('.yl-chg__row')!.click()
    })
    await settle()

    state.holdReview = true
    await act(async () => buttons(HUNK_WORDS.undoFile)[0]!.click())

    // Switch to c2 while c1's undo request is still in flight.
    state.current = 'c2'
    await renderPane()

    // Resolve c1's undo request now while viewing c2.
    await act(async () => {
      for (const resolve of state.deferred.splice(0)) resolve()
    })
    await settle()

    // c2 must NOT show c1's note or lose its own file list.
    expect(place.textContent).not.toContain(HUNK_WORDS.undidFile('new.ts'))
    expect(place.textContent).toContain('other.ts')

    // Switching back to c1 shows c1's undo note and Put back button.
    state.current = 'c1'
    await renderPane()
    expect(place.textContent).toContain(HUNK_WORDS.undidFile('new.ts'))
    expect(buttons(HUNK_WORDS.putBack)).toHaveLength(1)
  })

  it('drops undo notes when a background chat starts a turn, and drops expired entries on refusal', async () => {
    await renderPane()
    await act(async () => {
      place.querySelector<HTMLElement>('.yl-chg__row')!.click()
    })
    await settle()
    await act(async () => buttons(HUNK_WORDS.undoFile)[0]!.click())
    await settle()
    expect(buttons(HUNK_WORDS.putBack)).toHaveLength(1)

    // Switch to c2 and have the host report c1 started a turn.
    state.current = 'c2'
    await renderPane()
    await act(async () => {
      for (const listener of hostListeners) {
        listener({
          type: 'chat.list',
          chats: [
            {
              id: 'c1',
              title: 'c1',
              cwd: state.folders.c1,
              agent: 'codex',
              created: 1,
              updated: 2,
              state: 'running',
              unread: false,
            },
          ],
        })
      }
    })
    state.current = 'c1'
    await renderPane()
    expect(buttons(HUNK_WORDS.putBack)).toHaveLength(0)

    // Also verify expired undo refusal removes the dead Put back button.
    state.files.c1 = [{ file: 'new.ts', status: 'untracked', added: 1, removed: 0 }]
    state.reviewFiles.c1 = [
      {
        path: 'new.ts',
        status: 'added',
        binary: false,
        hunks: [{ id: 'h1', header: '@@ -0,0 +1 @@' }],
      },
    ]
    await act(async () => root.unmount())
    root = createRoot(place)
    await renderPane()
    await act(async () => {
      place.querySelector<HTMLElement>('.yl-chg__row')!.click()
    })
    await settle()
    await act(async () => buttons(HUNK_WORDS.undoFile)[0]!.click())
    await settle()
    expect(buttons(HUNK_WORDS.putBack)).toHaveLength(1)

    state.undoError = 'This undo can’t be put back any more.'
    await act(async () => buttons(HUNK_WORDS.putBack)[0]!.click())
    await settle()
    expect(buttons(HUNK_WORDS.putBack)).toHaveLength(0)
    expect(place.textContent).toContain('This undo can’t be put back any more.')
  })
})
