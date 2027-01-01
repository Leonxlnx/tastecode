/**
 * How a pick (picks.ts) is drawn: as a quiet chip with its mark, in the chat box and in a
 * message. In both it is only a drawing of words: the chip's text is the token itself, its
 * marker too small to see, so what is searched, copied, kept as a draft or sent is `$pdf`
 * or `@linear`, whoever reads it.
 *
 * In the box `drawPicks` turns the tokens it knows into chips after every change: a pick from the
 * menu, a draft put back, words pasted or handed back to it. The one being typed stays words.
 * Undo takes a chip back as it takes back what is typed.
 */
import type { ReactNode } from 'react'
import { ToolIcon } from '../../icons'
import { logoLook } from '../../logo-tones'
import { caretAt, endOf, nextChipId, selectionIn } from '../../message'
import { ProviderLogo } from '../../ProviderLogo'
import { quietly } from './insert'
import { kindWords, lookOf, markFor, picksIn, usePicks, type Look, type Whose } from './picks'
import '../../styles/features/menus.css'

const SVG = 'http://www.w3.org/2000/svg'
/** The skills' icon (ToolIcon) in one path. */
const SKILL =
  'M5.1 1.5h5.8a3.6 3.6 0 0 1 3.6 3.6v5.8a3.6 3.6 0 0 1-3.6 3.6H5.1a3.6 3.6 0 0 1-3.6-3.6V5.1A3.6 3.6 0 0 1 5.1 1.5Z' +
  'M8.9 3.9 5.6 8.5h2.6l-1.1 3.6 3.3-4.6H7.8Z'

/** A token in what is seen of it and what only marks it: `$`, a server before its tool, quotes.
    Where it goes by another name than the one it is called by (`@linear`, Linear) nothing of it
    is, and the name is drawn (menus.css). */
function said(token: string, look: Look): [before: string, seen: string, after: string] {
  const quoted = token[1] === '"'
  const from = quoted ? 2 : 1
  const end = quoted ? token.length - 1 : token.length
  // A tool's server is in its mark and its hover.
  const tool = token[0] === '@' ? token.indexOf(':') + 1 : 0
  const start = tool > from && tool < end ? tool : from
  const seen = token.slice(start, end)
  return seen === look.name ? [token.slice(0, start), seen, token.slice(end)] : [token, '', '']
}

const hover = (look: Look) =>
  look.about
    ? `${look.name} · ${kindWords(look)}\n${look.about}`
    : `${look.name} · ${kindWords(look)}`

/* ---------- In a message ---------- */

function PickChip({ token, look }: { token: string; look: Look }) {
  const [before, seen, after] = said(token, look)
  const mark = markFor(look)
  return (
    <span className="yl-pick" title={hover(look)}>
      <span className="yl-pick__mark" aria-hidden>
        {mark ? <ProviderLogo src={mark} /> : <ToolIcon size={14} />}
      </span>
      <span className="yl-pick__quiet">{before}</span>
      {seen || <span className="yl-pick__called" data-name={look.name} aria-hidden />}
      {after && <span className="yl-pick__quiet">{after}</span>}
    </span>
  )
}

/** Words as they are, the picks known in them as chips. */
export function withPicks(text: string): ReactNode {
  const picks = picksIn(text)
  if (picks.length === 0) return text
  const out: ReactNode[] = []
  let from = 0
  for (const { token, at, look } of picks) {
    out.push(text.slice(from, at), <PickChip key={at} token={token} look={look} />)
    from = at + token.length
  }
  out.push(text.slice(from))
  return out
}

/** A message's words, drawn again once what a name in them stands for is known. */
export function PickedWords({ text }: { text: string }) {
  usePicks()
  return <>{withPicks(text)}</>
}

/* ---------- In the box ---------- */

function chipOf(token: string, look: Look): HTMLElement {
  const chip = document.createElement('span')
  chip.className = 'yl-inline'
  chip.contentEditable = 'false'
  chip.dataset['id'] = String(nextChipId())
  chip.dataset['kind'] = 'pick'
  chip.dataset['words'] = token
  chip.title = hover(look)

  const lead = document.createElement('span')
  lead.className = 'yl-inline__lead'
  const mark = markFor(look)
  if (mark) {
    const logo = document.createElement('span')
    logo.className = 'yl-logo'
    const { 'data-tone': tone, style } = logoLook(mark)
    if (tone) logo.dataset['tone'] = tone
    for (const [name, value] of Object.entries(style))
      if (name.startsWith('--')) logo.style.setProperty(name, String(value))
      else
        logo.style.setProperty(
          name === 'maskImage' ? 'mask-image' : '-webkit-mask-image',
          String(value),
        )
    lead.append(logo)
  } else {
    const icon = document.createElementNS(SVG, 'svg')
    icon.setAttribute('class', 'yl-inline__icon')
    icon.setAttribute('viewBox', '0 0 16 16')
    icon.setAttribute('aria-hidden', 'true')
    const path = document.createElementNS(SVG, 'path')
    path.setAttribute('d', SKILL)
    path.setAttribute('fill-rule', 'evenodd')
    path.setAttribute('class', 'yl-inline__page')
    icon.append(path)
    lead.append(icon)
  }
  const remove = document.createElement('span')
  remove.className = 'yl-inline__remove'
  remove.setAttribute('role', 'button')
  remove.setAttribute('aria-label', `Remove ${look.name}`)
  lead.append(remove)

  const words = document.createElement('span')
  words.className = 'yl-inline__name'
  const [before, seen, after] = said(token, look)
  const quiet = (text: string) => {
    const span = document.createElement('span')
    span.className = 'yl-pick__quiet'
    span.textContent = text
    return span
  }
  words.append(quiet(before))
  if (seen) words.append(seen)
  else {
    const called = document.createElement('span')
    called.className = 'yl-pick__called'
    called.dataset['name'] = look.name
    called.ariaHidden = 'true'
    words.append(called)
  }
  if (after) words.append(quiet(after))
  chip.append(lead, words)
  return chip
}

/** Whether a change put words in whole, so none of them is a name still being typed: pasted or
    spoken ones, and those the app puts in (insert.ts), whose event names no character. */
export const putInWhole = (e: Event): boolean => {
  const { inputType, data } = e as InputEvent
  if ((inputType ?? '').startsWith('insertFrom')) return true
  return inputType === 'insertText' && (!data || /[$@]./.test(data))
}

const inChip = (node: Node) => node.parentElement?.closest('.yl-inline') != null

/** A piece of the box's text and how many characters stand before it. */
type Piece = { text: Text; from: number }

/** A place in the box, as a selection names it. */
type Place = { node: Node; at: number }

/** What is written in a box, as `partsOf` reads it: a chip is its words, and a line break or a
    line of its own one character. So a place in it, `places` as how many characters are before
    them, stays the same number while words become chips. */
function readBox(box: HTMLElement, places: readonly Place[] = []) {
  const pieces: Piece[] = []
  const offsets = places.map(() => 0)
  let words = ''
  const mark = (node: Node, from: number, to: number) =>
    places.forEach((place, nth) => {
      if (place.node === node && place.at >= from && place.at <= to)
        offsets[nth] = words.length + place.at - from
    })
  const walk = (parent: Node, chip: boolean) => {
    parent.childNodes.forEach((child, nth) => {
      mark(parent, nth, nth)
      if (child instanceof Text) {
        mark(child, 0, child.length)
        pieces.push({ text: child, from: words.length })
        words += child.data
      } else if (child.nodeName === 'BR') words += '\n'
      else if (child instanceof Element) {
        const own = chip || child.classList.contains('yl-inline')
        if (!own && words && !words.endsWith('\n')) words += '\n'
        walk(child, own)
      }
    })
    mark(parent, parent.childNodes.length, parent.childNodes.length)
  }
  walk(box, false)
  return { words, pieces, offsets }
}

/** Where some characters of the box stand in it, outside of its chips; null: nowhere. */
function rangeAt(pieces: readonly Piece[], from: number, to: number): Range | null {
  const end = pieces.find(({ text, from: at }) => to <= at + text.length && !inChip(text))
  if (!end) return null
  // Right behind a chip is the start of the text after it, not the end of what is in it.
  const start =
    pieces.findLast(
      ({ text, from: at }) => at <= from && from < at + text.length && !inChip(text),
    ) ?? end
  const range = document.createRange()
  range.setStart(start.text, Math.max(0, from - start.from))
  range.setEnd(end.text, Math.max(0, to - end.from))
  return range
}

const escaped = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Puts the caret behind so many characters of the box. */
const caretTo = (box: HTMLElement, at: number) =>
  caretAt(rangeAt(readBox(box).pieces, at, at) ?? endOf(box))

/** Where the caret stood when chips went in, and where they left it, by the first of them. */
const stoodAt = new WeakMap<Element, { before: number; after: number }>()

/** Undo takes chips back to words and selects all that they went in over, so the next letter
    typed would take its place, and Redo leaves the caret right behind the last of them: it goes
    back to where it stood. `before`: the chips there were before that (`type`). */
export function afterHistory(box: HTMLElement, type: string, before: readonly Element[]) {
  const now = [...box.querySelectorAll('.yl-inline')]
  const undone = type === 'historyUndo'
  const [had, has] = undone ? [before, now] : [now, before]
  const moved = had.find((chip) => stoodAt.has(chip) && !has.includes(chip))
  if (moved) caretTo(box, stoodAt.get(moved)![undone ? 'before' : 'after'])
}

/**
 * Puts chips, and the words between them, in the box over `range`, as one step that Undo takes
 * back; `caret`: how many characters are before the caret now, and will be after it. The box takes
 * no markup when it is pasted or typed, only for this. Where the browser won't (the box isn't being
 * written in, or this is part of another step) nothing is changed: false.
 */
function setChips(
  box: HTMLElement,
  range: Range,
  put: readonly (string | HTMLElement)[],
  caret: { before: number; after: number },
): boolean {
  if (document.activeElement !== box) return false
  const chips = put.filter((one) => one instanceof HTMLElement)
  // Their words alone; what is drawn goes in by hand, as the page takes no styles out of markup.
  const html = put.map((one) => {
    if (typeof one === 'string') return escaped(one)
    const plain = one.cloneNode(false) as HTMLElement
    plain.textContent = one.textContent
    return plain.outerHTML
  })
  const was = box.contentEditable
  quietly(box, () => {
    caretAt(range)
    box.contentEditable = 'true'
    document.execCommand?.('insertHTML', false, html.join(''))
    box.contentEditable = was
  })
  const there = new Map(
    [...box.querySelectorAll<HTMLElement>('.yl-inline')].map((one) => [one.dataset['id'], one]),
  )
  for (const chip of chips) there.get(chip.dataset['id'])?.replaceChildren(...chip.childNodes)
  const first = there.get(chips[0]?.dataset['id'])
  if (first) stoodAt.set(first, caret)
  return first !== undefined
}

/** Puts a pick from the menu in the box over `range`, a space behind it, and the caret there. */
export function insertPick(box: HTMLElement, range: Range, token: string) {
  const look = lookOf(token)
  const [at = 0] = readBox(box, [{ node: range.startContainer, at: range.startOffset }]).offsets
  const caret = { before: keepSelection(box)?.at ?? at, after: at + token.length + 1 }
  if (look && setChips(box, range, [chipOf(token, look), ' '], caret)) {
    caretTo(box, caret.after)
    box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
    return
  }
  caretAt(range)
  document.execCommand('insertText', false, `${token} `)
}

/** What is selected in the box, or where its caret is, as places that stay while it is drawn:
    called afterwards, it puts that back, `more` characters on. Null: neither is in it. */
function keepSelection(box: HTMLElement) {
  const selection = getSelection()
  if (!selection || !selectionIn(box)) return null
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection
  const [from = 0, to = 0] = readBox(box, [
    { node: anchorNode!, at: anchorOffset },
    { node: focusNode!, at: focusOffset },
  ]).offsets
  return {
    at: to,
    caret: from === to ? from : null,
    putBack(more = 0) {
      const { pieces } = readBox(box)
      const start = rangeAt(pieces, from + more, from + more) ?? endOf(box)
      if (from === to) return caretAt(start)
      const end = rangeAt(pieces, to, to) ?? endOf(box)
      selection.setBaseAndExtent(
        start.startContainer,
        start.startOffset,
        end.startContainer,
        end.startOffset,
      )
    },
  }
}

/** Takes the chips back to words that name nothing there is for the box's chat (`whose`): one
    drawn before that was known, or before the agent was changed. */
export function dropPicks(box: HTMLElement, whose: Whose) {
  const gone = [...box.querySelectorAll<HTMLElement>('.yl-inline[data-kind="pick"]')].filter(
    (chip) => !lookOf(chip.dataset['words'] ?? '', whose),
  )
  if (gone.length === 0) return
  const selected = keepSelection(box)
  for (const chip of gone) {
    const words = chip.dataset['words'] ?? ''
    if (document.activeElement === box)
      quietly(box, () => {
        const over = document.createRange()
        over.selectNode(chip)
        caretAt(over)
        document.execCommand?.('insertText', false, words)
      })
    if (chip.isConnected) chip.replaceWith(words)
  }
  selected?.putBack()
}

/** Each goes in by itself, and the browser takes its time over it: a text with names on more
    lines than that, each an element of its own, stays words. (A paste is one piece of text.) */
const MOST_RUNS = 40

/**
 * Draws the picks a box's words name as chips, of those that are there for its chat (`whose`).
 * The one the caret stands in, or right behind, is still being typed and stays words, unless
 * `whole` (the words were put in all at once): `$pdf-` may become `$pdf-tools`, and `@linear.`
 * the file `@linear.config.ts`.
 */
export function drawPicks(box: HTMLElement, whole = false, whose?: Whose) {
  const plain = box.textContent ?? ''
  if (!plain.includes('$') && !plain.includes('@')) return
  const { words, pieces } = readBox(box)
  const found = picksIn(words, whose)
  if (found.length === 0) return
  const selected = keepSelection(box)
  const caret = selected?.caret ?? null
  /** Those with nothing but words between them go in together: many would take seconds one by
      one, and as many presses to undo. */
  const runs: { at: number; end: number; put: (string | HTMLElement)[] }[] = []
  let next = 0
  let open = false
  let edge = 0
  for (const { text, from } of pieces) {
    const end = from + text.length
    // A chip goes between two runs, and so does a line that is an element of its own.
    if (inChip(text) || from !== edge) open = false
    edge = end
    while (next < found.length && found[next]!.at < from) next += 1
    for (; next < found.length && found[next]!.at < end; next += 1) {
      const { token, word, at, look } = found[next]!
      if (inChip(text) || at + token.length > end) continue
      if (at === from && endsWord(text.previousSibling)) continue
      if (!whole && caret !== null && caret > at && caret <= at + word.length) continue
      const chip = chipOf(token, look)
      const run = open ? runs.at(-1)! : undefined
      if (run) {
        run.put.push(words.slice(run.end, at), chip)
        run.end = at + token.length
      } else runs.push({ at, end: at + token.length, put: [chip] })
      open = true
    }
  }
  if (runs.length === 0 || runs.length > MOST_RUNS) return
  // Said out loud, the caret is where it was, or behind the space a chip at the very end gets.
  const more = caret === words.length && runs.at(-1)!.end === words.length ? 1 : 0
  for (const { at, end, put } of runs.toReversed()) {
    // A caret right behind a chip at the very end can't be seen in every browser.
    if (end === words.length) put.push(' ')
    const over = rangeAt(readBox(box).pieces, at, end)
    const before = selected?.at ?? end
    if (!over || setChips(box, over, put, { before, after: before + more })) continue
    over.deleteContents()
    const all = document.createDocumentFragment()
    all.append(...put)
    over.insertNode(all)
  }
  selected?.putBack(more)
}

/** Whether what stands before a piece of text ends in a word, so its first characters go on it. */
const endsWord = (before: Node | null): boolean =>
  before instanceof Text
    ? /\S$/.test(before.data) || (before.data === '' && endsWord(before.previousSibling))
    : before instanceof HTMLElement && before.classList.contains('yl-inline')
