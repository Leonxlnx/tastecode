// @vitest-environment happy-dom
import type { MemoriesState, Memory } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  memories: undefined as unknown,
  asked: { n: 0 } as { project?: string; n: number },
  taken: 0,
  saved: vi.fn(),
  removed: vi.fn(),
  undone: vi.fn(),
  finished: vi.fn(),
  switched: vi.fn(),
}))
vi.mock('../features/memories/memories', async (real) => ({
  ...(await real<typeof import('../features/memories/memories')>()),
  useMemories: () => fake.memories,
  useMemoryAsked: () => fake.asked,
  takeMemoryAsked: () =>
    fake.asked.n === fake.taken ? undefined : ((fake.taken = fake.asked.n), fake.asked),
  saveMemory: fake.saved,
  removeWithUndo: fake.removed,
  undoRemoving: fake.undone,
  finishRemoving: fake.finished,
  switchMemory: fake.switched,
}))
vi.mock('../workspace', async (real) => ({
  ...(await real<typeof import('../workspace')>()),
  allProjects: () => [
    { id: 'E:/app', name: 'App', path: 'E:/app', main: 'main', branches: [], opened: true },
    { id: 'E:/site', name: 'Site', path: 'E:/site', main: 'main', branches: [], opened: true },
  ],
  settingsProjectOf: () => ({ id: 'E:/app', name: 'App' }),
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
const { Memories } = await import('./Memories')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLElement
let root: Root
beforeEach(() => {
  vi.clearAllMocks()
  fake.asked = { n: 0 }
  fake.taken = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const SHORT: Memory = { id: 1, text: 'Keep answers short.' }
const DASHES: Memory = { id: 2, text: 'No em dashes.', project: 'E:/app' }
const PRICES: Memory = { id: 3, text: 'Leave the prices.', project: 'E:/gone', gone: true }
const show = (state: Partial<MemoriesState> = {}, leaving: number[] = []) => {
  fake.memories = {
    known: true,
    available: true,
    on: true,
    list: [],
    ...state,
    leaving: new Set(leaving),
  }
  act(() => root.render(<Memories />))
}
const button = (words: string) =>
  [...host.querySelectorAll('button')].find(
    (one) => one.textContent === words || one.getAttribute('aria-label') === words,
  )!
const field = (label: string) =>
  host.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!
const fill = (at: HTMLTextAreaElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(at, value)
    at.dispatchEvent(new Event('input', { bubbles: true }))
  })
const press = (at: HTMLElement, key: string) =>
  act(() => void at.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
const groups = () =>
  [...host.querySelectorAll('section')].map((one) => [
    one.querySelector('h2')!.textContent,
    ...[...one.querySelectorAll('.f-mem__text')].map((text) => text.textContent),
  ])

it('lists what is for every project first, then each project, and says when a folder is gone', () => {
  show({ list: [DASHES, PRICES, SHORT] })
  expect(groups()).toEqual([
    ['Every project', 'Keep answers short.'],
    ['App', 'No em dashes.'],
    ['gone', 'Leave the prices.'],
  ])
  expect(host.querySelector('[data-where="E:/gone"]')!.textContent).toContain('Folder not found')
})

it('keeps a sentence for the project one works in with Enter, and is ready for the next', () => {
  show({ list: [SHORT] })
  const at = field('New memory')
  expect(button('Holds for: App')).toBeTruthy()
  expect(button('Add').disabled).toBe(true)
  // A break that was pasted would be two lines.
  fill(at, 'Use pnpm,\r\nnever npm. ')
  expect(at.value).toBe('Use pnpm, never npm. ')
  press(at, 'Enter')
  expect(fake.saved).toHaveBeenCalledExactlyOnceWith({
    text: 'Use pnpm, never npm.',
    project: 'E:/app',
  })
  show({ list: [SHORT], saving: true })
  show({ list: [SHORT, { id: 4, text: 'Use pnpm, never npm.', project: 'E:/app' }] })
  expect(at.value).toBe('')
  expect(host.querySelector('form [role="status"]')!.textContent).toBe('Kept for App')
})

it('keeps the words of one that is refused, and says why in the form', () => {
  const why =
    'This looks like a key or a password. Every agent would be told it, so it is not kept.'
  show()
  fill(field('New memory'), 'The key is abc.')
  act(() => button('Add').click())
  show({ saving: true })
  show({ failed: { what: 'save', why } })
  expect(host.querySelector('form [role="alert"]')!.textContent).toBe(why)
  expect(field('New memory').value).toBe('The key is abc.')
  fill(field('New memory'), 'The key is in the vault.')
  expect(host.querySelector('form')!.querySelector(':scope [data-open] [role="alert"]')).toBeNull()
})

it('changes one in its place, and closes once it is kept', async () => {
  show({ list: [SHORT, DASHES] })
  act(() => button('No em dashes.').click())
  const at = field('What to remember')
  expect(at.value).toBe('No em dashes.')
  fill(at, 'No dashes at all.')
  press(at, 'Enter')
  expect(fake.saved).toHaveBeenCalledExactlyOnceWith({
    id: 2,
    text: 'No dashes at all.',
    project: 'E:/app',
  })
  show({ list: [SHORT, DASHES], saving: true })
  show({ list: [SHORT, { ...DASHES, text: 'No dashes at all.' }] })
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 260)))
  expect(field('What to remember')).toBeNull()
  // Nothing changed: nothing is asked.
  act(() => button('Keep answers short.').click())
  act(() => button('Save').click())
  expect(fake.saved).toHaveBeenCalledOnce()
})

it('removes one with Undo in its place', () => {
  show({ list: [SHORT, DASHES] })
  act(() => button('Remove: No em dashes.').click())
  expect(fake.removed).toHaveBeenCalledWith(2, expect.any(Function))
  show({ list: [SHORT, DASHES] }, [2])
  expect(groups()[1]).toEqual(['App', 'Removed'])
  act(() => button('Undo').click())
  expect(fake.undone).toHaveBeenCalledWith(2)
  expect(fake.finished).not.toHaveBeenCalled()
  act(() => root.render(null))
  expect(fake.finished).toHaveBeenCalled()
})

it('says when a place is full, and how long a long sentence is', () => {
  const list = Array.from({ length: 20 }, (_, at): Memory => ({
    id: at + 10,
    text: `Rule ${at}`,
    project: 'E:/app',
  }))
  show({ list })
  fill(field('New memory'), 'One more.')
  const note = () => host.querySelector('form [role="status"]')!.textContent
  expect(note()).toBe('20 of 20. Remove one first.')
  expect(button('Add').disabled).toBe(true)
  expect(host.querySelector('.f-mem__count')!.textContent).toBe('20 of 20')
  show({ list: list.slice(1) })
  expect(button('Add').disabled).toBe(false)
  fill(field('New memory'), 'x'.repeat(300))
  expect(note()).toBe('300 of 300')
  expect(field('New memory').maxLength).toBe(300)
})

it('takes no new one while it is off, and lets the others be changed', () => {
  show({ on: false, list: [SHORT] })
  expect(field('New memory').disabled).toBe(true)
  expect(button('Add').disabled).toBe(true)
  expect(host.textContent).toContain('Off. Nothing new is saved, and no agent gets these')
  act(() => host.querySelector<HTMLElement>('[role="switch"]')!.click())
  expect(fake.switched).toHaveBeenCalledWith(true)
  act(() => button('Keep answers short.').click())
  expect(button('Save').disabled).toBe(false)
})

it('is set to the project it was opened at', () => {
  const there = { ...DASHES, project: 'E:/site' }
  fake.asked = { project: 'E:/site', n: 1 }
  show({ list: [SHORT, there] })
  expect(button('Holds for: Site')).toBeTruthy()
  // Right under the field: nobody has to scroll to what they came for.
  expect(groups().map(([name]) => name)).toEqual(['Site', 'Every project'])
  act(() => root.render(null))
  show({ list: [SHORT, there] })
  expect(button('Holds for: App')).toBeTruthy()
  expect(groups().map(([name]) => name)).toEqual(['Every project', 'Site'])
})

it('says so when nothing is remembered yet', () => {
  show()
  expect(host.textContent).toContain('Nothing remembered yet')
  expect(groups()).toEqual([])
})

it('closes the form of one that went to another project, and has the keyboard on it there', () => {
  // Nothing lingers on a page that is not seen, nor where motion is reduced.
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  show({ list: [SHORT, DASHES] })
  act(() => button('No em dashes.').click())
  const at = field('What to remember')
  at.focus()
  fill(at, 'No dashes.')
  press(at, 'Enter')
  const there = [SHORT, { ...DASHES, text: 'No dashes.', project: 'E:/site' }]
  show({ list: there, saving: true })
  show({ list: there })
  expect(field('What to remember')).toBeNull()
  expect(groups()).toEqual([
    ['Every project', 'Keep answers short.'],
    ['Site', 'No dashes.'],
  ])
  expect(document.activeElement).toBe(button('No dashes.'))
  hidden.mockRestore()
})

it('says in a form only what came of its own words', async () => {
  const why = 'There is room for 20 in each project. Remove one first.'
  show({ list: [SHORT, DASHES] })
  fill(field('New memory'), 'One more.')
  act(() => button('Add').click())
  show({ list: [SHORT, DASHES], saving: true })
  act(() => button('No em dashes.').click())
  fill(field('What to remember'), 'No dashes.')
  act(() => button('Save').click())
  show({ list: [SHORT, DASHES], saving: true, failed: { what: 'save', why } })
  const after = [SHORT, { ...DASHES, text: 'No dashes.' }]
  show({ list: after, failed: { what: 'save', why } })
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 260)))
  expect(field('What to remember')).toBeNull()
  expect(field('New memory').value).toBe('One more.')
  // What is asked next has an answer of its own.
  show({ list: after, failed: { what: 'switch', why: 'The database is busy.' } })
  expect(host.querySelector('form [role="alert"]')!.textContent).toBe(why)
})

it('has the keyboard in the field again once what its button sent is answered', () => {
  show()
  fill(field('New memory'), 'Use pnpm.')
  button('Add').focus()
  act(() => button('Add').click())
  show({ saving: true })
  show({ list: [{ id: 4, text: 'Use pnpm.', project: 'E:/app' }] })
  expect(document.activeElement).toBe(field('New memory'))
})

it('does not say under one that is removed why that failed before', () => {
  const failed = { what: 'remove' as const, id: 2, why: 'The database is busy.' }
  show({ list: [DASHES], failed })
  expect(host.querySelector('section [role="alert"]')!.textContent).toBe(failed.why)
  show({ list: [DASHES], failed }, [2])
  expect(host.querySelector('section [data-open] [data-open] [role="alert"]')).toBeNull()
})
