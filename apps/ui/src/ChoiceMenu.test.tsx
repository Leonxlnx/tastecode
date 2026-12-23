// @vitest-environment happy-dom
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const lit = vi.hoisted(() => ({ row: null as string | null }))
// The highlight glides with the Web Animations API, which the test page lacks: here it only
// says which row it is on.
vi.mock('./menu', () => ({
  light: (_mark: unknown, row: HTMLElement | null) => {
    if (row) lit.row = row.dataset['row'] ?? null
  },
}))
vi.mock('./running', () => ({ drawRunning: () => () => {} }))

const { ChoiceMenu } = await import('./ChoiceMenu')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// A folder's id is its path: a backslash and a letter is an escape in a selector.
const FOLDERS = ['C:\\work\\alpha', 'C:\\work\\beta', 'C:\\work\\new']

let root: Root
let host: HTMLDivElement
let seen: (string | undefined)[]
let onPick: ReturnType<typeof vi.fn<(id: string) => void>>

beforeEach(() => {
  lit.row = null
  seen = []
  onPick = vi.fn<(id: string) => void>()
  Element.prototype.scrollIntoView = function (this: HTMLElement) {
    seen.push(this.dataset['row'])
  }
  host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function open(value: string) {
  const anchor = createRef<HTMLButtonElement>()
  act(() =>
    root.render(
      <>
        <button ref={anchor}>project</button>
        <ChoiceMenu
          open
          fromKeys
          anchor={anchor}
          label="Project"
          width={240}
          search="Search projects"
          choices={FOLDERS.map((id) => ({ id, label: id.split('\\').pop()!, icon: null }))}
          value={value}
          onPick={onPick}
          onClose={() => {}}
        />
      </>,
    ),
  )
}

const press = (init: KeyboardEventInit) =>
  act(() => {
    host
      .querySelector('.yl-mp__input')!
      .dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
  })

describe('a menu of folders', () => {
  it('opens on the chosen folder and brings its row into view', () => {
    open(FOLDERS[1]!)
    expect(lit.row).toBe(`choice:${FOLDERS[1]}`)
    expect(seen).toContain(`choice:${FOLDERS[1]}`)
  })

  it('moves the highlight with the arrow keys and keeps the row in view', () => {
    open(FOLDERS[0]!)
    seen = []
    press({ key: 'ArrowDown' })
    expect(lit.row).toBe(`choice:${FOLDERS[1]}`)
    expect(seen).toEqual([`choice:${FOLDERS[1]}`])
    press({ key: 'ArrowDown' })
    expect(lit.row).toBe(`choice:${FOLDERS[2]}`)
    press({ key: 'Enter' })
    expect(onPick).toHaveBeenCalledExactlyOnceWith(FOLDERS[2])
  })

  it('takes no key an input method is using', () => {
    open(FOLDERS[0]!)
    press({ key: 'Enter', isComposing: true })
    expect(onPick).not.toHaveBeenCalled()
  })
})
