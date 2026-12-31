// @vitest-environment happy-dom
import type { PromptsState } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  prompts: undefined as unknown,
  saved: vi.fn(),
  removed: vi.fn(),
}))
vi.mock('../features/prompts/prompts', async (real) => ({
  ...(await real<typeof import('../features/prompts/prompts')>()),
  usePrompts: () => fake.prompts,
  savePrompt: fake.saved,
  removePrompt: fake.removed,
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
const { SavedPrompts } = await import('./SavedPrompts')
const { closeInnermost } = await import('./escape')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLElement
let root: Root
beforeEach(() => {
  vi.clearAllMocks()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const REVIEW = { id: 'p1', name: 'Review', text: 'Review the diff.' }
const show = (state: Partial<PromptsState>) => {
  fake.prompts = { known: true, available: true, list: [], ...state }
  act(() => root.render(<SavedPrompts />))
}
const button = (words: string) =>
  [...host.querySelectorAll('button')].find(
    // The first one says beside it how a prompt is used.
    (one) => one.textContent?.replace('Type / in the chat box to use one', '') === words,
  )!
const fill = (selector: string, value: string) =>
  act(() => {
    const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })

it('keeps a new prompt, and its words while the server refuses it', async () => {
  show({})
  act(() => button('New prompt').click())
  fill('input', ' Review ')
  fill('textarea', 'Review the diff.')
  act(() => button('Add').click())
  expect(fake.saved).toHaveBeenCalledWith({ name: 'Review', text: 'Review the diff.' })
  show({ saving: true })
  show({ failed: 'There is room for 200 saved prompts.' })
  expect(host.querySelector('textarea')?.value).toBe('Review the diff.')
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('room for 200')
  act(() => button('Add').click())
  show({ saving: true })
  show({ list: [REVIEW] })
  // The form closes its place first (Fold.tsx), out of reach meanwhile.
  expect(host.querySelector('form')!.closest('[inert]')).not.toBeNull()
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 260)))
  expect(host.querySelector('form')).toBeNull()
  expect(host.querySelector('.yl-set__name')?.textContent).toBe('Review')
})

it('closes the form of a prompt that is removed meanwhile', () => {
  show({ list: [REVIEW] })
  act(() => button('Edit').click())
  expect(host.querySelector('form')).not.toBeNull()
  show({ list: [] })
  // It closes its place first (Fold.tsx), out of reach meanwhile.
  expect(host.querySelector('form')!.closest('[inert]')).not.toBeNull()
})

it('opens an empty form while the last one is still closing', () => {
  show({})
  act(() => button('New prompt').click())
  fill('input', 'Review')
  act(() => button('Cancel').click())
  expect(host.querySelector('form')!.closest('[inert]')).not.toBeNull()
  act(() => button('New prompt').click())
  expect(host.querySelector('form')!.closest('[inert]')).toBeNull()
  expect(host.querySelector('input')?.value).toBe('')
})

it('puts the form in the place of the row it was opened from', () => {
  show({ list: [REVIEW, { ...REVIEW, id: 'p2', name: 'Explain' }] })
  const add = () => button('New prompt').closest('[inert]')
  act(() => button('New prompt').click())
  expect(add()).not.toBeNull()
  expect(host.querySelector('form')?.getAttribute('aria-label')).toBe('New prompt')
  act(() => button('Cancel').click())
  expect(add()).toBeNull()
  act(() => button('Edit').click())
  const [first, second] = [...host.querySelectorAll('.yl-set__card > *')]
  expect(first!.querySelector('form')?.getAttribute('aria-label')).toBe('Change Review')
  expect(second!.querySelector('form')).toBeNull()
  expect(add()).toBeNull()
})

// Add stayed gray for want of a name, though its own words name a prompt well enough.
it('takes the first words for its name where none is given, and says how it is typed', () => {
  show({})
  act(() => button('New prompt').click())
  expect(button('Add').disabled).toBe(true)
  fill('textarea', 'Review the diff. Say what needs a fix.')
  expect(button('Add').disabled).toBe(false)
  expect(host.querySelector('form')!.textContent).toContain('Type /Review-the-diff to use it')
  act(() => button('Add').click())
  expect(fake.saved).toHaveBeenCalledWith({
    name: 'Review the diff',
    text: 'Review the diff. Say what needs a fix.',
  })
})

it('removes one only after asking, and shows nothing where none can be kept', () => {
  show({ list: [REVIEW] })
  act(() => button('Remove').click())
  expect(fake.removed).not.toHaveBeenCalled()
  act(() => button('Remove').click())
  expect(fake.removed).toHaveBeenCalledWith('p1')
  show({ available: false })
  expect(host.textContent).toBe('')
})

// The next, empty one opened with why the last one was not kept.
it('says a refusal in the form it was of, not in the next one', () => {
  show({ failed: 'There is room for 200 saved prompts.' })
  act(() => button('New prompt').click())
  expect(host.querySelector('form [role="alert"]')).toBeNull()
})

// Escape closed all of Settings, and what was typed went with it.
it('has Escape close the form or the question first', () => {
  const escape = () => {
    let closed = false
    act(() => void (closed = closeInnermost()))
    return closed
  }
  show({ list: [REVIEW] })
  act(() => button('New prompt').click())
  expect(escape()).toBe(true)
  expect(host.querySelector('form')!.closest('[inert]')).not.toBeNull()
  act(() => button('Remove').click())
  expect(host.textContent).toContain('Remove Review?')
  expect(escape()).toBe(true)
  expect(host.textContent).not.toContain('Remove Review?')
  expect(escape()).toBe(false)
})
