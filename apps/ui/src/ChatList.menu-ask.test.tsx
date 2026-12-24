// @vitest-environment happy-dom
import type { ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A chat's menu, asked for by New chat: the sidebar's own, with Rename done where it was asked for.
vi.mock('./host', async (original) => {
  const real = await original<typeof import('./host')>()
  return { ...real, host: { ...real.host, demo: false, available: false, engine: false } }
})
vi.mock('./running', () => ({ drawRunning: () => {} }))
const CHAT = {
  id: 'c1',
  title: 'A chat',
  cwd: 'D:\\work',
  created: 1,
  updated: 2,
  state: 'idle',
} as unknown as ChatSummary
vi.mock('./chat/store', async (original) => ({
  ...(await original<typeof import('./chat/store')>()),
  useChats: () => [CHAT],
  useChatsKnown: () => true,
}))

const { ChatList } = await import('./ChatList')
const { askChatMenu } = await import('./features/sidebar/menuAsk')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

let root: Root
let host: HTMLElement
let there: HTMLButtonElement
let selected: [string, boolean | undefined][]
beforeEach(async () => {
  selected = []
  localStorage.clear()
  const window = document.createElement('div')
  window.className = 'nd'
  host = document.createElement('div')
  there = document.createElement('button')
  window.append(host, there)
  document.body.append(window)
  root = createRoot(host)
  await act(async () =>
    root.render(
      <ChatList
        selected={null}
        onSelect={(id, another) => void selected.push([id, another])}
        onNewChat={() => {}}
        onGone={() => {}}
      />,
    ),
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

let opened = false
/** What the menu told whoever asked for it, and where the focus went. */
let back: string[] = []
const choices = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
/** Picks one with the keyboard: only then does a menu give the focus back once it closes. */
const pickByKey = async (label: string) => {
  const press = (key: string) =>
    act(async () => {
      document
        .querySelector('.yl-cm')!
        .dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    })
  const at = choices().findIndex((one) => one.textContent?.trim() === label)
  for (let i = 0; i <= at; i += 1) await press('ArrowDown')
  await press('Enter')
}
const ask = (chat: string, onRename: () => void, onClose: () => void = () => {}) =>
  act(async () => {
    opened = askChatMenu({
      chat,
      anchor: there,
      back: there,
      fromKeys: false,
      point: { x: 10, y: 10 },
      onRename,
      onOpened: () => void back.push('opened'),
      onClose,
    })
  })

describe('a chat’s menu, asked for from New chat', () => {
  it('is the sidebar’s, and Rename goes back to where it was asked for', async () => {
    const onRename = vi.fn()
    await ask('c1', onRename)
    const names = choices().map((one) => one.textContent?.trim())
    expect(names).toEqual(expect.arrayContaining(['Open in new tab', 'Pin', 'Rename']))
    const rename = choices().find((one) => one.textContent?.trim() === 'Rename')!
    await act(async () => rename.click())
    expect(onRename).toHaveBeenCalledTimes(1)
    // The sidebar's own row did not turn into a field.
    expect(host.querySelector('.yl-crow input')).toBeNull()
  })

  it('opens the chat in a tab, and leaves the focus to it', async () => {
    back = []
    there.addEventListener('focus', () => back.push('focus back'))
    await ask('c1', () => {})
    await pickByKey('Open in new tab')
    expect(selected).toEqual([['c1', true]])
    expect(back).toEqual(['opened'])
    // Anything else gives the focus back.
    await ask('c1', () => {})
    await pickByKey('Pin')
    expect(back).toEqual(['opened', 'focus back'])
  })

  it('stays closed for a chat that is gone', async () => {
    await ask('gone', () => {})
    expect(choices()).toHaveLength(0)
    expect(opened).toBe(false)
  })

  it('leaves the sidebar’s row at rest, and says when it has closed', async () => {
    const onClose = vi.fn()
    await ask('c1', () => {}, onClose)
    expect(opened).toBe(true)
    expect(host.querySelector('.yl-crow[data-menu]')).toBeNull()
    onClose.mockClear()
    await act(async () =>
      document
        .querySelector('.yl-cm')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    )
    expect(onClose).toHaveBeenCalled()
  })
})
