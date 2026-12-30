import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCodexHistorySource } from '@harness/adapter-codex'
import { ProviderHistory } from './provider-history.js'
import { orderProviderHistory } from './provider-history-order.js'
import { Store } from './store.js'

/** A chat goes back while its saved session, which also runs elsewhere, is read in parts. */

const CHAT = 'external:codex:long'
const PROJECT = path.resolve('/project')
const done: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const end of done.splice(0)) await end()
})

/** `parts`: read as a long session is, on from the last read and a few turns at a time. */
async function setup(parts: boolean) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'harness-history-restore-'))
  const folder = path.join(home, 'sessions', '2026', '12', '01')
  await mkdir(folder, { recursive: true })
  const file = path.join(folder, 'rollout-2026-12-01T10-00-00-long.jsonl')
  const store = new Store(path.join(home, 'chats.db'))
  store.addProject(PROJECT)
  let clock = Date.now() - 3_600_000
  const line = (type: string, payload: unknown) =>
    `${JSON.stringify({ timestamp: new Date((clock += 1000)).toISOString(), type, payload })}\n`
  await writeFile(file, line('session_meta', { id: 'long', cwd: PROJECT, timestamp: clock }))
  /** How often a read may look whether the chat is busy before it is. */
  let looks = Infinity
  const history = new ProviderHistory(
    store,
    [
      {
        provider: 'codex',
        history: createCodexHistorySource({
          codexHome: home,
          ...(parts ? { longSessionBytes: 0, heldCharacters: 300 } : {}),
        }),
      },
    ],
    { isBusy: () => (looks -= 1) < 0, changed: () => {}, log: () => {} },
  )
  done.push(async () => {
    await history.close()
    store.close()
    await rm(home, { recursive: true, force: true })
  })
  return {
    store,
    /** Turns taken elsewhere. */
    async outside(...names: string[]) {
      for (const name of names) {
        const event = (payload: unknown) => line('event_msg', payload)
        await appendFile(
          file,
          event({ type: 'task_started', turn_id: name }) +
            event({ type: 'user_message', message: `Do ${name}` }) +
            event({ type: 'agent_message', message: `${name} ${'x'.repeat(200)}` }) +
            event({ type: 'task_complete', turn_id: name }),
        )
      }
    },
    /** A turn taken here. Returns the row before it, as its checkpoint has it. */
    own(name: string): number {
      const before = store.lastSeq(CHAT)
      const createdAt = (clock += 1000)
      const turn = { id: name, threadId: CHAT, status: 'running' as const, createdAt }
      store.append(CHAT, { type: 'turn.started', turn })
      store.append(CHAT, {
        type: 'item.completed',
        item: {
          id: `${name}-asked`,
          turnId: name,
          type: 'message',
          role: 'user',
          status: 'completed',
          text: `Do ${name}`,
          createdAt,
        },
      })
      store.append(CHAT, { type: 'turn.completed', turnId: name, status: 'completed' })
      return before
    },
    /** Later than everything so far, also than a restore a moment ago. */
    now: () => (clock = Math.max(clock, Date.now()) + 1000),
    async read(most = Infinity) {
      looks = Infinity
      await history.refresh()
      looks = most
      await history.load(CHAT)
      looks = Infinity
    },
    restore: (seq: number) => store.saveRestoreUndo(CHAT, seq, 'commit'),
    undo: (token: string) => store.applyRestoreUndo(CHAT, token),
    /** What was asked in the chat, in the order it is shown. */
    asked: () =>
      orderProviderHistory(store.history(CHAT)).flatMap(({ event }) =>
        event.type === 'item.completed' && event.item.role === 'user'
          ? [event.item.text!.slice(3)]
          : [],
      ),
  }
}

describe.each([
  ['in one go', false],
  ['in parts', true],
])('a chat whose session is read %s', (_how, parts) => {
  it('has the turns read while it was restored, once that is undone', async () => {
    const chat = await setup(parts)
    await chat.outside('A')
    await chat.read()
    const undo = chat.restore(chat.own('Own'))
    await chat.outside('B', 'C')
    await chat.read()
    chat.undo(undo)
    await chat.read()
    expect(chat.asked()).toEqual(['A', 'Own', 'B', 'C'])
    chat.now()
    await chat.outside('D')
    await chat.read()
    expect(chat.asked()).toEqual(['A', 'Own', 'B', 'C', 'D'])
  })

  it.each([
    ['before', false],
    ['after', true],
  ])('has every turn when it is undone %s the rest is read', async (_when, first) => {
    const chat = await setup(parts)
    await chat.outside('A')
    await chat.read()
    const before = chat.own('Own')
    await chat.outside('B', 'C', 'D', 'E', 'F', 'G')
    await chat.read(12)
    if (parts) expect(chat.asked()).not.toContain('G')
    const undo = chat.restore(before)
    await chat.read(first ? Infinity : 8)
    chat.undo(undo)
    await chat.read()
    await chat.outside('H')
    await chat.read()
    expect(chat.asked()).toEqual(['A', 'Own', 'B', 'C', 'D', 'E', 'F', 'G', 'H'])
  })
})
