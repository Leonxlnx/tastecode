// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../agents', async (actual) => ({
  ...(await actual<typeof import('../agents')>()),
  useAccountOut: () => false,
  useAccountSignedOut: () => false,
}))
// happy-dom has no popovers.
vi.mock('../Tip', () => ({
  Tip: ({ label }: { label: string }) => <span className="nd-tip">{label}</span>,
}))

import { CLOCK, WORDS } from '../locale'
import { Turn, UserMessage } from './items'
import { SaidAt, saidAt } from './SaidAt'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** A moment of the local clock, and the time as this computer writes it (24 hours, or AM and PM). */
const on = (year: number, month: number, date: number, hour = 10, minute = 12) =>
  new Date(year, month - 1, date, hour, minute).getTime()
const time = (at: number) => new Intl.DateTimeFormat(WORDS, CLOCK).format(at)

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
  vi.useRealTimers()
})
const render = (node: ReactNode) => act(() => root.render(node))
const said = () => host.querySelector('.yl-said-at time')?.textContent

describe('when it was, in words', () => {
  // A Wednesday.
  const now = on(2026, 12, 30, 15, 0)

  it.each([
    ['the time alone today', on(2026, 12, 30), ''],
    ['the time alone just after midnight', on(2026, 12, 30, 0, 1), ''],
    ['the day before, also when it is minutes ago', on(2026, 12, 29, 23, 59), 'Yesterday '],
    ['the weekday within the week', on(2026, 12, 28), 'Mon '],
    ['the weekday up to six days back', on(2026, 12, 24), 'Thu '],
    ['the date from a week back on', on(2026, 12, 23), 'Dec 23, '],
    ['the year too where the day alone leaves it open', on(2025, 12, 12), 'Dec 12 2025, '],
    ['no day for a clock that runs ahead', on(2026, 12, 31), ''],
  ])('%s', (_, at, before) => {
    expect(saidAt(at, now)).toBe(before + time(at))
  })

  it('counts the days of the calendar over the change of a year', () => {
    expect(saidAt(on(2026, 12, 31), on(2027, 1, 1))).toMatch(/^Yesterday /)
    expect(saidAt(on(2026, 12, 31), on(2027, 1, 20))).toMatch(/^Dec 31, /)
  })
})

describe('the time of a message', () => {
  it('says the right day in a chat left open over midnight, and asks no clock once it is gone', () => {
    vi.useFakeTimers()
    vi.setSystemTime(on(2026, 12, 30, 23, 59))
    const at = on(2026, 12, 30, 23, 50)
    render(<SaidAt at={at} />)
    expect(said()).toBe(time(at))
    act(() => vi.advanceTimersByTime(2 * 60_000))
    expect(said()).toBe(`Yesterday ${time(at)}`)
    act(() => root.unmount())
    expect(vi.getTimerCount()).toBe(0)
    root = createRoot(host)
  })

  it('is not there where it is not known', () => {
    render(<SaidAt at={undefined} />)
    expect(host.innerHTML).toBe('')
  })
})

type TurnItem = Parameters<typeof Turn>[0]['item']
type UserItem = Parameters<typeof UserMessage>[0]['item']

describe('the rows of a chat', () => {
  const at = on(2025, 12, 12)
  const words = `Dec 12 2025, ${time(at)}`
  const turn: TurnItem = {
    id: 't1',
    kind: 'turn',
    state: 'done',
    ms: 3000,
    ended: at,
    files: [],
  }
  const drawTurn = (over: Partial<TurnItem>, more: { said?: string; folded?: boolean } = {}) =>
    render(
      <Turn
        item={{ ...turn, ...over }}
        patches={new Map()}
        last
        busy={false}
        pr={undefined}
        said={more.said ?? 'Done.'}
        folded={more.folded}
        onFork={null}
        onChanges={() => {}}
        onSay={() => {}}
      />,
    )
  const drawMessage = (over: Partial<UserItem> = {}) =>
    render(
      <UserMessage
        item={{ id: 'u1', kind: 'user', at, parts: [{ text: 'hello' }], ...over }}
        canEdit={false}
        canFork={false}
        onEdit={() => {}}
        onFork={() => {}}
      />,
    )

  it.each(['done', 'stopped', 'failed'] as const)('say when a turn ended: %s', (state) => {
    drawTurn({ state })
    expect(said()).toBe(words)
  })

  it('say it where the work is folded over the answer, also with nothing to copy', () => {
    drawTurn({}, { folded: true })
    expect(said()).toBe(words)
    drawTurn({ state: 'stopped' }, { folded: true, said: '' })
    expect(host.querySelector('.yl-turn__acts')).toBeNull()
    expect(said()).toBe(words)
  })

  it('say it beside Copy under a card, and make no line of its own there', () => {
    drawTurn({ state: 'stopped', cut: true })
    expect(said()).toBe(words)
    drawTurn({ state: 'stopped', cut: true }, { said: '' })
    expect(host.querySelector('.yl-turn')).toBeNull()
    expect(said()).toBeUndefined()
  })

  it('say when a message of yours was sent, and not of one that still waits', () => {
    drawMessage()
    expect(said()).toBe(words)
    drawMessage({ queued: true })
    expect(said()).toBeUndefined()
  })
})

it('turns Copy into a tick where it stands, and back', async () => {
  vi.useFakeTimers()
  const write = vi.fn(() => Promise.resolve())
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: write } })
  render(
    <UserMessage
      item={{ id: 'u1', kind: 'user', at: 0, parts: [{ text: 'hello' }] }}
      canEdit={false}
      canFork={false}
      onEdit={() => {}}
      onFork={() => {}}
    />,
  )
  const copy = host.querySelector<HTMLButtonElement>('.yl-msg__acts .yl-act')!
  const look = copy.innerHTML
  await act(async () => copy.click())
  expect(write).toHaveBeenCalledExactlyOnceWith('hello')
  expect(copy.getAttribute('aria-label')).toBe('Copied')
  expect(copy.hasAttribute('data-done')).toBe(true)
  // The same button with the same icons in it: nothing beside it moves.
  expect(copy.innerHTML).toBe(look)
  act(() => vi.advanceTimersByTime(2000))
  expect(copy.getAttribute('aria-label')).toBe('Copy')
  expect(copy.hasAttribute('data-done')).toBe(false)
  vi.unstubAllGlobals()
})

it('says nothing more in its hint once it was pressed, until the pointer has left', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: () => Promise.resolve() } })
  const drawn = (
    <UserMessage
      item={{ id: 'u1', kind: 'user', at: 0, parts: [{ text: 'hello' }] }}
      canEdit={false}
      canFork={false}
      onEdit={() => {}}
      onFork={() => {}}
    />
  )
  render(drawn)
  const point = (type: string, on: Element, to: Element | null = null) =>
    act(() => void on.dispatchEvent(new PointerEvent(type, { bubbles: true, relatedTarget: to })))
  point('pointerover', host.querySelector('.yl-msg')!)
  const copy = host.querySelector<HTMLButtonElement>('.yl-msg__acts .yl-act')!
  const hint = () => copy.querySelector('.nd-tip')!.textContent
  expect(hint()).toBe('Copy')
  await act(async () => copy.click())
  expect(hint()).toBe('Copied')
  act(() => vi.advanceTimersByTime(2000))
  // It fades with the word it had: "Copy" under the resting pointer read as if it was undone.
  expect(copy.hasAttribute('data-pressed')).toBe(true)
  expect(hint()).toBe('Copied')
  // Off the button, still on the message.
  point('pointerout', copy, host.querySelector('.yl-msg__bubble'))
  expect(copy.hasAttribute('data-pressed')).toBe(false)
  expect(hint()).toBe('Copy')
  vi.unstubAllGlobals()
})

// happy-dom lays nothing out: these read the rules that keep the time from moving anything.
describe('the place of the time', () => {
  const css = readFileSync(path.join(import.meta.dirname, '../styles/chat.css'), 'utf8')
  const rule = (selector: string) => css.split(`\n${selector} {`)[1]?.split('}')[0] ?? ''

  it('is what is left of its line, there whole or not at all', () => {
    expect(rule('.yl-said-at')).toMatch(/flex: 1 1 0;\s+flex-wrap: wrap;\s+min-width: 0;/)
    expect(rule('.yl-said-at')).toMatch(/height: 18px;\s+overflow: clip;/)
    expect(rule('.yl-said-at')).toMatch(/opacity: 0;/)
  })

  it('makes no row under an answer whose line holds nothing else', () => {
    expect(rule('.yl-turn[data-folded] > .yl-said-at')).toMatch(/margin-bottom: -18px;/)
  })

  it('is out of the flow under a message of yours and under a failed turn', () => {
    expect(rule(":is(.yl-msg__row, .yl-turn[data-state='failed']) > .yl-said-at")).toMatch(
      /position: absolute;/,
    )
  })

  it('stands clear of your message, in room the message keeps for it', () => {
    expect(rule('.yl-msg__row > .yl-said-at')).toMatch(/top: calc\(100% \+ 6px\);/)
    expect(rule('.yl-msg:not([data-queued], .yl-msg--you, .yl-msg--agent)')).toMatch(
      /padding-bottom: 13px;/,
    )
  })
})
