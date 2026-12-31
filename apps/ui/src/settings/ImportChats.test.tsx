// @vitest-environment happy-dom
import type { ImportsState } from '@yolren/contracts'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  imports: undefined as unknown,
  started: [] as string[][],
  scans: 0,
  workspace: 0,
  stops: 0,
  listeners: new Set<() => void>(),
}))

/** Tells the subscribed picker, as the real store does: its JSX is memoized by the compiler. */
const setImports = (next: ImportsState) => {
  fake.imports = next
  for (const listener of fake.listeners) listener()
}

vi.mock('../features/imports/imports', async (real) => {
  const actual = await real<typeof import('../features/imports/imports')>()
  return {
    ...actual,
    useImports: () =>
      useSyncExternalStore(
        (listener) => {
          fake.listeners.add(listener)
          return () => void fake.listeners.delete(listener)
        },
        () => fake.imports,
      ),
    importT3Workspace: () => {
      fake.workspace++
    },
    startImport: (chats: string[]) => fake.started.push(chats),
    scanImports: () => (fake.scans += 1),
    stopImport: () => (fake.stops += 1),
  }
})

// The spinner paints in a worker, which the test page has none of.
vi.mock('../running', () => ({ drawRunning: () => () => {} }))

const { ImportChats } = await import('./ImportChats')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.now()

const chat = (id: string, source: string, folder: string, extra: object = {}) => ({
  id: `${source}:${id}`,
  source,
  title: `Chat ${id}`,
  folder,
  agent: source,
  updatedAt: NOW - DAY,
  continuation: 'session' as const,
  imported: false,
  ...extra,
})
const folder = (path: string, extra: object = {}) => ({
  path,
  name: path.split('/').at(-1)!,
  label: `~${path}`,
  isProject: false,
  missing: false,
  ...extra,
})

const SCANNED: ImportsState = {
  known: true,
  scanning: false,
  sources: [
    { id: 'claude-code', name: 'Claude Code', agent: 'claude-code', state: 'ready' },
    { id: 'codex', name: 'Codex', agent: 'codex', state: 'ready' },
    { id: 't3-code', name: 'T3 Code', state: 'ready' },
  ],
  chats: [
    chat('a', 'claude-code', '/w/site', { updatedAt: NOW - 2 * DAY }),
    chat('b', 'claude-code', '/w/site', { updatedAt: NOW - 400 * DAY, title: 'Old login fix' }),
    chat('c', 'claude-code', '/w/api', { updatedAt: NOW - 3 * DAY }),
    chat('d', 'codex', '/w/api', { updatedAt: NOW - 5 * DAY }),
    // Another app's copy of a Claude Code chat: listed under Claude Code.
    chat('t', 't3-code', '/w/api', { continuation: 'copy', agent: 'claude-code' }),
    chat('x', 'codex', '/w/site', { imported: true }),
    chat('y', 'codex', '/w/site', { archived: true }),
  ],
  folders: [folder('/w/site', { isProject: true }), folder('/w/api')],
}

let root: Root
let el: HTMLElement
const draw = async () => {
  await act(async () => root.render(<ImportChats />))
}
const button = (label: string) =>
  [...el.querySelectorAll('button')].find(
    (one) => one.textContent?.startsWith(label) && !one.closest('[inert]'),
  )!
const text = () => el.textContent ?? ''
/** The agents' switches: name, on, count. */
const agents = () =>
  [...el.querySelectorAll('.yl-ip__agent')].map((one) => [
    one.querySelector('.yl-ip__name')!.textContent,
    one.getAttribute('aria-checked'),
    one.querySelector('.yl-ip__count')!.textContent,
  ])
const agent = (name: string) =>
  [...el.querySelectorAll<HTMLElement>('.yl-ip__agent')].find(
    (one) => one.querySelector('.yl-ip__name')!.textContent === name,
  )!
const rows = () =>
  [...el.querySelectorAll('.yl-ip__row')].map((row) => [
    row.className.replace(/.*yl-ip__row--/, ''),
    row.querySelector('.yl-ip__name')!.textContent,
    row.querySelector('[role="checkbox"]')!.getAttribute('aria-checked'),
  ])
const row = (name: string) =>
  [...el.querySelectorAll<HTMLElement>('.yl-ip__row')].find(
    (one) => one.querySelector('.yl-ip__name')!.textContent === name,
  )!
/** The span the trigger shows, and choosing one from the designer's menu it opens. */
const when = () => el.querySelector('.yl-ip__when .yl-swap__sr')?.textContent ?? ''
const spanOptions = () =>
  [...document.querySelectorAll('[role="option"]')].map((one) => one.textContent?.trim() ?? '')
const openSpans = async () => {
  await act(async () => el.querySelector<HTMLElement>('.yl-ip__when')!.click())
}
const chooseSpan = async (label: string) => {
  await openSpans()
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (one) => one.textContent?.trim() === label,
  )!
  await act(async () => option.click())
}
const search = async (words: string) => {
  const field = el.querySelector<HTMLInputElement>('.yl-ip__query')!
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(field, words)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const click = async (target: Element) => {
  await act(async () => (target as HTMLElement).click())
}
const openList = () => click(button('Pick single chats'))
/** The main action's words, which carry the count the choice gives. */
const bringWords = () => el.querySelector('.yl-ip__foot [data-ink]')?.textContent ?? ''

beforeEach(() => {
  Object.assign(fake, { imports: SCANNED, started: [], scans: 0, workspace: 0 })
  fake.listeners.clear()
  el = document.createElement('div')
  // The designer's menus open inside the app's root.
  el.className = 'nd'
  document.body.append(el)
  root = createRoot(el)
})

afterEach(() => {
  act(() => root.unmount())
  el.remove()
})

describe('Settings › Import chats', () => {
  it('offers the whole workspace separately even when no individual chats are left', async () => {
    const workspace = { projects: 2, chats: 1, pinned: 1, archived: 1, unavailable: 0 }
    const scanned: ImportsState = {
      ...SCANNED,
      sources: [{ id: 't3-code', name: 'T3 Code', state: 'ready', workspace }],
      chats: [],
    }
    fake.imports = scanned
    await draw()
    expect(text()).toContain('2 projects · 1 chat · 1 pinned · 1 archived')
    await click(button('Import all'))
    expect(fake.workspace).toBe(1)
    expect(fake.started).toEqual([])
    expect(button('Stop')).toBeDefined()
    await act(() =>
      setImports({
        ...scanned,
        job: {
          state: 'finished',
          done: 1,
          total: 1,
          imported: 0,
          matched: 1,
          failed: 0,
          workspace: 't3-code',
          projects: ['/empty'],
        },
      }),
    )
    expect(text()).toContain('1 new project · 0 new chats · 1 already here')
    expect(button('Import more')).toBeDefined()
  })
  it("keeps the other agents' chats to choose once T3 Code's projects are in", async () => {
    const workspace = { projects: 2, chats: 1, pinned: 0, archived: 0, unavailable: 0 }
    const scanned: ImportsState = {
      ...SCANNED,
      sources: SCANNED.sources.map((one) => (one.id === 't3-code' ? { ...one, workspace } : one)),
    }
    fake.imports = scanned
    await draw()
    await click(button('Import all'))
    expect(agents()).toEqual([])
    const job = {
      state: 'finished' as const,
      done: 1,
      total: 1,
      imported: 1,
      matched: 0,
      failed: 0,
      workspace: 't3-code' as const,
      projects: ['/w/api'],
    }
    const chats = scanned.chats.map((one) =>
      one.source === 't3-code' ? { ...one, imported: true } : one,
    )
    await act(() => setImports({ ...scanned, chats, job }))
    expect(text()).toContain('T3 Code · 1 new project · 1 new chat')
    expect(text()).not.toContain('already here')
    expect(button('Import all')).toBeUndefined()
    expect(agents().map((one) => one[0])).toEqual(['Claude Code', 'Codex'])
    await click(agent('Codex'))
    await click(button('Import 1 chat'))
    expect(fake.started.at(-1)).toEqual(['codex:d'])
    expect(text()).not.toContain('new project')
    // Stopped half way, the way on is its own rest.
    await act(() =>
      setImports({ ...scanned, chats, job: { ...job, state: 'finished', stopped: true } }),
    )
    expect(button('Import the rest')).toBeDefined()
  })
  it('opens with nothing on: one switch per agent with its count, and no long list', async () => {
    await draw()
    expect(agents()).toEqual([
      ['Claude Code', 'false', '3 chats'],
      ['Codex', 'false', '1 chat'],
    ])
    expect(el.querySelector('.yl-ip__list')).toBeNull()
    expect(bringWords()).toBe('Import')
    expect(button('Import').hasAttribute('disabled')).toBe(true)
    await click(agent('Claude Code'))
    expect(bringWords()).toBe('Import 3 chats')
    await click(agent('Codex'))
    expect(bringWords()).toBe('Import 4 chats')
    await click(button('Import 4 chats'))
    expect([...fake.started[0]!].sort()).toEqual([
      'claude-code:a',
      'claude-code:c',
      'codex:d',
      't3-code:t',
    ])
  })

  it('offers agents, never other apps', async () => {
    await draw()
    expect(agents().map((one) => one[0])).not.toContain('T3 Code')
  })

  it('starts with the preferred agents on (the first start: the ones just signed in), and starts nothing', async () => {
    const { ImportPicker } = await import('../features/imports/ImportPicker')
    await act(async () => root.render(<ImportPicker prefer={['codex']} />))
    expect(agents()[0]?.[1]).toBe('false')
    expect(agents()[1]).toEqual(['Codex', 'true', '1 chat'])
    expect(bringWords()).not.toBe('Import')
  })

  it('reserves one row for the workspace in both first-start lists', async () => {
    const { ImportPicker } = await import('../features/imports/ImportPicker')
    const workspace = { projects: 2, chats: 1, pinned: 0, archived: 0, unavailable: 0 }
    const sources = SCANNED.sources.map((source) =>
      source.id === 't3-code' ? { ...source, workspace } : source,
    )
    fake.imports = { ...SCANNED, sources }
    await act(async () => root.render(<ImportPicker />))
    expect(el.querySelector<HTMLElement>('.yl-ip__rows-box')!.style.maxHeight).toBe('')
    // Two agents fit until the workspace takes the second row.
    await act(async () => root.render(<ImportPicker surface="bare" listHeight={64} />))
    const switches = el.querySelector<HTMLElement>('.yl-ip__rows-box')!
    expect(switches.style.maxHeight).toBe('32px')
    expect(switches.hasAttribute('data-scroll')).toBe(true)
    await openList()
    const chats = el.querySelector<HTMLElement>('.yl-ip__list')!
    expect(chats.style.height).toBe('32px')
    expect(button('Import all')).toBeDefined()
    await act(async () => setImports(SCANNED))
    expect(switches.style.maxHeight).toBe('64px')
    expect(switches.hasAttribute('data-scroll')).toBe(false)
    expect(chats.style.height).toBe('64px')
  })

  it('switches an agent off again', async () => {
    await draw()
    await click(agent('Codex'))
    expect(agents()[1]).toEqual(['Codex', 'true', '1 chat'])
    await click(agent('Codex'))
    expect(agents()[1]).toEqual(['Codex', 'false', '1 chat'])
    expect(bringWords()).toBe('Import')
  })

  it('takes the time window as part of the choice', async () => {
    await draw()
    await click(agent('Claude Code'))
    expect(bringWords()).toBe('Import 3 chats')
    // An agent's switch stands for all its chats; the window says from when.
    await chooseSpan('All time')
    expect(agents()[0]).toEqual(['Claude Code', 'true', '4 chats'])
    expect(bringWords()).toBe('Import 4 chats')
    await chooseSpan('Last 7 days')
    expect(bringWords()).toBe('Import 3 chats')
  })

  it('opens on the narrowest window with chats, and never on an empty one', async () => {
    // Every chat is older than a year: the narrower windows have nothing in them.
    fake.imports = {
      ...SCANNED,
      chats: SCANNED.chats.map((one) => ({ ...one, updatedAt: NOW - 400 * DAY })),
    }
    await draw()
    expect(when()).toBe('All time')
    await openSpans()
    expect(spanOptions()).toEqual(['All time'])
    expect(text()).not.toContain('No chats in this time.')
    expect(agents().length).toBeGreaterThan(0)
  })

  it('opens on the last 7 days when that window has chats', async () => {
    await draw()
    expect(when()).toBe('Last 7 days')
    await openList()
    expect(rows().map((one) => one[1])).not.toContain('Old login fix')
  })

  it('says an agent has none in the time chosen, and keeps its switch off', async () => {
    fake.imports = {
      ...SCANNED,
      chats: SCANNED.chats.map((one) =>
        one.source === 'codex' ? { ...one, updatedAt: NOW - 400 * DAY } : one,
      ),
    }
    await draw()
    // It opens on a window in which every agent has chats; a narrower one leaves Codex with none.
    expect(when()).toBe('All time')
    await chooseSpan('Last 7 days')
    expect(agents()[1]).toEqual(['Codex', 'false', 'None in this time'])
    expect(agent('Codex').hasAttribute('disabled')).toBe(true)
  })

  it('keeps folders and chats in a list only for whoever opens it, with short human names', async () => {
    fake.imports = {
      ...SCANNED,
      chats: [
        ...SCANNED.chats,
        chat(
          's',
          'claude-code',
          '/u/AppData/Roaming/Claude/scratch-workspaces/12/scratch-2026-10-12-f927b5',
          {
            title: 'Fix the login page',
            updatedAt: NOW - 1.5 * DAY,
          },
        ),
      ],
    }
    await draw()
    await openList()
    expect(rows()).toEqual([
      ['project', 'api', 'false'],
      ['project', 'Fix the login page', 'false'],
      ['project', 'site', 'false'],
      ['project', 'api', 'false'],
    ])
    expect(row('Fix the login page').textContent).toContain('No folder')
    expect(row('Fix the login page').textContent).not.toContain('scratch-2026')
    await click(button('Pick single chats'))
    // Its room closes: what is in it is out of reach.
    expect(el.querySelector('.yl-ip__list')!.closest('[inert]')).not.toBeNull()
  })

  it('widens the window when a search matches only older chats, and forgets it when closed', async () => {
    await draw()
    await openList()
    await search('login')
    expect(when()).toBe('All time')
    expect(rows()).toEqual([
      ['project', 'site', 'false'],
      ['chat', 'Old login fix', 'false'],
    ])
    await click(button('Pick single chats'))
    expect(when()).toBe('Last 7 days')
  })

  it('keeps how many and from when apart, dated as everywhere in the app', async () => {
    fake.imports = {
      ...SCANNED,
      chats: [chat('old', 'claude-code', '/w/site', { updatedAt: new Date(2024, 2, 5).getTime() })],
    }
    await draw()
    await openList()
    const line = row('site')
    expect(line.querySelector('.yl-ip__tally')?.textContent).toBe('1 chat')
    expect(line.querySelector('.yl-ip__day')?.textContent).toBe('Mar 5 2024')
  })

  // T3 Code's one chat stands under Claude Code: it is not one of them.
  it('names the agents that have nothing to import', async () => {
    fake.imports = {
      ...SCANNED,
      sources: [
        ...SCANNED.sources,
        { id: 'grok', name: 'Grok', state: 'ready' },
        { id: 'cursor', name: 'Cursor', state: 'ready' },
      ],
    }
    await draw()
    // In the one line at the end, beside the button: not a line of its own over it.
    expect(el.querySelector('.yl-ip__about')?.textContent).toMatch(
      /\. Nothing to import from Grok or Cursor\.$/,
    )
    expect(el.querySelector('.yl-ip__nothing')).toBeNull()
  })

  it('leaves out a folder or one chat', async () => {
    await draw()
    await click(agent('Claude Code'))
    await click(agent('Codex'))
    await openList()
    // Claude Code's api, Claude Code's site, Codex's api.
    await click(el.querySelectorAll('.yl-ip__row')[2]!.querySelector('[role="checkbox"]')!)
    expect(bringWords()).toBe('Import 3 chats')
    expect(agents()[1]![1]).toBe('false')
    await click(el.querySelectorAll('.yl-ip__row')[0]!.querySelector('.yl-ip__fold')!)
    await click(row('Chat c').querySelector('[role="checkbox"]')!)
    expect(rows()[0]).toEqual(['project', 'api', 'mixed'])
    expect(agents()[0]).toEqual(['Claude Code', 'true', '2 of 3 chats'])
    await click(button('Import 2 chats'))
    expect([...fake.started[0]!].sort()).toEqual(['claude-code:a', 't3-code:t'])
  })

  it('brings in only what the search shows, and nothing when nothing matches', async () => {
    const { ImportPicker } = await import('../features/imports/ImportPicker')
    await act(async () => root.render(<ImportPicker preset="all" />))
    // Everything is ticked; the list opens on the last 7 days, which shows four of them.
    expect(bringWords()).toBe('Import 4 chats')
    await openList()
    await search('login')
    expect(rows()).toEqual([
      ['project', 'site', 'true'],
      ['chat', 'Old login fix', 'true'],
    ])
    expect(bringWords()).toBe('Import 1 chat')
    await search('zzqq')
    expect(text()).toContain('Nothing matches the search.')
    expect(bringWords()).toBe('Import')
    expect(button('Import').hasAttribute('disabled')).toBe(true)
    await search('login')
    await click(button('Import 1 chat'))
    expect(fake.started).toEqual([['claude-code:b']])
  })

  it('names a source it could not read yet, and ticks its chats once they come', async () => {
    const { ImportPicker } = await import('../features/imports/ImportPicker')
    const failed = SCANNED.sources.map((source) =>
      source.id === 'codex' ? { ...source, state: 'failed' as const } : source,
    )
    setImports({
      ...SCANNED,
      sources: failed,
      chats: SCANNED.chats.filter((one) => one.source !== 'codex'),
    })
    await act(async () => root.render(<ImportPicker preset="recent" />))
    expect(text()).toContain('Couldn’t read Codex’s chats yet. Trying again.')
    expect(bringWords()).toBe('Import 3 chats')
    await act(async () => setImports(SCANNED))
    expect(el.querySelector('.yl-ip__unread')!.closest('[inert]')).not.toBeNull()
    expect(bringWords()).toBe('Import 4 chats')
  })

  it('says in one line what carries over', async () => {
    await draw()
    expect(text()).toContain('Claude Code and Codex chats pick up where they left off.')
    expect(text()).toContain('T3 Code chats come in as a copy.')
    expect(text()).toContain('1 archived chat is left out.')
  })

  it('shows progress while it runs, then what came in, and can bring in more', async () => {
    fake.imports = {
      ...SCANNED,
      job: { state: 'running', done: 1, total: 4, imported: 1, failed: 0, projects: [] },
    }
    await draw()
    // The card steps at a calm pace: the first count comes on the next turn.
    await act(() => new Promise((done) => setTimeout(done, 20)))
    expect(el.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow')).toBe('1')
    expect(el.querySelector('.yl-ip__rows-box')!.hasAttribute('inert')).toBe(true)
    await act(async () =>
      setImports({
        ...SCANNED,
        chats: [],
        job: {
          state: 'finished',
          done: 4,
          total: 4,
          imported: 3,
          failed: 1,
          projects: ['/w/api'],
          failedChats: [{ id: 'codex:d', title: 'Chat d' }],
        },
      }),
    )
    expect(text()).toContain('3 chats are in your chat list')
    expect(text()).toContain('1 chat could not be read: Chat d.')
    const scans = fake.scans
    await click(button('Import more'))
    expect(fake.scans).toBe(scans + 1)
    expect(text()).toContain('No chats left to bring in.')
  })

  it('stops a running import and brings in the rest when asked', async () => {
    await draw()
    await click(agent('Claude Code'))
    await click(agent('Codex'))
    await click(button('Import 4 chats'))
    await act(async () =>
      setImports({
        ...SCANNED,
        job: { state: 'running', done: 1, total: 4, imported: 1, failed: 0, projects: [] },
      }),
    )
    await click(button('Stop'))
    expect(fake.stops).toBe(1)
    const left = SCANNED.chats.map((one) =>
      one.id === 'claude-code:a' ? { ...one, imported: true } : one,
    )
    await act(async () =>
      setImports({
        ...SCANNED,
        chats: left,
        job: {
          state: 'finished',
          done: 1,
          total: 4,
          imported: 1,
          failed: 0,
          projects: [],
          stopped: true,
        },
      }),
    )
    expect(text()).toContain('Stopped. 1 chat is in your chat list')
    // One way on after a stop.
    expect(button('Import more')).toBeUndefined()
    await click(button('Import the rest'))
    expect([...fake.started.at(-1)!].sort()).toEqual(['claude-code:c', 'codex:d', 't3-code:t'])
  })

  // The card stayed on "Importing" with a Stop that did nothing until the page was left.
  it('goes back to choosing when the server refuses, with the reason under the card', async () => {
    await draw()
    await click(agent('Codex'))
    await click(button('Import 1 chat'))
    expect(button('Stop')).toBeTruthy()
    await act(async () => setImports({ ...SCANNED }))
    expect(button('Stop')).toBeTruthy()
    await act(async () =>
      setImports({ ...SCANNED, failed: 'None of the chosen chats can be imported.' }),
    )
    expect(text()).toContain('None of the chosen chats can be imported.')
    expect(button('Stop')).toBeUndefined()
    // The choice still stands, to send again.
    expect(bringWords()).toBe('Import 1 chat')
    await click(button('Import 1 chat'))
    expect(fake.started).toHaveLength(2)
    expect(button('Stop')).toBeTruthy()
  })

  it('ends on what came in when the import was cut off, also one started before the list', async () => {
    const job = { done: 2, total: 5, imported: 2, failed: 0, projects: [] }
    fake.imports = { ...SCANNED, job: { ...job, state: 'running' } }
    await draw()
    expect(button('Stop')).toBeTruthy()
    await act(async () =>
      setImports({
        ...SCANNED,
        scanning: true,
        job: { ...job, state: 'finished', stopped: true },
        failed: 'The import was interrupted.',
      }),
    )
    expect(text()).toContain('Stopped. 2 chats are in your chat list')
    expect(text()).toContain('The import was interrupted.')
    // Not while the list is still being read: what is left isn't known yet.
    expect(button('Import the rest').hasAttribute('disabled')).toBe(true)
    await act(async () =>
      setImports({ ...SCANNED, job: { ...job, state: 'finished', stopped: true } }),
    )
    // Which chats that run had isn't known here: they are chosen again.
    await click(button('Import the rest'))
    expect(fake.started).toEqual([])
    expect(agents()).toHaveLength(2)
    expect(bringWords()).toBe('Import')
  })

  it('says none were found, not none are left, when nothing was ever brought in', async () => {
    fake.imports = { ...SCANNED, chats: [] }
    await draw()
    expect(text()).toContain('No chats found on this computer.')
    expect(text()).not.toContain('left to bring in')
  })

  it('says why the search failed instead of turning on, and Try again asks anew', async () => {
    fake.imports = {
      known: false,
      scanning: false,
      sources: [],
      chats: [],
      folders: [],
      failed: 'The server is busy.',
    }
    await draw()
    expect(text()).toContain('The server is busy.')
    expect(text()).not.toContain('Looking for chats')
    expect(text()).not.toContain('No chats found')
    const scans = fake.scans
    await click(button('Try again'))
    expect(fake.scans).toBe(scans + 1)
    // The preset waits for a list that was read.
    await act(async () => setImports(SCANNED))
    expect(agents()).toHaveLength(2)
  })

  it('only says it looks while it looks again, not that the last search failed', async () => {
    fake.imports = {
      known: false,
      scanning: true,
      sources: [],
      chats: [],
      folders: [],
      failed: 'The server is busy.',
    }
    await draw()
    expect(text()).toContain('Looking for chats')
    expect(text()).not.toContain('The server is busy.')
    // With chats on the page the failure still shows: it says why the list may not be whole.
    await act(async () => setImports({ ...SCANNED, scanning: true, failed: 'The server is busy.' }))
    expect(text()).toContain('The server is busy.')
  })

  it('says so too when an earlier answer had only named the sources, never that there are none', async () => {
    fake.imports = {
      known: true,
      scanning: false,
      sources: [{ id: 'codex', name: 'Codex', agent: 'codex', state: 'scanning' }],
      chats: [],
      folders: [],
      failed: 'The server is busy.',
    }
    await draw()
    expect(text()).toContain('The server is busy.')
    expect(text()).not.toContain('No chats found')
    const scans = fake.scans
    await click(button('Try again'))
    expect(fake.scans).toBe(scans + 1)
  })

  it('says none are left once everything found was brought in', async () => {
    fake.imports = { ...SCANNED, chats: SCANNED.chats.map((one) => ({ ...one, imported: true })) }
    await draw()
    expect(text()).toContain('No chats left to bring in.')
  })

  it('never shows a part count as final while it is still looking', async () => {
    fake.imports = {
      ...SCANNED,
      scanning: true,
      sources: [
        { id: 'codex', name: 'Codex', agent: 'codex', state: 'failed' },
        { id: 'claude-code', name: 'Claude Code', agent: 'claude-code', state: 'scanning' },
      ],
    }
    await draw()
    expect(text()).toContain('Looking for more')
    expect(text()).not.toContain('chats from')
    expect(button('Import').hasAttribute('disabled')).toBe(true)
    expect(text()).toContain('Couldn’t read Codex’s chats yet. Trying again.')
  })

  it('brings chats in agent by agent and checks each row the moment its chats are in', async () => {
    await draw()
    await click(agent('Claude Code'))
    await click(agent('Codex'))
    await click(button('Import 4 chats'))
    // Sent in the rows' order (T3 Code's chat sits under Claude Code), so the done count says which row runs.
    expect(fake.started[0]!.at(-1)).toBe('codex:d')
    // Within a row the newest first.
    const dates = new Map(SCANNED.chats.map((one) => [one.id, one.updatedAt]))
    const row = fake.started[0]!.slice(0, 3).map((id) => dates.get(id)!)
    expect(row).toEqual([...row].sort((a, b) => b - a))
    expect([...fake.started[0]!.slice(0, 3)].sort()).toEqual([
      'claude-code:a',
      'claude-code:c',
      't3-code:t',
    ])
    const runs = () =>
      [...el.querySelectorAll<HTMLElement>('.yl-ip__agent')].map((one) => one.dataset['run'])
    await act(async () =>
      setImports({
        ...SCANNED,
        job: { state: 'running', done: 0, total: 4, imported: 0, failed: 0, projects: [] },
      }),
    )
    expect(runs()).toEqual(['active', 'queued'])
    await act(async () =>
      setImports({
        ...SCANNED,
        job: { state: 'running', done: 3, total: 4, imported: 3, failed: 0, projects: [] },
      }),
    )
    // Counts step at most every 600 ms.
    await act(() => new Promise((done) => setTimeout(done, 650)))
    expect(runs()).toEqual(['in', 'active'])
    await act(async () =>
      setImports({
        ...SCANNED,
        chats: SCANNED.chats.map((one) => ({ ...one, imported: true })),
        job: { state: 'finished', done: 4, total: 4, imported: 4, failed: 0, projects: [] },
      }),
    )
    expect(runs()).toEqual(['in', 'in'])
    // Said once: the rows carry checks, the tray the total.
    expect(text().split('in your chat list').length - 1).toBe(1)
  })

  it('writes counts with thousands separators', async () => {
    const many = Array.from({ length: 1500 }, (_, i) =>
      chat(`m${i}`, 'claude-code', `/w/p${i % 40}`, { updatedAt: NOW - DAY }),
    )
    fake.imports = { ...SCANNED, chats: many, folders: [] }
    await draw()
    expect(agents()[0]).toEqual(['Claude Code', 'false', '1,500 chats'])
    await click(agent('Claude Code'))
    expect(button('Import 1,500 chats')).toBeDefined()
  })
})
