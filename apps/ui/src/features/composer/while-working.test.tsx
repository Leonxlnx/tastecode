// @vitest-environment happy-dom
import type { ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const sent = vi.hoisted(() => [] as unknown[])

vi.mock('../../host', async (original) => ({
  ...(await original<typeof import('../../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: (message: unknown) => void sent.push(message),
    on: () => () => {},
  },
}))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Tip', () => ({ Tip: () => null }))

const { Composer } = await import('../../Composer')
const { STEER_KEYS } = await import('../../chat/whileWorking')
const { setWhileWorking } = await import('../../chat/store')

const chat = (state: ChatSummary['state']): ChatSummary => ({
  id: 'c1',
  title: 'A chat',
  cwd: '',
  agent: 'claude',
  created: 1,
  updated: 1,
  state,
  unread: false,
})

let root: Root
let host: HTMLElement
beforeEach(() => {
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const says = () => host.querySelector('.yl-chat__ask')?.textContent
const draw = (state: ChatSummary['state'], canSteer: boolean) =>
  act(async () => root.render(<Composer chat={chat(state)} canSteer={canSteer} />))

it('says when a message goes that is written while the agent works', async () => {
  await draw('idle', true)
  expect(says()).toBe('Reply, or ask for more')
  await draw('running', false)
  expect(says()).toBe('Your message goes after this turn')
  // Only where the agent takes a message into its turn.
  await draw('running', true)
  expect(says()).toBe(`Your message goes after this turn, ${STEER_KEYS} sends it now`)
  // The setting changes the box that is already there.
  await act(async () => setWhileWorking('now'))
  expect(says()).toBe('Your message stops this turn')
})

it('keeps Stop in reach while something is written and the agent works', async () => {
  const button = (name: string) =>
    host.querySelector<HTMLButtonElement>(`button.yl-chat__send[aria-label="${name}"]`)
  const write = (words: string) =>
    act(async () => {
      const field = host.querySelector<HTMLElement>('.yl-chat__field')!
      field.textContent = words
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  await draw('running', false)
  expect(button('Stop')).not.toBeNull()
  expect(button('Send')).toBeNull()

  await write('And then this')
  const stop = button('Stop')
  expect(button('Send')).not.toBeNull()
  expect(stop).not.toBeNull()
  sent.length = 0
  await act(async () => stop!.click())
  expect(sent).toContainEqual({ type: 'chat.stop', chat: 'c1' })
  // What was written stays, to be sent next.
  expect(host.querySelector('.yl-chat__field')?.textContent).toBe('And then this')

  // At rest there is nothing to stop, but the helpers that go on after the turn.
  await draw('idle', false)
  expect(button('Stop')).toBeNull()
  expect(button('Send')).not.toBeNull()
  const goesOn = (agents: number, commands: number) =>
    act(async () =>
      root.render(
        <Composer
          chat={{ ...chat('idle'), background: { agents, commands, since: 1, busy: true } }}
          canSteer={false}
        />,
      ),
    )
  await goesOn(0, 1)
  expect(button('Stop')).toBeNull()
  await goesOn(2, 0)
  expect(button('Send')).not.toBeNull()
  sent.length = 0
  await act(async () => button('Stop')!.click())
  expect(sent).toContainEqual({ type: 'chat.stop', chat: 'c1' })
})

it('lets the agent get ready with the first letter, once, and only in a chat at rest', async () => {
  const type = (words: string) =>
    act(async () => {
      const field = host.querySelector<HTMLElement>('.yl-chat__field')!
      field.textContent = words
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const asked = () =>
    sent.filter((one) => (one as { type: string }).type === 'chat.prepare') as { chat: string }[]
  sent.length = 0
  await draw('running', true)
  await type('Then')
  expect(asked()).toEqual([])

  await draw('idle', true)
  expect(asked()).toEqual([])
  await type('Then t')
  await type('Then the')
  expect(asked()).toEqual([{ type: 'chat.prepare', chat: 'c1' }])
})
