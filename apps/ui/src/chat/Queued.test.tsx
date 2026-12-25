// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatItem, ClientMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** What the window asked the host, and how the host answers. */
const server = vi.hoisted(() => ({
  asked: [] as ClientMessage[],
  taken: true,
  url: 'data:image/png;base64,UElD' as string | null,
}))

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  request: async (make: (id: string) => ClientMessage) => {
    const message = make(`ask-${server.asked.length + 1}`)
    server.asked.push(message)
    if (message.type === 'chat.image')
      return { type: 'chat.image', id: 'x', ...(server.url ? { url: server.url } : {}) }
    return { type: 'chat.unqueued', id: 'x', ok: server.taken }
  },
}))
vi.mock('../Tip', () => ({ Tip: () => null }))

const { inOrder, QueueRowActs, QueuedActs, waitsForYou } = await import('./Queued')

describe('whether the waiting messages wait for you', () => {
  it('after a Stop and a new message, never says they wait for you while the server sends', () => {
    // Between two of the released turns no turn runs: the server still sends them.
    expect(waitsForYou(false, { items: ['q1'], steer: true, held: false })).toBe(false)
  })
  it('says they wait for you while a Stop holds them, also while the stopped turn ends', () => {
    expect(waitsForYou(false, { items: ['q1'], steer: true, held: true })).toBe(true)
    expect(waitsForYou(true, { items: ['q1'], steer: true, held: true })).toBe(true)
  })
  it('keeps the old rule where the server does not say', () => {
    expect(waitsForYou(false, { items: ['q1'], steer: false })).toBe(true)
    expect(waitsForYou(true, { items: ['q1'], steer: false })).toBe(false)
  })
})

it('lists the waiting messages in the order the server sends them, a new one last', () => {
  const waits = ['new', 'q1', 'continue'].map((id) => ({ id }))
  const queue = { items: ['continue', 'q1'], steer: false }
  expect(inOrder(waits, queue).map((one) => one.id)).toEqual(['continue', 'q1', 'new'])
  // On its way to the agent it is in the server's list no longer, and still the first.
  const gone = { items: ['q1'], steer: false, left: ['continue'] }
  expect(inOrder(waits, gone).map((one) => one.id)).toEqual(['continue', 'q1', 'new'])
})

const { takeBack } = await import('../features/answers/drafts')

type Said = Extract<ChatItem, { kind: 'user' }>
const said = (parts: Said['parts']): Said => ({
  id: 'q1',
  kind: 'user',
  at: 0,
  parts,
  queued: true,
})

let root: Root | null = null
let field: HTMLElement

async function draw(item: Said, inThread = false) {
  const thread = document.createElement('div')
  thread.className = 'yl-thread'
  field = document.createElement('div')
  field.className = 'yl-chat__field'
  field.contentEditable = 'true'
  const card = document.createElement('div')
  thread.append(card, field)
  document.body.append(thread)
  root = createRoot(card)
  await act(() =>
    root!.render(
      inThread ? (
        <QueuedActs chat="c1" item={item} queue={{ items: ['q1'], steer: false }} hints={false} />
      ) : (
        <QueueRowActs chat="c1" item={item} />
      ),
    ),
  )
}

const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
const press = (label: string) =>
  act(async () => {
    button(label)!.click()
    await new Promise((done) => setTimeout(done, 0))
  })

beforeEach(() => {
  server.asked = []
  server.taken = true
  server.url = 'data:image/png;base64,UElD'
  // happy-dom draws nothing: a box counts as in view unless its page is put aside.
  HTMLElement.prototype.checkVisibility = function () {
    return !this.closest('[inert]')
  }
  // happy-dom types nothing: the words go in as typing them would.
  document.execCommand = ((command: string, _ui: boolean, text: string) => {
    if (command !== 'insertText') return false
    field.append(text)
    return true
  }) as typeof document.execCommand
})

afterEach(async () => {
  await act(() => root?.unmount())
  root = null
  document.body.replaceChildren()
  takeBack('c1')
})

describe('a row of the waiting-messages card', () => {
  it('has Edit and Remove', async () => {
    await draw(said([{ text: 'next' }]))
    expect(button('Edit')).toBeTruthy()
    expect(button('Remove')).toBeTruthy()
  })

  it('takes the message back with Remove', async () => {
    await draw(said([{ text: 'next' }]))
    await press('Remove')
    expect(server.asked).toEqual([{ type: 'chat.unqueue', id: 'ask-1', chat: 'c1', item: 'q1' }])
    expect(field.textContent).toBe('')
  })

  it('leaves the keys to the box, the caret after what is written there', async () => {
    await draw(said([{ text: 'next' }]))
    field.append('and then')
    field.tabIndex = 0
    button('Remove')!.focus()
    await press('Remove')
    expect(document.activeElement).toBe(field)
    const at = getSelection()!.getRangeAt(0)
    expect(at.collapsed && field.contains(at.startContainer)).toBe(true)
    expect(at.startOffset).toBeGreaterThan(0)
  })

  it('takes it back with Edit and puts its words in the box', async () => {
    await draw(said([{ text: 'fix the header' }]))
    await press('Edit')
    expect(server.asked.map((one) => one.type)).toEqual(['chat.unqueue'])
    expect(field.textContent).toBe('fix the header')
  })

  it('leaves the box alone when the message went to the agent meanwhile', async () => {
    server.taken = false
    await draw(said([{ text: 'fix the header' }]))
    await press('Edit')
    expect(field.textContent).toBe('')
  })

  it('hands a message with a picture back whole, the picture read from where it was saved', async () => {
    await draw(said([{ image: 'shot.png', path: 'C:/t/shot.png' }, { text: 'this one' }]))
    await press('Edit')
    expect(server.asked.map((one) => one.type)).toEqual(['chat.image', 'chat.unqueue'])
    expect(takeBack('c1')?.parts).toEqual([
      { image: { name: 'shot.png', mime: 'image/png', data: 'UElD' } },
      { text: 'this one' },
    ])
  })

  it('keeps the words for the box when the chat was left before the server answered', async () => {
    for (const inThread of [false, true]) {
      await draw(said([{ text: 'fix the header' }]), inThread)
      await act(async () => {
        button('Edit')!.click()
        // Another chat in its tab: the box goes.
        field.remove()
        await new Promise((done) => setTimeout(done, 0))
      })
      expect(takeBack('c1')?.parts).toEqual([{ text: 'fix the header' }])
      await act(() => root!.unmount())
      document.body.replaceChildren()
    }
  })

  it('keeps them too when its tab went behind another one', async () => {
    await draw(said([{ text: 'fix the header' }]))
    field.parentElement!.setAttribute('inert', '')
    await press('Edit')
    expect(takeBack('c1')?.parts).toEqual([{ text: 'fix the header' }])
  })

  it("hands a picture that can't be read back by its path", async () => {
    server.url = null
    await draw(said([{ image: 'shot.png', path: 'C:/t/gone.png' }]))
    await press('Edit')
    expect(takeBack('c1')?.parts).toEqual([{ file: { name: 'shot.png', path: 'C:/t/gone.png' } }])
  })

  it('offers only Remove for a message with a file that could not go back', async () => {
    await draw(said([{ file: 'notes.txt' }, { text: 'read this' }]))
    expect(button('Edit')).toBeNull()
    expect(button('Remove')).toBeTruthy()
  })
})
