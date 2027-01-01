// @vitest-environment happy-dom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { drawPicks, insertPick } from './pick-chip'
import { learn } from './picks'
import { useBoxPicks } from './use-picks'

const asked = vi.hoisted(() => vi.fn())
vi.mock('./resources', () => ({ askResources: asked }))

const drawn = vi.fn()
function Box({ words, agent = 'codex' }: { words: string; agent?: string }) {
  const field = useRef<HTMLDivElement>(null)
  useBoxPicks({ field, box: words, cwd: 'E:/p', agent, account: '', drawn })
  return (
    <div
      ref={(el) => {
        field.current = el
        if (el && !el.dataset['filled']) {
          el.dataset['filled'] = 'yes'
          el.textContent = words
        }
      }}
    />
  )
}

let root: Root
let host: HTMLElement
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  asked.mockClear()
  drawn.mockClear()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})
const field = () => host.firstElementChild as HTMLElement
const kinds = () => asked.mock.calls.map(([kind]) => kind as string)

it('asks what a draft’s names stand for and draws them once it is told', async () => {
  await act(async () => root.render(<Box words="use $pdf here" />))
  expect(kinds()).toEqual(['skills', 'servers'])
  expect(field().querySelector('.yl-inline')).toBeNull()
  await act(async () =>
    learn({
      cwd: 'E:/p',
      agent: 'codex',
      kind: 'skills',
      items: [{ id: 'pdf', name: 'pdf', token: '$pdf', description: '', scope: 'Personal' }],
    }),
  )
  expect(field().querySelector<HTMLElement>('.yl-inline')?.dataset['words']).toBe('$pdf')
  expect(drawn).toHaveBeenCalledOnce()
})

it('asks for names pasted in, not for every letter typed', async () => {
  await act(async () => root.render(<Box words="hello" />))
  expect(kinds()).toEqual([])
  const say = (inputType: string, data: string | null) =>
    field().dispatchEvent(new InputEvent('input', { inputType, data, bubbles: true }))
  field().textContent = 'hello @nobody-listed'
  say('insertText', 'd')
  expect(kinds()).toEqual([])
  say('insertFromPaste', null)
  expect(kinds()).toEqual(['skills', 'servers'])
  // As another program types it, by voice say.
  say('insertText', 'hello @nobody-listed')
  expect(kinds()).toHaveLength(4)
})

it('waits with words that were typed until the box is written in again, for Undo’s sake', async () => {
  await act(async () => root.render(<Box words="" />))
  const box = field()
  box.tabIndex = 0
  box.textContent = 'ask @later now'
  box.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }))
  const servers = (...names: string[]) => ({
    cwd: 'E:/p',
    agent: 'codex',
    kind: 'servers' as const,
    items: names.map((id) => ({ id, name: id, token: `@${id}`, description: '', scope: '' })),
  })
  await act(async () => learn(servers('later')))
  expect(box.querySelector('.yl-inline')).toBeNull()
  box.focus()
  await vi.waitFor(() => expect(box.querySelector('.yl-inline')).not.toBeNull())
  // Gone again, while it is written in.
  await act(async () => learn(servers('other')))
  expect(box.querySelector('.yl-inline')).toBeNull()
  expect(box.textContent).toBe('ask @later now')
})

it('leaves the caret where it stood when Undo takes a chip back and Redo brings it', async () => {
  const item = { id: 'pdf', name: 'pdf', token: '$pdf', description: '', scope: 'Personal' }
  learn({ cwd: 'E:/p', agent: 'codex', kind: 'skills', items: [item] })
  await act(async () => root.render(<Box words="" />))
  const box = field()
  box.tabIndex = 0
  box.textContent = 'use $pdf and $pdf on it'
  box.focus()
  getSelection()!.collapse(box.firstChild, 20)
  const was = document.execCommand
  document.execCommand = ((_command: string, _ui: boolean, html: string) => {
    const range = getSelection()!.getRangeAt(0)
    range.deleteContents()
    range.insertNode(range.createContextualFragment(html))
    return true
  }) as typeof document.execCommand
  drawPicks(box)
  document.execCommand = was
  expect(box.querySelectorAll('.yl-inline')).toHaveLength(2)
  const step = (inputType: string, change: () => void) => {
    box.dispatchEvent(new InputEvent('beforeinput', { inputType, bubbles: true }))
    change()
    box.dispatchEvent(new InputEvent('input', { inputType, bubbles: true }))
  }
  // As the browser takes a step back: what it went in over is there again, and selected.
  const drawn = [...box.childNodes]
  step('historyUndo', () => {
    box.textContent = 'use $pdf and $pdf on it'
    getSelection()!.setBaseAndExtent(box.firstChild!, 4, box.firstChild!, 17)
  })
  expect(getSelection()!.isCollapsed).toBe(true)
  expect(getSelection()!.focusOffset).toBe(20)
  step('historyRedo', () => {
    box.replaceChildren(...drawn)
    getSelection()!.collapse(box, 4)
  })
  expect(getSelection()!.focusNode).toBe(box.lastChild)
  expect(getSelection()!.focusOffset).toBe(3)
  // What a person had selected is the browser's to put back.
  step('historyUndo', () =>
    getSelection()!.setBaseAndExtent(box.firstChild!, 0, box.firstChild!, 3),
  )
  expect(getSelection()!.toString()).toBe('use')
})

it('has the caret behind the space of a chip at the very end when Redo brings it', async () => {
  const item = { id: 'pdf', name: 'pdf', token: '$pdf', description: '', scope: 'Personal' }
  learn({ cwd: 'E:/p', agent: 'codex', kind: 'skills', items: [item] })
  await act(async () => root.render(<Box words="" />))
  const box = field()
  box.tabIndex = 0
  const redone = (words: string, put: () => void) => {
    box.textContent = words
    box.focus()
    getSelection()!.collapse(box.firstChild, words.length)
    const was = document.execCommand
    document.execCommand = ((_command: string, _ui: boolean, html: string) => {
      const range = getSelection()!.getRangeAt(0)
      range.deleteContents()
      range.insertNode(range.createContextualFragment(html))
      return true
    }) as typeof document.execCommand
    put()
    document.execCommand = was
    const drawn = [...box.childNodes]
    const step = (inputType: string, change: () => void) => {
      box.dispatchEvent(new InputEvent('beforeinput', { inputType, bubbles: true }))
      change()
      box.dispatchEvent(new InputEvent('input', { inputType, bubbles: true }))
      const { focusNode, focusOffset } = getSelection()!
      return focusNode!.textContent!.slice(0, focusOffset)
    }
    return [
      step('historyUndo', () => (box.textContent = words)),
      // The browser leaves the caret between the chip and its space.
      step('historyRedo', () => {
        box.replaceChildren(...drawn)
        getSelection()!.collapse(box, 2)
      }),
    ]
  }
  // Pasted, and picked from the menu.
  expect(redone('make it a $pdf', () => drawPicks(box, true))).toEqual(['make it a $pdf', ' '])
  expect(
    redone('see $pd', () => {
      const over = document.createRange()
      over.setStart(box.firstChild!, 4)
      over.setEnd(box.firstChild!, 7)
      insertPick(box, over, '$pdf')
    }),
  ).toEqual(['see $pd', ' '])
})

it('asks whether a name known from elsewhere is there for this chat', async () => {
  const look = { id: 'else', name: 'else', token: '$else', description: '', scope: '' }
  learn({ cwd: 'E:/other', agent: 'claude', kind: 'skills', items: [look] })
  // Nobody has read the skills of this agent in this project yet.
  await act(async () => root.render(<Box words="use $else here" agent="pi" />))
  expect(field().querySelector('.yl-inline')).not.toBeNull()
  expect(kinds()).toEqual(['skills', 'servers'])
  await act(async () => learn({ cwd: 'E:/p', agent: 'pi', kind: 'skills', items: [] }))
  expect(field().querySelector('.yl-inline')).toBeNull()
})
