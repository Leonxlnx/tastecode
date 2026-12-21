// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Steps, type Tool } from './items'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as { Worker?: unknown }).Worker ??= class {
  onmessage = null
  postMessage() {}
  terminate() {}
  addEventListener() {}
  removeEventListener() {}
}

let host: HTMLElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const write = (state: Tool['state']): Tool => ({
  id: 'w1',
  kind: 'tool',
  tool: 'edit',
  name: 'Write',
  title: 'Write',
  detail: 'notiz.txt',
  state,
  file: { path: 'notiz.txt', added: 1, removed: 0, created: true },
  hunks: [{ oldStart: 0, newStart: 1, lines: ['+hallo'] }],
})

describe('a step waiting for approval', () => {
  it('reads as waiting, its patch as what it will write', () => {
    act(() => root.render(<Steps chat="c1" items={[write('asking')]} live />))
    const row = host.querySelector('.yl-tl .yl-tl__row')!
    expect(row.querySelector('.yl-tl__note')?.textContent).toBe('Waiting')
    expect(row.querySelector('.yl-th__counts')).toBeNull()
    expect(host.querySelector('.yl-tl__will')?.textContent).toBe(
      'Will be written once you allow it',
    )
  })

  it('reads as done with its counts once allowed', () => {
    act(() => root.render(<Steps chat="c1" items={[write('done')]} live={false} />))
    const row = host.querySelector('.yl-tl .yl-tl__row')!
    expect(row.querySelector('.yl-tl__note')).toBeNull()
    expect(row.querySelector('.yl-th__counts')?.textContent).toBe('+1')
    expect(host.querySelector('.yl-tl__will')).toBeNull()
  })
})

describe('a step whose title carries its object', () => {
  it('shows the verb and the query, never a dangling colon', () => {
    const search = (title: string): Tool => ({
      id: 's1',
      kind: 'tool',
      tool: 'web',
      name: 'web_search',
      title,
      state: 'done',
      output: 'result one',
    })
    act(() =>
      root.render(<Steps chat="c1" items={[search('Web search: tide tables')]} live={false} />),
    )
    expect(host.querySelector('.yl-tl .yl-tl__title')?.textContent).toBe('Web search')
    expect(host.querySelector('.yl-tl .yl-tl__detail')?.textContent).toBe('tide tables')
    act(() => root.render(<Steps chat="c1" items={[search('Web search:')]} live={false} />))
    expect(host.querySelector('.yl-tl .yl-tl__title')?.textContent).toBe('Web search')
    expect(host.querySelector('.yl-tl .yl-tl__detail')).toBeNull()
  })
})
