/**
 * The classic client's pieces the agents half of the engine uses: how it names providers'
 * marks and draws them, and how it runs a provider's own sign-in in a terminal on the server.
 * Beside `dev.ts` and `dev-runtime.ts` (the chat half's), this is the only file of the agents
 * half that reaches into `apps/web/src` and `@harness/contracts`, so a move of either changes
 * these three files.
 *
 * Nothing here touches the page at import time; it loads in Node for the tests.
 */
export { DEFAULT_ACCOUNT_ID } from '@harness/contracts/ids'
export {
  agentMark,
  providerMark,
  type ProviderMark,
} from '../../../../web/src/provider-presentation.js'
export {
  beginLogin,
  cancelInstall,
  clearInstall,
  installState,
  loginKey,
  subscribeInstalls,
} from '../../../../web/src/provider-install.js'
export { ProviderIcon } from '../../../../web/src/ui/ProviderIcon.js'
/** For tests only: the classic client's fake transport, which checks every answer and push it
    is given against the server's protocol. Unused in the page, so it's left out of the build. */
export { TestTransport } from '../../../../web/src/test-transport.js'
