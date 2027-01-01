import { randomUUID } from 'node:crypto'
import {
  AppCommandSchema,
  type AppCommand,
  type AppResult,
  type AppSettingChange,
  type PingOutcome,
  type PingWhy,
  type ThemeLook,
  PRODUCT_NAME,
} from '@harness/contracts'
import type { WebSocket } from 'ws'

/** What a window answered to a command that went through. */
export type AppAnswer = Extract<AppResult, { ok: true }>

/** The command could not run, for a reason the agent should read: no window, a refusal, time. */
export class AppCommandError extends Error {}

type Pending<Client> = {
  socket: Client
  threadId: string
  resolve: (answer: AppAnswer) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

/**
 * Runs the agent tools `app_read`, `app_change` and `theme_use` in a window: the one that shows
 * the calling chat when there is one, else any window that declared appTools (the look settings
 * are the app's, not a chat's). With no such window the command fails at once. A ping goes to every
 * such window, as each of them tells its person the news of every chat.
 */
type Request =
  | { action: 'read' }
  | { action: 'change'; change: AppSettingChange }
  | { action: 'theme'; theme: string; look?: ThemeLook | undefined; show: boolean }
  | { action: 'ping'; text: string; why: PingWhy }

/** Of several windows' words about one ping, the one that says most about the person. */
const BEST: readonly PingOutcome[] = [
  'watching',
  'shown',
  'window',
  'sent',
  'waiting',
  'listed',
  'muted',
  'blocked',
  'off',
  'failed',
]

export class AppCommandCoordinator<Client extends object = WebSocket> {
  #clients = new Set<Client>()
  #shown = new Map<Client, ReadonlySet<string>>()
  #pending = new Map<string, Pending<Client>>()

  constructor(
    private readonly send: (socket: Client, command: AppCommand) => void,
    private readonly timeoutMs = 15_000,
    /** A theme's file may still have to be read, and the page changes in a fade. */
    private readonly themeTimeoutMs = 60_000,
    /** The system is given seconds to show it, and is asked what it did with it. */
    private readonly pingTimeoutMs = 30_000,
  ) {}

  setCapability(socket: Client, appTools: boolean | undefined, threads: readonly string[] = []) {
    if (!appTools) {
      this.remove(socket)
      return
    }
    this.#clients.add(socket)
    this.#shown.set(socket, new Set(threads))
  }

  remove(socket: Client): void {
    this.#clients.delete(socket)
    this.#shown.delete(socket)
    for (const [commandId, pending] of this.#pending) {
      if (pending.socket !== socket) continue
      clearTimeout(pending.timer)
      this.#pending.delete(commandId)
      pending.reject(new AppCommandError(`The ${PRODUCT_NAME} window closed.`))
    }
  }

  read(threadId: string, signal?: AbortSignal): Promise<AppAnswer> {
    return this.#run(threadId, { action: 'read' }, signal)
  }

  change(threadId: string, change: AppSettingChange, signal?: AbortSignal): Promise<AppAnswer> {
    return this.#run(threadId, { action: 'change', change }, signal)
  }

  /** Uses a theme in the window that shows the calling chat, as a change does. */
  useTheme(
    threadId: string,
    asked: { theme: string; look?: ThemeLook | undefined; show: boolean },
    signal?: AbortSignal,
  ): Promise<AppAnswer> {
    return this.#run(threadId, { action: 'theme', ...asked }, signal)
  }

  /**
   * Tells the person, in whichever window they have. The ones that show the chat are asked first:
   * somebody who looks at it needs no notification from another.
   */
  async ping(threadId: string, ping: { text: string; why: PingWhy }): Promise<PingOutcome> {
    const all = [...this.#clients]
    if (all.length === 0)
      throw new AppCommandError(`Not sent: no ${PRODUCT_NAME} window is open. Say it in the chat.`)
    const ask = async (clients: Client[]) => {
      const answers = await Promise.allSettled(
        clients.map((client) => this.#ask(client, threadId, { action: 'ping', ...ping })),
      )
      return answers.flatMap((one) =>
        one.status === 'fulfilled' && one.value.ping ? [one.value.ping] : [],
      )
    }
    const shows = (client: Client) => this.#shown.get(client)?.has(threadId) === true
    const first = await ask(all.filter(shows))
    if (first.includes('watching')) return 'watching'
    const said = new Set([...first, ...(await ask(all.filter((client) => !shows(client))))])
    const best = BEST.find((one) => said.has(one))
    if (!best)
      throw new AppCommandError(
        `The ${PRODUCT_NAME} window did not answer, so nobody can say whether the user saw it. Say it in the chat.`,
      )
    return best
  }

  #run(
    threadId: string,
    request: Exclude<Request, { action: 'ping' }>,
    signal?: AbortSignal,
  ): Promise<AppAnswer> {
    if (signal?.aborted) return Promise.reject(new AppCommandError('The call was cancelled.'))
    const shown = [...this.#clients].find((client) => this.#shown.get(client)?.has(threadId))
    // A change goes only to the window that shows the calling chat, so the change and its Undo
    // step land in one window; a read may come from any window.
    const socket = request.action === 'read' ? (shown ?? [...this.#clients][0]) : shown
    if (!socket)
      return Promise.reject(
        new AppCommandError(
          request.action !== 'read' && this.#clients.size > 0
            ? `No ${PRODUCT_NAME} window shows this chat now, so its settings are not changed. Ask the person to open the chat.`
            : `No ${PRODUCT_NAME} window is open to read or change its settings.`,
        ),
      )
    return this.#ask(socket, threadId, request, signal)
  }

  #ask(
    socket: Client,
    threadId: string,
    request: Request,
    signal?: AbortSignal,
  ): Promise<AppAnswer> {
    // The contract checks the command again: a change names one of the allowed keys and values.
    const command = AppCommandSchema.parse({ ...request, threadId, commandId: randomUUID() })
    const within =
      request.action === 'theme'
        ? this.themeTimeoutMs
        : request.action === 'ping'
          ? this.pingTimeoutMs
          : this.timeoutMs
    return new Promise<AppAnswer>((resolve, reject) => {
      const end = (error: Error) => {
        const pending = this.#pending.get(command.commandId)
        if (!pending) return
        clearTimeout(pending.timer)
        this.#pending.delete(command.commandId)
        pending.reject(error)
      }
      const onAbort = () => end(new AppCommandError('The call was cancelled.'))
      const timer = setTimeout(
        () =>
          end(
            new AppCommandError(`The window did not answer within ${Math.round(within / 1000)} s.`),
          ),
        within,
      )
      this.#pending.set(command.commandId, {
        socket,
        threadId,
        resolve: (answer) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(answer)
        },
        reject: (error) => {
          signal?.removeEventListener('abort', onAbort)
          reject(error)
        },
        timer,
      })
      signal?.addEventListener('abort', onAbort, { once: true })
      try {
        this.send(socket, command)
      } catch {
        this.remove(socket)
      }
    })
  }

  complete(socket: Client, result: AppResult): void {
    const pending = this.#pending.get(result.commandId)
    if (!pending || pending.socket !== socket) throw new Error('Unknown app command')
    clearTimeout(pending.timer)
    this.#pending.delete(result.commandId)
    if (result.ok) pending.resolve(result)
    else pending.reject(new AppCommandError(result.error))
  }
}
