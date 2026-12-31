// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

const sent: unknown[] = []
vi.mock('../../host', () => ({
  host: {
    engine: true,
    on: () => {},
    send: (message: { chat: string; watch: boolean }) =>
      void sent.push([message.chat, message.watch]),
  },
}))
const { useHelpersOf } = await import('./store')

function List({ of }: { of: string[] }) {
  return <p>{useHelpersOf(of, true).size}</p>
}

it('goes on following the same chats when only their order changes', () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.createElement('div'))
  act(() => root.render(<List of={['b', 'a']} />))
  expect(sent.splice(0)).toEqual([
    ['a', true],
    ['b', true],
  ])
  act(() => root.render(<List of={['a', 'b']} />))
  expect(sent).toEqual([])
  act(() => root.unmount())
  expect(sent).toEqual([
    ['a', false],
    ['b', false],
  ])
})
