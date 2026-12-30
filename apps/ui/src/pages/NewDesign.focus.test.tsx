// @vitest-environment happy-dom
import { act, type Ref } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The window's shell with stand-ins that keep only what the focus rules need: a chat box on
// New chat and on a chat, the sidebar's New chat, the first-run sheet with Done, Settings
// with Done. Where the focus goes is NewDesign's own.
const nothing = () => null
const box = (id: string) => (
  <div className="yl-chat">
    <div className="yl-chat__field" contentEditable suppressContentEditableWarning id={id} />
  </div>
)
const welcome = vi.hoisted(() => ({ up: false }))
vi.mock('../chat/ChatView', () => ({
  ChatView: ({ onNew }: { onNew: () => void }) => (
    <>
      {box('chat-box')}
      <button id="chat-new" onClick={onNew}>
        New chat from the chat
      </button>
    </>
  ),
}))
vi.mock('../Composer', async () => {
  const { useLayoutEffect } = await import('react')
  const { firstRunUp } = await import('./focusReturn')
  return {
    Composer: ({ autoFocus }: { autoFocus?: boolean }) => {
      useLayoutEffect(() => {
        if (autoFocus && !firstRunUp(null)) document.getElementById('home-box')?.focus()
      }, [autoFocus])
      return box('home-box')
    },
  }
})
vi.mock('../ChatList', () => ({
  ChatList: ({ onSelect }: { onSelect: (id: string, another?: boolean) => void }) => (
    <button id="row" onClick={(e) => onSelect('other', e.ctrlKey)}>
      Another chat
    </button>
  ),
}))
vi.mock('../AgentsCard', () => ({ AgentsCard: nothing }))
vi.mock('../features/upgrade/NewLook', () => ({ NewLook: nothing }))
vi.mock('../Welcome', async () => {
  const { useState } = await import('react')
  return {
    Welcome: ({ onDone, where }: { onDone?: () => void; where?: string }) => {
      const [gone, setGone] = useState(!welcome.up)
      if (gone || (where ?? 'page') !== 'page') return null
      return (
        <dialog className="f-onboard" open>
          <button
            id="welcome-done"
            onClick={() => {
              welcome.up = false
              setGone(true)
              onDone?.()
            }}
          >
            Done
          </button>
        </dialog>
      )
    },
  }
})
vi.mock('../ModuleNav', () => ({
  ModuleNav: ({ onSelect }: { onSelect: (page: string) => void }) => (
    <button id="nav-new" onClick={() => onSelect('new-chat')}>
      New chat
    </button>
  ),
}))
vi.mock('../Settings', () => ({
  Settings: ({ onClose }: { onClose: () => void }) => (
    <div className="f-set">
      <button id="settings-done" onClick={onClose}>
        Done
      </button>
    </div>
  ),
}))
// The panel and its Browser, drawn a moment after they are asked for, as the real one is.
vi.mock('../RightPanel', async (original) => {
  const { useEffect, useState } = await import('react')
  const Address = () => {
    const [drawn, setDrawn] = useState(false)
    useEffect(() => {
      const timer = setTimeout(() => setDrawn(true), 30)
      return () => clearTimeout(timer)
    }, [])
    return drawn ? <input className="yl-address__field" /> : null
  }
  return {
    ...(await original<typeof import('../RightPanel')>()),
    RightPanel: ({ pane, ref }: { pane: string | null; ref: Ref<HTMLDivElement> }) => (
      <div className="yl-panel" ref={ref}>
        <div className="yl-pane" data-on="">
          {pane?.startsWith('browser') && <Address />}
        </div>
      </div>
    ),
  }
})
vi.mock('../Palette', () => ({ Palette: nothing }))
vi.mock('../features/sidebar/ConnectionLine', () => ({ ConnectionLine: nothing }))
vi.mock('../ZoomPill', () => ({ ZoomPill: nothing }))
vi.mock('../ImagePeek', () => ({ ImagePeek: nothing }))
vi.mock('../ProfileMenu', () => ({ ProfileMenu: nothing }))
vi.mock('../features/sidebar/UpdateRow', () => ({ UpdateRow: nothing }))
vi.mock('../WindowControls', () => ({ WindowControls: nothing }))
vi.mock('../Tip', () => ({ Tip: nothing }))

const { NewDesign } = await import('./NewDesign')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

beforeEach(() => {
  welcome.up = false
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const MAC = /Mac/.test(navigator.platform)
const press = (key: string, code = `Key${key.toUpperCase()}`) =>
  act(async () => {
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        code,
        ctrlKey: !MAC,
        metaKey: MAC,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
/** Lets the lazy pages load and the next frames run. */
const settle = () => act(async () => new Promise((done) => setTimeout(done, 60)))
const click = async (id: string) => {
  const el = document.getElementById(id)!
  el.focus()
  await act(async () => el.click())
  await settle()
}
const focused = () => document.activeElement?.id || document.activeElement?.tagName

const onChat = () =>
  localStorage.setItem('yolren.tabs', JSON.stringify({ tabs: [{ page: 'chat:abc' }], on: 0 }))

describe('opening New chat puts the focus in its chat box', () => {
  it('from the sidebar’s New chat', async () => {
    onChat()
    await act(async () => root.render(<NewDesign />))
    await click('nav-new')
    expect(focused()).toBe('home-box')
  })

  it('from a new tab (Ctrl+T, the menu’s New Chat)', async () => {
    onChat()
    await act(async () => root.render(<NewDesign />))
    await press('t')
    await settle()
    expect(focused()).toBe('home-box')
  })

  it('from a chat’s own New chat', async () => {
    onChat()
    await act(async () => root.render(<NewDesign />))
    await settle()
    await click('chat-new')
    expect(focused()).toBe('home-box')
  })

  it('when the window starts on it and the focus is nowhere, not when it is somewhere by then', async () => {
    await act(async () => root.render(<NewDesign />))
    await settle()
    expect(focused()).toBe('home-box')
    await act(async () => root.unmount())
    root = createRoot(host)
    await act(async () => root.render(<NewDesign />))
    document.getElementById('nav-new')!.focus()
    await settle()
    expect(focused()).toBe('nav-new')
  })

  it('not while the first-run sheet is up; into the box once Done puts it away', async () => {
    welcome.up = true
    onChat()
    await act(async () => root.render(<NewDesign />))
    await click('nav-new')
    expect(focused()).toBe('nav-new')
    await click('welcome-done')
    expect(focused()).toBe('home-box')
  })
})

describe('a chat opened from the sidebar', () => {
  it('takes the keys in its chat box, not the row that was clicked', async () => {
    onChat()
    await act(async () => root.render(<NewDesign />))
    await settle()
    await click('row')
    expect(document.querySelector('.yl-page[data-on] #chat-box')).toBeTruthy()
    expect(focused()).toBe('chat-box')
  })
})

describe('the Browser opened beside a chat', () => {
  // happy-dom runs frames without a pause: sixty of them are over before anything is drawn.
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) =>
      setTimeout(() => run(performance.now()), 5),
    )
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  })
  afterEach(() => vi.unstubAllGlobals())

  const panelKey = (held: { shiftKey: true } | { altKey: true }) =>
    act(async () => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'B',
          code: 'KeyB',
          ...held,
          ctrlKey: !MAC,
          metaKey: MAC,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
  const openBrowser = () => panelKey({ shiftKey: true })
  const address = () => document.querySelector('.yl-panel .yl-address__field')

  it('takes an address at once, also from the message box', async () => {
    onChat()
    await act(async () => root.render(<NewDesign />))
    await settle()
    await click('row')
    expect(focused()).toBe('chat-box')
    await openBrowser()
    // Once for the field to be drawn, once for the focus that waits for it.
    await settle()
    await settle()
    expect(address()).toBeTruthy()
    expect(document.activeElement).toBe(address())
  })

  it('gives the typing back to the chat as the panel is closed by its key', async () => {
    onChat()
    await act(async () => root.render(<NewDesign />))
    await settle()
    await openBrowser()
    await settle()
    await settle()
    expect(document.activeElement).toBe(address())
    await panelKey({ altKey: true })
    await settle()
    expect(focused()).toBe('chat-box')

    // Closed from elsewhere, it stays there.
    await panelKey({ altKey: true })
    document.getElementById('nav-new')!.focus()
    await panelKey({ altKey: true })
    await settle()
    expect(focused()).toBe('nav-new')
  })

  it('leaves the focus where the person went meanwhile', async () => {
    onChat()
    await act(async () => root.render(<NewDesign />))
    await settle()
    await openBrowser()
    document.getElementById('nav-new')!.focus()
    await settle()
    await settle()
    expect(address()).toBeTruthy()
    expect(focused()).toBe('nav-new')
  })
})

describe('Settings closing gives the focus back', () => {
  it('to what opened it while it is still there', async () => {
    await act(async () => root.render(<NewDesign />))
    document.getElementById('nav-new')!.focus()
    await press(',', 'Comma')
    await settle()
    expect(document.getElementById('settings-done')).toBeTruthy()
    await click('settings-done')
    expect(focused()).toBe('nav-new')
  })

  it('to the shown page’s chat box when nothing that can take it opened it', async () => {
    onChat()
    await act(async () => root.render(<NewDesign />))
    await settle()
    ;(document.activeElement as HTMLElement | null)?.blur()
    await press(',', 'Comma')
    await settle()
    await click('settings-done')
    expect(focused()).toBe('chat-box')
  })

  it('not away from a field the user is typing in elsewhere', async () => {
    await act(async () => root.render(<NewDesign />))
    document.getElementById('nav-new')!.focus()
    await press(',', 'Comma')
    await settle()
    const field = document.createElement('input')
    field.id = 'elsewhere'
    document.body.append(field)
    await act(async () => document.getElementById('settings-done')!.click())
    field.focus()
    await settle()
    expect(focused()).toBe('elsewhere')
  })
})
