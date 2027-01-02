// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Steps, type Tool } from './items'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
// A running step's icon draws in a worker, which happy-dom has none of.
;(globalThis as { Worker?: unknown }).Worker ??= class {
  onmessage = null
  postMessage() {}
  terminate() {}
  addEventListener() {}
  removeEventListener() {}
}

let n = 0
const row = (over: Partial<Tool> & Pick<Tool, 'tool' | 'title'>): Tool => ({
  id: `s${++n}`,
  kind: 'tool',
  name: over.tool,
  state: 'done',
  ...over,
})
const read = (file: string) => row({ tool: 'read', title: 'Read', detail: file })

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

/** The group's header when it shows (its fold open), else undefined. */
const header = (items: Tool[], live: boolean) => {
  act(() => root.render(<Steps chat="c" items={items} live={live} />))
  const sum = host.querySelector('.yl-steps__sum')
  return sum?.closest('[data-open]') ? sum.textContent : undefined
}

it('calls a subagent stopped that you or the app’s end stopped, and counts it as no failure', () => {
  const agent = (state: 'done' | 'failed' | 'stopped') =>
    row({
      tool: 'agent',
      title: 'Subagent',
      detail: state,
      // As the engine makes the row (engine/chat/items.ts).
      state: state === 'failed' ? 'failed' : 'done',
      helper: { item: state, state, at: 1 },
    })
  const items = [agent('done'), agent('failed'), agent('stopped'), agent('stopped')]
  expect(header(items, false)).toBe('Started 4 subagents (1 failed)')
  const notes = [...host.querySelectorAll('.yl-tl')].map(
    (one) => one.querySelector('.yl-tl__note')?.textContent,
  )
  expect(notes).toEqual([undefined, 'Failed', 'Stopped', 'Stopped'])
  // How it ended, then how long that took, as in the Tasks tab.
  const long = { ...agent('failed').helper!, type: 'Explore', ms: 68_000 }
  header([{ ...agent('failed'), helper: long }], false)
  expect(host.querySelector('.f-subagents-meta')!.textContent).toBe('ExploreFailed1m 8s')
})

it('shows a subagent that needs you or waits its turn as waiting, not as at work', () => {
  const agent = (more: Partial<NonNullable<Tool['helper']>>) =>
    row({
      tool: 'agent',
      title: 'Subagent',
      detail: 'Check the links',
      state: 'running',
      helper: { item: `h${n}`, state: 'running', at: 1, ...more },
    })
  const items = [agent({}), agent({ needs: 'approval' }), agent({ queued: true })]
  act(() => root.render(<Steps chat="c" items={items} live />))
  const marks = [...host.querySelectorAll('.yl-tl .yl-tl__icon')].map((one) =>
    one.querySelector('.f-work__mark')!.hasAttribute('data-works'),
  )
  expect(marks).toEqual([true, false, false])
  const states = [...host.querySelectorAll('.yl-tl .f-subagents-meta')].map(
    (one) => one.textContent,
  )
  expect(states.slice(1)).toEqual(['Needs you', 'Waiting its turn'])
})

describe("a group of steps' header counts only steps that have ended", () => {
  it('never counts a command that still waits for approval (E5)', () => {
    const asking = row({ tool: 'run', title: 'Run', detail: 'npm test', state: 'asking' })
    expect(header([read('a'), read('b'), read('c'), asking], true)).toBe('Read 3 files')
    expect(header([read('a'), read('b'), read('c'), asking], false)).toBe('Read 3 files')
    expect(header([asking], true)).toBeUndefined()
  })

  it('never counts a step still running once something came after the group', () => {
    // The agent writes while a helper or a command of its group still runs: the group is no
    // longer the newest row, but its running step has not ended.
    const running = row({ tool: 'run', title: 'Run', detail: 'pnpm dev', state: 'running' })
    const said = header([read('a'), read('b'), read('c'), running], false)
    expect(said).toBe('Read 3 files')
  })
})

// happy-dom draws no animations.
Element.prototype.animate ??= (() => ({ cancel() {}, onfinish: null })) as never

it('keeps a step in sight that you allowed, and holds back one that only starts', () => {
  const step = (id: string, state: Tool['state']): Tool => ({
    ...row({ tool: 'run', title: 'Run', detail: id, state }),
    id,
    at: Date.now(),
  })
  const shows = () =>
    [...host.querySelectorAll('.yl-tl')]
      .filter((one) => one.closest('.yl-acc')!.hasAttribute('data-open'))
      .map((one) => one.textContent)
  const draw = (...items: Tool[]) => act(() => root.render(<Steps chat="c" items={items} live />))
  draw(step('npm publish', 'asking'))
  expect(shows()).toHaveLength(1)
  // It was there as it asked: taken away for its first two seconds it went and came back.
  draw(step('npm publish', 'running'), step('npm test', 'running'))
  expect(shows()).toHaveLength(1)
  expect(shows()[0]).toContain('npm publish')
})

describe('many subagents at work at once', () => {
  const agent = (detail: string, state: Tool['state']) =>
    row({ tool: 'agent', title: 'Subagent', detail, state })
  const shown = () =>
    [...host.querySelectorAll('.yl-tl')]
      .filter((el) => el.closest('.yl-acc')!.hasAttribute('data-open'))
      .map((el) => el.querySelector('.yl-tl__detail')!.textContent)

  it('keeps those at work in sight and folds the ended ones between them', () => {
    const items = [
      agent('a', 'done'),
      agent('b', 'running'),
      agent('c', 'done'),
      agent('d', 'failed'),
      agent('e', 'running'),
      agent('f', 'done'),
    ]
    expect(header(items, true)).toBe('Finished 4 subagents (1 failed)')
    expect(shown()).toEqual(['b', 'e'])
  })

  it('keeps the ended ones folded while a step of the agent asks', () => {
    const items = [
      agent('a', 'running'),
      agent('b', 'done'),
      agent('c', 'done'),
      row({ tool: 'run', title: 'Run', detail: 'rm -rf build', state: 'asking' }),
    ]
    expect(header(items, true)).toBe('Finished 2 subagents')
    expect(shown()).toEqual(['a', 'rm -rf build'])
  })

  it('says how many were started once none is at work', () => {
    const items = ['a', 'b', 'c', 'd'].map((name) => agent(name, 'done'))
    expect(header(items, false)).toBe('Started 4 subagents')
  })

  it('leaves a single ended one where it is', () => {
    const items = [
      agent('a', 'done'),
      agent('b', 'running'),
      agent('c', 'running'),
      agent('d', 'running'),
    ]
    expect(header(items, true)).toBeUndefined()
    expect(shown()).toEqual(['a', 'b', 'c', 'd'])
  })
})
