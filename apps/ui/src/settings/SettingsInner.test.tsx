// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AgentAccount } from '@yolren/contracts'

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
  revealEntry: () => {},
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./AgentGroups', () => ({ AgentGroups: () => null }))
vi.mock('./AddAgents', () => ({ AddAgentsTool: () => null }))
vi.mock('./InstallCard', () => ({ AgentRunRows: () => null }))

const account = (id: string, more: Partial<AgentAccount>): AgentAccount => ({
  id,
  builtIn: id === 'default',
  signedIn: true,
  limits: [],
  standing: 'ready',
  ...more,
})
const codex: Agent = {
  id: 'codex',
  name: 'Codex',
  installed: true,
  version: '0.80.0',
  active: 'default',
  chosen: 'default',
  login: 'browser',
  can: { accounts: true },
  accounts: [account('default', {}), account('acc-2', { label: 'Work' })],
}
vi.mock('../agents', async (original) => ({
  ...(await original<object>()),
  useAgents: () => ({ known: true, complete: true, agents: [codex] }),
  refreshAgents: () => {},
}))

const { Settings } = await import('../Settings')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

let root: Root
let page: HTMLElement
let closed = 0
beforeEach(() => {
  closed = 0
  page = document.createElement('div')
  page.className = 'nd'
  document.body.append(page)
  root = createRoot(page)
  act(() =>
    root.render(
      <Settings
        section="agents"
        onClose={() => {
          closed += 1
        }}
      />,
    ),
  )
  act(() => page.querySelector<HTMLElement>('[data-agent]')!.click())
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

const press = (key: string) =>
  act(() => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })

/** Picks something from the menu at an account's end. */
const more = async (row: Element, what: string) => {
  act(() => row.querySelector<HTMLElement>('[aria-label^="More for"]')!.click())
  const found = [...page.querySelectorAll<HTMLElement>('[role="option"]')].find((one) =>
    one.textContent?.includes(what),
  )
  act(() => found!.click())
  // The menu is on its way out for a moment.
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 160)))
}

describe('Settings: Escape closes what is open inside it first', () => {
  it('closes a Remove confirmation, then Settings', async () => {
    const work = page.querySelectorAll('.yl-set__account')[1]!
    act(() => work.querySelector<HTMLButtonElement>('button.yl-set__row')!.click())
    await more(work, 'Remove')
    const asked = () => work.querySelector('.yl-room[data-open] .yl-set__ask span')
    expect(asked()).not.toBeNull()

    press('Escape')
    expect(closed).toBe(0)
    expect(asked()).toBeNull()

    press('Escape')
    expect(closed).toBe(1)
  })

  it('leaves a field of any kind first, a schedule’s prompt too', () => {
    const words = document.createElement('textarea')
    page.append(words)
    words.focus()
    act(() => {
      words.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(closed).toBe(0)
    expect(document.activeElement).not.toBe(words)
  })
})

describe('Settings › Agents: Remove', () => {
  // It said "this account and its settings", but the account's folder and its sign-in stay.
  it('says what stays on the computer', async () => {
    const work = page.querySelectorAll('.yl-set__account')[1]!
    act(() => work.querySelector<HTMLButtonElement>('button.yl-set__row')!.click())
    await more(work, 'Remove')
    const asked = work.querySelector('.yl-set__ask span')?.textContent ?? ''
    expect(asked).toContain('Its folder and sign-in stay on this computer.')
    expect(asked).not.toContain('its settings')
  })
})
