/**
 * What a chat's agent can't do here, told with the chat (`ChatInfo.can`), so a control whose
 * feature isn't there stays away instead of doing nothing. Only `false` hides: a flag that's
 * absent, like a chat with no `can` at all (the desktop host's own chats), means it can.
 */
export type ChatCan = {
  /** Send an earlier message of yours again in other words (`chat.send` with `edit`). */
  edit?: boolean
  /** Start a new chat as a copy of this one up to a point (`chat.fork`). */
  fork?: boolean
  /** Stop the turn under way: not one that runs in the agent's own app. */
  stop?: boolean
  /** Turn the agent's questions to you off for this chat (`ChatSetup.questions`). */
  questions?: boolean
  /** Take images with a message. */
  images?: boolean
}
