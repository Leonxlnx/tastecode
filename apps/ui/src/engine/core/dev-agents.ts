/**
 * The client pieces in `../lib` (from the classic client) the agents half of the engine uses:
 * how it names providers' marks and draws them, and how it runs a provider's own sign-in in a
 * terminal on the server. Beside `dev.ts` and `dev-runtime.ts` (the chat half's), this is the
 * only file of the agents half that reaches into `../lib` and `@harness/contracts`, so a move
 * of either changes these three files.
 *
 * Nothing here touches the page at import time; it loads in Node for the tests.
 */
export { DEFAULT_ACCOUNT_ID } from '@harness/contracts/ids'
export { agentMark, providerMark, type ProviderMark } from '../lib/provider-presentation.js'
export {
  beginLimitReset,
  beginLogin,
  cancelInstall,
  clearInstall,
  installState,
  limitResetKey,
  loginKey,
  resizeSession,
  signInCode,
  subscribeInstalls,
  typeInto,
} from '../lib/provider-install.js'
export { ProviderIcon } from '../lib/ProviderIcon.js'
/** For tests only: the classic client's fake transport, which checks every answer and push it
    is given against the server's protocol. Unused in the page, so it's left out of the build. */
export { TestTransport } from '../lib/test-transport.js'
