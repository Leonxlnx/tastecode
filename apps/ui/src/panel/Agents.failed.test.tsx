// @vitest-environment happy-dom
import type { ChatHelper } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { failureOf } from '../features/subagents/parts'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const listed = vi.hoisted(() => ({ helpers: [] as ChatHelper[] }))

vi.mock('../chat/store', async (original) => ({
  ...(await original<typeof import('../chat/store')>()),
  useCurrentChat: () => 'chat-1',
}))
// The dots are drawn by a worker, which the test page doesn't have.
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../features/subagents/store', async (original) => ({
  ...(await original<typeof import('../features/subagents/store')>()),
  useHelpers: () => listed.helpers,
}))

const { HelpersPane } = await import('./Agents')

const failed = (report?: string): ChatHelper => ({
  item: 'call-1',
  name: 'Explore',
  task: 'Read the tests',
  state: 'failed',
  at: Date.now() - 5 * 60_000,
  ms: 0,
  ...(report !== undefined ? { report } : {}),
})

let root: Root
let host: HTMLElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('failureOf', () => {
  it('gives the first line with words in it, and the whole report', () => {
    expect(failureOf(failed('\n  Rate limit reached.  \nTry again at 14:00.\n'))).toEqual({
      line: 'Rate limit reached.',
      whole: 'Rate limit reached.  \nTry again at 14:00.',
    })
  })

  it('gives nothing for one that said nothing or did not fail', () => {
    expect(failureOf(failed())).toBeUndefined()
    expect(failureOf(failed('  \n '))).toBeUndefined()
    expect(failureOf({ ...failed('Found it.'), state: 'done' })).toBeUndefined()
  })
})

// S03-04: a failed helper's row said only "Failed · <ago>", with no reason.
describe('a failed helper in the Helpers overview', () => {
  it('says the first line of its error under its task, the whole on hover', async () => {
    listed.helpers = [failed('The disk is on fire.\nat write (disk.ts:3)')]
    await act(async () => root.render(<HelpersPane active />))
    const row = host.querySelector<HTMLElement>('.f-subagents-row')!
    expect(row.querySelector('.f-subagents-when')!.textContent).toMatch(/^Failed · \d/)
    expect(row.querySelector('.f-subagents-name')!.textContent).toBe('Read the tests')
    expect(row.querySelector('.f-subagents-why')!.textContent).toBe('The disk is on fire.')
    expect(row.title).toBe('The disk is on fire.\nat write (disk.ts:3)')
  })

  it('says only how it ended when it left no reason', async () => {
    listed.helpers = [failed()]
    await act(async () => root.render(<HelpersPane active />))
    const row = host.querySelector<HTMLElement>('.f-subagents-row')!
    expect(row.querySelector('.f-subagents-when')!.textContent).toMatch(/^Failed · \d/)
    expect(row.querySelector('.f-subagents-why')).toBeNull()
    expect(row.title).toBe('Read the tests')
  })
})

describe('a helper that waits its turn', () => {
  it('says so in place of what it does, has no time yet, and is not counted as working', async () => {
    listed.helpers = [
      { item: 'call-2', name: 'Fixer', state: 'running', queued: true, at: Date.now() - 60_000 },
    ]
    await act(async () => root.render(<HelpersPane active />))
    expect(host.querySelector('.yl-pane__detail')!.textContent).toBe('1 waiting')
    expect(host.querySelector('.f-subagents-doing')?.textContent).toBe('Waiting its turn')
    expect(host.querySelector('.f-subagents-when')).toBeNull()
  })
})
