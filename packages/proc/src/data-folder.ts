import os from 'node:os'
import path from 'node:path'

/**
 * The XDG spec treats an empty or relative XDG_DATA_HOME as unset. Anything else would
 * resolve against the working directory and open a fresh database there.
 */
function absolute(directory: string | undefined): string | undefined {
  return directory && path.isAbsolute(directory) ? directory : undefined
}

/** Where this system keeps the data of the programs of a user. */
export function appDataFolder(env: NodeJS.ProcessEnv = process.env): string {
  const home = os.homedir()
  return process.platform === 'win32'
    ? (absolute(env['APPDATA']) ?? path.join(home, 'AppData', 'Roaming'))
    : process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support')
      : (absolute(env['XDG_DATA_HOME']) ?? path.join(home, '.local', 'share'))
}

/** The folder the database is in, without opening or moving anything. */
export function dataFolder(env: NodeJS.ProcessEnv = process.env): string {
  return env['HARNESS_DATA_DIR'] || path.join(appDataFolder(env), 'TasteCode')
}

/** Where chats get checkouts of their own. Outside any repository, on purpose. */
export function checkoutsFolder(env: NodeJS.ProcessEnv = process.env): string {
  return env['HARNESS_WORKTREE_DIR'] || path.join(dataFolder(env), 'trees')
}
