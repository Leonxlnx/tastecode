/**
 * Voice messages (`@harness/contracts/voice-message`): a recording made in the chat box that
 * goes to a model which hears audio. In a message it is a file part told by its name; here is
 * how it is read back for the window to play (`chat.voice`), and what stands for it in words.
 */
import { voiceMessageMs } from '@harness/contracts/voice-message'
import type { ChatPart, HostMessage } from '@yolren/contracts'
import type { Item } from '../core/dev'
import type { Connection } from '../core/types'
import type { ShownPart } from './items'
import { NEW_CHAT } from './words'

/** What a voice message is called: a new chat's title, its row in the queue, its chip. */
export const VOICE_MESSAGE = 'Voice message'

/** A new chat's name when its first message has no words. */
export const titleWithout = (parts: readonly ChatPart[]) =>
  parts.some((part) => 'file' in part && voiceMessageMs(part.file.name) !== undefined)
    ? VOICE_MESSAGE
    : NEW_CHAT

/** A length as m:ss, as the recorder counted it (whole seconds), and never 0:00. */
export function clockOf(ms: number): string {
  const seconds = Math.max(1, Math.floor(ms / 1_000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** A file's name in a message's words: a voice message by its length, any other as it is. */
export function fileMark(name: string): string {
  const ms = voiceMessageMs(name)
  return ms === undefined ? `[File: ${name}]` : `[${VOICE_MESSAGE} ${clockOf(ms)}]`
}

/** Reads the recording and says what came of it: a WAV in base64, or nothing. */
export async function readVoice(
  request: Connection['request'],
  thread: string | undefined,
  asked: { id: string; path: string },
): Promise<Extract<HostMessage, { type: 'chat.voice' }>> {
  const none = { type: 'chat.voice' as const, id: asked.id }
  if (!thread || voiceMessageMs(asked.path) === undefined) return none
  try {
    const { mimeType, data } = await request('attachments.read', {
      threadId: thread,
      path: asked.path,
    })
    return mimeType.startsWith('audio/') && data ? { ...none, data } : none
  } catch {
    // Gone from the disk, or not one of this chat's.
    return none
  }
}

/** A message's parts as shown when it was sent, each recording with where it was saved. */
export function withRecordings(parts: ShownPart[], item: Pick<Item, 'attachments'>): ShownPart[] {
  const saved = (item.attachments ?? []).filter((path) => voiceMessageMs(path) !== undefined)
  if (saved.length === 0) return parts
  const known = new Set(parts.flatMap((part) => ('file' in part && part.path ? [part.path] : [])))
  const left = saved.filter((path) => !known.has(path))
  return parts.map((part) => {
    if (!('file' in part) || part.path || voiceMessageMs(part.file) === undefined) return part
    const path = left.shift()
    return path ? { ...part, path } : part
  })
}
