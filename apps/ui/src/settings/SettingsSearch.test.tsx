// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
  revealEntry: () => {},
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../system', () => ({ WINDOWS: true }))
vi.mock('../features/sidebar/ArchiveSetting', () => ({ ArchiveSetting: () => null }))
vi.mock('./McpServers', () => ({ McpServers: () => null }))
vi.mock('./SkillList', () => ({ SkillList: () => null }))

const { Settings, SETTINGS_SECTION_IDS } = await import('../Settings')
const { searchSettings, SEARCH_INDEX } = await import('./SettingsSearch')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}
Element.prototype.scrollIntoView ??= () => {}
Element.prototype.animate ??= () => ({ finished: Promise.resolve() }) as unknown as Animation

let root: Root
let page: HTMLElement
let closed = 0
let picked: string[] = []
beforeEach(() => {
  closed = 0
  picked = []
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  act(() =>
    root.render(
      <Settings
        section="about"
        onClose={() => (closed += 1)}
        onSection={(section) => picked.push(section)}
      />,
    ),
  )
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

const field = () => page.querySelector<HTMLInputElement>('input[aria-label="Search settings"]')!
const focus = () => act(() => field().focus())
const type = (value: string) => {
  focus()
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = (key: string) =>
  act(() => {
    field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
const found = () =>
  [...page.querySelectorAll('.yl-set__found [role="option"]')].map((o) => o.textContent)
const shown = () => page.querySelector('.yl-set__nav [aria-current="page"]')?.textContent
const pages = SETTINGS_SECTION_IDS.map((id) => ({ id, label: id }))

describe('Settings search index', () => {
  it('has entries for every Settings page, and for nothing that is not one', () => {
    expect(Object.keys(SEARCH_INDEX).sort()).toEqual([...SETTINGS_SECTION_IDS].sort())
    for (const id of SETTINGS_SECTION_IDS) expect(SEARCH_INDEX[id].length, id).toBeGreaterThan(0)
  })

  it('finds a page by its name, even with no entry of its own', () => {
    expect(searchSettings('schedules', pages).map((hit) => hit.section)).toContain('schedules')
  })

  it('finds a setting by the words a person would type', () => {
    const where = (query: string) =>
      searchSettings(query, pages).map((hit) => `${hit.section}:${hit.label}`)
    expect(where('dark')).toContain('appearance:Theme')
    // The switch between the two looks is a row of its own; the theme menu cannot do that.
    expect(where('dark mode')).toEqual(['appearance:Light or dark'])
    expect(where('high contrast')).toContain('appearance:Theme')
    expect(where('wallpaper')).toContain('appearance:Background')
    expect(where('mcp')).toContain('connections:Connections')
    expect(where('sign in')[0]).toMatch(/^(agents:Add account|github:GitHub)/)
    // The newer settings too (t-first, 19 Dec: "reply" found nothing).
    expect(where('reply')).toContain('agents:Reply before working')
    // The first start's steps, shown again from Settings (t-first, 19 Dec).
    expect(where('onboarding')).toContain('general:Welcome steps')
    expect(where('first start')).toContain('general:Welcome steps')
    expect(where('xyzzy')).toEqual([])
    expect(where('   ')).toEqual([])
  })

  it('leaves out a page the app does not show', () => {
    const hits = searchSettings(
      'cookies',
      pages.filter((one) => one.id !== 'browser'),
    )
    expect(hits).toEqual([])
  })
})

describe('Settings search field', () => {
  it('lists matches grouped by page and never moves the page by typing', () => {
    type('theme')
    expect(found()).toContain('Theme')
    expect(page.querySelector('.yl-set__group')?.textContent).toBe('Appearance')
    expect(shown()).toBe('About')
    expect(picked).toEqual([])
  })

  it('says so in one line when nothing matches', () => {
    type('xyzzy')
    expect(page.querySelector('.yl-set__found')?.textContent).toBe('Nothing in Settings matches.')
  })

  it('opens the page on Enter and again on a press, and clears the field', () => {
    type('send a test')
    press('Enter')
    expect(shown()).toBe('General')
    expect(picked).toEqual(['general'])
    expect(field().value).toBe('')
    // It fades with what it had, out of reach.
    expect(page.querySelector('.yl-set__found')?.hasAttribute('inert')).toBe(true)
    expect(found()).toContain('Send a test')
    type('wallpaper')
    act(() => page.querySelector<HTMLElement>('.yl-set__found [role="option"]')!.click())
    expect(shown()).toBe('Appearance')
  })

  it('keeps the mark on what was chosen while the list fades', () => {
    type('chat')
    press('ArrowDown')
    press('Enter')
    const rows = [...page.querySelectorAll('.yl-set__found [role="option"]')]
    expect(rows.map((one) => one.getAttribute('aria-selected')).indexOf('true')).toBe(1)
  })

  it('moves with the arrow keys', () => {
    type('sign in')
    expect(found().length).toBeGreaterThan(1)
    press('ArrowDown')
    press('Enter')
    expect(picked.length).toBe(1)
  })

  // 24 matches in a list with room for about ten: the arrow keys went on out of sight.
  it('keeps the row the arrow keys reach in view, and only then scrolls', () => {
    const seen: (string | null)[] = []
    const real = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this.textContent)
    }
    try {
      type('sign in')
      const names = found()
      press('ArrowDown')
      expect(seen).toHaveLength(1)
      expect(seen[0]).toContain(names[1])
      press('ArrowUp')
      press('ArrowUp')
      expect(seen).toHaveLength(3)
      expect(seen[2]).toContain(names.at(-1))
      // The pointer chooses a row that is already in view.
      act(() => {
        page
          .querySelectorAll('.yl-set__found [role="option"]')[0]!
          .dispatchEvent(new MouseEvent('pointermove', { bubbles: true }))
      })
      expect(page.querySelector('.yl-set__found [aria-selected="true"]')?.textContent).toBe(
        names[0],
      )
      expect(seen).toHaveLength(3)
    } finally {
      Element.prototype.scrollIntoView = real
    }
  })

  it('clears on Escape first and only then lets Escape do its old work', () => {
    type('theme')
    press('Escape')
    expect(field().value).toBe('')
    expect(closed).toBe(0)
    expect(page.querySelector('.yl-set__found:not([inert])')).toBeNull()
    act(() => {
      field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.activeElement).not.toBe(field())
  })

  /** What wears the found ring a moment after Enter on what the words find. */
  const broughtUp = async (words: string) => {
    vi.useFakeTimers()
    try {
      type(words)
      press('Enter')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1200)
      })
      return page.querySelector<HTMLElement>('[data-found]')
    } finally {
      vi.useRealTimers()
    }
  }

  it('brings the setting up with the found ring', async () => {
    const marked = await broughtUp('behind chats')
    expect(marked?.classList.contains('yl-set')).toBe(false)
    expect(marked?.closest('.yl-set__card')?.textContent).toContain('Behind chats')
  })

  it('brings up what hides a setting while that is not on its page', async () => {
    const marked = await broughtUp('fine tuning')
    expect(marked?.classList.contains('yl-set')).toBe(false)
    expect(marked?.textContent).toBe('New chat page')
  })
})
