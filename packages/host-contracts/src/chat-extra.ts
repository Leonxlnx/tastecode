import type { Memory } from './memories-extra'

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

/** What a chat's setup carries beyond the designer's fields. */
export type ChatSetupExtras = {
  /** Plan mode: the chat's next message asks the agent for a plan and changes no files. Only
      for an agent that can (`AgentCan.plan`). Absent: an ordinary message. */
  plan?: boolean
  /** How many minutes a question of its agent may stand unanswered before the agent goes on by
      itself (`questions` off: it never asks). Absent or null: as long as it takes. */
  wait?: number | null
  /** With `account`, while a turn runs: `now` stops the turn and moves the chat at once.
      Absent, the chat moves by itself when the turn has ended. */
  accountWhen?: 'now'
}

/** What a chat's info carries beyond the designer's fields. */
export type ChatInfoExtras = {
  /** Another account of its agent picked for it, which it is not on yet: it moves there when its
      turn has ended. Null or missing: none. */
  nextAccount?: string | null
}

/** What a line of the chat's own carries beyond the designer's fields. */
export type ChatNoticeExtras = {
  /** The chat moved to this account of its agent; the line names it (`text` alone does not). */
  account?: { agent: string; id: string }
  /** It says that this was kept in memory, as it was then (`text` says the same in words). */
  memory?: Memory
}

/** What a question carries beyond the designer's fields. */
export type ChatQuestionRowExtras = {
  /** Nobody answered it and the agent was told to decide for itself: the time the chat gives a
      question was up (`minutes`), or its questions were turned off while it was open. */
  letGo?: { by: 'wait'; minutes: number } | { by: 'off' }
}

/** Asked of the host about an open question: answered with `chat.questionWait`. */
export type ChatQuestionWaitMessage = {
  type: 'chat.questionWait'
  id: string
  chat: string
  item: string
  /** The person is on it (picking, typing): its time starts over first. */
  hold?: boolean
}

/** How much longer it may stand unanswered, of how long; null: as long as it takes. */
export type ChatQuestionWaitHostMessage = {
  type: 'chat.questionWait'
  id: string
  wait: { leftMs: number; ofMs: number } | null
}

/** What the agent's words carry beyond the designer's fields. */
export type ChatTextExtras = {
  /** They are a plan a turn in plan mode handed back, to be built or changed. `native`: the
      agent's own plan mode marked it; `plain`: the agent has none, so it was asked to only
      plan, ran read-only, and its last words are taken as the plan. */
  plan?: 'native' | 'plain'
}

/** What `chat.send` carries beyond the designer's fields. */
export type ChatSendExtras = {
  /** The account a new chat runs as: an id among its agent's accounts (`agents.state`), such
      as another of your accounts to carry a chat on (`from`) when its own is full. Absent:
      the account the backend picks. A chat that exists keeps the account it started on. */
  account?: string
  /** It carries on the work that was cut off (Continue): where messages wait until you send
      again (`chat.queue`'s `held`), it goes before them. Anywhere else it takes its turn. */
  ahead?: boolean
}
