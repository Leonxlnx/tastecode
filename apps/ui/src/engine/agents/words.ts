/**
 * Every word the agents half puts in front of you beyond the server's own (an agent's
 * problem, a sign-in's error are shown as the server says them). All here, so they can be
 * read and changed in one place; each says where it comes from. The chat half's are in
 * `../chat/words.ts`.
 */
import type { Agent } from '@yolren/contracts'

/** The label a further account is made with on the server (`accounts.create` needs one).
    This interface names accounts by their address (agents.ts: nameOf), so only the classic
    client shows it. New; the classic client asks you to type one. */
export const accountLabel = (n: number) => `Account ${n}`

/**
 * Why the chat box can't send with the model it shows. The designer's note was "<model> runs
 * on <agent>, which Yolren can't run yet. Pick a Claude Code model to send."; these keep its
 * shape without naming the app or assuming two agents. New.
 *
 * `why`: `model` when the agent can run but doesn't list this model now; else the agent,
 * for what keeps it from running.
 */
export function cantRun(
  model: string,
  agent: string,
  why: 'model' | Pick<Agent, 'installed' | 'problem' | 'accounts'>,
): string {
  if (why === 'model') return `${agent} doesn’t list ${model} now. Pick another model to send.`
  if (why.installed === false)
    return `${model} runs on ${agent}, which isn’t installed. Pick another model to send.`
  if (!why.problem && why.accounts.every((account) => account.signedIn === false))
    return `${model} runs on ${agent}, which you’re not signed in to. Pick another model to send.`
  return `${model} runs on ${agent}, which can’t run here yet. Pick another model to send.`
}

/** Why the chat box shows another access level than the Ask first you chose: the model's
    agent declares it can't ask before it acts, so the chat runs in the most careful mode it
    has. New (S03-09); the Ask first choice comes back with an agent that can ask. */
export const cantAsk = (agent: string) => `${agent} can’t ask first. It runs without asking.`

/** The one choice of a custom harness that can't list its models: whatever it is set up to
    run. Classic client's words (model-catalog.ts, automaticModel). */
export const PROVIDER_DEFAULT = {
  name: 'Provider default',
  description: 'The model this provider is configured to use',
}
