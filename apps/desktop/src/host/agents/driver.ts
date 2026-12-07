/**
 * What the accounts service needs from an agent, whichever tool is behind it: read an
 * account (who is signed in, its limits), sign it in, sign it out. `dir` is the account's
 * own folder, undefined for the tool's built-in account; `cwd` is an empty folder of
 * Yolren's to run in, so no project's settings come into it.
 */
import type { AgentId, AgentLimit } from '@yolren/contracts'
import type { Tool } from './cli'

export type Reading = {
  signedIn: boolean
  email?: string
  plan?: string
  org?: string
  /** Billed by use: no plan limits. */
  metered?: boolean
  version?: string
  /** Absent: the agent said nothing about the limits this time, so what's known stands. */
  limits?: AgentLimit[]
  /** The agent's usage service refused for now: don't ask again for a while. */
  refused?: boolean
}

export type Driver = {
  id: AgentId
  name: string
  /** The command it's started by. */
  tool: string
  /** What to tell someone who doesn't have it. */
  install: string
  read(tool: Tool, dir: string | undefined, cwd: string): Promise<Reading>
  /** Opens the agent's sign-in page (`opened` once it has); `done` settles when the sign-in
      has finished, failed or was cancelled. */
  signIn(
    tool: Tool,
    dir: string | undefined,
    cwd: string,
    opened: () => void,
  ): { done: Promise<void>; cancel: () => void }
  signOut(tool: Tool, dir: string | undefined, cwd: string): Promise<void>
}
