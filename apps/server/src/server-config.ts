export const DEFAULT_PORT = 4311

/**
 * Reads the token that opens the control socket and removes it from the environment: agent
 * CLIs, MCP servers and terminals inherit that, and one that prints it would hand a chat full
 * access to the server. On Linux a process of the same user can still read what this one was
 * started with in /proc.
 */
export function takeAccessToken(env: NodeJS.ProcessEnv): string | undefined {
  const token = env['HARNESS_ACCESS_TOKEN']
  delete env['HARNESS_ACCESS_TOKEN']
  return token
}
