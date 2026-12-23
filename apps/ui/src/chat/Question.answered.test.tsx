// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatItem } from '@yolren/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const sent = vi.hoisted(() => vi.fn())
vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: sent, on: () => () => {} },
  request: async () => ({}),
}))
vi.mock('../Tip', () => ({ Tip: () => null }))

const { Question } = await import('./items')
type QuestionKeys = import('./items').QuestionKeys

let root: Root | null = null
afterEach(async () => {
  await act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  sent.mockClear()
})

describe('a question answered from the keyboard', () => {
  it('picks question by question, sends once all have an answer, and skips', async () => {
    const options = (...labels: string[]) => labels.map((label) => ({ label }))
    const item = {
      id: 'q1',
      kind: 'question',
      state: 'open',
      questions: [
        { question: 'Which kinds?', options: options('News', 'Shop'), multi: true },
        { question: 'Which colour?', options: options('Red', 'Blue'), multi: false },
      ],
    } as unknown as Extract<ChatItem, { kind: 'question' }>
    const keys: { current: QuestionKeys | null } = { current: null }
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    await act(() => root!.render(<Question chat="c1" item={item} keys={keys} />))
    const answers = () => sent.mock.calls.filter(([m]) => m.type === 'chat.answer')
    await act(() => keys.current!.pick(1))
    await act(() => keys.current!.send())
    expect(answers()).toHaveLength(0)
    // A key past the options picks nothing.
    await act(() => keys.current!.pick(5))
    await act(() => keys.current!.pick(1))
    await act(() => keys.current!.send())
    expect(answers().at(-1)?.[0]).toMatchObject({
      chat: 'c1',
      item: 'q1',
      allow: true,
      answers: { 'Which kinds?': 'Shop', 'Which colour?': 'Blue' },
    })
    await act(() => keys.current!.skip())
    expect(answers().at(-1)?.[0]).toMatchObject({ item: 'q1', allow: false })
  })
})

describe('an answered question', () => {
  it('shows the question on its line and the answer as its own chip', async () => {
    const item = {
      id: 'q1',
      kind: 'question',
      state: 'answered',
      questions: [{ question: 'What should the page be for?', options: [] }],
      answers: { 'What should the page be for?': 'Bakery' },
    } as unknown as Extract<ChatItem, { kind: 'question' }>
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    await act(() => root!.render(<Question chat="c1" item={item} />))
    const line = box.querySelector('.yl-q[data-done] .yl-q__line')!
    expect(line.querySelector('.yl-q__asked')?.textContent).toBe('What should the page be for?')
    expect(line.querySelector('.yl-q__answer')?.textContent).toBe('Bakery')
    expect(line.querySelector('.yl-q__answer svg')).not.toBeNull()
  })
})
