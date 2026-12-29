import { beforeEach, expect, it, vi } from 'vitest'
import { MissingPrompt } from './delivery'
import {
  readNewChatChoice,
  rememberNewChatChoice,
  forgetNewChatChoice,
  CHECKOUT_TIMEOUT_MS,
  prepareChat,
  nameChat,
  startChat,
  type NewChatChoice,
} from './new-chat'

const { request, session } = vi.hoisted(() => ({
  request: vi.fn(async (_method: string) => ({ threadId: 'thread' })),
  session: { addLocalMessage: () => 'local', send: async () => undefined },
}))
vi.mock('./app', () => ({
  connection: { request },
  projects: { touch: () => undefined, refreshSoon: () => undefined },
  sessions: { acquire: () => session, release: () => undefined },
}))
vi.mock('./catalog', () => {
  const values = new Map<string, unknown>()
  return {
    preferences: {
      read: (key: string) => values.get(key),
      write: (key: string, value: unknown) => values.set(key, value),
    },
  }
})

const choice: NewChatChoice = {
  projectPath: '/repo',
  source: { provider: 'codex' },
  model: undefined,
  effort: undefined,
  approval: 'ask',
  isolate: false,
}
beforeEach(() => request.mockClear())

it('retries a missing first prompt in the same chat', async () => {
  const send = vi.spyOn(session, 'send').mockRejectedValueOnce(new MissingPrompt())
  try {
    await expect(startChat(choice, 'retry', [])).rejects.toThrow('Tap Send')
    await startChat(choice, 'retry', [])
    expect(send).toHaveBeenCalledTimes(2)
    expect(request.mock.calls.filter((call) => String(call[0]) === 'thread.start')).toHaveLength(1)
  } finally {
    send.mockRestore()
  }
})

it('creates the chat before saving its id and reuses both ids on a cold retry', async () => {
  const send = vi.spyOn(session, 'send')
  try {
    const { threadId } = await prepareChat(choice)
    expect(send).not.toHaveBeenCalled()
    const prepared = { threadId, submissionId: 'local:saved' }
    await startChat(choice, 'first', ['photo'], prepared)
    expect(send).toHaveBeenLastCalledWith('first', ['photo'], {}, 'local:saved')
    expect(request.mock.calls.filter(([method]) => method === 'thread.start')).toHaveLength(1)
  } finally {
    send.mockRestore()
  }
})

it('waits as long for a private checkout as the computer gives git to write it', async () => {
  await startChat({ ...choice, isolate: true }, 'Go', [])
  expect(CHECKOUT_TIMEOUT_MS).toBeGreaterThan(10 * 60_000)
  expect(request).toHaveBeenNthCalledWith(
    1,
    'thread.start',
    expect.objectContaining({ isolate: true }),
    CHECKOUT_TIMEOUT_MS,
  )

  // Without one the phone's usual limit holds.
  request.mockClear()
  await startChat(choice, 'Go', [])
  expect(request).toHaveBeenNthCalledWith(1, 'thread.start', expect.anything(), undefined)
})

it('keeps new chat defaults separate and forgets only the requested computer', () => {
  rememberNewChatChoice(choice, 'one')
  rememberNewChatChoice({ ...choice, projectPath: '/another', isolate: true }, 'two')
  expect(readNewChatChoice('one')).toEqual(choice)
  expect(readNewChatChoice('two')).toMatchObject({ projectPath: '/another', isolate: true })
  forgetNewChatChoice('two')
  expect(readNewChatChoice('two')).toEqual({})
  expect(readNewChatChoice('one')).toEqual(choice)
})

it('seeds the chat title and only replaces that exact title with a generated one', async () => {
  await nameChat('chat', '  Weather   app  ')
  expect(request).toHaveBeenNthCalledWith(1, 'thread.rename', {
    threadId: 'chat',
    title: 'Weather app',
  })
  expect(request).toHaveBeenNthCalledWith(2, 'backgroundModel.generateTitle', {
    threadId: 'chat',
    prompt: 'Weather   app',
    expectedTitle: 'Weather app',
  })
})
it('does not send an empty picture prompt to the title model', async () => {
  await nameChat('chat', ' ')
  expect(request).toHaveBeenCalledTimes(1)
})
