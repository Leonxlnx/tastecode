import { voiceMessageMs } from '@harness/contracts/voice-message'
import { clockOf, fileMark, VOICE_MESSAGE } from './engine/chat/voice-messages'
import { reducedMotion } from './pages/motion'
import { baseName } from './paths'

type Common = { id: number; name: string; size: string; preview?: string }

/** A file or picture put in the box, or (Yolren's @ mentions, MentionMenu.tsx) one of the
    project's files named by its path: `name` the path in the project, `path` the whole one. */
export type Attachment =
  (Common & { kind: 'file' | 'image'; file: File }) | (Common & { kind: 'mention'; path: string })

export type Part = { text: string } | { attachment: number }

function sizeOf(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB`
}

let nextId = 0
/** The number of the next thing in a box that stands as a chip. */
export const nextChipId = () => nextId++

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

export function mentionFor(path: string, name: string): Attachment {
  return { id: nextId++, kind: 'mention', name, size: '', path }
}

/** A mentioned file as it goes in the message's words: `@` and its path in the chat's folder,
    the path in double quotes when it holds a space. That is the file reference Claude Code's
    own box writes and agents read; a bare path at the top of the folder is only a word (a
    real agent took "numbers.txt" for text, 18 Dec). */
export const mentionWords = (name: string) => (/\s/.test(name) ? `@"${name}"` : `@${name}`)

/** What's typed after an @ at a word's start, up to the caret (`line`: the line before it);
    null: no @ there. As Yolren's box reads it: an address (a@b.com) has its @ inside a word. */
export const mentionTyped = (line: string) => /(?:^|\s)@([^\s@]*)$/.exec(line)?.[1] ?? null

const SVG = 'http://www.w3.org/2000/svg'
const PAGE =
  'M4.75 1.5h4.6c.4 0 .78.16 1.06.44l2.65 2.65c.28.28.44.66.44 1.06v7.1c0 .97-.78 1.75-1.75 1.75h-7a1.75 1.75 0 0 1-1.75-1.75v-9.5c0-.97.78-1.75 1.75-1.75Z'
const FOLD = 'M9.4 1.6v2.6c0 .55.45 1 1 1H13'

const FILE_MARK = [
  [PAGE, 'yl-inline__page'],
  [FOLD, 'yl-inline__fold'],
] as const
/** The microphone of a voice message (TasteCode's), as MicIcon draws it. */
const VOICE_MARK = [
  [
    'M8 1.25A2.75 2.75 0 0 1 10.75 4v3.25a2.75 2.75 0 0 1-5.5 0V4A2.75 2.75 0 0 1 8 1.25Z',
    'yl-inline__page',
  ],
  ['M3.25 7.25a4.75 4.75 0 0 0 9.5 0M8 12v2.5', 'yl-inline__stand'],
] as const

export function chipFor(item: Attachment) {
  const chip = document.createElement('span')
  chip.className = 'yl-inline'
  chip.contentEditable = 'false'
  chip.dataset['id'] = String(item.id)
  chip.dataset['kind'] = item.kind
  const voice = item.kind === 'file' ? voiceMessageMs(item.name) : undefined
  const label = voice === undefined ? item.name : `${VOICE_MESSAGE} ${clockOf(voice)}`
  chip.title = item.kind === 'mention' || voice !== undefined ? label : `${label} · ${item.size}`
  if (item.preview) {
    chip.dataset['peek'] = item.preview
    chip.dataset['peekName'] = item.name
  }
  if (item.kind === 'mention') {
    chip.dataset['file'] = item.path
    // What it is in the words, for a draft kept after the window goes (features/drafts).
    chip.dataset['words'] = mentionWords(item.name)
  }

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
    for (const [d, className] of voice === undefined ? FILE_MARK : VOICE_MARK) {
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
  remove.setAttribute('aria-label', `Remove ${label}`)
  lead.append(remove)

  const name = document.createElement('span')
  name.className = 'yl-inline__name'
  if (item.kind === 'file') name.textContent = label
  else if (item.kind === 'mention') name.textContent = baseName(item.name)
  chip.append(lead, name)
  return chip
}

export function partsOf(field: HTMLElement): Part[] {
  const parts: Part[] = []
  let text = ''
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) text += child.textContent ?? ''
      else if (child instanceof HTMLElement) {
        // A picked skill or MCP server is its words (features/composer/pick-chip.tsx).
        if (child.dataset['kind'] === 'pick') text += child.dataset['words'] ?? ''
        else if (child.classList.contains('yl-inline')) {
          if (text) parts.push({ text })
          text = ''
          parts.push({ attachment: Number(child.dataset['id']) })
        } else if (child.tagName === 'BR') text += '\n'
        else {
          if (text && !text.endsWith('\n')) text += '\n'
          walk(child)
        }
      }
    }
  }
  walk(field)
  if (text.endsWith('\n')) text = text.slice(0, -1)
  if (text) parts.push({ text })
  return parts
}

export function textOf(parts: Part[], attachments: ReadonlyMap<number, Attachment>) {
  let images = 0
  return parts
    .map((part) => {
      if ('text' in part) return part.text
      const item = attachments.get(part.attachment)
      if (!item) return ''
      if (item.kind === 'mention') return item.name
      return item.kind === 'image' ? `[Image ${++images}]` : fileMark(item.name)
    })
    .join('')
}

const asText = (node: Node | null | undefined) =>
  !node
    ? ''
    : node.nodeType === Node.TEXT_NODE
      ? node.textContent!
      : node.nodeName === 'BR'
        ? '\n'
        : 'x'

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

export function endOf(element: HTMLElement) {
  const range = document.createRange()
  range.selectNodeContents(element)
  range.collapse(false)
  return range
}

export function selectionIn(element: HTMLElement) {
  const selection = getSelection()
  if (!selection || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  return element.contains(range.commonAncestorContainer) ? range : null
}

/** Whether the page a box is on is the one that's up (a visited tab's stays behind it, inert). */
export const inView = (element: HTMLElement) =>
  element.checkVisibility({ visibilityProperty: true })

/**
 * A place that isn't inside a chip: one in it goes beside it, before it where `x` is left of
 * its middle. What is put into a chip is drawn there but is no part of the message (partsOf
 * reads a chip by its own id only).
 */
export function besideChip(range: Range, x = Infinity) {
  const { startContainer: node } = range
  const chip = (node instanceof Element ? node : node.parentElement)?.closest('.yl-inline')
  if (!chip) return range
  const { left, width } = chip.getBoundingClientRect()
  if (x < left + width / 2) range.setStartBefore(chip)
  else range.setStartAfter(chip)
  range.collapse(true)
  return range
}

export function caretAt(range: Range) {
  const selection = getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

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

const OPEN = { duration: 280, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' }
const FOLD_AWAY = { duration: 200, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' }

export function widthOf(text: Text, from = 0, to = text.length) {
  const range = document.createRange()
  range.setStart(text, from)
  range.setEnd(text, to)
  return range.getBoundingClientRect().width
}

export type Beside = { before: number; after: number }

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

const folded = (beside: Beside): Keyframe => ({
  width: '0px',
  paddingLeft: '0px',
  paddingRight: '0px',
  marginLeft: `${-beside.before}px`,
  marginRight: `${-beside.after}px`,
  opacity: 0,
})

/** Scrolls the field's own text, never the page, down to a chip that was put in by script below
    what is seen of it: only typing makes the browser do that. */
export function showIn(field: HTMLElement, chip: HTMLElement) {
  if (!field.contains(chip)) return
  const below = chip.getBoundingClientRect().bottom + 4 - field.getBoundingClientRect().bottom
  if (below > 0) field.scrollTop += below
}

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
  return motion.finished.then(
    () => void delete chip.dataset['moving'],
    () => undefined,
  )
}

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
        else {
          // A line of its own, as in partsOf: Chromium writes a new line as a block.
          if (text && !text.endsWith('\n')) text += '\n'
          walk(child)
        }
      }
    }
  }
  walk(before.cloneContents())
  return text.slice(text.lastIndexOf('\n') + 1)
}

/** Selects the `count` characters before the caret. */
export function selectBefore(count: number) {
  const selection = getSelection()
  for (let i = 0; i < count; i++) selection?.modify('extend', 'backward', 'character')
}

export function replaceBefore(count: number, text: string) {
  if (!getSelection()) return
  selectBefore(count)
  if (text) document.execCommand('insertText', false, text)
  else document.execCommand('delete')
}
