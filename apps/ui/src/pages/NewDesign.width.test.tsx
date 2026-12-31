// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A chat page out of sight keeps the width it has in front: the right panel belongs to a tab
// but narrows the main card every page sits in, so each page says whether its own tab's panel
// is open and desktop.css lays a hidden page out at that width. (happy-dom lays nothing out:
// the widths themselves are measured in the packaged app, see the PR.)
const nothing = () => null
vi.mock('../chat/ChatView', () => ({ ChatView: ({ id }: { id: string }) => <p>{id}</p> }))
const keptAt = vi.hoisted(() => [] as string[])
vi.mock('../chat/follow', async (real) => ({
  ...(await real<typeof import('../chat/follow')>()),
  keepViews: () =>
    keptAt.push(
      document.querySelector<HTMLElement>('.nd')!.style.getPropertyValue('--yl-panel-now'),
    ),
}))
vi.mock('../Composer', () => ({ Composer: nothing }))
// The sidebar's list, as far as a chat in it can be chosen.
vi.mock('../ChatList', () => ({
  ChatList: ({ onSelect }: { onSelect: (id: string) => void }) => (
    <button data-choose="b" onClick={() => onSelect('b')} />
  ),
}))
vi.mock('../AgentsCard', () => ({ AgentsCard: nothing }))
vi.mock('../features/upgrade/NewLook', () => ({ NewLook: nothing }))
vi.mock('../Welcome', () => ({ Welcome: nothing }))
vi.mock('../ModuleNav', () => ({ ModuleNav: nothing }))
vi.mock('../Settings', () => ({ Settings: nothing }))
vi.mock('../Palette', () => ({ Palette: nothing }))
vi.mock('../features/sidebar/ConnectionLine', () => ({ ConnectionLine: nothing }))
vi.mock('../ZoomPill', () => ({ ZoomPill: nothing }))
vi.mock('../ImagePeek', () => ({ ImagePeek: nothing }))
vi.mock('../ProfileMenu', () => ({ ProfileMenu: nothing }))
vi.mock('../features/sidebar/UpdateRow', () => ({ UpdateRow: nothing }))
vi.mock('../WindowControls', () => ({ WindowControls: nothing }))
vi.mock('../Tip', () => ({ Tip: nothing }))

const { NewDesign } = await import('./NewDesign')
const { PANEL_WIDTH } = await import('../RightPanel')
const { askJump } = await import('../chat/navigator')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel() {} })

let root: Root
let host: HTMLElement

beforeEach(() => {
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const MAC = /Mac/.test(navigator.platform)
const toTab = (n: number) =>
  act(async () => {
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: String(n),
        code: `Digit${n}`,
        ctrlKey: !MAC,
        metaKey: MAC,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
const page = (chat: string) =>
  [...host.querySelectorAll<HTMLElement>('.nd-main > .yl-page')].find(
    (one) => one.textContent === chat,
  )

describe('a chat page out of sight', () => {
  it("says whether its own tab's panel is open, whichever tab is in front", async () => {
    localStorage.setItem(
      'yolren.tabs',
      JSON.stringify({
        tabs: [
          { page: 'chat:a', panel: { open: true, tabs: [], pane: null, wide: false } },
          { page: 'chat:b' },
        ],
        on: 0,
      }),
    )
    await act(async () => root.render(<NewDesign />))
    await toTab(2)
    const shell = host.querySelector('.nd')!
    expect(shell.getAttribute('data-panel')).toBe('closed')
    expect(page('a')!.hasAttribute('data-on')).toBe(false)
    expect(page('a')!.hasAttribute('data-panel-open')).toBe(true)
    expect(page('b')!.hasAttribute('data-on')).toBe(true)
    expect(page('b')!.hasAttribute('data-panel-open')).toBe(false)

    await toTab(1)
    expect(shell.getAttribute('data-panel')).toBe('open')
    expect(page('a')!.hasAttribute('data-on')).toBe(true)
    expect(page('b')!.hasAttribute('data-panel-open')).toBe(false)
  })

  it('behind a wide panel has no column width to keep', async () => {
    localStorage.setItem(
      'yolren.tabs',
      JSON.stringify({
        tabs: [{ page: 'chat:a', panel: { open: true, tabs: [], pane: null, wide: true } }],
        on: 0,
      }),
    )
    await act(async () => root.render(<NewDesign />))
    expect(host.querySelector('.nd')!.hasAttribute('data-wide')).toBe(true)
    expect(page('a')!.hasAttribute('data-panel-open')).toBe(false)
  })
})

it('shows no list of tools as a chat with a tool open comes up after one without a panel', async () => {
  const panel = { open: false, tabs: [], pane: null, wide: false }
  localStorage.setItem(
    'yolren.tabs',
    JSON.stringify({
      tabs: [
        { page: 'chat:a', panel },
        { page: 'chat:b', panel: { ...panel, open: true, tabs: ['files'], pane: 'files' } },
      ],
      on: 0,
    }),
  )
  await act(async () => root.render(<NewDesign />))
  await toTab(2)
  expect(host.querySelector('.nd')!.getAttribute('data-panel')).toBe('open')
  expect(host.querySelector('.yl-launch')).toBeNull()
})

describe('the panel with a page in it', () => {
  const up = (pane: string, tabs = ['files', 'browser']) => ({
    open: true,
    tabs,
    pane,
    wide: false,
  })
  const widthNow = () =>
    host.querySelector<HTMLElement>('.nd')!.style.getPropertyValue('--yl-panel-w')

  it('is wider by itself, and as it was with another tool', async () => {
    localStorage.setItem(
      'yolren.tabs',
      JSON.stringify({
        tabs: [
          { page: 'chat:a', panel: up('files') },
          { page: 'chat:b', panel: up('browser') },
        ],
        on: 0,
      }),
    )
    await act(async () => root.render(<NewDesign />))
    expect(widthNow()).toBe(`${PANEL_WIDTH.start}px`)
    await toTab(2)
    expect(widthNow()).toBe(`${PANEL_WIDTH.browser}px`)
    await toTab(1)
    expect(widthNow()).toBe(`${PANEL_WIDTH.start}px`)
    // Nobody chose these, so neither is kept as a choice.
    const kept = JSON.parse(localStorage.getItem('yolren.panel') ?? '{}') as { browser?: number }
    expect(kept.browser).toBeUndefined()
  })

  it('is as wide as it was dragged to, each kind for itself', async () => {
    localStorage.setItem(
      'yolren.panel',
      JSON.stringify({ open: false, tabs: [], pane: null, wide: false, width: 380, browser: 700 }),
    )
    localStorage.setItem(
      'yolren.tabs',
      JSON.stringify({
        tabs: [
          { page: 'chat:a', panel: up('files') },
          { page: 'chat:b', panel: up('browser') },
        ],
        on: 0,
      }),
    )
    await act(async () => root.render(<NewDesign />))
    expect(widthNow()).toBe('380px')
    await toTab(2)
    expect(widthNow()).toBe('700px')
  })
})

it('keeps the chat at its end as the panel begins to change its width for another page', async () => {
  const panel = { open: true, tabs: ['files', 'browser'], pane: 'browser', wide: false }
  localStorage.setItem('yolren.tabs', JSON.stringify({ tabs: [{ page: 'chat:a', panel }], on: 0 }))
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1600 })
  await act(async () => root.render(<NewDesign />))
  keptAt.length = 0
  await act(async () => {
    host.querySelector<HTMLElement>('.yl-panel [role="tab"][aria-selected="false"]')!.click()
  })
  // Once it stands as wide as it was again: measured before, the end is that of the new width.
  expect(keptAt).toEqual([`${PANEL_WIDTH.browser + 8}px`])
})

describe('a window with no room for a chat beside the panel', () => {
  const was = window.innerWidth
  const size = (width: number) =>
    act(async () => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
      window.dispatchEvent(new Event('resize'))
    })
  afterEach(() => size(was))
  const shell = () => host.querySelector<HTMLElement>('.nd')!
  const slides = () => shell().style.getPropertyValue('--yl-main-now') !== ''
  const slid = () => act(async () => new Promise((done) => setTimeout(done, 600)))
  const open = async () => {
    localStorage.setItem(
      'yolren.tabs',
      JSON.stringify({
        tabs: [{ page: 'chat:a', panel: { open: true, tabs: [], pane: null, wide: false } }],
        on: 0,
      }),
    )
    await size(1280)
    await act(async () => root.render(<NewDesign />))
  }

  it('lets the panel cover the chat, and gives it back once there is room', async () => {
    await open()
    expect(shell().hasAttribute('data-chat')).toBe(false)
    // Half of a 1366 px screen.
    await size(683)
    expect(shell().getAttribute('data-chat')).toBe('hidden')
    expect(shell().hasAttribute('data-wide')).toBe(true)
    // The chat keeps its width under it (desktop.css).
    expect(shell().hasAttribute('data-cramped')).toBe(true)
    // From where it stood, not at once.
    expect(slides()).toBe(true)
    await slid()
    expect(slides()).toBe(false)
    // Never kept as the user's own Hide chat.
    expect(localStorage.getItem('yolren.tabs')).not.toContain('"wide":true')
    await size(900)
    expect(shell().hasAttribute('data-chat')).toBe(false)
    expect(shell().hasAttribute('data-cramped')).toBe(false)
    expect(slides()).toBe(true)
    await slid()
    expect(slides()).toBe(false)
    expect(shell().hasAttribute('data-wide')).toBe(false)
    expect(shell().getAttribute('data-panel')).toBe('open')
  })

  it('ends where the panel stands, also when the window went on getting wider meanwhile', async () => {
    await open()
    await size(640)
    await slid()
    // At 900 the panel leaves the chat 452 px, the sidebar folded; at 1400 the sidebar is back.
    await size(900)
    await size(1400)
    let last = 0
    const read = setInterval(() => {
      last = parseFloat(shell().style.getPropertyValue('--yl-main-now')) || last
    }, 4)
    await slid()
    clearInterval(read)
    // Neither the first width's end, nor the second's with the sidebar still counted as folded.
    expect(Math.abs(last - (1400 - 240 - PANEL_WIDTH.start - 8))).toBeLessThan(3)
  })

  it('puts the panel away when the chat is asked for', async () => {
    await open()
    await size(640)
    await act(async () => host.querySelector<HTMLElement>('[aria-label="Show chat"]')!.click())
    expect(shell().getAttribute('data-panel')).toBe('closed')
    expect(shell().hasAttribute('data-chat')).toBe(false)
  })

  it('puts the panel away when something in it leads to a place in the chat', async () => {
    await open()
    await act(async () => askJump('a', 'step-1'))
    // Beside the chat it stays.
    expect(shell().getAttribute('data-panel')).toBe('open')
    await size(640)
    expect(shell().getAttribute('data-chat')).toBe('hidden')
    await act(async () => askJump('a', 'step-2'))
    expect(shell().getAttribute('data-panel')).toBe('closed')
    expect(shell().hasAttribute('data-chat')).toBe(false)
    // The chat is a stand-in here and never goes there: the ask would wait for the next test.
    await act(async () => askJump('', ''))
  })

  it('shows a chat chosen in the sidebar, not the panel its tab has open', async () => {
    const panel = { open: true, tabs: [], pane: null, wide: false }
    localStorage.setItem(
      'yolren.tabs',
      JSON.stringify({
        tabs: [
          { page: 'chat:a', panel },
          { page: 'chat:b', panel },
        ],
        on: 0,
      }),
    )
    await size(640)
    await act(async () => root.render(<NewDesign />))
    expect(shell().getAttribute('data-chat')).toBe('hidden')
    await act(async () => host.querySelector<HTMLElement>('[data-choose="b"]')!.click())
    expect(page('b')!.hasAttribute('data-on')).toBe(true)
    expect(shell().hasAttribute('data-chat')).toBe(false)
    expect(host.querySelector('.nd-main')!.hasAttribute('inert')).toBe(false)
    expect(shell().getAttribute('data-panel')).toBe('closed')
  })
})

describe('a window with no room for the sidebar', () => {
  const was = window.innerWidth
  const size = (width: number) =>
    act(async () => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
      window.dispatchEvent(new Event('resize'))
    })
  afterEach(() => size(was))
  const shell = () => host.querySelector<HTMLElement>('.nd')!
  const rail = () => shell().getAttribute('data-rail')
  const over = () => shell().hasAttribute('data-peek')
  const button = (label: string) => host.querySelector<HTMLElement>(`button[aria-label="${label}"]`)
  const press = (label: string) => act(async () => button(label)!.click())
  const slid = () => act(async () => new Promise((done) => setTimeout(done, 600)))
  const start = async (width: number, panel?: { open: boolean }) => {
    const shut = { open: false, tabs: [], pane: null, wide: false }
    const pages = [{ page: 'chat:a', panel: { ...shut, ...panel } }, { page: 'chat:b' }]
    localStorage.setItem('yolren.tabs', JSON.stringify({ tabs: pages, on: 0 }))
    await size(width)
    await act(async () => root.render(<NewDesign />))
  }

  it('folds it, and gives it back once there is room', async () => {
    await start(1280)
    expect(rail()).toBe('open')
    await size(640)
    expect(rail()).toBe('closed')
    await slid()
    await size(1280)
    expect(rail()).toBe('open')
  })

  it('starts without it, with no slide', async () => {
    await start(640)
    expect(rail()).toBe('closed')
    expect(shell().style.getPropertyValue('--nd-rail-now')).toBe('0px')
  })

  it('leaves it closed for someone who closed it', async () => {
    await start(1280)
    await press('Close sidebar')
    await slid()
    await size(640)
    await size(1280)
    await slid()
    expect(rail()).toBe('closed')
  })

  it('brings it over the page by its button, until something in it is chosen', async () => {
    await start(640)
    await press('Open sidebar')
    await slid()
    expect(over()).toBe(true)
    // It is no choice for the window as it is with room.
    expect(rail()).toBe('closed')
    expect(button('Close sidebar')).not.toBeNull()
    await act(async () => host.querySelector<HTMLElement>('[data-choose="b"]')!.click())
    await slid()
    expect(over()).toBe(false)
    expect(page('b')!.hasAttribute('data-on')).toBe(true)
  })

  it('puts it away with its button, and with a press beside it', async () => {
    await start(640)
    await press('Open sidebar')
    await slid()
    await press('Close sidebar')
    await slid()
    expect(over()).toBe(false)
    await press('Open sidebar')
    await slid()
    await act(async () => {
      host
        .querySelector('.nd-main')!
        .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    })
    await slid()
    expect(over()).toBe(false)
  })

  it('takes its place again from over the page as the window grows', async () => {
    await start(640)
    await press('Open sidebar')
    await slid()
    await size(1280)
    await slid()
    expect(over()).toBe(false)
    expect(rail()).toBe('open')
  })

  it('is not left over the page when the room is gone again on its way into its place', async () => {
    await start(900, { open: true })
    await press('Open sidebar')
    await slid()
    expect(over()).toBe(true)
    // The panel goes, the sidebar is on its way in, and the panel is back.
    await press('Right panel')
    await press('Right panel')
    await slid()
    expect(over()).toBe(false)
    expect(rail()).toBe('closed')
    await press('Open sidebar')
    await slid()
    expect(over()).toBe(true)
    await press('Close sidebar')
    await slid()
    expect(over()).toBe(false)
  })

  it('goes from over the page as the window grows, for someone who has it closed', async () => {
    await start(1280)
    await press('Close sidebar')
    await slid()
    await size(640)
    await press('Open sidebar')
    await slid()
    expect(over()).toBe(true)
    await size(1280)
    await slid()
    expect(over()).toBe(false)
    expect(rail()).toBe('closed')
    await press('Open sidebar')
    await slid()
    expect(rail()).toBe('open')
  })

  it("comes up with another tab at once, as that tab's panel does", async () => {
    await start(900, { open: true })
    expect(rail()).toBe('closed')
    await toTab(2)
    expect(rail()).toBe('open')
    // Nothing on its way: it stands where the stylesheet has it.
    expect(shell().style.getPropertyValue('--nd-rail-now')).toBe('')
    await toTab(1)
    expect(rail()).toBe('closed')
    expect(shell().style.getPropertyValue('--nd-rail-now')).toBe('0px')
  })

  it('makes way for a tab brought up by its key', async () => {
    await start(640)
    await press('Open sidebar')
    await slid()
    await toTab(2)
    await slid()
    expect(over()).toBe(false)
  })

  it("goes with a press in the Browser's page, which only the window's focus tells of", async () => {
    await start(640)
    await press('Open sidebar')
    await slid()
    await act(async () => void window.dispatchEvent(new Event('blur')))
    await slid()
    // The window alone lost the focus, to another app.
    expect(over()).toBe(true)
    const guest = document.createElement('webview')
    guest.tabIndex = 0
    host.append(guest)
    guest.focus()
    await act(async () => void window.dispatchEvent(new Event('blur')))
    await slid()
    expect(over()).toBe(false)
  })

  it('hands the focus to its button when Escape puts it away', async () => {
    await start(640)
    await press('Open sidebar')
    await slid()
    const row = host.querySelector<HTMLElement>('[data-choose="b"]')!
    row.focus()
    await act(async () => {
      row.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    })
    await slid()
    expect(over()).toBe(false)
    expect(document.activeElement).toBe(button('Open sidebar'))
  })

  it('stays for an Escape that something in it has used, as a choice of chats does', async () => {
    await start(640)
    await press('Open sidebar')
    await slid()
    const row = host.querySelector<HTMLElement>('[data-choose="b"]')!
    const escape = () =>
      act(async () => {
        row.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        )
      })
    row.addEventListener('keydown', (e) => e.preventDefault(), { once: true })
    await escape()
    await slid()
    expect(over()).toBe(true)
    await escape()
    await slid()
    expect(over()).toBe(false)
  })

  it('folds it for the right panel before that covers the chat', async () => {
    await start(900)
    expect(rail()).toBe('open')
    await press('Right panel')
    await slid()
    expect(rail()).toBe('closed')
    expect(shell().hasAttribute('data-chat')).toBe(false)
    await press('Right panel')
    await slid()
    expect(rail()).toBe('open')
  })
})

it('lets a page come in at its own pace: no other sheet slows every page down', () => {
  const styles = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'styles')
  const sheets = ['panel.css', 'new-design.css', 'chat.css']
  for (const sheet of sheets) {
    const css = readFileSync(path.join(styles, sheet), 'utf8')
    expect(css, sheet).not.toMatch(/\n(\.nd )?\.nd-body[^{]*\{[^}]*transition/)
  }
})

describe('the width a hidden chat page is laid out at (desktop.css)', () => {
  const css = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'styles', 'desktop.css'),
    'utf8',
  )
  const rule = (selector: string) =>
    css.match(
      new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`),
    )?.[1]
  const hidden = ".nd:not([data-wide]) > .nd-main > .yl-page[data-page='chat']"

  it('takes back the panel column of the tab in front, as it slides too', () => {
    const closed = rule(`${hidden}:not([data-on])`)
    expect(closed).toMatch(/--yl-panel-now:\s*inherit/)
    expect(closed).toMatch(/--yl-panel-col:\s*inherit/)
    expect(closed).toMatch(/--yl-panel-fit:\s*inherit/)
    expect(closed).toMatch(/right:\s*calc\(0px - var\(--yl-panel-now, var\(--yl-panel-col\)\)\)/)
  })

  it("leaves room for its own tab's panel when that is open", () => {
    const open = rule(`${hidden}[data-panel-open]:not([data-on])`)
    expect(open?.replace(/\s+/g, ' ')).toMatch(
      /right: calc\( ?var\(--yl-panel-fit\) \+ var\(--nd-card-inset\) - var\(--yl-panel-now, var\(--yl-panel-col\)\) ?\)/,
    )
  })

  it('is never less than the chat has once the panel is off it', () => {
    const flat = (selector: string) => rule(selector)?.replace(/\s+/g, ' ')
    const page = ".nd-main > .yl-page[data-page='chat']"
    // All the window has beside the sidebar where the panel covers it, a small window.
    expect(flat(`.nd > ${page}`)).toContain(
      '--yl-page-room: calc( 100vw - var(--nd-rail-now, var(--nd-rail-w)) - var(--nd-card-left, 0px) - var(--nd-card-inset) )',
    )
    expect(flat(`.nd.nd[data-cramped] > ${page}`)).toContain('min-width: var(--yl-page-room);')
    // Beside the panel, where Hide chat brought that over it, and as the panel goes from there.
    expect(css.replace(/\s+/g, ' ')).toContain(
      `.nd:is([data-wide], [data-chat='hidden']) > ${page}, .nd[data-panel='closed'] > ${page}[data-on] { min-width: calc(var(--yl-page-room) - var(--yl-panel-fit) - var(--nd-card-inset)); }`,
    )
  })

  it('is the same column the panel takes in the shell', () => {
    // panel.css: the open panel's column is the fitted width plus the card's inset.
    const panel = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'styles', 'panel.css'),
      'utf8',
    )
    expect(panel).toMatch(
      /\.nd\[data-panel='open'\] \{\s*--yl-panel-col: calc\(var\(--yl-panel-fit\) \+ var\(--nd-card-inset\)\);/,
    )
  })
})
