// @vitest-environment happy-dom
import { act, useRef, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  downloadStatus,
  Downloads,
  FindBar,
  FullScreenNote,
  nextZoom,
  useBrowserKeys,
  useBrowserPageState,
  ZoomLevel,
  type PageView,
} from './BrowserTools'
import { freeEscape } from '../../chat/escape'
import { dismissDownload, type BrowserDownload, type BrowserKey } from './shell'

// The panel's Tool button, without the rest of the panel module (which starts the window's
// demo engine and leaves its timers running after the test).
vi.mock('../../panel/parts', () => ({
  Tool: ({
    label,
    onClick,
    disabled,
    children,
  }: {
    label: string
    onClick: () => void
    disabled?: boolean
    children: ReactNode
  }) => (
    <button aria-label={label} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The desktop shell's Browser calls, recorded; the test plays what the shell says. */
const shell = vi.hoisted(() => ({
  keys: new Set<(guest: number, key: string) => void>(),
  states: new Set<(guest: number, state: string) => void>(),
  downloads: new Set<(download: unknown) => void>(),
  actions: [] as [string, string][],
}))
;(globalThis as { harness?: unknown }).harness = {
  onBrowserShortcut: (listener: (guest: number, key: string) => void) => {
    shell.keys.add(listener)
    return () => shell.keys.delete(listener)
  },
  onBrowserPageState: (listener: (guest: number, state: string) => void) => {
    shell.states.add(listener)
    return () => shell.states.delete(listener)
  },
  onBrowserDownload: (listener: (download: unknown) => void) => {
    shell.downloads.add(listener)
    return () => shell.downloads.delete(listener)
  },
  browserDownloadAction: async (id: string, action: string) => {
    shell.actions.push([id, action])
  },
}

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  shell.actions.length = 0
})

const download = (over: Partial<BrowserDownload>): BrowserDownload => ({
  id: 'd1',
  name: 'report.pdf',
  state: 'progressing',
  received: 0,
  total: 0,
  ...over,
})

describe('the page zoom', () => {
  it('steps as a browser does and stays within its range', () => {
    expect(nextZoom(1, 'zoomIn')).toBe(1.1)
    expect(nextZoom(1.1, 'zoomIn')).toBe(1.25)
    expect(nextZoom(1, 'zoomOut')).toBe(0.9)
    expect(nextZoom(0.25, 'zoomOut')).toBe(0.25)
    expect(nextZoom(5, 'zoomIn')).toBe(5)
    expect(nextZoom(1.75, 'zoomReset')).toBe(1)
    // A level set elsewhere (between two steps) goes to the next step.
    expect(nextZoom(1.17, 'zoomIn')).toBe(1.25)
    expect(nextZoom(1.17, 'zoomOut')).toBe(1.1)
  })

  it('shows the level only while it is not 100 %, and resets on a click', () => {
    const reset = vi.fn()
    act(() => root.render(<ZoomLevel factor={1} onReset={reset} />))
    expect(host.textContent).toBe('')
    act(() => root.render(<ZoomLevel factor={1.25} onReset={reset} />))
    expect(host.textContent).toBe('125 %')
    act(() => host.querySelector('button')!.click())
    expect(reset).toHaveBeenCalledOnce()
  })
})

describe('a page that fills the window', () => {
  afterEach(() => vi.useRealTimers())

  it('says how to leave it, for a few seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const page = document.createElement('div')
    let full: Element | null = null
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => full })
    const said: (boolean | undefined)[] = []
    HTMLElement.prototype.togglePopover = (on) => {
      said.push(on as boolean)
      return on === true
    }
    const change = (to: Element | null) => {
      full = to
      act(() => void document.dispatchEvent(new Event('fullscreenchange')))
    }
    act(() => root.render(<FullScreenNote view={{ current: page }} />))
    expect(host.textContent).toBe('Press Esc to leave full screen')
    const note = host.querySelector<HTMLElement>('.f-bpage-full')!
    // S066: while closed, the mounted notice does not masquerade as an open .yl-dd menu and
    // never blocks freeEscape(); it also marks itself data-no-escape when visible.
    expect(note.hasAttribute('data-no-escape')).toBe(true)
    expect(note.classList.contains('yl-dd')).toBe(false)
    expect(freeEscape(new KeyboardEvent('keydown', { key: 'Escape' }))).toBe(true)
    // Something of the app's own in full screen is none of its business.
    change(document.body)
    expect(said).toEqual([false])
    expect(note.classList.contains('yl-dd')).toBe(false)
    change(page)
    expect(said).toEqual([false, true])
    expect(note.classList.contains('yl-dd')).toBe(true)
    expect(note.hasAttribute('data-no-escape')).toBe(true)
    act(() => void vi.advanceTimersByTime(5_000))
    expect(said).toEqual([false, true, false])
    expect(note.classList.contains('yl-dd')).toBe(false)
    expect(freeEscape(new KeyboardEvent('keydown', { key: 'Escape' }))).toBe(true)
    change(null)
    expect(said.at(-1)).toBe(false)
    Reflect.deleteProperty(document, 'fullscreenElement')
  })
})

describe('keys pressed inside the page', () => {
  function Keys({ guest, onKey }: { guest: number | null; onKey: (key: BrowserKey) => void }) {
    useBrowserKeys(guest, onKey)
    return null
  }

  it('reach the Browser that shows that page, and only it', () => {
    const onKey = vi.fn()
    act(() => root.render(<Keys guest={7} onKey={onKey} />))
    for (const listener of shell.keys) listener(8, 'reload')
    for (const listener of shell.keys) listener(7, 'find')
    expect(onKey).toHaveBeenCalledExactlyOnceWith('find')
    act(() => root.render(<Keys guest={null} onKey={onKey} />))
    expect(shell.keys.size).toBe(0)
  })

  it('share one listener on the shell, however many Browsers are open', () => {
    const got: [number, string][] = []
    act(() =>
      root.render(
        <>
          {Array.from({ length: 12 }, (_, i) => (
            <Keys key={i} guest={100 + i} onKey={(key) => got.push([100 + i, key])} />
          ))}
        </>,
      ),
    )
    expect(shell.keys.size).toBe(1)
    for (const listener of shell.keys) listener(105, 'reload')
    expect(got).toEqual([[105, 'reload']])
    act(() => root.render(<Keys guest={100} onKey={() => {}} />))
    expect(shell.keys.size).toBe(1)
    act(() => root.render(null))
    expect(shell.keys.size).toBe(0)
  })
})

describe('a page that stops answering', () => {
  function States({ guest, onState }: { guest: number; onState: (state: string) => void }) {
    useBrowserPageState(guest, onState)
    return null
  }

  it('shares one listener on the shell, however many Browsers are open', () => {
    const got: [number, string][] = []
    act(() =>
      root.render(
        <>
          {Array.from({ length: 12 }, (_, i) => (
            <States key={i} guest={100 + i} onState={(state) => got.push([100 + i, state])} />
          ))}
        </>,
      ),
    )
    expect(shell.states.size).toBe(1)
    for (const listener of shell.states) listener(105, 'unresponsive')
    expect(got).toEqual([[105, 'unresponsive']])
    act(() => root.render(null))
    expect(shell.states.size).toBe(0)
  })
})

describe('find in page', () => {
  function page() {
    const el = document.createElement('div') as unknown as PageView
    el.findInPage = vi.fn(() => 1)
    el.stopFindInPage = vi.fn()
    return el
  }
  function Find({
    el,
    onClose,
    open = true,
    ask = 1,
  }: {
    el: PageView
    onClose: () => void
    open?: boolean
    ask?: number
  }) {
    const view = useRef<PageView | null>(el)
    return <FindBar view={view} open={open} ask={ask} onClose={onClose} />
  }
  const type = (field: HTMLInputElement, value: string) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }

  it('searches as you type, steps with Enter and Shift+Enter, and counts the matches', () => {
    const el = page()
    const onClose = vi.fn()
    act(() => root.render(<Find el={el} onClose={onClose} />))
    const field = host.querySelector('input')!
    expect(document.activeElement).toBe(field)

    act(() => type(field, 'total'))
    expect(el.findInPage).toHaveBeenLastCalledWith('total', { forward: true, findNext: true })
    act(() => {
      const found = Object.assign(new Event('found-in-page'), {
        result: { activeMatchOrdinal: 2, matches: 5 },
      })
      el.dispatchEvent(found)
    })
    expect(host.querySelector('.yl-find__count')!.textContent).toBe('2/5')

    act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(el.findInPage).toHaveBeenLastCalledWith('total', { forward: true, findNext: false })
    act(() =>
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }),
      ),
    )
    expect(el.findInPage).toHaveBeenLastCalledWith('total', { forward: false, findNext: false })

    act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(el.stopFindInPage).toHaveBeenCalledWith('keepSelection')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('searches again for the word left in the field when it is opened again', () => {
    const el = page()
    const show = (open: boolean, ask: number) =>
      act(() => root.render(<Find el={el} onClose={vi.fn()} open={open} ask={ask} />))
    show(true, 1)
    const field = host.querySelector('input')!
    const enter = (key: string) =>
      act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
    act(() => type(field, 'total'))
    enter('Escape')
    show(false, 1)
    vi.mocked(el.findInPage).mockClear()
    show(true, 2)
    expect(field.value).toBe('total')
    expect(el.findInPage).toHaveBeenLastCalledWith('total', { forward: true, findNext: true })
    enter('Enter')
    expect(el.findInPage).toHaveBeenLastCalledWith('total', { forward: true, findNext: false })
    // Asked for once more while it is open: the search goes on.
    show(true, 3)
    expect(el.findInPage).toHaveBeenCalledTimes(2)
    // An emptied field ends it; the next word starts another.
    act(() => type(field, ''))
    act(() => type(field, 'sum'))
    expect(el.findInPage).toHaveBeenLastCalledWith('sum', { forward: true, findNext: true })
  })

  it('says when nothing matches and clears the page when the field is emptied', () => {
    const el = page()
    act(() => root.render(<Find el={el} onClose={vi.fn()} />))
    const field = host.querySelector('input')!
    act(() => type(field, 'zzz'))
    act(() => {
      el.dispatchEvent(Object.assign(new Event('found-in-page'), { result: { matches: 0 } }))
    })
    expect(host.querySelector('.yl-find__count')!.textContent).toBe('None')
    act(() => type(field, ''))
    expect(el.stopFindInPage).toHaveBeenCalledWith('clearSelection')
  })
})

describe('downloads', () => {
  it('words each state', () => {
    expect(downloadStatus(download({ received: 512, total: 2048 }))).toBe('512 B of 2 KB')
    expect(downloadStatus(download({ received: 3 * 1024 * 1024 }))).toBe('3.0 MB')
    expect(downloadStatus(download({ state: 'completed', received: 2048 }))).toBe('Done · 2 KB')
    expect(downloadStatus(download({ state: 'cancelled' }))).toBe('Cancelled')
    expect(downloadStatus(download({ state: 'interrupted' }))).toBe('Failed')
  })

  it('hears a download end while no Browser is open', () => {
    act(() => root.render(<Downloads />))
    act(() => shell.downloads.forEach((hear) => hear(download({ id: 'long', received: 5 }))))
    expect(host.textContent).toContain('report.pdf')
    act(() => root.render(null))
    expect(shell.downloads.size).toBe(1)
    shell.downloads.forEach((hear) => hear(download({ id: 'long', state: 'completed' })))
    act(() => root.render(<Downloads />))
    expect(host.querySelector('li')!.textContent).toContain('Done')
    act(() => dismissDownload('long'))
    expect(host.textContent).toBe('')
  })

  it('leaves none under way out, and puts the one that just ended first', () => {
    act(() => root.render(<Downloads />))
    const tell = (id: string, state: BrowserDownload['state']) =>
      act(() => shell.downloads.forEach((hear) => hear(download({ id, name: id, state }))))
    const names = () =>
      [...host.querySelectorAll('.f-bpage-download__name')].map((one) => one.textContent)
    tell('large', 'progressing')
    for (const id of ['a', 'b', 'c']) {
      tell(id, 'progressing')
      tell(id, 'completed')
    }
    expect(names()).toEqual(['c', 'b', 'large'])
    tell('large', 'completed')
    expect(names()).toEqual(['large', 'c', 'b'])
    act(() => ['large', 'a', 'b', 'c'].forEach(dismissDownload))
  })

  it('lists what the shell reports, with Cancel while running and Show after', () => {
    act(() => root.render(<Downloads />))
    expect(host.querySelector('ul')).toBeNull()
    const tell = (one: BrowserDownload) =>
      act(() => {
        for (const listener of shell.downloads) listener(one)
      })

    tell(download({ received: 50, total: 100 }))
    expect(host.textContent).toContain('report.pdf')
    expect(host.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow')).toBe('50')
    const cancel = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!
    act(() => cancel.click())
    expect(shell.actions).toEqual([['d1', 'cancel']])

    tell(download({ state: 'completed', received: 100, total: 100 }))
    expect(host.querySelectorAll('li')).toHaveLength(1)
    expect(host.querySelector('[role="progressbar"]')).toBeNull()
    const show = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.startsWith('Show'),
    )!
    act(() => show.click())
    expect(shell.actions.at(-1)).toEqual(['d1', 'show'])

    tell(download({ id: 'd2', name: 'second.zip' }))
    expect(host.querySelector('li')!.textContent).toContain('second.zip')

    const remove = host
      .querySelectorAll('li')[1]!
      .querySelector('button[aria-label="Remove from list"]')!
    act(() => (remove as HTMLButtonElement).click())
    expect(host.querySelectorAll('li')).toHaveLength(1)
  })
})
