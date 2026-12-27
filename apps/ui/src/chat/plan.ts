/**
 * What the plan card says and offers (PlanCard.tsx, TasteCode's). The chat box had a plan mode
 * that asked for such plans until 2026-12-26, when the designer took it out.
 */
export const PLAN_WORDS = {
  /** The card, for a screen reader. */
  card: 'Plan',
  /** Over its buttons: what you can do now. */
  ask: 'Build it, or say what to change.',
  /** Over them for a plan of an agent without a plan mode of its own. */
  plain:
    'A plain plan: this agent has no plan mode, so it was told only to plan and ran read-only.',
  build: 'Build it',
  revise: 'Revise',
  /** What "Build it" sends. */
  buildMessage: 'Go ahead and build the plan.',
} as const
