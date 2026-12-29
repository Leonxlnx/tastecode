import { methods } from '@harness/contracts'
import type { ChatInfo, ChatPart, ChatSetup, HostMessage } from '@yolren/contracts'
import { createConnection } from '../core/connection'
import type {
  ApprovalRequest,
  Capabilities,
  DomainEvent,
  Item,
  MethodName,
  Model,
  ProviderId,
  ThreadSettings,
} from '../core/dev'
import { createProjectsStore } from '../core/projects'
import type {
  ChatClientMessage,
  Kept,
  RosterStore,
  ServerProject,
  ServerSession,
  Source,
} from '../core/types'
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import type { Entry } from './mirror'
import { createChatService } from './service'

export type Answers = Partial<{ [M in MethodName]: (params: never) => unknown }>

export const makeModel = (
  id: string,
  displayName: string,
  isDefault: boolean,
  reasoningEfforts: string[] = [],
): Model => ({ id, displayName, isDefault, reasoningEfforts, serviceTiers: [] })

export const makeSource = (
  provider: ProviderId,
  name: string,
  capabilities: Partial<Capabilities> = {},
  models: Model[] = [],
): Source => ({
  id: provider,
  ref: { provider },
  name,
  installed: true,
  auth: 'authenticated',
  capabilities: {
    steer: false,
    fork: false,
    interrupt: true,
    reasoningItems: true,
    approvals: true,
    images: true,
    ...capabilities,
  },
  models,
  modelsState: 'ready',
})

export const makeRoster = (
  sources: Source[],
  defaults: { source: string; model: string },
): RosterStore => ({
  known: true,
  sources: () => sources,
  source: (id) => sources.find((one) => one.id === id),
  defaults: () => defaults,
  activeAccount: () => undefined,
  subscribe: () => () => {},
})

export function memoryKept(limitBytes?: number): Kept & { all: Map<string, string> } {
  const all = new Map<string, string>()
  return {
    all,
    getItem: (key) => all.get(key) ?? null,
    setItem: (key, value) => {
      if (limitBytes !== undefined && value.length > limitBytes) {
        throw new Error('QuotaExceededError')
      }
      all.set(key, value)
    },
  }
}

export const makeSession = (over: Partial<ServerSession> & { id: string }): ServerSession => ({
  title: 'Chat',
  provider: 'codex',
  status: 'idle',
  running: false,
  createdAt: 100,
  lastActiveAt: 200,
  ...over,
})

export const makeProject = (
  sessions: ServerSession[],
  over: Partial<Omit<ServerProject, 'sessions'>> = {},
): ServerProject => ({
  path: 'E:/work/app',
  name: 'app',
  pinned: false,
  createdAt: 1,
  ...over,
  sessions,
})

export const turnStarted = (id = 't1', threadId = 'th-1', createdAt = 1000): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId, status: 'running', createdAt },
})

export const turnCompleted = (
  turnId = 't1',
  status: 'completed' | 'interrupted' | 'failed' = 'completed',
  completedAt?: number,
): DomainEvent => ({
  type: 'turn.completed',
  turnId,
  status,
  ...(completedAt === undefined ? {} : { completedAt }),
})

export const itemOf = (over: Partial<Item> & Pick<Item, 'id' | 'type'>): Item => ({
  turnId: 't1',
  status: 'completed',
  createdAt: 1000,
  ...over,
})

export const itemStarted = (over: Partial<Item> & Pick<Item, 'id' | 'type'>): DomainEvent => ({
  type: 'item.started',
  item: itemOf({ ...over, status: 'started' }),
})

export const itemCompleted = (over: Partial<Item> & Pick<Item, 'id' | 'type'>): DomainEvent => ({
  type: 'item.completed',
  item: itemOf(over),
})

export const approvalRequested = (
  request: Partial<ApprovalRequest> & Pick<ApprovalRequest, 'id' | 'kind'>,
): DomainEvent => ({
  type: 'approval.requested',
  request: { createdAt: 1001, ...request },
})

export const approvalResolved = (id: string, resolvedAt = 1003): DomainEvent => ({
  type: 'approval.resolved',
  id,
  resolvedAt,
})

export const eventLog = (events: DomainEvent[], from = 1): Entry[] =>
  events.map((event, index) => ({ seq: from + index, event }))

export const emptyHistory = (over: Record<string, unknown> = {}) => ({
  events: [],
  running: false,
  page: { olderCursor: null, snapshotSeq: 0 },
  ...over,
})

export const runningHistory = (
  turnId = 't1',
  over: Record<string, unknown> = {},
  threadId = 'th-1',
) => ({
  events: [{ seq: 1, event: turnStarted(turnId, threadId) }],
  running: true,
  page: { olderCursor: null, snapshotSeq: 1 },
  ...over,
})

export const queuedItems = (id: string, text: string, held = true) => ({
  items: [{ id, text, attachments: [], createdAt: 10 }],
  canSteer: false,
  held,
})

export function deferred<T = unknown>() {
  let resolve: (value: T) => void = () => {}
  let reject: (error: Error) => void = () => {}
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type SendMessage = Extract<ChatClientMessage, { type: 'chat.send' }>
type SendExtras = Omit<SendMessage, 'type' | 'chat' | 'parts' | 'setup'> & {
  chat?: string
  setup?: ChatSetup
}

export function createChatHarness(options: {
  roster: RosterStore
  projects: ServerProject[]
  answers?: Answers
  defaults?: Answers
  kept?: Kept & { all: Map<string, string> }
  defaultSetup?: ChatSetup
  connect?: boolean
  recovers?: boolean
}) {
  const kept = options.kept ?? memoryKept()
  const handlers: Record<string, (params: never) => unknown> = {
    'projects.list': () => ({ projects: options.projects }),
    'projects.createChatFolder': () => ({
      path: 'E:/data/chats/new',
      name: 'new',
      pinned: false,
      createdAt: 9,
      chat: true,
    }),
    'projects.remove': () => ({}),
    'thread.history': () => emptyHistory(),
    'thread.settings': () => ({}),
    'thread.queue': () => ({ items: [], canSteer: false, held: false }),
    'thread.until': () => ({ until: null }),
    'thread.rename': () => ({}),
    'backgroundModel.generateTitle': () => ({ title: 'Named', applied: true }),
    ...options.defaults,
    ...options.answers,
  }
  const resolver: TestRequestResolver = (method, params) => {
    methods[method].params.parse(params)
    const answer = handlers[method]
    if (!answer) throw new Error(`Unhandled test request: ${method}`)
    return answer(params as never)
  }
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const projects = createProjectsStore(connection)
  const out: HostMessage[] = []
  const service = createChatService({
    connection,
    projects,
    roster: options.roster,
    kept,
    ...(options.recovers === undefined ? {} : { recovers: options.recovers }),
    emit: (message) => out.push(message),
  })
  if (options.connect) connection.connect()

  const asked = (method: MethodName) =>
    transport.requests.filter((r) => r.method === method).map((r) => r.params)
  const of = <T extends HostMessage['type']>(type: T) =>
    out.filter((m): m is Extract<HostMessage, { type: T }> => m.type === type)
  const infoUpdates = (chat = 'th-1'): Array<Partial<ChatInfo>> => {
    const list: Array<Partial<ChatInfo>> = []
    for (const msg of out) {
      if (msg.type === 'chat.history' && msg.chat === chat) list.push(msg.info)
      if (msg.type === 'chat.events' && msg.chat === chat)
        for (const ev of msg.events) if ('info' in ev) list.push(ev.info)
    }
    return list
  }
  const latestInfo = (chat = 'th-1'): Partial<ChatInfo> =>
    Object.assign({}, ...infoUpdates(chat)) as Partial<ChatInfo>
  const setupHistory = (chat = 'th-1'): Array<ChatInfo['setup']> =>
    infoUpdates(chat).flatMap((info) => (info.setup ? [info.setup] : []))
  const watch = () => service.handle({ type: 'chat.watch' })
  const open = (chat = 'th-1') => service.handle({ type: 'chat.open', chat })
  const setSetup = (setup: Partial<ChatSetup> & { account?: string }, chat = 'th-1') =>
    service.handle({ type: 'chat.setup', chat, setup })
  const send = (textOrParts: string | ChatPart[], over: SendExtras = {}) => {
    const { chat = 'th-1', setup, ...rest } = over
    const parts = typeof textOrParts === 'string' ? [{ text: textOrParts }] : textOrParts
    const resolved = setup ?? latestInfo(chat).setup ?? options.defaultSetup!
    service.handle({ type: 'chat.send', ...rest, chat, parts, setup: resolved })
  }
  const pushEvent = (event: DomainEvent, seq: number, threadId = 'th-1') =>
    transport.emit('thread.event', { threadId, event, seq })
  const pushSettings = (settings: ThreadSettings, threadId = 'th-1') =>
    transport.emit('thread.settings', { threadId, settings })

  return {
    service,
    transport,
    projects,
    kept,
    out,
    /** What the server answers, which may change on the way. */
    answers: handlers,
    asked,
    of,
    latestInfo,
    setupHistory,
    watch,
    open,
    setSetup,
    send,
    pushEvent,
    pushSettings,
  }
}
