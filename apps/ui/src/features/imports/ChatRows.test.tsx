// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatRows } from './ChatRows'
import type { Row } from './picker'

const NOW = new Date(2026, 11, 27, 12).getTime()
type Moved = { el: HTMLElement; frames: Keyframe[]; cancel: ReturnType<typeof vi.fn> }
let moved: Moved[] = []
let root: Root
let page: HTMLElement
const animate = Object.getOwnPropertyDescriptor(Element.prototype, 'animate')

/** Folders `a`, `b`… with two chats each; the ones in `open` show theirs. */
function rowsOf(folders: number, open: readonly string[]): Row[] {
  return Array.from({ length: folders }, (_, i) => String.fromCharCode(97 + i)).flatMap((key) => {
    const project = {
      kind: 'project',
      key,
      agent: { source: { id: 'claude', name: 'Claude Code' } },
      project: {
        folder: { path: `/code/${key}`, label: `~/code/${key}` },
        chats: [],
        updatedAt: NOW,
      },
      ids: [`${key}1`, `${key}2`],
      shown: 2,
      chosen: 2,
      mark: 'all',
      open: open.includes(key),
    } as unknown as Row
    const chats = [1, 2].map(
      (n) =>
        ({
          kind: 'chat',
          key: `${key}${n}`,
          chat: { id: `${key}${n}`, title: `Chat ${key}${n}`, updatedAt: NOW },
          chosen: true,
        }) as unknown as Row,
    )
    return open.includes(key) ? [project, ...chats] : [project]
  })
}

function draw(folders: number, open: string[], onOpen = (_: string) => {}) {
  act(() =>
    root.render(
      <ChatRows
        rows={rowsOf(folders, open)}
        height={160}
        lines
        now={NOW}
        empty="Nothing here"
        logoOf={() => ''}
        onProject={() => {}}
        onChat={() => {}}
        onOpen={onOpen}
      />,
    ),
  )
}

/** Presses a folder's arrow, which opens or closes it as the picker would. */
function press(folders: number, was: string[], will: string[], at: number) {
  draw(folders, was, () => draw(folders, will))
  moved = []
  act(() => page.querySelectorAll<HTMLElement>('.yl-ip__fold')[at]!.click())
  draw(folders, will)
}
const names = () => [...page.querySelectorAll('.yl-ip__name--chat')].map((el) => el.textContent)
const slid = (at: number) =>
  moved.find((one) => one.el.dataset['at'] === String(at) && 'transform' in one.frames[0]!)

beforeEach(() => {
  vi.useFakeTimers()
  moved = []
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    value(this: HTMLElement, frames: Keyframe[]) {
      const one = { el: this, frames, cancel: vi.fn() }
      moved.push(one)
      return one
    },
  })
  page = document.body.appendChild(document.createElement('div'))
  root = createRoot(page)
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
  vi.useRealTimers()
  if (animate) Object.defineProperty(Element.prototype, 'animate', animate)
  else Reflect.deleteProperty(Element.prototype, 'animate')
})

describe('the folders of the import picker', () => {
  it('uncovers a folder’s chats as what is under it slides down', () => {
    press(3, [], ['a'], 0)
    expect(names()).toEqual(['Chat a1', 'Chat a2'])
    // The next folder starts right under this one and ends under its two chats.
    expect(slid(3)?.frames).toEqual([
      { transform: 'translateY(32px)' },
      { transform: 'translateY(96px)' },
    ])
    expect(moved.some((one) => 'clipPath' in one.frames[0]!)).toBe(true)
  })

  it('keeps the chats in sight until they are covered again', () => {
    press(3, ['a'], [], 0)
    expect(names()).toEqual(['Chat a1', 'Chat a2'])
    // Nobody can pick what is on its way out.
    expect(page.querySelector('.yl-ip__pocket')?.hasAttribute('inert')).toBe(true)
    expect(slid(1)?.frames).toEqual([
      { transform: 'translateY(96px)' },
      { transform: 'translateY(32px)' },
    ])
    act(() => vi.advanceTimersByTime(400))
    expect(names()).toEqual([])
  })

  it('lets go of its animations once a folder has turned', () => {
    press(3, [], ['a'], 0)
    act(() => vi.advanceTimersByTime(400))
    expect(moved.every((one) => one.cancel.mock.calls.length === 1)).toBe(true)
  })

  it('brings the chats of a folder at the foot into view', () => {
    press(5, [], ['e'], 4)
    expect(page.querySelector('.yl-ip__list')!.scrollTop).toBeGreaterThan(0)
  })

  it('opens at once for whoever asked for less motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    press(3, [], ['a'], 0)
    vi.unstubAllGlobals()
    expect(names()).toEqual(['Chat a1', 'Chat a2'])
    expect(moved).toEqual([])
  })
})
