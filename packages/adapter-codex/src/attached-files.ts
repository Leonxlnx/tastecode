import path from 'node:path'

/**
 * Codex accepts supported images as `localImage` inputs and app/plugin URIs as
 * `mention` inputs, but drops plain file paths sent as `mention`. Ordinary
 * attached files therefore go at the end of the prompt text in the same format
 * Claude Code uses, and saved/echoed prompts unwrap them back into attachments.
 */
const ATTACHED_FILES_HEADING = '\n\nAttached file paths:\n'
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'])
const CODEX_MENTION_URI = /^(?:app|plugin|mcp):\/\//i

/** The prompt text Codex gets: the words, then the path of each file that is no image or URI mention. */
export function withAttachedFilePaths(text: string, files: readonly string[]): string {
  return files.length
    ? `${text}${ATTACHED_FILES_HEADING}${files.map((file) => `- ${JSON.stringify(file)}`).join('\n')}`
    : text
}

/** A saved prompt apart: what the user wrote, and the files that went by path. */
export type SavedPromptParts = { text: string; files: string[] }

/**
 * The words and the file paths of a saved prompt. Text that does not end in
 * exactly the list `withAttachedFilePaths` writes is returned whole. Attached
 * files go by absolute path, so a list of other text is the user's own.
 */
export function splitAttachedFilePaths(text: string): SavedPromptParts {
  const whole: SavedPromptParts = { text, files: [] }
  const at = text.lastIndexOf(ATTACHED_FILES_HEADING)
  if (at === -1) return whole
  const files: string[] = []
  for (const line of text
    .slice(at + ATTACHED_FILES_HEADING.length)
    .replace(/\n+$/, '')
    .split('\n')) {
    if (!line.startsWith('- ')) return whole
    let file: unknown
    try {
      file = JSON.parse(line.slice(2))
    } catch {
      return whole
    }
    if (typeof file !== 'string' || !(path.posix.isAbsolute(file) || path.win32.isAbsolute(file)))
      return whole
    files.push(file)
  }
  return { text: text.slice(0, at), files }
}

function isSupportedCodexImage(filePath: string): boolean {
  const dot = filePath.lastIndexOf('.')
  return dot === -1 ? false : IMAGE_EXTENSIONS.has(filePath.slice(dot).toLowerCase())
}

function isCodexMentionUri(value: string): boolean {
  return CODEX_MENTION_URI.test(value)
}

function attachmentBasename(value: string): string {
  const parts = value.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? value
}

export type CodexInputItem =
  | { type: 'text'; text: string; text_elements: [] }
  | { type: 'localImage'; path: string }
  | { type: 'mention'; name: string; path: string }

/**
 * Builds the JSON-RPC `input` array for `turn/start` and `turn/steer`.
 * Supported images go as `localImage`, app/plugin URIs stay `mention`, and
 * ordinary disk files (including unsupported image formats like `.heic`) go
 * into the prompt text via `withAttachedFilePaths` so the model receives them.
 */
export function codexTurnInput(text: string, attachments: readonly string[]): CodexInputItem[] {
  const files: string[] = []
  const extras: Array<Exclude<CodexInputItem, { type: 'text' }>> = []
  for (const attachment of attachments) {
    if (isCodexMentionUri(attachment)) {
      extras.push({ type: 'mention', name: attachmentBasename(attachment), path: attachment })
    } else if (isSupportedCodexImage(attachment)) {
      extras.push({ type: 'localImage', path: attachment })
    } else {
      files.push(attachment)
    }
  }
  return [{ type: 'text', text: withAttachedFilePaths(text, files), text_elements: [] }, ...extras]
}
