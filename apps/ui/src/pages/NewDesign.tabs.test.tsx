// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserTab } from '../panel/Browser'

// The window's shell without its heavy parts: the top tabs and their pages are under test.
const nothing = () => null
// The chat box stands in as its field alone, with what files it was given: where the caret and
// what is dropped beside it go is under test. A chat's view is its box (which is drawn in it).
const composer = vi.hoisted(() => ({ sent: (_chat: string) => {}, given: [] as string[] }))
const fieldOf = vi.hoisted(() => async (whose: string) => {
  const { useEffect, useRef } = await import('react')
  const { takesFiles } = await import('../features/sidebar/folderDrop')
  return () => {
    const field = useRef<HTMLTextAreaElement>(null)
    useEffect(
      () =>
        takesFiles(field.current!, (files) =>
          composer.given.push(...files.map((file) => `${whose}: ${file.name}`)),
        ),
      [],
    )
    return field
  }
})
vi.mock('../chat/ChatView', async () => {
  const useField = await fieldOf('chat')
  return { ChatView: () => <textarea ref={useField()} className="yl-chat__field" /> }
})
vi.mock('../Composer', async () => {
  const useField = await fieldOf('new chat')
  return {
    Composer: ({ draft, onSent }: { draft?: string; onSent: (chat: string) => void }) => {
      composer.sent = onSent
      return (
        <form className="yl-chat" onDrop={(e) => e.preventDefault()}>
          <textarea ref={useField()} className="yl-chat__field" data-draft={draft} />
        </form>
      )
    },
  }
})
// One chat for the palette to offer.
const listed = vi.hoisted(() => [{ id: 'c1', title: 'Fix the login loop', cwd: '', updated: 1 }])
// The chats let go of because the server kept stopping, and those only read ahead.
const left = vi.hoisted(() => ({ chat: vi.fn(), ahead: vi.fn() }))
vi.mock('../chat/store', async (original) => ({
  ...(await original<typeof import('../chat/store')>()),
  useChats: () => listed,
  leaveCrashedChat: left.chat,
  leaveChatsAhead: left.ahead,
}))
// The folder picker: whether a folder was chosen in it.
const folder = vi.hoisted(() => ({ chosen: false, asked: 0 }))
vi.mock('../workspace', async (original) => ({
  ...(await original<typeof import('../workspace')>()),
  openFolder: async () => {
    folder.asked += 1
    return folder.chosen
  },
}))
vi.mock('../ChatList', () => ({ ChatList: nothing }))
vi.mock('../AgentsCard', () => ({ AgentsCard: nothing }))
vi.mock('../features/upgrade/NewLook', () => ({ NewLook: nothing }))
vi.mock('../Welcome', () => ({ Welcome: nothing }))
vi.mock('../ModuleNav', () => ({ ModuleNav: nothing }))
// The palette draws nothing here; its items are read and run as a pick in it would.
type Item = { label: string; run: () => void }
const palette = vi.hoisted(() => ({
  open: null as null | { itemsOf: () => Item[]; onClose: () => void },
}))
vi.mock('../Palette', () => ({
  Palette: (props: { itemsOf: () => Item[]; onClose: () => void }) => {
    palette.open = props
    return null
  },
}))
// The line at the sidebar's foot stands in as the notice it would show.
vi.mock('../features/sidebar/ConnectionLine', async () => {
  const { useNotice } = await import('../features/sidebar/store')
  return {
    ConnectionLine: ({ float }: { float?: boolean }) => (
      <p className="stub-line" data-float={String(float)}>
        {useNotice()?.text}
      </p>
    ),
  }
})
vi.mock('../ZoomPill', () => ({ ZoomPill: nothing }))
vi.mock('../ImagePeek', () => ({ ImagePeek: nothing }))
vi.mock('../ProfileMenu', () => ({ ProfileMenu: nothing }))
vi.mock('../features/sidebar/UpdateRow', () => ({ UpdateRow: nothing }))
vi.mock('../WindowControls', () => ({ WindowControls: nothing }))
vi.mock('../Tip', () => ({ Tip: nothing }))
// The Browser itself has its own tests (panel/BrowserTab.test.tsx): here, what a tab gives it.
const browsers = vi.hoisted(() => ({ made: 0, tabs: new Map<number, BrowserTab>() }))
vi.mock('../panel/Browser', async () => {
  const { useState } = await import('react')
  return {
    BrowserPane: ({ active, tab }: { active: boolean; tab?: BrowserTab }) => {
      const [n] = useState(() => ++browsers.made)
      if (tab) browsers.tabs.set(n, tab)
      return (
        <div
          className="stub-browser"
          data-n={n}
          data-active={String(active)}
          data-start={tab?.start.url ?? ''}
          data-session={tab?.start.session ?? ''}
        >
          <input className="yl-address__field" aria-label="Address" />
        </div>
      )
    },
  }
})

// The Terminal has its own tests: here, whether a tab's Terminal is mounted and active. Its
// shell closes when it unmounts (Terminal.tsx), which the tab's close does.
const terminals = vi.hoisted(() => ({ made: 0, gone: 0 }))
vi.mock('../panel/Terminal', async () => {
  const { useEffect, useState } = await import('react')
  return {
    TerminalPane: ({ active }: { active: boolean }) => {
      const [n] = useState(() => ++terminals.made)
      useEffect(
        () => () => {
          terminals.gone += 1
        },
        [],
      )
      return <div className="stub-terminal" data-n={n} data-active={String(active)} />
    },
  }
})

const { NewDesign } = await import('./NewDesign')
const { askTab } = await import('../tabAsk')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

beforeEach(() => {
  localStorage.clear()
  browsers.made = 0
  browsers.tabs.clear()
  terminals.made = 0
  terminals.gone = 0
  palette.open = null
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const MAC = /Mac/.test(navigator.platform)
const press = (key: string, extra: Partial<KeyboardEventInit> = {}) =>
  act(async () => {
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        code: /^\d$/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`,
        ctrlKey: !MAC || key === 'Tab',
        metaKey: MAC && key !== 'Tab',
        bubbles: true,
        cancelable: true,
        ...extra,
      }),
    )
  })

// A tab's words, as its close button names it (the label itself draws its words twice while
// they swap).
const nameOf = (tab: Element | null | undefined) =>
  tab
    ?.querySelector('.yl-ptab__close')
    ?.getAttribute('aria-label')
    ?.replace(/^Close /, '') ??
  // The last tab has no close button.
  [...(tab?.querySelectorAll('.yl-ptab__label .nd-swap__word') ?? [])].at(-1)?.textContent ??
  tab?.querySelector('.yl-ptab__label')?.textContent
const labels = () =>
  [...document.querySelectorAll<HTMLElement>('.yl-mtabs .yl-ptab:not([data-leaving])')]
    .sort((a, b) => Number(a.style.order) - Number(b.style.order))
    .map(nameOf)
const onLabel = () => nameOf(document.querySelector('.yl-mtabs .yl-ptab[data-on]'))
const stubs = () => [...host.querySelectorAll<HTMLElement>('.stub-browser')]
const saved = () =>
  JSON.parse(localStorage.getItem('yolren.tabs') ?? 'null') as {
    tabs: { page: string; state?: Record<string, unknown> }[]
    on: number
  }
const start = () => act(async () => root.render(<NewDesign />))
const plus = () =>
  act(async () =>
    document.querySelector<HTMLButtonElement>('.yl-mtabs button[aria-label="New tab"]')!.click(),
  )
// The palette's item of that name, picked: the palette opens by its key and runs it.
const fromPalette = async (label: string) => {
  await press('k')
  const item = palette.open?.itemsOf().find((one) => one.label === label)
  expect(item, `the palette offers ${label}`).toBeTruthy()
  await act(async () => {
    palette.open!.onClose()
    item!.run()
  })
}
// A new tab of that kind: New chat from the strip's +, a Browser or a Terminal from the palette.
const pickNew = async (kind: 'New chat' | 'Browser' | 'Terminal') => {
  if (kind === 'New chat') await plus()
  else await fromPalette(kind === 'Browser' ? 'New Browser tab' : 'New Terminal tab')
}

/** The time a page that leaves takes to fade (NewDesign.tsx, PAGE_OUT_MS). */
const faded = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 160)))

describe('the strip’s +', () => {
  it('opens a New chat tab at once, with no menu, as New tab’s key does', async () => {
    await start()
    const button = document.querySelector<HTMLButtonElement>(
      '.yl-mtabs button[aria-label="New tab"]',
    )!
    expect(button.hasAttribute('aria-haspopup')).toBe(false)
    await plus()
    expect(document.querySelector('[role="option"], [role="menu"]')).toBeNull()
    expect(labels()).toEqual(['New chat', 'New chat'])
    expect(onLabel()).toBe('New chat')
    await press('t')
    expect(labels()).toEqual(['New chat', 'New chat', 'New chat'])
    expect(stubs()).toHaveLength(0)
  })

  it('opens the same New chat tab on the new-chat key (Ctrl+N, Cmd+N)', async () => {
    await start()
    await press('n')
    expect(labels()).toEqual(['New chat', 'New chat'])
    expect(onLabel()).toBe('New chat')
  })

  it('gives each New chat box a place of its own for what is typed there', async () => {
    await start()
    await press('n')
    const kept = [...host.querySelectorAll<HTMLElement>('.yl-chat__field')].map(
      (box) => box.dataset['draft'],
    )
    expect(kept).toHaveLength(2)
    expect(kept).not.toContain(undefined)
    expect(new Set(kept).size).toBe(2)
  })

  it('lists the new-chat key beside New tab’s in the palette', async () => {
    await start()
    await press('k')
    const item = palette.open!.itemsOf().find((one) => one.label === 'New tab')
    expect((item as { keys?: string } | undefined)?.keys).toBe(
      MAC ? '⌘T  or  ⌘N' : 'Ctrl T  or  Ctrl N',
    )
  })

  it('leaves a Browser tab and a Terminal tab to the palette', async () => {
    await start()
    await press('k')
    const names = palette.open!.itemsOf().map((one) => one.label)
    expect(names).toContain('New Browser tab')
    expect(names).toContain('New Terminal tab')
  })

  it('opens a Browser tab from the palette on its start page, up and in front', async () => {
    await start()
    await pickNew('Browser')
    expect(labels()).toEqual(['New chat', 'Browser'])
    expect(onLabel()).toBe('Browser')
    expect(stubs()).toHaveLength(1)
    expect(stubs()[0]!.dataset['active']).toBe('true')
    expect(stubs()[0]!.dataset['start']).toBe('')
    expect(host.querySelector('.nd-body[data-page="browser"][data-on]')).toBeTruthy()
  })

  it('puts the caret in a new Browser tab’s address field, as a new chat does in its box', async () => {
    await start()
    // The palette held the focus in its own field when the pick ran.
    const paletteField = document.createElement('input')
    const paletteBox = document.createElement('div')
    paletteBox.className = 'yl-pal'
    paletteBox.append(paletteField)
    document.body.append(paletteBox)
    paletteField.focus()
    await pickNew('Browser')
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(stubs()[0]!.querySelector('.yl-address__field')),
    )
  })
})

describe('a chat picked in the palette', () => {
  it('takes typing in its chat box, as a new chat does', async () => {
    await start()
    const paletteField = document.createElement('input')
    const paletteBox = document.createElement('div')
    paletteBox.className = 'yl-pal'
    paletteBox.append(paletteField)
    document.body.append(paletteBox)
    paletteField.focus()
    await fromPalette('Fix the login loop')
    await vi.waitFor(() => {
      const box = host.querySelector('.yl-page[data-on] .yl-chat__field')
      expect(box).toBeTruthy()
      expect(document.activeElement).toBe(box)
    })
  })
})

describe('one page giving way to another', () => {
  const pagesOf = (page: string) =>
    host.querySelectorAll<HTMLElement>(`.nd-main > .yl-page[data-page="${page}"]`)

  it('never has the same chat twice: the one that leaves goes at once', async () => {
    await start()
    await fromPalette('Fix the login loop')
    await press('t')
    await press('1')
    expect(pagesOf('chat')).toHaveLength(1)
    await press('w')
    expect(pagesOf('chat')[0]!.inert).toBe(true)
    await fromPalette('Fix the login loop')
    expect(pagesOf('chat')).toHaveLength(1)
    expect(pagesOf('chat')[0]!.matches('[data-on]')).toBe(true)
  })

  it('has a chat sent from New chat there at once, for the box that glides into it', async () => {
    await start()
    await act(async () => composer.sent('c1'))
    expect(pagesOf('chat')[0]!.matches('[data-on][data-sent]')).toBe(true)
    const left = [...host.querySelectorAll('.nd-main > .yl-page:not([data-on])')]
    expect(left.map((page) => page.matches('[data-sent][inert]'))).toEqual([true])
    await faded()
    expect(host.querySelectorAll('.nd-main > .yl-page')).toHaveLength(1)
    // For that once: come back to, it fades in as any other page.
    await press('t')
    await press('1')
    expect(pagesOf('chat')[0]!.matches('[data-on]')).toBe(true)
    expect(host.querySelector('[data-sent]')).toBeNull()
  })

  it('has only the page the window started with there without a fade, and only then', async () => {
    await start()
    expect(host.querySelectorAll('.yl-page[data-on][data-first]')).toHaveLength(1)
    await press('t')
    await press('1')
    expect(host.querySelector('[data-first]')).toBeNull()
  })
})

describe('a page chosen while the chat is hidden behind the right panel', () => {
  const hidden = () => host.querySelector('main')!.hasAttribute('inert')
  const button = (name: string) =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!

  it('comes into view in the tab that is up', async () => {
    await start()
    await act(async () => button('Right panel').click())
    await act(async () => button('Hide chat').click())
    expect(hidden()).toBe(true)
    await fromPalette('Fix the login loop')
    expect(hidden()).toBe(false)
    expect(button('Hide chat')).toBeTruthy()
    // The panel itself stays open beside it.
    expect(button('Right panel').getAttribute('aria-pressed')).toBe('true')
  })

  it('comes into view in the tab that has it, however that tab was left', async () => {
    const panel = { open: true, tabs: [], pane: null, wide: true }
    localStorage.setItem(
      'yolren.tabs',
      JSON.stringify({ tabs: [{ page: 'chat:c1', panel }, { page: 'new-chat' }], on: 1 }),
    )
    await start()
    expect(hidden()).toBe(false)
    await fromPalette('Fix the login loop')
    expect(onLabel()).toBe('Fix the login loop')
    expect(hidden()).toBe(false)
  })

  it('comes into view when the panel itself asks for the chat, which gets no second tab', async () => {
    const panel = { open: true, tabs: [], pane: null, wide: true }
    localStorage.setItem(
      'yolren.tabs',
      JSON.stringify({ tabs: [{ page: 'chat:c1', panel }, { page: 'new-chat' }], on: 0 }),
    )
    await start()
    expect(hidden()).toBe(true)
    const before = labels()
    await act(async () => void askTab({ page: 'chat:c1' }))
    expect(labels()).toEqual(before)
    expect(hidden()).toBe(false)
  })
})

describe('Open folder in the palette', () => {
  it('stays on the page when no folder is chosen, and goes to New chat when one is', async () => {
    await start()
    await fromPalette('Fix the login loop')
    folder.asked = 0
    folder.chosen = false
    await fromPalette('Open folder…')
    expect(folder.asked).toBe(1)
    expect(onLabel()).toBe('Fix the login loop')
    folder.chosen = true
    await fromPalette('Open folder…')
    expect(onLabel()).toBe('New chat')
  })
})

describe('folders dropped on the window', () => {
  const bridge = window as unknown as { yolren?: unknown }
  const FILES = [new File([''], 'site'), new File(['words'], 'notes.txt', { type: 'text/plain' })]
  const drop = async (on: Element, files = FILES) => {
    composer.given = []
    bridge.yolren = {
      pathForFile: () => '',
      dropped: async (all: File[]) =>
        all.map(({ name }) =>
          name === 'site' ? { name, folder: '/work/site' } : { name, why: 'file' },
        ),
    }
    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.assign(event, {
      dataTransfer: {
        types: ['Files'],
        items: files.map((file) => ({ kind: 'file', type: file.type })),
        files,
      },
    })
    // As in the app: React draws when it does, not at the end of a step of the test.
    const steps = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    steps.IS_REACT_ACT_ENVIRONMENT = false
    on.dispatchEvent(event)
    await new Promise((resolve) => setTimeout(resolve, 250))
    steps.IS_REACT_ACT_ENVIRONMENT = true
    delete bridge.yolren
  }
  const projects = () =>
    (JSON.parse(localStorage.getItem('yolren.projects') ?? '[]') as { id: string }[]).map(
      (one) => one.id,
    )
  const field = () => host.querySelector('.yl-page[data-on] .yl-chat__field')!

  it('shows a new chat in the project from any page, with the files among them in its box', async () => {
    await start()
    await fromPalette('Fix the login loop')
    expect(onLabel()).toBe('Fix the login loop')
    await drop(host.querySelector('.nd-main')!)
    expect(onLabel()).toBe('New chat')
    expect(projects()).toContain('/work/site')
    // Not in the box of the chat that was up.
    expect(composer.given).toEqual(['new chat: notes.txt'])
  })

  it('makes no project of one dropped on the chat box', async () => {
    await start()
    await drop(field())
    expect(projects()).not.toContain('/work/site')
    expect(composer.given).toEqual([])
  })
})

describe('closing the tab in front with its key', () => {
  it('puts the caret in the chat box of the tab that comes to the front', async () => {
    await start()
    await press('t')
    expect(labels()).toEqual(['New chat', 'New chat'])
    await press('w')
    expect(labels()).toEqual(['New chat'])
    await vi.waitFor(() => {
      const box = host.querySelector('.yl-page[data-on] .yl-chat__field')
      expect(box).toBeTruthy()
      expect(document.activeElement).toBe(box)
    })
  })

  it('puts it in the address field when a Browser tab comes to the front', async () => {
    await start()
    await pickNew('Browser')
    await press('t')
    expect(onLabel()).toBe('New chat')
    await press('w')
    expect(onLabel()).toBe('Browser')
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(stubs()[0]!.querySelector('.yl-address__field')),
    )
  })
})

describe('the line at the sidebar’s foot', () => {
  it('is told to float over the page once the sidebar is closed', async () => {
    const line = () => host.querySelector<HTMLElement>('.stub-line')!.dataset.float
    const width = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
    await start()
    expect(line()).toBe('false')
    await press('b')
    expect(line()).toBe('true')
    await press('b')
    expect(line()).toBe('false')
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  })
})

describe('the key that reopens a closed tab', () => {
  it('brings the tab closed last back in front, and Search offers it while there is one', async () => {
    const offered = () =>
      palette.open!.itemsOf().find((one) => one.label === 'Reopen closed tab') !== undefined
    await start()
    await press('k')
    expect(offered()).toBe(false)
    await fromPalette('Fix the login loop')
    await press('t')
    await press('1')
    await press('w')
    expect(labels()).toEqual(['New chat'])
    await press('k')
    expect(offered()).toBe(true)
    await press('t', { altKey: true })
    expect(labels()).toEqual(['Fix the login loop', 'New chat'])
    expect(onLabel()).toBe('Fix the login loop')
    await press('t', { altKey: true })
    expect(labels()).toHaveLength(2)
    // Held down, it brings back no second one.
    await press('w')
    await press('t', { altKey: true, repeat: true })
    expect(labels()).toEqual(['New chat'])
    await press('t', { altKey: true })
    expect(labels()).toHaveLength(2)
    // AltGr and T is a letter in some languages.
    await press('w')
    if (!MAC) await press('ŧ', { code: 'KeyT', altKey: true })
    if (!MAC) expect(labels()).toEqual(['New chat'])
  })
})

describe('the close key with the panel’s Browser up', () => {
  const panelBrowser = () => host.querySelector('.yl-panel .stub-browser')
  const open = async () => {
    await start()
    await press('t')
    await press('b', { shiftKey: true })
    await vi.waitFor(() => expect(panelBrowser()).toBeTruthy())
  }

  it('closes it, not the chat’s tab, when what had the focus in it is gone', async () => {
    await open()
    const field = panelBrowser()!.querySelector('input')!
    await act(async () => {
      field.focus()
      field.blur()
    })
    expect(document.activeElement).toBe(document.body)
    await press('w')
    expect(labels()).toEqual(['New chat', 'New chat'])
    // It fades out, and cannot be used meanwhile.
    expect(panelBrowser()!.closest('.yl-pane')!.matches('[data-gone][inert]')).toBe(true)
    await faded()
    expect(panelBrowser()).toBeNull()
  })

  it('closes the chat’s tab once the user is back in the chat', async () => {
    await open()
    await act(async () => {
      panelBrowser()!.querySelector('input')!.focus()
      ;(document.activeElement as HTMLElement).blur()
      host
        .querySelector('.yl-page[data-on]')!
        .dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    await press('w')
    expect(labels()).toEqual(['New chat'])
  })

  it.each([
    ['the focus fell to the body', true],
    ['the hidden tool still holds the focus', false],
  ])('closes the tab switched to by key, not its panel’s tool, when %s', async (_name, blurred) => {
    await open()
    await press('Tab')
    await press('b', { shiftKey: true })
    const shown = () => host.querySelector('.yl-panel .yl-pane[data-on] .stub-browser')
    await vi.waitFor(() => expect(shown()).toBeTruthy())
    const field = shown()!.querySelector('input')!
    await act(async () => {
      field.focus()
      if (blurred) field.blur()
    })
    await press('Tab')
    expect(document.querySelectorAll('.yl-panel .yl-ptab[data-on]')).toHaveLength(1)
    await press('w')
    expect(labels()).toEqual(['New chat'])
    // The tab left behind still has its tool: the key closed no tool.
    expect(shown()).toBeTruthy()
  })
})

describe('a Browser tab among the others', () => {
  it('takes its title from its page and saves its address', async () => {
    await start()
    await pickNew('Browser')
    await act(async () =>
      browsers.tabs.get(1)!.onPage({ url: 'http://127.0.0.1:4941/a', session: 'user', title: 'A' }),
    )
    expect(onLabel()).toBe('A')
    expect(saved().tabs[1]).toEqual({
      page: 'browser',
      state: { url: 'http://127.0.0.1:4941/a', session: 'user', title: 'A' },
    })
    // Back on its start page: Browser again, no address saved.
    await act(async () => browsers.tabs.get(1)!.onPage({}))
    expect(onLabel()).toBe('Browser')
    expect(saved().tabs[1]).toEqual({ page: 'browser' })
  })

  it('stays mounted, and not active, while another tab is up; the keys step over it', async () => {
    await start()
    await pickNew('Browser')
    await press('t')
    expect(onLabel()).toBe('New chat')
    expect(stubs()).toHaveLength(1)
    expect(stubs()[0]!.dataset['active']).toBe('false')
    // Ctrl+Tab round the ends, Ctrl+Shift+Tab back, Ctrl+2 to it.
    await press('Tab')
    expect(onLabel()).toBe('New chat')
    await press('Tab', { shiftKey: true })
    expect(onLabel()).toBe('New chat')
    await press('2')
    expect(onLabel()).toBe('Browser')
    expect(stubs()).toHaveLength(1)
    expect(stubs()[0]!.dataset['n']).toBe('1')
    expect(stubs()[0]!.dataset['active']).toBe('true')
  })

  it('closes with the window’s close key, and the last tab stays', async () => {
    await start()
    await pickNew('Browser')
    await press('w')
    expect(labels()).toEqual(['New chat'])
    await faded()
    expect(stubs()).toHaveLength(0)
    await pickNew('Browser')
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('.yl-mtabs button[aria-label="Close New chat"]')!
        .click(),
    )
    expect(labels()).toEqual(['Browser'])
    await press('w')
    expect(labels()).toEqual(['Browser'])
    expect(stubs()).toHaveLength(1)
  })

  it('keeps Browser tab DOM nodes in place when top tabs are reordered by dragging', async () => {
    await start()
    await pickNew('Browser')
    await act(async () =>
      browsers.tabs
        .get(1)!
        .onPage({ url: 'http://127.0.0.1:4941/form', session: 'user', title: 'Form' }),
    )
    await press('t')
    expect(labels()).toEqual(['New chat', 'Form', 'New chat'])

    const main = host.querySelector<HTMLElement>('main.nd-main')!
    const browserBody = host.querySelector<HTMLElement>('.nd-body[data-page="browser"]')!
    const browserStub = stubs()[0]!
    expect(browserStub.dataset['n']).toBe('1')

    // Track whether React ever removes or reinserts any .nd-body under <main> (which would
    // destroy an Electron <webview>'s page).
    const movedNodes: Node[] = []
    const origRemove = main.removeChild.bind(main)
    const origInsert = main.insertBefore.bind(main)
    const removeSpy = vi.spyOn(main, 'removeChild').mockImplementation((child) => {
      movedNodes.push(child)
      return origRemove(child)
    })
    const insertSpy = vi.spyOn(main, 'insertBefore').mockImplementation((child, ref) => {
      if (child === browserBody) movedNodes.push(child)
      return origInsert(child, ref)
    })

    // Lay out the 3 tab elements left-to-right so useTabDrag can compute drop targets.
    const layoutStrip = () => {
      const strip = document.querySelector<HTMLElement>('.yl-mtabs .yl-ptabs__list')!
      strip.getBoundingClientRect = () =>
        ({ left: 0, right: 300, top: 0, bottom: 32, width: 300, height: 32 }) as DOMRect
      const tabs = [
        ...document.querySelectorAll<HTMLElement>('.yl-mtabs .yl-ptab:not([data-leaving])'),
      ].sort((a, b) => Number(a.style.order) - Number(b.style.order))
      tabs.forEach((el, i) => {
        Object.defineProperty(el, 'offsetLeft', { configurable: true, value: i * 100 })
        Object.defineProperty(el, 'offsetWidth', { configurable: true, value: 100 })
        el.getBoundingClientRect = () =>
          ({
            left: i * 100,
            right: (i + 1) * 100,
            top: 0,
            bottom: 32,
            width: 100,
            height: 32,
          }) as DOMRect
      })
      return tabs
    }
    const dragTab = async (fromIndex: number, toX: number) => {
      const tabs = layoutStrip()
      const target = tabs[fromIndex]!
      const startX = fromIndex * 100 + 50
      await act(async () => {
        target.dispatchEvent(
          new PointerEvent('pointerdown', {
            button: 0,
            buttons: 1,
            pointerId: 1,
            clientX: startX,
            bubbles: true,
          }),
        )
        window.dispatchEvent(
          new PointerEvent('pointermove', {
            buttons: 1,
            pointerId: 1,
            clientX: toX,
            bubbles: true,
          }),
        )
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            buttons: 0,
            pointerId: 1,
            clientX: toX,
            bubbles: true,
          }),
        )
      })
    }

    // 1. Drag the Browser tab one place to the right (past the third tab).
    await dragTab(1, 260)
    expect(labels()).toEqual(['New chat', 'New chat', 'Form'])
    expect(movedNodes).toEqual([])
    expect(host.querySelector('.nd-body[data-page="browser"]')).toBe(browserBody)
    expect(stubs()[0]).toBe(browserStub)
    expect(stubs()[0]!.dataset['n']).toBe('1')
    expect(saved().tabs[2]).toEqual({
      page: 'browser',
      state: { url: 'http://127.0.0.1:4941/form', session: 'user', title: 'Form' },
    })

    // 2. Drag the Browser tab back to the middle, then drag the rightmost tab across it to the front.
    await dragTab(2, 140)
    expect(labels()).toEqual(['New chat', 'Form', 'New chat'])
    await dragTab(2, 40)
    expect(labels()).toEqual(['New chat', 'New chat', 'Form'])
    expect(movedNodes).toEqual([])
    expect(host.querySelector('.nd-body[data-page="browser"]')).toBe(browserBody)
    expect(stubs()[0]).toBe(browserStub)
    expect(stubs()[0]!.dataset['n']).toBe('1')

    removeSpy.mockRestore()
    insertSpy.mockRestore()
  })

  it('comes back after a restart on its address, in its session', async () => {
    localStorage.setItem(
      'yolren.tabs',
      JSON.stringify({
        tabs: [
          { page: 'chat:abc' },
          {
            page: 'browser',
            state: { url: 'http://127.0.0.1:4941/b', session: 'agent', title: 'B' },
          },
          { page: 'browser' },
        ],
        on: 1,
      }),
    )
    await start()
    expect(labels()).toEqual(['Chat', 'B', 'Browser'])
    expect(onLabel()).toBe('B')
    expect(stubs()).toHaveLength(1)
    expect(stubs()[0]!.dataset['start']).toBe('http://127.0.0.1:4941/b')
    expect(stubs()[0]!.dataset['session']).toBe('agent')
  })
})

describe('the server stopping twice with the window up', () => {
  const shell = window as unknown as { harness?: object }
  let stopped: () => void = () => {}
  beforeEach(() => {
    shell.harness = {
      onCrashedRepeatedly: (listener: () => void) => {
        stopped = listener
        return () => {}
      },
    }
  })
  afterEach(() => {
    delete shell.harness
    left.chat.mockClear()
    left.ahead.mockClear()
  })
  const box = () => host.querySelector<HTMLTextAreaElement>('.yl-page[data-on] .yl-chat__field')!
  const notice = () => host.querySelector('.stub-line')!.textContent

  it('changes nothing while no chat is in front', async () => {
    await start()
    const field = box()
    field.value = 'half a message'
    await act(async () => stopped())
    // The same box, with what was typed and attached in it, and nothing to explain.
    expect(box()).toBe(field)
    expect(box().value).toBe('half a message')
    expect(labels()).toEqual(['New chat'])
    expect(notice()).toBe('')
    // One the pointer had rested on may be the cause: those go whatever is in front.
    expect(left.ahead).toHaveBeenCalledTimes(1)
    expect(left.chat).not.toHaveBeenCalled()
  })

  it('lets go of the chat a start leaves out, so that the pointer does not read it', async () => {
    localStorage.setItem('yolren.tabs', JSON.stringify({ tabs: [{ page: 'chat:c1' }], on: 0 }))
    shell.harness = { crashedRepeatedly: true }
    await start()
    expect(onLabel()).toBe('New chat')
    expect(left.chat.mock.calls).toEqual([['c1']])
    expect(notice()).toContain('It’s still in the list.')
  })

  it('puts New chat in front of the chat that was up, whose tab stays, and says so', async () => {
    localStorage.setItem(
      'yolren.tabs',
      JSON.stringify({ tabs: [{ page: 'chat:c1' }, { page: 'browser' }], on: 0 }),
    )
    await start()
    await press('2')
    await press('1')
    expect(onLabel()).toBe('Fix the login loop')
    await act(async () => stopped())
    expect(onLabel()).toBe('New chat')
    expect(labels()).toEqual(['Fix the login loop', 'New chat', 'Browser'])
    expect(notice()).toContain('It’s still in the list.')
    // The chat's view is gone, so nothing of it is read; the other tabs keep theirs.
    expect(host.querySelectorAll('.yl-chat__field')).toHaveLength(1)
    expect(stubs()).toHaveLength(1)
    await press('1')
    expect(onLabel()).toBe('Fix the login loop')
    expect(box()).toBeTruthy()
  })
})

describe('a tab asked for elsewhere', () => {
  it('opens after the one up when the Browser pane moves its page up', async () => {
    await start()
    await press('t')
    await act(
      async () => void document.querySelector<HTMLButtonElement>('.yl-mtabs [role="tab"]')!.click(),
    )
    await act(
      async () =>
        void askTab({
          page: 'browser',
          state: { url: 'http://127.0.0.1:4941/m', session: 'user' },
        }),
    )
    expect(labels()).toEqual(['New chat', '127.0.0.1:4941', 'New chat'])
    expect(onLabel()).toBe('127.0.0.1:4941')
    expect(stubs()[0]!.dataset['start']).toBe('http://127.0.0.1:4941/m')
  })

  it('opens a link’s Open in Tab in the user’s session', async () => {
    await start()
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'tastecode:open-tab', url: 'http://127.0.0.1:4941/link' },
          source: window,
        }),
      )
    })
    expect(stubs()[0]!.dataset['start']).toBe('http://127.0.0.1:4941/link')
    expect(stubs()[0]!.dataset['session']).toBe('user')
  })

  it('ignores a message that is not the shell’s, or not a web address', async () => {
    await start()
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'tastecode:open-tab', url: 'http://127.0.0.1:4941/x' },
        }),
      )
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'tastecode:open-tab', url: 'file:///C:/Windows' },
          source: window,
        }),
      )
    })
    expect(labels()).toEqual(['New chat'])
  })

  it('opens nothing for a kind this window does not know', async () => {
    await start()
    await act(async () => void askTab({ page: 'nowhere' }))
    expect(labels()).toEqual(['New chat'])
  })
})

describe('a Terminal tab', () => {
  const terms = () => [...host.querySelectorAll<HTMLElement>('.stub-terminal')]

  it('opens from the palette, up and active', async () => {
    await start()
    await pickNew('Terminal')
    expect(labels()).toEqual(['New chat', 'Terminal'])
    expect(onLabel()).toBe('Terminal')
    expect(terms()).toHaveLength(1)
    expect(terms()[0]!.dataset['active']).toBe('true')
    expect(host.querySelector('.nd-body[data-page="terminal"][data-on]')).toBeTruthy()
  })

  it('keeps its shells while another tab is up, and closes them when it closes', async () => {
    await start()
    await pickNew('Terminal')
    await pickNew('Browser')
    expect(terms()).toHaveLength(1)
    expect(terms()[0]!.dataset['active']).toBe('false')
    await press('2')
    expect(terms()[0]!.dataset['n']).toBe('1')
    expect(terms()[0]!.dataset['active']).toBe('true')
    await press('w')
    // Its page fades first: it is there for that long, and takes nothing any more.
    expect(terms()[0]!.dataset['active']).toBe('false')
    expect(terms()[0]!.closest<HTMLElement>('.nd-body')!.inert).toBe(true)
    await faded()
    expect(terms()).toHaveLength(0)
    expect(terminals.gone).toBe(1)
  })

  it('leaves the page that was up drawn under the new one until it has faded', async () => {
    await start()
    const pageOf = (page: string) =>
      host.querySelector<HTMLElement>(`.nd-main > .yl-page[data-page="${page}"]`)
    await pickNew('Terminal')
    await pickNew('Browser')
    await press('w')
    expect(pageOf('browser')!.hasAttribute('data-on')).toBe(false)
    expect(host.querySelectorAll('.nd-main > .yl-page[data-on]')).toHaveLength(1)
    await faded()
    expect(pageOf('browser')).toBeNull()
  })

  it('ten tabs of mixed kinds come back after a restart in their order', async () => {
    await start()
    for (const kind of [
      'Browser',
      'Terminal',
      'New chat',
      'Browser',
      'Terminal',
      'Browser',
    ] as const)
      await pickNew(kind)
    await press('t')
    await press('t')
    await act(async () => void askTab({ page: 'browser', state: { url: 'https://example.com/' } }))
    expect(labels()).toHaveLength(10)
    const before = labels()
    await act(async () => root.unmount())
    root = createRoot(host)
    await start()
    expect(labels()).toEqual(before)
  })
})
