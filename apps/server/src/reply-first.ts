/**
 * Added to a chat's instructions while the agent note setting `replyFirst` is
 * on (Settings › Agents, "Reply before working"): the person sees at once that
 * the agent understood them, before the first tool call. Kept short because
 * it is paid on every turn.
 */
export const REPLY_FIRST_INSTRUCTIONS =
  'When the person writes to you, reply before any tool call: in one or two short, plain sentences, ' +
  'say what you understood and what you will do, then work. ' +
  'Skip this when a one-line answer is the whole reply, and for slash commands.'
