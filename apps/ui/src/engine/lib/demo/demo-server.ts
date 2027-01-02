import {
  PROTOCOL_VERSION,
  type ApprovalMode,
  type BackgroundModelPreference,
  type ChannelName,
  type ComposerDefaults,
  type DataOf,
  type DomainEvent,
  type Item,
  type MethodName,
  type ParamsOf,
  type ProviderContextSettingsMap,
  type ProviderId,
  type QueuedTurn,
  type ResultOf,
  type SessionSearchResult,
  type SidebarSettings,
  type Subagent,
  type SubagentSettings,
  type ThreadLifecycle,
  type ThreadSettings,
  type ThreadUntil,
  type UsageHistoryRange,
  type UsageHistoryResult,
  type OwnBrowserWay,
  type SavedPrompt,
  type UsageHistoryTotals,
} from '@harness/contracts'
import { answerTurns } from './demo-answers.js'
import {
  DEMO_PROJECTS,
  type DemoProject,
  DEMO_PROVIDERS,
  demoHome,
  demoJoin,
  demoProvider,
  demoReply,
  detectDemoPlatform,
  type DemoFile,
  type DemoItem,
  type DemoPlatform,
  type DemoTurn,
} from './demo-data.js'
import { CREATIFY_ATTACHMENT } from './creatify.js'
import { DEMO_FOLDER_PROJECTS, DemoFolders } from './demo-folders.js'
import { askedToKeep, DemoMemories, type DemoKept } from './demo-memories.js'
import { DemoImports, demoProfile, DemoSchedules } from './demo-pages.js'
import { burstsOf, sceneOf, scenePartsOf, type ScenePart } from './demo-scenes.js'
import { DemoThemes } from './demo-themes.js'

/**
 * An in-memory stand-in for the local server, for the design sandbox. It
 * answers the protocol's requests from seeded data and plays live turns as
 * the real server would push them, so the real App renders against it.
 */

export type DemoPush = <C extends ChannelName>(channel: C, data: DataOf<C>) => void

export type DemoTiming = {
  /** The pause before each step of a live turn. */
  stepMs: number
  /** Between two streamed words of an answer. */
  wordMs: number
  /** Between two streamed words of the agent's thinking. */
  thinkingWordMs: number
  /** How long the fake tool call runs. */
  toolMs: number
}

export const DEMO_TIMING: DemoTiming = { stepMs: 260, wordMs: 38, thinkingWordMs: 16, toolMs: 700 }

export type DemoServerOptions = {
  push: DemoPush
  timing?: Partial<DemoTiming>
  platform?: DemoPlatform
  now?: () => number
  /** Opt-in usage-limit scenario for exercising the real recovery UI. */
  usageResetMs?: number
  /** Which chats there are, to see the New chat page with them. Absent: all of them, at rest. */
  chats?: DemoChats
  /** How many accounts Claude Code has. Absent: one. */
  accounts?: number
  /** What is remembered at first. Absent: a few sentences. */
  memories?: DemoKept
  /** More projects, kept in folders. Absent: no folder yet. */
  folders?: boolean
}

/** Claude Code's accounts after the first: one with room, one at its limit. */
const MORE_ACCOUNTS = [
  { id: 'work', label: 'Work', email: 'work@example.com', plan: 'max', usedPercent: 34 },
  { id: 'studio', label: 'Studio', email: 'studio@example.com', plan: 'pro', usedPercent: 100 },
]

/** none: a first start. one: a single chat. busy: one asks for approval, one works.
    long: titles that are hard to set. huge: one chat of 1,000 turns (2,000 messages).
    answers: one chat of short replies with what they draw (demo-answers.ts). */
export type DemoChats = 'none' | 'one' | 'busy' | 'long' | 'huge' | 'answers'
export const DEMO_CHATS: readonly DemoChats[] = ['none', 'one', 'busy', 'long', 'huge', 'answers']
const HUGE_TURNS = 1_000

const LONG_TITLES = [
  'Why does the transcript lose its place when an answer streams',
  'analysiere-mal-wieso-hier-der-server-nicht-startet',
  'Donaudampfschifffahrtsgesellschaftskapitän umbenennen',
  'Move the settings search into the header and keep its keyboard order',
  'Rename',
]

type Handler<M extends MethodName> = (params: ParamsOf<M>) => ResultOf<M> | Promise<ResultOf<M>>
type Handlers = { [M in MethodName]?: Handler<M> }

type Submission = QueuedTurn

type DemoThread = {
  id: string
  projectPath: string
  title: string
  provider: ProviderId
  accountId?: string
  createdAt: number
  lastActiveAt: number
  pinned: boolean
  unread: boolean
  lifecycle: ThreadLifecycle
  approval: ApprovalMode
  settings: ThreadSettings
  log: Array<{ seq: number; event: DomainEvent }>
  queue: QueuedTurn[]
  /** What the list says it is at, when no run of this server is behind it (`DemoChats`). */
  at?: 'approval' | 'working'
  /** A Stop holds the queue until the user writes again, as the real server does. */
  held: boolean
  tokens: number
}

type DemoProjectState = {
  path: string
  name: string
  pinned: boolean
  createdAt: number
  branch: string
  branches: string[]
  files: DemoFile[]
  /** The folder of a chat without a project. */
  chat?: true
}

/** `asks`: the turn goes on once this approval is answered. */
type Step = { delay: number; run: () => void; asks?: string }
type Run = {
  turnId: string
  steps: Step[]
  /** Items started and not completed yet, with the text streamed so far. */
  open: Map<string, Item>
  timer: ReturnType<typeof setTimeout> | undefined
  /** The approval it waits for. */
  asks?: string | undefined
  /** An open question of the agent's, and when it is let go unanswered. */
  question?:
    | { id: string; ends?: { at: number; ofMs: number }; timer?: ReturnType<typeof setTimeout> }
    | undefined
}

/** What a check of a turn finds in the sandbox. */
const DEMO_CHECK =
  '- `focus-ring.css:14` The ring is drawn only in the light theme: `--ring` has no value in the ' +
  'dark one, so a focused button shows nothing there.\n' +
  '- Nothing tests the new selector.'

const DAY = 24 * 60 * 60_000
const ACTIVE: ThreadLifecycle = { state: 'active', keepActive: false }

function randomId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random()}`
}

function oneLine(text: string, limit: number): string {
  const clean = text.trim().replace(/\s+/g, ' ')
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean
}

export class DemoServer {
  readonly platform: DemoPlatform
  readonly home: string
  #push: DemoPush
  #now: () => number
  #usageResetAt: number | undefined
  readonly #moreAccounts: typeof MORE_ACCOUNTS
  /** The stand-in limit-reset dialogs open now (`usage.openLimitReset`). */
  #resetTerminals = new Set<string>()
  #timing: DemoTiming
  #projects: DemoProjectState[] = []
  #threads = new Map<string, DemoThread>()
  #runs = new Map<string, Run>()
  /** What chats work towards (`thread.setUntil`). */
  #until = new Map<string, ThreadUntil>()
  /** The checks under way, each with what ends it. */
  #checks = new Map<string, (state: Subagent['state'], summary?: string) => void>()
  #timers = new Set<ReturnType<typeof setTimeout>>()
  #sidebar: SidebarSettings = { mode: 'classic', autoSettleDays: 3 }
  #subagents: SubagentSettings = { otherProviders: true }
  #hiddenModels: string[] = []
  #ownBrowser: OwnBrowserWay[] = ['chrome', 'playwright', 'browse', 'aside'].map((id) => ({
    id,
    on: false,
    state: 'off',
  }))
  #savedPrompts: SavedPrompt[] = [
    {
      id: 'prompt-review',
      name: 'Review the diff',
      text: 'Review the changes in this branch. List what needs a fix, the worst first, each with its file and line.',
    },
    { id: 'prompt-tests', name: 'Run the tests', text: 'Run the tests and fix what fails.' },
  ]
  #roster: string[] | null = null
  #composerDefaults: ComposerDefaults | null = null
  #contextSettings: ProviderContextSettingsMap = {}
  #backgroundModel: BackgroundModelPreference = { mode: 'automatic' }
  #skillOverrides = new Map<string, boolean>()
  readonly #imports: DemoImports
  readonly #schedules: DemoSchedules
  readonly #memories: DemoMemories
  readonly #folders: DemoFolders
  readonly #handlers: Handlers

  constructor(options: DemoServerOptions) {
    this.#push = options.push
    this.#now = options.now ?? Date.now
    this.#usageResetAt =
      options.usageResetMs === undefined ? undefined : this.#now() + options.usageResetMs
    this.#moreAccounts = MORE_ACCOUNTS.slice(0, Math.max(0, (options.accounts ?? 1) - 1))
    this.#timing = { ...DEMO_TIMING, ...options.timing }
    this.platform = options.platform ?? detectDemoPlatform()
    this.home = demoHome(this.platform)
    this.#memories = new DemoMemories(
      {
        platform: this.platform,
        home: this.home,
        changed: (kept) => this.#push('memories.changed', kept),
      },
      options.memories,
    )
    const at = (name: string) => demoJoin(this.platform, this.home, 'code', name)
    this.#folders = new DemoFolders(
      {
        at,
        file: (project, file) => demoJoin(this.platform, at(project), ...file.split('/')),
        foldersChanged: (all) => this.#push('folders.changed', all),
        contextsChanged: (all) => this.#push('contexts.changed', all),
      },
      options.folders === true,
    )
    this.#seed(options.folders ? [...DEMO_PROJECTS, ...DEMO_FOLDER_PROJECTS] : DEMO_PROJECTS)
    if (this.#usageResetAt !== undefined) {
      const thread = this.#thread('demo-focus-ring')
      const turnId = 'demo-usage-limited'
      this.#append(thread, {
        type: 'turn.started',
        turn: {
          id: turnId,
          threadId: thread.id,
          status: 'running',
          createdAt: this.#now() - 1000,
        },
      })
      this.#append(thread, {
        type: 'item.completed',
        item: {
          id: 'demo-usage-request',
          turnId,
          type: 'message',
          role: 'user',
          status: 'completed',
          text: 'Finish checking the keyboard focus states and run the tests.',
          createdAt: this.#now() - 1000,
        },
      })
      this.#append(thread, {
        type: 'thread.error',
        threadId: thread.id,
        message: 'You have reached your usage limit.',
      })
      this.#append(thread, {
        type: 'turn.completed',
        turnId,
        status: 'failed',
        completedAt: this.#now(),
      })
    }
    if (options.chats) this.#arrange(options.chats)
    const world = { platform: this.platform, home: this.home, now: this.#now }
    this.#imports = new DemoImports(world)
    this.#schedules = new DemoSchedules(world)
    this.#handlers = this.#createHandlers()
  }

  /** The seeded or live answer to one request, or undefined for a method the sandbox ignores. */
  handle<M extends MethodName>(
    method: M,
    params: ParamsOf<M>,
  ): ResultOf<M> | Promise<ResultOf<M>> | undefined {
    const handler: Handler<M> | undefined = this.#handlers[method]
    return handler?.(params)
  }

  /** Stops every timer, so a test or a hot reload leaves nothing running. */
  dispose(): void {
    for (const timer of this.#timers) clearTimeout(timer)
    this.#timers.clear()
    for (const run of this.#runs.values()) clearTimeout(run.timer)
    this.#runs.clear()
  }

  isRunning(threadId: string): boolean {
    return this.#runs.has(threadId)
  }

  threadIds(): string[] {
    return [...this.#threads.keys()]
  }

  // -------------------------------------------------------------------------
  // Seed

  #seed(projects: ReadonlyArray<DemoProject>): void {
    const now = this.#now()
    for (const project of projects) {
      const path = demoJoin(this.platform, this.home, 'code', project.name)
      this.#projects.push({
        path,
        name: project.name,
        pinned: project.pinned,
        createdAt: now - project.createdAgoMs,
        branch: project.branch,
        branches: [...project.branches],
        files: project.files,
      })
      for (const chat of project.chats) {
        const createdAt = now - (chat.turns[0]?.agoMs ?? 0) - 1_000
        const thread: DemoThread = {
          id: chat.id,
          projectPath: path,
          title: chat.title,
          provider: chat.provider,
          createdAt,
          lastActiveAt: createdAt,
          pinned: chat.pinned ?? false,
          unread: chat.unread ?? false,
          lifecycle: ACTIVE,
          approval: chat.approval,
          settings: {
            model: chat.model,
            ...(chat.effort ? { effort: chat.effort } : {}),
            approval: chat.approval,
          },
          log: [],
          queue: [],
          held: false,
          tokens: 0,
        }
        chat.turns.forEach((turn, index) => this.#seedTurn(thread, turn, index, now))
        this.#threads.set(thread.id, thread)
      }
    }
  }

  #arrange(chats: DemoChats): void {
    const now = this.#now()
    if (chats === 'none') {
      this.#threads.clear()
      this.#projects = []
    } else if (chats === 'one') {
      for (const id of this.#threads.keys()) if (id !== 'demo-focus-ring') this.#threads.delete(id)
      this.#projects = this.#projects.filter((project) => project.name === 'tastecode')
    } else if (chats === 'long') {
      const latest = [...this.#threads.values()].sort((a, b) => b.lastActiveAt - a.lastActiveAt)
      LONG_TITLES.forEach((title, i) => {
        if (latest[i]) latest[i].title = title
      })
    } else if (chats === 'answers') {
      const thread = this.#thread('demo-focus-ring')
      thread.title = 'Answers'
      thread.log = []
      thread.lastActiveAt = now
      answerTurns(now).forEach((turn, i) => this.#seedTurn(thread, turn, i, now))
    } else if (chats === 'huge') {
      const thread = this.#thread('demo-focus-ring')
      const turns = DEMO_PROJECTS.flatMap((project) => project.chats)
        .flatMap((chat) => chat.turns)
        .filter((turn) => !turn.error)
      thread.log = []
      for (let i = 0; i < HUGE_TURNS; i += 1) {
        const turn = turns[i % turns.length]!
        const agoMs = (HUGE_TURNS - i) * 6 * 60_000
        this.#seedTurn(thread, { ...turn, prompt: `${i + 1}. ${turn.prompt}`, agoMs }, i, now)
      }
    } else {
      const asks = this.#thread('demo-sidebar-audit')
      this.#beginTurn(asks, 'demo-busy-ask', now - 3 * 60_000)
      this.#append(asks, {
        type: 'approval.requested',
        request: {
          id: 'demo-busy-approval',
          kind: 'command',
          command: 'pnpm test --filter sidebar',
          cwd: asks.projectPath,
          createdAt: now - 2 * 60_000,
        },
      })
      asks.at = 'approval'
      asks.lastActiveAt = now - 2 * 60_000
      const works = this.#thread('demo-transcript-jump')
      this.#beginTurn(works, 'demo-busy-work', now - 60_000)
      works.at = 'working'
      works.lastActiveAt = now - 60_000
    }
  }

  #beginTurn(thread: DemoThread, id: string, createdAt: number): void {
    this.#append(thread, {
      type: 'turn.started',
      turn: { id, threadId: thread.id, status: 'running', createdAt },
    })
  }

  /** The first sentences of its agent's last message, on one line, as the server lists them. */
  #lastSaid(thread: DemoThread): string | undefined {
    for (let i = thread.log.length - 1; i >= 0; i -= 1) {
      const { event } = thread.log[i]!
      if (event.type !== 'item.completed') continue
      const { item } = event
      if (item.type !== 'message' || item.role !== 'assistant' || !item.text) continue
      const lines = item.text.split(/\n+/).filter((line) => /^[^|#`\s]/.test(line))
      // One word alone ("**New**") says too little when there is another.
      const whole = lines.filter((line) => !line.endsWith(':'))
      const first = whole.find((line) => line.length >= 12) ?? whole[0] ?? lines[0] ?? ''
      return oneLine(first.replace(/^\d+\. |^- |[*`_]+/g, ''), 180)
    }
    return undefined
  }

  #seedTurn(thread: DemoThread, turn: DemoTurn, index: number, now: number): void {
    const turnId = `${thread.id}-turn-${index + 1}`
    const startedAt = now - turn.agoMs
    const spacing = turn.durationMs / (turn.items.length + 1)
    this.#append(thread, {
      type: 'turn.started',
      turn: { id: turnId, threadId: thread.id, status: 'running', createdAt: startedAt },
    })
    this.#append(thread, {
      type: 'item.completed',
      item: {
        id: `${turnId}-prompt`,
        turnId,
        type: 'message',
        role: 'user',
        status: 'completed',
        text: turn.prompt,
        ...(turn.attachments ? { attachments: turn.attachments } : {}),
        createdAt: startedAt,
      },
    })
    if (turn.plan) this.#append(thread, { type: 'plan.updated', turnId, steps: turn.plan })
    turn.items.forEach((item: DemoItem, position) => {
      const { status, ...content } = item
      this.#append(thread, {
        type: 'item.completed',
        item: {
          ...content,
          id: `${turnId}-item-${position + 1}`,
          turnId,
          status: status ?? 'completed',
          createdAt: Math.round(startedAt + spacing * (position + 1)),
        },
      })
    })
    if (turn.diff) this.#append(thread, { type: 'diff.updated', turnId, diff: turn.diff })
    if (turn.usage) {
      this.#append(thread, { type: 'usage.updated', usage: turn.usage })
      thread.tokens = turn.usage.totalTokens
    }
    const completedAt = startedAt + turn.durationMs
    if (turn.error)
      this.#append(thread, { type: 'thread.error', threadId: thread.id, message: turn.error })
    this.#append(thread, {
      type: 'turn.completed',
      turnId,
      status: turn.error ? 'failed' : 'completed',
      completedAt,
    })
    thread.lastActiveAt = completedAt
  }

  // -------------------------------------------------------------------------
  // Event log and pushes

  #append(thread: DemoThread, event: DomainEvent): number {
    const seq = thread.log.length + 1
    thread.log.push({ seq, event })
    return seq
  }

  #record(thread: DemoThread, event: DomainEvent): void {
    const seq = this.#append(thread, event)
    this.#push('thread.event', { threadId: thread.id, event, seq })
  }

  #later(delay: number, run: () => void): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      this.#timers.delete(timer)
      run()
    }, delay)
    this.#timers.add(timer)
    return timer
  }

  /** The command never runs in the sandbox: what it works towards only shows. */
  #setUntil(threadId: string, until: ThreadUntil | null): void {
    if (until) this.#until.set(threadId, until)
    else if (!this.#until.delete(threadId)) return
    this.#push('thread.untilChanged', { threadId, until })
  }

  /** Another agent's check of a turn: it works for a moment and finds one thing. */
  #checkTurn(
    thread: DemoThread,
    turnId: string,
    who: Pick<Subagent, 'provider' | 'agent' | 'model'>,
  ) {
    const itemId = `check-${randomId()}`
    const createdAt = this.#now()
    const record = (state: Subagent['state'], more: Partial<Subagent> = {}) =>
      this.#record(thread, {
        type: state === 'running' ? 'item.started' : 'item.completed',
        item: {
          id: itemId,
          turnId,
          type: 'tool_call',
          status: state === 'running' ? 'started' : 'completed',
          subagent: { id: itemId, state, check: true, background: true, ...who, ...more },
          createdAt,
        },
      })
    const end = (state: Subagent['state'], summary?: string) => {
      if (!this.#checks.delete(itemId)) return
      record(state, { durationMs: this.#now() - createdAt, ...(summary ? { summary } : {}) })
    }
    this.#checks.set(itemId, end)
    record('running')
    this.#later(this.#timing.toolMs * 6, () => end('completed', DEMO_CHECK))
    return { itemId }
  }

  #pushQueue(thread: DemoThread): void {
    this.#push('thread.queue', {
      threadId: thread.id,
      items: [...thread.queue],
      canSteer: this.#canSteer(thread),
    })
  }

  #canSteer(thread: DemoThread): boolean {
    return demoProvider(thread.provider)?.status.capabilities?.steer === true
  }

  #pushSettings(thread: DemoThread): void {
    this.#push('thread.settings', { threadId: thread.id, settings: thread.settings })
  }

  // -------------------------------------------------------------------------
  // Live turns

  #startTurn(thread: DemoThread, submission: Submission): string {
    const now = this.#now()
    const turnId = `turn-${randomId()}`
    thread.lastActiveAt = now
    thread.unread = false
    if (thread.lifecycle.state !== 'active') this.#setLifecycle(thread.id, ACTIVE)
    this.#record(thread, {
      type: 'turn.started',
      turn: { id: turnId, threadId: thread.id, status: 'running', createdAt: now },
    })
    this.#record(thread, { type: 'item.completed', item: this.#promptItem(submission, turnId) })
    const run: Run = { turnId, steps: [], open: new Map(), timer: undefined }
    this.#runs.set(thread.id, run)
    run.steps.push(...this.#replySteps(thread, run, submission.text))
    this.#advance(thread, run)
    return turnId
  }

  #promptItem(submission: Submission, turnId: string): Item {
    return {
      id: submission.id,
      turnId,
      type: 'message',
      role: 'user',
      status: 'completed',
      text: submission.text,
      ...(submission.attachments.length > 0 ? { attachments: submission.attachments } : {}),
      createdAt: submission.createdAt,
    }
  }

  #replySteps(thread: DemoThread, run: Run, prompt: string): Step[] {
    const provider = demoProvider(thread.provider)
    const reply = demoReply(prompt, provider?.status.displayName ?? thread.provider)
    const steps: Step[] = []
    const scene = sceneOf(prompt)
    if (scene)
      return scenePartsOf(scene, demoReply('specimen', '').answer).flatMap((part) =>
        this.#sceneSteps(thread, run, part),
      )
    const wish = this.#memories.list().on ? askedToKeep(prompt) : undefined
    if (wish) return this.#rememberSteps(thread, run, wish)
    if (provider?.status.capabilities?.reasoningItems) {
      steps.push(
        ...this.#streamSteps(thread, run, { type: 'reasoning' }, reply.thinking, {
          wordMs: this.#timing.thinkingWordMs,
        }),
      )
    }
    const call = `${provider?.tool ?? 'search'}\n${JSON.stringify(reply.toolArgs)}`
    const toolId = `item-${randomId()}`
    steps.push({
      delay: this.#timing.stepMs,
      run: () => this.#startItem(thread, run, toolId, { type: 'tool_call', text: call }),
    })
    steps.push({
      delay: this.#timing.toolMs,
      run: () => this.#completeItem(thread, run, toolId, { text: `${call}\n${reply.toolOutput}` }),
    })
    steps.push(...this.#answerSteps(thread, run, reply.answer))
    return steps
  }

  /** As the real server does it: the agent's own step, and the line in the chat from the server. */
  #rememberSteps(
    thread: DemoThread,
    run: Run,
    wish: { text: string; everywhere: boolean },
  ): Step[] {
    const id = `item-${randomId()}`
    const args = { text: wish.text, ...(wish.everywhere ? { everywhere: true } : {}) }
    const call = `mcp__tastecode__remember\n${JSON.stringify(args)}`
    return [
      {
        delay: this.#timing.stepMs,
        run: () => this.#startItem(thread, run, id, { type: 'tool_call', text: call }),
      },
      {
        delay: this.#timing.toolMs,
        run: () => {
          let kept: ReturnType<DemoMemories['save']>
          try {
            if (!wish.everywhere && this.#project(thread.projectPath).chat)
              throw new Error('This chat belongs to no project.')
            kept = this.#memories.save({
              text: wish.text,
              ...(wish.everywhere ? {} : { projectPath: thread.projectPath }),
            })
          } catch (error) {
            const why = (error as Error).message
            this.#completeItem(thread, run, id, {
              text: `${call}\nNot kept: ${why} Tell the person.`,
            })
            run.steps = this.#answerSteps(thread, run, `I could not keep that. ${why}`)
            return
          }
          this.#record(thread, {
            type: 'item.completed',
            item: {
              id: `memory-${randomId()}`,
              turnId: run.turnId,
              type: 'notice',
              status: 'completed',
              text: `Remembered for ${wish.everywhere ? 'every' : 'this'} project: ${wish.text}`,
              memory: {
                id: kept.id,
                text: wish.text,
                ...(kept.projectPath ? { projectPath: kept.projectPath } : {}),
              },
              createdAt: this.#now(),
            },
          })
          this.#completeItem(thread, run, id, { text: `${call}\n{"kept":{"id":${kept.id}}}` })
        },
      },
      ...this.#answerSteps(thread, run, 'I will keep to it from now on.'),
    ]
  }

  #sceneSteps(thread: DemoThread, run: Run, part: ScenePart): Step[] {
    const { stepMs, wordMs, thinkingWordMs } = this.#timing
    if ('think' in part)
      return this.#streamSteps(thread, run, { type: 'reasoning' }, part.think, {
        wordMs: thinkingWordMs,
      })
    const id = `item-${randomId()}`
    if ('say' in part) {
      const base = { type: 'message', role: 'assistant' } as const
      if (!part.bursts) return this.#streamSteps(thread, run, base, part.say, { wordMs })
      return [
        { delay: stepMs, run: () => this.#startItem(thread, run, id, base) },
        ...burstsOf(part.say).map(({ text, wait }) => ({
          delay: wait,
          run: () => this.#delta(thread, run, id, text),
        })),
        { delay: stepMs, run: () => this.#completeItem(thread, run, id) },
      ]
    }
    if ('step' in part)
      return [
        { delay: stepMs, run: () => this.#startItem(thread, run, id, part.step) },
        { delay: part.ms, run: () => this.#completeItem(thread, run, id, part.done) },
      ]
    if ('ask' in part)
      return [
        {
          delay: stepMs,
          run: () => this.#startItem(thread, run, id, { type: 'command', command: part.ask }),
        },
        {
          delay: stepMs,
          asks: id,
          run: () =>
            this.#record(thread, {
              type: 'approval.requested',
              request: {
                id,
                kind: 'command',
                command: part.ask,
                cwd: thread.projectPath,
                createdAt: this.#now(),
              },
            }),
        },
        {
          delay: this.#timing.toolMs,
          run: () =>
            this.#completeItem(thread, run, id, {
              text: part.output,
              exitCode: 0,
              durationMs: this.#timing.toolMs,
            }),
        },
      ]
    if ('question' in part)
      return [
        {
          delay: stepMs,
          asks: id,
          run: () => {
            this.#record(thread, {
              type: 'user_input.requested',
              request: {
                id,
                turnId: run.turnId,
                questions: [
                  {
                    id: 'demo-question',
                    header: 'Drafts',
                    question: part.question,
                    allowOther: true,
                    secret: false,
                    options: part.options,
                  },
                ],
                autoResolutionMs: null,
                createdAt: this.#now(),
              },
            })
            run.question = { id }
            this.#waitForAnswer(thread, run)
          },
        },
      ]
    return [
      {
        delay: stepMs,
        run: () => {
          this.#record(thread, {
            type: 'thread.error',
            threadId: thread.id,
            message: part.fail,
          })
          this.#finishTurn(thread, run, 'failed')
        },
      },
    ]
  }

  #answerSteps(thread: DemoThread, run: Run, text: string): Step[] {
    return this.#streamSteps(
      thread,
      run,
      { type: 'message', role: 'assistant' },
      text,
      { wordMs: this.#timing.wordMs },
      { phase: 'final_answer' },
    )
  }

  /** Starts an item, streams `text` into it word by word, then completes it. */
  #streamSteps(
    thread: DemoThread,
    run: Run,
    base: Pick<Item, 'type' | 'role'>,
    text: string,
    { wordMs }: { wordMs: number },
    completion: Partial<Item> = {},
  ): Step[] {
    const id = `item-${randomId()}`
    const words = text.match(/\S+\s*/g) ?? []
    return [
      { delay: this.#timing.stepMs, run: () => this.#startItem(thread, run, id, base) },
      ...words.map((word) => ({
        delay: wordMs,
        run: () => this.#delta(thread, run, id, word),
      })),
      {
        delay: Math.round(this.#timing.stepMs / 2),
        run: () => this.#completeItem(thread, run, id, completion),
      },
    ]
  }

  #startItem(thread: DemoThread, run: Run, id: string, base: Partial<Item>): void {
    const item: Item = {
      text: '',
      ...base,
      type: base.type ?? 'message',
      id,
      turnId: run.turnId,
      status: 'started',
      createdAt: this.#now(),
    }
    run.open.set(id, item)
    this.#record(thread, { type: 'item.started', item })
  }

  #delta(thread: DemoThread, run: Run, id: string, textDelta: string): void {
    const item = run.open.get(id)
    if (!item) return
    run.open.set(id, { ...item, text: `${item.text ?? ''}${textDelta}` })
    this.#record(thread, { type: 'item.delta', turnId: run.turnId, itemId: id, textDelta })
  }

  #completeItem(thread: DemoThread, run: Run, id: string, completion: Partial<Item> = {}): void {
    const item = run.open.get(id)
    if (!item) return
    run.open.delete(id)
    this.#record(thread, {
      type: 'item.completed',
      item: { ...item, ...completion, status: 'completed' },
    })
  }

  #advance(thread: DemoThread, run: Run): void {
    if (this.#runs.get(thread.id) !== run) return
    const step = run.steps.shift()
    if (!step) {
      this.#finishTurn(thread, run, 'completed')
      return
    }
    run.timer = setTimeout(() => {
      run.timer = undefined
      if (this.#runs.get(thread.id) !== run) return
      step.run()
      if (step.asks) run.asks = step.asks
      else this.#advance(thread, run)
    }, step.delay)
  }

  #finishTurn(thread: DemoThread, run: Run, status: 'completed' | 'interrupted' | 'failed'): void {
    clearTimeout(run.timer)
    run.timer = undefined
    // A stopped turn keeps what streamed so far; a tool cut off mid-call failed.
    for (const item of run.open.values()) {
      this.#record(thread, {
        type: 'item.completed',
        item: { ...item, status: item.type === 'tool_call' ? 'failed' : 'completed' },
      })
    }
    run.open.clear()
    const now = this.#now()
    if (run.question) this.#endQuestion(thread, run)
    else if (run.asks) this.#record(thread, { type: 'approval.resolved', id: run.asks })
    run.asks = undefined
    if (status === 'completed') {
      thread.tokens += 2_600
      const window = demoProvider(thread.provider)?.status.capabilities?.context?.windows[0]
      this.#record(thread, {
        type: 'usage.updated',
        usage: {
          inputTokens: Math.round(thread.tokens * 0.82),
          cachedInputTokens: Math.round(thread.tokens * 0.6),
          outputTokens: Math.round(thread.tokens * 0.14),
          reasoningTokens: Math.round(thread.tokens * 0.04),
          totalTokens: thread.tokens,
          ...(window ? { contextWindow: window } : {}),
          ...(thread.settings.model ? { model: thread.settings.model } : {}),
        },
      })
    }
    this.#record(thread, { type: 'turn.completed', turnId: run.turnId, status, completedAt: now })
    this.#runs.delete(thread.id)
    thread.lastActiveAt = now
    if (thread.settings.nextAccountId) this.#moveAccount(thread, thread.settings.nextAccountId)
    if (status === 'interrupted') thread.held = true
    else this.#later(this.#timing.stepMs, () => this.#drain(thread))
  }

  /** Another account of the chat's agent: now, or once its turn has ended. */
  #moveAccount(thread: DemoThread, accountId: string): void {
    const { nextAccountId: _picked, ...settings } = thread.settings
    thread.settings = settings
    if (accountId !== (thread.accountId ?? 'default')) {
      thread.accountId = accountId
      this.#record(thread, {
        type: 'item.completed',
        item: {
          id: `notice-${randomId()}`,
          turnId: '',
          type: 'notice',
          status: 'completed',
          notice: {
            kind: 'provider',
            provider: thread.provider,
            ...(accountId === 'default' ? {} : { accountId }),
            accountOnly: true,
          },
          createdAt: this.#now(),
        },
      })
    }
    this.#pushSettings(thread)
  }

  #drain(thread: DemoThread): void {
    if (this.#runs.has(thread.id) || thread.held || this.#threads.get(thread.id) !== thread) return
    const next = thread.queue.shift()
    if (!next) return
    this.#pushQueue(thread)
    this.#startTurn(thread, next)
  }

  #submit(params: ParamsOf<'thread.sendTurn'>): ResultOf<'thread.sendTurn'> {
    const thread = this.#thread(params.threadId)
    if (params.model) thread.settings = { ...thread.settings, model: params.model }
    if (params.effort) thread.settings = { ...thread.settings, effort: params.effort }
    const submission: Submission = {
      id: params.clientSubmissionId ?? `prompt-${randomId()}`,
      text: params.text,
      // Creatify's marker is no file; the real server takes it off the same way.
      attachments: (params.attachments ?? []).filter((path) => path !== CREATIFY_ATTACHMENT),
      createdAt: this.#now(),
    }
    // Writing again after a Stop lets the prompts it held go, in order.
    thread.held = false
    if (this.#runs.has(thread.id) || thread.queue.length > 0) {
      thread.queue.push(submission)
      this.#pushQueue(thread)
      if (!this.#runs.has(thread.id)) this.#later(this.#timing.stepMs, () => this.#drain(thread))
      return { queued: true, queuedTurn: submission }
    }
    return { queued: false, turnId: this.#startTurn(thread, submission) }
  }

  #steer(params: ParamsOf<'thread.steerQueuedTurn'>): ResultOf<'thread.steerQueuedTurn'> {
    const thread = this.#thread(params.threadId)
    const index = thread.queue.findIndex((item) => item.id === params.queuedTurnId)
    if (index < 0) throw new Error('That queued prompt already started or was removed.')
    const run = this.#runs.get(thread.id)
    if (run && !this.#canSteer(thread)) {
      throw new Error('This agent does not support steering a running turn.')
    }
    const [queued] = thread.queue.splice(index, 1)
    if (!queued) return {}
    this.#pushQueue(thread)
    if (!run) {
      // Nothing runs, as after a Stop: the chosen prompt goes now as a turn of its own.
      thread.held = false
      this.#startTurn(thread, queued)
      return {}
    }
    this.#record(thread, { type: 'item.completed', item: this.#promptItem(queued, run.turnId) })
    run.steps.push(
      ...this.#answerSteps(
        thread,
        run,
        `Steering noted: “${oneLine(queued.text, 80)}”. A real agent would change course here; the sandbox only acknowledges it.`,
      ),
    )
    return {}
  }

  #interrupt(threadId: string): void {
    const thread = this.#thread(threadId)
    const run = this.#runs.get(threadId)
    if (run) this.#finishTurn(thread, run, 'interrupted')
  }

  /** Starts (over) the time the open question may stand unanswered, as the chat gives it. */
  #waitForAnswer(thread: DemoThread, run: Run): void {
    if (!run.question) return
    clearTimeout(run.question.timer)
    const { ask, waitMinutes } = thread.settings.questions ?? { ask: true, waitMinutes: null }
    run.question = { id: run.question.id }
    const goOn = (how: { by: 'wait' | 'off'; waitedMinutes?: number }) => {
      this.#endQuestion(thread, run, how)
      this.#advance(thread, run)
    }
    if (!ask) return void queueMicrotask(() => goOn({ by: 'off' }))
    if (waitMinutes === null) return
    const ofMs = waitMinutes * 60_000
    run.question.ends = { at: this.#now() + ofMs, ofMs }
    run.question.timer = setTimeout(() => goOn({ by: 'wait', waitedMinutes: waitMinutes }), ofMs)
  }

  #endQuestion(
    thread: DemoThread,
    run: Run,
    how: { by?: 'wait' | 'off'; waitedMinutes?: number } = {},
  ): void {
    if (!run.question) return
    clearTimeout(run.question.timer)
    this.#record(thread, { type: 'user_input.resolved', id: run.question.id, ...how })
    run.question = undefined
    run.asks = undefined
  }

  /** The arranged ask is answered: its chat works on, or its turn ends. */
  #answer(thread: DemoThread, approvalId: string, allow: boolean): void {
    const run = this.#runs.get(thread.id)
    if (run?.asks === approvalId) {
      if (!allow) return this.#finishTurn(thread, run, 'interrupted')
      run.asks = undefined
      this.#record(thread, { type: 'approval.resolved', id: approvalId })
      return this.#advance(thread, run)
    }
    if (thread.at !== 'approval') return
    this.#record(thread, { type: 'approval.resolved', id: approvalId })
    thread.lastActiveAt = this.#now()
    if (allow) thread.at = 'working'
    else {
      delete thread.at
      this.#record(thread, {
        type: 'turn.completed',
        turnId: 'demo-busy-ask',
        status: 'interrupted',
        completedAt: thread.lastActiveAt,
      })
    }
  }

  // -------------------------------------------------------------------------
  // Lookups

  #thread(id: string): DemoThread {
    const thread = this.#threads.get(id)
    if (!thread) throw new Error('This chat does not exist in the design sandbox.')
    return thread
  }

  #project(path: string): DemoProjectState {
    const project = this.#projects.find((candidate) => candidate.path === path)
    if (!project) throw new Error('This project does not exist in the design sandbox.')
    return project
  }

  #projectFor(params: { projectPath: string; threadId?: string | undefined }): DemoProjectState {
    const path = params.threadId
      ? (this.#threads.get(params.threadId)?.projectPath ?? params.projectPath)
      : params.projectPath
    return this.#project(path)
  }

  #sessionStatus(thread: DemoThread) {
    const run = this.#runs.get(thread.id)
    if (run) return run.asks ? ('approval' as const) : ('working' as const)
    if (thread.at) return thread.at
    if (thread.queue.length > 0) return 'queued' as const
    return thread.unread ? ('ready' as const) : ('idle' as const)
  }

  #setLifecycle(threadId: string, lifecycle: ThreadLifecycle): ResultOf<'thread.settle'> {
    const thread = this.#thread(threadId)
    thread.lifecycle = lifecycle
    const { unread, lastActiveAt } = thread
    this.#push('thread.lifecycle', { threadId, lifecycle, unread, lastActiveAt })
    return { lifecycle }
  }

  /** Back from its shelf: just used, or (`undo`) as if it had never gone. */
  #unshelve(threadId: string, undo = false): ResultOf<'thread.settle'> {
    if (!undo) this.#thread(threadId).lastActiveAt = this.#now()
    return this.#setLifecycle(threadId, ACTIVE)
  }

  #snooze(threadId: string, wakeAt: number): ResultOf<'thread.settle'> {
    const now = this.#now()
    const lifecycle = { state: 'snoozed' as const, snoozedAt: now, wakeAt }
    this.#later(wakeAt - now, () => {
      const thread = this.#threads.get(threadId)
      if (thread?.lifecycle !== lifecycle) return
      thread.unread = true
      this.#unshelve(threadId)
    })
    return this.#setLifecycle(threadId, lifecycle)
  }

  #search(params: ParamsOf<'search.sessions'>): ResultOf<'search.sessions'> {
    const needle = params.query.trim().toLowerCase()
    const results: SessionSearchResult[] = []
    for (const thread of this.#threads.values()) {
      if (params.projectPath && thread.projectPath !== params.projectPath) continue
      if (params.provider && thread.provider !== params.provider) continue
      const project = this.#projects.find((candidate) => candidate.path === thread.projectPath)
      for (const { event } of thread.log) {
        if (event.type !== 'item.completed' || event.item.type !== 'message') continue
        const text = event.item.text ?? ''
        const at = text.toLowerCase().indexOf(needle)
        if (at < 0) continue
        const start = Math.max(0, at - 40)
        const end = Math.min(text.length, at + needle.length + 60)
        results.push({
          resultId: `${thread.id}:${event.item.id}`,
          projectPath: thread.projectPath,
          projectName: project?.name ?? thread.projectPath,
          threadId: thread.id,
          threadTitle: thread.title,
          turnId: event.item.turnId,
          provider: thread.provider,
          createdAt: event.item.createdAt,
          snippet: [
            { text: `${start > 0 ? '…' : ''}${text.slice(start, at)}`, highlighted: false },
            { text: text.slice(at, at + needle.length), highlighted: true },
            {
              text: `${text.slice(at + needle.length, end)}${end < text.length ? '…' : ''}`,
              highlighted: false,
            },
          ],
        })
      }
    }
    return { results: results.slice(0, params.limit ?? 50), nextCursor: null }
  }

  #usageHistory(range: UsageHistoryRange): UsageHistoryResult {
    const days = { '7d': 7, '30d': 30, '90d': 90, '365d': 365, all: 120 }[range]
    const now = this.#now()
    const totals = (tokens: number): UsageHistoryTotals => ({
      uncachedInputTokens: Math.round(tokens * 0.2),
      cachedInputTokens: Math.round(tokens * 0.6),
      cacheWriteInputTokens: Math.round(tokens * 0.04),
      outputTokens: Math.round(tokens * 0.13),
      reasoningTokens: Math.round(tokens * 0.03),
      processedTokens: tokens,
      estimatedCostUsd: Math.round(tokens * 0.0004) / 100,
      cacheSavingsUsd: Math.round(tokens * 0.00025) / 100,
      providerReportedCostUsd: 0,
      providerReportedTokens: 0,
      pricedTokens: tokens,
      unpricedTokens: 0,
    })
    const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
    const ids = DEMO_PROVIDERS.map((provider) => provider.status.id)
    // A smooth made-up curve: busier midweek, quieter on weekends.
    const tokensOn = (day: number, provider: number) =>
      Math.round((180_000 + 120_000 * Math.sin(day * 0.9 + provider * 2)) / (provider + 1) + 40_000)
    const daily = Array.from({ length: days }, (_, offset) => {
      const day = days - 1 - offset
      const perProvider = ids.map((_, index) => tokensOn(day, index))
      return {
        date: new Date(now - day * DAY).toISOString().slice(0, 10),
        sessionCount: 3 + (day % 5),
        totals: totals(sum(perProvider)),
        providers: ids.map((provider, index) => ({
          provider,
          tokens: perProvider[index] ?? 0,
          estimatedCostUsd: Math.round((perProvider[index] ?? 0) * 0.0004) / 100,
        })),
      }
    })
    const providerTokens = ids.map((_, index) =>
      sum(Array.from({ length: days }, (__, day) => tokensOn(day, index))),
    )
    const all = sum(providerTokens)
    return {
      range,
      startDate: daily[0]?.date ?? new Date(now).toISOString().slice(0, 10),
      endDate: new Date(now).toISOString().slice(0, 10),
      generatedAt: now,
      sessionCount: sum(daily.map((day) => day.sessionCount)),
      activeDays: days,
      totals: totals(all),
      providers: ids.map((provider, index) => ({
        provider,
        sessionCount: Math.round(days * (3 - index)),
        totals: totals(providerTokens[index] ?? 0),
      })),
      models: DEMO_PROVIDERS.map((provider, index) => ({
        provider: provider.status.id,
        model: provider.models.find((entry) => entry.isDefault)?.id ?? 'default',
        sessionCount: Math.round(days * (3 - index)),
        pricing: 'exact' as const,
        totals: totals(providerTokens[index] ?? 0),
      })),
      daily,
      sources: ids.map((provider) => ({ provider, available: true, sessionCount: days })),
      scan: { status: 'idle', filesProcessed: 0, filesTotal: 0 },
      warnings: [],
    }
  }

  #backgroundSettings(): ResultOf<'backgroundModel.settings'> {
    const fallback = DEMO_PROVIDERS[0]
    return {
      preference: this.#backgroundModel,
      sources: DEMO_PROVIDERS.map((provider) => ({
        id: provider.status.id,
        displayName: provider.status.displayName,
        provider: provider.status.id,
        models: provider.models,
      })),
      ...(this.#backgroundModel.mode === 'manual'
        ? {
            resolved: {
              ...this.#backgroundModel.target,
              sourceName:
                demoProvider(this.#backgroundModel.target.provider)?.status.displayName ??
                this.#backgroundModel.target.provider,
              automatic: false,
            },
          }
        : fallback
          ? {
              resolved: {
                provider: fallback.status.id,
                model: fallback.models.at(-1)?.id ?? 'default',
                sourceName: fallback.status.displayName,
                automatic: true,
              },
            }
          : {}),
    }
  }

  // -------------------------------------------------------------------------
  // Requests

  #createHandlers(): Handlers {
    const now = () => this.#now()
    const provider = (id: ProviderId) => {
      const found = demoProvider(id)
      if (!found) throw new Error('This provider is not part of the design sandbox.')
      return found
    }
    const themes = new DemoThemes((channel, data) => this.#push(channel, data))
    return {
      'themes.list': () => themes.list(),
      'themes.save': (asked) => themes.save(asked),
      'themes.duplicate': (asked) => themes.duplicate(asked),
      'themes.delete': (asked) => themes.delete(asked),
      'themes.picture': (asked) => themes.picture(asked),

      'system.info': () => ({
        serverVersion: '0.5.0-sandbox',
        protocolVersion: PROTOCOL_VERSION,
        platform: this.platform,
      }),
      'system.updateCheck': () => ({ upToDate: true }),
      'system.panicStop': () => {
        const sessions = [...this.#runs.keys()].map((threadId) => {
          this.#interrupt(threadId)
          return { threadId, status: 'interrupted' as const }
        })
        return { sessions }
      },
      'feedback.status': () => ({ enabled: false, reason: 'not_configured' }),

      'providers.list': () => ({ providers: DEMO_PROVIDERS.map((entry) => entry.status) }),
      'providers.updates': () => ({ updates: [] }),
      'providers.contextSettings': () => this.#contextSettings,
      'providers.updateContextSettings': ({ provider: id, settings }) => {
        this.#contextSettings = { ...this.#contextSettings, [id]: settings }
        return this.#contextSettings
      },
      'providers.runtimeSettings': () => ({}),
      'providers.accountContextSettings': () => ({ accounts: [] }),
      'providers.roster': () => ({ keys: this.#roster }),
      'providers.setRoster': ({ keys }) => {
        this.#roster = [...keys]
        this.#push('providers.roster', { keys })
        return {}
      },
      'composer.defaults': () => ({ defaults: this.#composerDefaults }),
      'composer.setDefaults': ({ defaults }) => {
        this.#composerDefaults = defaults
        this.#push('composer.defaults', { defaults })
        return {}
      },
      'providers.watch': () => ({ expiresInMs: 60_000 }),
      'harnesses.list': () => ({ harnesses: [] }),
      'acp.agents': () => ({ agents: [] }),
      'connections.list': () => ({ connections: [] }),

      'auth.status': ({ provider: id, accountId }) => {
        const more = this.#moreAccounts.find((one) => one.id === accountId)
        if (more) return { signedIn: true, email: more.email, plan: more.plan }
        const found = demoProvider(id)
        return found
          ? { signedIn: true, email: found.email, plan: found.plan }
          : { signedIn: false }
      },
      'accounts.list': (params) => ({
        accounts: DEMO_PROVIDERS.filter(
          (entry) =>
            entry.status.capabilities?.multipleAccounts &&
            (params.provider === undefined || params.provider === entry.status.id),
        )
          .map((entry) => ({
            id: 'default',
            provider: entry.status.id,
            label: 'Default',
            managed: false,
            email: entry.email,
            plan: entry.plan,
          }))
          .concat(
            this.#moreAccounts.map(({ id, label, email, plan }) => ({
              id,
              provider: 'claude-code',
              label,
              home: `/accounts/${id}`,
              managed: true,
              email,
              plan,
            })),
          ),
        active: {},
      }),
      'accounts.detect': () => ({ found: [] }),

      'models.list': (params) => {
        if (params.agent) throw new Error('Custom agents are not part of the design sandbox.')
        return { models: provider(params.provider).models }
      },
      'savedPrompts.list': () => ({ prompts: this.#savedPrompts }),
      'savedPrompts.save': ({ id, name, text }) => {
        const prompt = { id: id ?? crypto.randomUUID(), name, text }
        this.#savedPrompts = this.#savedPrompts.some((one) => one.id === prompt.id)
          ? this.#savedPrompts.map((one) => (one.id === prompt.id ? prompt : one))
          : [...this.#savedPrompts, prompt]
        this.#push('savedPrompts.changed', { prompts: this.#savedPrompts })
        return prompt
      },
      'savedPrompts.remove': ({ id }) => {
        this.#savedPrompts = this.#savedPrompts.filter((one) => one.id !== id)
        this.#push('savedPrompts.changed', { prompts: this.#savedPrompts })
        return {}
      },
      'folders.list': () => this.#folders.list(),
      'folders.save': (folder) => this.#folders.save(folder),
      'folders.move': (asked) => {
        if ('folderId' in asked) this.#folders.move(asked.folderId, asked.into, asked.before)
        else this.#folders.place(asked.projectPaths, asked.into)
        return {}
      },
      'folders.remove': ({ id }) => {
        this.#folders.remove(id)
        return {}
      },
      'contexts.list': () => this.#folders.contexts(),
      'contexts.save': (context) => {
        this.#folders.saveContext(context)
        return {}
      },
      'memories.list': () => this.#memories.list(),
      'memories.save': (memory) => this.#memories.save(memory),
      'memories.remove': ({ id }) => {
        this.#memories.remove(id)
        return {}
      },
      'memories.setOn': ({ on }) => {
        this.#memories.setOn(on)
        return {}
      },
      // Each way into your own browser, connected, shows another of the states there are.
      'ownBrowser.status': () => ({ ways: this.#ownBrowser }),
      'ownBrowser.set': ({ id, on }) => {
        const stands = (one: OwnBrowserWay): OwnBrowserWay =>
          one.id === 'chrome'
            ? { ...one, state: 'connected' }
            : one.id === 'playwright'
              ? { ...one, state: 'needs', needs: 'extension' }
              : one.id === 'browse'
                ? { ...one, state: 'needs', needs: 'program' }
                : { ...one, state: 'failed', error: 'Sign in to Aside first: run aside login.' }
        this.#ownBrowser = this.#ownBrowser.map((one) =>
          one.id !== id ? one : on ? stands({ id, on, state: 'off' }) : { id, on, state: 'off' },
        )
        return { ways: this.#ownBrowser }
      },
      'models.hidden': () => ({ keys: this.#hiddenModels }),
      'models.setHidden': ({ keys }) => {
        this.#hiddenModels = [...keys]
        this.#push('models.hidden', { keys })
        return {}
      },
      'backgroundModel.settings': () => this.#backgroundSettings(),
      'backgroundModel.updateSettings': (preference) => {
        this.#backgroundModel = preference
        return this.#backgroundSettings()
      },
      'backgroundModel.generateTitle': ({ threadId, prompt, expectedTitle }) => {
        const thread = this.#thread(threadId)
        const words = prompt.trim().replace(/\s+/g, ' ').split(' ').slice(0, 7).join(' ')
        const title = oneLine(words.replace(/[.?!,;:]+$/, ''), 60) || 'New chat'
        const applied = thread.title === expectedTitle
        if (applied) thread.title = title
        return { title, applied }
      },
      'backgroundModel.generateCommitMessage': () => ({
        message: 'Polish the prompt bar focus ring',
      }),
      'voice.status': () => ({ available: false, reason: 'provider_unsupported' }),

      'commands.list': (params) => ({
        commands: provider(params.provider).commands,
        loading: false,
      }),
      'skills.list': (params) => ({
        capabilities: { inventory: true, configure: true, install: false },
        skills: provider(params.provider)
          .skills(this.home, this.platform)
          .map((skill) => ({
            ...skill,
            enabled: this.#skillOverrides.get(skill.id) ?? skill.enabled,
          })),
        errors: [],
      }),
      'skills.setEnabled': ({ provider: id, projectPath, skillId, enabled }) => {
        this.#skillOverrides.set(skillId, enabled)
        this.#push('skills.changed', { provider: id, projectPath })
        return { enabled }
      },
      'mcp.list': (params) => ({
        capabilities: {
          inventory: true,
          add: false,
          update: false,
          remove: false,
          reload: true,
          startOAuth: false,
          cancelOAuth: false,
        },
        servers: provider(params.provider).mcp,
      }),

      'usage.summary': (params) => {
        const id = 'threadId' in params ? this.#thread(params.threadId).provider : params.provider
        const account =
          'threadId' in params ? this.#thread(params.threadId).accountId : params.accountId
        const more = this.#moreAccounts.find((one) => one.id === account)
        const limits = more
          ? [
              {
                label: 'Session',
                usedPercent: more.usedPercent,
                resetsAt: now() + 3 * 60 * 60_000,
              },
            ]
          : this.#usageResetAt !== undefined && id === 'claude-code'
            ? [
                {
                  label: 'Session',
                  usedPercent: now() < this.#usageResetAt ? 100 : 0,
                  resetsAt: this.#usageResetAt,
                },
              ]
            : (demoProvider(id)?.limits(now()) ?? [])
        const tokens = {
          inputTokens: 184_000,
          cachedInputTokens: 131_000,
          outputTokens: 22_400,
          reasoningTokens: 6_100,
          totalTokens: 212_500,
        }
        return {
          session: tokens,
          today: { ...tokens, totalTokens: 1_284_000, inputTokens: 1_102_000 },
          limits,
          limitSource: demoProvider(id)
            ? { provider: id, status: 'ready', limits, checkedAt: now(), origin: 'read' }
            : { provider: id, status: 'unavailable', reason: 'unsupported' },
        }
      },
      'usage.history': ({ range }) => this.#usageHistory(range),
      'profile.stats': () => demoProfile(this.#now()),
      'chatImport.scan': () => this.#imports.scan(),
      'chatImport.start': (params) => {
        const job = this.#imports.start('chats' in params ? params.chats : [])
        const step = () => {
          const next = this.#imports.step(3)
          if (!next) return
          this.#push('chatImport.progress', next)
          if (next.state === 'running') this.#later(this.#timing.stepMs, step)
        }
        this.#later(this.#timing.stepMs, step)
        return job
      },
      'chatImport.stop': () => {
        const job = this.#imports.step(0, true)
        if (job) this.#push('chatImport.progress', job)
        return job ?? null
      },
      'schedules.list': () => ({ schedules: this.#schedules.list() }),
      'schedules.save': ({ id, setup }) => {
        const saved = this.#schedules.save(id, setup)
        this.#push('schedules.changed', { schedules: this.#schedules.list() })
        return saved
      },
      'schedules.setPaused': ({ id, paused }) => {
        const saved = this.#schedules.setPaused(id, paused)
        if (!saved) throw new Error('This schedule does not exist in the design sandbox.')
        this.#push('schedules.changed', { schedules: this.#schedules.list() })
        return saved
      },
      'schedules.remove': ({ id }) => {
        this.#schedules.remove(id)
        this.#push('schedules.changed', { schedules: this.#schedules.list() })
        return {}
      },
      'usage.consumeReset': () => ({ outcome: 'nothingToReset' }),
      // A stand-in for an engine's own limit-reset dialog: it spends nothing and ends on any key.
      'usage.openLimitReset': () => {
        const terminalId = `reset-${randomId()}`
        this.#resetTerminals.add(terminalId)
        this.#later(this.#timing.stepMs, () =>
          this.#push('terminal.output', {
            terminalId,
            data: 'Design sandbox: a stand-in for the agent’s own limit-reset dialog. Nothing is spent here.\r\nPress any key to close it. ',
          }),
        )
        return { terminalId }
      },

      'sidebar.settings': () => this.#sidebar,
      'sidebar.updateSettings': ({ mode, autoSettleDays }) => {
        this.#sidebar = {
          mode: mode ?? this.#sidebar.mode,
          autoSettleDays:
            autoSettleDays === undefined ? this.#sidebar.autoSettleDays : autoSettleDays,
        }
        this.#push('sidebar.settings', this.#sidebar)
        return this.#sidebar
      },
      'subagents.settings': () => this.#subagents,
      'subagents.updateSettings': (settings) => {
        this.#subagents = { ...this.#subagents, ...settings }
        return this.#subagents
      },
      'phone.status': () => ({
        available: false,
        enabled: false,
        listening: false,
        port: 4320,
        serverName: 'Design sandbox',
        addresses: [],
        devices: [],
      }),

      'projects.list': () => ({
        projects: this.#projects.map((project) => ({
          path: project.path,
          name: project.name,
          pinned: project.pinned,
          createdAt: project.createdAt,
          ...(project.chat ? { chat: true } : {}),
          sessions: [...this.#threads.values()]
            .filter((thread) => thread.projectPath === project.path)
            .sort((a, b) => b.createdAt - a.createdAt)
            .map((thread) => ({
              id: thread.id,
              title: thread.title,
              provider: thread.provider,
              ...(thread.accountId ? { accountId: thread.accountId } : {}),
              createdAt: thread.createdAt,
              running: this.#runs.has(thread.id) || thread.at !== undefined,
              pinned: thread.pinned,
              status: this.#sessionStatus(thread),
              unread: thread.unread,
              lifecycle: thread.lifecycle,
              ...(thread.settings.model ? { model: thread.settings.model } : {}),
              lastActiveAt: thread.lastActiveAt,
              lastSaid: this.#lastSaid(thread),
            })),
        })),
      }),
      // A chat without a project: the server makes it a folder of its own (as a real one does).
      'projects.createChatFolder': () => {
        const name = `chat-${this.#projects.length + 1}`
        const path = `C:\\Users\\demo\\AppData\\chats\\${name}`
        const createdAt = Date.now()
        this.#projects.push({
          path,
          name,
          pinned: false,
          createdAt,
          branch: 'main',
          branches: ['main'],
          files: [],
          chat: true,
        })
        return { path, name, pinned: false, createdAt, chat: true }
      },
      'projects.pin': ({ path, pinned }) => {
        this.#project(path).pinned = pinned
        return {}
      },
      'projects.rename': ({ path, name }) => {
        this.#project(path).name = name
        return {}
      },
      'projects.remove': ({ path }) => {
        this.#projects = this.#projects.filter((project) => project.path !== path)
        for (const thread of this.#threads.values()) {
          if (thread.projectPath === path) this.#threads.delete(thread.id)
        }
        return {}
      },

      'workspace.info': ({ path }) => {
        const project = this.#project(path)
        const dirty = project.files.length > 4
        return {
          branch: project.branch,
          added: dirty ? 6 : 0,
          removed: dirty ? 5 : 0,
          dirtyFiles: dirty ? 2 : 0,
        }
      },
      'workspace.branches': ({ path }) => ({ branches: this.#project(path).branches }),
      'workspace.switchBranch': ({ path, branch }) => {
        const project = this.#project(path)
        project.branch = branch
        if (!project.branches.includes(branch)) project.branches.push(branch)
        return { branch, added: 0, removed: 0, dirtyFiles: 0 }
      },
      'workspace.diff': (params) => ({
        threadId: params.threadId ?? '',
        version: 'sandbox',
        files: [],
      }),
      'pullRequests.list': () => ({
        account: {
          available: false,
          authenticated: false,
          error: 'GitHub is not connected in the design sandbox.',
        },
        items: [],
        fetchedAt: now(),
        truncated: false,
      }),
      'pullRequests.forCheckout': (params) => ({
        available: true,
        branch: this.#projectFor(params).branch,
        defaultBranch: 'main',
        fetchedAt: now(),
      }),

      'thread.start': (params) => {
        const project = this.#project(params.workspacePath)
        provider(params.provider)
        const id = `chat-${randomId()}`
        const approval = params.approval ?? 'auto'
        this.#threads.set(id, {
          id,
          projectPath: project.path,
          title: 'New session',
          provider: params.provider,
          createdAt: now(),
          lastActiveAt: now(),
          pinned: false,
          unread: false,
          lifecycle: ACTIVE,
          approval,
          settings: {
            ...(params.model ? { model: params.model } : {}),
            ...(params.effort ? { effort: params.effort } : {}),
            ...(params.serviceTier ? { serviceTier: params.serviceTier } : {}),
            approval,
            ...(params.questions ? { questions: params.questions } : {}),
          },
          log: [],
          queue: [],
          held: false,
          tokens: 0,
        })
        return { threadId: id }
      },
      'thread.history': (params) => {
        const thread = this.#thread(params.threadId)
        thread.unread = false
        const after = params.afterSeq
        return {
          events:
            after === undefined ? thread.log : thread.log.filter((entry) => entry.seq > after),
          running: this.#runs.has(thread.id) || thread.at !== undefined,
          approval: thread.approval,
        }
      },
      'thread.sendTurn': (params) => this.#submit(params),
      'thread.respondToApproval': ({ threadId, approvalId, decision }) => {
        this.#answer(this.#thread(threadId), approvalId, decision !== 'deny')
        return {}
      },
      'thread.interrupt': ({ threadId }) => {
        this.#interrupt(threadId)
        return {}
      },
      'thread.queue': ({ threadId }) => {
        const thread = this.#thread(threadId)
        return { items: [...thread.queue], canSteer: this.#canSteer(thread) }
      },
      'thread.steerQueuedTurn': (params) => this.#steer(params),
      'thread.deleteQueuedTurn': ({ threadId, queuedTurnId }) => {
        const thread = this.#thread(threadId)
        const before = thread.queue.length
        thread.queue = thread.queue.filter((item) => item.id !== queuedTurnId)
        if (thread.queue.length === before) {
          throw new Error('That queued prompt already started or was removed.')
        }
        this.#pushQueue(thread)
        return {}
      },
      'thread.moveQueuedTurn': ({ threadId, queuedTurnId, direction }) => {
        const thread = this.#thread(threadId)
        const from = thread.queue.findIndex((item) => item.id === queuedTurnId)
        const to = from + (direction === 'up' ? -1 : 1)
        const moving = thread.queue[from]
        const other = thread.queue[to]
        if (from < 0 || !moving || !other) return {}
        thread.queue[from] = other
        thread.queue[to] = moving
        this.#pushQueue(thread)
        return {}
      },
      'thread.settings': ({ threadId }) => this.#thread(threadId).settings,
      'thread.setSettings': ({ threadId, model, effort, serviceTier }) => {
        const thread = this.#thread(threadId)
        thread.settings = {
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
          ...(serviceTier ? { serviceTier } : {}),
          approval: thread.approval,
          ...(thread.settings.questions ? { questions: thread.settings.questions } : {}),
        }
        this.#pushSettings(thread)
        return thread.settings
      },
      'thread.respondToUserInput': ({ threadId, requestId }) => {
        const thread = this.#thread(threadId)
        const run = this.#runs.get(threadId)
        if (run?.question?.id !== requestId) return {}
        this.#endQuestion(thread, run)
        this.#advance(thread, run)
        return {}
      },
      'thread.questionWait': ({ threadId, requestId, hold }) => {
        const run = this.#runs.get(threadId)
        if (run?.question?.id !== requestId) return { wait: null }
        if (hold) this.#waitForAnswer(this.#thread(threadId), run)
        const { ends } = run.question
        return {
          wait: ends ? { leftMs: Math.max(0, ends.at - this.#now()), ofMs: ends.ofMs } : null,
        }
      },
      'thread.setQuestions': ({ threadId, questions }) => {
        const thread = this.#thread(threadId)
        thread.settings = { ...thread.settings, questions }
        this.#pushSettings(thread)
        const run = this.#runs.get(threadId)
        if (run) this.#waitForAnswer(thread, run)
        return thread.settings
      },
      'thread.setApproval': ({ threadId, approval }) => {
        const thread = this.#thread(threadId)
        thread.approval = approval
        thread.settings = { ...thread.settings, approval }
        return {}
      },
      'thread.changeProvider': (params) => {
        const thread = this.#thread(params.threadId)
        if (params.when && params.provider === thread.provider) {
          const accountId = params.accountId ?? 'default'
          if (this.#runs.has(thread.id) && accountId !== (thread.accountId ?? 'default')) {
            thread.settings = { ...thread.settings, nextAccountId: accountId }
            this.#pushSettings(thread)
            if (params.when === 'stop') this.#interrupt(thread.id)
            return { waiting: true }
          }
          this.#moveAccount(thread, accountId)
          return {}
        }
        if (this.#runs.has(thread.id) || thread.queue.length > 0) {
          throw new Error('Wait for the current turn to finish before switching providers.')
        }
        provider(params.provider)
        thread.provider = params.provider
        thread.settings = {
          ...(params.model ? { model: params.model } : {}),
          ...(params.effort ? { effort: params.effort } : {}),
          approval: params.approval ?? thread.approval,
        }
        this.#record(thread, {
          type: 'item.completed',
          item: {
            id: `notice-${randomId()}`,
            turnId: '',
            type: 'notice',
            status: 'completed',
            notice: {
              kind: 'provider',
              provider: params.provider,
              ...(params.model ? { model: params.model } : {}),
            },
            createdAt: now(),
          },
        })
        this.#pushSettings(thread)
        return {}
      },
      'thread.rename': ({ threadId, title }) => {
        this.#thread(threadId).title = title
        return {}
      },
      'thread.pin': ({ threadId, pinned }) => {
        this.#thread(threadId).pinned = pinned
        return {}
      },
      'thread.delete': ({ threadId }) => {
        if (this.#runs.has(threadId)) this.#interrupt(threadId)
        this.#threads.delete(threadId)
        return {}
      },
      'thread.settle': ({ threadId }) =>
        this.#setLifecycle(threadId, { state: 'settled', settledAt: now(), reason: 'manual' }),
      'thread.unsettle': ({ threadId, undo }) => this.#unshelve(threadId, undo),
      'thread.snooze': ({ threadId, wakeAt }) => this.#snooze(threadId, wakeAt),
      'thread.unsnooze': ({ threadId, undo }) => this.#unshelve(threadId, undo),
      'thread.setKeepActive': ({ threadId, keepActive }) =>
        this.#setLifecycle(threadId, { state: 'active', keepActive }),
      'thread.until': ({ threadId }) => ({ until: this.#until.get(threadId) ?? null }),
      'thread.setUntil': ({ threadId, command, rounds }) => {
        const running = this.#runs.has(threadId)
        const until: ThreadUntil = {
          command,
          rounds: rounds ?? 5,
          round: 0,
          phase: running ? 'working' : 'checking',
          since: now(),
        }
        this.#setUntil(threadId, until)
        return { until }
      },
      'thread.stopUntil': ({ threadId }) => {
        this.#setUntil(threadId, null)
        return {}
      },
      'thread.checkTurn': ({ threadId, turnId, provider, agent, model }) =>
        this.#checkTurn(this.#thread(threadId), turnId, {
          provider,
          ...(agent ? { agent } : {}),
          ...(model ? { model } : {}),
        }),
      'thread.stopCheck': ({ itemId }) => {
        this.#checks.get(itemId)?.('interrupted')
        return {}
      },
      'thread.diff': ({ threadId }) => ({ threadId, version: 'sandbox', files: [] }),
      'thread.checkpoints': () => ({ checkpoints: [] }),
      'thread.subagents': () => ({ subagents: [] }),
      'thread.unsavedWork': () => ({ isolated: false, uncommitted: false }),
      'search.sessions': (params) => this.#search(params),

      'terminal.open': () => {
        const terminalId = `terminal-${randomId()}`
        this.#later(this.#timing.stepMs, () =>
          this.#push('terminal.output', {
            terminalId,
            data: 'Design sandbox: there is no shell here, so nothing you type runs.\r\n$ ',
          }),
        )
        return { terminalId }
      },
      'terminal.input': ({ terminalId, data }) => {
        if (this.#resetTerminals.delete(terminalId)) {
          this.#push('terminal.exit', { terminalId, exitCode: 0 })
          return {}
        }
        this.#push('terminal.output', { terminalId, data: data.replace(/\r/g, '\r\n$ ') })
        return {}
      },
      'terminal.close': ({ terminalId }) => {
        this.#push('terminal.exit', { terminalId, exitCode: 0 })
        return {}
      },
      'terminal.status': () => ({ status: 'running', output: '', outputOffset: 0, exitCode: null }),
    }
  }
}
