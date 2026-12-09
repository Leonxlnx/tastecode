/**
 * A message as the chat box holds it: text with attachments set into it, each where it was
 * put ("make the header like this [Image 1], but darker"). The field (Composer.tsx) is a
 * plain-text editable element; its attachments are chips inside it that can't be typed
 * into, drawn here rather than by React, since the field's content belongs to the browser
 * while you type. This file draws them and reads the field back in order.
 *
 * For the agents, when they're wired up: send the parts in this order, each attachment
 * where it sits in the text (an image as an image block between the text around it), and
 * tell them an image is referred to where it appears. `textOf` gives the labels they'll
 * see in the text: images numbered in order, as the chips show them.
 */

import { reducedMotion } from './pages/motion'

export type Attachment = {
  id: number
  kind: 'file' | 'image'
  name: string
  /** The file's size, short. */
  size: string
  /** An image's preview (an object URL, released once the message is sent or dropped). */
  preview?: string
  file: File
}

/** The message in order: runs of text, and each attachment where its chip is. */
export type Part = { text: string } | { attachment: number }

/** A file's size, short: "820 B", "14 KB", "2.4 MB". */
function sizeOf(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB`
}

let nextId = 0

export function attachmentOf(file: File): Attachment {
  const image = file.type.startsWith('image/')
  return {
    id: nextId++,
    kind: image ? 'image' : 'file',
    name: file.name || (image ? 'Image' : 'File'),
    size: sizeOf(file.size),
    preview: image ? URL.createObjectURL(file) : undefined,
    file,
  }
}

const SVG = 'http://www.w3.org/2000/svg'
/** A file's page, as icons.tsx draws its solid icons; its fold is a line in the chip's own
    colour, so it reads as cut out. */
const PAGE =
  'M4.75 1.5h4.6c.4 0 .78.16 1.06.44l2.65 2.65c.28.28.44.66.44 1.06v7.1c0 .97-.78 1.75-1.75 1.75h-7a1.75 1.75 0 0 1-1.75-1.75v-9.5c0-.97.78-1.75 1.75-1.75Z'
const FOLD = 'M9.4 1.6v2.6c0 .55.45 1 1 1H13'

/**
 * An attachment's chip, set into the text as one piece: an image's preview (its label,
 * "Image 1", numbered in order by the stylesheet) or a file's page and name. Under the
 * pointer the preview or page turns into a cross that takes it out. Styles: desktop.css
 * (.yl-inline).
 */
export function chipFor(item: Attachment) {
  const chip = document.createElement('span')
  chip.className = 'yl-inline'
  chip.contentEditable = 'false'
  chip.dataset['id'] = String(item.id)
  chip.dataset['kind'] = item.kind
  chip.title = `${item.name} · ${item.size}`

  const lead = document.createElement('span')
  lead.className = 'yl-inline__lead'
  if (item.preview) {
    const thumb = document.createElement('img')
    thumb.className = 'yl-inline__thumb'
    thumb.src = item.preview
    thumb.alt = ''
    lead.append(thumb)
  } else {
    const icon = document.createElementNS(SVG, 'svg')
    icon.setAttribute('class', 'yl-inline__icon')
    icon.setAttribute('viewBox', '0 0 16 16')
    icon.setAttribute('aria-hidden', 'true')
    for (const [d, className] of [
      [PAGE, 'yl-inline__page'],
      [FOLD, 'yl-inline__fold'],
    ] as const) {
      const path = document.createElementNS(SVG, 'path')
      path.setAttribute('d', d)
      path.setAttribute('class', className)
      icon.append(path)
    }
    lead.append(icon)
  }
  const remove = document.createElement('span')
  remove.className = 'yl-inline__remove'
  remove.setAttribute('role', 'button')
  remove.setAttribute('aria-label', `Remove ${item.name}`)
  lead.append(remove)

  const name = document.createElement('span')
  name.className = 'yl-inline__name'
  // Images are labelled by number (the stylesheet counts them); files by name.
  if (item.kind === 'file') name.textContent = item.name
  chip.append(lead, name)
  return chip
}

/** The field's content in order: its text (line breaks kept) and each attachment's chip. */
export function partsOf(field: HTMLElement): Part[] {
  const parts: Part[] = []
  let text = ''
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) text += child.textContent ?? ''
      else if (child instanceof HTMLElement) {
        if (child.classList.contains('yl-inline')) {
          if (text) parts.push({ text })
          text = ''
          parts.push({ attachment: Number(child.dataset['id']) })
        } else if (child.tagName === 'BR') text += '\n'
        else {
          // A line the browser wrapped in its own block.
          if (text && !text.endsWith('\n')) text += '\n'
          walk(child)
        }
      }
    }
  }
  walk(field)
  // The browser keeps a last line break in place for the caret; it isn't the message's.
  if (text.endsWith('\n')) text = text.slice(0, -1)
  if (text) parts.push({ text })
  return parts
}

/**
 * The message as text, each attachment as a label where it sits: images numbered in
 * order ("[Image 1]"), files by name ("[File: notes.md]"). What the agents will read, with
 * the attachments themselves alongside.
 */
export function textOf(parts: Part[], attachments: ReadonlyMap<number, Attachment>) {
  let images = 0
  return parts
    .map((part) => {
      if ('text' in part) return part.text
      const item = attachments.get(part.attachment)
      if (!item) return ''
      return item.kind === 'image' ? `[Image ${++images}]` : `[File: ${item.name}]`
    })
    .join('')
}

/** What a node reads as next to a caret: its text, a line break, or (a chip) a word. */
const asText = (node: Node | null | undefined) =>
  !node
    ? ''
    : node.nodeType === Node.TEXT_NODE
      ? node.textContent!
      : node.nodeName === 'BR'
        ? '\n'
        : 'x'

/** The text on either side of a collapsed range, reaching into the neighbouring node when
    the range is at the edge of one (or between nodes). */
export function textAround(range: Range) {
  const { startContainer: node, startOffset: at } = range
  if (node.nodeType !== Node.TEXT_NODE) {
    return { before: asText(node.childNodes[at - 1]), after: asText(node.childNodes[at]) }
  }
  const text = node.textContent!
  return {
    before: text.slice(0, at) || asText(node.previousSibling),
    after: text.slice(at) || asText(node.nextSibling),
  }
}

/** A collapsed range at the end of an element: where text goes when there's no caret. */
export function endOf(element: HTMLElement) {
  const range = document.createRange()
  range.selectNodeContents(element)
  range.collapse(false)
  return range
}

/** The selection, if it's inside an element. */
export function selectionIn(element: HTMLElement) {
  const selection = getSelection()
  if (!selection || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  return element.contains(range.commonAncestorContainer) ? range : null
}

/** Puts the caret at a range (collapsed), in its element. */
export function caretAt(range: Range) {
  const selection = getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

/** The chip beside a collapsed caret in the field, on the given side, if there is one. */
export function chipBeside(field: HTMLElement, side: 'before' | 'after') {
  const range = selectionIn(field)
  if (!range || !range.collapsed) return null
  const { startContainer: node, startOffset: at } = range
  const step = (from: Node | null | undefined) =>
    side === 'before' ? from?.previousSibling : from?.nextSibling
  let near: Node | null | undefined
  if (node.nodeType === Node.TEXT_NODE) {
    const length = node.textContent!.length
    if (side === 'before' ? at > 0 : at < length) return null
    near = step(node)
  } else near = node.childNodes[side === 'before' ? at - 1 : at]
  while (near?.nodeType === Node.TEXT_NODE && near.textContent === '') near = step(near)
  return near instanceof HTMLElement && near.classList.contains('yl-inline') ? near : null
}

/* ---------- Motion ----------
   A chip opens from nothing to its width as it's set in, and folds back to nothing as it's
   taken out, so the text after it glides along instead of jumping. The spaces that come
   and go with it are folded into it too (its margins start or end that much negative), so
   not even they jump. */

const OPEN = { duration: 280, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' }
const FOLD_AWAY = { duration: 200, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' }

/** How wide some of a text node is on screen (a space, say). */
export function widthOf(text: Text, from = 0, to = text.length) {
  const range = document.createRange()
  range.setStart(text, from)
  range.setEnd(text, to)
  return range.getBoundingClientRect().width
}

/** The text beside a chip that comes or goes with it: its width before and after it. */
export type Beside = { before: number; after: number }

/** A chip at its size, as it rests: its exact width (not rounded to a whole pixel, or the
    text beside it would shift a hair as the motion ends or starts). */
function open(chip: HTMLElement): Keyframe {
  const style = getComputedStyle(chip)
  return {
    width: `${chip.getBoundingClientRect().width}px`,
    paddingLeft: style.paddingLeft,
    paddingRight: style.paddingRight,
    marginLeft: style.marginLeft,
    marginRight: style.marginRight,
    opacity: 1,
  }
}

/** A chip folded to nothing, taking `beside` of the text next to it with it. */
const folded = (beside: Beside): Keyframe => ({
  width: '0px',
  paddingLeft: '0px',
  paddingRight: '0px',
  marginLeft: `${-beside.before}px`,
  marginRight: `${-beside.after}px`,
  opacity: 0,
})

/**
 * Opens a chip that's just been set into the text: it widens from nothing (its content
 * uncovered from the left, never squeezed) while its preview or page scales up into
 * place, a beat behind. `delay` staggers several set in at once.
 */
export function growIn(chip: HTMLElement, beside: Beside = { before: 0, after: 0 }, delay = 0) {
  if (reducedMotion()) return
  chip.dataset['moving'] = ''
  const motion = chip.animate([folded(beside), open(chip)], {
    ...OPEN,
    delay,
    fill: 'backwards',
  })
  chip.querySelector('.yl-inline__lead')?.animate(
    [
      { scale: 0.5, opacity: 0 },
      { scale: 1, opacity: 1 },
    ],
    {
      ...OPEN,
      delay: delay + 50,
      fill: 'backwards',
    },
  )
  motion.finished.then(
    () => delete chip.dataset['moving'],
    () => undefined,
  )
}

/**
 * Folds a chip away to nothing, taking `beside` of the text next to it along, and holds
 * it there. Resolves once it's out of sight, with the motion, to cancel once the chip is
 * gone from the text (so undo brings it back whole).
 */
export async function foldOut(chip: HTMLElement, beside: Beside) {
  if (reducedMotion()) return null
  chip.dataset['moving'] = ''
  const motion = chip.animate([open(chip), folded(beside)], { ...FOLD_AWAY, fill: 'forwards' })
  await motion.finished.catch(() => undefined)
  return motion
}

export function lineBefore(field: HTMLElement) {
  const selection = getSelection()
  if (!selection?.rangeCount || !selection.isCollapsed) return null
  const caret = selection.getRangeAt(0)
  if (!field.contains(caret.startContainer)) return null
  const before = document.createRange()
  before.selectNodeContents(field)
  before.setEnd(caret.startContainer, caret.startOffset)
  let text = ''
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) text += child.textContent ?? ''
      else if (child instanceof HTMLElement) {
        if (child.classList.contains('yl-inline')) text += '￼'
        else if (child.tagName === 'BR') text += '\n'
        else walk(child)
      }
    }
  }
  walk(before.cloneContents())
  return text.slice(text.lastIndexOf('\n') + 1)
}

export function replaceBefore(count: number, text: string) {
  const selection = getSelection()
  if (!selection) return
  for (let i = 0; i < count; i++) selection.modify('extend', 'backward', 'character')
  if (text) document.execCommand('insertText', false, text)
  else document.execCommand('delete')
}
