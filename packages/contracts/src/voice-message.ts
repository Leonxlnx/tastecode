/**
 * A voice message: a recording made in the chat box that goes to a model which hears audio,
 * as the recording itself. It travels like any other attached file, by its path; its name says
 * that it is one and how long it is, so a chat read back from the server, a queue or another
 * app's history still shows it as a voice message.
 *
 * A light entry (`@harness/contracts/voice-message`): importing it evaluates no schema.
 */

/** The longest recording, as for dictation. */
export const VOICE_MESSAGE_MAX_MS = 120_000
export const VOICE_MESSAGE_MIME = 'audio/wav'

/** The server puts an id of its own before the name when it keeps the file. */
const NAME = /(?:^|[\\/-])voice-message-(\d{1,6})ms\.wav$/

export const voiceMessageName = (ms: number): string =>
  `voice-message-${Math.min(VOICE_MESSAGE_MAX_MS, Math.max(1, Math.round(ms)))}ms.wav`

/** How long the voice message at this path (or of this name) is; undefined: it is none. */
export function voiceMessageMs(file: string): number | undefined {
  const ms = NAME.exec(file)?.[1]
  return ms === undefined ? undefined : Number(ms)
}

export const isVoiceMessage = (file: string): boolean => voiceMessageMs(file) !== undefined
