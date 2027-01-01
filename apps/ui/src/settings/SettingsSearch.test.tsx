// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const listeners = vi.hoisted(() => new Set<(message: unknown) => void>())
vi.mock('../host', () => ({
  host: {
    available: true,
    engine: true,
    demo: false,
    send: () => {},
    on: (listen: (message: unknown) => void) => {
      listeners.add(listen)
      return () => listeners.delete(listen)
    },
  },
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
/** What the words find takes the place of the list of pages. */
const searching = () => page.querySelector('.f-set__pages') === null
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
  [...page.querySelectorAll('.f-set__found .f-set__hit-name')].map((o) => o.textContent)
const shown = () => page.querySelector('[role="tabpanel"]')?.getAttribute('aria-label')
const frame = () =>
  act(async () => new Promise((done) => requestAnimationFrame(() => done(undefined))))
const pages = SETTINGS_SECTION_IDS.map((id) => ({ id, label: id }))

describe('Settings search index', () => {
  it('has entries for every Settings page, and for nothing that is not one', () => {
    expect(Object.keys(SEARCH_INDEX).sort()).toEqual([...SETTINGS_SECTION_IDS].sort())
    for (const id of SETTINGS_SECTION_IDS) expect(SEARCH_INDEX[id].length, id).toBeGreaterThan(0)
  })

  it('finds a page by its name, even with no entry of its own', () => {
    expect(searchSettings('schedules', pages).map((hit) => hit.section)).toContain('schedules')
  })

  it('omits the update check in a test build', ({ onTestFinished }) => {
    const checks = () => searchSettings('Check for updates', pages)
    expect(checks()).toHaveLength(1)
    vi.stubGlobal('harness', { testBuild: true })
    onTestFinished(() => void vi.unstubAllGlobals())
    expect(checks()).toEqual([])
  })

  it('finds a setting by the words a person would type', () => {
    const where = (query: string) =>
      searchSettings(query, pages).map((hit) => `${hit.section}:${hit.label}`)
    expect(where('dark')).toContain('appearance:Theme')
    // The two looks are pictures to press; the theme menu cannot do that.
    expect(where('dark mode')).toEqual(['appearance:Light or dark'])
    expect(where('high contrast')).toContain('appearance:Theme')
    expect(where('clock')).toContain('appearance:Headline')
    expect(where('wallpaper')).toEqual(['appearance:Picture behind the app'])
    expect(where('clouds')).toEqual(['appearance:Picture behind the app'])
    expect(where('transparent')).toEqual(['appearance:Glass'])
    expect(where('monospace')).toEqual(['appearance:Code font'])
    expect(where('mcp')).toContain('connections:Connections')
    expect(where('sign in')[0]).toMatch(/^(accounts:Sign in|github:GitHub)/)
    // Who is signed in is on a page of its own, whatever a person calls it.
    for (const said of ['add account', 'sign out', 'rename account', 'api key', 'limits', 'email'])
      expect(where(said).join(' '), said).toMatch(/accounts:/)
    expect(where('update')).toContain('agents:Update all')
    // By the name of one that is not there yet, or of how it is spoken to.
    for (const said of ['acp', 'devin', 'gemini'])
      expect(where(said), said).toEqual(['agents:Add agents'])
    expect(where('select several')).toEqual(['shortcuts:Sidebar'])
    expect(where('tasks')).toContain('shortcuts:Right panel')
    // What is called that comes before what has only to do with it.
    expect(where('log')[0]).toBe('about:Keep an error log')
    // The newer settings too (t-first, 19 Dec: "reply" found nothing).
    expect(where('reply')).toContain('agents:Say what they’ll do first')
    // As the panel's tab is called, and as some write it.
    for (const said of ['subagents', 'sub-agents'])
      expect(where(said)).toContain('agents:Hand work to your other agents')
    // The first start's steps, shown again from Settings (t-first, 19 Dec).
    expect(where('replay onboarding')).toContain('general:Replay onboarding')
    expect(where('first start')).toContain('general:Replay onboarding')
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
  it('updates About and an open search when the feedback inbox changes', () => {
    const inbox = (enabled: boolean) =>
      act(() => {
        for (const listen of listeners)
          listen({ type: 'feedback.status', status: { known: true, enabled } })
      })
    expect(page.textContent).not.toContain('Send feedback')
    inbox(true)
    expect(page.textContent).toContain('Send feedback')
    type('report bug')
    expect(found()).toEqual(['Send feedback'])
    inbox(false)
    expect(found()).toEqual([])
    press('Enter')
    expect(picked).toEqual([])
    inbox(true)
    expect(found()).toEqual(['Send feedback'])
    press('Enter')
    expect(picked).toEqual(['about'])
    inbox(false)
    expect(page.textContent).not.toContain('Send feedback')
  })

  it('lists matches grouped by page and never moves the page by typing', () => {
    type('theme')
    expect(found()).toContain('Theme')
    expect(page.querySelector('.f-set__hit-where')?.textContent).toBe('Appearance')
    expect(shown()).toBe('About')
    expect(picked).toEqual([])
  })

  it('says so in one line when nothing matches', () => {
    type('xyzzy')
    expect(page.querySelector('.f-set__none')?.textContent).toBe('Nothing called “xyzzy”')
  })

  it('opens the page on Enter and again on a press, and clears the field', () => {
    type('send a test')
    press('Enter')
    expect(shown()).toBe('General')
    expect(picked).toEqual(['general'])
    expect(field().value).toBe('')
    expect(searching()).toBe(false)
    type('headline')
    act(() => page.querySelector<HTMLElement>('.f-set__found [role="option"]')!.click())
    expect(shown()).toBe('Appearance')
  })

  it('starts by itself with the first letter typed, and with the find key', () => {
    const key = (init: KeyboardEventInit) =>
      act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { ...init, cancelable: true }))
      })
    key({ key: 't' })
    expect(document.activeElement).toBe(field())
    press('Escape')
    expect(document.activeElement).not.toBe(field())
    const mac = /Mac/.test(navigator.platform)
    key({ key: 'f', metaKey: mac, ctrlKey: !mac })
    expect(document.activeElement).toBe(field())
  })

  it('moves with the arrow keys', () => {
    type('sign in')
    expect(found().length).toBeGreaterThan(1)
    press('ArrowDown')
    press('Enter')
    expect(picked.length).toBe(1)
  })

  // 24 matches in a list with room for about ten: the arrow keys went on out of sight.
  it('keeps the row the arrow keys reach in view, and only then scrolls', async () => {
    const seen: (string | null)[] = []
    const real = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this.textContent)
    }
    try {
      type('sign in')
      const names = found()
      press('ArrowDown')
      await frame()
      expect(seen).toHaveLength(1)
      expect(seen[0]).toContain(names[1])
      press('ArrowUp')
      await frame()
      press('ArrowUp')
      await frame()
      expect(seen).toHaveLength(3)
      expect(seen[2]).toContain(names.at(-1))
      // The pointer chooses a row that is already in view.
      act(() => {
        page
          .querySelectorAll('.f-set__found [role="option"]')[0]!
          .dispatchEvent(new MouseEvent('pointermove', { bubbles: true }))
      })
      expect(
        page.querySelector('.f-set__found [aria-selected="true"] .f-set__hit-name')?.textContent,
      ).toBe(names[0])
      expect(seen).toHaveLength(3)
    } finally {
      Element.prototype.scrollIntoView = real
    }
  })

  it('brings the pages back on Escape, and closes Settings with the next one', () => {
    type('theme')
    press('Escape')
    expect(field().value).toBe('')
    expect(searching()).toBe(false)
    expect(closed).toBe(0)
    // Only a still picture of the list is left, on its way out.
    expect(page.querySelector('.yl-set__content')?.getAttribute('data-section')).toBe('about')
    act(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    })
    expect(closed).toBe(1)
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
    const marked = await broughtUp('text size')
    expect(marked?.classList.contains('yl-set')).toBe(false)
    expect(marked?.closest('.yl-set__sheet')?.textContent).toContain('Text size in chats')
  })

  it('brings up the choice of a theme, whose row is called Dark theme or Light theme', async () => {
    const marked = await broughtUp('high contrast')
    expect(marked?.getAttribute('aria-label')).toMatch(/^Theme: /)
  })

  it('brings up what hides a setting while that is not on its page', async () => {
    // With no headline there is nothing to edit: the choice of one comes up.
    const { setFace } = await import('../features/home/face')
    act(() => setFace({ face: 'none' }))
    const marked = await broughtUp('edit the headline')
    expect(marked?.classList.contains('yl-set')).toBe(false)
    expect(marked?.closest('.yl-set__option')?.textContent).toContain('Headline')
    act(() => setFace({ face: 'clock' }))
  })
})
