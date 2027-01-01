import './main-first.js'
import path from 'node:path'
import { surviveClosedOutput } from '@harness/proc/output'
import { dataFolder } from '@harness/proc/data-folder'
import { takeFeedbackConfig } from './feedback-config.js'
import { takeEdition } from './provider-edition.js'
import { desktopMessage } from './desktop-message.js'
import { takeAfterCrash } from './go-on-after-crash.js'
import { hideConsolesOfAgents } from './hidden-consoles.js'
import { keepServing } from './keep-serving.js'
import { startPulse } from './pulse.js'
import { DEFAULT_PORT, startServer } from './server.js'
import { takeAccessToken } from './server-config.js'
import { enterSignedOutStart } from './signed-out-start.js'

// The desktop reads this server's output, and can be gone while it still saves.
surviveClosedOutput()
// The desktop's legacy launch runs this server as Electron in Node mode.
// Electron reads the switch only while it starts; left here, every terminal
// and provider CLI would inherit it, and an Electron app started from one of
// them would come up as plain Node.
delete process.env['ELECTRON_RUN_AS_NODE']
// Same reason: the feedback inbox key must live only in this process, never in
// the environment every agent CLI and terminal inherits.
const feedback = takeFeedbackConfig(process.env)
takeEdition(process.env)
// Which window this server belongs to; no agent CLI or terminal needs to know.
const fleetWindowToken = process.env['HARNESS_FLEET_WINDOW_TOKEN']
delete process.env['HARNESS_FLEET_WINDOW_TOKEN']
const instanceToken = process.env['HARNESS_INSTANCE_TOKEN']
delete process.env['HARNESS_INSTANCE_TOKEN']
const accessToken = takeAccessToken(process.env)
const afterCrash = takeAfterCrash(process.env)
// A `separate-sign-ins` folder in the data folder: every agent signs in inside it, before
// anything reads a tool's home (signed-out-start.ts).
enterSignedOutStart(dataFolder(process.env))
hideConsolesOfAgents(path.join(dataFolder(process.env), 'hidden-consoles'))

// Electron utility processes expose their private parent channel separately
// from Node's child_process IPC channel.
const parentPort = (
  process as typeof process & {
    parentPort?: {
      on(event: 'message', listener: (event: { data: unknown }) => void): void
      postMessage(message: unknown): void
    }
  }
).parentPort
// The desktop process that started this server, if one did: the pill and stop key live there.
const toDesktop = parentPort
  ? (message: unknown) => parentPort.postMessage(message)
  : process.send
    ? (message: unknown) => {
        if (process.connected) process.send?.(message)
      }
    : undefined

const port = Number(process.env['HARNESS_PORT'] ?? DEFAULT_PORT)
const server = startServer({
  port,
  host: process.env['HARNESS_HOST'] ?? '127.0.0.1',
  accessToken,
  instanceToken,
  fleetWindowToken,
  feedback,
  afterCrash,
  ...(toDesktop ? { toDesktop } : {}),
})

/** How long a server that ends over its errors may take to save. */
const SAVE_MS = 3_000
// Only from here on: a server that cannot start ends and says why, as before.
server.whenListening(() => {
  const errors = keepServing({
    end: () => {
      setTimeout(() => process.exit(1), SAVE_MS)
      shutdown(1)
    },
    log: (line) => console.error(line),
    tell: toDesktop,
  })
  process.on('uncaughtException', errors.uncaught)
  process.on('unhandledRejection', errors.rejected)
  if (toDesktop) startPulse(server.doing, toDesktop)
})

let shuttingDown = false
function shutdown(code = 0): void {
  if (shuttingDown) return
  shuttingDown = true
  void Promise.resolve()
    .then(() => server.close())
    .then(
      () => process.exit(code),
      (error: unknown) => {
        console.error('[server] shutdown failed', error)
        process.exit(1)
      },
    )
}

function shutdownMessage(value: unknown): void {
  const message = desktopMessage(value)
  if (message?.type === 'shutdown') shutdown()
  // The desktop's stop key or its main window closing, sent by the desktop process itself.
  else if (message?.type === 'stopComputerUse') server.stopComputerUse()
  else if (message?.type === 'computerUseShown') server.computerUseShown(message.seq, message.shown)
  else if (message?.type === 'terminalsEnded') server.terminalsEnded(message.seq)
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => shutdown())
process.on('message', shutdownMessage)
// A legacy desktop child keeps running when the main process dies without
// asking it to stop (crash, kill), and it would hold the port and the data
// lease against the next launch. Losing the parent's IPC channel means no one
// owns this server any more. Without an IPC channel this never fires.
process.on('disconnect', () => shutdown())

parentPort?.on('message', (event) => shutdownMessage(event.data))
