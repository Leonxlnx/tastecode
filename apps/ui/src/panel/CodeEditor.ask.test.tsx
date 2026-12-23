// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The host the window's stores listen to: what it hears is handed to it here. */
const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const sent = vi.hoisted(() => [] as { type: string; chat?: string }[])

vi.mock('../host', async (original) => ({
  ...(await original<typeof import('../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: (message: { type: string; chat?: string }) => sent.push(message),
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../Tip', () => ({ Tip: () => null }))

const { AskBox } = await import('./CodeEditor')

const tell = (message: unknown) =>
  act(async () => {
    for (const listener of heard) listener(message)
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
  })

const claude = {
  id: 'claude',
  name: 'Claude Code',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [{ id: 'opus', name: 'Opus', default: true, efforts: ['low', 'high'] }],
} as unknown as Agent

let root: Root
let host: HTMLElement

beforeEach(async () => {
  sent.length = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await tell({ type: 'agents.state', complete: true, agents: [claude] })
  await act(async () =>
    root.render(
      <AskBox
        lines={{ first: 1, last: 2 }}
        path="E:/work/app/a.ts"
        agent={{ root: 'E:/work/app', save: async () => true } as never}
        text={() => 'one\ntwo'}
        dirty={() => false}
        onChanged={() => {}}
        closing={false}
        onResize={() => {}}
        onClose={() => {}}
      />,
    ),
  )
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const field = () => host.querySelector<HTMLTextAreaElement>('.yl-ask__field')!
async function ask(words: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      field(),
      words,
    )
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => host.querySelector<HTMLElement>('.yl-ask__send')!.click())
}
const sends = () => sent.filter((one) => one.type === 'chat.send')
const notes = () => [...host.querySelectorAll('.yl-ask__note')].map((one) => one.textContent)

describe('an ask to change lines that could not be sent', () => {
  it('has its words in the field again and says why, instead of working on', async () => {
    await ask('make it shorter')
    expect(field().value).toBe('')
    expect(host.textContent).toContain('Working on it')
    const chat = sends()[0]!.chat!
    const parts = [{ text: 'In a.ts, lines 1–2 …' }]
    await tell({ type: 'chat.draft', chat, parts, why: 'Not sent.', gone: true, kind: 'inline' })
    expect(field().value).toBe('make it shorter')
    expect(notes()).toEqual(['Not sent.'])
    expect(host.textContent).not.toContain('Working on it')

    // The next one starts a chat of its own.
    await ask('make it shorter')
    expect(notes()).toEqual([])
    expect(sends()).toHaveLength(2)
    expect(sends()[1]!.chat).not.toBe(chat)
  })
})
