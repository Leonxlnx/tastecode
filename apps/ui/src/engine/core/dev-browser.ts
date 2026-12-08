/**
 * TasteCode's server protocol for the agent's browser (the `browser.command` and
 * `browser.commandCancelled` pushes, the `browser.result` answer) and the address bar's rule
 * (`lib/browser-url.ts`, from the classic client), as the engine's browser service
 * (`engine/browser`) uses them. Nothing here touches the page; the one piece that does
 * (announcing the chat on screen) is in `dev-runtime.ts`.
 */
export type { BrowserCommand, BrowserResult } from '@harness/contracts'
export { BROWSER_CONSOLE_MAX, BROWSER_PNG_MAX, BROWSER_TEXT_MAX } from '@harness/contracts'
// The address bar's own rule (https anywhere, plain http on this machine only), which the
// desktop shell enforces too (apps/desktop/src/embedded-browser.ts).
export { browserAddress } from '../lib/browser-url.js'
