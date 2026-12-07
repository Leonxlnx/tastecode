import type { Item } from './domain.js'

/** The agent tool that shows a standalone HTML file inside the chat. */
export const HTML_PREVIEW_TOOL = 'show_html'

/** The largest HTML file the preview serves. Pages that need more belong in a browser. */
export const HTML_PREVIEW_MAX_BYTES = 20 * 1024 * 1024

/**
 * The tool as each engine names it in `Item.text`: `mcp__tastecode__show_html`
 * (Claude Code), `tastecode.show_html` (Codex), `tastecode/show_html` or
 * `tastecode:show_html` (ACP agents), or bare when the engine drops the server.
 */
const TOOL_NAME = /^(?:(?:mcp__)?tastecode(?:__|[./:]))?show_html$/i

/** What a `show_html` call asked to show; undefined for any other item. */
export type HtmlPreviewCall = {
  path: string
  title: string | undefined
  /** The viewport the page is designed for, in CSS pixels. */
  width: number
  height: number
}

export const HTML_PREVIEW_DEFAULT_WIDTH = 1440
export const HTML_PREVIEW_DEFAULT_HEIGHT = 900

const calls = new WeakMap<Item, HtmlPreviewCall | null>()

/**
 * The page a tool call shows, when it is a `show_html` call. Items are
 * immutable, so the answer is kept per item: the transcript asks for every
 * row on every projection.
 */
export function htmlPreviewCall(item: Item): HtmlPreviewCall | undefined {
  if (item.type !== 'tool_call') return undefined
  const known = calls.get(item)
  if (known !== undefined) return known ?? undefined
  const call = readCall(item.text)
  calls.set(item, call ?? null)
  return call
}

const previews = new WeakMap<Item, boolean>()

/**
 * Whether a tool call is a `show_html` call, decided from its name alone. The
 * transcript asks on every streamed frame, so each item's text is read once.
 */
export function isHtmlPreviewItem(item: Item): boolean {
  if (item.type !== 'tool_call') return false
  let preview = previews.get(item)
  if (preview === undefined) {
    const text = item.text ?? ''
    const newline = text.indexOf('\n')
    preview = TOOL_NAME.test((newline === -1 ? text : text.slice(0, newline)).trim())
    previews.set(item, preview)
  }
  return preview
}

function readCall(text: string | undefined): HtmlPreviewCall | undefined {
  if (!text) return undefined
  const newline = text.indexOf('\n')
  if (newline === -1 || !TOOL_NAME.test(text.slice(0, newline).trim())) return undefined
  const args = firstJsonObject(text.slice(newline + 1))
  const path = args?.['path']
  if (typeof path !== 'string' || !path.trim()) return undefined
  const title = args?.['title']
  return {
    path: path.trim(),
    title: typeof title === 'string' && title.trim() ? title.trim() : undefined,
    width: viewportSide(args?.['width'], 320, 3840, HTML_PREVIEW_DEFAULT_WIDTH),
    height: viewportSide(args?.['height'], 240, 2400, HTML_PREVIEW_DEFAULT_HEIGHT),
  }
}

function viewportSide(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback
}

/** The JSON object the text starts with, ignoring whatever output follows it. */
function firstJsonObject(text: string): Record<string, unknown> | undefined {
  const start = text.search(/\S/)
  if (start === -1 || text[start] !== '{') return undefined
  let depth = 0
  let quoted = false
  for (let index = start; index < text.length; index++) {
    const char = text[index]
    if (quoted) {
      if (char === '\\') index += 1
      else if (char === '"') quoted = false
      continue
    }
    if (char === '"') quoted = true
    else if (char === '{' || char === '[') depth += 1
    else if (char === '}' || char === ']') {
      depth -= 1
      if (depth === 0) {
        try {
          const value: unknown = JSON.parse(text.slice(start, index + 1))
          return value && typeof value === 'object' && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : undefined
        } catch {
          return undefined
        }
      }
    }
  }
  return undefined
}
