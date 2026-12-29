/**
 * Pictures a chat's messages attached, for the window's picture viewer (`chat.image`):
 * TasteCode's server hands out only a path the chat's own messages name, and only as an
 * image (`attachments.read`), so the window can show a picture it can't read from the disk.
 *
 * And where a message's pictures were saved: the server's copy of a message names what was
 * attached by its path, so a message shown as it was sent (its previews, in the order it was
 * written) takes those paths, in order, for its pictures.
 */
import type { HostMessage } from '@yolren/contracts'
import type { Item } from '../core/dev'
import type { Connection } from '../core/types'
import { IMAGE, type ShownPart } from './items'
import { withRecordings } from './voice-messages'

type Asked = { id: string; chat: string; path: string }

/** Reads the picture and says what came of it: a data URL, or nothing. */
export async function readImage(
  request: Connection['request'],
  thread: string | undefined,
  asked: Asked,
): Promise<Extract<HostMessage, { type: 'chat.image' }>> {
  const none = { type: 'chat.image' as const, id: asked.id }
  if (!thread || !asked.path) return none
  try {
    const { mimeType, data } = await request('attachments.read', {
      threadId: thread,
      path: asked.path,
    })
    if (!mimeType.startsWith('image/') || !data) return none
    return { ...none, url: `data:${mimeType};base64,${data}` }
  } catch {
    // Gone from the disk, or not one of this chat's.
    return none
  }
}

/** A message's parts as shown when it was sent, each picture and recording with where it was
    saved. */
export function withPaths(shown: ShownPart[], item: Pick<Item, 'attachments'>): ShownPart[] {
  const parts = withRecordings(shown, item)
  const saved = (item.attachments ?? []).filter((path) => IMAGE.test(path))
  if (saved.length === 0) return parts
  let next = 0
  return parts.map((part) => {
    if (!('image' in part) || part.path) return part
    const path = saved[next++]
    return path ? { ...part, path } : part
  })
}
