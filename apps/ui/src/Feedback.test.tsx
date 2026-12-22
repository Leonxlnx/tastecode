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

const { FeedbackSheet } = await import('./Feedback')
const { keepFeedback, openFeedback, NOT_SENT } = await import('./features/feedback/feedback')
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
  keepFeedback(undefined)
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
