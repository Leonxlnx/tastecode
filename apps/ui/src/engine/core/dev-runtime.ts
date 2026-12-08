/**
 * The classic client's pieces that need the page: its WebSocket transport, the server's
 * address, and what the desktop's preload says about the server it started (`window.harness`).
 * Kept apart from `dev.ts` so the rest of the engine loads without a `window`.
 */
// Zod must not compile its schemas with `new Function`: the page's CSP has no `unsafe-eval`.
import '../../../../web/src/zod-jitless.js'

export { Transport as WebSocketTransport } from '../../../../web/src/transport.js'
export { serverBaseUrl } from '../../../../web/src/server-url.js'
export { isDesktop, ownServerListening, ownServerToken } from '../../../../web/src/server-bridge.js'
