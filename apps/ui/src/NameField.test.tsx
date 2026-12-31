// @vitest-environment happy-dom
import type { ChatSummary } from '@yolren/contracts'
import { act, useRef, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A chat's name changed on its tab and at its top (the sidebar's: ChatList.rename.test.tsx).
const renamed = vi.hoisted(() => vi.fn())
const chats = [
  { id: 'c1', title: 'First', cwd: 'E:/web', agent: 'claude', state: 'idle' },
  { id: 'c2', title: 'Second', cwd: 'E:/web', agent: 'claude', state: 'idle' },
] as unknown as ChatSummary[]
vi.mock('./chat/store', async (original) => ({
  ...(await original<typeof import('./chat/store')>()),
  useChats: () => chats,
  renameChat: renamed,
}))
vi.mock('./running', () => ({ drawRunning: () => {} }))

const { ChatTitle } = await import('./chat/ChatTitle')
const { PageTabs } = await import('./PageTabs')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['showPopover'] ??= () => {}
proto['hidePopover'] ??= () => {}

let root: Root
let host: HTMLElement
beforeEach(() => {
  localStorage.clear()
  renamed.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const show = (what: ReactNode) => act(async () => root.render(what))
const field = () => host.querySelector<HTMLInputElement>('input[aria-label="Chat name"]')
const fire = (el: Element, event: Event) => act(async () => void el.dispatchEvent(event))
const press = (el: Element, key: string) =>
  fire(el, new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
const write = async (name: string, key: string) => {
  field()!.value = name
  await press(field()!, key)
}

describe('the chat’s own title', () => {
  const title = () => host.querySelector<HTMLButtonElement>('.yl-thread__named')!

  it('keeps a name the agent found while the field was open and nothing was written', async () => {
    await show(<ChatTitle chat="c1" title="First" />)
    await fire(title(), new MouseEvent('click', { bubbles: true }))
    await show(<ChatTitle chat="c1" title="Fix the login" />)
    await press(field()!, 'Enter')
    expect(renamed).not.toHaveBeenCalled()
    expect(title().textContent).toContain('Fix the login')
  })

  it('is renamed where it stands, by a press or F2', async () => {
    await show(<ChatTitle chat="c1" title="First" />)
    await fire(title(), new MouseEvent('click', { bubbles: true }))
    expect(document.activeElement).toBe(field())
    await write('Neuer Name', 'Enter')
    expect(renamed).toHaveBeenCalledExactlyOnceWith('c1', 'Neuer Name')
    expect(document.activeElement).toBe(title())
    await press(title(), 'F2')
    await write('Other', 'Escape')
    expect(field()).toBeNull()
    expect(renamed).toHaveBeenCalledTimes(1)
  })

  it('says nothing to the server when the name is as it was: an agent may still name it', async () => {
    await show(<ChatTitle chat="c1" title="First" />)
    await press(title(), 'F2')
    await press(field()!, 'Enter')
    await press(title(), 'F2')
    await write('  First ', 'Enter')
    expect(renamed).not.toHaveBeenCalled()
  })
})

describe('a chat’s tab', () => {
  const pages = {
    tabs: [
      { id: 'a', page: 'chat:c1' },
      { id: 'b', page: 'new-chat' },
      { id: 'c', page: 'chat:c2' },
    ],
    on: 'a',
  }
  const picked = vi.fn()
  function Strip() {
    const corner = useRef<HTMLElement>(null)
    return (
      <PageTabs
        pages={pages}
        corner={corner}
        hidden={false}
        onPick={picked}
        onClose={() => {}}
        onNew={() => {}}
        onMove={() => {}}
      />
    )
  }
  const tab = (id: string) => host.querySelector<HTMLElement>(`#yl-mtab-${id}`)!

  it('is renamed by a double click and by F2, and says so', async () => {
    await show(<Strip />)
    expect(tab('a').getAttribute('aria-keyshortcuts')).toContain('F2')
    await fire(tab('c'), new MouseEvent('dblclick', { bubbles: true }))
    expect(field()!.closest('.yl-ptab')).toBe(tab('c').parentElement)
    await write('Zweiter 🎉', 'Enter')
    expect(renamed).toHaveBeenCalledExactlyOnceWith('c2', 'Zweiter 🎉')
    await press(tab('a'), 'F2')
    // The strip's own keys don't act in the field.
    picked.mockReset()
    await press(field()!, 'ArrowRight')
    await press(field()!, 'Backspace')
    expect(picked).not.toHaveBeenCalled()
    await write('Gone', 'Escape')
    expect(renamed).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(tab('a'))
  })

  it('has no name to change on a tab without a chat', async () => {
    await show(<Strip />)
    expect(tab('b').getAttribute('aria-keyshortcuts')).not.toContain('F2')
    await fire(tab('b'), new MouseEvent('dblclick', { bubbles: true }))
    expect(field()).toBeNull()
  })
})
