// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./chat/store', () => ({ useChats: () => [] }))

import { ModuleNav } from './ModuleNav'

const labels = (page: HTMLElement) =>
  [...page.querySelectorAll('.nd-nav__label')].map((label) => label.textContent)

describe('the sidebar rows', () => {
  let page: HTMLDivElement
  let root: Root

  beforeEach(() => {
    localStorage.clear()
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
    expect(labels(page)).toEqual(['New chat', 'Needs you', 'Pull requests', 'New project'])
  })

  it('keep an order the person dragged into place', () => {
    localStorage.setItem(
      'yolren.modules.order',
      JSON.stringify(['new-project', 'new-chat', 'pull-requests', 'waiting']),
    )
    act(() => root.render(<ModuleNav active="new-chat" onSelect={() => {}} />))
    expect(labels(page)).toEqual(['New project', 'New chat', 'Pull requests', 'Needs you'])
  })
})
