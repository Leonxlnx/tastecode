// @vitest-environment happy-dom
import type { ChatSummary, HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

/** The list as it is now, and the moment news waits to be true. */
const list = (state: string, more: Partial<ChatSummary> = {}) => {
  hear({
    type: 'chat.list',
    chats: [{ id: 'a', title: 'Fix the login', unread: false, state, updated: 1, ...more }],
  } as unknown as HostMessage & { chats: ChatSummary[] })
  vi.advanceTimersByTime(3_000)
}

const notify = vi.fn()

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  localStorage.clear()
  notify.mockClear()
  window.yolren = { notify } as unknown as NonNullable<typeof window.yolren>
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
})

afterEach(() => {
  delete (window as { yolren?: unknown }).yolren
  location.hash = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('a chat that ends while its window is away', () => {
  it('is announced once by the main window', async () => {
    await import('./store')
    list('running')
    list('idle')
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      title: 'Fix the login',
      body: 'Finished',
      tag: 'a',
    })
  })

  it('goes from the system again once the chat is opened, goes on or is gone', async () => {
    const seen = vi.fn()
    const { setCurrentChat } = await (async () => {
      window.yolren = {
        notify,
        notifications: { seen, onFront: () => {}, state: async () => 'on' },
      } as unknown as NonNullable<typeof window.yolren>
      return import('./store')
    })()
    list('running')
    list('idle')
    expect(seen).not.toHaveBeenCalled()
    list('running')
    expect(seen).toHaveBeenCalledExactlyOnceWith(['a'])
    list('idle')
    setCurrentChat('a')
    expect(seen).toHaveBeenCalledTimes(2)
    setCurrentChat(null)
    list('running')
    list('idle')
    hear({ type: 'chat.list', chats: [] } as unknown as HostMessage)
    expect(seen).toHaveBeenCalledTimes(3)
  })

  it('says what it asks and what it answered', async () => {
    await import('./store')
    const body = () => (notify.mock.lastCall?.[0] as { body: string } | undefined)?.body
    list('running')
    list('waiting', {
      waiting: [{ id: 'q1', kind: 'question', text: 'Which colour?', since: 1 }],
    })
    expect(body()).toBe('Needs you: Which colour?')
    list('running')
    list('idle', { ended: { said: 'The login works again.' } })
    expect(body()).toBe('The login works again.')
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('says nothing for a turn the agent began itself that changed nothing', async () => {
    await import('./store')
    list('running')
    list('idle', { ended: { said: 'Still waiting for the build.', minor: true } })
    expect(notify).not.toHaveBeenCalled()
    // One that asks or fails is news whoever began it.
    list('running')
    list('failed', { ended: { minor: true } })
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('says nothing while it is muted, and is unmuted once it is deleted', async () => {
    const store = await import('./store')
    const { isMuted, setMuted } = await import('../features/sidebar/muted')
    list('idle')
    setMuted('a', true)
    list('running')
    list('waiting')
    expect(notify).not.toHaveBeenCalled()
    setMuted('a', false)
    list('running')
    list('waiting')
    expect(notify).toHaveBeenCalledTimes(1)
    setMuted('a', true)
    store.deleteChat('a')
    expect(isMuted('a')).toBe(false)
  })

  it('is told of a side chat too, under a tag that opens it beside the chat', async () => {
    await import('./store')
    const side = { kind: 'side' } as const
    list('running', side)
    list('idle', { ...side, ended: { said: 'It is in the engine folder.' } })
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      title: 'Fix the login',
      body: 'It is in the engine folder.',
      tag: 'side:a',
    })
  })

  it('says nothing of a side chat you see: in the panel, or in its own window in front', async () => {
    const store = await import('./store')
    const { notesHere } = await import('../features/notify/here')
    const { showsInPanel } = await import('../features/sidechat/shown')
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const side = { kind: 'side' } as const
    const turn = () => {
      list('running', side)
      list('idle', side)
    }
    const gone = showsInPanel({}, 'a')
    // The panel at full width lies over the chat, not over its own side chat.
    store.setChatCovered('panel')
    turn()
    expect(notesHere()).toEqual([])
    store.setChatCovered('settings')
    turn()
    expect(notesHere()).toMatchObject([{ tag: 'side:a' }])
    store.setChatCovered(null)
    expect(notesHere()).toEqual([])
    gone()
    focused.mockReturnValue(false)
    localStorage.setItem('yolren.sidechat.front', 'a')
    turn()
    expect(notify).not.toHaveBeenCalled()
    localStorage.removeItem('yolren.sidechat.front')
    turn()
    expect(notify).toHaveBeenCalledOnce()
  })

  it('is not announced again by the popped-out side chat, which holds the same list', async () => {
    location.hash = '#side-chat'
    await import('./store')
    list('running')
    list('idle')
    expect(notify).not.toHaveBeenCalled()
  })
})

describe('the sound of a notification', () => {
  const last = () => notify.mock.lastCall?.[0] as { silent?: boolean } | undefined

  it('is left to the system, and asked for as silent once it is switched off', async () => {
    await import('./store')
    const { setNotifySound } = await import('../features/notify/sound')
    const { testNotification } = await import('../features/notify/system')
    list('running')
    list('idle')
    expect(last()).not.toHaveProperty('silent')
    setNotifySound(false)
    list('running')
    list('idle')
    expect(last()).toMatchObject({ tag: 'a', silent: true })
    // Trying one is no different.
    await testNotification()
    expect(last()).toMatchObject({ tag: '', silent: true })
    setNotifySound(true)
    await testNotification()
    expect(last()).not.toHaveProperty('silent')
  })

  it('has nothing to go with while notifications are off or the window is in front', async () => {
    await import('./store')
    const { setNotifyLevel } = await import('../features/notify/choices')
    setNotifyLevel('off')
    list('running')
    list('idle')
    setNotifyLevel('all')
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    list('running')
    list('idle')
    expect(notify).not.toHaveBeenCalled()
  })

  it('is played by the window only when the shell says so', async () => {
    let shown = () => {}
    const made = vi.fn(function () {
      const part = { setValueAtTime() {}, linearRampToValueAtTime() {} }
      const gain = { ...part, exponentialRampToValueAtTime() {} }
      return {
        currentTime: 0,
        createGain: () => ({ gain, connect() {} }),
        createOscillator: () => ({
          frequency: {},
          connect: (next: unknown) => next,
          start() {},
          stop() {},
        }),
        close: async () => {},
      }
    })
    vi.stubGlobal('AudioContext', made)
    window.yolren = {
      notify,
      onNotificationSound: (listener: () => void) => (shown = listener),
    } as unknown as NonNullable<typeof window.yolren>
    await import('./store')
    list('running')
    list('idle')
    expect(notify).toHaveBeenCalledOnce()
    expect(made).not.toHaveBeenCalled()
    shown()
    expect(made).toHaveBeenCalledOnce()
    vi.unstubAllGlobals()
  })
})
