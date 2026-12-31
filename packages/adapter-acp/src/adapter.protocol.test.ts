import type { DomainEvent } from '@harness/contracts'
import type {
  JsonRpcRequestOptions,
  JsonRpcValue,
  ParsedJsonRpcRequestOptions,
  ServerRequestHandler,
} from '@harness/proc'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcpAdapter, type AcpLaunchOptions, type AcpRpc } from './adapter.js'

vi.mock('@harness/proc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@harness/proc')>()),
  spawnCli: vi.fn(() => ({ pid: 1 })),
  StdioJsonRpc: class {
    constructor() {
      if (!agent) throw new Error('no stand-in agent')
      return agent
    }
  },
}))

type Answers = Record<string, JsonRpcValue | ((params: JsonRpcValue) => JsonRpcValue)>

/** An agent that answers as the protocol's own pages show it (agentclientprotocol.com, v1). */
class StandInAgent implements AcpRpc {
  readonly asked: { method: string; params: JsonRpcValue }[] = []
  readonly told: string[] = []
  #onRequest: ServerRequestHandler = (_method, _params, respond) => respond(null)
  #onNotification: (method: string, params: JsonRpcValue | undefined) => void = () => undefined
  #endPrompt: ((result: JsonRpcValue) => void) | undefined

  constructor(readonly answers: Answers) {}

  onStderr(): void {}
  onNotification(handler: (method: string, params: JsonRpcValue | undefined) => void): void {
    this.#onNotification = handler
  }
  onServerRequest(handler: ServerRequestHandler): void {
    this.#onRequest = handler
  }
  request(
    method: string,
    params?: unknown,
    options?: JsonRpcRequestOptions,
  ): Promise<JsonRpcValue | undefined>
  request<Result>(
    method: string,
    params: unknown,
    options: ParsedJsonRpcRequestOptions<Result>,
  ): Promise<Result>
  async request<Result>(
    method: string,
    params: unknown = {},
    options: JsonRpcRequestOptions | ParsedJsonRpcRequestOptions<Result> = {},
  ): Promise<JsonRpcValue | undefined | Result> {
    const sent = JSON.parse(JSON.stringify(params)) as JsonRpcValue
    this.asked.push({ method, params: sent })
    const known = this.answers[method]
    const answer =
      method === 'session/prompt'
        ? await new Promise<JsonRpcValue>((resolve) => (this.#endPrompt = resolve))
        : typeof known === 'function'
          ? known(sent)
          : (known ?? {})
    return 'result' in options ? options.result.parse(answer) : answer
  }
  notify(method: string): void {
    this.told.push(method)
  }
  dispose(): void {}

  methods(): string[] {
    return this.asked.map(({ method }) => method)
  }
  paramsOf(method: string): JsonRpcValue[] {
    return this.asked.filter((one) => one.method === method).map(({ params }) => params)
  }
  say(method: string, params: JsonRpcValue): void {
    this.#onNotification(method, params)
  }
  update(update: JsonRpcValue): void {
    this.say('session/update', { sessionId: 'sess-1', update })
  }
  ask(method: string, params: JsonRpcValue, id: number): Promise<JsonRpcValue> {
    return new Promise((resolve) => this.#onRequest(method, params, resolve, id))
  }
  endPrompt(stopReason = 'end_turn'): void {
    this.#endPrompt?.({ stopReason })
  }
}

let agent: StandInAgent | undefined
let adapter: AcpAdapter | undefined

const LAUNCH: AcpLaunchOptions = { name: 'Stand-in', command: 'stand-in' }
const CHAT = 'acp-stand-in-sess-1'

function open(answers: Answers, launch: AcpLaunchOptions = LAUNCH) {
  const one = new StandInAgent({
    initialize: { protocolVersion: 1 },
    'session/new': { sessionId: 'sess-1' },
    ...answers,
  })
  agent = one
  const opened = new AcpAdapter('stand-in', launch)
  adapter = opened
  const events: DomainEvent[] = []
  opened.on('event', (event) => events.push(event))
  return { agent: one, adapter: opened, events }
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const last = <T extends DomainEvent['type']>(events: DomainEvent[], type: T) =>
  events.findLast((event): event is Extract<DomainEvent, { type: T }> => event.type === type)

afterEach(async () => {
  await adapter?.dispose()
  adapter = undefined
  agent = undefined
})

describe('an agent that sends null for what it has not', () => {
  it('starts all the same', async () => {
    const { adapter } = open({
      initialize: {
        protocolVersion: 1,
        agentInfo: null,
        agentCapabilities: {
          loadSession: null,
          promptCapabilities: { image: null, audio: null },
          mcpCapabilities: null,
          sessionCapabilities: null,
        },
        authMethods: null,
      },
      'session/new': {
        sessionId: 'sess-1',
        modes: null,
        configOptions: [
          { id: 'fast', name: null, type: 'boolean', currentValue: null },
          // Not an option at all: it must not take the session with it.
          'later',
        ],
      },
    })
    await expect(adapter.startThread('C:\\repo')).resolves.toMatchObject({ id: CHAT })
    expect(adapter.capabilities.images).toBe(false)
    expect(adapter.resumable).toBe(false)
  })
})

describe('a saved chat of an agent that resumes without replaying it', () => {
  it('opens with session/resume, and only where the agent has no session/load', async () => {
    const resumes = open({
      initialize: {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } },
      },
    })
    await expect(resumes.adapter.resumeThread(CHAT, 'C:\\repo')).resolves.toMatchObject({
      id: CHAT,
    })
    expect(resumes.adapter.resumable).toBe(true)
    expect(resumes.agent.paramsOf('session/resume')).toEqual([
      { sessionId: 'sess-1', cwd: 'C:\\repo', mcpServers: [] },
    ])
    await resumes.adapter.dispose()

    const loads = open({
      initialize: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
      },
    })
    await loads.adapter.resumeThread(CHAT, 'C:\\repo')
    expect(loads.agent.methods()).toContain('session/load')
    expect(loads.agent.methods()).not.toContain('session/resume')
  })
})

describe('looking whether an agent is signed in', () => {
  it('leaves no empty chat behind in the agent', async () => {
    const { agent, adapter } = open({
      initialize: {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { close: {}, delete: {} } },
      },
    })
    await expect(adapter.probeSession()).resolves.toMatchObject({ signedIn: true })
    expect(agent.paramsOf('session/delete')).toEqual([{ sessionId: 'sess-1' }])
    expect(agent.methods()).not.toContain('session/close')
  })

  it('stays signed in where the agent will not take the chat back', async () => {
    const { adapter } = open({
      initialize: {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { delete: {} } },
      },
      'session/delete': () => {
        throw new Error('not now')
      },
    })
    await expect(adapter.probeSession()).resolves.toMatchObject({ signedIn: true })
  })

  it('asks one that can say so, and opens no session where it is not signed in', async () => {
    const out = open({
      initialize: { protocolVersion: 1, agentCapabilities: { auth: { status: {} } } },
      'auth/status': { state: 'unauthenticated' },
    })
    await expect(out.adapter.probeSession()).resolves.toEqual({ signedIn: false, models: [] })
    expect(out.agent.methods()).not.toContain('session/new')

    const unsure = open({
      initialize: { protocolVersion: 1, agentCapabilities: { auth: { status: {} } } },
      'auth/status': { state: 'unknown' },
    })
    await expect(unsure.adapter.probeSession()).resolves.toMatchObject({ signedIn: true })
  })
})

const option = (id: string, category: string, currentValue: string, values: string[]) => ({
  id,
  name: id,
  category,
  type: 'select',
  currentValue,
  options: values.map((value) => ({ value, name: value })),
})

describe('options the agent changes by itself', () => {
  it('sets the chosen model again with the next message, and only the efforts it has now', async () => {
    const { agent, adapter } = open({
      'session/new': {
        sessionId: 'sess-1',
        configOptions: [
          option('model', 'model', 'large', ['large', 'small']),
          option('effort', 'thought_level', 'low', ['low', 'high']),
        ],
      },
    })
    await adapter.startThread('C:\\repo', { model: 'large' })
    agent.asked.length = 0
    // As the page on config options shows it: rate limited, the agent took another model.
    agent.update({
      sessionUpdate: 'config_option_update',
      configOptions: [
        option('model', 'model', 'small', ['large', 'small']),
        option('effort', 'thought_level', 'off', ['off']),
      ],
    })
    await adapter.sendTurn(CHAT, 'Go on', [], { model: 'small', effort: 'high' })
    // It is on that model already, and an effort it no longer has is not sent.
    expect(agent.paramsOf('session/set_config_option')).toEqual([])
    agent.endPrompt()
    await tick()
    await adapter.sendTurn(CHAT, 'Go on', [], { model: 'large' })
    expect(agent.paramsOf('session/set_config_option')).toEqual([
      { sessionId: 'sess-1', configId: 'model', value: 'large' },
    ])
  })
})

describe('a plan mode of the agent that a message to build ends', () => {
  const modes = (...ids: string[]) => ({
    currentModeId: ids[0]!,
    availableModes: ids.map((id) => ({ id, name: id })),
  })
  const after = async (answers: Answers) => {
    const { agent, adapter } = open(answers)
    await adapter.startThread('C:\\repo')
    agent.update({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' })
    agent.asked.length = 0
    await adapter.sendTurn(CHAT, 'Build it')
    return agent.asked.filter(({ method }) => method !== 'session/prompt')
  }

  it('goes to the mode the agent has for building', async () => {
    expect(
      await after({ 'session/new': { sessionId: 'sess-1', modes: modes('build', 'plan') } }),
    ).toEqual([{ method: 'session/set_mode', params: { sessionId: 'sess-1', modeId: 'build' } }])
  })

  it('goes there by the config option where the agent has one', async () => {
    expect(
      await after({
        'session/new': {
          sessionId: 'sess-1',
          configOptions: [option('mode', 'mode', 'code', ['code', 'plan'])],
        },
      }),
    ).toEqual([
      {
        method: 'session/set_config_option',
        params: { sessionId: 'sess-1', configId: 'mode', value: 'code' },
      },
    ])
  })

  it('goes back to the one it had, not to one that only answers questions', async () => {
    const to = async (...ids: string[]) =>
      (await after({ 'session/new': { sessionId: 'sess-1', modes: modes(...ids) } })).map(
        ({ params }) => (params as { modeId?: string }).modeId,
      )
    // Kilo's `ask` changes nothing; a name nobody knows here is right where it was in it.
    expect(await to('code', 'ask', 'plan')).toEqual(['code'])
    expect(await to('debug', 'code', 'plan')).toEqual(['debug'])
    // Opened in its plan mode, nobody saw the one before.
    expect(await to('plan', 'ask', 'code')).toEqual(['code'])
  })

  it('never picks one by itself that may ask for nothing', async () => {
    expect(
      await after({ 'session/new': { sessionId: 'sess-1', modes: modes('plan', 'yolo') } }),
    ).toEqual([])
  })
})

describe('a question an agent asks as a form', () => {
  const FORM = {
    sessionId: 'sess-1',
    mode: 'form',
    message: 'How should I approach this refactoring?',
    requestedSchema: {
      type: 'object',
      properties: {
        strategy: { type: 'string', enum: ['conservative', 'balanced', 'aggressive'] },
      },
      required: ['strategy'],
    },
  }
  const running = async () => {
    const started = open({})
    await started.adapter.startThread('C:\\repo')
    await started.adapter.sendTurn(CHAT, 'Refactor')
    return started
  }

  it('says at the start that it can be asked, by forms alone', async () => {
    const { agent } = await running()
    expect(agent.paramsOf('initialize')).toEqual([
      expect.objectContaining({
        clientCapabilities: expect.objectContaining({ elicitation: { form: {} } }),
      }),
    ])
  })

  it('is asked in the chat and answered in the form it came in', async () => {
    const { agent, adapter, events } = await running()
    const answer = agent.ask('elicitation/create', FORM, 43)
    const { request } = last(events, 'user_input.requested')!
    expect(request.questions).toEqual([
      expect.objectContaining({
        question: 'How should I approach this refactoring?',
        allowOther: false,
        options: ['conservative', 'balanced', 'aggressive'].map((one) => ({
          label: one,
          description: one,
        })),
      }),
    ])
    adapter.respondToUserInput(request.id, { [request.questions[0]!.id]: ['balanced'] })
    await expect(answer).resolves.toEqual({ action: 'accept', content: { strategy: 'balanced' } })
    expect(last(events, 'user_input.resolved')?.id).toBe(request.id)
  })

  it('is declined when skipped, and cancelled by Stop', async () => {
    const { agent, adapter, events } = await running()
    const skipped = agent.ask('elicitation/create', FORM, 43)
    adapter.respondToUserInput(last(events, 'user_input.requested')!.request.id, {})
    await expect(skipped).resolves.toEqual({ action: 'decline' })
    const stopped = agent.ask('elicitation/create', FORM, 44)
    await adapter.interrupt()
    await expect(stopped).resolves.toEqual({ action: 'cancel' })
    await expect(agent.ask('elicitation/create', FORM, 45)).resolves.toEqual({ action: 'cancel' })
  })

  it('refuses an address to open, which was never offered', async () => {
    const { agent } = await running()
    await expect(() =>
      agent.ask(
        'elicitation/create',
        { sessionId: 'sess-1', mode: 'url', url: 'https://agent.example.com', message: 'Go' },
        44,
      ),
    ).rejects.toThrow('Invalid params')
  })
})

describe('a request the agent takes back', () => {
  it('leaves no card behind', async () => {
    const { agent, adapter, events } = open({})
    await adapter.startThread('C:\\repo')
    await adapter.sendTurn(CHAT, 'Run it')
    const permission = (toolCallId: string, id: number) =>
      agent.ask(
        'session/request_permission',
        {
          sessionId: 'sess-1',
          toolCall: { toolCallId, title: 'npm test', kind: 'execute' },
          options: [{ optionId: 'yes', kind: 'allow_once', name: 'Allow' }],
        },
        id,
      )
    const first = permission('call-1', 3)
    let waits = true
    void permission('call-2', 4).then(() => (waits = false))
    agent.say('$/cancel_request', { requestId: 3 })
    await expect(first).resolves.toEqual({ outcome: { outcome: 'cancelled' } })
    expect(
      events.flatMap((event) => (event.type === 'approval.resolved' ? [event.id] : [])),
    ).toEqual(['call-1'])
    await tick()
    expect(waits).toBe(true)
  })
})
