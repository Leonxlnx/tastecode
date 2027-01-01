import { useLayoutEffect, type RefObject } from 'react'
import { WORD_CHANGED } from '../../pages/SwapText'

/**
 * The chat box keeps its buttons on one row at every width. Where they do not all fit, they give
 * way in one order: what an effort says beyond its mode ("Ultracode · Extra high" to "Ultracode"),
 * the account's name, the access mode's name and with it the gaps, the arrows, then the model's
 * name (cut with a fade), and last the effort's word. Only a model's name longer than most is cut
 * before all of them: from there on it takes what the others leave. Names are of any length, so no
 * fixed width can say when: the row's words are measured, and only when a word changes. What gives
 * way at which width is then the stylesheet's (desktop.css, the box's width against these), in the
 * same layout as the resize: nothing is measured while a panel is dragged, and no width stands
 * between two states.
 */

/** Widths in px. A word's costs what goes with it: the word, and its room beside its icon. */
export type RowParts = {
  /** What never gives way: the icons, the arrows, the gaps, the effort's first word, send. */
  rest: number
  /** The access mode's word, and what the gaps give up with it. */
  mode: number
  /** The account's, and those of what else stands beside it. */
  account: number
  /** What the effort says after its mode. */
  tail: number
  model: number
}

/** The box's widths under which each gives way; `mode`: the gaps too, `tight`: the arrows. */
export type RowFit = { effort: number; account: number; mode: number; tight: number }

export function fitOf({ rest, mode, account, tail, model }: RowParts): RowFit {
  const whole = rest + model + mode + account + tail
  return {
    effort: Math.ceil(whole),
    account: Math.ceil(whole - tail),
    mode: Math.ceil(whole - tail - account),
    tight: Math.ceil(whole - tail - account - mode),
  }
}

/** An arrow and its gap (.nd-chevron in the row), there or not. */
const ARROW = 17
/** The logo before a model's name, with the room beside it: it goes with the arrows. */
const LOGO = 21
/** The hairline between the model and its effort, and a gap either side. */
const HAIRLINE = 9
/** The least of a model's name that still says which it is: about four letters. */
const NAME_LEAST = 40
/** The row's gap while all of it is there, and the one a group's buttons always have. */
const GAP = 8
const LEAST_GAP = 2
/** As much of a model's name as any other word gives way for: a gateway's can be a sentence. */
const NAME_MOST = 220

const wide = (el: Element | null | undefined) => el?.getBoundingClientRect().width ?? 0
const px = (value: string) => parseFloat(value) || 0

/** The word of one of the row's buttons, whole, whatever is shown of it now. */
const wordOf = (button: Element) => button.querySelector('.nd-swap, .yl-chat__word')
function wholeOf(word: Element) {
  const swap = word.querySelector('.nd-swap__measure')
  if (swap) return wide(swap)
  const text = document.createRange()
  text.selectNodeContents(word)
  return text.getBoundingClientRect().width
}

/** What of a button is not its word: `icon` as it stands without it, `word` what the word adds. */
function partsOf(button: Element) {
  const word = wordOf(button)
  if (!word) return { icon: wide(button), word: 0 }
  const { marginLeft, marginRight } = getComputedStyle(word)
  // Without its word a button is the narrower by what these take back (desktop.css).
  const back = button.classList.contains('yl-chat__btn--mode') ? 8 : 6
  const beside = wide(button) - wide(word) - px(marginLeft) - px(marginRight)
  return { icon: beside - back, word: wholeOf(word) + back }
}

/** A button that gives up its own room too says how much it was (`--yl-sides`, composer.css). */
const sides = (el: Element) => {
  const style = getComputedStyle(el)
  return px(style.getPropertyValue('--yl-sides')) || px(style.paddingLeft) + px(style.paddingRight)
}

/** What is left while a recording takes the row's room: under `name` the model goes altogether,
    under `level` its effort, each whole or not there. */
export type RowLeast = { name: number; level: number }

/** Measures the row as it is; null where it is not laid out (a page out of sight). */
export function measureRow(
  row: HTMLElement,
): (RowFit & RowLeast & { short: number; model: number }) | null {
  if (!wide(row)) return null
  const kids = [...row.children]
  let rest = sides(row) + LEAST_GAP * (kids.length - 1)
  let [mode, account] = [(GAP - LEAST_GAP) * (kids.length - 1), 0]
  for (const group of row.querySelectorAll(':scope > .yl-chat__group')) {
    const buttons = [...group.children].filter((one) => wide(one) > 0)
    rest += LEAST_GAP * Math.max(0, buttons.length - 1)
    for (const button of buttons) {
      const { icon, word } = partsOf(button)
      rest += icon
      if (button.classList.contains('yl-chat__btn--mode')) mode += word
      else account += word
    }
  }
  const voice = row.querySelector<HTMLElement>(':scope > .f-composer-voice')
  if (voice)
    // While it records, its bar gives way by itself, down to the least it is given.
    rest +=
      voice.dataset['state'] === undefined
        ? [...voice.children]
            .filter((one) => one.matches('button'))
            .reduce((sum, one) => sum + wide(one), 0)
        : px(getComputedStyle(voice).minWidth)
  const line = row.querySelector('.yl-chat__model')
  const name = line?.querySelector('.yl-chat__part--model')
  const effort = line?.querySelector<HTMLElement>('.nd-effort-trigger')
  const model = name && wordOf(name) ? wholeOf(wordOf(name)!) : 0
  let [short, tail] = [0, 0]
  // Of `rest`, what the arrows with the logo and the model's own button give back.
  let [arrows, beside] = [0, 0]
  if (line) {
    // Send's column, as the row's margin has it. Not that margin: a second button beside Send
    // glides in it, and what it takes is the stylesheet's to count (`--yl-aside`).
    const style = getComputedStyle(line)
    rest +=
      px(style.getPropertyValue('--yl-send')) + px(style.getPropertyValue('--yl-send-gap')) - 2
  }
  if (name) {
    rest += sides(name) + ARROW
    arrows += ARROW
    beside += sides(name)
    if (name.querySelector('.yl-logo')) {
      rest += LOGO
      arrows += LOGO
    }
  }
  if (effort) {
    rest += sides(effort) + ARROW + HAIRLINE
    arrows += ARROW
    beside += HAIRLINE
    const word = wordOf(effort)
    const whole = word ? wholeOf(word) : 0
    const kept = Number(effort.dataset['keep'] ?? NaN)
    const after = word?.querySelector('.nd-swap__measure')?.children[kept]
    short = after
      ? after.getBoundingClientRect().left - after.parentElement!.getBoundingClientRect().left
      : whole
    rest += short
    tail = whole - short
  }
  return {
    ...fitOf({ rest, mode, account, tail, model: Math.min(model, NAME_MOST) }),
    name: Math.ceil(rest - arrows + Math.min(model, NAME_LEAST)),
    level: Math.ceil(rest - arrows - beside),
    short,
    model,
  }
}

/** Keeps the row's measures on it, for the stylesheet: set again when a word or a button changes. */
export function useRowFit(row: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = row.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const fit = measureRow(el)
      if (!fit) return
      const set = (name: string, value: number) => el.style.setProperty(name, `${value}px`)
      set('--yl-fit-effort', fit.effort)
      set('--yl-fit-account', fit.account)
      set('--yl-fit-mode', fit.mode)
      set('--yl-fit-tight', fit.tight)
      set('--yl-fit-name', fit.name)
      set('--yl-fit-level', fit.level)
      set('--yl-w-effort', fit.short)
      set('--yl-w-model', fit.model)
    }
    // Both run before the frame is drawn. The words' own measures change with a word, the letters'
    // font and its size, never with the box's width.
    const sizes = new ResizeObserver(measure)
    const watch = () => {
      sizes.disconnect()
      for (const one of el.querySelectorAll('.nd-swap__measure, .f-composer-voice > button'))
        sizes.observe(one)
    }
    const changes = new MutationObserver(() => {
      watch()
      measure()
    })
    changes.observe(el, { childList: true, subtree: true })
    el.addEventListener(WORD_CHANGED, measure)
    watch()
    measure()
    return () => {
      changes.disconnect()
      sizes.disconnect()
      el.removeEventListener(WORD_CHANGED, measure)
    }
  }, [row])
}
