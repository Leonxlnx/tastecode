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
    expect(row.querySelector('.f-subagents-when')!.textContent).toBe('Failed · 5m ago')
    expect(row.querySelector('.f-subagents-task')!.textContent).toBe('Read the tests')
    expect(row.querySelector('.f-subagents-why')!.textContent).toBe('The disk is on fire.')
    expect(row.title).toBe('The disk is on fire.\nat write (disk.ts:3)')
  })

  it('says only how it ended when it left no reason', async () => {
    listed.helpers = [failed()]
    await act(async () => root.render(<HelpersPane active />))
    const row = host.querySelector<HTMLElement>('.f-subagents-row')!
    expect(row.querySelector('.f-subagents-when')!.textContent).toBe('Failed · 5m ago')
    expect(row.querySelector('.f-subagents-why')).toBeNull()
    expect(row.hasAttribute('title')).toBe(false)
  })
})

describe('a subagent’s row', () => {
  const draw = async (over: Partial<ChatHelper>) => {
    listed.helpers = [{ item: 'call-3', state: 'done', at: Date.now(), ...over }]
    // Mounted anew: the test page has no animations for the list to move its rows with.
    await act(async () => root.render(<HelpersPane key={JSON.stringify(over)} active />))
    return host.querySelector<HTMLElement>('.f-subagents-row')!
  }

  it('has its agent’s logo beside the agent’s name and model, then its work', async () => {
    const row = await draw({ agent: 'codex', on: 'Codex · GPT-5.6 Sol', tools: 3, tokens: 2400 })
    const source = row.querySelector('.f-subagents-source')!
    expect(source.querySelector<HTMLElement>('.yl-logo')?.dataset['tone']).toBe('openai')
    expect(source.textContent).toBe('Codex · GPT-5.6 Sol · 3 tools · 2.4k tokens')
  })

  it('keeps the running animation as its mark, not the logo', async () => {
    const row = await draw({ agent: 'codex', on: 'Codex', state: 'running' })
    const mark = row.querySelector('.f-subagents-mark')!
    expect(mark.querySelector('.yl-run')).not.toBeNull()
    expect(mark.querySelector('.yl-logo')).toBeNull()
  })

  it('has no logo, and no gap for one, where its agent isn’t known', async () => {
    const row = await draw({ on: 'kimi · Model not reported' })
    expect(row.querySelector('.yl-logo')).toBeNull()
    expect(row.querySelector('.f-subagents-source')!.textContent).toBe('kimi · Model not reported')
  })
})

describe('a helper that waits its turn', () => {
  it('says so in place of a time, and counts as running', async () => {
    listed.helpers = [
      { item: 'call-2', name: 'Fixer', state: 'running', queued: true, at: Date.now() - 60_000 },
    ]
    await act(async () => root.render(<HelpersPane active />))
    expect(host.querySelector('.f-subagents-group')!.textContent).toBe('Running1')
    // Counted once.
    expect(host.textContent!.match(/running/gi)).toHaveLength(1)
    expect(host.querySelector('.f-subagents-when')?.textContent).toBe('Waiting its turn')
  })
})
