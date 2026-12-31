// @vitest-environment happy-dom
import type { ChatSummary, NotificationState } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const notify = vi.fn()
const seen = vi.fn()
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
  state = 'on'
  window.yolren = {
    notify,
    notifications: {
      seen,
      state: async () => state,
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

describe('a system that holds them back', () => {
  it('is told of once, in the window, when you are back in it', async () => {
    const { tellNote, notesHere } = await start()
    state = 'quiet'
    front(false)
    tellNote(note)
    await vi.runAllTimersAsync()
    expect(notesHere()).toEqual([])
    front(true)
    expect(notesHere()).toMatchObject([
      { tag: 'at:general', body: 'Do not disturb is on: you missed a notification' },
    ])
    const { dropHere } = await import('./here')
    dropHere('at:general')
    front(false)
    vi.advanceTimersByTime(3_600_000)
    tellNote({ ...note, body: 'Another.' })
    await vi.runAllTimersAsync()
    front(true)
    expect(notesHere()).toEqual([])
  })

  it('is no matter while nothing is held back', async () => {
    const { tellNote, notesHere } = await start()
    front(false)
    tellNote(note)
    await vi.runAllTimersAsync()
    front(true)
    expect(notesHere()).toEqual([])
  })
})
