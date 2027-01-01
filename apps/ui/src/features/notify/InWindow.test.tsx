// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { NotesInWindow } = await import('./InWindow')
const { dropHere, HERE_MS, MOST_HERE, notesHere, showHere } = await import('./here')
const { openPlace, placeTag } = await import('./places')
const { onSettingsAsk } = await import('../../settingsAsk')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

let root: Root
let page: HTMLElement
const open = vi.fn()
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  open.mockClear()
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  act(() => root.render(<NotesInWindow onOpen={open} />))
})
afterEach(() => {
  act(() => {
    for (const { tag } of notesHere()) dropHere(tag)
    root.unmount()
  })
  page.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})
const show = (tag: string, kind: 'done' | 'needs' | 'failed' = 'done') =>
  act(() => showHere({ tag, kind, title: `Chat ${tag}`, body: 'Finished' }))
const cards = () => [...page.querySelectorAll('.f-note:not([data-gone])')]
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms))

describe('a note inside the window', () => {
  it('opens its chat on a press, and is gone', () => {
    show('a')
    act(() => page.querySelector<HTMLButtonElement>('.f-note__open')!.click())
    expect(open).toHaveBeenCalledExactlyOnceWith('a')
    expect(cards()).toHaveLength(0)
  })

  it('has one button of its own where there is one thing to do about it', () => {
    const act_ = vi.fn()
    const action = { label: 'Open Windows settings', act: act_ }
    act(() => showHere({ tag: 'at:general', kind: 'needs', title: 'Held', body: 'Missed', action }))
    expect([...page.querySelectorAll('button')].map((one) => one.className)).toEqual([
      'yl-set__btn f-note__act',
      'f-note__close',
    ])
    act(() => page.querySelector<HTMLButtonElement>('.f-note__act')!.click())
    expect(act_).toHaveBeenCalledOnce()
    expect(open).not.toHaveBeenCalled()
    expect(cards()).toHaveLength(0)
  })

  it('leads to Settings where it is about no chat', () => {
    const asked: string[] = []
    const stop = onSettingsAsk((section) => asked.push(section))
    // A limit stands with its account; a note of an earlier version still says "agents".
    expect(openPlace(placeTag('accounts', 'codex/work'))).toBe(true)
    expect(openPlace(placeTag('agents', 'codex/work'))).toBe(true)
    // One of a later version, met in the system's list: it is no chat either.
    expect(openPlace('at:somewhere')).toBe(true)
    expect(openPlace('0b9f')).toBe(false)
    stop()
    expect(asked).toEqual(['accounts', 'agents'])
  })

  it('goes by itself, one that needs you later than one that is done', () => {
    show('a')
    show('b', 'needs')
    wait(HERE_MS.done)
    expect(cards()).toHaveLength(1)
    wait(HERE_MS.needs)
    expect(cards()).toHaveLength(0)
  })

  it('stays while the focus is on it or nobody is there, and goes with Escape', () => {
    show('a')
    page.querySelector<HTMLButtonElement>('.f-note__open')!.focus()
    wait(HERE_MS.done * 3)
    expect(cards()).toHaveLength(1)
    act(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      )
    })
    expect(cards()).toHaveLength(0)
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    show('b')
    wait(HERE_MS.done * 3)
    expect(cards()).toHaveLength(1)
  })

  it('leaves the caret where you write, and hands the focus on as it is put away by keyboard', () => {
    const box = document.createElement('textarea')
    document.body.append(box)
    box.focus()
    show('a')
    show('b')
    // A press on a note doesn't take the focus.
    const cross = page.querySelector<HTMLButtonElement>('.f-note__close')!
    expect(
      cross.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })),
    ).toBe(false)
    const opens = page.querySelectorAll<HTMLButtonElement>('.f-note__open')
    const escape = () =>
      act(() => {
        document.activeElement!.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        )
      })
    act(() => opens[0]!.focus())
    escape()
    expect(document.activeElement).toBe(opens[1])
    escape()
    expect(document.activeElement).toBe(box)
    expect(cards()).toHaveLength(0)
    box.remove()
  })

  it('is one for each chat, a few at most, and those that need you outlive the others', () => {
    show('a', 'needs')
    show('a', 'needs')
    expect(notesHere()).toHaveLength(1)
    show('b')
    show('c')
    show('d')
    expect(notesHere()).toHaveLength(MOST_HERE)
    expect(notesHere().map((one) => one.tag)).toEqual(['d', 'c', 'a'])
  })

  it('is said to a screen reader', () => {
    show('a')
    expect(page.querySelector('[role="status"]')?.textContent).toContain('Chat a')
  })
})
