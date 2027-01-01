/**
 * How a pick (picks.ts) is drawn: as a quiet chip with its mark, in the chat box and in a
 * message. In both it is only a drawing of words: the chip's text is the token itself, its
 * marker too small to see, so what is searched, copied, kept as a draft or sent is `$pdf`
 * or `@linear`, whoever reads it.
 *
 * In the box `drawPicks` turns the tokens it knows into chips after every change: a pick from the
 * menu, a draft put back, words pasted or handed back to it. The one being typed stays words.
 */
import type { ReactNode } from 'react'
import { ToolIcon } from '../../icons'
import { logoLook } from '../../logo-tones'
import { caretAt, endOf, nextChipId, selectionIn } from '../../message'
import { ProviderLogo } from '../../ProviderLogo'
import { kindWords, markFor, picksIn, usePicks, type Look } from './picks'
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
  return inputType === 'insertText' && (data === null || (data.length > 1 && /[$@]./.test(data)))
}

const inChip = (node: Node) => node.parentElement?.closest('.yl-inline') != null

/**
 * Draws the picks a box's words name as chips. The one the caret stands in, or right behind, is
 * still being typed and stays words, unless `whole` (the words were put in all at once).
 */
export function drawPicks(box: HTMLElement, whole = false) {
  const words = box.textContent ?? ''
  if (!words.includes('$') && !words.includes('@')) return
  const range = selectionIn(box)
  let caret: { node: Node; at: number } | null = range?.collapsed
    ? { node: range.startContainer, at: range.startOffset }
    : null
  // Words put in leave it behind all there is, in the box itself.
  const atEnd = caret?.node === box && caret.at === box.childNodes.length
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
  const texts: Text[] = []
  while (walker.nextNode()) if (!inChip(walker.currentNode)) texts.push(walker.currentNode as Text)
  let moved = false
  for (const text of texts) {
    // Each from the last to the first, so those before it keep their places.
    for (const { token, at, look } of picksIn(text.data).toReversed()) {
      if (at === 0 && endsWord(text.previousSibling)) continue
      const end = at + token.length
      const typing = caret?.node === text && caret.at > at && caret.at <= end
      if (typing && !whole) continue
      const rest = text.splitText(at)
      const after = rest.splitText(token.length)
      if (caret?.node === text && caret.at > at) {
        caret = { node: after, at: Math.max(0, caret.at - end) }
        moved = true
      }
      // A caret right behind a chip at the very end can't be seen in every browser.
      if (after.data === '' && !after.nextSibling) {
        after.data = ' '
        if (caret?.node === after) caret.at = 1
      }
      rest.replaceWith(chipOf(token, look))
      if (atEnd) moved = true
    }
  }
  // Said out loud: browsers differ in where they leave it as a text is split.
  if (!moved || !caret) return
  if (atEnd) return caretAt(endOf(box))
  const to = document.createRange()
  to.setStart(caret.node, caret.at)
  caretAt(to)
}

/** Whether what stands before a piece of text ends in a word, so its first characters go on it. */
const endsWord = (before: Node | null): boolean =>
  before instanceof Text
    ? /\S$/.test(before.data) || (before.data === '' && endsWord(before.previousSibling))
    : before instanceof HTMLElement && before.classList.contains('yl-inline')
