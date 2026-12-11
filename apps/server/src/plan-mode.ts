import type { PlanMode } from '@harness/contracts'
import { PRODUCT_NAME } from '@harness/contracts'

/**
 * Goes in front of a plan turn's prompt on an engine without a plan mode of its own
 * (`capabilities.plan === 'instructed'`). Its adapter runs the turn read-only; this tells the
 * agent why its writes are refused and what to hand back. Engines with a native plan mode get
 * the user's words alone: their own plan mode says all of this.
 */
export const PLAN_ONLY_INSTRUCTION = `${PRODUCT_NAME} plan mode: plan only, do not build. Explore as much as you need (read files, search, run commands that change nothing), but do not create, edit or delete files and do not run anything that changes the project or the system; this turn runs read-only and such steps are refused. End your answer with the complete plan in Markdown, specific enough to be built as written. The user replies to build it or to ask for changes.\n\nUser request:\n`

/**
 * How a session runs the plan turn a prompt asks for, or nothing for an ordinary turn.
 * Throws for an engine that declared no plan mode: running the turn anyway would let the
 * agent change files the user asked it to leave alone.
 */
export function planModeFor(
  requested: boolean | undefined,
  declared: PlanMode | undefined,
): PlanMode | undefined {
  if (!requested) return undefined
  if (!declared) throw new Error('This agent has no plan mode. Turn plan mode off to send.')
  return declared
}
