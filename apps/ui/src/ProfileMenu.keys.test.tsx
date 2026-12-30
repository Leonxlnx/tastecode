// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
import { act, createRef, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const account = (id: string, name: string) => ({
  id,
  builtIn: id === 'one',
  signedIn: true,
  label: name,
  limits: [],
  standing: 'ready' as const,
})
const fake = vi.hoisted(() => ({
  roster: { known: true, complete: true, agents: [] as unknown[] },
  chosen: [] as string[],
  heard: new Set<() => void>(),
}))
const roster = (active: string) => ({
  known: true,
  complete: true,
  agents: [
    {
      id: 'claude-code',
      name: 'Claude Code',
      installed: true,
      active,
      chosen: active,
      accounts: [account('one', 'Work'), account('two', 'Home')],
      models: [],
    } satisfies Agent,
  ],
})
vi.mock('./agents', async (real) => ({
  ...(await real<typeof import('./agents')>()),
  useNow: () => 0,
  useAgents: () =>
    useSyncExternalStore(
      (heard) => {
        fake.heard.add(heard)
        return () => fake.heard.delete(heard)
      },
      () => fake.roster,
    ),
  // As the real one: the agent then says which account it uses.
  chooseAccount: (_agent: string, id: string) => {
    fake.chosen.push(id)
    fake.roster = roster(id)
    fake.heard.forEach((heard) => heard())
  },
}))
vi.mock('./menu', () => ({ light: () => {} }))
vi.mock('./Tip', () => ({ Tip: () => null }))

const { ProfileMenu } = await import('./ProfileMenu')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
const onClose = vi.fn<(returnFocus: boolean) => void>()

beforeEach(() => {
  fake.roster = roster('one')
  fake.chosen = []
  onClose.mockClear()
  host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
  const anchor = createRef<HTMLButtonElement>()
  act(() =>
    root.render(
      <>
        <button ref={anchor}>me</button>
        <ProfileMenu
          open
          anchor={anchor}
          onClose={onClose}
          onSettings={() => {}}
          onProfile={() => {}}
        />
      </>,
    ),
  )
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const menu = () => host.querySelector<HTMLElement>('[role="menu"]')!
const press = (key: string) =>
  act(() => {
    menu().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
const on = () => {
  const id = menu().getAttribute('aria-activedescendant')
  return id === null ? null : document.getElementById(id)
}

it('has a least width only: an agent with a long name and plan makes the menu wider', () => {
  expect(menu().style.width).toBe('')
  expect(menu().style.minWidth).toBe('232px')
  expect(menu().classList.contains('yl-who')).toBe(true)
})

describe('the profile menu from the keyboard', () => {
  it('reaches "Use this account" with the arrow keys and presses it with Enter', () => {
    for (let i = 0; i < 12 && on()?.dataset['row'] !== 'claude-code:two'; i++) press('ArrowDown')
    expect(on()?.dataset['row']).toBe('claude-code:two')
    press('ArrowRight')
    press('ArrowDown')
    expect(on()?.textContent).toBe('Use this account')
    // It shows that it's the row the keys are on.
    expect(on()?.hasAttribute('data-active')).toBe(true)
    press('Enter')
    expect(fake.chosen).toEqual(['two'])
    // The menu stays, on the account that is in use now.
    expect(onClose).not.toHaveBeenCalled()
    expect(on()?.dataset['row']).toBe('claude-code:two')
    expect(host.textContent).toContain('In use for new chats')
  })

  it('goes back to the account from it with Left', () => {
    for (let i = 0; i < 12 && on()?.dataset['row'] !== 'claude-code:two'; i++) press('ArrowDown')
    press('ArrowRight')
    press('ArrowDown')
    press('ArrowLeft')
    expect(on()?.dataset['row']).toBe('claude-code:two')
  })

  it('leaves the row out while its account is closed', () => {
    for (let i = 0; i < 12 && on()?.dataset['row'] !== 'claude-code:two'; i++) press('ArrowDown')
    press('ArrowDown')
    expect(on()?.textContent).not.toBe('Use this account')
  })
})
