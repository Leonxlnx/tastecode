// @vitest-environment happy-dom
import type { ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../../host', async (original) => ({
  ...(await original<typeof import('../../host')>()),
  host: { available: true, engine: false, demo: false, send: () => {}, on: () => () => {} },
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
