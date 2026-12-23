// @vitest-environment happy-dom
import { redo, undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EditorHandle } from './CodeEditor'

vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../Tip', () => ({ Tip: () => null }))

const { default: CodeEditor } = await import('./CodeEditor')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let place: HTMLDivElement
const handle = createRef<EditorHandle>()

const draw = (text: string) =>
  act(async () =>
    root.render(
      <CodeEditor
        ref={handle}
        path="E:/work/run.bat"
        text={text}
        readOnly={false}
        onDirty={() => {}}
        onSave={() => {}}
      />,
    ),
  )
const view = () => EditorView.findFromDOM(place.querySelector<HTMLElement>('.cm-editor')!)!
const type = (from: number, insert: string, to = from) =>
  act(async () => view().dispatch({ changes: { from, to, insert } }))
const status = () => place.querySelector('.yl-status')?.textContent ?? ''

beforeEach(() => {
  place = document.createElement('div')
  document.body.append(place)
  root = createRoot(place)
})
afterEach(async () => {
  await act(async () => root.unmount())
  place.remove()
})

describe('a file’s line endings in the editor', () => {
  it('stay CRLF in what is saved', async () => {
    await draw('a\r\nb\r\nc\r\n')
    await type(1, 'x')
    expect(handle.current!.text()).toBe('ax\r\nb\r\nc\r\n')
    expect(status()).toContain('CRLF')
  })

  it('break pasted lines, and new ones, as the file does', async () => {
    await draw('a\r\nb\r\n')
    await type(1, '\none\ntwo')
    expect(view().state.doc.lines).toBe(5)
    expect(handle.current!.text()).toBe('a\r\none\r\ntwo\r\nb\r\n')
  })

  it('stay as they are when the file is read again after a change on disk', async () => {
    await draw('a\r\nb\r\nc\r\n')
    await act(async () => handle.current!.load('a\r\nB\r\nc\r\n'))
    expect(view().state.doc.toString()).toBe('a\nB\nc\n')
    expect(view().state.doc.lines).toBe(4)
    expect(handle.current!.text()).toBe('a\r\nB\r\nc\r\n')
  })

  it('follow the file when it was written with others meanwhile', async () => {
    await draw('a\r\nb\r\n')
    await act(async () => handle.current!.load('a\nb\n'))
    expect(handle.current!.text()).toBe('a\nb\n')
    expect(status()).toContain('LF')
    expect(status()).not.toContain('CRLF')
  })

  it('are kept line by line in a file that mixes them', async () => {
    const mixed = 'one\r\ntwo\nthree\r\n\n\r\nfour\rfive\r\nend'
    await draw(mixed)
    expect(handle.current!.text()).toBe(mixed)
    await type(0, 'zero\n')
    await type(view().state.doc.length, '!')
    expect(handle.current!.text()).toBe('zero\r\none\r\ntwo\nthree\r\n\n\r\nfour\rfive\r\nend!')
    // The line break after "two" deleted: the others keep theirs.
    const at = view().state.doc.toString().indexOf('\nthree')
    await type(at, ' ', at + 1)
    expect(handle.current!.text()).toBe('zero\r\none\r\ntwo three\r\n\n\r\nfour\rfive\r\nend!')
  })

  describe('in a file that mixes them, after undo', () => {
    const mixed = 'a\nb\nc\r\nd\r\ne\nf\n'
    const text = () => handle.current!.text()
    const back = () => act(async () => void undo(view()))
    const forth = () => act(async () => void redo(view()))

    it('come back with the lines that were deleted, and go with them again', async () => {
      await draw(mixed)
      await type(2, '', 8)
      expect(text()).toBe('a\ne\nf\n')
      await back()
      expect(text()).toBe(mixed)
      await forth()
      expect(text()).toBe('a\ne\nf\n')
      await back()
      expect(text()).toBe(mixed)
      await type(0, 'x\n')
      expect(text()).toBe(`x\n${mixed}`)
    })

    it('come back where several deletions are undone in one go', async () => {
      await draw(mixed)
      // Backspace from the end of "d" to "b": one step for undo.
      for (let at = 7; at > 3; at--)
        await act(async () =>
          view().dispatch({ changes: { from: at - 1, to: at }, userEvent: 'delete.backward' }),
        )
      expect(text()).toBe('a\nb\r\ne\nf\n')
      await back()
      expect(text()).toBe(mixed)
    })

    it('come back over a line break that was typed over', async () => {
      await draw(mixed)
      await type(5, ' ', 6)
      expect(text()).toBe('a\nb\nc d\r\ne\nf\n')
      await back()
      expect(text()).toBe(mixed)
      await type(5, '\n\n', 6)
      expect(text()).toBe('a\nb\nc\n\nd\r\ne\nf\n')
      await back()
      expect(text()).toBe(mixed)
    })

    it('stay as the file has them now where nothing was deleted', async () => {
      await draw(mixed)
      await type(1, 'x')
      // Written elsewhere with one kind of line break.
      await act(async () => handle.current!.load(mixed.replace('a', 'ax').replaceAll('\r', '')))
      await back()
      expect(text()).toBe('a\nb\nc\nd\ne\nf\n')
    })
  })
})
