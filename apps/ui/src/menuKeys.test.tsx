// @vitest-environment happy-dom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useShortcutCloses } from './menuKeys'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
const close = vi.fn<() => void>()

function Menu({ open = true }: { open?: boolean }) {
  const button = useRef<HTMLButtonElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  useShortcutCloses(open, sheet, button, close)
  return (
    <>
      <button ref={button}>Project</button>
      <div ref={sheet}>
        <input />
      </div>
      <textarea />
    </>
  )
}

/** The window's own keys, as pages/NewDesign.tsx has them: ⌘, does something, the rest nothing. */
let onSettings = () => {}
const ownKeys = (e: KeyboardEvent) => {
  if (e.key !== ',') return
  e.preventDefault()
  onSettings()
}

const press = (init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  act(() => void host.querySelector('input')!.dispatchEvent(event))
}
const frame = () => new Promise((done) => requestAnimationFrame(done))

beforeEach(() => {
  close.mockClear()
  onSettings = () => {}
  document.addEventListener('keydown', ownKeys)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.removeEventListener('keydown', ownKeys)
})

describe('an open menu', () => {
  it('closes once a shortcut did something in the window, and gives its button the focus', async () => {
    act(() => root.render(<Menu />))
    host.querySelector('input')!.focus()
    press({ key: ',', metaKey: true })
    expect(close).toHaveBeenCalledOnce()
    await frame()
    expect(document.activeElement).toBe(host.querySelector('button'))
  })

  it('leaves the focus with what the shortcut opened', async () => {
    onSettings = () => host.querySelector('textarea')!.focus()
    act(() => root.render(<Menu />))
    host.querySelector('input')!.focus()
    press({ key: ',', ctrlKey: true })
    expect(close).toHaveBeenCalledOnce()
    await frame()
    expect(document.activeElement).toBe(host.querySelector('textarea'))
  })

  it('stays for a key nobody took, and for typing', () => {
    act(() => root.render(<Menu />))
    press({ key: 'a', metaKey: true })
    press({ key: ',' })
    expect(close).not.toHaveBeenCalled()
  })

  it('is not closed by the press that opened it', () => {
    // In the app React has drawn the open menu before the press goes on from the document to the
    // window: drawn within the handler here, and not once the whole press is over.
    onSettings = () => act(() => root.render(<Menu />))
    act(() => root.render(<Menu open={false} />))
    const opening = { key: ',', ctrlKey: true, bubbles: true, cancelable: true }
    host.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', opening))
    expect(close).not.toHaveBeenCalled()
    onSettings = () => {}
    press({ key: ',', ctrlKey: true })
    expect(close).toHaveBeenCalledOnce()
  })
})
