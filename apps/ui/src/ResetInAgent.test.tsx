// @vitest-environment happy-dom
import type { Agent, AgentAccount } from '@yolren/contracts'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sent: unknown[] = []
vi.mock('./agents', async (actual) => ({
  ...(await actual<typeof import('./agents')>()),
  openReset: (agent: string, account: string) =>
    sent.push({ type: 'agents.openReset', agent, account }),
}))

const { ResetInAgent } = await import('./ResetInAgent')

const account = (change: Partial<AgentAccount>): AgentAccount => ({
  id: 'default',
  builtIn: true,
  signedIn: true,
  limits: [{ id: 'five_hour', label: '5-hour limit', percent: 100, kind: 'session' }],
  standing: 'held',
  ...change,
})
const agent: Agent = {
  id: 'claude',
  name: 'Claude Code',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [],
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  sent.length = 0
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const show = (one: AgentAccount) =>
  act(() => root.render(<ResetInAgent agent={agent} account={one} />))
const button = () => host.querySelector('button')

describe('Reset in <agent>', () => {
  it('shows only while the account says a reset can be started in its agent', () => {
    show(account({}))
    expect(button()).toBeNull()
    show(account({ resetInAgent: true }))
    expect(button()?.textContent).toBe('Reset in Claude Code')
  })

  it('steps aside while that dialog is open', () => {
    show(account({ resetInAgent: true, resetTerminal: { output: '', offset: 0 } }))
    expect(button()).toBeNull()
  })

  it('a click without the confirmation opens nothing', () => {
    show(account({ resetInAgent: true }))
    expect(sent).toEqual([])
    act(() => button()!.click())
    // It only asks, in plain words, with the way out first.
    expect(sent).toEqual([])
    expect(host.textContent).toContain('may reset your 5-hour limit right away')
    expect(host.textContent).toContain('weekly limit')
    const [cancel, confirm] = [...host.querySelectorAll('button')]
    expect(cancel!.textContent).toBe('Cancel')
    expect(confirm!.textContent).toBe('Yes, reset now')
    act(() => cancel!.click())
    expect(sent).toEqual([])
    expect(button()?.textContent).toBe('Reset in Claude Code')
    // The second click of a double click is not a confirmation.
    act(() => button()!.click())
    act(() => {
      host
        .querySelectorAll('button')[1]!
        .dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }))
    })
    expect(sent).toEqual([])
  })

  it('opens exactly one dialog for that account on the confirming click', () => {
    show(account({ resetInAgent: true }))
    act(() => button()!.click())
    act(() => host.querySelectorAll('button')[1]!.click())
    expect(sent).toEqual([{ type: 'agents.openReset', agent: 'claude', account: 'default' }])
  })
})

describe('what can open a limit reset', () => {
  /** Every source file of the window, tests left out. */
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) return files(path)
      return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
    })
  const sources = files(join(__dirname)).map((path) => ({
    path: path.slice(__dirname.length + 1).replaceAll('\\', '/'),
    text: readFileSync(path, 'utf8'),
  }))

  it('only the button sends agents.openReset, and only the agents service opens the dialog', () => {
    const senders = sources
      .filter(({ text }) => /\bopenReset\(/.test(text) && !/function openReset/.test(text))
      .map(({ path }) => path)
    expect(senders.sort()).toEqual(['ResetInAgent.tsx'])
    expect(
      sources.filter(({ text }) => text.includes("type: 'agents.openReset'")).map((s) => s.path),
    ).toEqual(['agents.ts'])
    expect(
      sources
        .filter(({ text }) => /request\(\s*'usage\.openLimitReset'/.test(text))
        .map(({ path }) => path)
        .sort(),
    ).toEqual(['engine/lib/provider-install.ts'])
  })
})
