// @vitest-environment happy-dom
import type { HostMessage } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  sent: [] as { type: string; id?: string }[],
  listeners: [] as ((message: unknown) => void)[],
}))
vi.mock('./host', () => ({
  host: {
    engine: true,
    send: (message: { type: string }) => fake.sent.push(message),
    on: (listener: (message: unknown) => void) => fake.listeners.push(listener),
  },
}))
vi.mock('./running', () => ({ drawRunning: () => () => {} }))
vi.mock('./settings/Usage', () => ({ usageAvailable: false }))

const { FeedbackSheet } = await import('./Feedback')
const { paletteActions, profilePick } = await import('./features/entries')
const { FEEDBACK_MAX, keepFeedback, keptFeedback, openFeedback, NOT_SENT } =
  await import('./features/feedback/feedback')
const { useNotice, doneNotice } = await import('./features/sidebar/store')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let page: HTMLElement
let notice: ReturnType<typeof useNotice> = null
function Page() {
  notice = useNotice()
  return <FeedbackSheet />
}
const hear = (message: HostMessage) =>
  act(async () => {
    for (const listener of fake.listeners) listener(message)
  })
const field = () => document.querySelector<HTMLTextAreaElement>('.f-feedback__message')
const button = (words: string) =>
  [...document.querySelectorAll('button')].find((one) => one.textContent?.includes(words))!
const open = (message?: string) =>
  act(async () => void openFeedback('account_menu', message ? { message } : {}))
const type = (words: string) =>
  act(async () => {
    const box = field()!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, words)
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
const close = async () => {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await act(async () => new Promise((done) => setTimeout(done, 150)))
  expect(field()).toBeNull()
}
const sends = () => fake.sent.filter((one) => one.type === 'feedback.send')
const press = (words: string) => act(async () => button(words).click())

beforeEach(async () => {
  fake.sent = []
  while (keptFeedback()) keepFeedback(undefined, keptFeedback())
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  act(() => root.render(<Page />))
  await hear({ type: 'feedback.status', status: { known: true, enabled: true } })
  if (notice) act(() => doneNotice(notice!.n))
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

describe('Send feedback', () => {
  it('only opens from Help, search or /feedback while the inbox is available', async () => {
    const action = () => paletteActions().find((item) => item.id === 'feedback')
    const previous = action()!
    await hear({ type: 'feedback.status', status: { known: true, enabled: false } })
    expect(action()).toBeUndefined()
    expect(profilePick('help-1')).toBe(false)
    expect(openFeedback('slash_command')).toBe(false)
    act(() => previous.run())
    expect(field()).toBeNull()
    expect(fake.sent).not.toContainEqual({ type: 'feedback.check' })

    await hear({ type: 'feedback.status', status: { known: true, enabled: true } })
    expect(action()?.label).toBe('Send feedback…')
    act(() => void profilePick('help-1'))
    expect(field()).not.toBeNull()
    await close()
  })

  it('has a text that was not sent again when it opens', async () => {
    await open()
    await type('The diff jumps when I scroll.')
    await close()
    await open()
    expect(field()!.value).toBe('The diff jumps when I scroll.')
    // Words of its own come first.
    await close()
    await open('Something else')
    expect(field()!.value).toBe('Something else')
    // Closed as they were, they don't take the place of what was kept.
    await close()
    await open()
    expect(field()!.value).toBe('The diff jumps when I scroll.')
  })

  it('keeps a text beside the one that was kept before it', async () => {
    await open()
    await type('The diff jumps when I scroll.')
    await close()
    await open('Quick note')
    await type('Quick note, longer')
    await close()
    await open()
    expect(field()!.value).toBe('The diff jumps when I scroll.\n\nQuick note, longer')
    // Closed and opened again it stays one text, once.
    await close()
    await open()
    expect(field()!.value).toBe('The diff jumps when I scroll.\n\nQuick note, longer')
    // Too long for one message: the older one is there once the newer is gone.
    const long = 'x'.repeat(FEEDBACK_MAX)
    await type(long)
    await close()
    await open('Quick note')
    await type('Another')
    await close()
    await open()
    expect(field()!.value).toBe('Another')
    await type('')
    await close()
    await open()
    expect(field()!.value).toBe(long)
  })

  it('keeps the text kept before when the words it was opened with are sent, or fail', async () => {
    await open()
    await type('The diff jumps when I scroll.')
    await close()
    const sendAndClose = async () => {
      await open('Quick note')
      await press('Send')
      await close()
      return sends().at(-1)!.id!
    }
    await hear({ type: 'feedback.sent', id: await sendAndClose(), ok: true })
    await open()
    expect(field()!.value).toBe('The diff jumps when I scroll.')
    await close()
    const id = await sendAndClose()
    await hear({ type: 'feedback.sent', id, ok: false, failure: 'unreachable', lost: true })
    // It may have arrived, so it is sent again by itself.
    await open()
    expect(field()!.value).toBe('Quick note')
    await press('Send')
    expect(sends().at(-1)!.id).toBe(id)
    await hear({ type: 'feedback.sent', id, ok: true })
    await close()
    await open()
    expect(field()!.value).toBe('The diff jumps when I scroll.')
  })

  it('says a send that failed after it was closed, and keeps the text', async () => {
    await open()
    await type('The diff jumps when I scroll.')
    await press('Send')
    const id = sends()[0]!.id!
    await close()
    expect(notice).toBeNull()
    await hear({ type: 'feedback.sent', id, ok: false, failure: 'unreachable', lost: true })
    expect(notice?.text).toBe(NOT_SENT)
    await open()
    expect(field()!.value).toBe('The diff jumps when I scroll.')
    // The first may have arrived: the same send again.
    await press('Send')
    expect(sends()[1]!.id).toBe(id)
  })

  it('still sends when it is opened again, and keeps nothing that arrived', async () => {
    await open()
    await type('Nice work.')
    await press('Send')
    const id = sends()[0]!.id!
    await close()
    await open()
    expect(document.body.textContent).toContain('Sending…')
    await hear({ type: 'feedback.sent', id, ok: true })
    expect(document.body.textContent).toContain('Thanks.')
    await close()
    await open()
    expect(field()!.value).toBe('')
    // And one that arrived while it was closed.
    await type('More of it.')
    await press('Send')
    await close()
    await hear({ type: 'feedback.sent', id: sends()[1]!.id!, ok: true })
    await open()
    expect(field()!.value).toBe('')
    expect(notice).toBeNull()
  })
})
