import { isInstalled, runCli, spawnCli } from '@harness/proc/cli'
import { killTree } from '@harness/proc/kill'
import type { ResultOf } from '@harness/contracts'

type Step = ResultOf<'github.progress'>
const env = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' }
const loginName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/
const host = ['--hostname', 'github.com']

// Never forward gh output or a login URL supplied by a process. Only the requesting
// connection can retrieve its short-lived device code.
export class GitHubSettings {
  private sessions = new WeakMap<object, { step: Step; stop: () => void }>()
  constructor(private changed: () => void) {}

  async accounts(): Promise<ResultOf<'github.accounts'>> {
    if (!(await isInstalled('gh'))) return { available: false, accounts: [] }
    const result = await runCli('gh', ['auth', 'status', '--json', 'hosts', ...host], 15000, {
      env,
    })
    if (!result.stdout.trim() && /not logged in/i.test(result.stderr ?? ''))
      return { available: true, accounts: [] }
    const entries = JSON.parse(result.stdout)?.hosts?.['github.com'] ?? []
    const accounts = []
    for (const entry of entries) {
      if (typeof entry?.login === 'string' && loginName.test(entry.login))
        accounts.push({
          login: entry.login,
          active: entry.active === true,
          ok: entry.state === 'success',
        })
    }
    return { available: true, accounts }
  }

  async change(action: 'switch' | 'logout', login: string) {
    const { accounts } = await this.accounts()
    if (!accounts.some((a) => a.login === login && (action === 'logout' || a.ok)))
      throw Error('Account unavailable.')
    const result = await runCli('gh', ['auth', action, ...host, '--user', login], 15000, { env })
    if (result.code !== 0) throw Error('Could not change the GitHub account.')
    this.changed()
    return {}
  }

  progress(owner: object): Step {
    return this.sessions.get(owner)?.step ?? { step: 'idle' }
  }
  cancel(owner: object) {
    const session = this.sessions.get(owner)
    this.sessions.delete(owner)
    session?.stop()
    return {}
  }

  start(owner: object): Step {
    const old = this.progress(owner)
    if (old.step === 'starting' || old.step === 'code') return old
    const child = spawnCli('gh', ['auth', 'login', '--web', ...host], { env })
    let buffer = ''
    let finished = false
    const finish = (step: Step, stop = false) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      buffer = ''
      if (stop) void killTree(child)
      session.step = step
      if (step.step === 'done') this.changed()
    }
    const timer = setTimeout(() => finish({ step: 'failed' }, true), 16 * 60_000)
    timer.unref()
    const session = {
      step: { step: 'starting' } as Step,
      stop: () => finish({ step: 'idle' }, true),
    }
    this.sessions.set(owner, session)
    const read = (chunk: Buffer) => {
      if (finished || session.step.step !== 'starting') return
      buffer = (buffer + chunk.toString('utf8')).slice(-1024)
      const code = /one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})\b/i.exec(buffer)?.[1]
      if (code) {
        buffer = ''
        session.step = { step: 'code', code: code.toUpperCase() }
      }
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.on('error', () => finish({ step: 'failed' }))
    child.on('close', (code) => finish({ step: code === 0 ? 'done' : 'failed' }))
    child.stdin.on('error', () => undefined)
    child.stdin.end()
    return session.step
  }
}
