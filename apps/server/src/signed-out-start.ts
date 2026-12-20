import { mkdirSync, statSync } from 'node:fs'
import os from 'node:os'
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
 * The history readers are the exception: the chats step and provider history keep reading the
 * person's own Claude Code, Codex, Grok and OpenCode homes (`historyHomes`), read-only, so their
 * chats can still be brought along. Nothing is written there.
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
  /**
   * Where each agent's saved chats are read from by the history readers (the chats step and
   * provider history): the person's own homes, as their environment named them before the
   * switch, so their chats can still be brought along. The readers only ever read there (the
   * history sources open files and OpenCode's database read-only); signing in, running an agent
   * and its settings use the homes inside `root`.
   */
  historyHomes: HistoryHomes
  /** The same per agent inside `root`, where chats run in the app are saved. */
  agentHistoryHomes: HistoryHomes
}

/** Per agent whose saved chats live in a home the switch moves, that home. */
export type HistoryHomes = { 'claude-code': string; codex: string; grok: string; opencode: string }

type HistoryHomeProvider = keyof HistoryHomes

/**
 * The folder each history reader takes as its root, from an environment: Claude Code's config
 * folder, CODEX_HOME, GROK_HOME and OpenCode's data folder, with the same fallbacks the readers
 * use (`~/.claude`, `~/.codex`, `~/.grok`, `<XDG_DATA_HOME or ~/.local/share>/opencode`).
 */
export function historyHomesOf(env: NodeJS.ProcessEnv, home: string = os.homedir()): HistoryHomes {
  return {
    'claude-code': env['CLAUDE_CONFIG_DIR'] ?? path.join(home, '.claude'),
    codex: env['CODEX_HOME'] ?? path.join(home, '.codex'),
    grok: env['GROK_HOME']?.trim() || path.join(home, '.grok'),
    opencode:
      env['OPENCODE_DATA_DIR'] ??
      path.join(env['XDG_DATA_HOME'] ?? path.join(home, '.local', 'share'), 'opencode'),
  }
}

let entered: SignedOutStart | undefined

/**
 * The home a history reader of this agent reads when no account names one: the person's own
 * while the switch is on, undefined otherwise (the reader then follows the environment).
 */
export function historyHome(provider: string): string | undefined {
  return entered?.historyHomes[provider as HistoryHomeProvider]
}

/**
 * While the switch is on, the home a chat run in the app on the default account saved its
 * session in (for reading its sub-agents back); undefined otherwise.
 */
export function agentHistoryHome(provider: string): string | undefined {
  return entered?.agentHistoryHomes[provider as HistoryHomeProvider]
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
  env: NodeJS.ProcessEnv = process.env,
): SignedOutStart | undefined {
  const root = path.join(dataFolder, SIGNED_OUT_FOLDER)
  if (!isFolder(root)) return undefined
  const home = (name: string) => path.join(root, name)
  const cursorHome = home('cursor')
  const agyHome = home('antigravity')
  const environment = {
    CLAUDE_CONFIG_DIR: home('claude-code'),
    CODEX_HOME: home('codex'),
    GROK_HOME: home('grok'),
    XDG_DATA_HOME: home('opencode'),
    CURSOR_CONFIG_DIR: path.join(cursorHome, 'config'),
  }
  return {
    root,
    environment,
    // Read from the environment before the switch changes it.
    historyHomes: historyHomesOf(env),
    agentHistoryHomes: historyHomesOf({ ...env, ...environment }),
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
  const start = signedOutStart(dataFolder, process.platform, env)
  entered = start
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
