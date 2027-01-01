/**
 * What the app and its server read about themselves: which data folder, port and window are
 * theirs, how this build was started. The desktop shell sets most of them for its own server.
 */
export const OWN_VARIABLES: readonly string[] = [
  'HARNESS_ACCESS_TOKEN',
  'HARNESS_AFTER_CRASH',
  'HARNESS_APP_VERSION',
  'HARNESS_CONFIG_DIR',
  'HARNESS_DATA_DIR',
  'HARNESS_DEBUG_PORT',
  'HARNESS_DEFAULT_SKILLS_DIR',
  'HARNESS_DESKTOP_DATA_DIR',
  'HARNESS_DESKTOP_DOWNLOADS_DIR',
  'HARNESS_DESKTOP_OFFSCREEN',
  'HARNESS_DEV_SERVER',
  'HARNESS_DISABLE_GPU',
  'HARNESS_EDITION',
  'HARNESS_FLEET_WINDOW_TOKEN',
  'HARNESS_HOST',
  'HARNESS_HOST_DATA_DIR',
  'HARNESS_INSTANCE_TOKEN',
  'HARNESS_LEGACY_SERVER_PROCESS',
  'HARNESS_PHONE_ACCESS',
  'HARNESS_PHONE_HOST',
  'HARNESS_PHONE_PORT',
  'HARNESS_PORT',
  'HARNESS_PROJECT_LIST_INCLUDE_DEFAULTS',
  'HARNESS_PUSH_RELAY_URL',
  'HARNESS_RENDERER_ORIGIN',
  'HARNESS_STARTUP_EXIT_AFTER_READY',
  'HARNESS_STARTUP_RENDERER',
  'HARNESS_STARTUP_SETTLE_MS',
  'HARNESS_STARTUP_STARTED_AT',
  'HARNESS_WORKTREE_DIR',
  'SYNTAX_HOST_HOME',
  'SYNTAX_HOST_INTERACTIVE',
  'TASTECODE_FEEDBACK_CONFIG',
  'TASTECODE_FEEDBACK_KEY',
  'TASTECODE_FEEDBACK_URL',
]

/**
 * Windows only: `1` in every program the app starts without a window, and so in all that those
 * start in turn, also once the one between them has ended. A console window that one of them
 * opens is kept out of sight by it (apps/server/src/hidden-consoles.ts); a program started with
 * `0` shows its own.
 */
export const HIDDEN_CONSOLE = 'SYNTAX_HIDDEN_CONSOLE'

// PWD is not ours, but the shell sets it to its data folder for the server, and for a program
// started in another folder it is wrong whoever set it. HIDDEN_CONSOLE is there when an agent of
// another copy started this one; what the person starts here is not the agent's.
const NOT_HANDED_ON = new Set([...OWN_VARIABLES, HIDDEN_CONSOLE, 'PWD'])

/**
 * `env` for a program that is not a part of this app: without the variables above that it only
 * has because this process has them. A copy of the app that an agent, a terminal or a script
 * starts would otherwise open this one's data folder and port.
 *
 * It does not matter who set them here: a data folder the user chose for this server is still
 * this server's. A value of its own passes, since only somebody who meant it can have put it
 * there: an agent's own environment in Settings, or a token for one program. So do names that
 * merely look like ours, such as another product's HARNESS_ variables.
 */
export function withoutOwnVariables(
  env: NodeJS.ProcessEnv = process.env,
  /** What this process was started with. */
  own: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const kept = { ...env }
  for (const name of Object.keys(kept)) {
    // Windows reads names in any case, and process.env there finds them in any.
    const known = process.platform === 'win32' ? name.toUpperCase() : name
    if (NOT_HANDED_ON.has(known) && kept[name] === own[name]) delete kept[name]
  }
  return kept
}
