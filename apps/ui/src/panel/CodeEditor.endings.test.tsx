// @vitest-environment happy-dom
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
})
