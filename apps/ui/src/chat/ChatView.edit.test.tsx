// @vitest-environment happy-dom
// A message of yours that is edited in its place: what goes out for it.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  CREATIFY_MESSAGE_PREFIX,
  CREATIFY_PATH,
  type ChatItem,
  type ChatPart,
} from '@yolren/contracts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PASSED_ON_PREFIX } from '../engine/core/dev'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const send = vi.hoisted(() => vi.fn())

vi.mock('../host', async (original) => ({
  ...(await original<typeof import('../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send,
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
vi.mock('../Composer', () => ({ Composer: () => null }))
vi.mock('../Tip', () => ({ Tip: () => null }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./ErrorActions', () => ({ ContinueRow: () => null }))
vi.mock('./items', async (original) => ({
  ...(await original<typeof import('./items')>()),
  UserMessage: ({ canEdit, onEdit }: { canEdit: boolean; onEdit: (text: string) => void }) => (
    <button className="edit" disabled={!canEdit} onClick={() => onEdit('New words')} />
  ),
}))

const { ChatView } = await import('./ChatView')

const tell = (message: unknown) => act(() => heard.forEach((listener) => listener(message)))
let root: Root
let host: HTMLDivElement

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  send.mockReset()
})

/** What goes out when the message with this id is edited to "New words". */
function edited(id: string): { parts: ChatPart[]; edit?: string } {
  const items: ChatItem[] = [
    { id, kind: 'user', at: 0, parts: [{ text: 'Old words' }] },
    { id: 'x1', kind: 'text', text: 'Done.' },
    { id: 'turn1', kind: 'turn', state: 'done', ms: 1000, files: [] },
  ]
  tell({
    type: 'chat.list',
    chats: [{ id: 'c1', title: 'A chat', cwd: '', agent: 'codex', updated: 0, state: 'idle' }],
  })
  act(() =>
    root.render(
      <ChatView
        id="c1"
        onInfo={() => {}}
        onChanges={() => {}}
        onNew={() => {}}
        onFork={() => {}}
      />,
    ),
  )
  tell({ type: 'chat.history', chat: 'c1', items, info: { setup: {}, tasks: [] } })
  act(() => host.querySelector<HTMLButtonElement>('.edit')!.click())
  return send.mock.calls.map(([message]) => message).find(({ type }) => type === 'chat.send')
}

it('sends the new words in place of the old', () => {
  expect(edited('local:1')).toMatchObject({ parts: [{ text: 'New words' }], edit: 'local:1' })
})

// The message went out as an ordinary one, and the agent no longer had its creative skills.
it('has Creatify on again when it was', () => {
  expect(edited(`${CREATIFY_MESSAGE_PREFIX}1`).parts).toEqual([
    { text: 'New words' },
    { file: { name: 'Creatify', path: CREATIFY_PATH } },
  ])
})

it('keeps a log that was passed on from counting as your wish', () => {
  expect(edited(`${PASSED_ON_PREFIX}1`).parts).toEqual([{ text: 'New words', passedOn: true }])
})
