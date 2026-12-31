// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { chosenIn, fieldIn, pickIn, typeInto } from './Form.test-support'

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
  revealEntry: () => {},
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
const answer = vi.hoisted(() => ({ error: undefined as string | undefined, saved: 0 }))
vi.mock('../features/agentset/store', async (original) => ({
  ...(await original<object>()),
  saveConnection: async () => {
    answer.saved += 1
    return answer.error
  },
}))

const { ApiConnections } = await import('./ApiConnection')
const { closeInnermost } = await import('./escape')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}
// The menus glide their highlight, which the test page can't.
Element.prototype.animate ??= (() => ({ cancel: () => {}, finished: Promise.resolve() })) as never

let root: Root
let page: HTMLElement
beforeEach(() => {
  Object.assign(answer, { error: undefined, saved: 0 })
  page = document.createElement('div')
  page.className = 'nd'
  document.body.append(page)
  root = createRoot(page)
  act(() => root.render(<ApiConnections connections={[]} />))
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

const toggle = () => act(async () => page.querySelector<HTMLElement>('.yl-set__add')!.click())
/** Until what closed has folded away (Fold.tsx), and the form is brought into view. */
const folded = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 280)))
const field = (label: string) => fieldIn(page, label)
const type = (label: string, value: string) => typeInto(field(label), value)
const cancel = () => act(async () => page.querySelector<HTMLElement>('.f-form__cancel')!.click())

it('lets go of a key, and of why it was refused, when the form is closed', async () => {
  await toggle()
  await type('Name', 'Work')
  await type('Key', 'sk-secret')
  answer.error = 'This key was refused.'
  await act(async () => page.querySelector<HTMLElement>('form [type="submit"]')!.click())
  expect(answer.saved).toBe(1)
  expect(page.querySelector('[role="alert"]')?.textContent).toBe('This key was refused.')
  expect(field('Key').value).toBe('sk-secret')
  await cancel()
  await folded()
  expect(page.querySelector('form')).toBeNull()
  await toggle()
  expect(field('Key').value).toBe('')
  expect(page.querySelector('[role="alert"]')).toBeNull()
})

it('needs only the key for a service it knows, and a name for any other', async () => {
  await toggle()
  await folded()
  expect(document.activeElement).toBe(field('Key'))
  const add = () => page.querySelector<HTMLButtonElement>('form [type="submit"]')!
  expect(chosenIn(page, 'Service')).toBe('OpenAI')
  expect(add().disabled).toBe(true)
  await type('Key', 'sk-secret')
  expect(add().disabled).toBe(false)
  await type('Address', 'http://example.com/v1')
  expect(add().disabled).toBe(true)
  expect(page.querySelector('[role="alert"]')?.textContent).toContain('needs https')
  await pickIn(page, 'Service', 'Other')
  await type('Address', 'https://example.com/v1')
  expect(add().disabled, 'nobody can tell what to call it').toBe(true)
  await type('Name', 'My models')
  expect(add().disabled).toBe(false)
})

it('brings the form into view: it opens at the end of a long page', async () => {
  const seen = vi.fn()
  HTMLElement.prototype.scrollIntoView = seen
  await toggle()
  await folded()
  expect(seen).toHaveBeenCalled()
})

it('gives the keyboard back to its button on Escape, and leaves it where you put it', async () => {
  const add = page.querySelector<HTMLElement>('.yl-set__add')!
  add.focus()
  await toggle()
  await folded()
  expect(document.activeElement).toBe(field('Key'))
  await act(async () => void expect(closeInnermost()).toBe(true))
  expect(document.activeElement).toBe(add)

  await toggle()
  const other = document.createElement('button')
  page.append(other)
  other.focus()
  await act(async () => void closeInnermost())
  expect(document.activeElement).toBe(other)
})

it('still knows its button after a key was refused', async () => {
  const add = page.querySelector<HTMLElement>('.yl-set__add')!
  add.focus()
  await toggle()
  await type('Name', 'Work')
  await type('Key', 'sk-secret')
  field('Key').focus()
  answer.error = 'This key was refused.'
  await act(async () => page.querySelector<HTMLElement>('form [type="submit"]')!.click())
  // Something is written in it: the first one asks, the second closes.
  await act(async () => void closeInnermost())
  await act(async () => void closeInnermost())
  expect(document.activeElement).toBe(add)
})
