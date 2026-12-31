// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./ComputerUse', () => ({ ComputerUse: () => null }))
vi.mock('../agents', async (original) => ({
  ...(await original<object>()),
  useAgents: () => ({ known: true, complete: true, agents: [{ accounts: [{}, {}] }] }),
}))
vi.mock('../features/agentset/store', async (original) => ({
  ...(await original<object>()),
  canSetUp: () => true,
  useSetup: () => ({
    known: true,
    found: [],
    connections: null,
    replyFirst: true,
    helpers: false,
    helperAccounts: false,
    helpersGoOn: true,
  }),
}))
const { AccountGroups, AgentGroups } = await import('./AgentGroups')
const { SEARCH_INDEX } = await import('./SettingsSearch')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let page: HTMLElement
beforeEach(() => {
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  act(() =>
    root.render(
      <>
        <AgentGroups />
        <AccountGroups />
      </>,
    ),
  )
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

it('says under every row what it does, in words that need no other row, and Search knows its name', () => {
  const rows = [...page.querySelectorAll('.yl-set__toggle')].map((row) => [
    row.querySelector('.yl-set__label')!.textContent,
    row.querySelector('.yl-set__about')?.textContent ?? '',
  ])
  expect(rows).toHaveLength(4)
  const known = [...SEARCH_INDEX.agents, ...SEARCH_INDEX.accounts].map((entry) => entry.label)
  for (const [label, about] of rows) {
    expect(known).toContain(label)
    expect(about, label!).not.toBe('')
    // "That work", "its terms": of what, only the row before it said.
    expect(`${label} ${about}`).not.toMatch(/\b(that work|its terms)\b/i)
    // One word, as the panel's tab is called.
    expect(`${label} ${about}`).not.toMatch(/sub[- ]agent/i)
  }
})
