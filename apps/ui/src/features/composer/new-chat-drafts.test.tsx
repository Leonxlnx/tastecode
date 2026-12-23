// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The chip grows in with the Web Animations API, which happy-dom lacks.
Element.prototype.animate ??= function () {
  return { finished: Promise.resolve(), cancel() {} } as unknown as Animation
}

vi.mock('../../host', async (original) => ({
  ...(await original<typeof import('../../host')>()),
  host: { available: true, engine: false, demo: false, send: () => {}, on: () => () => {} },
}))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Tip', () => ({ Tip: () => null }))

const { Composer } = await import('../../Composer')

let root: Root
let page: HTMLElement
let boxes: { tab: string; draft: string }[]

const draw = (...now: { tab: string; draft: string }[]) => {
  boxes = now
  return act(async () =>
    root.render(
      <>
        {now.map(({ tab, draft }) => (
          <div key={tab} className="yl-page" data-tab={tab}>
            <Composer draft={draft} />
          </div>
        ))}
      </>,
    ),
  )
}
const field = (tab: string) =>
  page.querySelector<HTMLElement>(`[data-tab="${tab}"] .yl-chat__field`)!
const typeIn = (tab: string, words: string) =>
  act(async () => {
    field(tab).append(document.createTextNode(words))
    field(tab).dispatchEvent(new Event('input', { bubbles: true }))
  })

beforeEach(() => {
  localStorage.clear()
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})

afterEach(async () => {
  // Words left in a box are kept, and the next case would find them.
  for (const { tab } of boxes) {
    field(tab).replaceChildren()
    await act(async () => field(tab).dispatchEvent(new Event('input', { bubbles: true })))
  }
  await act(async () => root.unmount())
  page.remove()
})

describe('two New chat boxes', () => {
  const both = [
    { tab: 't1', draft: 'new:one' },
    { tab: 't2', draft: 'new:two' },
  ]

  it('each keep their own words, and a third opens empty', async () => {
    await draw(...both)
    await typeIn('t1', 'fix the login')
    await typeIn('t2', 'write the notes')
    // As after a restart: the boxes are drawn anew from what was kept.
    await draw()
    await draw(...both, { tab: 't3', draft: 'new:three' })
    expect(field('t1').textContent).toBe('fix the login')
    expect(field('t2').textContent).toBe('write the notes')
    expect(field('t3').textContent).toBe('')
  })

  it('leave the other’s words alone when one is emptied', async () => {
    await draw(...both)
    await typeIn('t1', 'fix the login')
    await typeIn('t2', 'write the notes')
    await act(async () => {
      field('t2').replaceChildren()
      field('t2').dispatchEvent(new Event('input', { bubbles: true }))
    })
    await draw()
    await draw(...both)
    expect(field('t1').textContent).toBe('fix the login')
    expect(field('t2').textContent).toBe('')
  })
})

describe('the New chat box that takes the place of the last tab closed', () => {
  it('has the words and the files of the one that went', async () => {
    await draw({ tab: 't1', draft: 'new:one' })
    await typeIn('t1', 'look at this ')
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.assign(drop, {
      dataTransfer: { types: ['Files'], files: [new File(['a'], 'notes.txt')] },
    })
    // On the page beside the box, which takes it as the box does.
    await act(async () => page.querySelector('[data-tab="t1"]')!.dispatchEvent(drop))
    expect(field('t1').querySelectorAll('.yl-inline')).toHaveLength(1)
    await draw({ tab: 't2', draft: 'new:one' })
    expect(field('t2').textContent).toContain('look at this')
    expect(field('t2').querySelectorAll('.yl-inline')).toHaveLength(1)
  })
})
