/**
 * `harness devices host`: takes work from the user's linked computers while the desktop app is
 * closed. Everything it allows was set up in the app before; nothing can be linked, shared or
 * approved from here, and it opens no listener of its own besides the one the app saved.
 */
import { randomBytes } from 'node:crypto'
import process from 'node:process'
import { PRODUCT_NAME } from '@harness/contracts'
import { dataFolder } from '@harness/proc/data-folder'
import { surviveClosedOutput } from '@harness/proc/output'
import { DeviceHostError, readDeviceSetup } from './device-daemon-setup.js'
import { FEEDBACK_CONFIG_ENV, FEEDBACK_KEY_ENV, FEEDBACK_URL_ENV } from './feedback-config.js'
import { hideConsolesOfAgents } from './hidden-consoles.js'
import { PHONE_ACCESS_ENV } from './phone-access.js'
import { takeEdition } from './provider-edition.js'
import { takeAccessToken } from './server-config.js'
import { enterSignedOutStart } from './signed-out-start.js'

const ACCEPT_WORK = '--accept-work'

export const DEVICES_HELP = `Syntax host for a machine without a desktop
  syntax-host start --allow-control [--background] [--invite]
                    [--project <folder>]... [--listen <private IP|auto>]
                    [--port <port>] [--name <name>]
  syntax-host status
  syntax-host invite
  syntax-host revoke <desktop-id>
  syntax-host stop

Requires Git and Node.js 22.18 or later. Start in a Git checkout with a commit.
Outside a checkout the host creates a private empty workspace on first start.
The host saves its projects, private network address and port (default 4319).
With --background it keeps running after you close the terminal. Use --invite
to print a new one-time code or run syntax-host invite in another terminal.
On your desktop, paste the code in Settings > Devices, under Enter a code from another computer.
Only pair trusted computers. They can run programs as the host user.
SYNTAX_HOST_HOME selects the private profile (default ~/.syntax/host).
From a source checkout, use pnpm harness devices in place of syntax-host.

For a machine that already uses the desktop app:
  harness devices host ${ACCEPT_WORK}

Host lets your linked computers run what this one shares with them while ${PRODUCT_NAME} is
closed. It runs until you stop it with Ctrl+C or SIGTERM, and starts no service of its own.
Link the computers and share actions in the app first, under Settings > Devices. Only
actions that may start by themselves can run: nobody is here to allow the others.
Close ${PRODUCT_NAME} before hosting. HARNESS_DATA_DIR selects the data folder.
`

/** Never for this server to follow, nor for the agents and checks it starts to inherit. */
const NOT_INHERITED = [
  'ELECTRON_RUN_AS_NODE',
  'HARNESS_FLEET_WINDOW_TOKEN',
  'HARNESS_HOST',
  'HARNESS_INSTANCE_TOKEN',
  'HARNESS_PORT',
  'HARNESS_RENDERER_ORIGIN',
  // It would open the phone listener too.
  PHONE_ACCESS_ENV,
  FEEDBACK_CONFIG_ENV,
  FEEDBACK_KEY_ENV,
  FEEDBACK_URL_ENV,
]

type DeviceServer = {
  close(): Promise<void>
  /** Whether the saved listener came back, once that is known. */
  devicesReady: Promise<boolean>
}

/**
 * Works on this process's own environment only: the server reads its data folder from there, and
 * must open the one that was checked.
 */
export async function runDeviceDaemon(args: string[]): Promise<void> {
  const [command, ...flags] = args
  if (!command || args.some((argument) => ['help', '--help', '-h'].includes(argument))) {
    process.stdout.write(DEVICES_HELP)
    return
  }
  if (['start', 'status', 'invite', 'revoke', 'stop'].includes(command)) {
    takeAccessToken(process.env)
    for (const name of NOT_INHERITED) delete process.env[name]
    const { runStandalone } = await import('./headless-host.js')
    return runStandalone(command, flags)
  }
  if (command !== 'host') throw new DeviceHostError(`Unknown devices command: ${command}`)
  const unknown = flags.find((flag) => flag !== ACCEPT_WORK)
  if (unknown) throw new DeviceHostError(`Unknown argument: ${unknown}`)
  if (!flags.includes(ACCEPT_WORK))
    throw new DeviceHostError(
      `Hosting lets linked computers run checks and agents here with nobody watching. Add ${ACCEPT_WORK} to allow that.`,
    )

  surviveClosedOutput()
  try {
    await host()
  } catch (error) {
    throw withoutDetails(error)
  }
}

async function host(): Promise<void> {
  takeAccessToken(process.env)
  takeEdition(process.env)
  for (const name of NOT_INHERITED) delete process.env[name]
  const folder = dataFolder(process.env)
  const { needApproval } = readDeviceSetup(folder)
  // The server's log quotes agents and names folders, and a service manager would keep it.
  for (const level of ['debug', 'error', 'info', 'log', 'warn'] as const)
    console[level] = () => undefined
  enterSignedOutStart(folder, process.env, () => undefined)
  hideConsolesOfAgents(folder)

  const { startServer } = await import('./server.js')
  const options = {
    port: 0,
    host: '127.0.0.1',
    rendererOrigin: 'file://',
    deviceWorker: true,
    // Kept nowhere else, so that no client can ever prove itself to the control socket.
    instanceToken: randomBytes(32).toString('base64url'),
  }
  const server: DeviceServer = startServer(options)

  let stopping = false
  const stop = async (exitCode: number, message?: string) => {
    if (stopping) return
    stopping = true
    if (message) process.stderr.write(`[harness] ${message}\n`)
    try {
      await server.close()
    } catch {
      process.stderr.write('[harness] Hosting did not end cleanly.\n')
      process.exit(1)
      return
    }
    process.exit(exitCode)
  }
  // Kept on: tsx and pnpm pass on a Ctrl+C that the terminal already sent here.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.on(signal, () => void stop(0))

  const ready = await Promise.resolve(server.devicesReady).catch(() => false)
  if (stopping) return
  if (!ready) {
    await stop(
      1,
      `This computer could not start hosting. Its saved address, port or device key is not available now; see Settings > Devices in ${PRODUCT_NAME}.`,
    )
    return
  }
  process.stdout.write(`${PRODUCT_NAME} is hosting for your linked devices. Ctrl+C stops it.\n`)
  if (needApproval > 0)
    process.stdout.write(
      `${needApproval} shared ${needApproval === 1 ? 'action needs' : 'actions need'} your OK in the app and cannot run now.\n`,
    )
}

/** The system's own errors name files and folders; their code is enough here. */
function withoutDetails(error: unknown): DeviceHostError {
  if (error instanceof DeviceHostError) return error
  const code =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? ` (${error.code})`
      : ''
  return new DeviceHostError(`Hosting could not start${code}.`)
}
