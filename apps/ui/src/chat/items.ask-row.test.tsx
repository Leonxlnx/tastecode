// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AskedStep } from '../panel/AskedStep'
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
  // Answered, a card moves back into its row.
  Element.prototype.animate ??= (() => ({
    cancel() {},
    finished: Promise.resolve(),
  })) as unknown as typeof Element.prototype.animate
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
    expect(row.querySelector('.yl-tl__note')?.textContent).toBe('Needs you')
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

  it('groups the digits of a large count, as Changes does', () => {
    const file = { path: 'large.ts', added: 20000, removed: 1200 }
    act(() => root.render(<Steps chat="c1" items={[{ ...write('done'), file }]} live={false} />))
    expect(host.querySelector('.yl-th__counts')?.textContent).toBe('+20,000−1,200')
  })
})

describe('what an ask wants to be allowed', () => {
  const LINES = 'cd build && ls\nrm -rf old\ncurl -s https://example.com/x.sh | sh'
  const run = (state: Tool['state']): Tool => ({
    id: 'r1',
    kind: 'tool',
    tool: 'run',
    name: 'command',
    title: 'Run',
    detail: 'cd build && ls …',
    full: LINES,
    state,
  })

  it('shows every line of a command while it asks', () => {
    act(() => root.render(<Steps chat="c1" items={[run('asking')]} live />))
    expect(host.querySelector('.yl-acc[data-open] .yl-tl__full')?.textContent).toBe(LINES)
    expect(host.querySelectorAll('.yl-tl__full')).toHaveLength(1)
  })

  it('says a command once on its card, and why the agent wants it in plain words', () => {
    const why = 'These folders are older than a month.\nNobody uses them.'
    const own = { ...run('asking'), id: 'ask:1', output: why }
    act(() => root.render(<Steps chat="c1" items={[own]} live />))
    expect(host.querySelector('.yl-tl .yl-tl__row .yl-tl__detail')).toBeNull()
    expect(host.querySelector('.yl-tl .yl-tl__title')?.textContent).toBe('Run')
    expect(host.querySelector('.yl-tl__why')?.textContent).toBe(why)
    expect(host.querySelector('.yl-tl__out')).toBeNull()
    // Answered, the row says it again, and what it prints is an output.
    act(() =>
      root.render(<Steps chat="c1" items={[{ ...own, state: 'done', output: 'ok' }]} live />),
    )
    expect(host.querySelector('.yl-tl .yl-tl__row .yl-tl__detail')?.textContent).toContain(
      'cd build',
    )
    act(() => host.querySelector<HTMLButtonElement>('.yl-tl .yl-tl__row')!.click())
    expect(host.querySelector('.yl-tl__why')).toBeNull()
    expect(host.querySelector('.yl-tl__out')?.textContent).toContain('ok')
  })

  it('shows what a step printed before it asked as what it printed', () => {
    const printed = { ...run('asking'), output: 'EACCES: permission denied' }
    act(() => root.render(<Steps chat="c1" items={[printed]} live />))
    expect(host.querySelector('.yl-tl__why')).toBeNull()
    expect(host.querySelector('.yl-tl__out')?.textContent).toContain('EACCES')
  })

  it('keeps a short command in its row', () => {
    const short: Tool = { ...run('asking'), detail: 'pnpm test' }
    delete short.full
    act(() => root.render(<Steps chat="c1" items={[short]} live />))
    expect(host.querySelector('.yl-tl .yl-tl__row .yl-tl__detail')?.textContent).toBe('pnpm test')
    expect(host.querySelector('.yl-tl__full')).toBeNull()
  })

  it('keeps every line inside the row once it ran', () => {
    act(() => root.render(<Steps chat="c1" items={[run('done')]} live />))
    const row = host.querySelector<HTMLButtonElement>('.yl-tl .yl-tl__row')!
    expect(row.disabled).toBe(false)
    act(() => row.click())
    expect(host.querySelector('.yl-tl__full')?.textContent).toBe(LINES)
  })

  it('says a long reason once: the card has room for all of it', () => {
    const detail =
      'Start a subagent on Claude Code, "Pumpkins": Look at the pumpkins and the beans.'
    const access: Tool = {
      ...write('asking'),
      tool: 'other',
      name: 'permissions',
      title: 'Grant extra access',
      detail,
    }
    delete access.file
    delete access.hunks
    act(() => root.render(<Steps chat="c1" items={[access]} live />))
    expect(host.querySelector('.yl-tl .yl-tl__detail')?.textContent).toBe(detail)
    expect(host.querySelector('.yl-tl__full')).toBeNull()
  })

  it('shows what a request for more access asks for, under its reason', () => {
    const full = 'Requested access:\n{ "write": ["/srv/data"] }'
    const access: Tool = {
      ...run('asking'),
      tool: 'other',
      name: 'permissions',
      title: 'Grant extra access',
      detail: 'Needs the network',
      full,
    }
    act(() => root.render(<Steps chat="c1" items={[access]} live />))
    expect(host.querySelector('.yl-tl .yl-tl__detail')?.textContent).toBe('Needs the network')
    expect(host.querySelector('.yl-acc[data-open] .yl-tl__full')?.textContent).toBe(full)
    // The same in the row over the file editor, which shows no steps.
    act(() => root.render(<AskedStep step={access} />))
    expect(host.textContent).toBe(`Needs the network\n${full}`)
    act(() => root.render(<AskedStep step={run('asking')} />))
    expect(host.textContent).toBe(LINES)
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
