// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatCheckpoint, ClientMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** What the window asked the host, and the chat as the chat store has it. */
const asked = vi.hoisted(() => [] as ClientMessage[])
const chat = vi.hoisted(() => ({ loaded: true }))
/** What the engine says changed since the point. */
const changed = vi.hoisted(() => ({ files: ['notes.txt'] }))
/** Why the engine puts nothing back; empty: it does. */
const refused = vi.hoisted(() => ({ error: '' }))

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  // The engine's answers: what changed since the point, the restore, its undo.
  request: async (make: (id: string) => ClientMessage, reply: string) => {
    const message = make(`ask-${asked.length + 1}`)
    asked.push(message)
    if (reply === 'chat.changedSince') return { type: reply, id: 'x', files: changed.files }
    if (message.type === 'chat.restore')
      return {
        type: reply,
        id: 'x',
        ok: true,
        undo: `tok-${asked.filter((a) => a.type === 'chat.restore').length}`,
      }
    if (message.type === 'chat.putBackTurn' && refused.error)
      return { type: reply, id: 'x', ok: false, error: refused.error }
    return { type: reply, id: 'x', ok: true }
  },
}))
vi.mock('./store', () => ({ useChat: () => ({ items: [], info: null }) }))
vi.mock('./items', () => ({ Act: () => null }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))

const POINT: ChatCheckpoint = { id: 7, item: 'local:a', label: 'Create hello.txt' }

let root: Root
let box: HTMLElement

beforeEach(() => {
  localStorage.clear()
  asked.length = 0
  chat.loaded = true
  changed.files = ['notes.txt']
  box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
})
afterEach(() => {
  act(() => root.unmount())
  box.remove()
})

/** A fresh window: the module starts over, as after a relaunch. */
async function launch() {
  vi.resetModules()
  return import('./Restore')
}

const line = () => box.querySelector('.f-chatflow-restored')
const button = (word: string) =>
  [...box.querySelectorAll('button')].find((one) => one.textContent === word)

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => await Promise.resolve())
}

// Each window start reads the module again: slow on a busy machine.
const SLOW = 30_000

describe('the line after a restore', () => {
  it(
    'offers both Undo steps in reverse order after a relaunch',
    async () => {
      const ui = await launch()
      for (const point of [POINT, { ...POINT, id: 5, label: 'Earlier' }]) {
        act(() =>
          root.render(
            <>
              <ui.RestoreCard
                key={point.id}
                chat="c1"
                asking={{ row: point.item, point, what: 'message' }}
              />
              <ui.Restored chat="c1" loaded={chat.loaded} working={false} lastUser={undefined} />
            </>,
          ),
        )
        await settle()
        act(() => button('Restore')!.click())
        await settle()
      }
      act(() => root.unmount())
      root = createRoot(box)
      const next = await launch()
      act(() =>
        root.render(
          <next.Restored chat="c1" loaded={chat.loaded} working={false} lastUser={undefined} />,
        ),
      )
      for (const [label, undo] of [
        ['Earlier', 'tok-2'],
        [POINT.label, 'tok-1'],
      ] as const) {
        await settle()
        expect(line()?.textContent).toContain(label)
        act(() => button('Undo')!.click())
        await settle()
        expect(asked.at(-1)).toMatchObject({ type: 'chat.undoRestore', undo })
      }
      expect(line()).toBeNull()
    },
    SLOW,
  )
  it(
    'is there right after the restore, and still after a relaunch until Undo',
    async () => {
      const first = await launch()
      act(() =>
        root.render(
          <>
            <first.RestoreCard
              chat="c1"
              asking={{ row: 'local:a', point: POINT, what: 'message' }}
            />
            <first.Restored chat="c1" loaded={chat.loaded} working={false} lastUser={undefined} />
          </>,
        ),
      )
      await settle()
      act(() => button('Restore')!.click())
      await settle()
      expect(asked.map((one) => one.type)).toEqual(['chat.changedSince', 'chat.restore'])
      expect(line()?.textContent).toContain('Restored to before “Create hello.txt”')

      // Relaunched: the chat is read again first, and the line comes back with it.
      act(() => root.unmount())
      root = createRoot(box)
      chat.loaded = false
      const second = await launch()
      act(() =>
        root.render(
          <second.Restored chat="c1" loaded={chat.loaded} working={false} lastUser={undefined} />,
        ),
      )
      await settle()
      expect(line()).toBeNull()
      chat.loaded = true
      act(() =>
        root.render(
          <second.Restored chat="c1" loaded={chat.loaded} working={false} lastUser={undefined} />,
        ),
      )
      await settle()
      expect(line()?.textContent).toContain('Restored to before “Create hello.txt”')

      act(() => button('Undo')!.click())
      await settle()
      expect(asked.at(-1)).toMatchObject({ type: 'chat.undoRestore', chat: 'c1', undo: 'tok-1' })
      expect(line()).toBeNull()

      // Undone: not offered again after another relaunch.
      act(() => root.unmount())
      root = createRoot(box)
      const third = await launch()
      act(() =>
        root.render(
          <third.Restored chat="c1" loaded={chat.loaded} working={false} lastUser={undefined} />,
        ),
      )
      await settle()
      expect(line()).toBeNull()
    },
    SLOW,
  )

  it(
    'is gone after a relaunch once something else was said in the chat',
    async () => {
      const first = await launch()
      act(() =>
        root.render(
          <>
            <first.RestoreCard
              chat="c1"
              asking={{ row: 'local:b', point: POINT, what: 'message' }}
            />
            <first.Restored chat="c1" loaded={chat.loaded} working={false} lastUser="local:a" />
          </>,
        ),
      )
      await settle()
      act(() => button('Restore')!.click())
      await settle()
      expect(line()).not.toBeNull()

      act(() => root.unmount())
      root = createRoot(box)
      const second = await launch()
      act(() =>
        root.render(
          <second.Restored chat="c1" loaded={chat.loaded} working={false} lastUser="local:c" />,
        ),
      )
      await settle()
      expect(line()).toBeNull()
    },
    SLOW,
  )
})

describe('the undo of a turn’s changes', () => {
  it(
    'has Put back beside it only while that can be done, and says why it couldn’t',
    async () => {
      const { UndoChanges } = await launch()
      const show = (done: boolean, putBack: boolean) =>
        act(() =>
          root.render(<UndoChanges chat="c1" turn="turn:t1" done={done} putBack={putBack} />),
        )
      show(false, false)
      expect(box.textContent).toBe('Undo')
      act(() => button('Undo')!.click())
      await settle()
      expect(asked.at(-1)).toMatchObject({ type: 'chat.undoTurn', chat: 'c1', turn: 'turn:t1' })
      show(true, true)
      expect(box.querySelector('[role=status]')?.textContent).toBe('Changes undone')
      refused.error = 'These files changed since the undo, so nothing was put back.'
      act(() => button('Put back')!.click())
      await settle()
      expect(asked.at(-1)).toMatchObject({ type: 'chat.putBackTurn', chat: 'c1', turn: 'turn:t1' })
      expect(box.querySelector('[role=alert]')?.textContent).toBe(refused.error)
      // An older server, or the next turn: only what happened is said.
      show(true, false)
      expect(button('Put back')).toBeUndefined()
      expect(box.textContent).toContain('Changes undone')
    },
    SLOW,
  )
})

// S04-07: "No files changed since." said more than it knows: other chats or you may have.
describe('the restore card', () => {
  it(
    'says none of this chat’s files changed when nothing goes back',
    async () => {
      changed.files = []
      const { RestoreCard } = await launch()
      act(() =>
        root.render(
          <RestoreCard chat="c1" asking={{ row: 'local:a', point: POINT, what: 'message' }} />,
        ),
      )
      await settle()
      expect(box.textContent).toContain(
        'What came after it leaves the chat. No files are marked for restore. Your files will stay as they are.',
      )
    },
    SLOW,
  )
})
