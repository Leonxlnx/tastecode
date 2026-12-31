const TALK = 'helper:'

/** The id a helper's conversation is shown under: a chat of the window's that no list has.
    `below`: that of the helper of its own that asks, or of one agent of a workflow. */
export const talkId = (chat: string, item: string, below?: string) =>
  `${TALK}${chat}:${item}${below ? `:${below}` : ''}`
export const isTalk = (id: string) => id.startsWith(TALK)
