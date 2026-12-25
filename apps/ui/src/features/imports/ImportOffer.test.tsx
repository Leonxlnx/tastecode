// @vitest-environment happy-dom
import type { ImportsState } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  chatsKnown: true,
  chats: [] as unknown[],
  asked: [] as string[],
  watched: 0,
  imports: undefined as unknown,
}))

vi.mock('../../agents', () => {
  const agents = {
    known: true,
    complete: true,
    agents: [{ id: 'codex', accounts: [{ signedIn: true }] }],
  }
  return { useAgents: () => agents, connected: () => true, settled: () => true }
})
vi.mock('../agentset/store', () => ({ canSetUp: () => true }))
vi.mock('../../chat/store', () => ({
  useChats: () => fake.chats,
  useChatsKnown: () => fake.chatsKnown,
}))
vi.mock('../../host', () => ({ host: { engine: true, send: () => {}, on: () => () => {} } }))
vi.mock('../../settingsAsk', () => ({ askSettings: (section: string) => fake.asked.push(section) }))
vi.mock('./imports', async (real) => {
  const actual = await real<typeof import('./imports')>()
  return {
    ...actual,
    useImports: () => {
      fake.watched += 1
      return fake.imports
    },
  }
})

const { ImportOffer, OFFER_KEY } = await import('./ImportOffer')
const { offerOf, countsOf, foundNone } = await import('./imports')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const chat = (id: string, source: string, folder: string, extra: object = {}) => ({
  id: `${source}:${id}`,
  source,
  title: id,
  folder,
  agent: source,
  updatedAt: 1,
  continuation: 'session' as const,
  imported: false,
  ...extra,
})
const folder = (path: string) => ({
  path,
  name: path,
  label: path,
  isProject: false,
  missing: false,
})

const SCANNED: ImportsState = {
  known: true,
  scanning: false,
  sources: [
    { id: 'claude-code', name: 'Claude Code', agent: 'claude-code', state: 'ready' },
    { id: 'codex', name: 'Codex', agent: 'codex', state: 'ready' },
  ],
  chats: [
    chat('a', 'claude-code', '/w/site', { updatedAt: 5 }),
    chat('b', 'claude-code', '/w/site'),
    chat('c', 'codex', '/w/api', { updatedAt: 9 }),
    chat('d', 'codex', '/w/api', { imported: true }),
    chat('e', 'codex', '/w/old', { archived: true }),
  ],
  folders: [folder('/w/site'), folder('/w/api'), folder('/w/old')],
}

let root: Root
let el: HTMLElement
const draw = async () => {
  await act(async () => root.render(<ImportOffer />))
}
const card = () => el.querySelector<HTMLElement>('.yl-agents')
const open = () => card()?.hasAttribute('data-open') ?? false
const button = (label: string) =>
  [...el.querySelectorAll('button')].find((one) => one.textContent === label)!

beforeEach(() => {
  localStorage.clear()
  Object.assign(fake, { chatsKnown: true, chats: [], asked: [], watched: 0, imports: SCANNED })
  el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
})

afterEach(() => {
  act(() => root.unmount())
  el.remove()
})

describe('what can be brought in', () => {
  it('offers an empty T3 project on first start even when the regular picker is empty', async () => {
    const workspace = { projects: 1, chats: 0, pinned: 0, archived: 0, unavailable: 0 }
    const scanned: ImportsState = {
      ...SCANNED,
      sources: [{ id: 't3-code', name: 'T3 Code', state: 'ready', workspace }],
      chats: [],
    }
    fake.imports = scanned
    expect(foundNone(scanned)).toBe(false)
    await draw()
    expect(open()).toBe(true)
    expect(el.textContent).toContain('T3 Code · 1 project · 0 chats')
  })
  it('groups chats by folder, newest first, and leaves out archived and imported ones', () => {
    const offer = offerOf(SCANNED)
    expect(offer.folders.map(({ folder, chats }) => [folder.path, chats.length])).toEqual([
      ['/w/api', 1],
      ['/w/site', 2],
    ])
    expect(offer.total).toBe(3)
    expect(offer.archived).toBe(1)
    expect(countsOf(offer.sources)).toBe('2 Claude Code and 1 Codex')
  })

  it('groups thousands as the picker does', () => {
    const source = { id: 'claude-code', name: 'Claude Code', state: 'ready' as const }
    expect(
      countsOf([
        { source, count: 1524 },
        { source: { ...source, id: 'codex', name: 'Codex' }, count: 16 },
      ]),
    ).toBe('1,524 Claude Code and 16 Codex')
  })
})

describe('the first-start offer', () => {
  it('shows on a profile with no chats, in the counts the scan found', async () => {
    await draw()
    expect(open()).toBe(true)
    expect(el.querySelector('.yl-agents__line')!.textContent).toBe(
      'Found 2 Claude Code and 1 Codex sessions in 2 projects.',
    )
    expect(localStorage.getItem(OFFER_KEY)).toBe('due')
  })

  it('is not offered to a profile that already has chats, and never scans there', async () => {
    fake.chats = [{ id: 'mine' }]
    await draw()
    expect(card()).toBeNull()
    expect(localStorage.getItem(OFFER_KEY)).toBe('skip')
    expect(fake.watched).toBe(0)
  })

  it('waits for the chat list before judging', async () => {
    fake.chatsKnown = false
    await draw()
    expect(card()).toBeNull()
    expect(localStorage.getItem(OFFER_KEY)).toBeNull()
  })

  it('waits until every source has listed, so the counts are whole', async () => {
    fake.imports = { ...SCANNED, scanning: true }
    await draw()
    expect(open()).toBe(false)
    // The stand-in store tells nobody of a change: draw again from the start.
    act(() => root.unmount())
    root = createRoot(el)
    fake.imports = SCANNED
    await draw()
    expect(open()).toBe(true)
  })

  // Leon's fresh install, 19 Dec: five tools counted, Claude Code left out without a word.
  it('names a tool whose listing failed, so the count does not leave it out silently', async () => {
    fake.imports = {
      ...SCANNED,
      sources: [
        ...SCANNED.sources.filter((one) => one.id !== 'claude-code'),
        { id: 'claude-code', name: 'Claude Code', agent: 'claude-code', state: 'failed' },
      ],
      chats: SCANNED.chats.filter((one) => one.source !== 'claude-code'),
    }
    await draw()
    expect(open()).toBe(true)
    expect([...el.querySelectorAll('.yl-agents__line')].map((one) => one.textContent)).toEqual([
      'Found 1 Codex session in 1 project.',
      'Claude Code’s chats could not be read.',
    ])
  })

  it('waits for a source that was still listing when a read failed', async () => {
    const sources = SCANNED.sources.map((one) =>
      one.id === 'codex' ? { ...one, state: 'scanning' as const } : one,
    )
    fake.imports = { ...SCANNED, sources, failed: 'The server is busy.' }
    await draw()
    expect(open()).toBe(false)
  })

  it('stays shut while nothing can be brought in', async () => {
    fake.imports = { ...SCANNED, chats: [] }
    await draw()
    expect(open()).toBe(false)
  })

  it('Not now puts it away for good; nothing is imported', async () => {
    await draw()
    await act(async () => button('Not now').click())
    expect(card()).toBeNull()
    expect(localStorage.getItem(OFFER_KEY)).toBe('done')
    expect(fake.asked).toEqual([])
    act(() => root.unmount())
    root = createRoot(el)
    await draw()
    expect(card()).toBeNull()
  })

  it('Bring in opens Settings › Import chats', async () => {
    await draw()
    await act(async () => button('Bring in').click())
    expect(fake.asked).toEqual(['import'])
    expect(localStorage.getItem(OFFER_KEY)).toBe('done')
  })

  it('is answered once the workspace was brought in from Settings', async () => {
    const job = { state: 'finished', done: 1, total: 1, workspace: 't3-code' }
    fake.imports = { ...SCANNED, job: { ...job, stopped: true } }
    await draw()
    expect(open()).toBe(true)
    act(() => root.unmount())
    root = createRoot(el)
    fake.imports = { ...SCANNED, job }
    await draw()
    expect(card()).toBeNull()
    expect(localStorage.getItem(OFFER_KEY)).toBe('done')
  })

  it('comes back after a restart until it is answered', async () => {
    await draw()
    act(() => root.unmount())
    // The first chat started meanwhile does not take the offer away.
    fake.chats = [{ id: 'new' }]
    root = createRoot(el)
    await draw()
    expect(open()).toBe(true)
  })
})
