// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../../host', async (original) => ({
  ...(await original<typeof import('../../host')>()),
  host: { available: true, engine: false, demo: false, send: () => {}, on: () => () => {} },
}))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Tip', () => ({ Tip: () => null }))

const { Composer } = await import('../../Composer')

// The chip grows in with the Web Animations API, which happy-dom lacks.
Element.prototype.animate ??= function () {
  return {
    finished: Promise.resolve(),
    cancel() {},
    finish() {},
    onfinish: null,
  } as unknown as Animation
}

let root: Root
let host: HTMLElement

beforeEach(() => {
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

/** A drag from the system's file manager, as the page's listeners get it. */
function drag(type: 'dragover' | 'drop', at: Element, files: File[], types = ['Files']) {
  const e = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(e, 'dataTransfer', {
    value: { types, files, items: [], dropEffect: 'none' },
  })
  at.dispatchEvent(e)
  return e
}

const chips = () => [...host.querySelectorAll('.yl-chat .yl-inline')]

describe('files dropped on a chat page', () => {
  it('leaves a drag that carries no files alone', async () => {
    await act(async () =>
      root.render(
        <div className="yl-page">
          <p className="transcript">An answer</p>
          <Composer />
        </div>,
      ),
    )
    const e = drag('drop', host.querySelector('.transcript')!, [], ['text/plain'])
    expect(e.defaultPrevented).toBe(false)
    expect(chips()).toHaveLength(0)
  })

  it('are attached to its chat box when they land beside it, on the chat itself', async () => {
    await act(async () =>
      root.render(
        <div className="yl-page">
          <p className="transcript">An answer</p>
          <Composer />
        </div>,
      ),
    )
    const chat = host.querySelector('.transcript')!
    const notes = new File(['hello'], 'notes.txt', { type: 'text/plain' })

    const over = drag('dragover', chat, [notes])
    // Taken (the window's own guard would otherwise refuse it), and the box shows it will land there.
    expect(over.defaultPrevented).toBe(true)
    await act(async () => {})
    expect(host.querySelector('.yl-chat')?.hasAttribute('data-drop')).toBe(true)

    let dropped!: Event
    await act(async () => {
      dropped = drag('drop', chat, [notes])
    })
    expect(dropped.defaultPrevented).toBe(true)
    expect(host.querySelector('.yl-chat')?.hasAttribute('data-drop')).toBe(false)
    expect(chips()).toHaveLength(1)
    expect(chips()[0]?.textContent).toContain('notes.txt')
  })
})
