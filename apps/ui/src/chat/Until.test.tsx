// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatUntil, ClientMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const asked = vi.hoisted(() => [] as ClientMessage[])
vi.mock('../host', () => ({
  host: {
    available: true,
    engine: true,
    demo: false,
    send: (message: ClientMessage) => asked.push(message),
    on: () => () => {},
  },
  shellName: () => 'Shell',
}))

import { commandsFor, ownCommand } from './commands'
import { UntilCard, workUntil } from './Until'

const until = (over: Partial<ChatUntil> = {}): ChatUntil => ({
  command: 'pnpm test',
  rounds: 5,
  round: 0,
  phase: 'working',
  since: Date.now(),
  ...over,
})

let root: Root
let box: HTMLElement
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  asked.length = 0
  box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
})
afterEach(() => {
  act(() => root.unmount())
  box.remove()
})
const tray = (one: ChatUntil) => {
  act(() => root.render(<UntilCard until={one} onStop={() => {}} />))
  return [...box.querySelectorAll('.yl-over__tray > span')].map((span) => span.textContent)
}

describe('/until', () => {
  it('is offered in a chat only', () => {
    const names = (inChat: boolean) => commandsFor([], inChat).map((one) => one.name)
    expect(names(true)).toContain('until')
    expect(names(false)).not.toContain('until')
    expect(ownCommand('/until pnpm test -- --run', true)).toEqual({
      name: 'until',
      rest: 'pnpm test -- --run',
    })
  })

  it('starts with a command and ends with stop', () => {
    workUntil('chat', 'pnpm test')
    workUntil('chat', 'Stop')
    workUntil('chat', 'stop-all.cmd')
    expect(asked).toEqual([
      { type: 'chat.setUntil', chat: 'chat', command: 'pnpm test' },
      { type: 'chat.stopUntil', chat: 'chat' },
      { type: 'chat.setUntil', chat: 'chat', command: 'stop-all.cmd' },
    ])
  })
})

describe('the card over the box', () => {
  it('says which round it is and what happens now', () => {
    expect(tray(until())).toEqual(['Up to 5 rounds', 'Runs when the agent has finished'])
    expect(tray(until({ round: 2, phase: 'checking' }))).toEqual([
      'Round 2 of 5',
      expect.stringMatching(/^Running it now · \d+s$/),
    ])
    expect(tray(until({ round: 2, phase: 'paused' }))).toEqual([
      'Round 2 of 5',
      'Goes on after your next message',
    ])
    expect(box.textContent).toContain('pnpm test')
  })

  it('has a Stop', () => {
    const stop = vi.fn()
    act(() => root.render(<UntilCard until={until()} onStop={stop} />))
    act(() =>
      box.querySelector<HTMLElement>('[aria-label="Stop working until it passes"]')!.click(),
    )
    expect(stop).toHaveBeenCalledOnce()
  })
})
