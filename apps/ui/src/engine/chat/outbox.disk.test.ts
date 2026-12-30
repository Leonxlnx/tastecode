// @vitest-environment happy-dom
// The app ended by force: what the next start finds is what the disk had, not the window's storage.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pageStorage } from '../index'
import type { Kept } from '../core/types'
import {
  createChatHarness,
  makeProject,
  makeRoster,
  makeSession,
  makeSource,
} from './chat.test-support'
import { NOT_SENT_BEFORE_CLOSE, OUTBOX_KEY } from './outbox'
import { FLUSH_MS } from './service'

const setup = { agent: 'codex', model: '', effort: '', mode: 'ask' as const }
const roster = makeRoster([makeSource('codex', 'Codex')], { source: 'codex', model: '' })
const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

/** What reached the disk. The browser writes by itself only while the chat is being made. */
let disk: Record<string, string> = {}
const copy = () =>
  Object.fromEntries(Object.entries({ ...localStorage }).map(([k, v]) => [k, `${v}`]))

const app = (answers = {}, sessions = ['th-old']) =>
  createChatHarness({
    roster,
    projects: [makeProject(sessions.map((id) => makeSession({ id, title: id })))],
    answers,
    defaultSetup: setup,
    kept: pageStorage() as Kept & { all: Map<string, string> },
  })

/** Ended by force, and started again. */
function startAgain(answers = {}, sessions = ['th-old', 'th-new']) {
  localStorage.clear()
  for (const [key, value] of Object.entries(disk)) localStorage.setItem(key, value)
  return app(answers, sessions)
}

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  disk = {}
  vi.stubGlobal('harness', { keepStorage: () => (disk = copy()) })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('never leaves a refused message out of both the outbox and its box on the disk', async () => {
  const first = app({
    'thread.history': () => ({ events: [], running: false, lastSeq: 0 }),
    'thread.sendTurn': () => Promise.reject(new Error('its account is signed out')),
  })
  first.watch()
  await wait()
  first.send('water the beds', { chat: 'th-old' })
  await wait(100)
  expect(first.of('chat.draft')).toHaveLength(1)
  expect(JSON.parse(localStorage.getItem(OUTBOX_KEY)!)).toEqual([])
  const soon = disk
  await wait(2_000)
  expect(JSON.parse(disk[OUTBOX_KEY]!)).toEqual([])

  disk = soon
  const second = startAgain({
    'thread.history': () => ({ events: [], running: false, lastSeq: 0 }),
    'thread.queue': () => ({ items: [], canSteer: false }),
  })
  second.watch()
  await wait(100)
  expect(second.of('chat.draft')).toEqual([
    expect.objectContaining({ chat: 'th-old', parts: [{ text: 'water the beds' }] }),
  ])
})

describe('the app ended by force after a message in a new chat', () => {
  const send = async (answers: object) => {
    const first = app(answers)
    first.watch()
    await wait()
    first.send('water the beds', { chat: 'ui-new', cwd: 'E:/work/app' })
    await wait(FLUSH_MS)
  }

  it('does not hand back one the server took, as a second chat', async () => {
    await send({
      'thread.start': async () => {
        await Promise.resolve()
        disk = copy()
        return { threadId: 'th-new' }
      },
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    const second = startAgain()
    second.watch()
    await wait(FLUSH_MS)
    expect(second.of('chat.draft')).toEqual([])
    // The chat is the one the window knew, by its own name for it.
    expect(
      second
        .of('chat.list')
        .at(-1)
        ?.chats.map((chat) => chat.id),
    ).toEqual(['th-old', 'ui-new'])
    expect(JSON.parse(disk[OUTBOX_KEY]!)).toEqual([])
  })

  it('asks the server about one it was given just before', async () => {
    await send({
      'thread.start': () => ({ threadId: 'th-new' }),
      'thread.sendTurn': () => new Promise(() => {}),
    })
    const [saved] = JSON.parse(disk[OUTBOX_KEY]!) as { id: string }[]
    expect(saved).toMatchObject({ thread: 'th-new', asked: true })
    const second = startAgain({
      'thread.queue': () => ({
        items: [{ id: saved!.id, text: 'water the beds', attachments: [], createdAt: 1 }],
        canSteer: false,
      }),
    })
    second.watch()
    await wait(FLUSH_MS)
    expect(second.of('chat.draft')).toEqual([])
  })

  it('keeps the chat of one that could not be started', async () => {
    await send({ 'thread.start': () => Promise.reject(new Error('codex is not on PATH')) })
    const second = startAgain({}, ['th-old'])
    second.watch()
    await wait(FLUSH_MS)
    expect(second.of('chat.list').at(-1)?.chats).toEqual([
      expect.objectContaining({ id: 'ui-new', state: 'failed' }),
      expect.objectContaining({ id: 'th-old' }),
    ])
  })

  it('hands back one that never got there', async () => {
    await send({ 'thread.start': () => new Promise(() => {}) })
    const second = startAgain({}, ['th-old'])
    second.watch()
    await wait(FLUSH_MS)
    expect(second.of('chat.draft')).toEqual([
      expect.objectContaining({ chat: 'ui-new', why: NOT_SENT_BEFORE_CLOSE }),
    ])
  })
})
