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

const { Models, ModelsOf } = await import('./Models')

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

  it('asks for a sign-in on an agent’s page only when that is what is missing', () => {
    const show = (more: Partial<Agent>) =>
      act(() => root.render(<ModelsOf agent={agent('Codex', { models: [], ...more })} />))
    const accounts = [{ id: 'default', signedIn: true, limits: [] }] as unknown as Agent['accounts']
    show({ modelsState: 'loading', accounts })
    expect(page.textContent).toBe('Asking Codex…')
    show({ modelsState: 'ready', accounts })
    expect(page.textContent).toContain('Codex lists none.')
    expect(page.textContent).not.toContain('Sign in')
    show({ modelsState: 'ready' })
    expect(page.textContent).toContain('Sign in to Codex to see them.')
  })

  it('has one button for all of an agent’s models: back when some are hidden, else away', () => {
    const models = (hidden: boolean) =>
      [
        { id: 'a', name: 'A', hidden },
        { id: 'b', name: 'B' },
      ] as Agent['models']
    const words = () =>
      [...page.querySelectorAll('.yl-set__agent .yl-set__btn')].map((one) => one.textContent)
    page$.agents = [agent('Codex', { modelsState: 'ready', models: models(false) })]
    act(() => root.render(<Models />))
    expect(words()).toEqual(['Hide all'])
    act(() => root.render(null))
    page$.agents = [agent('Codex', { modelsState: 'ready', models: models(true) })]
    act(() => root.render(<Models />))
    expect(words()).toEqual(['Show all'])
  })
})
