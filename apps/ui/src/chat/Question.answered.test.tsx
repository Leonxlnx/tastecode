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
const { MEASURED } = await import('./follow')
type QuestionKeys = import('./items').QuestionKeys

let root: Root | null = null
afterEach(async () => {
  await act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  sent.mockClear()
})

describe('a question answered from the keyboard', () => {
  const options = (...labels: string[]) => labels.map((label) => ({ label }))
  const KINDS = {
    question: 'Which kinds?',
    options: options('News', 'Shop', 'Blog'),
    multi: true,
  }
  const COLOUR = {
    question: 'Which colour?',
    options: options('Red', 'Blue', 'Green'),
    multi: false,
  }
  async function open(...questions: object[]) {
    const item = { id: 'q1', kind: 'question', state: 'open', questions } as unknown as Extract<
      ChatItem,
      { kind: 'question' }
    >
    const keys: { current: QuestionKeys | null } = { current: null }
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    await act(() => root!.render(<Question chat="c1" item={item} keys={keys} />))
    return {
      /** Presses, one after the other: digits, or a key by its name. */
      async press(...presses: (number | 'send' | 'skip')[]) {
        for (const one of presses)
          await act(() =>
            typeof one === 'number' ? keys.current!.pick(one - 1) : keys.current![one](),
          )
      },
      /** The question the digits go to. */
      on: () => box.querySelector('[aria-current]')?.getAttribute('aria-label'),
      answers: () => sent.mock.calls.flatMap(([m]) => (m.type === 'chat.answer' ? [m] : [])),
    }
  }

  it('picks question by question, sends once all have an answer, and skips', async () => {
    const { press, on, answers } = await open(COLOUR, KINDS)
    expect(on()).toBe('Which colour?')
    // A key past the options picks nothing.
    await press(2, 'send', 5)
    expect(answers()).toHaveLength(0)
    expect(on()).toBe('Which kinds?')
    await press(2, 'send')
    expect(answers().at(-1)).toMatchObject({
      chat: 'c1',
      item: 'q1',
      allow: true,
      answers: { 'Which kinds?': 'Shop', 'Which colour?': 'Blue' },
    })
    await press('skip')
    expect(answers().at(-1)).toMatchObject({ item: 'q1', allow: false })
  })

  it('stays on a question that takes several answers until it is told to go on', async () => {
    const { press, on, answers } = await open(KINDS, COLOUR)
    // Three ticks, one of them taken back.
    await press(1, 2, 3, 2)
    expect(on()).toBe('Which kinds?')
    await press('send')
    expect(answers()).toHaveLength(0)
    expect(on()).toBe('Which colour?')
    await press(1, 3)
    expect(on()).toBe('Which colour?')
    await press('send')
    expect(answers().map((one) => one.answers)).toEqual([
      { 'Which kinds?': 'News, Blog', 'Which colour?': 'Green' },
    ])
  })
})

describe('an answered question', () => {
  it('says it was measured as its card walks to the answer, so the chat stays at its end', async () => {
    const question = { question: 'Which colour?', options: [{ label: 'Green' }] }
    const item = { id: 'q1', kind: 'question', questions: [question] }
    const asked = { ...item, state: 'open' } as unknown as Extract<ChatItem, { kind: 'question' }>
    const answered = { ...asked, state: 'answered', answers: { 'Which colour?': 'Green' } }
    const seen: string[] = []
    const height = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(() => ({ height: 240 }) as DOMRect)
    const animate = vi.fn(() => {
      seen.push('walk')
      return { playState: 'running' } as Animation
    })
    HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate
    const box = document.createElement('div')
    box.addEventListener(MEASURED, () => seen.push('measured'))
    document.body.append(box)
    root = createRoot(box)
    await act(() => root!.render(<Question chat="c1" item={asked} />))
    expect(seen).toEqual([])
    await act(() => root!.render(<Question chat="c1" item={answered as typeof asked} />))
    expect(seen).toEqual(['walk', 'measured'])
    height.mockRestore()
  })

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

  it('says that the agent went on by itself when nobody answered', async () => {
    const item = {
      id: 'q1',
      kind: 'question',
      state: 'answered',
      questions: [{ question: 'Which colour?', options: [{ label: 'Green' }] }],
      answers: {},
      letGo: { by: 'wait', minutes: 5 },
    } as unknown as Extract<ChatItem, { kind: 'question' }>
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    await act(() => root!.render(<Question chat="c1" item={item} />))
    expect(box.querySelector('.yl-q__asked')?.textContent).toBe('Which colour?')
    expect(box.querySelector('.f-wait-over')?.textContent).toBe(
      'No answer in 5 min, so the agent went on by itself',
    )
  })
})
