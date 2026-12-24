import path from 'node:path'

/** Both the live prompt and its saved copy use this suffix for ordinary files. */
const ATTACHED_FILES_HEADING = '\n\nAttached file paths:\n'

export function withAttachedFilePaths(text: string, files: readonly string[]): string {
  return files.length
    ? `${text}${ATTACHED_FILES_HEADING}${files.map((file) => `- ${JSON.stringify(file)}`).join('\n')}`
    : text
}

export type SavedPromptParts = { text: string; files: string[] }

/** Keep the original text unless every line in the suffix names an absolute path. */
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
