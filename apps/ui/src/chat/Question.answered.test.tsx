// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatItem } from '@yolren/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  request: async () => ({}),
}))
vi.mock('../Tip', () => ({ Tip: () => null }))

const { Question } = await import('./items')

let root: Root | null = null
afterEach(async () => {
  await act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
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
