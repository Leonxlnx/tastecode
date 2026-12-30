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
export {
  agentMark,
  providerMark,
  sourceAbout,
  type ProviderMark,
} from '../lib/provider-presentation.js'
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
// The tests' fake transport (`../lib/test-transport.js`) isn't handed on from here: it takes
// the server's schemas from the root entry, and a module the page loads that names it puts
// every one of them, and its evaluation, into the launch bundle (`launch-bundle.test.ts`).
