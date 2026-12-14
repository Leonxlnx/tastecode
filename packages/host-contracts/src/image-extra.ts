/**
 * A picture one of a chat's messages attached, in full: for the window's picture viewer
 * (`apps/ui/src/chat/Lightbox.tsx`). TasteCode's server reads it from the chat's own messages
 * (`attachments.read`), so only a path the chat names can be read, and only as an image.
 */

/** Window → host: the picture at `path` (a message's `image` part's `path`) in `chat`,
    answered with `chat.image` and the same `id`. */
export type ImageClientMessage = { type: 'chat.image'; id: string; chat: string; path: string }

/** Host → window: the picture as a data URL; none when it couldn't be read. */
export type ImageHostMessage = { type: 'chat.image'; id: string; url?: string }
