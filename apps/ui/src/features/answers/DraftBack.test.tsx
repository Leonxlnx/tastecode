// @vitest-environment happy-dom
import { act, createRef, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { keepDraft, keptDraft } from '../drafts/kept'
import { DraftBack } from './DraftBack'
import { handedBack, takeBack, takenAfterAll } from './drafts'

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
function Box({
  field,
  chat = null,
}: {
  field: RefObject<HTMLDivElement | null>
  chat?: string | null
}) {
  return (
    <form>
      <DraftBack
        chat={chat}
        field={field}
        // As the box's own does: where it is told to, with a space after it.
        attach={([file], at) => {
          const chip = document.createElement('span')
          chip.className = 'yl-inline'
          chip.textContent = `[${file!.name}]`
          at!.insertNode(document.createTextNode(' '))
          at!.insertNode(chip)
        }}
      />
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

describe('a message sent before the app closed', () => {
  const back = (item: string, text: string, more: object = {}) =>
    act(() =>
      handedBack({
        type: 'chat.draft',
        chat: 'c1',
        parts: [{ text }],
        why: 'That message wasn’t sent before the app closed.',
        item,
        earlier: true,
        ...more,
      }),
    )

  it('goes above the draft that was written after it, one under the other', () => {
    const field = createRef<HTMLDivElement>()
    act(() => root.render(<Box chat="c1" field={field} />))
    field.current!.textContent = 'and a draft'
    back('m1', '', {
      parts: [{ text: 'look at ' }, { file: { name: 'a.ts', path: '/a.ts' } }, { text: ' first' }],
    })
    back('m2', 'then this')
    expect(field.current!.textContent).toBe('look at [a.ts] first\n\nthen this\n\nand a draft')
    // The server had the first one after all: it goes again, and its blank line with it.
    act(() => takenAfterAll('c1', 'm1'))
    expect(field.current!.textContent).toBe('then this\n\nand a draft')
  })

  it('is there once, above it, in a box drawn with the draft that was kept', () => {
    localStorage.clear()
    keepDraft('c1', 'and a draft')
    back('m1', 'first')
    back('m2', 'then this')
    const field = createRef<HTMLDivElement>()
    const drawn = (node: HTMLDivElement | null) => {
      field.current = node
      if (node) node.textContent = keptDraft('c1')
    }
    act(() =>
      root.render(
        <form>
          <div ref={drawn} />
          <DraftBack chat="c1" field={field} attach={() => {}} />
        </form>,
      ),
    )
    expect(field.current!.textContent).toBe('first\n\nthen this\n\nand a draft')
  })
})
