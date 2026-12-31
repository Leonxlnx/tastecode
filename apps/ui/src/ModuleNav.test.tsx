// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./chat/store', () => ({ useChats: () => chats }))

let chats: unknown[] = []
const waits = [{ id: 'c1', waiting: [{ id: 'a1', kind: 'approval', since: 1 }] }]

import { ModuleNav } from './ModuleNav'

const labels = (page: HTMLElement) =>
  [...page.querySelectorAll('.nd-nav__label')].map((label) => label.textContent)

describe('the sidebar rows', () => {
  let page: HTMLDivElement
  let root: Root

  beforeEach(() => {
    localStorage.clear()
    chats = waits
    page = document.createElement('div')
    document.body.append(page)
    root = createRoot(page)
  })

  afterEach(() => {
    act(() => root.unmount())
    page.remove()
    localStorage.clear()
  })

  it('come in the order of use: the frequent ones first', () => {
    act(() => root.render(<ModuleNav active="new-chat" onSelect={() => {}} />))
    expect(labels(page)).toEqual(['New chat', 'Waiting', 'Pull requests', 'New project'])
  })

  it('keep an order the person dragged into place', () => {
    localStorage.setItem(
      'yolren.modules.order',
      JSON.stringify(['new-project', 'new-chat', 'pull-requests', 'waiting']),
    )
    act(() => root.render(<ModuleNav active="new-chat" onSelect={() => {}} />))
    expect(labels(page)).toEqual(['New project', 'New chat', 'Pull requests', 'Waiting'])
  })

  it('has Waiting only while something waits, and it keeps its place', () => {
    localStorage.setItem(
      'yolren.modules.order',
      JSON.stringify(['new-chat', 'pull-requests', 'waiting', 'new-project']),
    )
    chats = []
    act(() => root.render(<ModuleNav active="new-chat" onSelect={() => {}} />))
    expect(labels(page)).toEqual(['New chat', 'Pull requests', 'New project'])
    // Moved while it is away, the others leave its place alone.
    const last = page.querySelectorAll<HTMLElement>('.nd-nav__item')[1]!
    act(
      () =>
        void last.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }),
        ),
    )
    expect(labels(page)).toEqual(['Pull requests', 'New chat', 'New project'])
    chats = waits
    act(() => root.render(<ModuleNav active="new-project" onSelect={() => {}} />))
    expect(labels(page)).toEqual(['Pull requests', 'New chat', 'Waiting', 'New project'])
    expect(page.querySelector('.nd-nav__count')?.textContent).toContain('1')
  })

  it('keeps Waiting while its page is up, also once nothing waits any more', () => {
    act(() => root.render(<ModuleNav active="waiting" onSelect={() => {}} />))
    chats = []
    act(() => root.render(<ModuleNav active="waiting" onSelect={() => {}} />))
    const row = page.querySelector('[aria-current="page"]')
    expect(row?.textContent).toContain('Waiting')
    expect(row?.hasAttribute('data-gone')).toBe(false)
    act(() => root.render(<ModuleNav active="new-chat" onSelect={() => {}} />))
    expect(page.querySelector('[aria-current="page"]')?.textContent).toContain('New chat')
  })

  it('lets the highlight use the full row height while Waiting opens', () => {
    chats = []
    act(() => root.render(<ModuleNav active="new-chat" onSelect={() => {}} />))
    chats = waits
    act(() => root.render(<ModuleNav active="waiting" onSelect={() => {}} />))
    const mark = page.querySelector<HTMLElement>('.yl-nav__card')!
    // The opening row starts at zero. Its first measurement must not override the CSS height.
    expect(mark.style.height).toBe('')
    expect(mark.hasAttribute('data-away')).toBe(false)
  })

  it('let the mark of the page that is up fade when another kind of page comes up', () => {
    act(() => root.render(<ModuleNav active="new-chat" onSelect={() => {}} />))
    const mark = page.querySelector<HTMLElement>('.yl-nav__card')!
    expect(mark.hasAttribute('data-away')).toBe(false)
    act(() => root.render(<ModuleNav active="chat:c1" onSelect={() => {}} />))
    expect(mark.hasAttribute('data-away')).toBe(true)
    expect(mark.style.visibility).toBe('')
  })
})
