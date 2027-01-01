// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { WORD_CHANGED } from '../../pages/SwapText'
import { fitOf, measureRow, useRowFit } from './row-fit'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// What the chat box's one row gives way by, and in which order (desktop.css reads it). The layout
// itself is measured in a real browser, at every width.
const parts = { rest: 260, mode: 80, account: 70, tail: 76, model: 58 }

describe('the order the row gives way in', () => {
  it('is the rest of the effort, the account, the access mode, then the arrows', () => {
    const fit = fitOf(parts)
    expect(fit.effort).toBe(260 + 80 + 70 + 76 + 58)
    expect(fit.account).toBe(fit.effort - 76)
    expect(fit.mode).toBe(fit.account - 70)
    expect(fit.tight).toBe(fit.mode - 80)
  })

  it('takes out just enough each time: what is left fits the width the next one starts at', () => {
    const { rest, mode, model } = parts
    // Under `account` the account's name is gone, and all the others still fit until `mode`.
    expect(fitOf(parts).mode).toBe(rest + mode + model)
  })

  it('has no step of its own for what is not there', () => {
    const fit = fitOf({ ...parts, tail: 0, account: 0 })
    expect(fit.effort).toBe(fit.account)
    expect(fit.account).toBe(fit.mode)
  })
})

/** The widths the browser would answer; happy-dom lays nothing out. */
const WIDTH = 'data-w'
const rects = () =>
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return new DOMRect(Number(this.dataset['x'] ?? 0), 0, Number(this.getAttribute(WIDTH) ?? 0), 0)
  })

const word = (text: string, whole: number, now: number, style = '') =>
  `<span class="nd-swap" data-w="${now}" style="${style}">` +
  `<span class="nd-swap__measure" data-w="${whole}">${[...text]
    .map((ch, at) => `<span data-x="${(whole / text.length) * at}">${ch}</span>`)
    .join('')}</span></span>`

/** The row of a chat: `shown` with every word, else as the narrowest box has it. */
const rowOf = (shown: boolean) => {
  const gone = 'margin-left: -6px;'
  document.body.innerHTML = `
    <div class="yl-chat__row" data-w="${shown ? 720 : 340}" style="padding: 4px 8px">
      <div class="yl-chat__group">
        <button class="yl-chat__btn" data-w="32"></button>
        <button class="yl-chat__btn yl-chat__btn--mode" data-w="${shown ? 114 : 32}">
          ${word('Full access', 74, shown ? 74 : 0, shown ? '' : `${gone} margin-right: -2px`)}
        </button>
      </div>
      <div class="yl-chat__group">
        <button class="yl-chat__chip" data-w="${shown ? 93 : 33}">
          ${word('studio', 54, shown ? 54 : 0, shown ? '' : gone)}
        </button>
      </div>
      <div class="f-composer-voice" data-w="${shown ? 90 : 0}"></div>
      <div class="yl-chat__model" data-w="200" style="--yl-send: 34px; --yl-send-gap: 5px; margin-right: 37px">
        <button class="yl-chat__part--model" data-w="90" style="padding: 0 7px 0 10px">
          ${word('Opus 5.5', 56, 56)}
        </button>
        <button class="nd-effort-trigger" data-keep="9" data-w="90" style="padding: 0 7px 0 9px">
          ${word('Ultracode · High', 112, shown ? 112 : 63)}
        </button>
      </div>
    </div>`
  return document.querySelector<HTMLElement>('.yl-chat__row')!
}

describe('the row as it is measured', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('takes the gaps between the groups in with the access mode, before any arrow goes', () => {
    rects()
    const fit = measureRow(rowOf(true))!
    // The word, its room beside its icon, and 6px at each of the row's three gaps.
    expect(fit.mode - fit.tight).toBe(74 + 8 + 3 * 6)
  })

  it('is the same with its words shown and with them gone, so no width flickers between two', () => {
    rects()
    const all = measureRow(rowOf(true))
    const least = measureRow(rowOf(false))
    expect(least).toEqual(all)
  })

  it('keeps the account and the access mode beside a model whose name is a sentence', () => {
    rects()
    const row = rowOf(true)
    const usual = measureRow(row)!
    const name = row.querySelector('.yl-chat__part--model .nd-swap__measure')!
    name.setAttribute('data-w', '220')
    const long = measureRow(row)!
    expect(long.account).toBe(usual.account + 220 - 56)
    // From there on the name takes what the others leave, and says how much of it there is.
    name.setAttribute('data-w', '460')
    expect(measureRow(row)).toEqual({ ...long, model: 460 })
  })

  it('takes the logo before the model in with the arrows: they go together', () => {
    rects()
    const row = rowOf(true)
    const without = measureRow(row)!
    row
      .querySelector('.yl-chat__part--model')!
      .insertAdjacentHTML('afterbegin', '<span class="yl-logo" data-w="15"></span>')
    const fit = measureRow(row)!
    expect(fit.tight).toBe(without.tight + 21)
    expect(fit.name).toBe(without.name)
    expect(fit.level).toBe(without.level)
  })

  it('says how wide the effort is up to its mode’s name', () => {
    rects()
    expect(measureRow(rowOf(true))?.short).toBe(63)
  })

  it('counts the least a recording’s bar needs, not all it takes now', () => {
    rects()
    const row = rowOf(true)
    const before = measureRow(row)!
    const voice = row.querySelector<HTMLElement>('.f-composer-voice')!
    voice.dataset['state'] = 'recording'
    voice.style.minWidth = '130px'
    voice.innerHTML = '<button data-w="32"></button><span data-w="110"></span>'
    expect(measureRow(row)!.effort).toBe(before.effort + 130)
  })

  it('says where the model and then its effort have no room beside a recording', () => {
    rects()
    const row = rowOf(true)
    const { tight, name, level } = measureRow(row)!
    // Both arrows are gone by then, and four letters of the model's name are enough.
    const least = tight - 56 - 2 * 17
    expect(name).toBe(least + 40)
    // The effort has the room of the model's button and of the hairline too, for all of its word.
    expect(level).toBe(least - 17 - 9)
  })

  it('is the same once these have given up their own room, so neither comes and goes', () => {
    rects()
    const row = rowOf(true)
    const before = measureRow(row)
    const [model, effort] = row.querySelectorAll<HTMLElement>('.yl-chat__model > button')
    model!.style.cssText = '--yl-sides: 17px; padding: 0'
    effort!.style.cssText = '--yl-sides: 16px; padding: 0'
    expect(measureRow(row)).toEqual(before)
  })

  it('does not count the room a second button beside Send glides into', () => {
    rects()
    const row = rowOf(true)
    const before = measureRow(row)
    row.querySelector<HTMLElement>('.yl-chat__model')!.style.marginRight = '58px'
    expect(measureRow(row)).toEqual(before)
  })

  it('says nothing for a row that is not laid out', () => {
    rects()
    const row = rowOf(true)
    row.setAttribute(WIDTH, '0')
    expect(measureRow(row)).toBeNull()
  })
})

describe('the row as it is kept measured', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('has its measures on it, and has them anew in the step that changes a word', async () => {
    rects()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    const row = rowOf(true)
    const Kept = () => {
      useRowFit(useRef(row))
      return null
    }
    const root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root.render(createElement(Kept)))
    const at = (name: string) => row.style.getPropertyValue(name)
    expect(at('--yl-w-effort')).toBe('63px')
    const before = parseFloat(at('--yl-fit-account'))

    // The effort says less, and nothing after a mode: no wait for an observer, which would cut the
    // new word at the old one's width.
    const effort = row.querySelector<HTMLElement>('.nd-effort-trigger')!
    delete effort.dataset['keep']
    const swap = effort.querySelector<HTMLElement>('.nd-swap')!
    swap.querySelector<HTMLElement>('.nd-swap__measure')!.dataset['w'] = '30'
    swap.dataset['w'] = '30'
    swap.dispatchEvent(new Event(WORD_CHANGED, { bubbles: true }))
    expect(at('--yl-w-effort')).toBe('30px')
    expect(parseFloat(at('--yl-fit-account'))).toBe(before - 33)

    await act(async () => root.unmount())
    swap.querySelector<HTMLElement>('.nd-swap__measure')!.dataset['w'] = '50'
    swap.dispatchEvent(new Event(WORD_CHANGED, { bubbles: true }))
    expect(at('--yl-w-effort')).toBe('30px')
  })
})
