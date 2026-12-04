import { killTree, runCli, spawnCli } from '@harness/proc'
import { withClaudeAccount } from './account-home.js'
import { createClaudeCliQuery } from './cli-runtime.js'
import type { ClaudeRuntime } from './capabilities.js'
import {
  claudeSdkSpawner,
  createClaudeQuery,
  waitForAbort,
  type ClaudeQueryFactory,
  type ClaudeQueryRuntime,
  type ClaudeSpawn,
} from './sdk-runtime.js'

export type ClaudeMcpOAuthResult = {
  serverId: string
  loginId: string
  success: boolean
  error: string | null
}

export type ClaudeMcpSignIn = {
  loginId: string
  authUrl: string
  /** Stops waiting without reporting a result. */
  stop: () => void
}

type SignInQuery = Pick<ClaudeQueryRuntime, 'mcpServerStatus' | 'mcpAuthenticate' | 'mcpClearAuth'>

const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000
const SIGN_IN_POLL_MS = 1_000
const CLI_TIMEOUT_MS = 30_000
const UNSUPPORTED =
  'This Claude Code version cannot sign in to MCP servers from TasteCode. Update Claude Code.'

/**
 * Starts Claude Code's own sign-in to one MCP server and reports when it ends.
 *
 * Claude answers `mcp_authenticate` with a URL and waits for the browser's
 * redirect on a localhost port of its own; the server turns `connected` about
 * a second after the redirect arrives (captured from claude 2.1.336). A server
 * that is connected stays so until then, so its stored sign-in is cleared
 * first, as `claude mcp login` does, and only the new connection counts.
 */
export async function startClaudeMcpSignIn(
  query: SignInQuery,
  serverId: string,
  options: {
    onComplete: (result: ClaudeMcpOAuthResult) => void
    redact?: (text: string) => string
    /** False once the process can no longer finish the sign-in. */
    isLive?: () => boolean
    timeoutMs?: number
    pollMs?: number
  },
): Promise<ClaudeMcpSignIn> {
  const redact = options.redact ?? ((text: string) => text)
  const failure = (error: unknown) =>
    new Error(redact(error instanceof Error ? error.message : String(error)))
  if (!query.mcpAuthenticate || !query.mcpClearAuth) throw new Error(UNSUPPORTED)
  const server = (await query.mcpServerStatus()).find((status) => status.name === serverId)
  if (!server) throw new Error(`Claude Code has no MCP server named "${serverId}".`)
  if (server.config?.type === 'claudeai-proxy') {
    throw new Error(
      `${serverId} is a claude.ai connector. Connect it on claude.ai; Claude Code chats that start afterwards load it.`,
    )
  }
  try {
    if (server.status === 'connected') await query.mcpClearAuth(serverId)
  } catch (error) {
    throw failure(error)
  }
  let answer
  try {
    answer = await query.mcpAuthenticate(serverId)
  } catch (error) {
    throw failure(error)
  }
  const loginId = crypto.randomUUID()
  let stopped = false
  const finish = (success: boolean, error: string | null) => {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    options.onComplete({ serverId, loginId, success, error })
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  if (!answer?.authUrl) {
    // Claude answers this when it signed in without the user, from a stored token.
    throw new Error(
      answer?.requiresUserAction === false
        ? `Claude Code already holds a sign-in for ${serverId}.`
        : `Claude Code did not start a sign-in for ${serverId}.`,
    )
  }
  const deadline = Date.now() + (options.timeoutMs ?? SIGN_IN_TIMEOUT_MS)
  const poll = async () => {
    timer = undefined
    if (stopped) return
    if (options.isLive && !options.isLive()) {
      finish(false, 'Claude Code stopped before the MCP sign-in finished.')
      return
    }
    let status
    try {
      status = (await query.mcpServerStatus()).find((entry) => entry.name === serverId)
    } catch {
      finish(false, 'Claude Code stopped before the MCP sign-in finished.')
      return
    }
    if (stopped) return
    if (!status) finish(false, `${serverId} is no longer configured in Claude Code.`)
    else if (status.status === 'connected') finish(true, null)
    else if (Date.now() >= deadline) finish(false, 'MCP sign-in timed out.')
    else timer = setTimeout(() => void poll(), options.pollMs ?? SIGN_IN_POLL_MS)
  }
  timer = setTimeout(() => void poll(), options.pollMs ?? SIGN_IN_POLL_MS)
  timer.unref?.()
  return {
    loginId,
    authUrl: answer.authUrl,
    stop: () => {
      stopped = true
      clearTimeout(timer)
    },
  }
}

export type ClaudeMcpControlOptions = {
  /** Act on the account in this config folder. Absent: the default account. */
  accountHome?: string | undefined
  run?: typeof runCli
}

/**
 * `claude mcp logout <name>` clears the stored sign-in (captured: exit 0 with
 * "Signed out of …"; an unknown name exits 1 with "No MCP server named …").
 * It runs in the project, which decides the project and local servers.
 */
export async function signOutClaudeMcpServer(
  projectPath: string,
  serverId: string,
  options: ClaudeMcpControlOptions = {},
): Promise<void> {
  await runClaudeMcp(['logout', serverId], projectPath, options, `sign out of ${serverId}`)
}

/**
 * `claude mcp remove <name>` removes the server from whichever of the user,
 * project (`.mcp.json`) and local settings holds it.
 */
export async function removeClaudeMcpServer(
  projectPath: string,
  serverId: string,
  options: ClaudeMcpControlOptions = {},
): Promise<void> {
  await runClaudeMcp(['remove', serverId], projectPath, options, `remove ${serverId}`)
}

async function runClaudeMcp(
  args: string[],
  projectPath: string,
  options: ClaudeMcpControlOptions,
  action: string,
): Promise<void> {
  const result = await (options.run ?? runCli)('claude', ['mcp', ...args], CLI_TIMEOUT_MS, {
    cwd: projectPath,
    ...(options.accountHome !== undefined
      ? { env: withClaudeAccount(process.env, options.accountHome) }
      : {}),
  })
  if (result.code === 0) return
  const reason = (result.stderr ?? result.stdout).trim().split(/\r?\n/)[0]?.trim()
  throw new Error(reason || `Claude Code could not ${action}.`)
}

export type ClaudeProjectSignInOptions = ClaudeMcpControlOptions & {
  onComplete: (result: ClaudeMcpOAuthResult) => void
  runtime?: ClaudeRuntime | undefined
  createQuery?: ClaudeQueryFactory
  spawn?: ClaudeSpawn
  environment?: NodeJS.ProcessEnv
  timeoutMs?: number
  pollMs?: number
}

/**
 * Signs in to a project's MCP server when no chat of the project runs: starts
 * Claude Code there without a prompt, as discovery does, and keeps it until
 * the sign-in ends, because Claude itself waits for the browser's redirect.
 * Nothing is sent, so nothing is billed.
 */
export async function startClaudeProjectMcpSignIn(
  projectPath: string,
  serverId: string,
  options: ClaudeProjectSignInOptions,
): Promise<{ loginId: string; authUrl: string; cancel: () => Promise<void> }> {
  const abort = new AbortController()
  const children = new Set<ReturnType<ClaudeSpawn>>()
  const createQuery =
    options.createQuery ?? (options.runtime === 'cli' ? createClaudeCliQuery : createClaudeQuery)
  let query: ClaudeQueryRuntime | undefined
  let closing: Promise<void> | undefined
  const close = () =>
    (closing ??= (async () => {
      abort.abort()
      await Promise.all([...children].map((child) => killTree(child).catch(() => undefined)))
      try {
        query?.close()
      } catch {
        // Already closed by the abort.
      }
    })())
  try {
    query = createQuery({
      prompt: waitForAbort(abort.signal),
      options: {
        cwd: projectPath,
        abortController: abort,
        pathToClaudeCodeExecutable: 'claude',
        env: { ...withClaudeAccount(options.environment ?? process.env, options.accountHome) },
        spawnClaudeCodeProcess: claudeSdkSpawner(
          options.spawn ?? spawnCli,
          undefined,
          undefined,
          (child) => children.add(child),
        ),
        // The same settings a chat in this project loads, so the same servers.
        settingSources: ['user', 'project', 'local'],
        persistSession: false,
        permissionMode: 'default',
      },
    })
    const signIn = await startClaudeMcpSignIn(query, serverId, {
      isLive: () => !abort.signal.aborted,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.pollMs !== undefined ? { pollMs: options.pollMs } : {}),
      onComplete: (result) => {
        void close().then(() => options.onComplete(result))
      },
    })
    return {
      loginId: signIn.loginId,
      authUrl: signIn.authUrl,
      cancel: async () => {
        signIn.stop()
        await close()
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}
