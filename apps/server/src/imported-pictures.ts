import type { DomainEvent } from '@harness/contracts'
import { keepPicture } from './uploaded-attachment.js'

/**
 * Keeps the pictures of a saved session's prompts as files, and names those in its rows. A
 * provider saves a pasted picture as a data URL, which would travel with every page of the
 * chat that has the prompt on it. A picture that cannot be kept stays as it was saved.
 */
export async function withKeptPictures<Entry extends { event: DomainEvent }>(
  entries: Entry[],
  directory: string | undefined,
  log: (message: string) => void,
): Promise<Entry[]> {
  if (directory === undefined) return entries
  let kept = entries
  for (const [index, entry] of entries.entries()) {
    const { event } = entry
    if (event.type !== 'item.completed' || !event.item.attachments?.some(isDataUrl)) continue
    const attachments: string[] = []
    for (const attachment of event.item.attachments) {
      const file = isDataUrl(attachment)
        ? await keepPicture(attachment, directory).catch((error: unknown) => {
            log(`A picture could not be kept: ${String((error as Error)?.message ?? error)}`)
            return undefined
          })
        : undefined
      attachments.push(file ?? attachment)
    }
    if (kept === entries) kept = entries.slice()
    kept[index] = { ...entry, event: { ...event, item: { ...event.item, attachments } } }
  }
  return kept
}

function isDataUrl(attachment: string): boolean {
  return attachment.startsWith('data:')
}
