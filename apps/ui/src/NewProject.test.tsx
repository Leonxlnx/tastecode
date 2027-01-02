// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const made = vi.hoisted(() => ({ value: {} as { path?: string; error?: string; note?: string } }))
const closeNewProject = vi.hoisted(() => vi.fn())
const addFolder = vi.hoisted(() => vi.fn(async () => undefined))
const openFolders = vi.hoisted(() => vi.fn(async (_paths: string[]) => undefined))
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

const createProject = vi.hoisted(() =>
  vi.fn<
    (
      parent: string,
      name: string,
      git: boolean,
      signal?: AbortSignal,
    ) => Promise<{ path?: string; error?: string; note?: string; noPlace?: boolean }>
  >(),
)

vi.mock('./connect', () => ({
  createProject,
  cloneProject,
  projectsHome: vi.fn(async () => 'E:/code'),
}))
vi.mock('./workspace', () => ({
  addFolder,
  openFolders,
  // One of them is a project already, written down with other slashes.
  projectAt: (path: string) => (path === 'E:/code/known' ? 'E:\\code\\known' : undefined),
}))
const placeProjects = vi.hoisted(() => vi.fn<(paths: string[], folder: string | null) => void>())
vi.mock('./features/folders/folders', () => ({ placeProjects }))
const pickFolder = vi.hoisted(() => vi.fn<() => Promise<string | null>>(async () => null))
const pickFolders = vi.hoisted(() => vi.fn<() => Promise<string[]>>(async () => []))
vi.mock('./host', () => ({ pickFolder, pickFolders }))
const foldersOf = vi.hoisted(() => vi.fn<() => Promise<string[]>>(async () => []))
vi.mock('./features/sidebar/folderDrop', () => ({
  foldersIn: (transfer: DataTransfer) => transfer.files.length,
  foldersOf,
}))
vi.mock('./projectDialog', () => ({ closeNewProject }))
// happy-dom has no popovers, and no workers for the busy spinner.
vi.mock('./Tip', () => ({ Tip: () => null }))
vi.mock('./icons', async (actual) => ({
  ...(await actual<typeof import('./icons')>()),
  RunningIcon: () => null,
}))

import { lastKind } from './features/projects/address'
import { NewProject } from './NewProject'

const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 150)))

describe('New project', () => {
  let page: HTMLDivElement
  let root: Root
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    // happy-dom draws no animations.
    Element.prototype.animate ??= (() => ({
      cancel() {},
      finished: Promise.resolve(),
    })) as unknown as typeof Element.prototype.animate
    page = document.createElement('div')
    page.className = 'nd'
    document.body.append(page)
    root = createRoot(page)
    closeNewProject.mockReset()
    addFolder.mockClear()
    openFolders.mockClear()
    placeProjects.mockClear()
    createProject.mockReset().mockImplementation(async () => made.value)
    cloneProject.mockReset()
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    page.remove()
    localStorage.clear()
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
    // The chat box behind the sheet takes the keyboard only once the sheet goes.
    expect(done).not.toHaveBeenCalled()
    const note = page.querySelector('.yl-np__error')!
    expect(note.textContent).toBe('Git isn’t installed, so shop was made without a repository.')
    expect(note.hasAttribute('data-note')).toBe(true)
    expect(go.textContent).toContain('Done')
    // It is made: there is nothing left to cancel.
    expect(page.querySelector('.yl-np__cancel')).toBeNull()
    // Nor another kind to choose: the arrow of its menu goes, too.
    const kind = page.querySelector<HTMLButtonElement>('.yl-np__kind')!
    expect(kind.disabled).toBe(true)
    expect(kind.querySelector('.yl-np__kind-chevron')).toBeNull()
    // Nor does a switch still say that git was set up.
    expect(page.querySelector('[role=switch]')?.closest('[inert]')).not.toBeNull()
    await settle()
    expect(closeNewProject).not.toHaveBeenCalled()
    await act(async () => go.click())
    await settle()
    expect(done).toHaveBeenCalledOnce()
    expect(closeNewProject).toHaveBeenCalledOnce()
    expect(addFolder).toHaveBeenCalledOnce()
  })

  const press = (key: string, more: KeyboardEventInit = {}) =>
    act(async () => {
      const on = document.activeElement ?? document.body
      on.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }),
      )
    })

  it('keeps Tab inside, and gives the keyboard back when it is closed', async () => {
    const from = document.createElement('button')
    page.before(from)
    from.focus()
    await act(async () => root.render(<NewProject start="empty" onDone={vi.fn()} />))
    await settle()
    const go = page.querySelector<HTMLButtonElement>('.yl-np__go')!
    const glyph = page.querySelector<HTMLButtonElement>('.yl-np__glyph')!
    go.focus()
    await press('Tab')
    expect(document.activeElement).toBe(glyph)
    await press('Tab', { shiftKey: true })
    expect(document.activeElement).toBe(go)
    await press('Escape')
    await settle()
    expect(closeNewProject).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(from)
    from.remove()
  })

  const typeInto = (input: HTMLInputElement, words: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, words)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })

  // The clone went on and, once done, added the project and opened a new chat.
  it('calls the clone off when it is closed, and adds nothing', async () => {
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
    // A stray click beside the sheet is no Cancel.
    const beside = page.querySelector('.yl-np__scrim')!
    await act(async () => beside.dispatchEvent(new Event('pointerdown', { bubbles: true })))
    expect(signal.aborted).toBe(false)
    await act(async () => page.querySelector<HTMLButtonElement>('.yl-np__cancel')!.click())
    expect(signal.aborted).toBe(true)
    await act(async () => answer({ error: 'The clone was cancelled.' }))
    await settle()
    expect(closeNewProject).toHaveBeenCalledOnce()
    expect(addFolder).not.toHaveBeenCalled()
    expect(done).not.toHaveBeenCalled()
  })

  // A clone takes minutes; the icon chosen in them was dropped, and a new name looked taken.
  it('adds a clone with the icon chosen while it ran, and holds what is being made', async () => {
    let answer = (_made: { path?: string; error?: string }) => {}
    cloneProject.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    await act(async () => root.render(<NewProject start="clone" onDone={vi.fn()} />))
    await settle()
    const address = page.querySelector<HTMLInputElement>('input[aria-label="Repository address"]')!
    await typeInto(address, 'https://example.invalid/shop.git')
    const name = page.querySelector<HTMLInputElement>('input[aria-label="Name"]')!
    expect(name.readOnly).toBe(false)
    await act(async () => page.querySelector<HTMLButtonElement>('.yl-np__go')!.click())
    expect(address.readOnly).toBe(true)
    expect(name.readOnly).toBe(true)
    expect(page.querySelector<HTMLButtonElement>('.yl-np__where--btn')!.disabled).toBe(true)

    await act(async () => page.querySelector<HTMLButtonElement>('.yl-np__glyph')!.click())
    await settle()
    const icon = document.querySelector<HTMLButtonElement>(
      '.yl-np__grid .yl-np__cell[aria-selected="false"]',
    )!
    await act(async () => icon.click())
    await act(async () => answer({ path: 'E:/code/shop' }))
    await settle()
    expect(addFolder).toHaveBeenCalledExactlyOnceWith('E:/code/shop', expect.any(String), '')
  })

  const cancelWhileCreating = async () => {
    let answer = (_made: { path?: string; error?: string }) => {}
    createProject.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const { done } = await create()
    const signal = createProject.mock.calls[0]![3]!
    expect(signal.aborted).toBe(false)
    await act(async () => page.querySelector<HTMLButtonElement>('.yl-np__cancel')!.click())
    expect(signal.aborted).toBe(true)
    await settle()
    return {
      done,
      answer: (made: { path?: string; error?: string }) => act(async () => answer(made)),
    }
  }

  // The folder was made all the same, and was in no list.
  it('calls a new folder off too when it is closed', async () => {
    const { done, answer } = await cancelWhileCreating()
    await answer({ error: 'The project was cancelled.' })
    expect(addFolder).not.toHaveBeenCalled()
    expect(done).not.toHaveBeenCalled()
  })

  it('lists a folder that was already made when the cancel came, and opens nothing', async () => {
    const { done, answer } = await cancelWhileCreating()
    await answer({ path: 'E:/code/shop' })
    expect(addFolder).toHaveBeenCalledOnce()
    expect(done).not.toHaveBeenCalled()
    expect(closeNewProject).toHaveBeenCalledOnce()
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

  it('clones what a person has at hand, and says so when it is no repository', async () => {
    cloneProject.mockResolvedValue({ error: 'Not now.' })
    await act(async () => root.render(<NewProject start="clone" onDone={vi.fn()} />))
    await settle()
    const field = page.querySelector<HTMLInputElement>('input[aria-label="Repository address"]')!
    const go = () => act(async () => page.querySelector<HTMLButtonElement>('.yl-np__go')!.click())
    await typeInto(field, 'shop')
    await go()
    expect(cloneProject).not.toHaveBeenCalled()
    expect(page.querySelector('.yl-np__error')!.textContent).toMatch(/^That isn’t a repository/)
    await typeInto(field, 'owner/shop')
    // Its place closes, out of reach (Fold.tsx).
    expect(page.querySelector('.yl-np__error')!.closest('[inert]')).not.toBeNull()
    expect(page.querySelector('.yl-np__path')!.textContent).toMatch(/shop/)
    await go()
    expect(cloneProject.mock.calls[0]!.slice(0, 2)).toEqual([
      'E:/code',
      'https://github.com/owner/shop',
    ])
  })

  it('puts the next project where the last one went', async () => {
    made.value = { path: 'D:/work/shop' }
    pickFolder.mockResolvedValue('D:/work')
    await act(async () => root.render(<NewProject start="empty" onDone={vi.fn()} />))
    await settle()
    await act(async () => page.querySelector<HTMLButtonElement>('.yl-np__where--btn')!.click())
    await typeInto(page.querySelector<HTMLInputElement>('input[aria-label="Name"]')!, 'shop')
    await act(async () => page.querySelector<HTMLButtonElement>('.yl-np__go')!.click())
    await settle()
    expect(createProject.mock.calls[0]![0]).toBe('D:/work')
    await act(async () => root.unmount())
    root = createRoot(page)
    createProject.mockClear()
    await create()
    expect(createProject.mock.calls[0]![0]).toBe('D:/work')
  })

  it('goes on in the usual place when the last one is gone', async () => {
    localStorage.setItem('yolren.projects.home', 'F:/stick')
    createProject.mockImplementation(async (parent) =>
      parent === 'E:/code' ? { path: 'E:/code/shop' } : { error: 'No folder.', noPlace: true },
    )
    const { go } = await create()
    expect(page.querySelector('.yl-np__error')!.textContent).toMatch(/stick is gone/)
    expect(page.querySelector('.yl-np__path')!.textContent).toMatch(/code/)
    await act(async () => go.click())
    await settle()
    expect(addFolder).toHaveBeenCalledOnce()
    expect(localStorage.getItem('yolren.projects.home')).toBe('E:/code')
  })

  const menuItem = (words: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="option"], [role="menuitemradio"]')].find(
      (one) => one.textContent!.includes(words),
    )!

  it('asks for the folder as soon as an existing one is wanted, and is then one press from done', async () => {
    pickFolders.mockClear().mockResolvedValue(['D:/work/site'])
    await act(async () => root.render(<NewProject start="empty" onDone={vi.fn()} />))
    await settle()
    expect(pickFolders).not.toHaveBeenCalled()
    await act(async () => page.querySelector<HTMLButtonElement>('.yl-np__kind')!.click())
    await act(async () => menuItem('Existing folder').click())
    await settle()
    expect(pickFolders).toHaveBeenCalledOnce()
    const go = page.querySelector<HTMLButtonElement>('.yl-np__go')!
    expect(document.activeElement).toBe(go)
    await act(async () => go.click())
    await settle()
    expect(addFolder).toHaveBeenCalledWith('D:/work/site', undefined, '')
    // The next one is most likely such a folder too.
    expect(lastKind()).toBe('folder')
  })

  it('makes a project of each of several folders picked in one go', async () => {
    pickFolders.mockClear().mockResolvedValue(['D:/work/site', 'D:/work/api', 'D:/docs'])
    await act(async () => root.render(<NewProject start="folder" onDone={vi.fn()} />))
    await settle()
    await act(async () => page.querySelector<HTMLButtonElement>('.yl-np__choose')!.click())
    await settle()
    expect(page.querySelector('.yl-np__title')!.textContent).toBe('3 folders')
    expect(page.querySelector('.yl-np__path')!.textContent).toBe('site, api, docs')
    // One icon for all of them would tell none apart.
    expect(page.querySelector<HTMLButtonElement>('.yl-np__glyph')!.disabled).toBe(true)
    await act(async () => page.querySelector<HTMLButtonElement>('.yl-np__go')!.click())
    await settle()
    expect(openFolders).toHaveBeenCalledExactlyOnceWith(['D:/work/site', 'D:/work/api', 'D:/docs'])
    expect(addFolder).not.toHaveBeenCalled()
    expect(placeProjects).not.toHaveBeenCalled()
    expect(closeNewProject).toHaveBeenCalledOnce()
  })

  it('files the project in the folder it was asked for in, before it comes up', async () => {
    made.value = { path: 'E:/code/known' }
    await act(async () =>
      root.render(<NewProject start="empty" into="f-clients" onDone={vi.fn()} />),
    )
    await settle()
    const name = page.querySelector<HTMLInputElement>('input[aria-label="Name"]')!
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(name, 'known')
      name.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => page.querySelector<HTMLButtonElement>('.yl-np__go')!.click())
    await settle()
    expect(placeProjects).toHaveBeenCalledExactlyOnceWith(['E:\\code\\known'], 'f-clients')
    expect(placeProjects.mock.invocationCallOrder[0]!).toBeLessThan(
      addFolder.mock.invocationCallOrder[0]!,
    )
  })

  it('takes folders dropped on the sheet, and says when there is none among them', async () => {
    await act(async () => root.render(<NewProject start="empty" onDone={vi.fn()} />))
    await settle()
    const drop = async () => {
      const event = new Event('drop', { bubbles: true, cancelable: true })
      Object.assign(event, { dataTransfer: { files: [new File([''], 'x')] } })
      await act(async () => void page.querySelector('.yl-np')!.dispatchEvent(event))
      await settle()
      return event.defaultPrevented
    }
    expect(await drop()).toBe(true)
    expect(page.textContent).toContain('That isn’t a folder that can be opened.')
    foldersOf.mockResolvedValueOnce(['D:/work/site', 'D:/work/api'])
    await drop()
    expect(page.querySelector('.yl-np__title')!.textContent).toBe('2 folders')
  })

  it('closes at once when there is nothing to say', async () => {
    made.value = { path: 'E:/code/shop' }
    await create()
    expect(page.querySelector('.yl-np__error')).toBeNull()
    expect(closeNewProject).toHaveBeenCalledOnce()
  })
})
