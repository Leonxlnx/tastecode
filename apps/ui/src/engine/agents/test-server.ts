/**
 * For the agents half's tests: a small TasteCode server behind the classic client's
 * `TestTransport`, which checks every answer and push against the real protocol. Six
 * providers of every shape the server has (a provider with further accounts, one signed out,
 * one not installed, one whose chats all name a harness, ACP with one agent, API with one
 * connection) and what each answers.
 */
import { TestTransport } from '../lib/test-transport.js'
import type { Capabilities, MethodName, Model, ResultOf } from '../core/dev'

type Status = ResultOf<'providers.list'>['providers'][number]
type Account = ResultOf<'accounts.list'>['accounts'][number]

export const caps = (over: Partial<Capabilities> = {}): Capabilities => ({
  steer: false,
  fork: false,
  interrupt: true,
  reasoningItems: true,
  approvals: true,
  images: true,
  ...over,
})

const DIRECT = { agent: 'optional', connection: false, direct: true } as const

export const model = (id: string, over: Partial<Model> = {}): Model => ({
  id,
  displayName: id,
  isDefault: false,
  reasoningEfforts: ['low', 'medium', 'high'],
  defaultReasoningEffort: 'medium',
  serviceTiers: [],
  ...over,
})

export function serverState() {
  const providers: Status[] = [
    {
      id: 'claude-code',
      displayName: 'Claude Code',
      installed: true,
      version: '2.1.0',
      auth: 'unauthenticated',
      capabilities: caps({ multipleAccounts: true, userInput: true }),
      setup: {
        installUrl: 'https://example.com/claude',
        installCommand: 'npm install -g example-claude',
        login: 'app',
      },
      source: DIRECT,
    },
    {
      id: 'codex',
      displayName: 'Codex',
      installed: true,
      version: '0.80.0',
      auth: 'authenticated',
      capabilities: caps({ autoReview: true, multipleAccounts: true, fork: true }),
      setup: { installUrl: 'https://example.com/codex', login: 'app' },
      source: DIRECT,
    },
    {
      id: 'cursor',
      displayName: 'Grok Build',
      installed: false,
      auth: 'unknown',
      capabilities: caps({ approvals: false, interrupt: false, images: false }),
      setup: {
        installUrl: 'https://example.com/cursor',
        // A script's encoded payload: something to run, not to type.
        installCommand: `powershell.exe -EncodedCommand ${'A'.repeat(200)}`,
        login: 'provider',
      },
      source: DIRECT,
    },
    {
      id: 'pi',
      displayName: 'Pi',
      installed: true,
      auth: 'unknown',
      capabilities: caps({ askFirst: false }),
      setup: { installUrl: 'https://example.com/pi', login: 'provider' },
      source: { agent: 'required', connection: false, direct: true },
    },
    {
      id: 'acp',
      displayName: 'ACP',
      installed: true,
      auth: 'unknown',
      capabilities: caps(),
      source: { agent: 'required', connection: false, direct: false },
    },
    {
      id: 'api',
      displayName: 'API connection',
      installed: true,
      auth: 'unknown',
      capabilities: caps({ approvals: false }),
      source: { agent: 'none', connection: true, direct: false },
    },
  ]
  const accounts: Account[] = [
    { id: 'default', provider: 'codex', label: 'Default', managed: false },
    {
      id: 'acc-2',
      provider: 'codex',
      label: 'Work',
      home: 'E:/data/accounts/codex-acc-2',
      managed: true,
      email: 'work@example.com',
    },
    { id: 'default', provider: 'claude-code', label: 'Default', managed: false },
  ]
  return {
    providers,
    accounts,
    active: { codex: 'default' } as Partial<Record<string, string>>,
    roster: null as string[] | null,
    signedIn: new Set(['codex@default', 'acp:gemini@default']),
    models: {
      'claude-code': [model('claude-opus', { isDefault: true }), model('claude-haiku')],
      codex: [
        model('gpt-a', { isDefault: true, reasoningEfforts: ['low', 'medium', 'high', 'xhigh'] }),
        model('gpt-old', { deprecated: true }),
      ],
      'acp:gemini': [model('gemini-pro', { reasoningEfforts: [] })],
      'api:c1': [model('custom-model')],
    } as Record<string, Model[]>,
    limits: {
      codex: [{ id: 'five_hour', label: '5-hour limit', usedPercent: 40, windowMinutes: 300 }],
    } as Record<string, ResultOf<'usage.summary'>['limits']>,
  }
}

const TOKENS = {
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  totalTokens: 0,
}

/** `around`: for a test that holds an answer back (a sign-in that's slow to come). */
export function testServer(
  state = serverState(),
  around?: (method: MethodName, answer: () => unknown) => unknown,
) {
  const answer = (method: MethodName, params: never): unknown => {
    const p = params as Record<string, string | undefined>
    const key = (provider?: string, agent?: string) => (agent ? `${provider}:${agent}` : provider)
    switch (method) {
      case 'providers.list':
        return { providers: state.providers }
      case 'acp.agents':
        return {
          agents: [
            {
              id: 'gemini',
              name: 'Gemini CLI',
              installed: true,
              verified: true,
              setup: { installUrl: 'https://example.com/gemini', login: 'provider' },
            },
            {
              id: 'copilot',
              name: 'GitHub Copilot',
              installed: false,
              verified: true,
              setup: { installUrl: 'https://example.com/copilot', login: 'provider' },
            },
          ],
        }
      case 'harnesses.list':
        return {
          harnesses: [
            {
              id: 'wrap',
              displayName: 'My Codex wrapper',
              provider: 'codex',
              command: 'wrap',
              args: [],
            },
          ],
        }
      case 'connections.list':
        return {
          connections: [
            {
              id: 'c1',
              displayName: 'My OpenRouter',
              preset: 'openrouter',
              transport: 'openai-compatible',
              baseUrl: 'https://openrouter.ai/api/v1',
              enabled: true,
              credentialConfigured: true,
            },
          ],
        }
      case 'connections.models':
        return { models: state.models[`api:${p['connectionId']}`] ?? [] }
      case 'providers.roster':
        return { keys: state.roster }
      case 'accounts.list':
        return { accounts: state.accounts, active: state.active }
      case 'models.list':
        return { models: state.models[key(p['provider'], p['agent'])!] ?? [] }
      case 'auth.status': {
        const signedIn = state.signedIn.has(
          `${key(p['provider'], p['agent'])}@${p['accountId'] ?? 'default'}`,
        )
        return signedIn ? { signedIn, email: 'me@example.com', plan: 'pro' } : { signedIn }
      }
      case 'usage.summary': {
        const limits = state.limits[p['provider']!]
        return {
          session: TOKENS,
          today: TOKENS,
          limits: limits ?? [],
          limitSource: limits
            ? { provider: p['provider'], status: 'ready', limits }
            : { provider: p['provider'], status: 'unavailable', reason: 'unsupported' },
        }
      }
      case 'auth.startLogin':
        return { loginId: 'login-1', authUrl: 'https://example.com/sign-in' }
      case 'providers.launch':
        return { terminalId: 'login-term' }
      case 'terminal.status':
        return { status: 'running', output: '', outputOffset: 0, exitCode: null }
      case 'terminal.input':
      case 'terminal.resize':
      case 'terminal.close':
      case 'auth.cancelLogin':
      case 'auth.signOut':
      case 'accounts.remove':
        return {}
      case 'accounts.setActive':
        state.active[p['provider']!] = p['accountId']
        return {}
      case 'accounts.create': {
        const account = {
          id: 'acc-3',
          provider: p['provider'],
          label: p['label'],
          home: 'E:/data/accounts/acc-3',
          managed: true,
        }
        state.accounts.push(account as Account)
        return { account }
      }
      default:
        throw new Error(`Unhandled test request: ${method}`)
    }
  }
  const transport = new TestTransport((method, params) =>
    around
      ? around(method, () => answer(method, params as never))
      : answer(method, params as never),
  )
  return { state, transport }
}
