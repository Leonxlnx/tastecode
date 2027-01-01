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
import { kindWords, lookOf, markFor, picksIn, usePicks, type Look } from './picks'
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

const textsOf = (box: HTMLElement): Text[] => {
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
  const texts: Text[] = []
  while (walker.nextNode()) texts.push(walker.currentNode as Text)
  return texts
}

/** Where words of the box stand in it, as how many characters are before them. A chip counts as
    its words, so this stays as it is while words become chips. */
function rangeAt(box: HTMLElement, from: number, to: number): Range | null {
  let before = 0
  for (const text of textsOf(box)) {
    const at = from - before
    before += text.length
    if (to > before || inChip(text)) continue
    // Right behind a chip is the start of the text after it, not the end of what is in it.
    const range = document.createRange()
    range.setStart(text, Math.max(0, at))
    range.setEnd(text, Math.max(0, at) + to - from)
    return range
  }
  return null
}

/**
 * Puts a chip in the box over `range`, and `after` behind it, as one step that Undo takes back.
 * The box takes no markup when it is pasted or typed, only for this. Where the browser won't
 * (the box isn't being written in, or this is part of another step) nothing is changed: false.
 */
function setChip(box: HTMLElement, range: Range, chip: HTMLElement, after: string): boolean {
  if (document.activeElement !== box) return false
  // Its words alone; what is drawn goes in by hand, as the page takes no styles out of markup.
  const plain = chip.cloneNode(false) as HTMLElement
  plain.textContent = chip.textContent
  const was = box.contentEditable
  quietly(box, () => {
    caretAt(range)
    box.contentEditable = 'true'
    document.execCommand?.('insertHTML', false, plain.outerHTML + after)
    box.contentEditable = was
  })
  const put = box.querySelector(`.yl-inline[data-id="${chip.dataset['id']}"]`)
  put?.replaceChildren(...chip.childNodes)
  return put !== null
}

/** Puts a pick from the menu in the box over `range`, a space behind it, and the caret there. */
export function insertPick(box: HTMLElement, range: Range, token: string) {
  const look = lookOf(token)
  const at = offsetOf(box, range)
  if (look && setChip(box, range, chipOf(token, look), ' ')) {
    const behind = rangeAt(box, at + token.length + 1, at + token.length + 1)
    if (behind) caretAt(behind)
    box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
    return
  }
  caretAt(range)
  document.execCommand('insertText', false, `${token} `)
}

/** How many characters stand in the box before where a range begins. */
function offsetOf(box: HTMLElement, range: Range): number {
  const before = document.createRange()
  before.selectNodeContents(box)
  before.setEnd(range.startContainer, range.startOffset)
  return before.toString().length
}

/**
 * Draws the picks a box's words name as chips. The one the caret stands in, or right behind, is
 * still being typed and stays words, unless `whole` (the words were put in all at once).
 */
export function drawPicks(box: HTMLElement, whole = false) {
  const words = box.textContent ?? ''
  if (!words.includes('$') && !words.includes('@')) return
  const range = selectionIn(box)
  const caret = range?.collapsed ? offsetOf(box, range) : null
  const found: { token: string; at: number; look: Look }[] = []
  let before = 0
  for (const text of textsOf(box)) {
    if (!inChip(text))
      for (const pick of picksIn(text.data)) {
        if (pick.at === 0 && endsWord(text.previousSibling)) continue
        const at = before + pick.at
        const typing = caret !== null && caret > at && caret <= at + pick.token.length
        if (!typing || whole) found.push({ ...pick, at })
      }
    before += text.length
  }
  if (found.length === 0) return
  for (const { token, at, look } of found.toReversed()) {
    const over = rangeAt(box, at, at + token.length)
    if (!over) continue
    // A caret right behind a chip at the very end can't be seen in every browser.
    const last = at + token.length === words.length
    const chip = chipOf(token, look)
    if (setChip(box, over, chip, last ? ' ' : '')) continue
    const own = rangeAt(box, at, at + token.length)
    if (!own) continue
    own.deleteContents()
    own.insertNode(chip)
    if (last) chip.after(' ')
  }
  if (caret === null) return
  // Said out loud: where it was, or behind the space a chip at the very end got.
  const to =
    caret + ((box.textContent ?? '').length > words.length && caret === words.length ? 1 : 0)
  const back = rangeAt(box, to, to)
  caretAt(back ?? endOf(box))
}

/** Whether what stands before a piece of text ends in a word, so its first characters go on it. */
const endsWord = (before: Node | null): boolean =>
  before instanceof Text
    ? /\S$/.test(before.data) || (before.data === '' && endsWord(before.previousSibling))
    : before instanceof HTMLElement && before.classList.contains('yl-inline')
