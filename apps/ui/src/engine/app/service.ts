/**
 * The agent tools `app_read`, `app_change` and `theme_use` on this window's side: each `app.command` the server
 * sends goes to what the page registered (lib/app-control.ts) and its answer back as `app.result`.
 * When a page starts or stops answering, the window tells the server again what it can do.
 */
import type { Connection } from '../core/types'
import { onAppAnswerer, runAppCommand } from '../lib/app-control'
import { clientCapabilities } from '../lib/browser-capability'

export function createAppService(deps: {
  connection: Connection
  /** The server's id of the chat on screen, when one is. */
  shownThread: () => string | undefined
  sendCapabilities: (capabilities: ReturnType<typeof clientCapabilities>) => Promise<unknown>
}): void {
  const { connection } = deps
  connection.on('app.command', async (command) => {
    const result = await runAppCommand(command, {
      chatShown: deps.shownThread() === command.threadId,
    })
    if (result) await connection.request('app.result', result).catch(() => undefined)
  })
  onAppAnswerer(() => void deps.sendCapabilities(clientCapabilities()).catch(() => undefined))
}
