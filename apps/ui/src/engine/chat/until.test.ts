import type { ChatInfo, ChatUntil } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'
import type { Connection } from '../core/types'
import type { ChatMirror } from './mirror'
import { createUntil } from './until'

const until: ChatUntil = {
  command: 'pnpm test',
  rounds: 5,
  round: 2,
  phase: 'checking',
  since: 7,
}

function setup(answer: (method: string) => unknown = () => ({ until: null })) {
  const asked: unknown[] = []
  const notes: string[] = []
  const info: Partial<ChatInfo> = {}
  const chat = {
    thread: 'th-1' as string | undefined,
    mirror: {
      info,
      patchInfo: (more: Partial<ChatInfo>) => void Object.assign(info, more),
    } as unknown as ChatMirror,
  }
  let heard: ((push: { threadId: string; until: ChatUntil | null }) => void) | undefined
  const tell = vi.fn()
  const service = createUntil({
    request: (async (method: string, params: unknown) => {
      asked.push([method, params])
      const said = answer(method)
      if (said instanceof Error) throw said
      return said
    }) as Connection['request'],
    on: ((channel: string, listen: typeof heard) => {
      expect(channel).toBe('thread.untilChanged')
      heard = listen
    }) as Connection['on'],
    threadOf: (ui) => (ui === 'chat' ? chat.thread : undefined),
    chatOf: (ui) => (ui === 'chat' ? chat : undefined),
    byThread: (thread) => (thread === 'th-1' ? chat : undefined),
    tell,
    note: (_chat, text) => notes.push(text),
    why: (error) => (error instanceof Error ? error.message : 'Not started yet.'),
  })
  return {
    asked,
    notes,
    info,
    chat,
    tell,
    service,
    push: (threadId: string, next: ChatUntil | null) => heard!({ threadId, until: next }),
  }
}

describe('working until a command passes', () => {
  it('asks the server, and says in the chat why it could not start', async () => {
    const { service, asked, notes } = setup((method) =>
      method === 'thread.setUntil' ? new Error('This chat is archived.') : {},
    )
    service.handle({ type: 'chat.setUntil', chat: 'chat', command: '  pnpm test ' })
    await vi.waitFor(() => expect(notes).toEqual(['This chat is archived.']))
    expect(asked).toEqual([['thread.setUntil', { threadId: 'th-1', command: 'pnpm test' }]])
  })

  it('needs a command', () => {
    const { service, asked, notes } = setup()
    service.handle({ type: 'chat.setUntil', chat: 'chat', command: ' ' })
    expect(asked).toEqual([])
    expect(notes).toEqual(['Say which command has to pass, for example /until pnpm test.'])
  })

  it('stops', () => {
    const { service, asked } = setup()
    service.handle({ type: 'chat.stopUntil', chat: 'chat' })
    expect(asked).toEqual([['thread.stopUntil', { threadId: 'th-1' }]])
  })

  it('tells the window where it stands, from the server and as the chat is read', async () => {
    const { service, info, chat, tell, push } = setup(() => ({ until }))
    await service.read(chat)
    expect(info.until).toEqual(until)
    push('another', null)
    expect(info.until).toEqual(until)
    push('th-1', null)
    expect(info.until).toBeNull()
    expect(tell).toHaveBeenCalledTimes(2)
  })

  it('leaves a chat that works towards nothing alone, also with a server that knows none', async () => {
    const none = setup()
    await none.service.read(none.chat)
    const older = setup(() => new Error('Unknown method'))
    await older.service.read(older.chat)
    expect(none.tell).not.toHaveBeenCalled()
    expect(older.tell).not.toHaveBeenCalled()
  })
})
