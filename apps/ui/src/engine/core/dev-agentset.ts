/**
 * The classic client's pieces the agents' setup uses (engine/agents/setup.ts): how it runs an
 * agent's install or update in a terminal on the server and follows it to its end. Beside
 * `dev-agents.ts`, this is the only file of the setup that reaches into `apps/web/src`, so a
 * move there changes this file alone.
 *
 * Nothing here touches the page at import time; it loads in Node for the tests.
 */
export {
  beginInstall,
  beginUpdate,
  cancelInstall,
  clearInstall,
  installKey,
  installState,
  resetInstalls,
  subscribeInstalls,
  updateKey,
  type InstallState,
} from '../../../../web/src/provider-install.js'
export type {
  DetectedAccountHome,
  ModelConnection,
  ProviderUpdate,
} from '@harness/contracts'
