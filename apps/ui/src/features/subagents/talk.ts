const TALK = 'helper:'

/** The id a helper's conversation is shown under: a chat of the window's that no list has. */
export const talkId = (chat: string, item: string) => `${TALK}${chat}:${item}`
export const isTalk = (id: string) => id.startsWith(TALK)
