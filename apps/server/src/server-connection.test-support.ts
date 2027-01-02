import path from 'node:path'
import { vi, type Mock } from 'vitest'
import type { Memory } from '@harness/contracts'
import type { ServerOptions, WebSocketServer } from 'ws'
import type { Store } from './store.js'

type ThreadRunFlag = Parameters<Store['markThreadThisRun']>[1]

export const state = {
  servers: [] as WebSocketServer[],
  projects: [] as Array<{ path: string }>,
  threads: new Map<
    string,
    { projectPath: string; worktreePath?: string; provider?: string; accountId?: string }
  >(),
  historyPage: vi.fn() as Mock,
  historyEvents: [] as unknown[],
  queuedTurns: [] as Array<{ id: string; text: string; attachments: string[]; createdAt: number }>,
  read: [] as string[],
  shutdown: [] as string[],
  historyClosed: Promise.resolve(),
  historySources: [] as string[][],
  historyLoads: [] as string[],
  /** The loads that a message waited for no longer than a moment. */
  historyTurnLoads: [] as string[],
  /** Chats whose restore, or its Undo, the agent has not been told of. */
  restoreContext: new Set<string>(),
  subagentTranscript: vi.fn(async (_threadId: string, _itemId: string) => [] as unknown[]) as Mock<
    (threadId: string, itemId: string) => Promise<unknown[]>
  >,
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
  /** What the next listings of the agents find, in order. */
  listings: [] as object[][],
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
  endedTasks: [] as object[],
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
}

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, stat: vi.fn(actual.stat) }
})
// Exercise the real listener without opening user data or starting providers.
vi.mock('./data-location.js', () => ({ storeLocation: () => state.location }))
vi.mock('./data-lease.js', () => ({ acquireDataLease: () => () => undefined }))
// The phone link key belongs in the system keychain, never in a test run's.
vi.mock('./credentials.js', () => ({
  optionalCredential: (reference: string) => state.credentials.get(reference),
  eraseCredential: (reference: string) => state.credentials.delete(reference),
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
    // Nobody made a folder or wrote a context.
    projectFolders = { folders: () => [], places: () => [], contexts: () => [] }
    #memories: Memory[] = []
    #memoryOn = true
    memories() {
      return this.#memories
    }
    addMemory({ text, projectPath }: { text: string; projectPath?: string }) {
      const memory = { id: this.#memories.length + 1, text, createdAt: 1, changedAt: 1 }
      this.#memories.push({ ...memory, ...(projectPath ? { projectPath } : {}) })
      return this.#memories.at(-1)
    }
    removeMemory(id: number) {
      const before = this.#memories.length
      this.#memories = this.#memories.filter((memory) => memory.id !== id)
      return this.#memories.length < before
    }
    memoryOn() {
      return this.#memoryOn
    }
    setMemoryOn(on: boolean) {
      this.#memoryOn = on
    }
    project(folder: string) {
      return state.projects.find(({ path }) => path === folder)
    }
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
    ownBrowserWays() {
      return []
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
    threadNeedsHandover() {
      return false
    }
    threadNeedsContinueContext() {
      return false
    }
    threadNeedsRestoreContext(threadId: string) {
      return state.restoreContext.has(threadId)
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
    async stopSearches() {}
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
    addMcpServer(_provider: string, _path: string, server: unknown) {
      state.handled.push('mcp.add(' + JSON.stringify(server) + ')')
    }
    updateMcpServer(_provider: string, _path: string, server: unknown) {
      state.handled.push('mcp.update(' + JSON.stringify(server) + ')')
    }
    removeMcpServer(_provider: string, _path: string, serverId: string) {
      state.handled.push('mcp.remove(' + serverId + ')')
    }
    async listMcpServers() {
      return {
        servers: [{ id: 'demo', tools: [], scope: 'project', enabled: true }],
        capabilities: {},
      }
    }
    async startMcpOAuth() {
      return { loginId: 'host-login', authUrl: 'https://example.invalid/?state=FAKE_OAUTH_STATE' }
    }
    async cancelMcpOAuth(_provider: string, _project: string, id: string) {
      state.handled.push('cancelOAuth(' + id + ')')
    }
    async switchBranch(folder: string, _branch: string, check: (path: string) => Promise<void>) {
      await check(folder)
    }
    async interrupt(id: string) {
      state.handled.push('interrupt(' + id + ')')
    }
    openTerminal(_thread: string, _columns: number, _rows: number, key: string) {
      return key
    }
    terminalStatus() {
      return { status: 'running', output: '', outputOffset: 0, exitCode: null }
    }
    writeTerminal(id: string) {
      state.handled.push('input(' + id + ')')
    }
    async closeTerminal(id: string) {
      state.handled.push('close(' + id + ')')
    }
    setUntil(thread: string, command: string, _rounds?: number, device?: string) {
      state.handled.push('until(' + thread + ',' + device + ')')
      return { command }
    }
    stopPhoneChecks(device: string) {
      state.handled.push('stopChecks(' + device + ')')
    }
    cancelPhoneContinues(device: string) {
      state.handled.push('cancelContinues(' + device + ')')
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
    endedBackgroundTasks() {
      return state.endedTasks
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
  detectProviders: async () => state.listings.shift() ?? [],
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
    active() {
      return 'default'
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
  ProjectFolders: class {
    project() {
      return undefined
    }
  },
  folderKey: (folder: string) => folder,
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
    loadForTurn(threadId: string) {
      state.historyTurnLoads.push(threadId)
      return this.load(threadId)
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
