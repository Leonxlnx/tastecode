const TALK = 'helper:'

/** The id a helper's conversation is shown under: a chat of the window's that no list has.
    `asking`: that of the helper of its own that asks. */
export const talkId = (chat: string, item: string, asking?: string) =>
  `${TALK}${chat}:${item}${asking ? `:${asking}` : ''}`
export const isTalk = (id: string) => id.startsWith(TALK)
