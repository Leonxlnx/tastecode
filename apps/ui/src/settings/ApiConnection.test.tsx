// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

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
const inputs = () => [...page.querySelectorAll('input')]
const type = (at: number, value: string) =>
  act(async () => {
    const input = inputs()[at]!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const NAME = 0
const KEY = 2

it('lets go of a key, and of why it was refused, when the form is closed', async () => {
  await toggle()
  await type(NAME, 'Work')
  await type(KEY, 'sk-secret')
  answer.error = 'This key was refused.'
  await act(async () => page.querySelector<HTMLElement>('form [type="submit"]')!.click())
  expect(answer.saved).toBe(1)
  expect(page.querySelector('[role="alert"]')?.textContent).toBe('This key was refused.')
  expect(inputs()[KEY]!.value).toBe('sk-secret')
  await toggle()
  await folded()
  expect(page.querySelector('form')).toBeNull()
  await toggle()
  expect(inputs()[KEY]!.value).toBe('')
  expect(page.querySelector('[role="alert"]')).toBeNull()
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
  expect(document.activeElement).toBe(inputs()[NAME])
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
  await type(NAME, 'Work')
  await type(KEY, 'sk-secret')
  inputs()[KEY]!.focus()
  answer.error = 'This key was refused.'
  await act(async () => page.querySelector<HTMLElement>('form [type="submit"]')!.click())
  await act(async () => void closeInnermost())
  expect(document.activeElement).toBe(add)
})
