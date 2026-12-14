// @vitest-environment happy-dom
import { act, createRef, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DraftBack } from './DraftBack'
import { handedBack, takeBack } from './drafts'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement

beforeEach(() => {
  takeBack(null)
  // happy-dom draws nothing: every box counts as in view.
  HTMLElement.prototype.checkVisibility ??= () => true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** New chat's box as Composer draws it: the hand-back first, then the field. */
function Box({ field }: { field: RefObject<HTMLDivElement | null> }) {
  return (
    <form>
      <DraftBack chat={null} field={field} attach={() => {}} />
      <div ref={field} contentEditable />
    </form>
  )
}

describe('a message handed back to New chat', () => {
  it('lands in a box drawn after it was handed back (the tab turning back to New chat)', async () => {
    // A new chat the server refused: its message comes back before New chat's box is there.
    handedBack({
      type: 'chat.draft',
      chat: 'new-1',
      parts: [{ text: 'Reply with the word ok.' }],
      why: 'That message wasn’t sent: no agent.',
      gone: true,
    })
    const field = createRef<HTMLDivElement>()
    act(() => root.render(<Box field={field} />))
    await act(async () => await Promise.resolve())
    expect(field.current?.textContent).toBe('Reply with the word ok.')
    expect(host.querySelector('.yl-chat__note')?.textContent).toBe(
      'That message wasn’t sent: no agent.',
    )
  })

  it('lands in a box already drawn', async () => {
    const field = createRef<HTMLDivElement>()
    act(() => root.render(<Box field={field} />))
    act(() =>
      handedBack({
        type: 'chat.draft',
        chat: 'new-2',
        parts: [{ text: 'Fix the header' }],
        why: 'That message wasn’t sent.',
        gone: true,
      }),
    )
    expect(field.current?.textContent).toBe('Fix the header')
  })
})
