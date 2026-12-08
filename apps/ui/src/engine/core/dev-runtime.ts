/**
 * The classic client's pieces that need the page: its WebSocket transport, the server's
 * address, and what the desktop's preload says about the server it started (`window.harness`).
 * Kept apart from `dev.ts` so the rest of the engine loads without a `window`.
 */
// Zod must not compile its schemas with `new Function`: the page's CSP has no `unsafe-eval`.
import '../../../../web/src/zod-jitless.js'

export { Transport as WebSocketTransport } from '../../../../web/src/transport.js'
export { serverBaseUrl } from '../../../../web/src/server-url.js'
export { isDesktop, ownServerListening, ownServerToken } from '../../../../web/src/bridge.js'
// The chats whose agent may use this window's browser, kept where the transport reads them
// when it announces what this window can do (`client.capabilities`, again on every reconnect).
export { showBrowserThread } from '../../../../web/src/browser-capability.js'
