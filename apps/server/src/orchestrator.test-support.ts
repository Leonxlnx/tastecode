import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll } from 'vitest'
import { CLAUDE_MCP_CAPABILITIES } from '@harness/adapter-claude-code/capabilities'
import { GROK_MCP_CAPABILITIES } from '@harness/adapter-grok/mcp'
import { OPENCODE_MCP_CAPABILITIES } from '@harness/adapter-opencode/inventory'
import { ProviderIdSchema } from '@harness/contracts'
import type {
  Account,
  ApprovalMode,
  Capabilities,
  DomainEvent,
  McpServer,
  McpServerConfig,
  Model,
  ProviderCommand,
  ProviderId,
  ThreadLifecycle,
} from '@harness/contracts'
import {
  type AgentSession,
  type ProviderRuntime,
  type StartOptions,
  type TurnOptions,
} from './adapters.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import type {
  CodexControlAdapter,
  ProviderControlsOptions,
  ProviderServices,
} from './provider-controls.js'
import { Store } from './store.js'

export const CAPABILITIES: Capabilities = {
  steer: true,
  fork: false,
  interrupt: true,
  reasoningItems: false,
  approvals: false,
  images: true,
}

/** A session that answers when told to, so turns can be interleaved by hand. */
export class FakeSession implements AgentSession {
  /** Set before attach to model an agent that negotiated no session reload. */
  static nextResumable: boolean | undefined
  readonly resumable?: boolean
  emit: (event: DomainEvent) => void = () => {}
  disposed = false
  disposeBarrier: Promise<void> | undefined
  interrupted = false
  interruptBarrier: Promise<void> | undefined
  interruptError: Error | undefined
  sent: string[] = []
  sentAttachments: string[][] = []
  sentOptions: Array<TurnOptions | undefined> = []
  steered: string[] = []
  steeredAttachments: string[][] = []
  userInputs: Array<{ requestId: string; answers: Record<string, string[]> }> = []
  approvalModes: ApprovalMode[] = []
  mcpServers: McpServer[] = []
  mcpReloads: Array<{
    threadId: string
    servers: McpServerConfig[]
    credentials: Record<string, string>
  }> = []
  mcpReloadBarrier: Promise<void> | undefined
  mcpReloadError: Error | undefined
  mcpOAuthStarts: Array<{ serverId: string; threadId: string }> = []
  mcpSignOuts: Array<{ serverId: string; threadId: string }> = []
  mcpReconnects: Array<{ serverId: string; threadId: string }> = []
  mcpReconnectError: Error | undefined
  emitMcpOAuth: (result: {
    serverId: string
    loginId: string
    success: boolean
    error: string | null
  }) => void = () => {}
  turnIds: string[] = []
  sendError: Error | undefined
  eventDuringSend: DomainEvent | undefined
  lateSendError: Error | undefined
  emitUsageChanged: () => void = () => {}
  emitMcpChanged: () => void = () => {}
  commands: ProviderCommand[] = []
  commandReads: Array<string | undefined> = []
  emitCommandsChanged: () => void = () => {}
  backgroundWork = false
  emitBackgroundTasksLost: (tasks: readonly string[]) => void = () => {}
  prepareTurn?: NonNullable<AgentSession['prepareTurn']>
  emitBackgroundWorkChanged: () => void = () => {}
  emitDisconnected: () => void = () => {}
  emitProviderSessionId: (providerSessionId: string) => void = () => {}
  afterEventBarrier: Promise<void> | undefined
  steerBarriers: Promise<void>[] = []
  /** Resolves the pending sendTurn, letting a test hold one open. */
  release: (() => void) | undefined

  #listeners: Array<(event: DomainEvent) => void> = []

  constructor(
    readonly id: string,
    readonly capabilities = CAPABILITIES,
  ) {
    if (FakeSession.nextResumable !== undefined) this.resumable = FakeSession.nextResumable
  }

  async sendTurn(
    _threadId: string,
    text: string,
    attachments: string[] = [],
    options?: TurnOptions,
  ): Promise<string> {
    this.sent.push(text)
    this.sentAttachments.push(attachments)
    this.sentOptions.push(options)
    if (this.release) await new Promise<void>((resolve) => (this.release = resolve))
    if (this.sendError) throw this.sendError
    if (this.eventDuringSend) this.emit(this.eventDuringSend)
    if (this.afterEventBarrier) await this.afterEventBarrier
    if (this.lateSendError) throw this.lateSendError
    return this.turnIds.shift() ?? `${this.id}-turn`
  }

  async steer(_threadId: string, text: string, attachments: string[] = []): Promise<void> {
    this.steered.push(text)
    this.steeredAttachments.push(attachments)
    const barrier = this.steerBarriers.shift()
    if (barrier) await barrier
  }

  async interrupt(_threadId: string): Promise<void> {
    this.interrupted = true
    await this.interruptBarrier
    if (this.interruptError) throw this.interruptError
  }
  async listMcpServers(): Promise<McpServer[]> {
    return this.mcpServers
  }
  mcpLoading = false
  isMcpLoading(): boolean {
    return this.mcpLoading
  }
  async reloadMcpServers(
    threadId: string,
    servers: McpServerConfig[],
    credentials: Record<string, string>,
  ): Promise<void> {
    this.mcpReloads.push({ threadId, servers, credentials })
    await this.mcpReloadBarrier
    if (this.mcpReloadError) throw this.mcpReloadError
  }
  async startMcpOAuth(
    serverId: string,
    threadId: string,
  ): Promise<{ loginId: string; authUrl: string }> {
    this.mcpOAuthStarts.push({ serverId, threadId })
    return { loginId: `login-${serverId}`, authUrl: `https://example.com/${serverId}` }
  }
  async signOutMcpServer(serverId: string, threadId: string): Promise<void> {
    this.mcpSignOuts.push({ serverId, threadId })
  }
  async reconnectMcpServer(serverId: string, threadId: string): Promise<void> {
    this.mcpReconnects.push({ serverId, threadId })
    if (this.mcpReconnectError) throw this.mcpReconnectError
  }
  respondToApproval(): void {}
  respondToUserInput(requestId: string, answers: Record<string, string[]>): void {
    this.userInputs.push({ requestId, answers })
  }
  setApproval(approval: ApprovalMode): void {
    this.approvalModes.push(approval)
  }
  dispose(): void | Promise<void> {
    this.disposed = true
    return this.disposeBarrier
  }

  on(_event: 'event' | 'log', listener: (value: never) => void): void {
    this.#listeners.push(listener as (event: DomainEvent) => void)
    this.emit = (event) => {
      for (const l of this.#listeners) l(event)
    }
  }

  onUsageChanged(listener: () => void): void {
    this.emitUsageChanged = listener
  }

  onMcpChanged(listener: () => void): void {
    this.emitMcpChanged = listener
  }

  async listCommands(threadId?: string): Promise<ProviderCommand[]> {
    this.commandReads.push(threadId)
    return this.commands
  }

  onCommandsChanged(listener: () => void): void {
    this.emitCommandsChanged = listener
  }

  hasBackgroundWork(): boolean {
    return this.backgroundWork
  }

  onBackgroundTasksLost(listener: (tasks: readonly string[]) => void): void {
    this.emitBackgroundTasksLost = listener
  }

  onBackgroundWorkChanged(listener: () => void): void {
    this.emitBackgroundWorkChanged = listener
  }

  shownTasks: Array<{ id: string; description: string }> = []
  stoppedTasks: string[] = []
  emitBackgroundTasksChanged: () => void = () => {}
  backgroundTasks(): ReadonlyArray<{ id: string; description: string }> {
    return this.shownTasks
  }
  onBackgroundTasksChanged(listener: () => void): () => void {
    this.emitBackgroundTasksChanged = listener
    return () => {}
  }
  async stopBackgroundTask(taskId: string): Promise<void> {
    this.stoppedTasks.push(taskId)
  }
  /** The agent reports the background shells that still run. */
  showTasks(tasks: Array<{ id: string; description: string }>): void {
    this.shownTasks = tasks
    this.emitBackgroundTasksChanged()
  }

  /** Work a turn started keeps running in the background, or stops. */
  runInBackground(running: boolean): void {
    this.backgroundWork = running
    this.emitBackgroundWorkChanged()
  }

  onDisconnected(listener: () => void): () => void {
    this.emitDisconnected = listener
    return () => {
      if (this.emitDisconnected === listener) this.emitDisconnected = () => {}
    }
  }

  onProviderSessionId(listener: (providerSessionId: string) => void): void {
    this.emitProviderSessionId = listener
  }

  /** The agent refused a run as signed out. */
  emitSignedOut: () => void = () => {}
  onSignedOut(listener: () => void): void {
    this.emitSignedOut = listener
  }

  onMcpOAuth(listener: Parameters<NonNullable<AgentSession['onMcpOAuth']>>[0]): void {
    this.emitMcpOAuth = listener
  }
}

/** A test that needs a provider to sign in or change its settings passes its own service. */
function unavailableInTests(what: string) {
  return async (): Promise<never> => {
    throw new Error(`${what} is not available in orchestrator tests.`)
  }
}

const signedOut = async (): Promise<Account> => ({ signedIn: false })

const noLimits = async () => ({ status: 'unavailable' as const })

const noCommands = async () => ({ commands: [], loading: false })

/**
 * Each provider service that would start an installed CLI or read its sign-in or
 * folders answers with nothing here, so no test depends on the providers installed
 * on the machine that runs it. Services that read nothing (Codex's static commands,
 * MCP validation, the sign-out notices) stay. A test's own services win.
 */
const quietServices = {
  antigravity: { listCommands: noCommands, account: signedOut, usageLimitSource: noLimits },
  api: {},
  // Everything else Codex answers comes from its control process: see QuietCodexControl.
  codex: {
    signOutMcpServer: unavailableInTests('codex mcp logout'),
    removeInheritedMcpServer: unavailableInTests('codex mcp remove'),
  },
  opencode: {
    projectInventory: {
      mcpCapabilities: OPENCODE_MCP_CAPABILITIES,
      skillCapabilities: { inventory: true, configure: false, install: false },
      discover: async () => ({ commands: [], servers: [], skills: [] }),
    },
    account: signedOut,
  },
  pi: {},
  'claude-code': {
    projectInventory: {
      mcpCapabilities: CLAUDE_MCP_CAPABILITIES,
      discover: async () => ({ commands: [], servers: [] }),
    },
    account: signedOut,
    usageLimitSource: noLimits,
    startLogin: unavailableInTests('Claude Code sign-in'),
    signOut: unavailableInTests('Claude Code sign-out'),
    signOutMcpServer: unavailableInTests('claude mcp logout'),
    removeInheritedMcpServer: unavailableInTests('claude mcp remove'),
    startMcpOAuth: unavailableInTests('Claude Code MCP sign-in'),
  },
  cursor: {
    listCommands: noCommands,
    account: signedOut,
    usageLimitSource: noLimits,
    startLogin: unavailableInTests('Cursor sign-in'),
    signOut: unavailableInTests('Cursor sign-out'),
  },
  grok: {
    projectInventory: {
      mcpCapabilities: GROK_MCP_CAPABILITIES,
      skillCapabilities: { inventory: true, configure: false, install: false },
      discover: async () => ({ commands: [], servers: [], skills: [] }),
    },
    account: signedOut,
    usageLimitSource: noLimits,
    signOut: unavailableInTests('Grok sign-out'),
  },
  acp: { account: signedOut, signOut: unavailableInTests('ACP sign-out') },
} satisfies Record<ProviderId, ProviderServices>

/** Codex's control process would start the installed CLI; this one has nothing to report. */
class QuietCodexControl extends EventEmitter implements CodexControlAdapter {
  readonly #models: readonly Model[]
  constructor(models: readonly Model[] = []) {
    super()
    this.#models = models
  }
  async start(): Promise<void> {}
  async dispose(): Promise<void> {}
  onUsageChanged(): void {}
  account = signedOut
  async listModels(): Promise<Model[]> {
    return [...this.#models]
  }
  async listMcpServers(): Promise<McpServer[]> {
    return []
  }
  isMcpLoading(): boolean {
    return false
  }
  async whenMcpServersListed(): Promise<boolean> {
    return true
  }
  async listSkills() {
    return { skills: [], errors: [] }
  }
  rateLimitSource = noLimits
  setSkillEnabled = unavailableInTests('Codex skill settings')
  consumeRateLimitReset = unavailableInTests('Codex limit resets')
  startLogin = unavailableInTests('Codex sign-in')
  cancelLogin = unavailableInTests('Codex sign-in')
  useApiKey = unavailableInTests('Codex sign-in')
  signOut = unavailableInTests('Codex sign-out')
}

// Every orchestrator under test gets its own MCP config folder. Remove them when the file is done:
// one run builds a few hundred, and each was left behind in the temp directory.
export const mcpConfigDirectories: string[] = []

export function temporaryMcpConfig(): McpConfigStore {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-mcp-'))
  mcpConfigDirectories.push(directory)
  return new McpConfigStore(path.join(directory, 'mcp.json'))
}

afterAll(() => {
  for (const directory of mcpConfigDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
  }
})

type QueueNotificationError = { current?: Error | undefined }

type CredentialFailure = { current?: Error }

type LifecycleHook = {
  current?: ((threadId: string, lifecycle: ThreadLifecycle) => void) | undefined
}

export function harness(
  worktreeRoot?: string,
  store = new Store(':memory:'),
  maxIdleThreadRuntimes?: number,
  idleThreadRuntimeMs?: number,
  providerServices?: ProviderControlsOptions['services'],
  defaultSkillsRoot?: string,
  stopSettleMs?: number,
) {
  const sessions: FakeSession[] = []
  const sessionCapabilities: Capabilities[] = []
  const received: Array<{
    threadId: string
    event: DomainEvent
    seq: number
    serializedEvent?: string
  }> = []
  const sideReceived: Array<{ threadId: string; event: DomainEvent }> = []
  const lifecycles: Array<{ threadId: string; lifecycle: ThreadLifecycle }> = []
  const lifecycleScheduleChanges: Array<'later' | number | undefined> = []
  const logs: string[] = []
  const queueChanges: Array<{ threadId: string; itemIds: string[] }> = []
  const queueStates: Array<{ threadId: string; itemIds: string[]; canSteer: boolean }> = []
  /** Whether each queue push said a Stop holds the queue. */
  const queueHelds: Array<{ threadId: string; held: boolean | undefined }> = []
  const usageChanges: ProviderId[] = []
  const mcpChanges: Array<{ provider: ProviderId; projectPath: string }> = []
  const commandChanges: Array<{ provider: ProviderId; projectPath: string }> = []
  const backgroundTaskPushes: string[][] = []
  const queueNotificationError: QueueNotificationError = {}
  const lifecycleHook: LifecycleHook = {}

  /** Where each session was actually told to run. */
  const startedIn: string[] = []
  const startedOptions: StartOptions[] = []
  const startBarriers: Promise<void>[] = []
  const credentialFailure: CredentialFailure = {}
  const resumedIds: string[] = []
  const resumedIn: string[] = []
  const resumedOptions: StartOptions[] = []
  const resumeBarriers: Promise<void>[] = []
  /** What every provider's model list reports. */
  const models: Model[] = []
  const runtimeFor = (provider: ProviderId): ProviderRuntime => ({
    async start(workspacePath, options) {
      startedIn.push(workspacePath)
      startedOptions.push(options)
      const barrier = startBarriers.shift()
      if (barrier) await barrier
      const session = new FakeSession(`s${sessions.length + 1}`, sessionCapabilities.shift())
      sessions.push(session)
      return {
        thread: {
          id: `thread-${sessions.length}`,
          provider,
          ...(provider === 'api' ? { connectionId: 'test-connection' } : {}),
          workspacePath,
          createdAt: Date.now(),
        },
        session,
      }
    },
    async listModels() {
      return models
    },
    ...(provider === 'codex' || provider === 'grok'
      ? {
          async resume(threadId: string, workspacePath: string, options: StartOptions) {
            resumedIds.push(threadId)
            resumedIn.push(workspacePath)
            resumedOptions.push(options)
            const barrier = resumeBarriers.shift()
            if (barrier) await barrier
            const session = new FakeSession(`s${sessions.length + 1}`, sessionCapabilities.shift())
            sessions.push(session)
            return {
              thread: {
                id: threadId,
                provider,
                workspacePath,
                createdAt: Date.now(),
              },
              session,
            }
          },
        }
      : {}),
  })

  const orchestrator = new Orchestrator(store, {
    onEvent: (threadId, event, seq, serializedEvent) =>
      received.push({
        threadId,
        event,
        seq,
        ...(serializedEvent === undefined ? {} : { serializedEvent }),
      }),
    onQueue: (threadId, state) => {
      const itemIds = state.items.map(({ id }) => id)
      queueChanges.push({ threadId, itemIds })
      queueStates.push({ threadId, itemIds, canSteer: state.canSteer })
      queueHelds.push({ threadId, held: state.held })
      if (queueNotificationError.current) throw queueNotificationError.current
    },
    onSideEvent: (threadId, event) => sideReceived.push({ threadId, event }),
    onLifecycle: (threadId, lifecycle) => {
      lifecycles.push({ threadId, lifecycle })
      lifecycleHook.current?.(threadId, lifecycle)
    },
    onLifecycleScheduleChanged: (hint) => lifecycleScheduleChanges.push(hint),
    onLog: (line) => logs.push(line),
    onLogin: () => {},
    onUsageChanged: (provider) => usageChanges.push(provider),
    onMcpChanged: (provider, projectPath) => mcpChanges.push({ provider, projectPath }),
    onCommandsChanged: (provider, projectPath) => commandChanges.push({ provider, projectPath }),
    onBackgroundTasks: (tasks) =>
      backgroundTaskPushes.push(tasks.map((task) => `${task.threadId}/${task.id}`)),
    mcpConfig: temporaryMcpConfig(),
    readCredential: (reference) => {
      if (credentialFailure.current) throw credentialFailure.current
      return `secret:${reference}`
    },
    runtimeFor,
    ...(maxIdleThreadRuntimes === undefined ? {} : { maxIdleThreadRuntimes }),
    ...(idleThreadRuntimeMs === undefined ? {} : { idleThreadRuntimeMs }),
    ...(stopSettleMs === undefined ? {} : { stopSettleMs }),
    providerServices: Object.fromEntries(
      ProviderIdSchema.options.map((provider) => {
        const quiet = Object.hasOwn(quietServices, provider) ? quietServices[provider] : undefined
        if (!quiet) throw new Error(`The test harness has no quiet services for ${provider}.`)
        return [provider, { ...quiet, ...providerServices?.[provider] }]
      }),
    ),
    createCodex: () => new QuietCodexControl(models),
    ...(worktreeRoot ? { worktreeRoot } : {}),
    ...(defaultSkillsRoot ? { defaultSkillsRoot } : {}),
  })

  return {
    store,
    models,
    sessions,
    sessionCapabilities,
    received,
    sideReceived,
    lifecycles,
    lifecycleScheduleChanges,
    logs,
    queueChanges,
    queueStates,
    queueHelds,
    usageChanges,
    mcpChanges,
    commandChanges,
    backgroundTaskPushes,
    queueNotificationError,
    lifecycleHook,
    orchestrator,
    startedIn,
    startedOptions,
    startBarriers,
    credentialFailure,
    resumedIds,
    resumedIn,
    resumedOptions,
    resumeBarriers,
  }
}

export const message = (text: string, turnId = 't1'): DomainEvent => ({
  type: 'item.completed',
  item: {
    id: `i-${text}`,
    turnId,
    type: 'message',
    role: 'assistant',
    status: 'completed',
    text,
    createdAt: 0,
  },
})

export const fileEdit = (path: string, turnId: string): DomainEvent => ({
  type: 'item.completed',
  item: {
    id: `edit-${path}`,
    turnId,
    type: 'file_change',
    status: 'completed',
    path,
    createdAt: 0,
  },
})

export const userMessage = (
  id: string,
  text: string,
  turnId: string,
  status: 'started' | 'completed' = 'completed',
): DomainEvent => ({
  type: status === 'started' ? 'item.started' : 'item.completed',
  item: {
    id,
    turnId,
    type: 'message',
    role: 'user',
    status,
    text,
    createdAt: 0,
  },
})

export const turnStarted = (threadId: string, turnId: string): DomainEvent => ({
  type: 'turn.started',
  turn: { id: turnId, threadId, status: 'running', createdAt: Date.now() },
})

export function text(entries: Array<{ event: DomainEvent }>): Array<string | undefined> {
  return entries
    .filter((entry) => entry.event.type === 'item.completed')
    .map((entry) => (entry.event.type === 'item.completed' ? entry.event.item.text : undefined))
}
