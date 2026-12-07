/**
 * Claude Code, asked through its own control messages: the tool is started as it is for
 * any app that drives it (stream-json on stdin and stdout, no prompt sent, so nothing is
 * spent), and answers who is signed in, the plan's limits, and runs its browser sign-in.
 * An account is a config folder (`CLAUDE_CONFIG_DIR`); the built-in one is the tool's own.
 */
import type { AgentLimit } from '@yolren/contracts'
import { JsonLines, openInBrowser, runTool, within, type Tool } from './cli'
import type { Driver, Reading } from './driver'

type Json = Record<string, unknown>

/** No project settings, no MCP servers, no commands, nothing saved: only the account. */
const ARGS = [
  '-p',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--verbose',
  '--setting-sources',
  '',
  '--strict-mcp-config',
  '--no-session-persistence',
  '--disable-slash-commands',
]

const START_MS = 20_000
const USAGE_MS = 15_000
const SIGN_IN_MS = 10 * 60_000

const env = (dir: string | undefined) => (dir ? { CLAUDE_CONFIG_DIR: dir } : {})

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : '')
const record = (value: unknown): Json | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null

/** One Claude Code process answering control requests. */
class Control {
  private readonly lines: JsonLines
  private readonly waiting = new Map<
    string,
    { resolve: (answer: Json) => void; reject: (error: Error) => void }
  >()
  private count = 0

  constructor(tool: Tool, dir: string | undefined, cwd: string) {
    this.lines = new JsonLines(tool, ARGS, { env: env(dir), cwd })
    this.lines.onMessage = (message) => {
      if (message['type'] !== 'control_response') return
      const response = record(message['response'])
      const asker = response && this.waiting.get(text(response['request_id']))
      if (!response || !asker) return
      this.waiting.delete(text(response['request_id']))
      if (response['subtype'] === 'success') asker.resolve(record(response['response']) ?? {})
      else asker.reject(new Error(text(response['error']) || 'Claude Code refused the request'))
    }
    void this.lines.exited.then(() => {
      for (const asker of this.waiting.values())
        asker.reject(new Error(lastLine(this.lines.said) || 'Claude Code stopped'))
      this.waiting.clear()
    })
  }

  ask(request: Json, ms: number, what: string): Promise<Json> {
    const id = `yolren-${++this.count}`
    const answer = new Promise<Json>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      if (!this.lines.write({ type: 'control_request', request_id: id, request }))
        reject(new Error('Claude Code isn’t running'))
    })
    return within(answer, ms, what).finally(() => this.waiting.delete(id))
  }

  close(now = false) {
    return this.lines.close(now)
  }
}

const lastLine = (said: string) => said.trim().split('\n').pop()?.trim().slice(0, 200) ?? ''

const titled = (word: string) =>
  word
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase())

const CLOUDS: Record<string, string> = {
  bedrock: 'Amazon Bedrock',
  anthropicAws: 'Amazon Bedrock',
  vertex: 'Google Vertex AI',
  anthropicGoogleCloud: 'Google Vertex AI',
  foundry: 'Microsoft Foundry',
  gateway: 'Enterprise gateway',
}

/** Who the process says it is, from its first answer's `account`. */
function accountOf(account: Json | null): Pick<Reading, 'signedIn' | 'email' | 'plan' | 'org'> & {
  metered?: boolean
} {
  if (!account) return { signedIn: false }
  const email = text(account['email'])
  const org = text(account['organization'])
  const subscription = text(account['subscriptionType'])
  const cloud = text(account['apiProvider'])
  const keyed = text(account['apiKeySource'])
  const who = { ...(email ? { email } : {}), ...(org ? { org } : {}) }
  if (cloud && cloud !== 'firstParty')
    return { signedIn: true, ...who, plan: CLOUDS[cloud] ?? titled(cloud), metered: true }
  if (keyed && keyed !== 'none') return { signedIn: true, ...who, plan: 'API key', metered: true }
  // "Claude Ultra" names the plan itself; the plain status word would only say "max".
  if (subscription)
    return { signedIn: true, ...who, plan: titled(subscription.replace(/^claude\s+/i, '')) }
  if (email) return { signedIn: true, ...who }
  const token = text(account['tokenSource'])
  if (token && token !== 'none') return { signedIn: true, plan: 'Token' }
  return { signedIn: false }
}

const percent = (value: unknown) => Math.max(0, Math.min(100, Math.round(Number(value) || 0)))
const time = (value: unknown) => {
  const at = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(at) ? { resetsAt: at } : {}
}

/** The fixed windows of older answers, which have no `limits` list. */
const FIXED: [key: string, label: string, kind: AgentLimit['kind']][] = [
  ['five_hour', '5-hour limit', 'session'],
  ['seven_day', 'Weekly', 'week'],
  ['seven_day_opus', 'Weekly · Opus', 'model'],
  ['seven_day_sonnet', 'Weekly · Sonnet', 'model'],
]

/**
 * A usage answer's limits. Newer tools list them ready to show (`limits`: the session, the
 * week, a week per model); older ones have a key per window. Either way the ids are the
 * windows' own names, so a window keeps its id from one read to the next.
 */
export function limitsOf(rates: Json): AgentLimit[] {
  const out: AgentLimit[] = []
  const listed = Array.isArray(rates['limits']) ? rates['limits'] : null
  if (listed) {
    for (const each of listed) {
      const row = record(each)
      if (!row) continue
      const kind = text(row['kind'])
      const model = text(record(record(row['scope'])?.['model'])?.['display_name'])
      const base = { percent: percent(row['percent']), ...time(row['resets_at']) }
      if (kind === 'session')
        out.push({ id: 'five_hour', label: '5-hour limit', kind: 'session', ...base })
      else if (kind === 'weekly_all')
        out.push({ id: 'seven_day', label: 'Weekly', kind: 'week', ...base })
      else if (kind === 'weekly_scoped' && model)
        out.push({ id: `model:${model}`, label: `Weekly · ${model}`, kind: 'model', ...base })
      else if (kind)
        out.push({ id: kind, label: titled(kind), kind: model ? 'model' : 'other', ...base })
    }
    if (out.length) return out
  }
  for (const [key, label, kind] of FIXED) {
    const window = record(rates[key])
    if (!window || window['utilization'] == null) continue
    out.push({
      id: key,
      label,
      kind,
      percent: percent(window['utilization']),
      ...time(window['resets_at']),
    })
  }
  const scoped = Array.isArray(rates['model_scoped']) ? rates['model_scoped'] : []
  for (const each of scoped) {
    const row = record(each)
    const model = text(row?.['display_name'])
    if (!row || !model || row['utilization'] == null) continue
    out.push({
      id: `model:${model}`,
      label: `Weekly · ${model}`,
      kind: 'model',
      percent: percent(row['utilization']),
      ...time(row['resets_at']),
    })
  }
  return out
}

export const claude: Driver = {
  id: 'claude',
  name: 'Claude Code',
  tool: 'claude',
  install: 'Install Claude Code, then come back: claude.com/claude-code',

  async read(tool, dir, cwd): Promise<Reading> {
    const control = new Control(tool, dir, cwd)
    try {
      const first = await control.ask({ subtype: 'initialize' }, START_MS, 'Claude Code')
      const version = text(first['claude_code_version'])
      const who = accountOf(record(first['account']))
      const reading: Reading = { ...who, ...(version ? { version } : {}) }
      if (!who.signedIn) return reading
      // The limits are worth having but never required: without them the sign-in still stands.
      const usage = await control
        .ask({ subtype: 'get_usage', skip_behaviors: true }, USAGE_MS, 'Reading the limits')
        .catch(() => null)
      if (!usage) return reading
      const rates = record(usage['rate_limits'])
      if (rates) {
        const limits = limitsOf(rates)
        if (limits.length) reading.limits = limits
      } else if (usage['rate_limits_available'] === false && !text(usage['subscription_type'])) {
        // No plan and no plan limits: billed by use.
        reading.metered = true
        reading.limits = []
      } else if (usage['rate_limits_available'] === true) {
        // The usage service refused for now; the tool remembers that for a while.
        reading.refused = true
      }
      return reading
    } finally {
      await control.close()
    }
  },

  signIn(tool, dir, cwd, opened) {
    const control = new Control(tool, dir, cwd)
    let cancelled = false
    const done = (async () => {
      try {
        await control.ask({ subtype: 'initialize' }, START_MS, 'Claude Code')
        const pages = await control.ask(
          { subtype: 'claude_authenticate', loginWithClaudeAi: true },
          30_000,
          'Starting the sign-in',
        )
        if (cancelled) throw new Error('Sign-in cancelled')
        if (!openInBrowser(text(pages['automaticUrl'])))
          throw new Error('Claude Code gave no sign-in page')
        opened()
        await control.ask(
          { subtype: 'claude_oauth_wait_for_completion' },
          SIGN_IN_MS,
          'The sign-in',
        )
        // It finishes writing the new sign-in before it goes.
        await control.close()
      } catch (error) {
        await control.close(true)
        throw cancelled ? new Error('Sign-in cancelled') : error
      }
    })()
    return {
      done,
      cancel() {
        cancelled = true
        void control.close(true)
      },
    }
  },

  async signOut(tool, dir, cwd) {
    await runTool(tool, ['auth', 'logout'], { env: env(dir), cwd, timeout: 20_000 })
  },
}
