/**
 * Codex, asked through its app-server (`codex app-server`: JSON-RPC, a line each way on
 * stdin and stdout): who is signed in, the plan's limits, and its ChatGPT sign-in in the
 * browser. An account is a `CODEX_HOME` folder; the built-in one is the tool's own.
 */
import type { AgentLimit } from '@yolren/contracts'
import { JsonLines, openInBrowser, runTool, within, type Tool } from './cli'
import type { Driver, Reading } from './driver'

type Json = Record<string, unknown>

const START_MS = 30_000
const ASK_MS = 20_000
const SIGN_IN_MS = 10 * 60_000

const env = (dir: string | undefined) => (dir ? { CODEX_HOME: dir } : {})

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : '')
const record = (value: unknown): Json | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null

/** One app-server process: requests answered by id, and what it tells unasked. */
class Server {
  private readonly lines: JsonLines
  private readonly waiting = new Map<
    number,
    { resolve: (answer: Json) => void; reject: (error: Error) => void }
  >()
  private count = 0
  onNotice: (method: string, params: Json) => void = () => {}

  constructor(tool: Tool, dir: string | undefined, cwd: string) {
    this.lines = new JsonLines(tool, ['app-server'], { env: env(dir), cwd })
    this.lines.onMessage = (message) => {
      const id = message['id']
      const method = text(message['method'])
      if (method && id === undefined) return this.onNotice(method, record(message['params']) ?? {})
      // Something it asks of its client (an approval): nothing here can answer it.
      if (method || typeof id !== 'number') return
      const asker = this.waiting.get(id)
      if (!asker) return
      this.waiting.delete(id)
      const error = record(message['error'])
      if (error) asker.reject(new Error(text(error['message']) || 'Codex refused the request'))
      else asker.resolve(record(message['result']) ?? {})
    }
    void this.lines.exited.then(() => {
      const said = this.lines.said.trim().split('\n').pop()?.trim().slice(0, 200)
      for (const asker of this.waiting.values()) asker.reject(new Error(said || 'Codex stopped'))
      this.waiting.clear()
    })
  }

  ask(method: string, params: Json | undefined, ms: number, what = 'Codex'): Promise<Json> {
    const id = ++this.count
    const answer = new Promise<Json>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      const sent = this.lines.write(params === undefined ? { id, method } : { id, method, params })
      if (!sent) reject(new Error('Codex isn’t running'))
    })
    return within(answer, ms, what).finally(() => this.waiting.delete(id))
  }

  /** The handshake every app-server wants first. */
  async start() {
    await this.ask(
      'initialize',
      {
        clientInfo: { name: 'yolren', title: 'Yolren', version: '0.1.0' },
        capabilities: {
          experimentalApi: false,
          optOutNotificationMethods: ['rawResponseItem/completed', 'rawResponse/completed'],
        },
      },
      START_MS,
    )
    this.lines.write({ method: 'initialized' })
  }

  /** Settles when the process has gone. */
  get exited() {
    return this.lines.exited
  }

  close(now = false) {
    return this.lines.close(now)
  }
}

const titled = (word: string) =>
  word
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase())

const PLANS: Record<string, string> = {
  free: 'Free',
  go: 'Go',
  plus: 'Plus',
  pro: 'Pro',
  prolite: 'Pro Lite',
  promax: 'Pro Max',
  // ChatGPT Team is called Business now.
  team: 'Business',
  business: 'Business',
  enterprise: 'Enterprise',
  edu: 'Edu',
}

/** Who is signed in, from `account/read`. */
function accountOf(answer: Json): Pick<Reading, 'signedIn' | 'email' | 'plan' | 'org' | 'metered'> {
  const account = record(answer['account'])
  if (!account) {
    // No account, yet none needed: a provider of the user's own, billed by use.
    return answer['requiresOpenaiAuth'] === false
      ? { signedIn: true, plan: 'Custom provider', metered: true }
      : { signedIn: false }
  }
  const type = text(account['type'])
  if (type !== 'chatgpt')
    return { signedIn: true, plan: type === 'apiKey' ? 'API key' : titled(type), metered: true }
  const email = text(account['email'])
  const org = text(account['workspaceName'])
  const plan = text(account['planType'])
  return {
    signedIn: true,
    ...(email ? { email } : {}),
    ...(org ? { org } : {}),
    ...(plan && plan !== 'unknown' ? { plan: PLANS[plan] ?? titled(plan) } : {}),
  }
}

function windowLabel(mins: number, fallback: string) {
  if (!mins) return fallback
  if (mins === 10_080) return 'Weekly'
  if (mins % 1440 === 0) return mins === 1440 ? 'Daily limit' : `${mins / 1440}-day limit`
  if (mins % 60 === 0) return `${mins / 60}-hour limit`
  return `${mins}-minute limit`
}

/**
 * The limits in a `account/rateLimits/read` answer: a snapshot per limit, each with a
 * primary (short) and a secondary (long) window. The `codex` limit is every model's; any
 * other is one model's own.
 */
export function limitsOf(answer: Json): AgentLimit[] {
  const byId = record(answer['rateLimitsByLimitId'])
  const snapshots = (byId ? Object.values(byId) : [answer['rateLimits']])
    .map(record)
    .filter((each): each is Json => each !== null)
  const out: AgentLimit[] = []
  for (const snapshot of snapshots) {
    const key = text(snapshot['limitId']) || 'codex'
    const own = key !== 'codex'
    const name = text(snapshot['limitName']) || key
    for (const slot of ['primary', 'secondary'] as const) {
      const window = record(snapshot[slot])
      if (!window) continue
      const mins = Number(window['windowDurationMins']) || 0
      const resets = Number(window['resetsAt']) || 0
      const label = windowLabel(mins, slot === 'primary' ? 'Usage limit' : 'Weekly')
      out.push({
        id: `${key}:${slot}`,
        label: own ? `${label} · ${name}` : label,
        percent: Math.max(0, Math.min(100, Math.round(Number(window['usedPercent']) || 0))),
        // Seconds from older servers, milliseconds from newer ones.
        ...(resets ? { resetsAt: resets < 1e12 ? resets * 1000 : resets } : {}),
        kind: own
          ? 'model'
          : (mins ? mins >= 10_080 : slot === 'secondary')
            ? 'week'
            : (mins ? mins === 300 : slot === 'primary')
              ? 'session'
              : 'other',
      })
    }
  }
  return out
}

export const codex: Driver = {
  id: 'codex',
  name: 'Codex',
  tool: 'codex',
  install: 'Install Codex, then come back: npm i -g @openai/codex',

  async read(tool, dir, cwd): Promise<Reading> {
    const said = await runTool(tool, ['--version'], { env: env(dir), timeout: 10_000 })
    const version = /\d+\.\d+\.\d+[\w.-]*/.exec(said.stdout)?.[0]
    const server = new Server(tool, dir, cwd)
    try {
      await server.start()
      const who = accountOf(await server.ask('account/read', { refreshToken: false }, ASK_MS))
      const reading: Reading = { ...who, ...(version ? { version } : {}) }
      if (!who.signedIn || who.metered) return who.metered ? { ...reading, limits: [] } : reading
      // Worth having, never required: older servers take the request without its option.
      const rates = await server
        .ask('account/rateLimits/read', { excludeResetCreditDetails: true }, ASK_MS)
        .catch(() => server.ask('account/rateLimits/read', undefined, ASK_MS))
        .catch(() => null)
      if (rates) {
        const limits = limitsOf(rates)
        if (limits.length) reading.limits = limits
      }
      return reading
    } finally {
      await server.close()
    }
  },

  signIn(tool, dir, cwd, opened) {
    const server = new Server(tool, dir, cwd)
    let cancelled = false
    let loginId = ''
    const done = (async () => {
      try {
        await server.start()
        const finished = new Promise<void>((resolve, reject) => {
          server.onNotice = (method, params) => {
            if (method !== 'account/login/completed') return
            const id = text(params['loginId'])
            if (id && loginId && id !== loginId) return
            if (params['success']) resolve()
            else reject(new Error(text(params['error']) || 'The sign-in didn’t go through'))
          }
          // Gone before it finished (cancelled, or it crashed): the wait ends with it.
          void server.exited.then(() => reject(new Error('Codex stopped')))
        })
        // Its failure is reported through the wait below, not left unhandled meanwhile.
        finished.catch(() => {})
        const begun = await server.ask('account/login/start', { type: 'chatgpt' }, START_MS)
        loginId = text(begun['loginId'])
        const page = text(begun['authUrl']) || text(begun['verificationUrl'])
        if (cancelled) throw new Error('Sign-in cancelled')
        if (!openInBrowser(page)) throw new Error('Codex gave no sign-in page')
        opened()
        await within(finished, SIGN_IN_MS, 'The sign-in')
        await server.close()
      } catch (error) {
        if (loginId) await server.ask('account/login/cancel', { loginId }, 3000).catch(() => {})
        await server.close(true)
        throw cancelled ? new Error('Sign-in cancelled') : error
      }
    })()
    return {
      done,
      cancel() {
        cancelled = true
        void server.close(true)
      },
    }
  },

  async signOut(tool, dir, cwd) {
    const server = new Server(tool, dir, cwd)
    try {
      await server.start()
      await server.ask('account/logout', undefined, ASK_MS)
    } finally {
      await server.close()
    }
  },
}
