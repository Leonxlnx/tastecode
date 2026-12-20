import { mkdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { setCommandEnvironment } from '@harness/proc/cli'

/**
 * Starting with nothing signed in, for a test of the first start on a computer whose agents
 * are already signed in, without touching those sign-ins.
 *
 * The switch is a folder named `separate-sign-ins` in the app's data folder (next to
 * `tastecode.db`). While it is there, every agent's command-line tool runs with a home of its
 * own inside it, so the app finds every agent signed out, and a sign-in made in the app is
 * written there and nowhere else. The tools' own homes (`~/.claude`, `~/.codex`, `~/.grok`,
 * OpenCode's data folder, Cursor's `%APPDATA%\Cursor`, Antigravity's `~/.gemini`) are never
 * opened. Removing or renaming the folder brings the computer's own sign-ins back at the next
 * start. It changes nothing for anyone who does not create it.
 *
 * Each tool is moved by the variable it reads itself: Claude Code CLAUDE_CONFIG_DIR, Codex
 * CODEX_HOME, Grok GROK_HOME, OpenCode XDG_DATA_HOME, Cursor CURSOR_CONFIG_DIR and, for its
 * sign-in file on Windows and Linux, APPDATA / XDG_CONFIG_HOME for cursor-agent only;
 * Antigravity's agy has no variable of its own and gets a home folder of its own
 * (USERPROFILE / HOME, for agy only). Cursor on macOS keeps its sign-in in the keychain, which
 * no folder moves.
 */
export const SIGNED_OUT_FOLDER = 'separate-sign-ins'

export type SignedOutStart = {
  /** The folder every tool's home is in. */
  root: string
  /** The variables set in this process, which every agent and terminal inherits. */
  environment: Record<string, string>
  /** The variables only one command gets, by command. */
  commands: Record<string, Record<string, string>>
}

function isFolder(folder: string): boolean {
  try {
    return statSync(folder).isDirectory()
  } catch {
    return false
  }
}

/** What the switch sets, from the data folder; undefined when the folder is not there. */
export function signedOutStart(
  dataFolder: string,
  platform: NodeJS.Platform = process.platform,
): SignedOutStart | undefined {
  const root = path.join(dataFolder, SIGNED_OUT_FOLDER)
  if (!isFolder(root)) return undefined
  const home = (name: string) => path.join(root, name)
  const cursorHome = home('cursor')
  const agyHome = home('antigravity')
  return {
    root,
    environment: {
      CLAUDE_CONFIG_DIR: home('claude-code'),
      CODEX_HOME: home('codex'),
      GROK_HOME: home('grok'),
      XDG_DATA_HOME: home('opencode'),
      CURSOR_CONFIG_DIR: path.join(cursorHome, 'config'),
    },
    commands: {
      'cursor-agent':
        platform === 'win32'
          ? { APPDATA: path.join(cursorHome, 'appdata') }
          : { XDG_CONFIG_HOME: path.join(cursorHome, 'xdg-config') },
      agy: platform === 'win32' ? { USERPROFILE: agyHome } : { HOME: agyHome },
    },
  }
}

/**
 * Turns the switch on for this process when the folder is there: creates the homes (Codex
 * refuses a CODEX_HOME that does not exist) and sets the variables. Runs once at the start,
 * before anything reads a tool's home. `HARNESS_DATA_DIR` is pinned first, because on Linux
 * the data folder itself follows XDG_DATA_HOME.
 */
export function enterSignedOutStart(
  dataFolder: string,
  env: NodeJS.ProcessEnv = process.env,
  log: (line: string) => void = (line) => console.log(line),
): SignedOutStart | undefined {
  const start = signedOutStart(dataFolder)
  if (!start) return undefined
  env['HARNESS_DATA_DIR'] ??= dataFolder
  const folders = [
    ...Object.values(start.environment),
    ...Object.values(start.commands).flatMap((one) => Object.values(one)),
  ]
  for (const folder of folders) mkdirSync(folder, { recursive: true })
  Object.assign(env, start.environment)
  for (const [command, variables] of Object.entries(start.commands))
    setCommandEnvironment(command, variables)
  log(`[server] separate sign-ins: every agent signs in inside ${start.root}`)
  return start
}
