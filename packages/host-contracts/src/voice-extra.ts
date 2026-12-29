/**
 * A voice message in a chat (TasteCode's): a recording that went to a model which hears audio.
 * It is a message's `file` part, told by its name (`@harness/contracts/voice-message`), and
 * TasteCode's server reads it back from the chat's own messages (`attachments.read`), so only
 * a recording the chat names can be played.
 */

/** Window → host: the recording at `path` (a message's `file` part's `path`) in `chat`,
    answered with `chat.voice` and the same `id`. */
export type VoiceMessageClientMessage = {
  type: 'chat.voice'
  id: string
  chat: string
  path: string
}

/** Host → window: the recording, a WAV in base64; none when it couldn't be read. */
export type VoiceMessageHostMessage = { type: 'chat.voice'; id: string; data?: string }
