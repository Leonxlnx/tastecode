/**
 * The client pieces in `../lib` that need the page: the WebSocket transport, the server's
 * address, and what the desktop's preload says about the server it started (`window.harness`).
 * Kept apart from `dev.ts` so the rest of the engine loads without a `window`.
 */
// Zod must not compile its schemas with `new Function`: the page's CSP has no `unsafe-eval`.
import '../lib/zod-jitless.js'

export { Transport as WebSocketTransport } from '../lib/transport.js'
export { serverBaseUrl } from '../lib/server-url.js'
export {
  isDesktop,
  isStartupBenchmark,
  ownServerListening,
  ownServerToken,
  reportStartupMilestone,
} from '../lib/server-bridge.js'
