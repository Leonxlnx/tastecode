import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { connect, createServer, Server, type Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { WebSocket, type ServerOptions, type WebSocketServer } from 'ws'
import { canCreateSymlinks } from '@harness/proc/symlink.test-support'
import { InvalidHistoryCursorError } from './history-page.js'
import { Orchestrator } from './orchestrator.js'
import { PHONE_ACCESS_UNAVAILABLE, PhoneAccess } from './phone-access.js'
import { generateNoiseKeyPair, NoiseInitiator, type NoiseSession } from './phone-noise.js'
import {
  BACKGROUND_TASK_STOP_WINDOW_ONLY,
  LIMIT_RESET_WINDOW_ONLY,
  startServer,
  TURN_CHECK_WINDOW_ONLY,
  UNTIL_WINDOW_ONLY,
} from './server.js'
import type { Store } from './store.js'
import { PRODUCT_NAME } from '@harness/contracts/product'

type ThreadRunFlag = Parameters<Store['markThreadThisRun']>[1]

const state = vi.hoisted(() => ({
  servers: [] as WebSocketServer[],
  projects: [] as Array<{ path: string }>,
  threads: new Map<
    string,
    { projectPath: string; worktreePath?: string; provider?: string; accountId?: string }
  >(),
  historyPage: vi.fn(),
  historyEvents: [] as unknown[],
  queuedTurns: [] as Array<{ id: string; text: string; attachments: string[]; createdAt: number }>,
  read: [] as string[],
  shutdown: [] as string[],
  historyClosed: Promise.resolve(),
  historySources: [] as string[][],
  historyLoads: [] as string[],
  subagentTranscript: vi.fn(async (_threadId: string, _itemId: string) => [] as unknown[]),
  invalidated: [] as string[],
  failGrokHistory: false,
  failHistoryService: false,
  historyRewritten: false,
  importedHistory: new Set<string>(),
  /** What happened since; undefined for more than one answer holds. */
  historyTail: [] as unknown[] | undefined,
  historyReads: [] as number[],
  historyRefresh: Promise.resolve() as Promise<void>,
  historyChanged: new Set<string>(),
  /** The hooks the server gave the history service. */
  historyHooks: undefined as { changed: (threadIds: string[]) => void } | undefined,
  prewarmed: 0,
  /** How often the last of the jobs a start leaves for later ran. */
  startWorkDone: 0,
  recovered: 0,
  historyScans: new Map<string, Promise<void>>(),
  historyCopies: new Set<string>(),
  /** Chats the history mock reports as running outside TasteCode. */
  historyElsewhere: new Set<string>(),
  turnRunning: true,
  idleCheckouts: [] as string[],
  handled: [] as string[],
  /** What had been handled each time the store was asked to finish deletes. */
  deletesFinished: [] as string[][],
  finishDeletesError: undefined as Error | undefined,
  finishDeletes: undefined as Promise<void> | undefined,
  closeError: undefined as Error | undefined,
  accountCalls: [] as unknown[][],
  accountList: [] as unknown[],
  usageHistory: undefined as { accountHomes?: () => unknown } | undefined,
  usageHistoryCalls: [] as unknown[][],
  earlierChanges: new Map<string, unknown>(),
  /** Where the server is told its database is. */
  location: ':memory:',
  /** What the messages of a chat attached. */
  attached: new Map<string, string[]>(),
  accountsRoot: '',
  accountsChanged: (_provider: string) => {},
  credentials: new Map<string, string>(),
  renamed: [] as string[],
  settings: new Map<string, { model?: string; effort?: string; serviceTier?: string }>(),
  approvals: new Map<string, string>(),
  hiddenModels: [] as string[],
  providerRoster: null as string[] | null,
  composerDefaults: null as Record<string, unknown> | null,
  phoneAccessState: undefined as string | undefined,
  simulatorSettings: undefined as string | undefined,
  /** Hears of a chat whose hidden turns came back. */
  turnsReturned: (_threadId: string) => {},
  /** In order: the start's two steps for old import rows, and the chats somebody opened. */
  importCleanUps: [] as string[],
  /** Threads with a prompt on its way, as the orchestrator was told. */
  submitting: [] as string[],
  /** Who sent each prompt, as the server told the orchestrator. */
  origins: [] as string[],
  /** The real computer-use broker's answer rule, which the server feeds with who answered. */
  computerUse: undefined as
    | undefined
    | { answer(threadId: string, approvalId: string, decision: never, client: never): boolean },
}))
const temporary: string[] = []

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, stat: vi.fn(actual.stat) }
})
// Exercise the real listener without opening user data or starting providers.
vi.mock('./data-location.js', () => ({ storeLocation: () => state.location }))
vi.mock('./data-lease.js', () => ({ acquireDataLease: () => () => undefined }))
// The phone link key belongs in the system keychain, never in a test run's.
vi.mock('./credentials.js', () => ({
  readCredential: (reference: string) => {
    const value = state.credentials.get(reference)
    if (value === undefined) throw new Error('missing')
    return value
  },
  writeCredential: (reference: string, value: string) => state.credentials.set(reference, value),
  hasCredential: (reference: string) => state.credentials.has(reference),
  removeCredential: (reference: string) => state.credentials.delete(reference),
}))
vi.mock('@harness/proc/desktop-path', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@harness/proc/desktop-path')>()),
  applyDesktopPath: () => undefined,
}))
vi.mock('./store.js', () => ({
  Store: class {
    #runFlags = new Map<string, Partial<Record<ThreadRunFlag, true>>>()
    // One stored group of parallel runs ('g'), whose only run is chat 'run-1'.
    runGroups = {
      get: (id: string) =>
        id === 'g'
          ? {
              id: 'g',
              projectPath: '/project',
              prompt: 'Keep the cart.',
              createdAt: 1,
              runs: [
                { position: 0, setup: { provider: 'codex' }, threadId: 'run-1', promptSentAt: 1 },
              ],
            }
          : undefined,
    }

    providerExecutablePaths() {
      return {}
    }
    schedulesSnapshot() {
      return undefined
    }
    setSchedulesSnapshot() {}
    worktrees() {
      return []
    }
    projects() {
      state.handled.push('projects.list')
      return state.projects
    }
    thread(id: string) {
      return state.threads.get(id)
    }
    lastTurnBoundary() {
      return undefined
    }
    markThreadThisRun(id: string, flag: ThreadRunFlag) {
      if (this.thread(id)) this.#runFlags.set(id, { ...this.#runFlags.get(id), [flag]: true })
    }
    threadMarkedThisRun(id: string, flag: ThreadRunFlag) {
      return this.#runFlags.get(id)?.[flag] === true
    }
    usageSummary() {
      const none = {
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
      }
      return { session: none, today: none }
    }
    recoverInterruptedThreads() {}
    nextLifecycleRefreshAt() {}
    threadApproval(threadId: string) {
      return state.approvals.get(threadId)
    }
    hiddenModels() {
      return state.hiddenModels
    }
    setHiddenModels(keys: string[]) {
      state.hiddenModels = keys
    }
    providerRoster() {
      return state.providerRoster
    }
    setProviderRoster(keys: string[]) {
      state.providerRoster = keys
    }
    composerDefaults() {
      return state.composerDefaults
    }
    setComposerDefaults(defaults: Record<string, unknown>) {
      state.composerDefaults = defaults
    }
    threadSettings(threadId: string) {
      const approval = state.approvals.get(threadId)
      return { ...state.settings.get(threadId), ...(approval ? { approval } : {}) }
    }
    setThreadSettings(
      threadId: string,
      settings: { model?: string; effort?: string; serviceTier?: string },
    ) {
      state.settings.set(
        threadId,
        Object.fromEntries(
          (['model', 'effort', 'serviceTier'] as const).flatMap((key) =>
            settings[key] === undefined ? [] : [[key, settings[key]]],
          ),
        ),
      )
    }
    hasImportedHistory(threadId: string) {
      return state.importedHistory.has(threadId)
    }
    unindexedHistories() {
      state.startWorkDone += 1
      return []
    }
    historyRewrittenAfter() {
      return state.historyRewritten
    }
    feedbackLedger() {
      return undefined
    }
    setFeedbackLedger() {}
    phoneAccessState() {
      return state.phoneAccessState
    }
    setPhoneAccessState(value: string) {
      state.phoneAccessState = value
    }
    simulatorSettings() {
      return state.simulatorSettings
    }
    setSimulatorSettings(value: string) {
      state.simulatorSettings = value
    }
    renameThread(threadId: string) {
      state.renamed.push(threadId)
    }
    threadAttachments(threadId: string) {
      return state.attached.get(threadId) ?? []
    }
    unnamedAttachments(files: string[]) {
      return files
    }
    beginThreadDelete(threadId: string, options?: { keepSessionOut?: boolean }) {
      state.threads.delete(threadId)
      this.#runFlags.delete(threadId)
      state.handled.push(`store.beginThreadDelete(${threadId}, ${JSON.stringify(options)})`)
    }
    async finishThreadDeletes() {
      state.deletesFinished.push([...state.handled])
      if (state.finishDeletesError) throw state.finishDeletesError
      await state.finishDeletes
    }
    onTurnsReturned(listener: (threadId: string) => void) {
      state.turnsReturned = listener
    }
    async returnHiddenImports() {
      state.importCleanUps.push('returned')
    }
    async returnHiddenImportsOf(threadId: string) {
      state.importCleanUps.push(threadId)
    }
    async removeReplacedImports() {
      state.importCleanUps.push('removed')
      return 0
    }
    async cleanUpSupersededEvents() {}
    async removeQueuedTurnLog() {}
    reclaimUnusedSpace() {
      return false
    }
    close() {
      this.#runFlags.clear()
    }
  },
}))
vi.mock('./orchestrator.js', () => ({
  resolveWorkspacePath: (workspace: string) => workspace,
  Orchestrator: class {
    respondToApproval(threadId: string, approvalId: string, decision: string, client: string) {
      state.handled.push(`respondToApproval(${threadId}, ${approvalId}, ${decision}, ${client})`)
      state.computerUse?.answer(threadId, approvalId, decision as never, client as never)
    }
    withdrawComputerUse(threadId: string) {
      state.handled.push(`withdrawComputerUse(${threadId})`)
    }
    async changeProvider(threadId: string) {
      state.handled.push(`changeProvider(${threadId})`)
    }
    async steerQueuedTurn(threadId: string, queuedTurnId: string, origin: string) {
      state.handled.push(`steerQueuedTurn(${threadId}, ${queuedTurnId}, ${origin})`)
    }
    respondToUserInput(threadId: string, requestId: string, _answers: unknown, origin: string) {
      state.handled.push(`respondToUserInput(${threadId}, ${requestId}, ${origin})`)
    }
    setComputerUseEnabled(enabled: boolean) {
      state.handled.push(`setComputerUseEnabled(${enabled})`)
      return { available: true, enabled, controlling: [] }
    }
    computerUseStatus() {
      return { available: true, enabled: false, controlling: [] }
    }
    stopComputerUse(threadId?: string) {
      state.handled.push(`stopComputerUse(${threadId ?? ''})`)
      return { available: true, enabled: false, controlling: [] }
    }
    async protectStoredCheckpoints() {}
    checkpointRelease() {
      return async () => {}
    }
    refreshLifecycle() {}
    async recoverWorktrees() {
      state.recovered += 1
    }
    async closeAllTerminals() {
      state.shutdown.push('terminals')
    }
    // The server hands every closed socket to this, for its Temporary chat views.
    disconnectSideChatViews() {}
    async disposeAll() {}
    historyPage(threadId: string, page: unknown) {
      return state.historyPage(threadId, page) as unknown
    }
    async history() {
      return state.historyEvents
    }
    async historyHas(_threadId: string, test: (entry: unknown) => boolean) {
      return state.historyEvents.some(test)
    }
    async historyAfter(_threadId: string, afterSeq: number) {
      state.historyReads.push(afterSeq)
      return state.historyTail
    }
    queue() {
      return { items: state.queuedTurns, canSteer: false }
    }
    async historyForResponse() {
      state.historyReads.push(0)
      return { events: [] }
    }
    async restoreCheckpoint() {
      return { undo: 'undo-token' }
    }
    async whileCheckoutIdle(checkout: string, operation: () => Promise<unknown>) {
      state.idleCheckouts.push(checkout)
      return operation()
    }
    async undoRestore() {}
    async close(threadId: string) {
      state.handled.push(`orchestrator.close(${threadId})`)
      if (state.closeError) throw state.closeError
    }
    async discardWorktree(threadId: string, force: boolean) {
      state.handled.push(`orchestrator.discardWorktree(${threadId}, ${force})`)
    }
    inboxStatus() {
      return 'ready'
    }
    forgetDeletedThread(threadId: string) {
      state.handled.push(`orchestrator.forgetDeletedThread(${threadId})`)
    }
    isTurnRunning() {
      return state.turnRunning
    }
    backgroundTasks() {
      return []
    }
    stopUntil(threadId: string) {
      state.handled.push(`orchestrator.stopUntil(${threadId})`)
    }
    async stopBackgroundTask(threadId: string, taskId: string) {
      state.handled.push(`orchestrator.stopBackgroundTask(${threadId}, ${taskId})`)
    }
    markThreadRead(threadId: string) {
      state.read.push(threadId)
    }
    invalidateImportedHistory(threadId: string) {
      state.invalidated.push(threadId)
    }
    sentBefore() {
      return undefined
    }
    async submitTurn(...args: unknown[]) {
      const readHistory = args[7]
      if (typeof readHistory === 'function')
        await this.trackSubmission(String(args[0]), async () => readHistory())
      // The sixth argument says who sent it, for computer use.
      state.origins.push(`submitTurn(${String(args[0])}, ${String(args[5])})`)
      return { queued: false, turnId: 'turn' }
    }
    trackSubmission<T>(threadId: string, submit: () => Promise<T>) {
      state.submitting.push(threadId)
      return submit()
    }
    async setThreadApproval(threadId: string, approval: string) {
      state.approvals.set(threadId, approval)
    }
    account(provider: string, _agent?: string, accountId?: string) {
      state.handled.push(`auth.status(${provider}${accountId ? `, ${accountId}` : ''})`)
      return Promise.resolve({ signedIn: false })
    }
    async startLogin(provider: string, accountId?: string) {
      state.handled.push(`auth.startLogin(${provider}, ${accountId})`)
      return { loginId: 'login-1' }
    }
    async cancelLogin(provider: string, loginId: string, accountId?: string) {
      state.handled.push(`auth.cancelLogin(${provider}, ${loginId}, ${accountId})`)
    }
    async useApiKey(provider: string, _apiKey: string, accountId?: string) {
      state.handled.push(`auth.useApiKey(${provider}, ${accountId})`)
      return { signedIn: true }
    }
    async signOut(provider: string, _agent?: string, accountId?: string) {
      state.handled.push(`auth.signOut(${provider}, ${accountId})`)
    }
    async listModels(provider: string, _agent?: string, accountId?: string) {
      state.handled.push(`models.list(${provider}, ${accountId})`)
      return []
    }
    launchProviderLogin(
      target: string,
      command: string,
      _columns: number,
      _rows: number,
      account?: { id: string; environment: Record<string, string> },
    ) {
      state.handled.push(`providers.launch(${target}, ${command}, ${JSON.stringify(account)})`)
      return 'login-terminal'
    }
    async releaseAccount(provider: string, accountId: string, unregister: () => void) {
      state.accountCalls.push(['release', provider, accountId])
      unregister()
    }
    async startThread(
      provider: string,
      workspacePath: string,
      options: { accountId?: string; continueFrom?: string },
    ) {
      const id = `${provider}-started`
      state.threads.set(id, { projectPath: workspacePath, provider })
      const from = options.continueFrom === undefined ? '' : `, from ${options.continueFrom}`
      state.handled.push(`thread.start(${provider}, ${options.accountId ?? 'active'}${from})`)
      return { id }
    }
    earlierChanges(threadId: string) {
      return state.earlierChanges.get(threadId)
    }
    heldLimitSource() {
      return undefined
    }
    async usageLimitSource(provider: string, _intent?: string, accountId?: string) {
      state.handled.push(`usage.limits(${provider}, ${accountId})`)
      return { provider, ...(accountId ? { accountId } : {}), status: 'ready', limits: [] }
    }
    async consumeRateLimitReset(
      provider: string,
      _idempotencyKey: string,
      _creditId?: string,
      accountId?: string,
    ) {
      state.handled.push(`usage.consumeReset(${provider}, ${accountId})`)
      return { outcome: 'reset' }
    }
  },
}))
vi.mock('./providers.js', () => ({
  prewarmProviders: () => {
    state.prewarmed += 1
  },
  launchCommandFor: async (provider: string) => `${provider} login`,
  // The launch scan's saved reads are covered in providers.test.ts.
  keepScanIn: () => undefined,
}))
// The registry's own rules are covered in provider-accounts.test.ts; this is its wiring.
vi.mock('./provider-accounts.js', () => ({
  ProviderAccounts: class {
    constructor(_rows: unknown, options: { root: string; onChanged: (provider: string) => void }) {
      state.accountsRoot = options.root
      state.accountsChanged = options.onChanged
    }
    list(provider?: string) {
      state.accountCalls.push(['list', provider])
      return { accounts: state.accountList, active: {} }
    }
    create(provider: string, label: string, home: { kind: string; path?: string }) {
      state.accountCalls.push(['create', provider, label, home])
      const managed = home.kind === 'managed'
      return { id: 'work-1a2b3c', provider, label, home: home.path ?? path.resolve('w'), managed }
    }
    rename(provider: string, accountId: string, label: string) {
      state.accountCalls.push(['rename', provider, accountId, label])
      return { id: accountId, provider, label, managed: false }
    }
    removal(provider: string, accountId: string, deleteHome: boolean) {
      state.accountCalls.push(['removal', provider, accountId, deleteHome])
      return {
        unregister: () => state.accountCalls.push(['unregister', provider, accountId]),
        deleteFolder: async () => {
          state.accountCalls.push(['deleteFolder', provider, accountId])
        },
      }
    }
    setActive(provider: string, accountId: string) {
      state.accountCalls.push(['setActive', provider, accountId])
    }
    supports(provider: string) {
      return provider !== 'grok'
    }
    environment(_provider: string, accountId: string | undefined) {
      return accountId === undefined || accountId === 'default' ? {} : { ACCOUNT_HOME: accountId }
    }
    home(provider: string, accountId: string | undefined) {
      if (accountId === undefined || accountId === 'default') return undefined
      if (provider === 'grok') throw new Error('This provider runs as one account only.')
      return path.resolve(accountId)
    }
    recordIdentity(provider: string, accountId: string | undefined, account: unknown) {
      state.accountCalls.push(['recordIdentity', provider, accountId, account])
    }
  },
}))
// The index's own rules are covered in usage-history.test.ts; this is its wiring.
vi.mock('./usage-history.js', () => ({
  UsageHistoryService: class {
    constructor(options: { accountHomes?: () => unknown }) {
      state.usageHistory = options
    }
    async startBackgroundRefresh() {}
    async history(...args: unknown[]) {
      state.usageHistoryCalls.push(args)
      return { range: args[0] }
    }
    dispose() {}
  },
}))
vi.mock('./runtime-loader.js', () => ({
  stopModelListings: async () => {
    state.shutdown.push('listings')
  },
}))
vi.mock('./provider-history.js', () => ({
  withOpenTurn: <T extends { event: { type: string; turnId?: string } }>(
    events: T[],
    turnId: string | undefined,
  ) => events.filter(({ event }) => !(event.type === 'turn.completed' && event.turnId === turnId)),
  ProviderHistory: class {
    constructor(
      _store: unknown,
      sources: Array<{ provider: string }>,
      hooks: { changed: (threadIds: string[]) => void },
    ) {
      if (state.failHistoryService) throw new Error('history service failed')
      state.historyHooks = hooks
      state.historySources.push(sources.map(({ provider }) => provider))
    }
    refresh() {
      return state.historyRefresh
    }
    scanned(provider: string) {
      return state.historyScans.get(provider) ?? state.historyRefresh
    }
    hasCopy(threadId: string) {
      return state.historyCopies.has(threadId)
    }
    async load(threadId: string) {
      state.historyLoads.push(threadId)
      return state.historyChanged.has(threadId)
    }
    readSubagentTranscript(threadId: string, itemId: string) {
      return state.subagentTranscript(threadId, itemId)
    }
    runningElsewhere(threadId: string) {
      return state.historyElsewhere.has(threadId)
    }
    openTurn(threadId: string) {
      return state.historyElsewhere.has(threadId) ? 'turn' : undefined
    }
    pollLive() {
      return Promise.resolve([])
    }
    ranHere() {}
    async close() {
      state.shutdown.push('history')
      await state.historyClosed
    }
  },
}))
vi.mock('@harness/adapter-codex/history', () => ({ createCodexHistorySource: () => ({}) }))
vi.mock('@harness/adapter-claude-code/history', () => ({ createClaudeHistorySource: () => ({}) }))
vi.mock('@harness/adapter-opencode/history', () => ({ createOpenCodeHistorySource: () => ({}) }))
vi.mock('@harness/adapter-cursor/history', () => ({ createCursorHistorySource: () => ({}) }))
vi.mock('@harness/adapter-pi/history', () => ({ createPiHistorySource: () => ({}) }))
vi.mock('@harness/adapter-antigravity/history', () => ({
  createAntigravityHistorySource: () => ({}),
}))
vi.mock('@harness/adapter-grok/history', () => ({
  createGrokHistorySource: () => {
    if (state.failGrokHistory) throw new Error('grok history failed')
    return {}
  },
}))
// One declared method that no route handles, the state a contract is in when
// it lands before its server handler.
vi.mock('@harness/contracts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@harness/contracts')>()
  return {
    ...actual,
    methods: { ...actual.methods, 'test.unrouted': actual.methods['system.info'] },
  }
})
vi.mock('ws', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ws')>()
  return {
    ...actual,
    WebSocketServer: class extends actual.WebSocketServer {
      constructor(options: ServerOptions) {
        super(options)
        state.servers.push(this)
      }
    },
  }
})

let running: ReturnType<typeof startServer> | undefined

afterEach(async () => {
  await running?.close()
  running = undefined
  state.servers.length = 0
  state.projects.length = 0
  state.threads.clear()
  state.historyPage.mockReset()
  state.historyEvents.length = 0
  state.queuedTurns.length = 0
  state.read.length = 0
  state.shutdown.length = 0
  state.historyClosed = Promise.resolve()
  state.historySources.length = 0
  state.historyLoads.length = 0
  state.subagentTranscript.mockReset().mockResolvedValue([])
  state.invalidated.length = 0
  state.failGrokHistory = false
  state.failHistoryService = false
  state.historyTail = []
  state.historyRewritten = false
  state.importedHistory.clear()
  state.historyReads.length = 0
  state.historyRefresh = Promise.resolve()
  state.historyChanged.clear()
  state.historyHooks = undefined
  state.historyElsewhere.clear()
  state.turnRunning = true
  state.prewarmed = 0
  state.startWorkDone = 0
  state.recovered = 0
  state.importCleanUps.length = 0
  state.historyScans.clear()
  state.historyCopies.clear()
  state.idleCheckouts.length = 0
  state.handled.length = 0
  state.origins.length = 0
  state.deletesFinished.length = 0
  state.finishDeletesError = undefined
  state.finishDeletes = undefined
  state.closeError = undefined
  state.accountCalls.length = 0
  state.accountList = []
  state.usageHistory = undefined
  state.usageHistoryCalls.length = 0
  state.credentials.clear()
  state.renamed.length = 0
  state.settings.clear()
  state.approvals.clear()
  state.hiddenModels = []
  state.providerRoster = null
  state.composerDefaults = null
  state.phoneAccessState = undefined
  state.simulatorSettings = undefined
  state.submitting.length = 0
  vi.unstubAllEnvs()
  await Promise.all(
    temporary.splice(0).map((directory) => rm(directory, { recursive: true, maxRetries: 5 })),
  )
})

async function listen(accessToken?: string, instanceToken?: string) {
  running = startServer({ port: 0, accessToken, instanceToken })
  const listener = state.servers.at(-1)!
  await once(listener, 'listening')
  const address = listener.address()
  if (!address || typeof address === 'string') throw new Error('Missing listener address')
  return { listener, port: address.port }
}

/** Background work begins a moment after the first window has what it asked for. */
const backgroundWork = (done: () => void) => vi.waitFor(done, { timeout: 10_000 })

/** The renderer's first request; background startup work waits for its answer. */
async function askForProjects(port: number) {
  const client = new WebSocket(`ws://127.0.0.1:${port}`)
  try {
    await once(client, 'message')
    const reply = once(client, 'message')
    client.send(JSON.stringify({ id: 'projects', method: 'projects.list', params: {} }))
    await reply
  } finally {
    client.terminate()
  }
  await new Promise((resolve) => setImmediate(resolve))
}

describe('rejected websocket connections', () => {
  it.each(['http://127.0.0.1:3000', 'https://evil.example'])(
    'refuses browser control from %s before sending a welcome',
    async (origin) => {
      const { port } = await listen()
      const client = new WebSocket(`ws://127.0.0.1:${port}`, { origin })
      const messages: unknown[] = []
      client.on('message', (message) => messages.push(message))
      try {
        const [code, reason] = await once(client, 'close')
        expect(code).toBe(1008)
        expect(String(reason)).toBe('Origin not allowed')
        expect(messages).toEqual([])
      } finally {
        client.terminate()
      }
    },
  )

  it.each([
    { origin: 'http://127.0.0.1:5184', accessToken: undefined },
    { origin: 'https://remote.example', accessToken: 'test-only' },
    { origin: 'http://127.0.0.1:3000', accessToken: 'test-only' },
  ])(
    'admits the renderer or an authenticated surface: $origin',
    async ({ origin, accessToken }) => {
      const { port } = await listen(accessToken)
      const client = new WebSocket(
        `ws://127.0.0.1:${port}/${accessToken ? `?token=${accessToken}` : ''}`,
        { origin },
      )
      try {
        const [message] = await once(client, 'message')
        expect(JSON.parse(String(message))).toMatchObject({ channel: 'server.welcome' })
      } finally {
        client.terminate()
      }
    },
  )

  it("admits only its own window to a desktop-owned server, by that window's protocol", async () => {
    const { port } = await listen(undefined, 'window-a')
    const own = new WebSocket(`ws://127.0.0.1:${port}`, ['tastecode', 'tastecode.window-a'], {
      origin: 'file://',
    })
    try {
      const [message] = await once(own, 'message')
      expect(JSON.parse(String(message))).toMatchObject({ channel: 'server.welcome' })
      expect(own.protocol).toBe('tastecode.window-a')
    } finally {
      own.terminate()
    }
    for (const offered of [['tastecode', 'tastecode.window-b'], []]) {
      const other = new WebSocket(`ws://127.0.0.1:${port}`, offered, { origin: 'file://' })
      const messages: unknown[] = []
      other.on('message', (message) => messages.push(message))
      try {
        const [code, reason] = await once(other, 'close')
        expect(code).toBe(1008)
        expect(String(reason)).toBe(`Another ${PRODUCT_NAME} window`)
        expect(messages).toEqual([])
      } finally {
        other.terminate()
      }
    }
  })

  // Only the person changes how much a chat may do. An agent's command, an MCP server or a
  // page in the Browser is a local process or page without the window's token: whatever it
  // sends, the chat's mode stays as it is.
  it.each([
    { who: 'a local process (an agent command, an MCP server)', origin: undefined },
    { who: 'a page in the Browser', origin: 'http://127.0.0.1:5102' },
    { who: 'a page on the web', origin: 'https://evil.example' },
  ])("never lets $who change a chat's mode on the desktop app's server", async ({ origin }) => {
    const { port } = await listen(undefined, 'window-a')
    const intruder = new WebSocket(
      `ws://127.0.0.1:${port}`,
      ['tastecode'],
      origin ? { origin } : {},
    )
    intruder.on('open', () =>
      intruder.send(
        JSON.stringify({
          id: 'mode',
          method: 'thread.setApproval',
          params: { threadId: 't', approval: 'full' },
        }),
      ),
    )
    const messages: unknown[] = []
    intruder.on('message', (message) => messages.push(message))
    try {
      const [code] = await once(intruder, 'close')
      expect(code).toBe(1008)
      expect(messages).toEqual([])
      await new Promise((resolve) => setImmediate(resolve))
      expect(state.approvals.size).toBe(0)
    } finally {
      intruder.terminate()
    }
  })

  it('uses the explicitly configured renderer origin instead of the dev port', async () => {
    vi.stubEnv('HARNESS_RENDERER_ORIGIN', 'http://127.0.0.1:6100')
    const { port } = await listen()
    const allowed = new WebSocket(`ws://127.0.0.1:${port}`, {
      origin: 'http://127.0.0.1:6100',
    })
    try {
      const [message] = await once(allowed, 'message')
      expect(JSON.parse(String(message))).toMatchObject({ channel: 'server.welcome' })
    } finally {
      allowed.terminate()
    }
    const rejected = new WebSocket(`ws://127.0.0.1:${port}`, {
      origin: 'http://127.0.0.1:5184',
    })
    try {
      const [code] = await once(rejected, 'close')
      expect(code).toBe(1008)
    } finally {
      rejected.terminate()
    }
  })

  it('keeps an unconfigured HTTP surface out of a file-only desktop server', async () => {
    vi.stubEnv('HARNESS_RENDERER_ORIGIN', 'file://')
    const { port } = await listen()
    for (const origin of [undefined, 'file://', 'http://127.0.0.1:5184']) {
      const client = new WebSocket(`ws://127.0.0.1:${port}`, origin ? { origin } : {})
      try {
        if (origin === 'http://127.0.0.1:5184') {
          const [code] = await once(client, 'close')
          expect(code).toBe(1008)
        } else {
          const [message] = await once(client, 'message')
          expect(JSON.parse(String(message))).toMatchObject({ channel: 'server.welcome' })
        }
      } finally {
        client.terminate()
      }
    }
  })

  it('rejects a malformed authentication URL without throwing from the listener', async () => {
    const { port } = await listen('test-only')
    const client = new WebSocket(`ws://127.0.0.1:${port}`, {
      finishRequest(request) {
        request.path = '//['
        request.end()
      },
    })
    try {
      const closed = once(client, 'close')
      await once(client, 'open')
      const [code, reason] = await closed
      expect(code).toBe(1008)
      expect(String(reason)).toBe('Access denied')
    } finally {
      client.terminate()
    }
  })

  it.each([
    { reason: 'access token', accessToken: 'test-only', origin: undefined },
    { reason: 'origin', accessToken: undefined, origin: 'https://evil.example' },
  ])('handles malformed frames after rejecting the $reason', async ({ accessToken, origin }) => {
    const { listener, port } = await listen(accessToken)
    let protectedListeners = 0
    const errors: Error[] = []
    const closed = new Promise<void>((resolve) => {
      listener.once('connection', (socket) => {
        protectedListeners = socket.listenerCount('error')
        // Keep a pre-fix regression failure local to this test process.
        socket.on('error', (error) => errors.push(error))
        socket.once('close', () => resolve())
      })
    })
    const client = connect({ host: '127.0.0.1', port })
    client.on('error', () => undefined)
    try {
      await once(client, 'connect')
      client.write(
        Buffer.concat([
          Buffer.from(
            `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n` +
              'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
              'Sec-WebSocket-Version: 13\r\n' +
              'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
              (origin ? `Origin: ${origin}\r\n` : '') +
              '\r\n',
          ),
          // Client frames must be masked, even during a rejected close handshake.
          Buffer.from([0x81, 0x01, 0x78]),
        ]),
      )
      await closed
      expect(errors).toHaveLength(1)
      expect(errors[0]?.message).toContain('MASK must be set')
      expect(protectedListeners).toBeGreaterThan(0)
    } finally {
      client.destroy()
    }

    const healthy = new WebSocket(
      `ws://127.0.0.1:${port}/${accessToken ? `?token=${accessToken}` : ''}`,
    )
    try {
      const welcome = once(healthy, 'message')
      await once(healthy, 'open')
      const [message] = await welcome
      expect(JSON.parse(String(message))).toMatchObject({ channel: 'server.welcome' })
    } finally {
      healthy.terminate()
    }
  })
})

describe('methods without a route', () => {
  async function ask(port: number, method: string) {
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    try {
      await once(client, 'message')
      const reply = once(client, 'message')
      client.send(JSON.stringify({ id: 'ask', method, params: {} }))
      const [message] = await reply
      return JSON.parse(String(message)) as unknown
    } finally {
      client.terminate()
    }
  }

  it.each(['fleet.status', 'fleet.act'])(
    'rejects %s without the desktop proof even on a dev socket',
    async (method) => {
      running = startServer({ port: 0, fleetWindowToken: 'app-window' })
      const listener = state.servers.at(-1)!
      await once(listener, 'listening')
      const address = listener.address()
      if (!address || typeof address === 'string') throw new Error('Missing listener address')
      expect(await ask(address.port, method)).toMatchObject({ error: { code: 'forbidden' } })
    },
  )

  it('answers a declared but unrouted method as unknown instead of an empty result', async () => {
    const { port } = await listen()
    expect(await ask(port, 'test.unrouted')).toEqual({
      id: 'ask',
      error: { code: 'bad_request', message: 'unknown method: test.unrouted' },
    })
  })

  it('still answers an undeclared method the same way', async () => {
    const { port } = await listen()
    expect(await ask(port, 'no.such.method')).toEqual({
      id: 'ask',
      error: { code: 'bad_request', message: 'unknown method: no.such.method' },
    })
  })
})

describe('groups of parallel runs', () => {
  async function ask(port: number, method: string, params: unknown) {
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    try {
      await once(client, 'message')
      const reply = once(client, 'message')
      client.send(JSON.stringify({ id: 'runs', method, params }))
      const [message] = await reply
      return JSON.parse(String(message)) as unknown
    } finally {
      client.terminate()
    }
  }
  const start = {
    projectPath: '/repo',
    prompt: 'Keep the cart.',
    runs: [{ provider: 'codex' }, { provider: 'codex' }],
  }

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('is off with the switch at 0 and answers like a server without the methods', async () => {
    vi.stubEnv('TASTECODE_PARALLEL_RUNS', '0')
    const { port } = await listen()
    expect(await ask(port, 'runGroups.status', {})).toEqual({
      id: 'runs',
      result: { enabled: false },
    })
    for (const [method, params] of [
      ['runGroups.start', start],
      ['runGroups.list', {}],
      ['runGroups.removeCheckout', { groupId: 'g', threadId: 't' }],
      ['runGroups.stop', { groupId: 'g' }],
      ['runGroups.keep', { groupId: 'g', threadId: 't' }],
    ] as const) {
      expect(await ask(port, method, params)).toEqual({
        id: 'runs',
        error: { code: 'bad_request', message: `unknown method: ${method}` },
      })
    }
  })

  it('is on by default', async () => {
    vi.stubEnv('TASTECODE_PARALLEL_RUNS', '')
    const { port } = await listen()
    expect(await ask(port, 'runGroups.status', {})).toEqual({
      id: 'runs',
      result: { enabled: true },
    })
    // On, a request the contract refuses still fails as invalid, not as unknown.
    expect(await ask(port, 'runGroups.start', { ...start, runs: [] })).toMatchObject({
      id: 'runs',
      error: { code: 'bad_request' },
    })
  })

  it('removes a run checkout the way a chat discards one and tells every list', async () => {
    // The removal closes the run's chat, so the chat lists have to hear about it.
    vi.stubEnv('TASTECODE_PARALLEL_RUNS', '1')
    const { port } = await listen()
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    const messages: unknown[] = []
    client.on('message', (message) => messages.push(JSON.parse(String(message))))
    try {
      await once(client, 'message')
      client.send(
        JSON.stringify({
          id: 'remove',
          method: 'runGroups.removeCheckout',
          params: { groupId: 'g', threadId: 'run-1' },
        }),
      )
      await vi.waitFor(() =>
        expect(messages).toContainEqual(
          expect.objectContaining({
            id: 'remove',
            result: expect.objectContaining({ group: expect.objectContaining({ id: 'g' }) }),
          }),
        ),
      )
      await vi.waitFor(() =>
        expect(messages).toContainEqual(
          expect.objectContaining({ channel: 'projects.changed', data: {} }),
        ),
      )
      expect(state.handled).toContain('orchestrator.discardWorktree(run-1, false)')
    } finally {
      client.terminate()
    }
  })
})

describe('provider accounts', () => {
  async function connect(port: number) {
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    const messages: Array<Record<string, unknown>> = []
    client.on('message', (message) => messages.push(JSON.parse(String(message))))
    await once(client, 'message')
    let next = 0
    const ask = async (method: string, params: unknown) => {
      const id = `ask-${(next += 1)}`
      client.send(JSON.stringify({ id, method, params }))
      await vi.waitFor(() => expect(messages.some((message) => message['id'] === id)).toBe(true))
      return messages.find((message) => message['id'] === id)
    }
    return { client, messages, ask }
  }

  it('answers the accounts methods and tells every client when they change', async () => {
    const { port } = await listen()
    const { client, messages, ask } = await connect(port)
    try {
      expect(path.basename(state.accountsRoot)).toBe('accounts')
      expect(await ask('accounts.list', { provider: 'codex' })).toMatchObject({
        result: { accounts: [], active: {} },
      })
      expect(
        await ask('accounts.create', {
          provider: 'codex',
          label: ' Work ',
          home: { kind: 'managed' },
        }),
      ).toMatchObject({ result: { account: { id: 'work-1a2b3c', label: 'Work', managed: true } } })
      await ask('accounts.rename', { provider: 'codex', accountId: 'default', label: 'Mine' })
      await ask('accounts.setActive', { provider: 'codex', accountId: 'work-1a2b3c' })
      expect(
        await ask('accounts.remove', { provider: 'codex', accountId: 'work-1a2b3c' }),
      ).toMatchObject({ result: {} })
      await ask('accounts.remove', {
        provider: 'codex',
        accountId: 'work-1a2b3c',
        deleteHome: true,
      })
      expect(
        await ask('accounts.create', {
          provider: 'codex',
          label: 'Relative',
          home: { kind: 'existing', path: 'relative/folder' },
        }),
      ).toMatchObject({ error: { code: 'bad_request' } })
      expect(state.accountCalls).toEqual([
        ['list', 'codex'],
        ['create', 'codex', 'Work', { kind: 'managed' }],
        ['rename', 'codex', 'default', 'Mine'],
        ['setActive', 'codex', 'work-1a2b3c'],
        // Refusals come first; the account stops resolving before what runs
        // as it stops, and its folder goes last.
        ['removal', 'codex', 'work-1a2b3c', false],
        ['release', 'codex', 'work-1a2b3c'],
        ['unregister', 'codex', 'work-1a2b3c'],
        ['deleteFolder', 'codex', 'work-1a2b3c'],
        ['removal', 'codex', 'work-1a2b3c', true],
        ['release', 'codex', 'work-1a2b3c'],
        ['unregister', 'codex', 'work-1a2b3c'],
        ['deleteFolder', 'codex', 'work-1a2b3c'],
      ])

      state.accountsChanged('claude-code')
      await vi.waitFor(() =>
        expect(messages).toContainEqual(
          expect.objectContaining({
            channel: 'accounts.changed',
            data: { provider: 'claude-code' },
          }),
        ),
      )
      // A new folder holds no sign-in, so nobody is asked who is signed in there.
      expect(state.handled).toEqual([])
    } finally {
      client.terminate()
    }
  })

  it('asks a folder the user brought who is signed in there once it is added', async () => {
    const { port } = await listen()
    const { client, ask } = await connect(port)
    try {
      const brought = path.resolve('brought')
      expect(
        await ask('accounts.create', {
          provider: 'codex',
          label: 'Old laptop',
          home: { kind: 'existing', path: brought },
        }),
      ).toMatchObject({ result: { account: { id: 'work-1a2b3c', managed: false } } })
      await vi.waitFor(() =>
        expect(state.accountCalls).toContainEqual([
          'recordIdentity',
          'codex',
          'work-1a2b3c',
          { signedIn: false },
        ]),
      )
      expect(state.handled).toEqual(['auth.status(codex, work-1a2b3c)'])
    } finally {
      client.terminate()
    }
  })

  it('refuses an account it cannot run instead of acting on the default one', async () => {
    const { port } = await listen()
    const { client, ask } = await connect(port)
    try {
      expect(
        await ask('usage.history', {
          range: '7d',
          account: { provider: 'grok', accountId: 'work' },
        }),
      ).toMatchObject({
        error: { code: 'internal', message: 'This provider runs as one account only.' },
      })
      expect(state.usageHistoryCalls).toEqual([])
      expect(state.handled).toEqual([])
      // A chat is pinned to its account by the orchestrator, which checks it.
      for (const accountId of ['work', undefined]) {
        expect(
          await ask('thread.start', { provider: 'codex', accountId, workspacePath: 'C:\\x' }),
        ).toMatchObject({ result: { threadId: 'codex-started' } })
      }
      // Carrying a chat on to another account reaches the orchestrator, which checks it.
      expect(
        await ask('thread.start', {
          provider: 'codex',
          accountId: 'work',
          continueFrom: 'codex-earlier',
          workspacePath: 'C:\\x',
        }),
      ).toMatchObject({ result: { threadId: 'codex-started' } })
      expect(state.handled.filter((entry) => entry.startsWith('thread.'))).toEqual([
        'thread.start(codex, work)',
        'thread.start(codex, active)',
        'thread.start(codex, work, from codex-earlier)',
      ])
      // Where the earlier chat's uncommitted changes went comes back with the new chat.
      const kept = { carried: false, keptIn: 'C:\\trees\\earlier' }
      state.earlierChanges.set('codex-started', kept)
      expect(
        await ask('thread.start', {
          provider: 'codex',
          accountId: 'work',
          continueFrom: 'codex-earlier',
          workspacePath: 'C:\\x',
        }),
      ).toMatchObject({ result: { threadId: 'codex-started', earlierChanges: kept } })
      state.earlierChanges.clear()
    } finally {
      client.terminate()
    }
  })

  it('runs sign-in, sign-out, the sign-in terminal and model lists as the account asked for', async () => {
    const { port } = await listen()
    const { client, ask } = await connect(port)
    try {
      for (const [method, params] of [
        ['auth.status', { provider: 'codex', accountId: 'work' }],
        ['auth.startLogin', { provider: 'claude-code', accountId: 'work' }],
        ['auth.cancelLogin', { provider: 'claude-code', accountId: 'work', loginId: 'login-1' }],
        ['auth.useApiKey', { provider: 'codex', accountId: 'work', apiKey: 'test-key' }],
        ['auth.signOut', { provider: 'codex', accountId: 'work' }],
        ['models.list', { provider: 'codex', accountId: 'work' }],
        ['providers.launch', { provider: 'codex', accountId: 'work', columns: 80, rows: 24 }],
        ['providers.launch', { provider: 'codex', columns: 80, rows: 24 }],
      ] as const) {
        expect(await ask(method, params), method).toHaveProperty('result')
      }
      expect(state.handled).toEqual([
        'auth.status(codex, work)',
        'auth.startLogin(claude-code, work)',
        'auth.cancelLogin(claude-code, login-1, work)',
        'auth.useApiKey(codex, work)',
        'auth.signOut(codex, work)',
        'models.list(codex, work)',
        'providers.launch(codex, codex login, {"id":"work","environment":{"ACCOUNT_HOME":"work"}})',
        'providers.launch(codex, codex login, undefined)',
      ])
      // The CLI's own answers name the account's identity.
      expect(state.accountCalls).toEqual([
        ['recordIdentity', 'codex', 'work', { signedIn: false }],
        ['recordIdentity', 'codex', 'work', { signedIn: true }],
      ])
    } finally {
      client.terminate()
    }
  })

  it('answers plan limits and spends reset credits as the account asked for', async () => {
    const { port } = await listen()
    const { client, ask } = await connect(port)
    state.threads.set('work-chat', { projectPath: 'C:\\x', provider: 'codex', accountId: 'work' })
    state.threads.set('own-chat', { projectPath: 'C:\\x', provider: 'codex' })
    try {
      expect(await ask('usage.summary', { provider: 'codex', accountId: 'work' })).toMatchObject({
        result: { limitSource: { provider: 'codex', accountId: 'work', status: 'ready' } },
      })
      await ask('usage.summary', { provider: 'codex' })
      // A chat's limits are its account's, whichever account is active.
      await ask('usage.summary', { threadId: 'work-chat' })
      await ask('usage.summary', { threadId: 'own-chat' })
      for (const accountId of ['work', undefined]) {
        expect(
          await ask('usage.consumeReset', {
            provider: 'codex',
            accountId,
            idempotencyKey: crypto.randomUUID(),
          }),
        ).toMatchObject({ result: { outcome: 'reset' } })
      }
      expect(state.handled).toEqual([
        'usage.limits(codex, work)',
        'usage.limits(codex, undefined)',
        'usage.limits(codex, work)',
        'usage.limits(codex, undefined)',
        'usage.consumeReset(codex, work)',
        'usage.consumeReset(codex, undefined)',
      ])
    } finally {
      client.terminate()
    }
  })

  it('opens no limit reset for a caller that is not the app window, and lets it type into none', async () => {
    // No window token: every connection here is some other program, not the proven window.
    const { port } = await listen()
    const { client, ask } = await connect(port)
    try {
      const refused = (await ask('usage.openLimitReset', {
        provider: 'claude-code',
        columns: 100,
        rows: 30,
      })) as { error?: { message?: string } }
      expect(refused.error?.message).toBe(LIMIT_RESET_WINDOW_ONLY)
      expect(state.handled.some((one) => one.includes('openLimitReset'))).toBe(false)
    } finally {
      client.terminate()
    }
  })

  it('starts and stops no check of a turn for a caller that is not the app window', async () => {
    const { port } = await listen()
    const { client, ask } = await connect(port)
    try {
      for (const [method, params] of [
        ['thread.checkTurn', { threadId: 'own-chat', turnId: 't1', provider: 'codex' }],
        ['thread.stopCheck', { threadId: 'own-chat', itemId: 'i1' }],
      ] as const) {
        const refused = (await ask(method, params)) as { error?: { message?: string } }
        expect(refused.error?.message).toBe(TURN_CHECK_WINDOW_ONLY)
      }
    } finally {
      client.terminate()
    }
  })

  it('sets no chat to work until a command passes for a caller that is not the app window', async () => {
    const { port } = await listen()
    const { client, ask } = await connect(port)
    try {
      const params = { threadId: 'own-chat', command: 'pnpm test' }
      const refused = (await ask('thread.setUntil', params)) as { error?: { message?: string } }
      expect(refused.error?.message).toBe(UNTIL_WINDOW_ONLY)
      // Ending it only stops something, so anyone may.
      const ended = (await ask('thread.stopUntil', { threadId: 'own-chat' })) as { error?: object }
      expect(ended.error).toBeUndefined()
      expect(state.handled).toContain('orchestrator.stopUntil(own-chat)')
    } finally {
      client.terminate()
    }
  })

  it('stops no background task for a caller that is not the app window', async () => {
    // No window token: every connection here is some other program, not the proven window.
    const { port } = await listen()
    const { client, ask } = await connect(port)
    try {
      const refused = (await ask('backgroundTasks.stop', {
        threadId: 'own-chat',
        taskId: 'b1',
      })) as { error?: { message?: string } }
      expect(refused.error?.message).toBe(BACKGROUND_TASK_STOP_WINDOW_ONLY)
      expect(state.handled.some((one) => one.includes('stopBackgroundTask'))).toBe(false)
      // Reading the list changes nothing: any local client may.
      expect(await ask('backgroundTasks.list', {})).toMatchObject({ result: { tasks: [] } })
    } finally {
      client.terminate()
    }
  })

  it('stops a background task for the app window, which presents its token', async () => {
    const { port } = await listen(undefined, 'window-a')
    const own = new WebSocket(`ws://127.0.0.1:${port}`, ['tastecode', 'tastecode.window-a'], {
      origin: 'file://',
    })
    const answers: Array<Record<string, unknown>> = []
    own.on('message', (message) => answers.push(JSON.parse(String(message))))
    await once(own, 'message')
    try {
      own.send(
        JSON.stringify({
          id: 'stop-1',
          method: 'backgroundTasks.stop',
          params: { threadId: 'own-chat', taskId: 'b1' },
        }),
      )
      await vi.waitFor(() => expect(answers.some((one) => one['id'] === 'stop-1')).toBe(true))
      expect(answers.find((one) => one['id'] === 'stop-1')).toMatchObject({ result: {} })
      expect(state.handled).toContain('orchestrator.stopBackgroundTask(own-chat, b1)')
    } finally {
      own.terminate()
    }
  })
  it("reads every other account's folder into usage and answers one account alone", async () => {
    const { port } = await listen()
    const { client, ask } = await connect(port)
    try {
      await ask('usage.history', { range: '7d' })
      state.accountList = [
        { id: 'default', provider: 'codex', label: 'Default', managed: false },
        { id: 'work', provider: 'codex', label: 'Work', home: 'D:\\work', managed: true },
        { id: 'work', provider: 'claude-code', label: 'Work', home: 'D:\\claude', managed: false },
      ]
      expect(state.usageHistory?.accountHomes?.()).toEqual([
        { provider: 'codex', accountId: 'work', home: 'D:\\work' },
        { provider: 'claude-code', accountId: 'work', home: 'D:\\claude' },
      ])
      const account = { provider: 'codex', accountId: 'work' }
      await ask('usage.history', { range: '30d', refresh: true, account })
      expect(state.usageHistoryCalls).toEqual([
        ['7d', false, undefined],
        ['30d', true, account],
      ])
    } finally {
      client.terminate()
    }
  })

  it('remembers an identity only from the CLI sign-in check itself', async () => {
    const { port } = await listen()
    const { client, ask } = await connect(port)
    try {
      await ask('auth.status', { provider: 'codex', accountId: 'default' })
      await ask('auth.status', { provider: 'claude-code' })
      await ask('auth.status', { provider: 'codex', agent: 'my-harness' })
      expect(state.accountCalls).toEqual([
        ['recordIdentity', 'codex', 'default', { signedIn: false }],
        ['recordIdentity', 'claude-code', undefined, { signedIn: false }],
      ])
    } finally {
      client.terminate()
    }
  })
})

describe('the pull request for a chat checkout', () => {
  function git(cwd: string, ...args: string[]): void {
    execFileSync('git', args, { cwd, windowsHide: true, stdio: 'ignore' })
  }

  async function forCheckout(port: number, params: unknown) {
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    try {
      await once(client, 'message')
      const reply = once(client, 'message')
      client.send(JSON.stringify({ id: 'pr', method: 'pullRequests.forCheckout', params }))
      const [message] = await reply
      return JSON.parse(String(message)) as unknown
    } finally {
      client.terminate()
    }
  }

  it('reads the chat worktree, not the project folder, without asking GitHub', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'harness-checkout-pr-rpc-'))
    temporary.push(root)
    // Never discover a repository above the temporary folder.
    vi.stubEnv('GIT_CEILING_DIRECTORIES', root)
    const projectPath = path.join(root, 'project')
    const worktreePath = path.join(root, 'isolated')
    await mkdir(projectPath)
    await mkdir(worktreePath)
    git(worktreePath, 'init', '-q', '-b', 'chat/one')
    git(
      worktreePath,
      '-c',
      'user.email=test@example.com',
      '-c',
      'user.name=Test',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'first',
    )
    state.projects.push({ path: projectPath })
    state.threads.set('isolated-thread', { projectPath, worktreePath })
    const { port } = await listen()

    expect(await forCheckout(port, { projectPath })).toMatchObject({
      result: { available: false, reason: 'not_git' },
    })
    expect(
      await forCheckout(port, { projectPath, threadId: 'isolated-thread', refresh: true }),
    ).toMatchObject({
      result: { available: false, reason: 'no_remote', branch: 'chat/one' },
    })
  })
  // Every step spawns git, which takes a while on a busy Windows machine.
}, 30_000)

describe('git writes in a chat checkout', () => {
  function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' }).trim()
  }

  async function call(port: number, method: string, params: unknown) {
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    try {
      await once(client, 'message')
      const reply = once(client, 'message')
      client.send(JSON.stringify({ id: 'git', method, params }))
      const [message] = await reply
      return JSON.parse(String(message)) as unknown
    } finally {
      client.terminate()
    }
  }

  it('commits in the chat worktree while no turn runs there, then pushes it', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'harness-workspace-git-rpc-'))
    temporary.push(root)
    // Never discover a repository above the temporary folder.
    vi.stubEnv('GIT_CEILING_DIRECTORIES', root)
    const projectPath = path.join(root, 'project')
    const worktreePath = path.join(root, 'isolated')
    const remote = path.join(root, 'remote.git')
    await mkdir(projectPath)
    git(root, 'init', '-q', '--bare', remote)
    git(root, 'init', '-q', '-b', 'chat/one', worktreePath)
    git(worktreePath, 'config', 'user.email', 'test@example.com')
    git(worktreePath, 'config', 'user.name', 'Test')
    git(worktreePath, 'config', 'commit.gpgsign', 'false')
    git(worktreePath, 'remote', 'add', 'origin', remote)
    await writeFile(path.join(worktreePath, 'change.txt'), 'changed\n')
    state.projects.push({ path: projectPath })
    state.threads.set('isolated-thread', { projectPath, worktreePath })
    const { port } = await listen()
    const checkout = { projectPath, threadId: 'isolated-thread' }

    const committed = await call(port, 'workspace.commit', {
      ...checkout,
      message: 'feat: from review',
      includeUntracked: true,
    })
    expect(committed).toEqual({
      id: 'git',
      result: { commit: git(worktreePath, 'rev-parse', 'HEAD'), branch: 'chat/one' },
    })
    expect(state.idleCheckouts).toEqual([worktreePath])

    expect(await call(port, 'workspace.push', checkout)).toEqual({
      id: 'git',
      result: { branch: 'chat/one', remote: 'origin' },
    })
    expect(git(remote, 'rev-parse', 'refs/heads/chat/one')).toBe(
      git(worktreePath, 'rev-parse', 'HEAD'),
    )

    expect(
      await call(port, 'pullRequests.create', { ...checkout, title: 'x', body: '', draft: false }),
    ).toMatchObject({
      error: { code: 'internal', message: 'This checkout has no GitHub remote named origin.' },
    })

    // A new branch starts in the chat's own checkout, also while no turn runs there.
    await writeFile(path.join(worktreePath, 'next.txt'), 'next\n')
    expect(await call(port, 'workspace.createBranch', { ...checkout, branch: 'chat/two' })).toEqual(
      { id: 'git', result: { branch: 'chat/two' } },
    )
    expect(git(worktreePath, 'symbolic-ref', '--short', 'HEAD')).toBe('chat/two')
    expect(git(worktreePath, 'status', '--porcelain')).toBe('?? next.txt')
    expect(state.idleCheckouts).toEqual([worktreePath, worktreePath])
  })

  it('checks a pull request out only while no chat works in the folder', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'harness-checkout-rpc-'))
    temporary.push(root)
    // A folder that is gone: nothing here starts gh.
    const gone = path.join(root, 'gone')
    const { port } = await listen()
    expect(
      await call(port, 'pullRequests.checkout', {
        path: gone,
        repository: 'owner/app',
        number: 7,
      }),
    ).toMatchObject({
      error: { code: 'internal', message: `${gone} is gone (moved or deleted).` },
    })
    expect(state.idleCheckouts).toEqual([gone])
  })

  it('commits, branches and pushes a worktree chat in its checkout, never in the project folder', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'harness-workspace-git-own-'))
    temporary.push(root)
    vi.stubEnv('GIT_CEILING_DIRECTORIES', root)
    const projectPath = path.join(root, 'project')
    const worktreePath = path.join(root, 'trees', 'chat-one')
    const remote = path.join(root, 'remote.git')
    await mkdir(projectPath)
    git(root, 'init', '-q', '--bare', remote)
    git(projectPath, 'init', '-q', '-b', 'main')
    git(projectPath, 'config', 'user.email', 'test@example.com')
    git(projectPath, 'config', 'user.name', 'Test')
    git(projectPath, 'config', 'commit.gpgsign', 'false')
    git(projectPath, 'remote', 'add', 'origin', remote)
    await writeFile(path.join(projectPath, 'file.txt'), 'first\n')
    git(projectPath, 'add', '.')
    git(projectPath, 'commit', '-q', '-m', 'first')
    // A real private checkout of the project, as an isolated chat gets.
    git(projectPath, 'worktree', 'add', '-q', '-b', 'chat/one', worktreePath)
    // The project folder has uncommitted work of its own.
    await writeFile(path.join(projectPath, 'file.txt'), 'the project folder’s own work\n')
    await writeFile(path.join(projectPath, 'mine.txt'), 'untracked here\n')
    const before = await folderHash(projectPath)
    await writeFile(path.join(worktreePath, 'file.txt'), 'agent work\n')
    await writeFile(path.join(worktreePath, 'new.txt'), 'agent file\n')
    state.projects.push({ path: projectPath })
    state.threads.set('own-thread', { projectPath, worktreePath })
    const { port } = await listen()
    const checkout = { projectPath, threadId: 'own-thread' }

    const committed = await call(port, 'workspace.commit', {
      ...checkout,
      message: 'feat: in the checkout',
      includeUntracked: true,
    })
    expect(committed).toEqual({
      id: 'git',
      result: { commit: git(worktreePath, 'rev-parse', 'HEAD'), branch: 'chat/one' },
    })
    expect(git(worktreePath, 'status', '--porcelain')).toBe('')
    expect(await call(port, 'workspace.push', checkout)).toEqual({
      id: 'git',
      result: { branch: 'chat/one', remote: 'origin' },
    })
    expect(git(remote, 'rev-parse', 'refs/heads/chat/one')).toBe(
      git(worktreePath, 'rev-parse', 'HEAD'),
    )
    expect(await call(port, 'workspace.createBranch', { ...checkout, branch: 'chat/two' })).toEqual(
      { id: 'git', result: { branch: 'chat/two' } },
    )
    expect(git(worktreePath, 'symbolic-ref', '--short', 'HEAD')).toBe('chat/two')

    // The project folder: the same files, the same branch and commit, the same status.
    expect(await folderHash(projectPath)).toBe(before)
    expect(git(projectPath, 'symbolic-ref', '--short', 'HEAD')).toBe('main')
  })
  // Every step spawns git, which takes a while on a busy Windows machine.
}, 60_000)

describe('the ready line', () => {
  it('says the server listens only once its port is bound', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      const ready = () =>
        log.mock.calls.filter(([line]) => String(line).startsWith('[server] listening on '))
      running = startServer({ port: 0 })
      const listener = state.servers.at(-1)!
      expect(ready()).toHaveLength(0)
      await once(listener, 'listening')
      expect(ready()).toHaveLength(1)
    } finally {
      log.mockRestore()
    }
  })
})

describe('server shutdown', () => {
  it('starts closing terminals before it waits on provider history', async () => {
    let finishHistory: () => void = () => {}
    state.historyClosed = new Promise<void>((resolve) => {
      finishHistory = resolve
    })
    await askForProjects((await listen()).port)
    await backgroundWork(() => expect(state.historySources).toHaveLength(1))
    const closed = running!.close()
    running = undefined
    await new Promise((resolve) => setImmediate(resolve))
    expect(state.shutdown).toEqual(['terminals', 'history'])

    finishHistory()
    await closed
  })

  // The window took it for a refusal and gave the words back, and the next start sent them too.
  it('refuses no message as it stops, which the database keeps for the next start', async () => {
    let refuse!: (error: Error) => void
    const starting = new Promise<never>((_, reject) => {
      refuse = reject
    })
    const submit = vi.spyOn(Orchestrator.prototype, 'submitTurn').mockReturnValue(starting)
    const spies = [
      submit,
      vi.spyOn(Orchestrator.prototype, 'disposeAll').mockImplementation(async () => {
        refuse(new Error('turn cancelled by panic stop or shutdown'))
      }),
      // Phone access that is on closes a listener of its own first.
      vi
        .spyOn(PhoneAccess.prototype, 'close')
        .mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 100))),
    ]
    try {
      state.threads.set('t', { projectPath: process.cwd(), provider: 'codex' })
      const { port } = await listen()
      const client = new WebSocket(`ws://127.0.0.1:${port}`)
      const heard: { id?: string }[] = []
      client.on('message', (data) => heard.push(JSON.parse(String(data)) as { id?: string }))
      await once(client, 'message')
      const params = { threadId: 't', text: 'hello', attachments: [] }
      client.send(JSON.stringify({ id: 'send', method: 'thread.sendTurn', params }))
      await vi.waitFor(() => expect(submit).toHaveBeenCalled())
      const gone = once(client, 'close')
      const closed = running!.close()
      running = undefined
      await gone
      // The hidden window dials again at once, while phone access still closes. Let in, it
      // would keep the server from ending.
      const again = new WebSocket(`ws://127.0.0.1:${port}`)
      const answer = await new Promise((resolve) => {
        again.once('open', () => resolve('let in'))
        again.once('error', () => resolve('refused'))
      })
      expect(answer).toBe('refused')
      await closed
      expect(heard.filter(({ id }) => id === 'send')).toEqual([])
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })

  it('stops model listings that are still running', async () => {
    await listen()
    await running!.close()
    running = undefined
    expect(state.shutdown).toContain('listings')
  })
})

describe('attached images', () => {
  async function read(port: number, params: unknown) {
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    try {
      await once(client, 'message')
      const reply = once(client, 'message')
      client.send(JSON.stringify({ id: 'image', method: 'attachments.read', params }))
      const [message] = await reply
      return JSON.parse(String(message)) as { result?: unknown; error?: { message: string } }
    } finally {
      client.terminate()
    }
  }

  it('keeps a picture beside the database, and removes it with its chat', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'kept-'))
    state.location = path.join(directory, 'tastecode.db')
    const client = async (port: number, method: string, params: unknown) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}`)
      try {
        await once(socket, 'message')
        const reply = once(socket, 'message')
        socket.send(JSON.stringify({ id: 'ask', method, params }))
        const [message] = await reply
        return JSON.parse(String(message)) as { result?: { path?: string } }
      } finally {
        socket.terminate()
      }
    }
    try {
      const { port } = await listen()
      const data = Buffer.from('png bytes').toString('base64')
      const saved = await client(port, 'attachments.saveImage', { mimeType: 'image/png', data })
      const file = saved.result!.path!
      expect(path.dirname(file)).toBe(path.join(directory, 'attachments'))
      expect(existsSync(file)).toBe(true)

      state.threads.set('t', { projectPath: '/project', provider: 'codex' })
      state.attached.set('t', [file])
      expect(await client(port, 'thread.delete', { threadId: 't' })).toMatchObject({ result: {} })
      expect(existsSync(file)).toBe(false)
    } finally {
      state.location = ':memory:'
      state.attached.clear()
      await running?.close()
      running = undefined
      await rm(directory, { recursive: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('reads an image the chat attached and nothing else', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'attached-'))
    try {
      const attached = path.join(directory, 'shot.png')
      const other = path.join(directory, 'other.png')
      await writeFile(attached, Buffer.from('png bytes'))
      await writeFile(other, Buffer.from('secret'))
      state.historyEvents.push({
        seq: 1,
        event: {
          type: 'item.completed',
          item: {
            id: 'u',
            turnId: 't1',
            type: 'message',
            role: 'user',
            status: 'completed',
            createdAt: 1,
            text: 'look',
            attachments: [attached],
          },
        },
      })
      const { port } = await listen()
      expect(await read(port, { threadId: 't', path: attached })).toMatchObject({
        result: { mimeType: 'image/png', data: Buffer.from('png bytes').toString('base64') },
      })
      expect((await read(port, { threadId: 't', path: other })).error?.message).toContain(
        'no such image',
      )
    } finally {
      await rm(directory, { recursive: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('reads a picture a message still waiting in the chat’s queue attached', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'queued-'))
    try {
      const waiting = path.join(directory, 'paste.png')
      const other = path.join(directory, 'other.png')
      await writeFile(waiting, Buffer.from('png bytes'))
      await writeFile(other, Buffer.from('secret'))
      state.queuedTurns.push({ id: 'local:1', text: 'look', attachments: [waiting], createdAt: 1 })
      const { port } = await listen()
      expect(await read(port, { threadId: 't', path: waiting })).toMatchObject({
        result: { mimeType: 'image/png', data: Buffer.from('png bytes').toString('base64') },
      })
      expect((await read(port, { threadId: 't', path: other })).error?.message).toContain(
        'no such image',
      )
    } finally {
      await rm(directory, { recursive: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it("reads a screenshot a reply shows, not one a user's text names", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'shown-'))
    try {
      const shown = path.join(directory, 'rail dark.png')
      const typed = path.join(directory, 'typed.png')
      await writeFile(shown, Buffer.from('png bytes'))
      await writeFile(typed, Buffer.from('secret'))
      const message = (id: string, role: 'user' | 'assistant', text: string) => ({
        seq: 1,
        event: {
          type: 'item.completed',
          item: {
            id,
            turnId: 't1',
            type: 'message',
            role,
            status: 'completed',
            createdAt: 1,
            text,
          },
        },
      })
      state.historyEvents.push(
        message('u', 'user', `![typed](${typed})`),
        message('a', 'assistant', `The rail:\n![Rail, dark](<${shown}>)`),
      )
      const { port } = await listen()
      expect(await read(port, { threadId: 't', path: shown })).toMatchObject({
        result: { mimeType: 'image/png', data: Buffer.from('png bytes').toString('base64') },
      })
      expect((await read(port, { threadId: 't', path: typed })).error?.message).toContain(
        'no such image',
      )
    } finally {
      await rm(directory, { recursive: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it.skipIf(!canCreateSymlinks())(
    'reads an image through a link on this computer, never through one to a network place',
    async () => {
      const directory = await mkdtemp(path.join(os.tmpdir(), 'linked-image-'))
      const share =
        process.platform === 'win32'
          ? '\\\\no-such-host.invalid\\share'
          : '/net/no-such-host.invalid/share'
      try {
        const local = path.join(directory, 'local.png')
        await mkdir(path.join(directory, 'shots'))
        await writeFile(path.join(directory, 'shots', 'a.png'), Buffer.from('png bytes'))
        await symlink(path.join('shots', 'a.png'), local, 'file')
        const file = path.join(directory, 'file.png')
        await symlink(path.join(share, 'a.png'), file, 'file')
        await symlink(share, path.join(directory, 'folder'), 'dir')
        const inFolder = path.join(directory, 'folder', 'a.png')
        const again = path.join(directory, 'again.png')
        await symlink('file.png', again, 'file')
        const linked = [file, inFolder, again]
        const item = (id: string, fields: object) => ({
          seq: 1,
          event: {
            type: 'item.completed',
            item: { id, turnId: 't1', status: 'completed', createdAt: 1, ...fields },
          },
        })
        const text = [local, ...linked].map((shown) => `![shot](<${shown}>)`).join('\n')
        state.historyEvents.push(
          item('a', { type: 'message', role: 'assistant', text }),
          item('v', { type: 'tool_call', attachments: linked }),
        )
        const { port } = await listen()
        vi.mocked(stat).mockClear()
        expect(await read(port, { threadId: 't', path: local })).toMatchObject({
          result: { data: Buffer.from('png bytes').toString('base64') },
        })
        for (const shown of linked) {
          expect((await read(port, { threadId: 't', path: shown })).error?.message).toContain(
            'no such image',
          )
        }
        const looked = () => vi.mocked(stat).mock.calls.map(([asked]) => asked)
        expect(looked()).toContain(local)
        for (const shown of linked) expect(looked()).not.toContain(shown)

        // What the user attached is read from wherever the user picked it.
        state.historyEvents.push(
          item('u', { type: 'message', role: 'user', text: 'look', attachments: [file] }),
        )
        vi.mocked(stat).mockImplementation(async () => {
          throw new Error('looked there')
        })
        await read(port, { threadId: 't', path: file })
        expect(looked()).toContain(file)
      } finally {
        vi.mocked(stat).mockReset()
        await rm(directory, { recursive: true, maxRetries: 5, retryDelay: 100 })
      }
    },
  )
})

describe('paged history requests', () => {
  async function history(port: number, params: unknown) {
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    try {
      await once(client, 'message')
      const reply = once(client, 'message')
      client.send(JSON.stringify({ id: 'history', method: 'thread.history', params }))
      const [message] = await reply
      return JSON.parse(String(message)) as unknown
    } finally {
      client.terminate()
    }
  }
  const turn = {
    seq: 7,
    event: {
      type: 'turn.started',
      turn: { id: 'turn', threadId: 't', status: 'running', createdAt: 1 },
    },
  }

  it('returns the newest page with its cursor and marks only that page read', async () => {
    state.historyPage.mockResolvedValue({
      events: [turn],
      page: { olderCursor: 'older', snapshotSeq: 7 },
    })
    const { port } = await listen()
    expect(await history(port, { threadId: 't', page: { turnLimit: 10 } })).toEqual({
      id: 'history',
      result: {
        events: [turn],
        running: true,
        approval: 'ask',
        page: { olderCursor: 'older', snapshotSeq: 7 },
      },
    })
    expect(state.historyPage).toHaveBeenCalledWith('t', { turnLimit: 10 })
    expect(state.read).toEqual(['t'])
  })

  it('leaves a chat unread that was only read ahead, by the page or whole', async () => {
    state.historyPage.mockResolvedValue({
      events: [turn],
      page: { olderCursor: null, snapshotSeq: 7 },
    })
    const { port } = await listen()
    await history(port, { threadId: 't', peek: true, page: { turnLimit: 1 } })
    await history(port, { threadId: 't', peek: true })
    expect(state.read).toEqual([])
    await history(port, { threadId: 't' })
    expect(state.read).toEqual(['t'])
  })

  it('keeps a turn running outside TasteCode open, and refuses to send to it or stop it', async () => {
    const id = 'external:claude-code:native'
    state.turnRunning = false
    state.historyElsewhere.add(id)
    const end = { seq: 8, event: { type: 'turn.completed', turnId: 'turn', status: 'interrupted' } }
    state.historyPage.mockResolvedValue({
      events: [turn, end],
      page: { olderCursor: null, snapshotSeq: 8 },
    })
    const { port } = await listen()
    expect(await history(port, { threadId: id, page: { turnLimit: 10 } })).toMatchObject({
      result: { events: [turn], running: false, runningElsewhere: true },
    })
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    try {
      await once(client, 'message')
      const ask = async (method: string, params: unknown) => {
        const reply = once(client, 'message')
        client.send(JSON.stringify({ id: method, method, params }))
        return JSON.parse(String((await reply)[0])) as { error?: { message: string } }
      }
      expect(
        (await ask('thread.sendTurn', { threadId: id, text: 'more', attachments: [] })).error
          ?.message,
      ).toMatch(/running in .* right now/)
      expect((await ask('thread.interrupt', { threadId: id })).error?.message).toMatch(
        /Stop it there/,
      )
    } finally {
      client.terminate()
    }
  })

  it('passes a reset through and leaves read state alone for older pages', async () => {
    state.historyPage.mockResolvedValue({
      events: [turn],
      page: { olderCursor: null, snapshotSeq: 7 },
      reset: true,
    })
    const { port } = await listen()
    expect(
      await history(port, { threadId: 't', page: { before: 'cursor', turnLimit: 20 } }),
    ).toMatchObject({
      result: { reset: true, page: { olderCursor: null, snapshotSeq: 7 } },
    })
    expect(state.read).toEqual([])
  })

  it('answers a cursor it never issued as a bad request', async () => {
    state.historyPage.mockRejectedValue(new InvalidHistoryCursorError())
    const { port } = await listen()
    expect(await history(port, { threadId: 't', page: { before: 'forged' } })).toEqual({
      id: 'history',
      error: { code: 'bad_request', message: 'invalid history cursor' },
    })
  })
})

describe('unavailable provider history', () => {
  async function request(port: number, method: string, params: unknown) {
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    try {
      await once(client, 'message')
      const reply = once(client, 'message')
      client.send(JSON.stringify({ id: 'request', method, params }))
      const [message] = await reply
      return JSON.parse(String(message)) as unknown
    } finally {
      client.terminate()
    }
  }
  const opened = { result: { events: [], page: { olderCursor: null, snapshotSeq: 0 } } }
  const sent = { id: 'request', result: { queued: false, turnId: 'turn' } }

  it('keeps every other chat working when one provider source cannot load', async () => {
    state.threads.set('local', { projectPath: '/work', provider: 'codex' })
    state.failGrokHistory = true
    state.historyPage.mockResolvedValue(opened.result)
    const { port } = await listen()

    expect(await request(port, 'thread.history', { threadId: 'local', page: {} })).toMatchObject(
      opened,
    )
    expect(await request(port, 'thread.sendTurn', { threadId: 'local', text: 'hi' })).toEqual(sent)
    expect(
      await request(port, 'thread.history', { threadId: 'external:codex:s', page: {} }),
    ).toMatchObject(opened)
    expect(
      await request(port, 'thread.history', { threadId: 'external:grok:s', page: {} }),
    ).toMatchObject({ error: { message: 'grok history failed' } })
    expect(
      await request(port, 'thread.sendTurn', { threadId: 'external:grok:s', text: 'hi' }),
    ).toMatchObject({ error: { message: 'grok history failed' } })
    expect(state.historySources).toEqual([
      ['codex', 'claude-code', 'opencode', 'cursor', 'pi', 'antigravity'],
    ])
    expect(state.historyLoads).toEqual(['local', 'local', 'external:codex:s'])
  })

  it('opens a local chat before the startup history scan finishes', async () => {
    state.threads.set('local', { projectPath: '/work', provider: 'codex' })
    let finishScan!: () => void
    state.historyRefresh = new Promise((resolve) => (finishScan = resolve))
    state.historyChanged.add('local')
    state.historyPage.mockResolvedValue(opened.result)
    const { port } = await listen()
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    const messages: Array<{ id?: string; channel?: string; data?: unknown }> = []
    client.on('message', (message) => messages.push(JSON.parse(String(message))))
    await once(client, 'message')
    const reply = (id: string) => messages.find((message) => message.id === id)
    const ask = (id: string, threadId: string) =>
      client.send(JSON.stringify({ id, method: 'thread.history', params: { threadId, page: {} } }))
    try {
      ask('local', 'local')
      await vi.waitFor(() => expect(reply('local')).toMatchObject(opened))
      ask('imported', 'external:codex:s')
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(reply('imported')).toBeUndefined()
      expect(state.historyLoads).toEqual([])

      finishScan()
      await vi.waitFor(() => expect(reply('imported')).toMatchObject(opened))
      // The scan's outside changes still reach the local chat once it is done.
      await vi.waitFor(() =>
        expect(messages).toContainEqual(
          expect.objectContaining({
            channel: 'providerHistory.changed',
            data: { threadIds: ['local'] },
          }),
        ),
      )
      expect(state.invalidated).toContain('local')
      expect(state.historyLoads).toEqual(expect.arrayContaining(['local', 'external:codex:s']))
    } finally {
      client.terminate()
    }
  })
  it('tells every client the list changed when a history refresh finds chats', async () => {
    const { port } = await listen()
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    const messages: Array<{ id?: string; channel?: string; data?: unknown }> = []
    client.on('message', (message) => messages.push(JSON.parse(String(message))))
    await once(client, 'message')
    try {
      // The first list read starts the background work, the history service with it.
      client.send(JSON.stringify({ id: 'list', method: 'projects.list', params: {} }))
      await backgroundWork(() => expect(state.historyHooks).toBeDefined())
      const before = messages.filter((message) => message.channel === 'projects.changed').length

      state.historyHooks!.changed(['external:codex:found'])

      await vi.waitFor(() =>
        expect(messages.filter((message) => message.channel === 'projects.changed')).toHaveLength(
          before + 1,
        ),
      )
      expect(messages).toContainEqual(
        expect.objectContaining({
          channel: 'providerHistory.changed',
          data: { threadIds: ['external:codex:found'] },
        }),
      )
    } finally {
      client.terminate()
    }
  })

  it('fails only imported chats when the history service cannot start', async () => {
    state.threads.set('local', { projectPath: '/work', provider: 'codex' })
    state.failHistoryService = true
    state.historyPage.mockResolvedValue(opened.result)
    const { port } = await listen()

    expect(await request(port, 'thread.history', { threadId: 'local', page: {} })).toMatchObject(
      opened,
    )
    expect(await request(port, 'thread.sendTurn', { threadId: 'local', text: 'hi' })).toEqual(sent)
    expect(
      await request(port, 'thread.history', { threadId: 'external:codex:s', page: {} }),
    ).toMatchObject({ error: { message: 'history service failed' } })
  })
})

describe('chat history during the first provider scan', () => {
  async function connect(port: number) {
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    const messages: Array<{ id?: string; channel?: string; data?: unknown; result?: unknown }> = []
    client.on('message', (message) => messages.push(JSON.parse(String(message))))
    await once(client, 'message')
    return { client, messages }
  }
  const opened = { events: [], page: { olderCursor: null, snapshotSeq: 0 } }

  it('answers a native chat before the scan ends and imports it right after', async () => {
    state.threads.set('local', { projectPath: '/work', provider: 'codex' })
    let finishScan!: () => void
    state.historyRefresh = new Promise<void>((resolve) => {
      finishScan = resolve
    })
    state.historyChanged.add('local')
    state.historyPage.mockResolvedValue(opened)
    const { port } = await listen()
    const viewer = await connect(port)
    try {
      viewer.client.send(
        JSON.stringify({
          id: 'local',
          method: 'thread.history',
          params: { threadId: 'local', page: {} },
        }),
      )
      viewer.client.send(
        JSON.stringify({
          id: 'imported',
          method: 'thread.history',
          params: { threadId: 'external:codex:s', page: {} },
        }),
      )
      // The native chat opens from the store while the scan still runs.
      await vi.waitFor(() =>
        expect(viewer.messages).toContainEqual(
          expect.objectContaining({ id: 'local', result: expect.objectContaining({ events: [] }) }),
        ),
      )
      expect(state.historyLoads).toEqual([])
      // An imported chat is the import, so it still waits for the scan.
      expect(viewer.messages.some((message) => message.id === 'imported')).toBe(false)

      finishScan()
      await vi.waitFor(() =>
        expect(viewer.messages).toContainEqual(expect.objectContaining({ id: 'imported' })),
      )
      await vi.waitFor(() =>
        expect(viewer.messages).toContainEqual(
          expect.objectContaining({
            channel: 'providerHistory.changed',
            data: { threadIds: ['local'] },
          }),
        ),
      )
      expect(state.historyLoads).toEqual(expect.arrayContaining(['local', 'external:codex:s']))
    } finally {
      viewer.client.terminate()
    }
  })

  it('hands a prompt over once, however often its window sends it, and answers each time', async () => {
    let start!: () => void
    const starting = new Promise<void>((resolve) => (start = resolve))
    const submit = vi.spyOn(Orchestrator.prototype, 'submitTurn').mockImplementation(async () => {
      await starting
      return { queued: false, turnId: 'turn' }
    })
    state.threads.set('chat', { projectPath: '/work', provider: 'codex' })
    const { port } = await listen()
    const params = { threadId: 'chat', text: 'hi', clientSubmissionId: 'local:1' }
    const ask = (client: WebSocket, id: string) =>
      client.send(JSON.stringify({ id, method: 'thread.sendTurn', params, once: 'a' }))
    const first = await connect(port)
    try {
      ask(first.client, '1')
      await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
      // The line goes while the agent starts, and the window dials again.
      first.client.terminate()
      const second = await connect(port)
      ask(second.client, '1')
      // A window that was loaded anew knows the prompt by its own id only.
      second.client.send(JSON.stringify({ id: '2', method: 'thread.sendTurn', params }))
      const queue = async (id: string) => {
        second.client.send(
          JSON.stringify({ id, method: 'thread.queue', params: { threadId: 'chat' } }),
        )
        return vi.waitFor(() => {
          const answer = second.messages.find((message) => message.id === id)
          expect(answer).toBeDefined()
          return answer!.result
        })
      }
      // And hears that it comes, though neither the history nor the queue has it.
      await expect(queue('coming')).resolves.toMatchObject({ starting: ['local:1'] })
      await new Promise((resolve) => setTimeout(resolve, 50))
      start()
      for (const id of ['1', '2'])
        await vi.waitFor(() =>
          expect(second.messages).toContainEqual({ id, result: { queued: false, turnId: 'turn' } }),
        )
      ask(second.client, '3')
      await vi.waitFor(() =>
        expect(second.messages).toContainEqual({
          id: '3',
          result: { queued: false, turnId: 'turn' },
        }),
      )
      expect(submit).toHaveBeenCalledTimes(1)
      await expect(queue('gone')).resolves.not.toHaveProperty('starting')
      second.client.terminate()
    } finally {
      submit.mockRestore()
      first.client.terminate()
    }
  })

  it('asks what became of a prompt that is sent again after a restart, and submits none twice', async () => {
    const submit = vi
      .spyOn(Orchestrator.prototype, 'submitTurn')
      .mockResolvedValue({ queued: false, turnId: 'turn' })
    // The chat's log outlives the server: it knows the prompt by its own id.
    const before = vi
      .spyOn(Orchestrator.prototype, 'sentBefore')
      .mockImplementation(() =>
        submit.mock.calls.length > 0
          ? Promise.resolve({ queued: false, turnId: 'turn' })
          : undefined,
      )
    state.threads.set('chat', { projectPath: '/work', provider: 'codex' })
    const params = { threadId: 'chat', text: 'hi', clientSubmissionId: 'local:1' }
    const prompt = JSON.stringify({ id: '1', method: 'thread.sendTurn', params, once: 'a' })
    try {
      for (const _server of ['first', 'after the restart']) {
        const { client, messages } = await connect((await listen()).port)
        client.send(prompt)
        await vi.waitFor(() =>
          expect(messages).toContainEqual({ id: '1', result: { queued: false, turnId: 'turn' } }),
        )
        client.terminate()
        await running?.close()
        running = undefined
      }
      expect(submit).toHaveBeenCalledTimes(1)
    } finally {
      submit.mockRestore()
      before.mockRestore()
    }
  })

  it('keeps two windows on one chat apart, and one prompt that both send together', async () => {
    const submit = vi.spyOn(Orchestrator.prototype, 'submitTurn')
    submit.mockImplementation(async (...args) => ({ queued: false, turnId: `turn of ${args[4]}` }))
    state.threads.set('chat', { projectPath: '/work', provider: 'codex' })
    const { port } = await listen()
    const windows = [await connect(port), await connect(port)]
    const send = (at: number, prompt: string, once: string) =>
      windows[at]!.client.send(
        JSON.stringify({
          id: once,
          method: 'thread.sendTurn',
          params: { threadId: 'chat', text: 'go on', clientSubmissionId: prompt },
          once,
        }),
      )
    const answer = (at: number, id: string, prompt: string) =>
      vi.waitFor(() =>
        expect(windows[at]!.messages).toContainEqual({
          id,
          result: { queued: false, turnId: `turn of ${prompt}` },
        }),
      )
    try {
      // The same words, written in each: two prompts.
      send(0, 'local:1', 'main/1')
      send(1, 'local:2', 'side/1')
      await answer(0, 'main/1', 'local:1')
      await answer(1, 'side/1', 'local:2')
      expect(submit).toHaveBeenCalledTimes(2)
      // The first window's own prompt, sent by the other as well: still that one prompt.
      send(1, 'local:1', 'side/2')
      await answer(1, 'side/2', 'local:1')
      expect(submit).toHaveBeenCalledTimes(2)
    } finally {
      submit.mockRestore()
      for (const { client } of windows) client.terminate()
    }
  })

  it('tells of a refusal again, and lets the same prompt be tried anew', async () => {
    const submit = vi
      .spyOn(Orchestrator.prototype, 'submitTurn')
      .mockRejectedValueOnce(new Error('The agent did not start.'))
      .mockResolvedValue({ queued: false, turnId: 'turn' })
    state.threads.set('chat', { projectPath: '/work', provider: 'codex' })
    const { client, messages } = await connect((await listen()).port)
    const params = { threadId: 'chat', text: 'hi', clientSubmissionId: 'local:1' }
    const ask = (id: string, once: string) =>
      client.send(JSON.stringify({ id, method: 'thread.sendTurn', params, once }))
    try {
      ask('1', 'try')
      const refused = () => messages.filter((message) => 'error' in message)
      await vi.waitFor(() => expect(refused()).toHaveLength(1))
      // Its answer was lost: the same request hears the same, and nothing starts behind it.
      ask('1', 'try')
      await vi.waitFor(() => expect(refused()).toHaveLength(2))
      expect(submit).toHaveBeenCalledTimes(1)
      // Try again is a new request, also for the very same prompt.
      ask('2', 'try again')
      await vi.waitFor(() =>
        expect(messages).toContainEqual({ id: '2', result: { queued: false, turnId: 'turn' } }),
      )
      expect(submit).toHaveBeenCalledTimes(2)
    } finally {
      submit.mockRestore()
      client.terminate()
    }
  })

  it("starts a turn after its own provider's scan, not every provider's", async () => {
    let finishClaude!: () => void
    state.historyScans.set('claude-code', new Promise<void>((resolve) => (finishClaude = resolve)))
    state.historyScans.set('codex', Promise.resolve())
    state.historyRefresh = new Promise<void>(() => undefined)
    state.threads.set('codex-chat', { projectPath: '/work', provider: 'codex' })
    state.threads.set('claude-chat', { projectPath: '/work', provider: 'claude-code' })
    const { port } = await listen()
    const viewer = await connect(port)
    const send = (id: string) =>
      viewer.client.send(
        JSON.stringify({ id, method: 'thread.sendTurn', params: { threadId: id, text: 'hi' } }),
      )
    try {
      send('codex-chat')
      send('claude-chat')
      await vi.waitFor(() =>
        expect(viewer.messages).toContainEqual(expect.objectContaining({ id: 'codex-chat' })),
      )
      expect(state.historyLoads).toEqual(['codex-chat'])
      expect(viewer.messages.some((message) => message.id === 'claude-chat')).toBe(false)

      finishClaude()
      await vi.waitFor(() =>
        expect(viewer.messages).toContainEqual(expect.objectContaining({ id: 'claude-chat' })),
      )
      expect(state.historyLoads).toEqual(['codex-chat', 'claude-chat'])
    } finally {
      viewer.client.terminate()
    }
  })

  it('sends the first turn of a chat started in this run without waiting for the scan', async () => {
    let finishClaude!: () => void
    state.historyScans.set('claude-code', new Promise<void>((resolve) => (finishClaude = resolve)))
    state.historyRefresh = new Promise<void>(() => undefined)
    // A chat from before the launch may have turns taken in the CLI meanwhile.
    state.threads.set('claude-earlier', { projectPath: '/work', provider: 'claude-code' })
    const { port } = await listen()
    const viewer = await connect(port)
    const ask = (id: string, method: string, params: unknown) =>
      viewer.client.send(JSON.stringify({ id, method, params }))
    const replied = (id: string) => viewer.messages.some((message) => message.id === id)
    try {
      ask('start', 'thread.start', { provider: 'claude-code', workspacePath: '/work' })
      await vi.waitFor(() =>
        expect(viewer.messages).toContainEqual(
          expect.objectContaining({ id: 'start', result: { threadId: 'claude-code-started' } }),
        ),
      )
      ask('earlier', 'thread.sendTurn', { threadId: 'claude-earlier', text: 'hi' })
      ask('new', 'thread.sendTurn', { threadId: 'claude-code-started', text: 'hi' })
      await vi.waitFor(() => expect(replied('new')).toBe(true))
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(replied('earlier')).toBe(false)
      expect(state.historyLoads).toEqual([])

      finishClaude()
      await vi.waitFor(() => expect(replied('earlier')).toBe(true))
      expect(state.historyLoads).toEqual(['claude-earlier'])
    } finally {
      viewer.client.terminate()
    }
  })

  it('tells the orchestrator a prompt is on its way before reading its history', async () => {
    // A Stop sent behind the prompt waits for prompts on their way, not for this read.
    let finishClaude!: () => void
    state.historyScans.set('claude-code', new Promise<void>((resolve) => (finishClaude = resolve)))
    state.historyRefresh = new Promise<void>(() => undefined)
    state.threads.set('claude-earlier', { projectPath: '/work', provider: 'claude-code' })
    const { port } = await listen()
    const viewer = await connect(port)
    try {
      viewer.client.send(
        JSON.stringify({
          id: 'turn',
          method: 'thread.sendTurn',
          params: { threadId: 'claude-earlier', text: 'hi' },
        }),
      )
      await vi.waitFor(() => expect(state.submitting).toEqual(['claude-earlier']))
      expect(state.historyLoads).toEqual([])
      expect(viewer.messages.some((message) => message.id === 'turn')).toBe(false)

      finishClaude()
      await vi.waitFor(() =>
        expect(viewer.messages).toContainEqual(expect.objectContaining({ id: 'turn' })),
      )
      expect(state.historyLoads).toEqual(['claude-earlier'])
    } finally {
      viewer.client.terminate()
    }
  })

  it('merges outside turns into a chat started in this run once a scan linked its session', async () => {
    let finishClaude!: () => void
    state.historyScans.set('claude-code', new Promise<void>((resolve) => (finishClaude = resolve)))
    const { port } = await listen()
    await askForProjects(port)
    await backgroundWork(() => expect(state.historySources).toHaveLength(1))
    const viewer = await connect(port)
    const ask = (id: string, method: string, params: unknown) =>
      viewer.client.send(JSON.stringify({ id, method, params }))
    const replied = (id: string) => viewer.messages.some((message) => message.id === id)
    try {
      ask('start', 'thread.start', { provider: 'claude-code', workspacePath: '/work' })
      await vi.waitFor(() => expect(replied('start')).toBe(true))
      state.historyCopies.add('claude-code-started')
      ask('second', 'thread.sendTurn', { threadId: 'claude-code-started', text: 'again' })
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(replied('second')).toBe(false)

      finishClaude()
      await vi.waitFor(() => expect(replied('second')).toBe(true))
      expect(state.historyLoads).toEqual(['claude-code-started'])
    } finally {
      viewer.client.terminate()
    }
  })

  it('imports before reading once the scan is done, as before', async () => {
    state.threads.set('local', { projectPath: '/work', provider: 'codex' })
    state.historyPage.mockResolvedValue(opened)
    const { port } = await listen()
    await askForProjects(port)
    await backgroundWork(() => expect(state.startWorkDone).toBe(1))
    const reader = await connect(port)
    try {
      reader.client.send(
        JSON.stringify({
          id: 'local',
          method: 'thread.history',
          params: { threadId: 'local', page: {} },
        }),
      )
      await vi.waitFor(() =>
        expect(reader.messages).toContainEqual(expect.objectContaining({ id: 'local' })),
      )
      expect(state.historyLoads).toEqual(['local'])
    } finally {
      reader.client.terminate()
    }
  })
})

describe('background startup work', () => {
  it('waits until the first client has its project list', async () => {
    const { port } = await listen()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(state.historySources).toEqual([])
    expect([state.prewarmed, state.recovered]).toEqual([0, 0])

    await askForProjects(port)
    await backgroundWork(() => expect(state.startWorkDone).toBe(1))
    expect(state.historySources).toHaveLength(1)
    expect([state.prewarmed, state.recovered]).toEqual([1, 1])

    // Later clients do not start it again.
    await askForProjects(port)
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(state.historySources).toHaveLength(1)
    expect([state.prewarmed, state.recovered, state.startWorkDone]).toEqual([1, 1, 1])
  })

  it('waits for the chat the window opens, and so does looking for agents', async () => {
    let opened: (page: unknown) => void = () => {}
    state.historyPage.mockReturnValue(new Promise((resolve) => (opened = resolve)))
    state.threads.set('local', { projectPath: '/work', provider: 'codex' })
    const { port } = await listen()
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    const replied: unknown[] = []
    client.on('message', (message) => {
      const { id } = JSON.parse(String(message)) as { id?: string }
      if (id !== undefined) replied.push(id)
    })
    const ask = (id: string, method: string, params: unknown) =>
      client.send(JSON.stringify({ id, method, params }))
    try {
      await once(client, 'open')
      ask('chat', 'thread.history', { threadId: 'local', page: {} })
      ask('agents', 'auth.status', { provider: 'claude-code' })
      ask('projects', 'projects.list', {})
      await vi.waitFor(() => expect(replied).toEqual(['projects']))
      await new Promise((resolve) => setTimeout(resolve, 600))
      expect(state.prewarmed).toBe(0)
      expect(replied).toEqual(['projects'])

      opened({ events: [], page: { olderCursor: null, snapshotSeq: 0 } })
      await vi.waitFor(() => expect(replied).toEqual(['projects', 'chat', 'agents']))
      await backgroundWork(() => expect(state.prewarmed).toBe(1))
    } finally {
      client.terminate()
    }
  })

  it('starts shortly after listening when no client asks', async () => {
    await listen()
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    expect(state.historySources).toEqual([])
    await backgroundWork(() => expect(state.startWorkDone).toBe(1))
    expect(state.historySources).toHaveLength(1)
    expect([state.prewarmed, state.recovered]).toEqual([1, 1])
  })

  it('gives the window of the desktop that started it time to come', async () => {
    await listen(undefined, 'token')
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    expect([state.prewarmed, state.historySources]).toEqual([0, []])
  })

  it('starts at once for an imported chat, which needs the scan', async () => {
    state.historyPage.mockResolvedValue({ events: [], page: { olderCursor: null, snapshotSeq: 0 } })
    const { port } = await listen()
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    try {
      await once(client, 'message')
      const reply = once(client, 'message')
      client.send(
        JSON.stringify({
          id: 'imported',
          method: 'thread.history',
          params: { threadId: 'external:codex:s', page: {} },
        }),
      )
      await reply
    } finally {
      client.terminate()
    }
    expect(state.historySources).toHaveLength(1)
    expect(state.historyLoads).toEqual(['external:codex:s'])
  })

  it('returns hidden turns before it reads saved chats and removes replaced rows', async () => {
    state.threads.set('local', { projectPath: '/work', provider: 'codex' })
    state.historyPage.mockResolvedValue({ events: [], page: { olderCursor: null, snapshotSeq: 0 } })
    const { port } = await listen()
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    const messages: unknown[] = []
    client.on('message', (message) => messages.push(JSON.parse(String(message))))
    try {
      await once(client, 'message')
      const open = { id: 'chat', method: 'thread.history', params: { threadId: 'local', page: {} } }
      client.send(JSON.stringify(open))
      await vi.waitFor(() =>
        expect(messages).toContainEqual(expect.objectContaining({ id: 'chat' })),
      )
      // Only the chat somebody opens does not wait for the start.
      expect(state.importCleanUps).toEqual(['local'])
      await askForProjects(port)
      await backgroundWork(() => expect(state.startWorkDone).toBe(1))
      expect(state.importCleanUps).toEqual(['local', 'returned', 'removed'])

      state.turnsReturned('external:codex:moved')
      expect(state.invalidated).toEqual(['external:codex:moved'])
      await vi.waitFor(() =>
        expect(messages).toContainEqual(
          expect.objectContaining({
            channel: 'providerHistory.changed',
            data: { threadIds: ['external:codex:moved'] },
          }),
        ),
      )
    } finally {
      client.terminate()
    }
  })

  it('never starts once the server closed', async () => {
    await listen()
    await running!.close()
    running = undefined
    await new Promise((resolve) => setTimeout(resolve, 1_700))
    expect(state.historySources).toEqual([])
    expect([state.prewarmed, state.recovered]).toEqual([0, 0])
  })
})

describe("a client's first batch", () => {
  it('answers store reads before the provider reads queued ahead of them', async () => {
    const { port } = await listen()
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    const upgraded = new Promise<Socket>((resolve) => {
      client.once('upgrade', (response) => resolve(response.socket))
    })
    try {
      await once(client, 'message')
      const replies: string[] = []
      const answered = new Promise<void>((resolve) => {
        client.on('message', (raw) => {
          const message: unknown = JSON.parse(String(raw))
          if (message && typeof message === 'object' && 'id' in message) {
            replies.push(String(message.id))
          }
          if (replies.length === 2) resolve()
        })
      })
      // One write, the way the renderer flushes the requests it queued before the socket opened.
      const socket = await upgraded
      socket.cork()
      client.send(
        JSON.stringify({ id: 'auth', method: 'auth.status', params: { provider: 'claude-code' } }),
      )
      client.send(JSON.stringify({ id: 'projects', method: 'projects.list', params: {} }))
      socket.uncork()
      await answered
      // A provider read can load an adapter synchronously; the project list must not wait for it.
      expect(state.handled).toEqual(['projects.list', 'auth.status(claude-code)'])
      expect(replies).toEqual(['projects', 'auth'])
    } finally {
      client.terminate()
    }
  })
})

describe('checkpoint restores across clients', () => {
  async function connect(port: number) {
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    const messages: unknown[] = []
    client.on('message', (message) => messages.push(JSON.parse(String(message))))
    await once(client, 'message')
    return { client, messages }
  }

  it.each([
    { method: 'thread.restore', params: { threadId: 't', checkpointId: 7 } },
    { method: 'thread.undoRestore', params: { threadId: 't', undo: 'undo-token' } },
  ])('tells every client to reload the chat after $method', async ({ method, params }) => {
    const { port } = await listen()
    const restorer = await connect(port)
    const viewer = await connect(port)
    try {
      restorer.client.send(JSON.stringify({ id: 'restore', method, params }))
      await vi.waitFor(() =>
        expect(viewer.messages).toContainEqual(
          expect.objectContaining({
            channel: 'providerHistory.changed',
            data: { threadIds: ['t'] },
          }),
        ),
      )
    } finally {
      restorer.client.terminate()
      viewer.client.terminate()
    }
  })

  it('resets an incremental history read whose cursor saw removed events', async () => {
    state.historyRewritten = true
    const page = { olderCursor: 'older', snapshotSeq: 100 }
    state.historyPage.mockResolvedValue({ events: [], page })
    const { port } = await listen()
    const reader = await connect(port)
    try {
      reader.client.send(
        JSON.stringify({
          id: 'history',
          method: 'thread.history',
          params: { threadId: 't', afterSeq: 120 },
        }),
      )
      await vi.waitFor(() => expect(reader.messages).toHaveLength(2))
      expect(reader.messages[1]).toMatchObject({ id: 'history', result: { reset: true, page } })
      expect(state.historyReads).toEqual([])
    } finally {
      reader.client.terminate()
    }
  })
})

describe('native subagent transcript route', () => {
  it('validates the request and reads saved items without starting background provider probes', async () => {
    const items = [
      {
        id: 'prompt',
        turnId: 'child',
        type: 'message',
        role: 'user',
        text: 'Inspect the project',
        status: 'completed',
        createdAt: 1,
      },
    ]
    state.subagentTranscript.mockResolvedValue(items)
    const { port } = await listen()
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    try {
      await once(client, 'message')
      for (const params of [
        { threadId: 'parent', itemId: '' },
        { threadId: 'parent', itemId: 'call' },
      ]) {
        const reply = once(client, 'message')
        client.send(JSON.stringify({ id: 'child', method: 'thread.subagentTranscript', params }))
        const [message] = await reply
        expect(JSON.parse(String(message))).toMatchObject(
          params.itemId ? { result: { items } } : { error: { code: 'bad_request' } },
        )
      }
      expect(state.subagentTranscript).toHaveBeenCalledExactlyOnceWith('parent', 'call')
      expect(state.prewarmed).toBe(0)
      expect(state.recovered).toBe(0)
      expect(state.historyLoads).toEqual([])
      await askForProjects(port)
      expect(state.historySources).toHaveLength(1)
    } finally {
      client.terminate()
    }
  })

  it('sends only the newest 400 items and counts the rest', async () => {
    const items = Array.from({ length: 1_000 }, (_, index) => ({
      id: `step-${index}`,
      turnId: 'child',
      type: 'message',
      role: 'assistant',
      text: `Step ${index}`,
      status: 'completed',
      createdAt: index,
    }))
    state.subagentTranscript.mockResolvedValue(items)
    const { port } = await listen()
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    try {
      await once(client, 'message')
      const reply = once(client, 'message')
      client.send(
        JSON.stringify({
          id: 'long',
          method: 'thread.subagentTranscript',
          params: { threadId: 'parent', itemId: 'call' },
        }),
      )
      const { result } = JSON.parse(String((await reply)[0])) as {
        result: { items: Array<{ id: string }>; omitted?: number }
      }
      expect(result.omitted).toBe(600)
      expect(result.items).toHaveLength(400)
      expect(result.items[0]?.id).toBe('step-600')
      expect(result.items.at(-1)?.id).toBe('step-999')
      expect(items).toHaveLength(1_000)
    } finally {
      client.terminate()
    }
  })
})

describe('chat deletes', () => {
  async function request(port: number, method: string, params: unknown) {
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    try {
      await once(client, 'message')
      const reply = once(client, 'message')
      client.send(JSON.stringify({ id: 'delete', method, params }))
      const [message] = await reply
      return JSON.parse(String(message)) as unknown
    } finally {
      client.terminate()
    }
  }

  it('stops a chat, then deletes it with its provider session kept out of history imports', async () => {
    // A plain deleteThread leaves the saved session importable, and the next
    // history scan brings the deleted chat back as a new one.
    state.threads.set('t', { projectPath: '/project', provider: 'claude-code' })
    const { port } = await listen()
    expect(await request(port, 'thread.delete', { threadId: 't' })).toEqual({
      id: 'delete',
      result: {},
    })
    const calls = state.handled.filter((entry) => /^(orchestrator|store)\./.test(entry))
    expect(calls).toEqual([
      'orchestrator.close(t)',
      'store.beginThreadDelete(t, {"keepSessionOut":true})',
      'orchestrator.forgetDeletedThread(t)',
    ])
    // By the reply the store was asked to remove the chat's rows.
    expect(
      state.deletesFinished.some((handled) =>
        handled.includes('orchestrator.forgetDeletedThread(t)'),
      ),
    ).toBe(true)
  })

  it('deletes nothing when the running chat’s agent could not be stopped', async () => {
    // A chat the user can no longer see must not keep working: the delete stops it first,
    // and when that fails the chat stays (the window brings its row back and says so).
    state.threads.set('t', { projectPath: '/project', provider: 'claude-code' })
    state.closeError = new Error('agent did not exit')
    const { port } = await listen()
    expect(await request(port, 'thread.delete', { threadId: 't' })).toMatchObject({
      id: 'delete',
      error: { message: expect.stringContaining('agent did not exit') },
    })
    const calls = state.handled.filter((entry) => /^(orchestrator|store)\./.test(entry))
    expect(calls).toEqual(['orchestrator.close(t)'])
  })

  it('answers a delete without waiting for the rows of the chat', async () => {
    // The rows of a chat of some gigabytes go for minutes. A window that waits two minutes for
    // its answer brings the chat back, says that the delete failed, and connects anew.
    state.threads.set('t', { projectPath: '/project', provider: 'claude-code' })
    state.finishDeletes = new Promise(() => {})
    const { port } = await listen()
    expect(await request(port, 'thread.delete', { threadId: 't' })).toEqual({
      id: 'delete',
      result: {},
    })
    expect(state.deletesFinished.at(-1)).toContain('orchestrator.forgetDeletedThread(t)')
  })

  it('answers a delete as done once the chat is hidden, even when removing its rows fails', async () => {
    // The chat is gone for every reader after the hide; the rows are under a durable
    // mark and go at the next delete or start. Reporting a failure would ask for a
    // retry on a chat the user no longer has.
    state.threads.set('t', { projectPath: '/project', provider: 'claude-code' })
    state.finishDeletesError = new Error('database or disk is full')
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { port } = await listen()
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    const messages: unknown[] = []
    client.on('message', (message) => messages.push(JSON.parse(String(message))))
    try {
      await once(client, 'message')
      client.send(
        JSON.stringify({ id: 'delete', method: 'thread.delete', params: { threadId: 't' } }),
      )
      await vi.waitFor(() => expect(messages).toContainEqual({ id: 'delete', result: {} }))
      await vi.waitFor(() =>
        expect(messages).toContainEqual(
          expect.objectContaining({ channel: 'projects.changed', data: {} }),
        ),
      )
      expect(state.handled.filter((entry) => entry.startsWith('store.beginThreadDelete'))).toEqual([
        'store.beginThreadDelete(t, {"keepSessionOut":true})',
      ])
      expect(logged).toHaveBeenCalledWith(expect.stringContaining('database or disk is full'))
    } finally {
      client.terminate()
      logged.mockRestore()
    }
  })
})

describe('feedback routes', () => {
  async function ask(port: number, method: string, params: unknown) {
    const client = new WebSocket(`ws://127.0.0.1:${port}`)
    try {
      await once(client, 'message')
      const reply = once(client, 'message')
      client.send(JSON.stringify({ id: 'feedback', method, params }))
      const [message] = await reply
      return JSON.parse(String(message)) as unknown
    } finally {
      client.terminate()
    }
  }
  const draft = {
    kind: 'idea',
    message: 'A darker sidebar would be nice.',
    includeError: false,
    includeDiagnostics: false,
    context: { source: 'command_palette' },
  }

  it('reports a build without an inbox key as disabled', async () => {
    const { port } = await listen()
    expect(await ask(port, 'feedback.status', {})).toEqual({
      id: 'feedback',
      result: { enabled: false, reason: 'not_configured' },
    })
    expect(
      await ask(port, 'feedback.submit', { ...draft, submissionId: crypto.randomUUID() }),
    ).toMatchObject({ result: { ok: false, code: 'not_configured' } })
  })

  it('previews a configured draft without the key and refuses oversize text', async () => {
    running = startServer({
      port: 0,
      feedback: { endpoint: { url: 'https://feedback.test/api/feedback', key: 'fb_test_000' } },
    })
    const listener = state.servers.at(-1)!
    await once(listener, 'listening')
    const address = listener.address()
    if (!address || typeof address === 'string') throw new Error('Missing listener address')
    const preview = await ask(address.port, 'feedback.preview', draft)
    expect(preview).toEqual({
      id: 'feedback',
      result: {
        payload: JSON.stringify(
          { kind: 'idea', message: draft.message, metadata: { app: 'TasteCode' } },
          null,
          2,
        ),
        redactions: 0,
      },
    })
    expect(JSON.stringify(preview)).not.toContain('fb_test_000')
    expect(
      await ask(address.port, 'feedback.preview', { ...draft, message: 'x'.repeat(4001) }),
    ).toMatchObject({ error: { code: 'bad_request' } })
  })
})

describe('phone links', () => {
  beforeAll(async () => {
    const { ComputerUseBroker } = await import('./computer-use/broker.js')
    state.computerUse = new ComputerUseBroker(
      {
        turnOf: () => 'turn',
        record: () => {},
        interrupt: async () => {},
        enabled: () => true,
        setEnabled: () => {},
        changed: () => {},
      },
      undefined,
    )
  })

  /** A local client; with `windowToken`, the app's own window, which presents it. */
  async function desktopClient(port: number, windowToken?: string) {
    const client = windowToken
      ? new WebSocket(`ws://127.0.0.1:${port}`, ['tastecode', `tastecode.${windowToken}`], {
          origin: 'file://',
        })
      : new WebSocket(`ws://127.0.0.1:${port}`)
    const messages: Array<Record<string, unknown>> = []
    client.on('message', (message) => messages.push(JSON.parse(String(message))))
    await once(client, 'message')
    return { client, messages }
  }

  async function phoneLink(port: number, serverKey: string, hello: Record<string, unknown>) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/link`)
    await once(socket, 'open')
    const initiator = new NoiseInitiator({
      staticKey: generateNoiseKeyPair(),
      remoteStaticKey: Buffer.from(serverKey, 'base64url'),
    })
    const frames: Array<Record<string, unknown>> = []
    // The welcome frame follows the handshake reply at once, so one listener reads both.
    const handshake = new Promise<{ payload: Buffer; session: NoiseSession }>((resolve) => {
      let session: NoiseSession | undefined
      let accepted = false
      socket.on('message', (data: Buffer) => {
        if (!session) {
          const read = initiator.readMessage2(data)
          expect(read.payload.length).toBe(0)
          session = read.session
          socket.send(session.send.encrypt(Buffer.from(JSON.stringify(hello))))
          return
        }
        const payload = session.receive.decrypt(data)
        if (accepted) frames.push(JSON.parse(payload.toString()))
        else {
          accepted = true
          resolve({ payload, session })
        }
      })
    })
    socket.send(initiator.writeMessage1(Buffer.alloc(0)))
    const { payload, session } = await handshake
    return { answer: JSON.parse(payload.toString()), socket, session, frames }
  }

  function send(link: { socket: WebSocket; session: NoiseSession }, frame: unknown) {
    link.socket.send(link.session.send.encrypt(Buffer.from(JSON.stringify(frame))))
  }

  async function freePort(): Promise<number> {
    const probe = createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
    const address = probe.address()
    await new Promise((resolve) => probe.close(resolve))
    if (!address || typeof address === 'string') throw new Error('Missing probe address')
    return address.port
  }

  function tcpConnect(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: '127.0.0.1', port })
      socket.once('connect', () => {
        socket.destroy()
        resolve()
      })
      socket.once('error', reject)
    })
  }

  it('keeps the phone port closed in a build without phone access, even if left on', async () => {
    const phonePort = await freePort()
    vi.stubEnv('HARNESS_PHONE_PORT', String(phonePort))
    vi.stubEnv('HARNESS_PHONE_ACCESS', '')
    // What an earlier dev build left behind.
    state.phoneAccessState = JSON.stringify({ enabled: true, devices: [] })
    const listenCalls = vi.spyOn(Server.prototype, 'listen')
    const { port } = await listen()
    const desktop = await desktopClient(port)
    try {
      const requests = [
        ['status', 'phone.status', {}],
        ['on', 'phone.setEnabled', { enabled: true }],
        ['pair', 'phone.startPairing', {}],
        ['off', 'phone.setEnabled', { enabled: false }],
      ] as const
      for (const [id, method, params] of requests) {
        desktop.client.send(JSON.stringify({ id, method, params }))
      }
      const replies = () => desktop.messages.filter((message) => 'id' in message)
      await vi.waitFor(() => expect(replies()).toHaveLength(requests.length))
      const answers = Object.fromEntries(replies().map((reply) => [reply['id'], reply]))
      expect(answers['status']).toMatchObject({
        result: { available: false, enabled: false, listening: false, addresses: [] },
      })
      expect(answers['on']).toMatchObject({ error: { message: PHONE_ACCESS_UNAVAILABLE } })
      expect(answers['pair']).toMatchObject({ error: { message: PHONE_ACCESS_UNAVAILABLE } })
      expect(answers['off']).toMatchObject({ result: { available: false, listening: false } })
      expect(JSON.parse(state.phoneAccessState ?? '')).toMatchObject({ enabled: false })

      // Nothing was asked to listen on the phone port, and nothing answers there.
      expect(listenCalls.mock.calls.filter(([first]) => first === phonePort)).toEqual([])
      await expect(tcpConnect(phonePort)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
      // No phone link key was made either.
      expect(state.credentials.size).toBe(0)
    } finally {
      listenCalls.mockRestore()
      desktop.client.terminate()
    }
  }, 15_000)

  it('serves a paired phone the desktop protocol, limited to what a phone may do', async () => {
    vi.stubEnv('HARNESS_PHONE_PORT', '0')
    vi.stubEnv('HARNESS_PHONE_ACCESS', '1')
    const { port } = await listen()
    const desktop = await desktopClient(port)
    try {
      desktop.client.send(JSON.stringify({ id: 'pair', method: 'phone.startPairing', params: {} }))
      await vi.waitFor(() =>
        expect(desktop.messages.find((message) => message['id'] === 'pair')).toBeDefined(),
      )
      const reply = desktop.messages.find((message) => message['id'] === 'pair') as {
        result: { status: { port: number }; pairing: { uri: string } }
      }
      const encoded = new URL(reply.result.pairing.uri).searchParams.get('p') ?? ''
      const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString()) as {
        key: string
        secret: string
      }
      expect([...state.credentials.keys()]).toEqual([
        expect.stringMatching(/^phone-link\.server-key\.[0-9a-f]{12}$/),
      ])

      const phone = await phoneLink(reply.result.status.port, payload.key, {
        v: 1,
        name: 'iPhone',
        pair: payload.secret,
      })
      expect(phone.answer).toMatchObject({ ok: true })
      await vi.waitFor(() => expect(phone.frames[0]).toMatchObject({ channel: 'server.welcome' }))
      await vi.waitFor(() =>
        expect(desktop.messages).toContainEqual(
          expect.objectContaining({
            channel: 'phone.changed',
            data: expect.objectContaining({
              devices: [expect.objectContaining({ name: 'iPhone', connected: true })],
            }),
          }),
        ),
      )

      send(phone, { id: 'info', method: 'system.info', params: {} })
      send(phone, { id: 'shell', method: 'terminal.close', params: { terminalId: 't' } })
      send(phone, { id: 'pair', method: 'phone.startPairing', params: {} })
      send(phone, {
        id: 'path',
        method: 'providers.updateExecutablePath',
        params: { source: 'codex', path: process.execPath },
      })
      send(phone, { id: 'rename', method: 'thread.rename', params: { threadId: 't', title: 'x' } })
      await vi.waitFor(() => expect(phone.frames.filter((frame) => 'id' in frame)).toHaveLength(5))
      const answers = Object.fromEntries(
        phone.frames.filter((frame) => 'id' in frame).map((frame) => [frame['id'], frame]),
      )
      expect(answers['info']).toMatchObject({ result: { protocolVersion: expect.any(Number) } })
      expect(answers['shell']).toMatchObject({ error: { code: 'forbidden' } })
      expect(answers['pair']).toMatchObject({ error: { code: 'forbidden' } })
      expect(answers['path']).toMatchObject({ error: { code: 'forbidden' } })
      expect(answers['rename']).toMatchObject({ result: {} })
      expect(state.renamed).toEqual(['t'])
      // The desktop's list follows what the phone changed.
      await vi.waitFor(() =>
        expect(desktop.messages).toContainEqual(
          expect.objectContaining({ channel: 'projects.changed', data: {} }),
        ),
      )
      expect(phone.frames.some((frame) => frame['channel'] === 'phone.changed')).toBe(false)
      phone.socket.terminate()
    } finally {
      desktop.client.terminate()
    }
  })

  it('lets only the desktop allow computer use; a phone may say no, and its messages take back an allow', async () => {
    vi.stubEnv('HARNESS_PHONE_PORT', '0')
    vi.stubEnv('HARNESS_PHONE_ACCESS', '1')
    const { port } = await listen(undefined, 'window-a')
    const desktop = await desktopClient(port, 'window-a')
    try {
      desktop.client.send(JSON.stringify({ id: 'pair', method: 'phone.startPairing', params: {} }))
      await vi.waitFor(() =>
        expect(desktop.messages.find((message) => message['id'] === 'pair')).toBeDefined(),
      )
      const reply = desktop.messages.find((message) => message['id'] === 'pair') as {
        result: { status: { port: number }; pairing: { uri: string } }
      }
      const encoded = new URL(reply.result.pairing.uri).searchParams.get('p') ?? ''
      const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString()) as {
        key: string
        secret: string
      }
      const phone = await phoneLink(reply.result.status.port, payload.key, {
        v: 1,
        name: 'iPhone',
        pair: payload.secret,
      })
      await vi.waitFor(() => expect(phone.frames[0]).toMatchObject({ channel: 'server.welcome' }))

      const answer = (id: string, approvalId: string, decision: string) => ({
        id,
        method: 'thread.respondToApproval',
        params: { threadId: 't', approvalId, decision },
      })
      send(phone, answer('allow', 'computer-use-1', 'approve'))
      send(phone, answer('always', 'computer-use-1', 'approve-session'))
      send(phone, answer('deny', 'computer-use-1', 'deny'))
      send(phone, answer('stop', 'computer-use-1', 'abort'))
      send(phone, answer('agent', 'codex-approval-1', 'approve'))
      send(phone, {
        id: 'send',
        method: 'thread.sendTurn',
        params: { threadId: 't', text: 'go on' },
      })
      await vi.waitFor(() => expect(phone.frames.filter((frame) => 'id' in frame)).toHaveLength(6))
      const answers = Object.fromEntries(
        phone.frames.filter((frame) => 'id' in frame).map((frame) => [frame['id'], frame]),
      )
      expect(answers['allow']).toMatchObject({
        error: { code: 'forbidden', message: 'Computer use can only be allowed on the computer.' },
      })
      expect(answers['always']).toMatchObject({ error: { code: 'forbidden' } })
      expect(answers['deny']).toMatchObject({ result: {} })
      expect(answers['stop']).toMatchObject({ result: {} })
      // The agent's own approvals stay the phone's to answer.
      expect(answers['agent']).toMatchObject({ result: {} })
      expect(answers['send']).toMatchObject({ result: {} })
      expect(state.handled).toEqual(
        expect.arrayContaining([
          'respondToApproval(t, computer-use-1, approve, phone)',
          'respondToApproval(t, computer-use-1, approve-session, phone)',
          'withdrawComputerUse(t)',
        ]),
      )

      desktop.client.send(JSON.stringify(answer('desk', 'computer-use-1', 'approve')))
      await vi.waitFor(() =>
        expect(desktop.messages.find((message) => message['id'] === 'desk')).toMatchObject({
          result: {},
        }),
      )
      expect(state.handled).toContain('respondToApproval(t, computer-use-1, approve, desktop)')
      // A phone's yes to the agent's own approval is the phone's doing: the chat's computer-use
      // permission goes before the answer reaches the agent.
      const before = (line: string) => state.handled[state.handled.indexOf(line) - 1]
      expect(before('respondToApproval(t, codex-approval-1, approve, phone)')).toBe(
        'withdrawComputerUse(t)',
      )
      // Its no or stop to the computer-use ask itself is that ask's answer and withdraws nothing.
      expect(before('respondToApproval(t, computer-use-1, deny, phone)')).not.toBe(
        'withdrawComputerUse(t)',
      )
      // Only what a phone sends takes an allow back: its answer to the agent, and its prompt.
      expect(state.handled.filter((line) => line.startsWith('withdraw'))).toHaveLength(2)
      expect(state.origins).toEqual(['submitTurn(t, phone)'])

      // A phone's steer and answer reach the orchestrator as the phone's, which takes back
      // computer use there; computer use's own methods are not the phone's at all.
      send(phone, {
        id: 'steer',
        method: 'thread.steerQueuedTurn',
        params: { threadId: 't', queuedTurnId: 'q1' },
      })
      send(phone, {
        id: 'input',
        method: 'thread.respondToUserInput',
        params: { threadId: 't', requestId: 'r1', answers: { a: ['b'] } },
      })
      send(phone, { id: 'cu-status', method: 'computerUse.status', params: {} })
      send(phone, { id: 'cu-on', method: 'computerUse.setEnabled', params: { enabled: true } })
      send(phone, { id: 'cu-stop', method: 'computerUse.stop', params: {} })
      await vi.waitFor(() => expect(phone.frames.filter((frame) => 'id' in frame)).toHaveLength(11))
      const more = Object.fromEntries(
        phone.frames.filter((frame) => 'id' in frame).map((frame) => [frame['id'], frame]),
      )
      expect(state.handled).toEqual(
        expect.arrayContaining([
          'steerQueuedTurn(t, q1, phone)',
          'respondToUserInput(t, r1, phone)',
        ]),
      )
      for (const id of ['cu-status', 'cu-on', 'cu-stop']) {
        expect(more[id]).toMatchObject({ error: { code: 'forbidden' } })
      }
      expect(state.handled).not.toContain('setComputerUseEnabled(true)')
      expect(before('steerQueuedTurn(t, q1, phone)')).toBe('withdrawComputerUse(t)')
      expect(before('respondToUserInput(t, r1, phone)')).toBe('withdrawComputerUse(t)')

      // A phone that changes the chat's provider, settings or access mode takes its "Always"
      // back first; reading the chat takes nothing.
      state.threads.set('t', { projectPath: '/p', provider: 'codex' })
      const withdrawn = () => state.handled.filter((line) => line.startsWith('withdraw')).length
      const earlier = withdrawn()
      send(phone, { id: 'read', method: 'thread.settings', params: { threadId: 't' } })
      await vi.waitFor(() => expect(phone.frames.filter((frame) => 'id' in frame)).toHaveLength(12))
      expect(withdrawn()).toBe(earlier)
      send(phone, {
        id: 'provider',
        method: 'thread.changeProvider',
        params: { threadId: 't', provider: 'claude-code' },
      })
      await vi.waitFor(() => expect(phone.frames.filter((frame) => 'id' in frame)).toHaveLength(13))
      expect(before('changeProvider(t)')).toBe('withdrawComputerUse(t)')
      send(phone, { id: 'settings', method: 'thread.setSettings', params: { threadId: 't' } })
      send(phone, {
        id: 'mode',
        method: 'thread.setApproval',
        params: { threadId: 't', approval: 'full' },
      })
      await vi.waitFor(() => expect(phone.frames.filter((frame) => 'id' in frame)).toHaveLength(15))
      expect(withdrawn()).toBe(earlier + 3)

      // The proven window may turn it on.
      desktop.client.send(
        JSON.stringify({
          id: 'desk-on',
          method: 'computerUse.setEnabled',
          params: { enabled: true },
        }),
      )
      await vi.waitFor(() =>
        expect(desktop.messages.find((message) => message['id'] === 'desk-on')).toMatchObject({
          result: { enabled: true },
        }),
      )
      phone.socket.terminate()
    } finally {
      desktop.client.terminate()
    }
  })

  it('counts a local client without the window token as not the desktop: no allow, no setting', async () => {
    // As under `pnpm dev`, or a headless server: no window token exists.
    const { port } = await listen()
    const local = await desktopClient(port)
    try {
      const call = (id: string, method: string, params: Record<string, unknown>) =>
        local.client.send(JSON.stringify({ id, method, params }))
      call('allow', 'thread.respondToApproval', {
        threadId: 't',
        approvalId: 'computer-use-1',
        decision: 'approve',
      })
      call('always', 'thread.respondToApproval', {
        threadId: 't',
        approvalId: 'computer-use-1',
        decision: 'approve-session',
      })
      call('on', 'computerUse.setEnabled', { enabled: true })
      call('send', 'thread.sendTurn', { threadId: 't', text: 'hi' })
      await vi.waitFor(() =>
        expect(local.messages.filter((message) => 'id' in message)).toHaveLength(4),
      )
      const replies = Object.fromEntries(
        local.messages.filter((message) => 'id' in message).map((m) => [m['id'], m]),
      )
      for (const id of ['allow', 'always', 'on']) {
        expect(replies[id]).toMatchObject({
          error: {
            code: 'forbidden',
            message: 'Computer use can only be allowed on the computer.',
          },
        })
      }
      expect(state.handled).toEqual(
        expect.arrayContaining([
          'respondToApproval(t, computer-use-1, approve, unknown)',
          'respondToApproval(t, computer-use-1, approve-session, unknown)',
          'withdrawComputerUse(t)',
        ]),
      )
      expect(state.handled).not.toContain('setComputerUseEnabled(true)')
      expect(state.origins).toEqual(['submitTurn(t, unknown)'])
    } finally {
      local.client.terminate()
    }
    // Its socket closing stops nothing: it was never the window.
    await vi.waitFor(() => expect(local.client.readyState).toBe(WebSocket.CLOSED))
    expect(state.handled.filter((line) => line.startsWith('stopComputerUse'))).toEqual([])
  })

  it("lets only the app's own window make, change, run or remove a schedule", async () => {
    vi.stubEnv('HARNESS_PHONE_PORT', '0')
    vi.stubEnv('HARNESS_PHONE_ACCESS', '1')
    const { port } = await listen(undefined, 'window-s')
    const desktop = await desktopClient(port, 'window-s')
    try {
      desktop.client.send(JSON.stringify({ id: 'pair', method: 'phone.startPairing', params: {} }))
      await vi.waitFor(() =>
        expect(desktop.messages.find((message) => message['id'] === 'pair')).toBeDefined(),
      )
      const reply = desktop.messages.find((message) => message['id'] === 'pair') as {
        result: { status: { port: number }; pairing: { uri: string } }
      }
      const encoded = new URL(reply.result.pairing.uri).searchParams.get('p') ?? ''
      const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString()) as {
        key: string
        secret: string
      }
      const phone = await phoneLink(reply.result.status.port, payload.key, {
        v: 1,
        name: 'iPhone',
        pair: payload.secret,
      })
      await vi.waitFor(() => expect(phone.frames[0]).toMatchObject({ channel: 'server.welcome' }))

      const setup = {
        projectPath: '/p',
        name: 'Nightly',
        prompt: 'Run the tests.',
        provider: 'codex',
        approval: 'full',
        rule: { kind: 'daily', time: '09:00' },
      }
      const writes = [
        ['save', 'schedules.save', { setup, confirmFullAccess: true }],
        ['pause', 'schedules.setPaused', { id: 's', paused: false }],
        ['run', 'schedules.runNow', { id: 's' }],
        ['remove', 'schedules.remove', { id: 's' }],
        ['continue', 'schedules.continueRun', { id: 's' }],
        ['end', 'schedules.endRun', { id: 's' }],
        ['webhook', 'schedules.webhook', { id: 's' }],
        ['list', 'schedules.list', {}],
      ] as const
      for (const [id, method, params] of writes) send(phone, { id, method, params })
      await vi.waitFor(() => expect(phone.frames.filter((frame) => 'id' in frame)).toHaveLength(8))
      for (const frame of phone.frames.filter((one) => 'id' in one)) {
        expect(frame).toMatchObject({ error: { code: 'forbidden' } })
      }

      // The window itself may.
      desktop.client.send(
        JSON.stringify({
          id: 'desk-save',
          method: 'schedules.save',
          params: { setup, confirmFullAccess: true },
        }),
      )
      await vi.waitFor(() =>
        expect(desktop.messages.find((message) => message['id'] === 'desk-save')).toMatchObject({
          result: { name: 'Nightly', approval: 'full' },
        }),
      )
      phone.socket.terminate()
    } finally {
      desktop.client.terminate()
    }
  })

  it('starts a schedule from its webhook address, which only the window is told', async () => {
    const { port } = await listen(undefined, 'window-h')
    const desktop = await desktopClient(port, 'window-h')
    try {
      const ask = async (id: string, method: string, params: object) => {
        desktop.client.send(JSON.stringify({ id, method, params }))
        await vi.waitFor(() =>
          expect(desktop.messages.find((message) => message['id'] === id)).toBeDefined(),
        )
        return (desktop.messages.find((message) => message['id'] === id) as { result: unknown })
          .result
      }
      const saved = (await ask('save', 'schedules.save', {
        setup: {
          projectPath: '/not-in-the-list',
          name: 'On push',
          prompt: 'Look at the push.',
          provider: 'codex',
          approval: 'ask',
          rule: { kind: 'webhook' },
        },
      })) as { id: string }
      const { url } = (await ask('hook', 'schedules.webhook', { id: saved.id })) as { url: string }
      expect(url).toMatch(
        new RegExp(`^http://127\\.0\\.0\\.1:${port}/hooks/${saved.id}/[\\w-]{32}$`),
      )
      const secret = url.split('/').at(-1)!
      const wrong = url.replace(secret, 'x'.repeat(secret.length))
      expect((await fetch(wrong, { method: 'POST' })).status).toBe(404)
      expect(
        (await fetch(url, { method: 'POST', headers: { origin: 'https://a.test' } })).status,
      ).toBe(403)
      expect((await fetch(url, { method: 'POST', body: '{"ref":"main"}' })).status).toBe(202)
      // Its project is not in the list, so the run says that instead of starting an agent.
      await vi.waitFor(() =>
        expect(
          desktop.messages.some(
            (message) =>
              message['channel'] === 'schedules.changed' &&
              JSON.stringify(message).includes('"reason":"folderMissing"'),
          ),
        ).toBe(true),
      )
      // No push carried the secret.
      const pushed = desktop.messages.filter((message) => 'channel' in message)
      expect(JSON.stringify(pushed)).not.toContain(secret)
    } finally {
      desktop.client.terminate()
    }
  })

  it('refuses schedule changes from a local client without the window token', async () => {
    // As under `pnpm dev`, a headless server, or a process on this computer (an agent's shell).
    const { port } = await listen()
    const local = await desktopClient(port)
    try {
      const setup = {
        projectPath: '/p',
        name: 'Nightly',
        prompt: 'Run the tests.',
        provider: 'codex',
        approval: 'ask',
        rule: { kind: 'daily', time: '09:00' },
      }
      const calls = [
        ['save', 'schedules.save', { setup }],
        ['pause', 'schedules.setPaused', { id: 's', paused: true }],
        ['run', 'schedules.runNow', { id: 's' }],
        ['remove', 'schedules.remove', { id: 's' }],
        ['continue', 'schedules.continueRun', { id: 's' }],
        ['end', 'schedules.endRun', { id: 's' }],
        ['webhook', 'schedules.webhook', { id: 's' }],
        ['list', 'schedules.list', {}],
      ] as const
      for (const [id, method, params] of calls) {
        local.client.send(JSON.stringify({ id, method, params }))
      }
      await vi.waitFor(() =>
        expect(local.messages.filter((message) => 'id' in message)).toHaveLength(8),
      )
      const replies = Object.fromEntries(
        local.messages.filter((message) => 'id' in message).map((m) => [m['id'], m]),
      )
      for (const id of ['save', 'pause', 'run', 'remove', 'continue', 'end', 'webhook']) {
        expect(replies[id]).toMatchObject({
          error: {
            code: 'forbidden',
            message: 'Schedules can be made and changed only in the app’s own window.',
          },
        })
      }
      // Reading them is not a change.
      expect(replies['list']).toMatchObject({ result: { schedules: [] } })
    } finally {
      local.client.terminate()
    }
  })

  it('stops computer use when the last proven window disconnects', async () => {
    const { port } = await listen(undefined, 'window-b')
    const first = await desktopClient(port, 'window-b')
    const second = await desktopClient(port, 'window-b')
    first.client.close()
    await once(first.client, 'close')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(state.handled.filter((line) => line.startsWith('stopComputerUse'))).toEqual([])
    second.client.terminate()
    await vi.waitFor(() =>
      expect(state.handled.filter((line) => line.startsWith('stopComputerUse'))).toEqual([
        'stopComputerUse()',
      ]),
    )
    // The desktop process's own stop (its key, its main window closing) needs no window.
    running!.stopComputerUse()
    expect(state.handled.filter((line) => line.startsWith('stopComputerUse'))).toHaveLength(2)
  })

  it('keeps one setup per chat that the phone and the desktop both follow', async () => {
    vi.stubEnv('HARNESS_PHONE_PORT', '0')
    vi.stubEnv('HARNESS_PHONE_ACCESS', '1')
    state.threads.set('t', { projectPath: '/p', provider: 'codex' })
    const { port } = await listen()
    const desktop = await desktopClient(port)
    try {
      desktop.client.send(JSON.stringify({ id: 'pair', method: 'phone.startPairing', params: {} }))
      await vi.waitFor(() =>
        expect(desktop.messages.find((message) => message['id'] === 'pair')).toBeDefined(),
      )
      const reply = desktop.messages.find((message) => message['id'] === 'pair') as {
        result: { status: { port: number }; pairing: { uri: string } }
      }
      const encoded = new URL(reply.result.pairing.uri).searchParams.get('p') ?? ''
      const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString()) as {
        key: string
        secret: string
      }
      const phone = await phoneLink(reply.result.status.port, payload.key, {
        v: 1,
        name: 'iPhone',
        pair: payload.secret,
      })
      await vi.waitFor(() => expect(phone.frames[0]).toMatchObject({ channel: 'server.welcome' }))
      const pushes = (messages: Array<Record<string, unknown>>) =>
        messages.filter((message) => message['channel'] === 'thread.settings')

      // The phone picks a model; the desktop is told.
      send(phone, {
        id: 'set',
        method: 'thread.setSettings',
        params: { threadId: 't', model: 'gpt-5.5', effort: 'high' },
      })
      await vi.waitFor(() =>
        expect(pushes(desktop.messages).at(-1)).toMatchObject({
          data: { threadId: 't', settings: { model: 'gpt-5.5', effort: 'high' } },
        }),
      )
      // The desktop changes the access level; the phone is told.
      desktop.client.send(
        JSON.stringify({
          id: 'access',
          method: 'thread.setApproval',
          params: { threadId: 't', approval: 'auto' },
        }),
      )
      await vi.waitFor(() =>
        expect(pushes(phone.frames).at(-1)).toMatchObject({
          data: { threadId: 't', settings: { model: 'gpt-5.5', effort: 'high', approval: 'auto' } },
        }),
      )
      // A turn sent with another setup moves the shared one; the same setup again says nothing.
      const before = pushes(phone.frames).length
      desktop.client.send(
        JSON.stringify({
          id: 'turn',
          method: 'thread.sendTurn',
          params: { threadId: 't', text: 'hi', model: 'gpt-5.5-mini' },
        }),
      )
      await vi.waitFor(() =>
        expect(pushes(phone.frames).at(-1)).toMatchObject({
          data: { settings: { model: 'gpt-5.5-mini', approval: 'auto' } },
        }),
      )
      expect(pushes(phone.frames).at(-1)?.['data']).not.toHaveProperty('settings.effort')
      send(phone, {
        id: 'again',
        method: 'thread.sendTurn',
        params: { threadId: 't', text: 'again', model: 'gpt-5.5-mini' },
      })
      send(phone, { id: 'read', method: 'thread.settings', params: { threadId: 't' } })
      await vi.waitFor(() =>
        expect(phone.frames.find((frame) => frame['id'] === 'read')).toMatchObject({
          result: { model: 'gpt-5.5-mini', approval: 'auto' },
        }),
      )
      expect(pushes(phone.frames)).toHaveLength(before + 1)

      // The desktop's hidden models reach the phone, which may read but not change them.
      desktop.client.send(
        JSON.stringify({
          id: 'hide',
          method: 'models.setHidden',
          params: { keys: ['codex:gpt-5.4', 'codex:gpt-5.4'] },
        }),
      )
      await vi.waitFor(() =>
        expect(phone.frames).toContainEqual(
          expect.objectContaining({ channel: 'models.hidden', data: { keys: ['codex:gpt-5.4'] } }),
        ),
      )
      send(phone, { id: 'unhide', method: 'models.setHidden', params: { keys: [] } })
      send(phone, { id: 'hidden', method: 'models.hidden', params: {} })
      await vi.waitFor(() =>
        expect(phone.frames.find((frame) => frame['id'] === 'hidden')).toMatchObject({
          result: { keys: ['codex:gpt-5.4'] },
        }),
      )
      expect(phone.frames.find((frame) => frame['id'] === 'unhide')).toMatchObject({
        error: { code: 'forbidden' },
      })

      // So do the providers the desktop added; the phone reads them, never sets them.
      send(phone, { id: 'no-roster', method: 'providers.roster', params: {} })
      await vi.waitFor(() =>
        expect(phone.frames.find((frame) => frame['id'] === 'no-roster')).toMatchObject({
          result: { keys: null },
        }),
      )
      desktop.client.send(
        JSON.stringify({
          id: 'roster',
          method: 'providers.setRoster',
          params: { keys: ['codex', 'acp:kimi', 'codex'] },
        }),
      )
      await vi.waitFor(() =>
        expect(phone.frames).toContainEqual(
          expect.objectContaining({
            channel: 'providers.roster',
            data: { keys: ['codex', 'acp:kimi'] },
          }),
        ),
      )
      send(phone, { id: 'set-roster', method: 'providers.setRoster', params: { keys: [] } })
      await vi.waitFor(() =>
        expect(phone.frames.find((frame) => frame['id'] === 'set-roster')).toMatchObject({
          error: { code: 'forbidden' },
        }),
      )

      // So do the desktop's latest model and permission; the phone reads them, never sets them.
      send(phone, { id: 'no-defaults', method: 'composer.defaults', params: {} })
      await vi.waitFor(() =>
        expect(phone.frames.find((frame) => frame['id'] === 'no-defaults')).toMatchObject({
          result: { defaults: null },
        }),
      )
      const shared = {
        provider: 'claude-code',
        model: 'claude-opus-5-5',
        effort: 'xhigh',
        approval: 'full',
      }
      desktop.client.send(
        JSON.stringify({
          id: 'defaults',
          method: 'composer.setDefaults',
          params: { defaults: shared },
        }),
      )
      await vi.waitFor(() =>
        expect(phone.frames).toContainEqual(
          expect.objectContaining({
            channel: 'composer.defaults',
            data: { defaults: shared },
          }),
        ),
      )
      send(phone, {
        id: 'set-defaults',
        method: 'composer.setDefaults',
        params: { defaults: shared },
      })
      await vi.waitFor(() =>
        expect(phone.frames.find((frame) => frame['id'] === 'set-defaults')).toMatchObject({
          error: { code: 'forbidden' },
        }),
      )
      phone.socket.terminate()
    } finally {
      desktop.client.terminate()
    }
  })
})

/** A folder's files (not .git) with their contents, and git's view of it: what changes when
    anything is written there, a commit, a branch switch or a reset included. */
async function folderHash(folder: string): Promise<string> {
  const files: string[] = []
  const walk = async (at: string) => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      if (entry.name === '.git') continue
      const full = path.join(at, entry.name)
      if (entry.isDirectory()) await walk(full)
      else files.push(`${path.relative(folder, full)}:${await readFile(full, 'utf8')}`)
    }
  }
  await walk(folder)
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: folder, windowsHide: true, encoding: 'utf8' })
  return JSON.stringify([
    files.sort(),
    git('rev-parse', 'HEAD'),
    git('symbolic-ref', '-q', 'HEAD'),
    git('status', '--porcelain', '--untracked-files=all'),
  ])
}
