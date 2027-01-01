// @vitest-environment happy-dom
import type { ChatSummary, NotificationState } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const notify = vi.fn()
const seen = vi.fn()
const openSettings = vi.fn()
let state: NotificationState
let front: (on: boolean) => void

async function start() {
  const tell = await import('./tell')
  const { notesHere } = await import('./here')
  const { setNotifyAbout } = await import('./choices')
  return { ...tell, notesHere, setNotifyAbout }
}
const note = { tag: 'a', kind: 'done', title: 'Fix the login', body: 'It works again.' } as const

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  localStorage.clear()
  notify.mockClear()
  seen.mockClear()
  openSettings.mockClear()
  state = 'on'
  window.yolren = {
    notify,
    notifications: {
      seen,
      state: async () => state,
      openSettings,
      onFront: (listener: (on: boolean) => void) => (front = listener),
    },
  } as unknown as NonNullable<typeof window.yolren>
})
afterEach(() => {
  vi.useRealTimers()
  delete (window as { yolren?: unknown }).yolren
})

describe('where a note goes', () => {
  it('to the system while the window is away, into the window while it is in front', async () => {
    const { tellNote, notesHere, untell } = await start()
    front(false)
    tellNote(note)
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      tag: 'a',
      title: 'Fix the login',
      body: 'It works again.',
    })
    expect(notesHere()).toEqual([])
    front(true)
    tellNote({ ...note, tag: 'b' })
    expect(notify).toHaveBeenCalledOnce()
    expect(notesHere()).toMatchObject([{ tag: 'b', body: 'It works again.' }])
    untell('b')
    expect(notesHere()).toEqual([])
    expect(seen).toHaveBeenCalledExactlyOnceWith(['b'])
  })

  it('nowhere when that kind is switched off, or the chat is muted', async () => {
    const { tellNote, tellNews, setNotifyAbout } = await start()
    const { setMuted } = await import('../sidebar/muted')
    front(false)
    setNotifyAbout({ done: false, needs: true, failed: false })
    tellNote(note)
    tellNote({ ...note, kind: 'failed' })
    expect(notify).not.toHaveBeenCalled()
    const chat = { id: 'c', title: 'Tidy up', state: 'waiting' } as ChatSummary
    setMuted('c', true)
    tellNews({ chat, kind: 'needs' })
    expect(notify).not.toHaveBeenCalled()
    setMuted('c', false)
    tellNews({ chat, kind: 'needs' })
    expect(notify).toHaveBeenCalledOnce()
  })

  it('once when the same words come twice', async () => {
    const { tellNote } = await start()
    front(false)
    tellNote(note)
    tellNote(note)
    expect(notify).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(6_000)
    tellNote(note)
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('with one sound for several at once', async () => {
    const { tellNote } = await start()
    front(false)
    tellNote(note)
    tellNote({ ...note, tag: 'b' })
    vi.advanceTimersByTime(3_000)
    tellNote({ ...note, tag: 'c' })
    expect(notify.mock.calls.map(([one]) => (one as { silent?: boolean }).silent)).toEqual([
      undefined,
      true,
      undefined,
    ])
  })
})

describe('the words', () => {
  it('say that a chat stopped at a limit once its agent has none left', async () => {
    const { wordsFor, knowSpent } = await start()
    const chat = { id: 'a', title: '', state: 'failed', agent: 'codex' } as ChatSummary
    expect(wordsFor({ chat, kind: 'failed' })).toBe('Stopped on an error')
    knowSpent((one) => one.agent === 'codex')
    expect(wordsFor({ chat, kind: 'failed' })).toBe('Stopped at its usage limit')
  })
})

describe('one that needs you', () => {
  it('is told to the system as urgent, one that is done is not', async () => {
    const { tellNote } = await start()
    front(false)
    tellNote({ ...note, tag: 'b', kind: 'needs', body: 'Needs you' })
    tellNote(note)
    tellNote({ ...note, tag: 'c', kind: 'failed' })
    expect(notify.mock.calls.map(([one]) => (one as { urgent?: boolean }).urgent)).toEqual([
      true,
      undefined,
      undefined,
    ])
  })
})

describe('a system that holds them back', () => {
  const asks = { ...note, kind: 'needs' } as const
  const settle = () => vi.advanceTimersByTimeAsync(10)

  it('is told of once you are back in the window, with the way to the system’s page', async () => {
    const { tellNote, notesHere } = await start()
    state = 'quiet'
    front(false)
    tellNote(asks)
    await settle()
    expect(notesHere()).toEqual([])
    front(true)
    await settle()
    const [held] = notesHere()
    expect(held).toMatchObject({
      tag: 'at:general',
      title: 'Do not disturb is on',
      body: 'You missed a notification',
    })
    held!.action!.act()
    expect(openSettings).toHaveBeenCalledOnce()
  })

  it('is not told of again for the same reason until that one was gone', async () => {
    const { tellNote, notesHere } = await start()
    const { dropHere } = await import('./here')
    let n = 0
    const missed = async () => {
      dropHere('at:general')
      front(false)
      tellNote({ ...asks, body: `Ask ${n++}` })
      await settle()
      front(true)
      await settle()
      return notesHere()
        .filter(({ tag }) => tag === 'at:general')
        .map(({ title }) => title)
    }
    state = 'quiet'
    expect(await missed()).toEqual(['Do not disturb is on'])
    expect(await missed()).toEqual([])
    // Another reason is news.
    state = 'app-off'
    expect(await missed()).toHaveLength(1)
    // It was solved, and came back.
    state = 'on'
    expect(await missed()).toEqual([])
    state = 'quiet'
    expect(await missed()).toEqual(['Do not disturb is on'])
  })

  it('is no matter for a chat that is done, nor where urgent ones come up, nor once it is over', async () => {
    const { tellNote, notesHere } = await start()
    const back = async () => {
      await settle()
      front(true)
      await settle()
      front(false)
      return notesHere()
    }
    front(false)
    state = 'quiet'
    tellNote(note)
    expect(await back()).toEqual([])
    state = 'urgent-only'
    tellNote({ ...asks, body: 'One' })
    expect(await back()).toEqual([])
    state = 'quiet'
    tellNote({ ...asks, body: 'Two' })
    await settle()
    state = 'on'
    expect(await back()).toEqual([])
  })
})
