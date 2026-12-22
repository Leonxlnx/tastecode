/** What one `pnpm dev` runs: its addresses, its folders and the order its parts start in. */
import net from 'node:net'
import path from 'node:path'

const SERVER_PORT = 4311
/** Not the classic client's old 5183, so a tab still open on that port is no accepted origin. */
const UI_PORT = 5184

function portFrom(env, name) {
  const value = env[name]
  if (!value) return undefined
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`${name} must be a port number, got "${value}".`)
  }
  return port
}

/** A port nothing listens on now. */
export async function freePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

/**
 * The ports are fixed, so a new `pnpm dev` replaces this checkout's previous one. With
 * `isolated` the stack picks free ports and keeps its data, its config and its window in a
 * folder of the checkout: it runs beside another stack and beside the installed app.
 *
 * HARNESS_PORT and HARNESS_UI_PORT choose the ports of a plain stack only. A terminal or an
 * agent inside a running app may have inherited them from it, and there they name the very
 * ports an isolated stack has to stay away from.
 */
export async function devStack({ isolated = false, env = {}, root, pickPort = freePort }) {
  const serverPort = isolated ? await pickPort() : (portFrom(env, 'HARNESS_PORT') ?? SERVER_PORT)
  const uiPort = isolated ? await pickPort() : (portFrom(env, 'HARNESS_UI_PORT') ?? UI_PORT)
  if (serverPort === uiPort) throw new Error('HARNESS_PORT and HARNESS_UI_PORT must differ.')
  const uiUrl = `http://127.0.0.1:${uiPort}`
  const data = path.join(root, 'node_modules', '.cache', 'tastecode', 'isolated-dev')
  return {
    isolated,
    serverPort,
    uiPort,
    uiUrl,
    env: {
      HARNESS_PORT: String(serverPort),
      HARNESS_UI_PORT: String(uiPort),
      HARNESS_RENDERER_ORIGIN: uiUrl,
      VITE_HARNESS_SERVER_URL: `ws://127.0.0.1:${serverPort}`,
      ...(isolated
        ? {
            HARNESS_DATA_DIR: path.join(data, 'data'),
            HARNESS_CONFIG_DIR: path.join(data, 'config'),
            HARNESS_DESKTOP_DATA_DIR: path.join(data, 'desktop'),
          }
        : {}),
    },
  }
}

/**
 * One build before anything runs: three parts that each compile the shared packages at the
 * same moment write the same files, and the first start in a clean clone finds none.
 */
export async function startDevStack(stack, { build, run, waitForPort }) {
  await build()
  run('server', 'apps/server', ['run', 'dev'], {
    ...stack.env,
    // Phone access is a dev-only feature for now; builds started any other way leave it off.
    HARNESS_PHONE_ACCESS: '1',
  })
  run('ui', 'apps/ui', ['run', 'dev'], stack.env)
  await waitForPort(stack.uiPort)
  run('desktop', 'apps/desktop', ['run', 'start'], {
    ...stack.env,
    HARNESS_DEV_SERVER: stack.uiUrl,
  })
}
