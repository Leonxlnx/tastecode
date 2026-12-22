export const DEFAULT_PORT = 4311

/**
 * Reads this server's port and its interface's origin once, and removes every variable that
 * names the ports of this one running app. Agent CLIs and terminals inherit the environment:
 * a second server or a build started from one of them would take this app's ports as its own.
 */
export function takeServerAddress(env: NodeJS.ProcessEnv) {
  const port = Number(env['HARNESS_PORT'] ?? DEFAULT_PORT)
  const rendererOrigin = env['HARNESS_RENDERER_ORIGIN']
  delete env['HARNESS_PORT']
  delete env['HARNESS_RENDERER_ORIGIN']
  // `pnpm dev` gives these two to all of its parts.
  delete env['HARNESS_UI_PORT']
  delete env['VITE_HARNESS_SERVER_URL']
  return { port, rendererOrigin }
}
