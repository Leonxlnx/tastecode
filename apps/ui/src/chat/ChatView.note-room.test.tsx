// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../host', async (original) => ({
  ...(await original<typeof import('../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: () => {},
    on: () => () => {},
  },
}))
vi.mock('../Composer', () => ({ Composer: () => null }))
vi.mock('../Tip', () => ({ Tip: () => null }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const { useNoteRoom } = await import('./ChatView')

// happy-dom lays nothing out: the places a real window gives the box and its note.
const BOX_TOP = 600
const NOTE = { top: BOX_TOP - 10 - 18, height: 18 }

/** The dock as ChatView draws it in the signed-out state: the offer to carry the failed chat
    on (open), then the chat box with its note on why it can't send. */
function Dock({ note }: { note: boolean }) {
  const dock = useRef<HTMLDivElement>(null)
  useNoteRoom(dock, 'chat')
  return (
    <div className="yl-thread__dock" ref={dock}>
      <div className="yl-acc f-agentset-cont" data-open="">
        <div className="yl-acc__inner">Carry this chat on in another agent</div>
      </div>
      <form className="yl-chat" data-docked="">
        {note && (
          <p className="yl-chat__note">
            Opus 5.5 runs on Claude Code, which you’re not signed in to. Pick another model to send.
          </p>
        )}
      </form>
    </div>
  )
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const at = this.matches('.yl-chat__note')
      ? NOTE
      : this.matches('.yl-chat')
        ? { top: BOX_TOP, height: 120 }
        : { top: BOX_TOP - 40, height: 160 }
    return { ...at, bottom: at.top + at.height, left: 0, right: 720, width: 720 } as DOMRect
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

const room = () =>
  host.querySelector<HTMLElement>('.yl-thread__dock')!.style.getPropertyValue('--yl-note-room')

describe('the rows over a chat box with a note', () => {
  it('get the room the note reaches up over the box, measured from the box', async () => {
    await act(async () => root.render(<Dock note />))
    expect(room()).toBe('28px')
  })

  it('come down again when the note goes', async () => {
    await act(async () => root.render(<Dock note />))
    await act(async () => root.render(<Dock note={false} />))
    // The note's leaving is seen by the dock's MutationObserver (a microtask).
    await act(async () => {
      await Promise.resolve()
    })
    expect(room()).toBe('')
  })
})

describe("the dock's rules", () => {
  const css = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '../styles/chat.css'),
    'utf8',
  )
  const rule = (selector: RegExp) =>
    css.match(new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`))?.[1]

  it('stand the box under the note, so no row of the dock is drawn on it', () => {
    expect(rule(/\n\.yl-thread__dock > \.yl-chat\[data-docked\]/)).toMatch(
      /margin-top:\s*var\(--yl-note-room, 0px\)/,
    )
    // The room opens within 200 ms, most of it in the first 80; the note shows only then.
    expect(rule(/\n\.yl-thread__dock > \.yl-chat\[data-docked\]:has\(\.yl-chat__note\)/)).toMatch(
      /transition-duration:\s*200ms/,
    )
    const notes = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), '../styles/features/composer.css'),
      'utf8',
    )
    expect(notes).toMatch(
      /\.yl-chat__note \{\s*animation: f-composer-in 160ms ease 80ms backwards;/,
    )
  })

  it("keep /status's band and the note apart", () => {
    expect(rule(/\n\.yl-thread__dock > \.yl-chat\[data-docked\]\[data-status\]/)).toMatch(
      /margin-top:\s*max\(36px, var\(--yl-note-room, 0px\)\)/,
    )
    expect(
      rule(/\n\.yl-thread__dock > \.yl-chat\[data-docked\]\[data-status\] > \.yl-chat__note/),
    ).toMatch(/bottom:\s*calc\(100% \+ 36px \+ 10px\)/)
  })

  it('keeps Latest over the dock, which holds the note now', () => {
    expect(rule(/\n\.yl-thread__jump/)).toMatch(/bottom:\s*calc\(100% \+ 10px\);/)
  })
})
