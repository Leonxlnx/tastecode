// @vitest-environment happy-dom
import type { Agent, ChatInfo, ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const sent = vi.hoisted(() => [] as { type: string; parts?: unknown[] }[])

vi.mock('../../host', async (original) => ({
  ...(await original<typeof import('../../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: (message: { type: string }) => sent.push(message),
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Tip', () => ({ Tip: () => null }))

const { Composer } = await import('../../Composer')

// The chip grows in with the Web Animations API, which happy-dom lacks.
Element.prototype.animate ??= function () {
  return { finished: Promise.resolve(), cancel() {} } as unknown as Animation
}
HTMLElement.prototype.checkVisibility ??= () => true

const claude = {
  id: 'claude',
  name: 'Claude Code',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [{ id: 'opus', name: 'Opus', default: true, efforts: ['high'] }],
} as Agent
const summary: ChatSummary = {
  id: 'chat-1',
  title: 'A chat',
  cwd: '',
  agent: 'claude',
  created: 1,
  updated: 1,
  state: 'idle',
  unread: false,
}
const info = {
  setup: { agent: 'claude', model: 'opus', effort: 'high', mode: 'ask' },
  tasks: [],
  files: [],
  turns: 1,
  worked: 0,
  tokens: { in: 0, out: 0, cached: 0 },
  cost: 0,
} as ChatInfo

let root: Root
let host: HTMLElement

beforeEach(() => {
  localStorage.clear()
  sent.length = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const settle = () =>
  act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
    await new Promise((done) => setTimeout(done, 0))
  })
const draw = async () => {
  await act(async () => root.render(<Composer chat={summary} info={info} />))
  await act(async () => {
    for (const listener of heard)
      listener({ type: 'agents.state', complete: true, agents: [claude] })
  })
  await settle()
}
const field = () => host.querySelector<HTMLElement>('.yl-chat__field')!
const chips = () => [...field().querySelectorAll('.yl-inline')].map((one) => one.textContent)
const write = (words: string) =>
  act(async () => {
    field().append(document.createTextNode(words))
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
const drop = (files: File[]) =>
  act(async () => {
    const e = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files } })
    host.querySelector('.yl-chat__card')!.dispatchEvent(e)
  })
const enter = async () => {
  await act(async () => {
    field().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
  })
  await settle()
}
const messages = () => sent.filter((one) => one.type === 'chat.send')

/** A file whose bytes are gone: saved again, renamed or deleted since it was attached. */
function goneFile(name: string, type: string) {
  const file = new File(['x'], name, { type })
  const refuse = () => Promise.reject(new DOMException('gone', 'NotReadableError'))
  file.arrayBuffer = refuse
  file.text = refuse
  return file
}

describe('a message with an attachment that can no longer be read', () => {
  it('stays in the box without that file, and says which one', async () => {
    document.caretRangeFromPoint = () => null
    await draw()
    await write('make the header like this')
    await drop([goneFile('shot.png', 'image/png'), new File(['ok'], 'notes.txt')])
    expect(chips()).toEqual(['', 'notes.txt'])
    await enter()
    expect(messages()).toHaveLength(0)
    expect(field().textContent).toContain('make the header like this')
    expect(chips()).toEqual(['notes.txt'])
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      'This message wasn’t sent: “shot.png” can’t be read any more. Add it again.',
    )

    // The next Enter sends the rest.
    await enter()
    expect(messages()).toHaveLength(1)
    expect(JSON.stringify(messages()[0]!.parts)).toContain('notes.txt')
    expect(field().textContent).toBe('')
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it('goes after what was typed while its files were read', async () => {
    document.caretRangeFromPoint = () => null
    await draw()
    await write('first')
    const slow = goneFile('a.txt', 'text/plain')
    let fail = () => {}
    slow.text = () =>
      new Promise((_, reject) => {
        fail = () => reject(new DOMException('gone', 'NotFoundError'))
      })
    await drop([slow])
    await enter()
    expect(field().textContent).toBe('')
    await write('second')
    fail()
    await settle()
    expect(field().textContent!.trim()).toMatch(/^second\n\nfirst$/)
  })
})
