// @vitest-environment happy-dom
import { act, createRef, useRef, useState, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Attachment, Part } from '../../message'
import { keepDraft, keptDraft, useKeptDraft } from '../drafts/kept'
import type { Shelf } from '../drafts/shelf'
import { DraftBack } from './DraftBack'
import { handedBack, takeAll, takeBack, takenAfterAll } from './drafts'

/** The files of kept drafts. */
const onShelf = vi.hoisted(() => new Map<string, unknown>())
vi.mock('../drafts/shelf', () => ({
  shelf: (): Shelf<unknown> => ({
    get: async (key) => onShelf.get(key),
    put: async (key, value) => !!onShelf.set(key, value),
    drop: async (key) => void onShelf.delete(key),
    keys: async () => [...onShelf.keys()],
  }),
}))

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

  describe.each([
    ['in the same run', () => {}],
    // The window goes before its box took them: the kept draft is all there is.
    ['after the app closed once more', () => void takeAll('c1')],
  ])('leaves the draft’s files where they are in it, %s', (_when, then) => {
    /** The chat's box as it is drawn with its kept draft: the words at once, a file later. */
    function Kept({ field }: { field: RefObject<HTMLDivElement | null> }) {
      const [parts, setParts] = useState<Part[]>([])
      const all = useRef(new Map<number, Attachment>())
      useKeptDraft(field, 'c1', parts, setParts, all, useRef(new Set<number>()))
      return <Box chat="c1" field={field} />
    }

    async function drawn() {
      const field = createRef<HTMLDivElement>()
      await act(async () => root.render(<Kept field={field} />))
      await act(async () => await new Promise((done) => setTimeout(done)))
      return [...field.current!.childNodes]
        .map((node) => (node instanceof Text ? node.data : '[a.txt]'))
        .join('')
    }

    beforeEach(() => {
      localStorage.clear()
      onShelf.set('f1', { file: new File(['x'], 'a.txt'), size: '1 B' })
      // In a browser a range moves along as text before it is taken out; happy-dom's stay.
      const ranges: Range[] = []
      const make = document.createRange.bind(document)
      vi.spyOn(document, 'createRange').mockImplementation(() => {
        ranges.push(make())
        return ranges.at(-1)!
      })
      const cut = Text.prototype.deleteData
      vi.spyOn(Text.prototype, 'deleteData').mockImplementation(function (this: Text, from, count) {
        const after = ranges
          .filter((range) => range.startContainer === this && range.startOffset > from)
          .map((range) => ({ range, to: Math.max(from, range.startOffset - count) }))
        cut.call(this, from, count)
        for (const { range, to } of after) {
          range.setStart(this, to)
          range.collapse(true)
        }
      })
    })
    afterEach(() => vi.restoreAllMocks())

    it('under several messages', async () => {
      keepDraft('c1', 'see  and fix it', [{ name: 'f1', at: 4 }])
      back('m1', 'first')
      back('m2', 'then this')
      then()
      expect(await drawn()).toBe('first\n\nthen this\n\nsee [a.txt] and fix it')
    })

    it('when one of them was taken after all', async () => {
      keepDraft('c1', 'see  and fix it', [{ name: 'f1', at: 4 }])
      back('m1', 'first')
      back('m2', 'then this')
      takenAfterAll('c1', 'm1')
      then()
      expect(await drawn()).toBe('then this\n\nsee [a.txt] and fix it')
    })

    it('with no words of its own', async () => {
      keepDraft('c1', '', [{ name: 'f1', at: 0 }])
      back('m1', 'first')
      then()
      expect(await drawn()).toBe('first\n\n[a.txt]')
    })

    it('under a message that is only a file itself', async () => {
      keepDraft('c1', '', [{ name: 'f1', at: 0 }])
      back('m1', '', { parts: [{ file: { name: 'b.txt', path: '/b.txt' } }] })
      expect(await drawn()).toBe('[a.txt]\n\n[a.txt]')
    })
  })
})
