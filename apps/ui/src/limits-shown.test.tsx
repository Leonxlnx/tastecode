// @vitest-environment happy-dom
import type { Agent, AgentAccount } from '@yolren/contracts'
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Some agents' limits are read only for a view that shows them: the profile menu and the
// status over a chat said "Limits not read yet" for as long as they were open.
const readLimits = vi.hoisted(() => vi.fn<(agent: string, account: string) => void>())
let agents: Agent[] = []
let now = 1_000
vi.mock('./agents', async (actual) => ({
  ...(await actual<typeof import('./agents')>()),
  useAgents: () => ({ known: true, complete: true, agents }),
  useNow: () => now,
  readLimits,
}))

const { StatusBand } = await import('./OverCards')
const { ProfileMenu } = await import('./ProfileMenu')

const account = (id: string, more: Partial<AgentAccount> = {}): AgentAccount => ({
  id,
  builtIn: id === 'default',
  signedIn: true,
  email: `${id}@example.com`,
  limits: [],
  standing: 'unknown',
  ...more,
})
const agent = (accounts: AgentAccount[]): Agent => ({
  id: 'codex',
  name: 'Codex',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts,
})
const limits = [{ id: 'week', label: 'Weekly', kind: 'week' as const, percent: 20 }]

let page: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  HTMLElement.prototype.showPopover ??= () => {}
  HTMLElement.prototype.hidePopover ??= () => {}
  readLimits.mockClear()
  now = 1_000
  page = document.createElement('div')
  page.className = 'nd'
  document.body.append(page)
  root = createRoot(page)
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

describe('limits not read yet', () => {
  const status = () =>
    act(() => root.render(<StatusBand agent="codex" account="" info={null} onClose={() => {}} />))

  it('are read once when the status over a chat shows them', () => {
    agents = [agent([account('default')])]
    status()
    status()
    expect(readLimits.mock.calls).toEqual([['codex', 'default']])
  })

  it('requests a visible read even with existing limits, but skips metered or unsupported accounts', () => {
    agents = [agent([account('default', { limits })])]
    status()
    expect(readLimits.mock.calls).toEqual([['codex', 'default']])
    readLimits.mockClear()
    agents = [agent([account('default', { metered: true })])]
    status()
    agents = [{ ...agent([account('default')]), can: { limits: false } }]
    status()
    expect(readLimits).not.toHaveBeenCalled()
  })

  it('are read again once a window has started over, which says no old share', () => {
    const full = [{ ...limits[0]!, percent: 100, resetsAt: 2_000 }]
    agents = [agent([account('default', { limits: full })])]
    status()
    expect(page.textContent).toContain('100%')
    readLimits.mockClear()
    now = 2_500
    status()
    status()
    expect(readLimits.mock.calls).toEqual([['codex', 'default']])
    expect(page.textContent).not.toContain('100%')
    expect(page.textContent).toContain('Unknown')
    expect(page.querySelector('[data-high]')).toBeNull()
    expect(page.innerHTML).not.toContain('Resets in')
  })

  it('say a family of models once, before its limits', () => {
    const split = ['Gemini 5 hours', 'Gemini weekly', 'Claude and GPT weekly'].map((label) => ({
      id: label,
      label,
      kind: 'week' as const,
      percent: 20,
    }))
    agents = [agent([account('default', { limits: split })])]
    status()
    expect(
      [...page.querySelectorAll('.yl-top__item')].slice(1).map((item) => item.textContent),
    ).toEqual(['Gemini', '5h20% used', 'Weekly20% used', 'Claude and GPT', 'Weekly20% used'])
    expect(page.querySelector('[title^="Claude and GPT weekly: 20% used"]')).not.toBeNull()
    expect(page.querySelector('[data-part]')).toBeNull()
  })

  it('may leave out the limit of one model in a narrow chat, unless it is nearly full', () => {
    const own = (label: string, kind: 'week' | 'model', percent: number) => ({
      id: label,
      label,
      kind,
      percent,
    })
    agents = [
      agent([
        account('default', {
          limits: [
            own('Weekly', 'week', 20),
            own('Opus weekly', 'model', 30),
            own('Fable weekly', 'model', 95),
          ],
        }),
      ]),
    ]
    status()
    expect([...page.querySelectorAll('[data-part]')].map((item) => item.textContent)).toEqual([
      'Opus weekly30% used',
    ])
  })

  it('are read for the account whose row is opened in the profile menu', () => {
    agents = [agent([account('default', { limits }), account('second')])]
    const anchor = createRef<HTMLButtonElement>()
    const menu = (open: boolean) => (
      <>
        <button ref={anchor} />
        <ProfileMenu
          open={open}
          anchor={anchor}
          onClose={() => {}}
          onSettings={() => {}}
          onProfile={() => {}}
        />
      </>
    )
    act(() => root.render(menu(false)))
    act(() => root.render(menu(true)))
    expect(readLimits).not.toHaveBeenCalled()
    const row = (id: string) => page.querySelector<HTMLElement>(`[data-row="codex:${id}"]`)!
    act(() => row('default').click())
    expect(readLimits.mock.calls).toEqual([['codex', 'default']])
    act(() => row('second').click())
    expect(readLimits.mock.calls).toEqual([
      ['codex', 'default'],
      ['codex', 'second'],
    ])
    // Closing it asks for nothing.
    act(() => row('second').click())
    expect(readLimits).toHaveBeenCalledTimes(2)

    // A window that starts over under an open row is read again, once.
    const passing = { limits: [{ ...limits[0]!, resetsAt: 2_000 }] }
    agents = [agent([account('default', passing), account('second', passing)])]
    act(() => root.render(menu(true)))
    now = 2_500
    act(() => root.render(menu(true)))
    act(() => root.render(menu(true)))
    expect(readLimits.mock.calls.slice(2)).toEqual([['codex', 'default']])
  })
})
