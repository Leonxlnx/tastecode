// @vitest-environment happy-dom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
