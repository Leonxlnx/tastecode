// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Steps, type Tool } from './items'

const { opened } = vi.hoisted(() => ({ opened: vi.fn() }))
vi.mock('../features/links/open', async (actual) => ({
  ...(await actual<typeof import('../features/links/open')>()),
  openWebLink: opened,
}))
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

const dev = (over: Partial<Tool>): Tool => ({
  id: 'r1',
  kind: 'tool',
  tool: 'run',
  name: 'shell',
  title: 'Run',
  detail: 'pnpm dev',
  state: 'running',
  output: 'Local: http://localhost:5173/',
  ...over,
})
const page = () => host.querySelector<HTMLButtonElement>('.yl-tl__page')

it('opens the page a command serves from its row, and leaves the row folded', () => {
  act(() => root.render(<Steps chat="c1" items={[dev({ page: 'http://localhost:5173/' })]} live />))
  expect(page()?.textContent).toBe('localhost:5173')
  act(() => page()!.click())
  expect(opened).toHaveBeenCalledWith('http://localhost:5173/', expect.anything())
  expect(host.querySelector('.yl-tl__row')?.getAttribute('aria-expanded')).toBe('false')
})

it('has no such button on any other row', () => {
  act(() => root.render(<Steps chat="c1" items={[dev({})]} live />))
  expect(page()).toBeNull()
})
