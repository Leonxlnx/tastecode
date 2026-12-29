import { isVoiceMessage } from '@harness/contracts/voice-message'
import { withAttachedFilePaths } from '@harness/proc/attached-files'

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'])
const CODEX_MENTION_URI = /^(?:app|plugin|mcp):\/\//i

function isSupportedCodexImage(filePath: string): boolean {
  const dot = filePath.lastIndexOf('.')
  return dot === -1 ? false : IMAGE_EXTENSIONS.has(filePath.slice(dot).toLowerCase())
}

function attachmentBasename(value: string): string {
  const parts = value.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? value
}

export type CodexInputItem =
  | { type: 'text'; text: string; text_elements: [] }
  | { type: 'localImage'; path: string }
  /** codex-cli 0.180 reads the file and sends the sound itself. Older ones refuse the type. */
  | { type: 'localAudio'; path: string }
  | { type: 'mention'; name: string; path: string }

/**
 * Codex drops plain paths sent as mentions. Only provider URIs use that input type. A voice
 * message goes as sound only when the turn's model `hears` it, else by its path like any file.
 */
export function codexTurnInput(
  text: string,
  attachments: readonly string[],
  hears = false,
): CodexInputItem[] {
  const files: string[] = []
  const extras: Array<Exclude<CodexInputItem, { type: 'text' }>> = []
  for (const attachment of attachments) {
    if (CODEX_MENTION_URI.test(attachment)) {
      extras.push({ type: 'mention', name: attachmentBasename(attachment), path: attachment })
    } else if (isSupportedCodexImage(attachment)) {
      extras.push({ type: 'localImage', path: attachment })
    } else if (hears && isVoiceMessage(attachment)) {
      extras.push({ type: 'localAudio', path: attachment })
    } else {
      files.push(attachment)
    }
  }
  return [{ type: 'text', text: withAttachedFilePaths(text, files), text_elements: [] }, ...extras]
}
