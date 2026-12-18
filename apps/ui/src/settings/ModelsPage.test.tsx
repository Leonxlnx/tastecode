// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@yolren/contracts'

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
  revealEntry: () => {},
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../features/agentset/store', async (original) => ({
  ...(await original<object>()),
  canSetUp: () => true,
}))

const agent = (id: string, more: Partial<Agent>): Agent => ({
  id,
  name: id,
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [],
  ...more,
})
const page$ = vi.hoisted(() => ({ agents: [] as Agent[], refreshed: 0 }))
vi.mock('../agents', async (original) => ({
  ...(await original<object>()),
  useAgents: () => ({ known: true, complete: true, agents: page$.agents }),
  refreshAgents: () => {
    page$.refreshed += 1
  },
}))

const { Models } = await import('./Models')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let page: HTMLElement
beforeEach(() => {
  page$.refreshed = 0
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

describe('Settings › Models', () => {
  // It said "No models yet. Sign in to an agent" also when the lists failed to load.
  it('says which agent’s models failed to load, with Try again', () => {
    page$.agents = [agent('Codex', { modelsState: 'failed', models: [] })]
    act(() => root.render(<Models />))
    expect(page.textContent).not.toContain('No models yet')
    expect(page.textContent).toContain('Its models didn’t load')
    const again = [...page.querySelectorAll('button')].find(
      (one) => one.textContent === 'Try again',
    )
    act(() => again!.click())
    expect(page$.refreshed).toBe(1)
  })

  it('still says there are none yet when nothing failed', () => {
    page$.agents = [agent('Codex', { modelsState: 'ready', models: [] })]
    act(() => root.render(<Models />))
    expect(page.textContent).toContain('No models yet')
  })
})
