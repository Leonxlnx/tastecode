// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  CREATIFY_MESSAGE_PREFIX,
  CREATIFY_PATH,
  type ChatInfo,
  type ChatItem,
  type ChatSummary,
} from '@yolren/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../host', () => ({
  host: { available: false, engine: false, send: () => {}, on: () => () => {} },
  request: vi.fn(),
}))
const sendMessage = vi.hoisted(() => vi.fn(() => 'new-chat'))
vi.mock('./store', async (actual) => ({
  ...(await actual<typeof import('./store')>()),
  sendMessage,
}))
vi.mock('../models', async (actual) => ({
  ...(await actual<typeof import('../models')>()),
  usable: () => [
    {
      id: 'claude-code',
      name: 'Claude Code',
      logo: '',
      models: [{ id: 'm1', model: 'm1', name: 'Model', efforts: [], default: true }],
    },
  ],
}))
// Its menu, as plain buttons.
vi.mock('../ChoiceMenu', () => ({
  ChoiceMenu: (props: { choices: { id: string }[]; onPick: (id: string) => void }) => (
    <>
      {props.choices.map((one) => (
        <button key={one.id} data-pick={one.id} onClick={() => props.onPick(one.id)} />
      ))}
    </>
  ),
}))

const { ContinueRow } = await import('./ErrorActions')

let root: Root | undefined
afterEach(() => {
  act(() => root?.unmount())
  document.body.replaceChildren()
})

describe('carrying a failed chat on in another agent', () => {
  // Only its words went along: what was attached stayed behind, and Creatify was off.
  it('sends your last message there as it was', async () => {
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    const items: ChatItem[] = [
      {
        id: `${CREATIFY_MESSAGE_PREFIX}1`,
        kind: 'user',
        at: 1,
        parts: [{ text: 'A poster' }, { file: 'notes.txt', pasted: 'blue' }],
      },
      { id: 't1', kind: 'turn', state: 'failed', ms: 10, files: [] },
    ]
    const chat = { id: 'c1', agent: 'codex', state: 'failed', cwd: 'E:/work' }
    const info = { setup: { agent: 'codex', mode: 'ask' } }
    const onOpen = vi.fn()
    await act(async () =>
      root!.render(
        <ContinueRow
          chat={chat as unknown as ChatSummary}
          info={info as unknown as ChatInfo}
          items={items}
          onOpen={onOpen}
        />,
      ),
    )
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-pick="claude-code"]')!.click()
      await new Promise((done) => setTimeout(done, 0))
    })
    const sent = sendMessage.mock.lastCall as unknown as unknown[]
    expect(sent[1]).toEqual([
      { text: 'A poster' },
      { file: { name: 'notes.txt', text: 'blue' } },
      { file: { name: 'Creatify', path: CREATIFY_PATH } },
    ])
    expect(sent[2]).toMatchObject({ agent: 'claude-code', model: 'm1' })
    expect(onOpen).toHaveBeenCalledWith('new-chat')
  })
})
