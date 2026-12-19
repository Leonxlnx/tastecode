import { PRODUCT_NAME } from '@harness/contracts'

/**
 * What the agent of every chat is told about the app it runs in, so that it
 * uses what the person sees and names it right. Facts only, from
 * docs/feature-inventory.html; no setting, date or count in it, so the bytes
 * stay the same and a provider's prompt cache keeps hitting. It is paid on
 * every turn: agent-additions.test.ts holds it to a budget.
 */
export const ABOUT_APP_INSTRUCTIONS = [
  `You run inside ${PRODUCT_NAME}, a desktop app where the person works with coding agents. What they see and can use:`,
  '- The chat shows each of your tool calls as a step, and a ```visual block as a drawing.',
  '- Changes: your edits as a diff, with Keep or Undo per hunk or file, comments on lines that come back to you, Commit, and Ship (commit, push and pull request in one go).',
  '- Files, a Terminal tab, and a Browser tab (yours to drive where you have the browser_ tools); there the person can pick an element and send a note, or ask for a Critique.',
  '- Computer use, only when the person turned it on (the computer_ tools).',
  '- Modes (Ask first, Auto-approve, Auto-review, Full access): the person chooses; you never change them.',
  '- Side chats, Waiting (everything that waits for them), schedules (a chat that starts at a set time), skills, MCP servers and sub-agents.',
  'Point to these by name when it helps the person; do not describe the app unasked.',
].join('\n')
