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

describe('a menu in groups, with a question before one of its choices', () => {
  const onClose = vi.fn()
  const draw = (asking?: string) => {
    const anchor = createRef<HTMLButtonElement>()
    onClose.mockClear()
    act(() =>
      root.render(
        <>
          <button ref={anchor}>agents</button>
          <ChoiceMenu
            open
            fromKeys
            anchor={anchor}
            label="Agents"
            width={240}
            search="Search agents"
            choices={[
              { id: 'a', label: 'Alpha', group: 'Here', on: true },
              { id: 'b', label: 'Beta', group: 'Here', on: false },
              {
                id: 'c',
                label: 'Gamma',
                group: 'To install',
                ask: {
                  title: 'Install Gamma?',
                  detail: 'This runs:',
                  code: 'npm i -g gamma',
                  verb: 'Install',
                },
              },
            ]}
            {...(asking ? { asking } : {})}
            value=""
            onPick={onPick}
            onClose={onClose}
          />
        </>,
      ),
    )
  }
  const button = (text: string) =>
    [...host.querySelectorAll('button')].find((one) => one.textContent === text)!

  it('says each group once, over its first row, and none while something is searched', () => {
    draw()
    const said = [...host.querySelectorAll('.yl-cm__heading')].map((one) => one.textContent)
    expect(said).toEqual(['Here', 'To install'])
    const field = host.querySelector('input')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'gam')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(host.querySelector('.yl-cm__heading')).toBeNull()
    expect(host.querySelectorAll('[role="option"]')).toHaveLength(1)
  })

  it('shows the whole line first and chooses only on a yes', () => {
    draw()
    act(() => host.querySelector<HTMLElement>('[data-row="choice:c"]')!.click())
    expect(host.querySelector('.yl-cm__question')?.textContent).toBe('Install Gamma?')
    expect(host.querySelector('.yl-cm__code')?.textContent).toBe('npm i -g gamma')
    expect(onPick).not.toHaveBeenCalled()
    act(() => button('Cancel').click())
    expect(onPick).not.toHaveBeenCalled()
    expect(host.querySelectorAll('[role="option"]')).toHaveLength(3)
    act(() => host.querySelector<HTMLElement>('[data-row="choice:c"]')!.click())
    act(() => button('Install').click())
    expect(onPick).toHaveBeenCalledExactlyOnceWith('c')
    expect(onClose).toHaveBeenCalled()
  })

  it('can open with the question, and a no closes it', () => {
    draw('c')
    expect(host.querySelector('.yl-cm__question')?.textContent).toBe('Install Gamma?')
    // It has found its place: until then it is there, and nobody can see it.
    expect(host.querySelector<HTMLElement>('.yl-cm')?.style.visibility).toBe('')
    expect(host.querySelector('[role="option"]')).toBeNull()
    act(() => button('Cancel').click())
    expect(onClose).toHaveBeenCalledWith(true)
    expect(onPick).not.toHaveBeenCalled()
  })
})

const press = (init: KeyboardEventInit) =>
  act(() => {
    host
      .querySelector('.yl-mp__input')!
      .dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
  })

describe('a menu on its way out', () => {
  it('stays as it was, whatever its owner has left to list by then', () => {
    const anchor = createRef<HTMLButtonElement>()
    const menu = (up: boolean) => (
      <>
        <button ref={anchor}>people</button>
        <ChoiceMenu
          open={up}
          fromKeys={false}
          anchor={anchor}
          label={up ? 'People' : ''}
          width={240}
          {...(up ? { search: 'Find a person' } : {})}
          choices={up ? [{ id: 'mara', label: 'mara' }] : []}
          value=""
          onPick={onPick}
          onClose={() => {}}
        />
      </>
    )
    act(() => root.render(menu(true)))
    act(() => root.render(menu(false)))
    expect(host.querySelector('[role="option"]')?.textContent).toContain('mara')
    expect(host.querySelector('.yl-mp__input')).not.toBeNull()
    expect(host.textContent).not.toContain('Nothing matches')
  })
})

describe('a menu in a modal dialog', () => {
  it('hangs in the dialog, whose outside is out of reach, and in the window otherwise', () => {
    const anchor = createRef<HTMLButtonElement>()
    const menu = (
      <>
        <button ref={anchor}>From when</button>
        <ChoiceMenu
          open
          fromKeys={false}
          anchor={anchor}
          label="From when"
          width={240}
          choices={[{ id: 'week', label: 'Last 7 days', icon: null }]}
          value="week"
          onPick={onPick}
          onClose={() => {}}
        />
      </>
    )
    act(() => root.render(<dialog open>{menu}</dialog>))
    expect(host.querySelector('.yl-cm')?.parentElement?.localName).toBe('dialog')
    act(() => root.render(<section>{menu}</section>))
    expect(host.querySelector('.yl-cm')?.parentElement).toBe(host)
  })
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

describe('the menu of a row', () => {
  const onClose = vi.fn<(returnFocus: boolean) => void>()
  /** Opened with the right button (at the pointer), or with the row's own button. */
  function openRow(point: { x: number; y: number } | null) {
    onClose.mockClear()
    const row = createRef<HTMLDivElement>()
    const more = createRef<HTMLButtonElement>()
    act(() =>
      root.render(
        <>
          <div ref={row}>
            <button data-pin>Pin</button>
            <button ref={more} data-more>
              <i>…</i>
            </button>
          </div>
          <ChoiceMenu
            open
            fromKeys={false}
            anchor={point ? row : more}
            point={point}
            label="Chat"
            width={184}
            choices={[{ id: 'mute', label: 'Mute', icon: null }]}
            value=""
            onPick={onPick}
            onClose={onClose}
          />
        </>,
      ),
    )
  }
  const pressOn = (selector: string) =>
    act(() => {
      host
        .querySelector(selector)!
        .dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }))
    })

  it('closes when another button of that row is pressed', () => {
    openRow({ x: 40, y: 40 })
    pressOn('[data-pin]')
    expect(onClose.mock.calls).toEqual([[false]])
  })

  it('leaves a press on the button it hangs from to that button, which closes it', () => {
    openRow(null)
    pressOn('[data-more] i')
    expect(onClose).not.toHaveBeenCalled()
    pressOn('[data-pin]')
    expect(onClose.mock.calls).toEqual([[false]])
  })

  it('closes on Escape also when the focus is not in it, and nothing else gets that key', () => {
    openRow({ x: 40, y: 40 })
    act(() => (document.activeElement as HTMLElement | null)?.blur())
    const others = vi.fn()
    window.addEventListener('keydown', others)
    const key = (init: KeyboardEventInit) =>
      act(() => {
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
        )
      })
    key({ key: 'Escape', isComposing: true })
    expect(onClose).not.toHaveBeenCalled()
    others.mockClear()
    key({ key: 'Escape' })
    window.removeEventListener('keydown', others)
    expect(onClose.mock.calls).toEqual([[true]])
    expect(others).not.toHaveBeenCalled()
  })

  describe('with a question under a row', () => {
    const onDelete = vi.fn()
    /** The menu with Delete, its question opened by one press of Enter. */
    function ask() {
      onClose.mockClear()
      onDelete.mockClear()
      const more = createRef<HTMLButtonElement>()
      act(() =>
        root.render(
          <>
            <button ref={more}>…</button>
            <ChoiceMenu
              open
              fromKeys
              anchor={more}
              label="Chat"
              width={184}
              choices={[{ id: 'mute', label: 'Mute', icon: null }]}
              value=""
              actions={[
                {
                  id: 'delete',
                  label: 'Delete chat',
                  icon: null,
                  confirm: { detail: 'It goes for good.', verb: 'Delete' },
                  onSelect: onDelete,
                },
              ]}
              onPick={onPick}
              onClose={onClose}
            />
          </>,
        ),
      )
      key({ key: 'ArrowUp' })
      expect(lit.row).toBe('action:delete')
      key({ key: 'Enter' })
      expect(isOpen()).toBe(true)
    }
    const isOpen = () => host.querySelector('.yl-acc')!.hasAttribute('data-open')
    const focused = () => document.activeElement?.textContent
    /** Whether the page would still do what the key does by itself (a button's own press). */
    const key = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      act(() => void document.activeElement!.dispatchEvent(event))
      return !event.defaultPrevented
    }

    it('takes only a new press as the answer, not the held one that opened it', () => {
      ask()
      key({ key: 'Enter', repeat: true })
      key({ key: ' ', repeat: true })
      expect(onDelete).not.toHaveBeenCalled()
      expect(isOpen()).toBe(true)
      key({ key: 'Enter' })
      expect(onDelete).toHaveBeenCalledOnce()
    })

    it('reaches Cancel and the confirming button with Tab, and goes back with Escape', () => {
      ask()
      key({ key: 'Tab' })
      expect(focused()).toBe('Cancel')
      expect(onClose).not.toHaveBeenCalled()
      // Enter there is the button's own, and never the row's answer.
      expect(key({ key: 'Enter' })).toBe(true)
      expect(key({ key: 'Enter', repeat: true })).toBe(false)
      expect(onDelete).not.toHaveBeenCalled()
      key({ key: 'Tab' })
      expect(focused()).toBe('Delete')
      key({ key: 'Tab', shiftKey: true })
      expect(focused()).toBe('Cancel')
      act(() => (document.activeElement as HTMLElement).click())
      expect(isOpen()).toBe(false)
      // The keys are on the rows again.
      key({ key: 'Enter' })
      expect(isOpen()).toBe(true)
      key({ key: 'Tab', shiftKey: true })
      expect(focused()).toBe('Delete')
      key({ key: 'Escape' })
      expect(isOpen()).toBe(false)
      expect(onClose).not.toHaveBeenCalled()
      expect(onDelete).not.toHaveBeenCalled()
      key({ key: 'Tab' })
      expect(onClose.mock.calls).toEqual([[true]])
    })
  })

  it('shows all its rows above the pointer where they are cut off below it', () => {
    const height = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('yl-mp__view') ? 240 : 300
      })
    try {
      openRow({ x: 40, y: innerHeight - 250 })
      expect(host.querySelector<HTMLElement>('.yl-cm')?.dataset['side']).toBe('above')
      expect(host.querySelector<HTMLElement>('.yl-mp__view')?.style.maxHeight).toBe('')
    } finally {
      height.mockRestore()
    }
  })
})
