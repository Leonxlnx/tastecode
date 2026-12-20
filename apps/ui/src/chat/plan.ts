/**
 * Plan mode (TasteCode's): the chat's agent explores and writes a plan but changes no files,
 * and the plan comes back as a card to build or to change. Shown only for an agent that can
 * plan (`AgentCan.plan`). The words are kept together here, as the owner may want others.
 */
import { ListIcon } from '../icons'

/** Plan mode as a row of the chat box's Mode menu and as the chip's mode. */
export const PLAN_MODE = {
  id: 'plan',
  label: 'Plan',
  detail: 'Explores and writes a plan, changes no files',
  short: 'Plans only, changes no files',
  icon: ListIcon,
} as const

/** What the plan card says and offers. */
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
  /** What "Build it" sends, out of plan mode. */
  buildMessage: 'Go ahead and build the plan.',
} as const
