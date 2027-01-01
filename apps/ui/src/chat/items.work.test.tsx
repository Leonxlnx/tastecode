// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '@yolren/contracts'
import { Work } from './items'

/** Whether the view is still gliding to the end, as the follower reports it (follow.ts). */
const view = vi.hoisted(() => ({ gliding: false, readFrom: false }))
vi.mock('./follow', async (original) => ({
  ...(await original<typeof import('./follow')>()),
  gliding: () => view.gliding,
  readFrom: () => view.readFrom,
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const end = {
  id: 'turn1',
  kind: 'turn',
  state: 'done',
  ms: 44_000,
  tokens: 4300,
  files: [],
} as Extract<ChatItem, { kind: 'turn' }>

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

afterEach(() => {
  view.gliding = false
  view.readFrom = false
})

const head = () => host.querySelector<HTMLButtonElement>('.yl-work__head')!
const body = () => host.querySelector('.yl-work__body')

describe("a finished turn's work", () => {
  it('says what was done in it', () => {
    act(() =>
      root.render(
        <Work id="work:turn0" end={end} did="Read 3 files, edited 1" gather={false}>
          {null}
        </Work>,
      ),
    )
    expect(head().textContent).toBe('Worked for 44s · Read 3 files, edited 1')
    // Its tokens are a detail for who looks for them.
    expect(head().querySelector('[title]')!.getAttribute('title')).toBe('4.3k tokens')
  })

  it('says that a turn was stopped early', () => {
    act(() =>
      root.render(
        <Work id="work:stopped" end={{ ...end, state: 'stopped' }} gather={false}>
          {null}
        </Work>,
      ),
    )
    expect(head().textContent).toBe('Stopped early after 44s')
  })

  it('leaves it to its end to say that a turn failed, and has no line for one that did nothing', () => {
    const failed = { ...end, state: 'failed' as const }
    act(() =>
      root.render(
        <Work id="work:failed" end={failed} gather={false}>
          <p>Let me look</p>
        </Work>,
      ),
    )
    expect(head().textContent).toBe('Worked for 44s')
    act(() =>
      root.render(
        <Work id="work:failed" end={failed} gather={false}>
          {[]}
        </Work>,
      ),
    )
    expect(host.textContent).toBe('')
  })

  it('reads as one folded line that opens to its steps and texts', () => {
    act(() =>
      root.render(
        <Work id="work:turn1" end={end} gather={false}>
          <p className="said">Let me look</p>
        </Work>,
      ),
    )
    expect(head().textContent).toBe('Worked for 44s')
    expect(head().getAttribute('aria-expanded')).toBe('false')
    // Folded, nothing inside is drawn.
    expect(body()).toBeNull()
    act(() => head().click())
    expect(head().getAttribute('aria-expanded')).toBe('true')
    expect(body()!.textContent).toBe('Let me look')
  })

  it('is a plain line when the turn did nothing to open', () => {
    act(() =>
      root.render(
        <Work id="work:turn2" end={end} gather={false}>
          {false}
        </Work>,
      ),
    )
    expect(head().disabled).toBe(true)
    expect(head().hasAttribute('aria-expanded')).toBe(false)
    expect(host.querySelector('.yl-tl__chev')).toBeNull()
  })

  it('shows the work of a turn that just ended, then folds it', async () => {
    act(() =>
      root.render(
        <Work id="work:turn3" end={{ ...end, id: 'turn3' }} gather>
          <p>step</p>
        </Work>,
      ),
    )
    expect(host.querySelector('.yl-work')!.hasAttribute('data-open')).toBe(true)
    await act(() => new Promise((done) => setTimeout(done, 80)))
    expect(host.querySelector('.yl-work')!.hasAttribute('data-open')).toBe(false)
  })

  it('takes no room as it ends where all of it had folded before', () => {
    act(() =>
      root.render(
        <Work id="work:turn3b" end={end} gather stood={[]}>
          <p>step</p>
        </Work>,
      ),
    )
    expect(host.querySelector('.yl-work')!.hasAttribute('data-open')).toBe(false)
  })

  it('folds only once the view rests at the end of the turn', async () => {
    view.gliding = true
    act(() =>
      root.render(
        <Work id="work:turn4" end={{ ...end, id: 'turn4' }} gather>
          <p>step</p>
        </Work>,
      ),
    )
    const work = host.querySelector('.yl-work')!
    await act(() => new Promise((done) => setTimeout(done, 80)))
    // Still gliding to the files card: folding now would move the last words twice in a frame.
    expect(work.hasAttribute('data-open')).toBe(true)
    view.gliding = false
    await act(() => new Promise((done) => setTimeout(done, 80)))
    expect(work.hasAttribute('data-open')).toBe(false)
  })

  it('folds after a short wait even if the view never rests', async () => {
    view.gliding = true
    act(() =>
      root.render(
        <Work id="work:turn5" end={{ ...end, id: 'turn5' }} gather>
          <p>step</p>
        </Work>,
      ),
    )
    await act(() => new Promise((done) => setTimeout(done, 600)))
    expect(host.querySelector('.yl-work')!.hasAttribute('data-open')).toBe(false)
  })

  it('stays open while you read in it, further up than the end', async () => {
    view.readFrom = true
    act(() =>
      root.render(
        <Work id="work:turn6" end={{ ...end, id: 'turn6' }} gather>
          <p>step</p>
        </Work>,
      ),
    )
    const work = host.querySelector('.yl-work')!
    await act(() => new Promise((done) => setTimeout(done, 700)))
    expect(work.hasAttribute('data-open')).toBe(true)
    view.readFrom = false
    await act(() => new Promise((done) => setTimeout(done, 400)))
    expect(work.hasAttribute('data-open')).toBe(false)
  })
})
