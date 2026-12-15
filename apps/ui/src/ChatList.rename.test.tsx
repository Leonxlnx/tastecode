// @vitest-environment happy-dom
import type { Place } from '@yolren/contracts'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The designer's demo chats (a plain browser, no host), and one project the server keeps.
vi.mock('./host', async (original) => {
  const real = await original<typeof import('./host')>()
  return { ...real, host: { ...real.host, demo: true, available: false, engine: false } }
})
vi.mock('./running', () => ({ drawRunning: () => {} }))
const server = vi.hoisted(() => ({
  places: [{ path: 'E:\\work\\app', name: 'app', pinned: false }] as Place[],
  renamed: [] as [string, string][],
}))
vi.mock('./features/sidebar/store', async (original) => {
  const real = await original<typeof import('./features/sidebar/store')>()
  return {
    ...real,
    usePlaces: () => server.places,
    renamePlace: (path: string, name: string) => server.renamed.push([path, name]),
  }
})

const { ChatList } = await import('./ChatList')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

let root: Root
let host: HTMLElement
beforeEach(() => {
  server.renamed = []
  localStorage.clear()
  host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const onSelect = vi.fn()
// As the window does: the chat that's opened becomes the selected one.
function List() {
  const [selected, setSelected] = useState<string | null>(null)
  return (
    <ChatList
      selected={selected}
      onSelect={(id, another) => {
        onSelect(id, another ?? false)
        setSelected(id)
      }}
      onNewChat={() => {}}
      onGone={() => {}}
    />
  )
}
async function show() {
  onSelect.mockClear()
  await act(async () => root.render(<List />))
}
const TITLE = 'Wire agent sessions to the host'
const main = (title: string) =>
  [...host.querySelectorAll<HTMLElement>('.yl-crow')]
    .find((one) => one.querySelector('.yl-crow__text')?.textContent === title)
    ?.querySelector<HTMLButtonElement>('.yl-crow__main')
const field = () => host.querySelector<HTMLInputElement>('.yl-crow__input')
const projectHead = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('.yl-cproj')].find(
    (one) => one.querySelector('.yl-cproj__name')?.textContent === name,
  )!
const projectField = () => host.querySelector<HTMLInputElement>('.f-sidebar-rename')

async function type(input: HTMLInputElement, value: string, key: 'Enter' | 'Escape') {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
}

async function doubleClick(target: HTMLElement) {
  await act(async () => {
    target.click()
  })
  await act(async () => {
    target.click()
    target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }))
  })
}

describe('renaming a chat in the sidebar', () => {
  it('opens the name in place on a double click, the whole name selected', async () => {
    await show()
    await doubleClick(main(TITLE)!)
    expect(field()?.value).toBe(TITLE)
    expect(document.activeElement).toBe(field())
    expect(field()!.selectionStart).toBe(0)
    expect(field()!.selectionEnd).toBe(TITLE.length)
    // The clicks opened it once, not in a second tab.
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledWith('agent-sessions', false)
  })

  it('keeps a new name on Enter, and focus goes back to the row', async () => {
    await show()
    await doubleClick(main(TITLE)!)
    await type(field()!, 'Agent sessions', 'Enter')
    expect(field()).toBeNull()
    expect(main('Agent sessions')).toBeTruthy()
    expect(document.activeElement).toBe(main('Agent sessions'))
  })

  it('keeps the old name on Escape, and refuses an empty one', async () => {
    await show()
    await doubleClick(main(TITLE)!)
    await type(field()!, 'Something else', 'Escape')
    expect(main(TITLE)).toBeTruthy()
    await act(async () => {
      main(TITLE)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }))
    })
    await type(field()!, '   ', 'Enter')
    expect(main(TITLE)).toBeTruthy()
  })

  it('keeps a long name whole', async () => {
    const long = 'A long name '.repeat(30).trim()
    await show()
    await doubleClick(main(TITLE)!)
    await type(field()!, long, 'Enter')
    expect(main(long)).toBeTruthy()
  })
})

describe('renaming a project in the sidebar', () => {
  it('opens its name in place on F2, and keeps the new one on Enter', async () => {
    await show()
    const head = projectHead('app')
    expect(head.getAttribute('aria-keyshortcuts')).toContain('F2')
    await act(async () => {
      head.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true }),
      )
    })
    expect(projectField()?.value).toBe('app')
    expect(document.activeElement).toBe(projectField())
    await type(projectField()!, 'The app', 'Enter')
    expect(server.renamed).toEqual([['E:\\work\\app', 'The app']])
    expect(projectField()).toBeNull()
  })

  it('keeps the old name on Escape or an empty one', async () => {
    await show()
    await act(async () => {
      projectHead('app').dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }))
    })
    await type(projectField()!, 'Other', 'Escape')
    await act(async () => {
      projectHead('app').dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }))
    })
    await type(projectField()!, '  ', 'Enter')
    expect(server.renamed).toEqual([])
  })

  it('does not offer F2 on a project the server does not keep', async () => {
    await show()
    const example = projectHead('yolren')
    expect(example.getAttribute('aria-keyshortcuts') ?? '').not.toContain('F2')
    await act(async () => {
      example.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }))
    })
    expect(projectField()).toBeNull()
  })
})
