import type { Capabilities } from '@harness/contracts'

export const GROK_CAPABILITIES: Capabilities = {
  // Neither print mode nor an ACP session can steer or fork.
  steer: false,
  fork: false,
  interrupt: true,
  reasoningItems: true,
  // Every session that may have to ask runs over ACP, where Grok sends
  // `session/request_permission` before it acts (captured from 1.0.106).
  approvals: true,
  // Those sessions also ask the person questions (`_x.ai/ask_user_question`).
  userInput: true,
  images: true,
  // Every Grok model reports a 256K window and an 80% compaction point. The
  // 500K variant is chosen only inside Grok's own TUI, so it is not offered here.
  context: { windows: [256_000], compaction: true, compactionOff: false, defaultCompactAt: 80 },
  // spawn_subagent calls carry the subagent's state and result; its tool count
  // moves live while it is the only subagent running (see subagents.ts).
  subagents: 'progress',
  // Every process can run in another GROK_HOME, which holds that account's
  // sign-in, settings and sessions (account-home.ts).
  multipleAccounts: true,
  // Print mode runs a plan turn in Grok's own plan mode (--permission-mode plan). A session
  // over ACP has none (1.0.106: no session modes) and reports its own, instructed, mode.
  plan: 'native',
}

/** A session in print mode, which is one-shot: the launch decides what is allowed. */
export const GROK_PRINT_CAPABILITIES: Capabilities = {
  ...GROK_CAPABILITIES,
  approvals: false,
  askFirst: false,
  userInput: false,
}
