// @vitest-environment happy-dom
import type { MemoriesState, Memory } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  memories: undefined as unknown as { known: boolean; available: boolean; list: unknown[] },
  tell: [] as (() => void)[],
  saved: vi.fn(),
  removed: vi.fn(),
}))
vi.mock('../features/memories/memories', async (real) => {
  const { useSyncExternalStore } = await import('react')
  // The line hears of a change by itself, whatever is drawn around it.
  const use = <T,>(read: () => T) =>
    useSyncExternalStore((listener) => {
      fake.tell.push(listener)
      return () => void fake.tell.splice(fake.tell.indexOf(listener), 1)
    }, read)
  return {
    ...(await real<typeof import('../features/memories/memories')>()),
    useMemories: () => use(() => fake.memories),
    useHasMemory: () => use(() => fake.memories.known && fake.memories.available),
    useMemory: (id: number) =>
      use(() => (fake.memories.list as Memory[]).find((one) => one.id === id)),
    saveMemory: fake.saved,
    removeMemory: fake.removed,
  }
})
vi.mock('./store', async (real) => ({
  ...(await real<typeof import('./store')>()),
  useSummary: (id: string | null) => (id === 'c1' ? { id, cwd: 'E:/app' } : null),
}))
const { Notice } = await import('./items')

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

const KEPT: Memory = { id: 7, text: 'No em dashes.', project: 'E:/app' }
const show = (list: Memory[], state: Partial<MemoriesState> = {}, kept = KEPT, chat = 'c1') => {
  fake.memories = { known: true, available: true, list, ...state }
  const text = `Remembered for ${kept.project ? 'this' : 'every'} project: ${kept.text}`
  const item = { id: 'memory-1', kind: 'notice' as const, text, memory: kept }
  act(() => {
    root.render(<Notice item={item} chat={chat} />)
    for (const listener of fake.tell) listener()
  })
}
const buttons = () => [...host.querySelectorAll('button')].map((one) => one.textContent)
const press = (words: string) =>
  act(() => [...host.querySelectorAll('button')].find((one) => one.textContent === words)!.click())
const said = () => host.querySelector('p')!.textContent!.trim()

it('takes it back with Undo, and says then that it is no longer remembered', () => {
  show([KEPT])
  expect(said()).toContain('Remembered for this project: No em dashes.')
  press('Undo')
  expect(fake.removed).toHaveBeenCalledExactlyOnceWith(7)
  show([])
  expect(said()).toBe('No longer remembered')
  expect(buttons()).toEqual([])
})

it('changes between this project and every project in the line', () => {
  show([KEPT])
  press('For every project')
  expect(fake.saved).toHaveBeenLastCalledWith({ id: 7, text: 'No em dashes.', project: undefined })
  show([{ id: 7, text: 'No em dashes.' }])
  expect(said()).toContain('Remembered for every project: No em dashes.')
  press('Only this project')
  expect(fake.saved).toHaveBeenLastCalledWith({ id: 7, text: 'No em dashes.', project: 'E:/app' })
  const why = 'There is room for 20 in each project. Remove one first.'
  show([{ id: 7, text: 'No em dashes.' }], { failed: { what: 'save', id: 7, why } })
  expect(host.querySelector('[role="alert"]')!.textContent).toBe(why)
})

it('knows this project by the chat where the sentence was for every one', () => {
  const everywhere = { id: 7, text: 'No em dashes.' }
  show([everywhere], {}, everywhere)
  expect(buttons()).toEqual(['Only this project', 'Undo'])
  // A chat with no project has none to choose.
  show([everywhere], {}, everywhere, 'c2')
  expect(buttons()).toEqual(['Undo'])
})

it('says what Settings made of it since, and does not take that back', () => {
  show([{ ...KEPT, text: 'No dashes at all.' }])
  expect(said()).toContain('Remembered for this project: No dashes at all.')
  expect(buttons()).toEqual(['For every project'])
  show([{ ...KEPT, project: 'E:/site' }])
  expect(said()).toContain('Remembered for site: No em dashes.')
  expect(buttons()).toEqual(['Undo'])
})

it('leaves the words as they were with an older server, and until the list is read', () => {
  show([], { available: false })
  expect(said()).toBe('Remembered for this project: No em dashes.')
  show([], { known: false })
  expect(said()).toBe('Remembered for this project: No em dashes.')
  expect(buttons()).toEqual([])
})

it('keeps the keyboard where it is, asks once, and says what came of it', () => {
  const button = (words: string) =>
    [...host.querySelectorAll('button')].find((one) => one.textContent === words)!
  show([KEPT])
  const status = host.querySelector('[role="status"]')!
  expect(status.textContent).toBe('Remembered for this project: No em dashes.')
  button('For every project').focus()
  press('For every project')
  show([KEPT], { saving: true })
  expect(document.activeElement).toBe(button('For every project'))
  press('For every project')
  press('Undo')
  expect(fake.saved).toHaveBeenCalledOnce()
  expect(fake.removed).not.toHaveBeenCalled()
  show([{ id: 7, text: 'No em dashes.' }])
  expect(document.activeElement).toBe(button('Only this project'))

  button('Undo').focus()
  press('Undo')
  show([])
  // The same place says it, so that it is read out.
  expect(host.querySelector('[role="status"]')).toBe(status)
  expect(status.textContent).toBe('No longer remembered')
  expect(document.activeElement).toBe(host.querySelector('p'))
})

it('leaves the keyboard alone where Settings removed the sentence', () => {
  show([KEPT])
  const before = document.activeElement
  show([])
  expect(document.activeElement).toBe(before)
})
