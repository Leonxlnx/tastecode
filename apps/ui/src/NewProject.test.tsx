// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const made = vi.hoisted(() => ({ value: {} as { path?: string; error?: string; note?: string } }))
const closeNewProject = vi.hoisted(() => vi.fn())
const addFolder = vi.hoisted(() => vi.fn(async () => undefined))
const cloneProject = vi.hoisted(() =>
  vi.fn<
    (
      parent: string,
      url: string,
      name?: string,
      signal?: AbortSignal,
    ) => Promise<{ path?: string; error?: string }>
  >(),
)

vi.mock('./connect', () => ({
  createProject: vi.fn(async () => made.value),
  cloneProject,
  projectsHome: vi.fn(async () => 'E:/code'),
}))
vi.mock('./workspace', () => ({ addFolder }))
vi.mock('./host', () => ({ pickFolder: vi.fn() }))
vi.mock('./projectDialog', () => ({ closeNewProject }))
// happy-dom has no popovers, and no workers for the busy spinner.
vi.mock('./Tip', () => ({ Tip: () => null }))
vi.mock('./icons', async (actual) => ({
  ...(await actual<typeof import('./icons')>()),
  RunningIcon: () => null,
}))

import { NewProject } from './NewProject'

const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 150)))

describe('New project', () => {
  let page: HTMLDivElement
  let root: Root
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    page = document.createElement('div')
    page.className = 'nd'
    document.body.append(page)
    root = createRoot(page)
    closeNewProject.mockReset()
    addFolder.mockClear()
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    page.remove()
  })

  const create = async () => {
    const done = vi.fn()
    await act(async () => root.render(<NewProject start="empty" onDone={done} />))
    await settle()
    const name = page.querySelector<HTMLInputElement>('input[aria-label="Name"]')!
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(name, 'shop')
      name.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const go = page.querySelector<HTMLButtonElement>('.yl-np__go')!
    await act(async () => go.click())
    await settle()
    return { done, go }
  }

  // gaps LATER (G-03): a project made with git on a computer without git said nothing.
  it('says the project was made without a repository, and closes on Done', async () => {
    made.value = {
      path: 'E:/code/shop',
      note: 'Git isn’t installed, so shop was made without a repository.',
    }
    const { done, go } = await create()
    expect(addFolder).toHaveBeenCalledOnce()
    expect(done).toHaveBeenCalledOnce()
    const note = page.querySelector('.yl-np__error')!
    expect(note.textContent).toBe('Git isn’t installed, so shop was made without a repository.')
    expect(note.hasAttribute('data-note')).toBe(true)
    expect(go.textContent).toContain('Done')
    await settle()
    expect(closeNewProject).not.toHaveBeenCalled()
    await act(async () => go.click())
    await settle()
    expect(closeNewProject).toHaveBeenCalledOnce()
    expect(addFolder).toHaveBeenCalledOnce()
  })

  const typeInto = (input: HTMLInputElement, words: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, words)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })

  // The clone went on and, once done, added the project and opened a new chat.
  it('calls the clone off when it is closed, and adds nothing when git answers', async () => {
    let answer = (_made: { path?: string; error?: string }) => {}
    cloneProject.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const done = vi.fn()
    await act(async () => root.render(<NewProject start="clone" onDone={done} />))
    await settle()
    await typeInto(
      page.querySelector<HTMLInputElement>('input[aria-label="Repository address"]')!,
      'https://example.invalid/shop.git',
    )
    await act(async () => page.querySelector<HTMLButtonElement>('.yl-np__go')!.click())
    const signal = cloneProject.mock.calls[0]![3]!
    expect(signal.aborted).toBe(false)
    await act(async () => page.querySelector<HTMLButtonElement>('.yl-np__cancel')!.click())
    expect(signal.aborted).toBe(true)
    await act(async () => answer({ path: 'E:/code/shop' }))
    await settle()
    expect(closeNewProject).toHaveBeenCalledOnce()
    expect(addFolder).not.toHaveBeenCalled()
    expect(done).not.toHaveBeenCalled()
  })

  it('takes Enter and Escape of an input method as typing', async () => {
    made.value = { path: 'E:/code/shop' }
    const done = vi.fn()
    await act(async () => root.render(<NewProject start="empty" onDone={done} />))
    await settle()
    const name = page.querySelector<HTMLInputElement>('input[aria-label="Name"]')!
    await typeInto(name, 'にほん')
    const press = (init: KeyboardEventInit) =>
      act(async () => {
        name.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
        )
      })
    await press({ key: 'Enter', isComposing: true })
    await press({ key: 'Escape', isComposing: true })
    await settle()
    expect(addFolder).not.toHaveBeenCalled()
    expect(closeNewProject).not.toHaveBeenCalled()
    await press({ key: 'Enter' })
    await settle()
    expect(addFolder).toHaveBeenCalledOnce()
  })

  it('closes at once when there is nothing to say', async () => {
    made.value = { path: 'E:/code/shop' }
    await create()
    expect(page.querySelector('.yl-np__error')!.textContent).toBe('')
    expect(closeNewProject).toHaveBeenCalledOnce()
  })
})
