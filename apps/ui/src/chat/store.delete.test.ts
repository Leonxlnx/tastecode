// @vitest-environment happy-dom
import type { ChatSummary, HostMessage } from '@yolren/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

let hear: (message: HostMessage) => void = () => {}

vi.mock('../host', () => ({
  host: {
    available: true,
    engine: true,
    on: (listener: (message: HostMessage) => void) => {
      hear = listener
      return () => {}
    },
    send: () => {},
  },
  request: vi.fn(),
}))

const list = (...ids: string[]) =>
  hear({
    type: 'chat.list',
    chats: ids.map((id) => ({ id, title: id, unread: false, state: 'idle', updated: 1 })),
  } as unknown as HostMessage & { chats: ChatSummary[] })

/** The app as it starts: what the window's storage has is all that is left. */
async function start() {
  vi.resetModules()
  const store = await import('./store')
  const drafts = await import('../features/drafts/kept')
  return { ...store, ...drafts }
}

beforeEach(() => localStorage.clear())

describe('the unsent message of a chat that is deleted', () => {
  it('goes once the server has deleted the chat, and stays when it was refused', async () => {
    const app = await start()
    list('a', 'b')
    app.keepDraft('a', 'half a thought')
    app.keepDraft('b', 'another')
    app.deleteChat('a')
    app.deleteChat('b')
    expect(app.keptDraft('a')).toBe('half a thought')
    hear({ type: 'chat.deleted', chat: 'a', gone: true })
    hear({ type: 'chat.deleted', chat: 'b', gone: false })
    expect([app.keptDraft('a'), app.keptDraft('b')]).toEqual(['', 'another'])
  })

  it('is settled by the first list when the app closed before the server had answered', async () => {
    const before = await start()
    list('a', 'b', 'c')
    for (const chat of ['a', 'b', 'c']) before.keepDraft(chat, chat)
    before.deleteChat('a')
    before.deleteChat('b')
    const app = await start()
    expect(app.keptDraft('a')).toBe('a')
    list('b')
    expect(['a', 'b', 'c'].map((chat) => app.keptDraft(chat))).toEqual(['', 'b', 'c'])
    // A later list settles nothing: a chat may leave it with its project.
    app.deleteChat('b')
    list()
    expect(app.keptDraft('b')).toBe('b')
  })
})

it('takes back the deletion of a side chat that a message is sent to', async () => {
  const app = await start()
  const { noteOf, writeNote } = await import('../features/sidechat/left')
  list('a', 'b')
  // Another window of the app waits for its Undo.
  for (const chat of ['a', 'b']) writeNote(chat, { until: Date.now() + 5_000, pressed: Date.now() })
  app.sendMessage('a', [{ text: 'and now?' }], {
    agent: 'codex',
    model: '',
    effort: '',
    mode: 'ask',
  })
  expect([noteOf('a'), noteOf('b')]).toEqual([null, expect.anything()])
})
