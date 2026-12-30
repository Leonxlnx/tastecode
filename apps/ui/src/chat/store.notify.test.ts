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

const list = (state: string, more: Partial<ChatSummary> = {}) =>
  hear({
    type: 'chat.list',
    chats: [{ id: 'a', title: 'Fix the login', unread: false, state, updated: 1, ...more }],
  } as unknown as HostMessage & { chats: ChatSummary[] })

const notify = vi.fn()

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  notify.mockClear()
  window.yolren = { notify } as unknown as NonNullable<typeof window.yolren>
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
})

afterEach(() => {
  delete (window as { yolren?: unknown }).yolren
  location.hash = ''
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
    const store = await import('./store')
    const { setNotifySound } = await import('../features/notify/sound')
    list('running')
    list('idle')
    expect(last()).not.toHaveProperty('silent')
    setNotifySound(false)
    list('running')
    list('idle')
    expect(last()).toMatchObject({ tag: 'a', silent: true })
    // Trying one is no different.
    await store.testNotification()
    expect(last()).toMatchObject({ tag: '', silent: true })
    setNotifySound(true)
    await store.testNotification()
    expect(last()).not.toHaveProperty('silent')
  })

  it('has nothing to go with while notifications are off or the window is in front', async () => {
    const store = await import('./store')
    store.setNotifyLevel('off')
    list('running')
    list('idle')
    store.setNotifyLevel('all')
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
