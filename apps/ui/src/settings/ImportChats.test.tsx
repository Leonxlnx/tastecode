// @vitest-environment happy-dom
import type { ImportsState } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  imports: undefined as unknown,
  started: [] as string[][],
  scans: 0,
}))

vi.mock('../features/imports/imports', async (real) => {
  const actual = await real<typeof import('../features/imports/imports')>()
  return {
    ...actual,
    useImports: () => fake.imports,
    startImport: (chats: string[]) => fake.started.push(chats),
    scanImports: () => (fake.scans += 1),
  }
})

// The spinner paints in a worker, which the test page has none of.
vi.mock('../running', () => ({ drawRunning: () => () => {} }))

const { ImportChats } = await import('./ImportChats')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const chat = (id: string, source: string, folder: string, extra: object = {}) => ({
  id: `${source}:${id}`,
  source,
  title: `Chat ${id}`,
  folder,
  agent: source,
  updatedAt: 1,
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
    chat('a', 'claude-code', '/w/site', { updatedAt: 5 }),
    chat('b', 'codex', '/w/site'),
    chat('c', 'codex', '/w/api', { updatedAt: 9 }),
    chat('t', 't3-code', '/w/api', { continuation: 'copy' }),
  ],
  folders: [folder('/w/site', { isProject: true }), folder('/w/api')],
}

let root: Root
let el: HTMLElement
const draw = async () => {
  await act(async () => root.render(<ImportChats />))
}
const button = (label: string) =>
  [...el.querySelectorAll('button')].find((one) => one.textContent?.startsWith(label))!
const text = () => el.textContent ?? ''

beforeEach(() => {
  Object.assign(fake, { imports: SCANNED, started: [], scans: 0 })
  el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
})

afterEach(() => {
  act(() => root.unmount())
  el.remove()
})

describe('Settings › Import chats', () => {
  it('lists each folder with its counts, all switched on, and brings everything in', async () => {
    await draw()
    const rows = [...el.querySelectorAll('.yl-set__toggle')].map((row) => [
      row.querySelector('.yl-set__label')!.textContent,
      row.querySelector('.yl-set__about')!.textContent,
      row.getAttribute('aria-checked'),
    ])
    expect(rows).toEqual([
      ['All folders', '2 Codex, 1 Claude Code and 1 T3 Code chats in 2 folders', 'true'],
      ['api', '1 Codex · 1 T3 Code · ~/w/api', 'true'],
      ['site', '1 Claude Code · 1 Codex · ~/w/site · Already a project', 'true'],
    ])
    await act(async () => button('Bring in 4 chats').click())
    expect(fake.started).toEqual([['codex:c', 't3-code:t', 'claude-code:a', 'codex:b']])
  })

  it('brings in one folder when the others are switched off', async () => {
    await draw()
    await act(async () => el.querySelector<HTMLElement>('[aria-checked="true"]')!.click())
    expect(button('Bring in').textContent).toBe('Bring in 0 chats')
    expect(button('Bring in').hasAttribute('disabled')).toBe(true)
    const site = [...el.querySelectorAll<HTMLElement>('.yl-set__toggle')].at(-1)!
    await act(async () => site.click())
    await act(async () => button('Bring in').click())
    expect(fake.started).toEqual([['claude-code:a', 'codex:b']])
  })

  it('says per source what carries over', async () => {
    await draw()
    expect(text()).toContain(
      'Claude Code: the messages come in, and your next message goes on in the same Claude Code session.',
    )
    expect(text()).toContain('T3 Code: the messages come in as a copy.')
  })

  it('shows progress while it runs and names what could not be read', async () => {
    fake.imports = {
      ...SCANNED,
      job: { state: 'running', done: 1, total: 4, imported: 1, failed: 0, projects: [] },
    }
    await draw()
    expect(el.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow')).toBe('1')
    expect(button('Bring in').hasAttribute('disabled')).toBe(true)
    fake.imports = {
      ...SCANNED,
      chats: [],
      job: {
        state: 'finished',
        done: 4,
        total: 4,
        imported: 3,
        failed: 1,
        projects: ['/w/api'],
        failedChats: [{ id: 'codex:c', title: 'Chat c' }],
      },
    }
    await draw()
    expect(text()).toContain('Brought in 3 chats, in 1 new project.')
    expect(text()).toContain('1 chat could not be read: Chat c.')
    expect(text()).toContain('No chats left to bring in.')
  })

  it('says none were found, not none are left, when nothing was ever brought in', async () => {
    fake.imports = { ...SCANNED, chats: [] }
    await draw()
    expect(text()).toContain('No chats found on this computer.')
    expect(text()).not.toContain('left to bring in')
  })

  it('says none are left once everything found was brought in', async () => {
    fake.imports = { ...SCANNED, chats: SCANNED.chats.map((one) => ({ ...one, imported: true })) }
    await draw()
    expect(text()).toContain('No chats left to bring in.')
  })

  it('says when it is still looking, and which source could not be read', async () => {
    fake.imports = {
      ...SCANNED,
      scanning: true,
      sources: [{ id: 'codex', name: 'Codex', agent: 'codex', state: 'failed' }],
      chats: [],
    }
    await draw()
    expect(text()).toContain('Looking for chats on this computer')
    expect(text()).toContain('Codex’s chats could not be read.')
  })
})
