import type { Agent, HostMessage } from '@yolren/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createConnection } from '../core/connection'
import { resetInstalls } from '../core/dev-agentset'
import { createRosterStore } from '../core/roster'
import { createAgentsService } from './service'
import { testServer } from './test-server'

const settle = async () => {
  for (let round = 0; round < 6; round += 1) await new Promise((done) => setTimeout(done, 0))
}

function start(
  change?: (state: ReturnType<typeof testServer>['state']) => void,
  options: {
    around?: Parameters<typeof testServer>[1]
    completeWithinMs?: number
  } = {},
) {
  const server = testServer(undefined, options.around)
  change?.(server.state)
  const connection = createConnection(server.transport)
  const roster = createRosterStore(connection)
  const heard: HostMessage[] = []
  const service = createAgentsService({
    connection,
    roster,
    emit: (one) => heard.push(one),
    ...(options.completeWithinMs ? { completeWithinMs: options.completeWithinMs } : {}),
  })
  /** The agents as the window last heard them. */
  const agents = (): Agent[] => {
    const last = heard.filter((one) => one.type === 'agents.state').at(-1)
    return last?.type === 'agents.state' ? last.agents : []
  }
  const agent = (id: string) => agents().find((one) => one.id === id)
  /** Whether the window's last roster was the first full one. */
  const complete = () => {
    const last = heard.filter((one) => one.type === 'agents.state').at(-1)
    return last?.type === 'agents.state' ? last.complete : undefined
  }
  return { ...server, service, heard, agents, agent, complete }
}

const asked = (transport: ReturnType<typeof testServer>['transport'], method: string) =>
  transport.requests.filter((request) => request.method === method).map((one) => one.params)

describe('agents service', () => {
  it('lets a configured ACP harness run without asking the built-in agent about its login', async () => {
    const { agent, service, transport } = start(undefined, {
      around: (method, answer) =>
        method === 'harnesses.list'
          ? {
              harnesses: [
                {
                  id: 'my-acp',
                  provider: 'acp',
                  command: 'test-agent',
                  args: [],
                  displayName: 'Test harness',
                },
              ],
            }
          : answer(),
    })
    service.handle({ type: 'agents.watch' })
    await settle()
    expect(agent('acp:my-acp')?.accounts[0]?.signedIn).toBeNull()
    expect(agent('acp:my-acp')?.models?.length).toBeGreaterThan(0)
    expect(asked(transport, 'auth.status')).not.toContainEqual(
      expect.objectContaining({ agent: 'my-acp' }),
    )
  })
  it('says nothing until the window watches', async () => {
    const { heard, service, agents } = start()
    await settle()
    expect(heard).toEqual([])
    service.handle({ type: 'agents.watch' })
    await settle()
    expect(agents().map((one) => one.id)).toEqual([
      'claude-code',
      'codex',
      'cursor',
      'pi',
      'codex:wrap',
      'api:c1',
    ])
  })

  // QA round 10, bug 4: the window learns which providers the build offers, so a chat on one
  // it leaves out can say so.
  it('names the providers the server lists, whether or not the roster shows them', async () => {
    // The user's roster shows Codex only; the server lists six providers.
    const { heard, service } = start((state) => {
      state.roster = ['codex']
    })
    service.handle({ type: 'agents.watch' })
    await settle()
    const last = heard.filter((one) => one.type === 'agents.state').at(-1)
    expect(last?.type === 'agents.state' ? last.offered : undefined).toEqual([
      'claude-code',
      'codex',
      'cursor',
      'pi',
      'acp',
      'api',
    ])
  })

  it("shows each agent's accounts, sign-in, models, modes and what it can do", async () => {
    const { service, agent } = start()
    service.handle({ type: 'agents.watch' })
    await settle()

    const codex = agent('codex')!
    expect(codex).toMatchObject({
      name: 'Codex',
      installed: true,
      version: '0.80.0',
      active: 'default',
      logo: 'openai',
      login: 'browser',
      modes: ['ask', 'auto', 'review', 'full'],
      can: { accounts: true, images: true, questions: false, stop: true },
    })
    expect(codex.accounts.map((one) => [one.id, one.builtIn, one.signedIn])).toEqual([
      ['default', true, true],
      ['acc-2', false, false],
    ])
    expect(codex.accounts[0]).toMatchObject({
      email: 'me@example.com',
      plan: 'pro',
      standing: 'ready',
      limits: [{ id: 'five_hour', label: '5-hour limit', percent: 40, kind: 'session' }],
    })
    // A deprecated model is left out while there are others; levels are the model's own.
    expect(codex.models).toEqual([
      {
        id: 'gpt-a',
        name: 'gpt-a',
        default: true,
        efforts: ['low', 'medium', 'high', 'xhigh'],
        effort: 'medium',
      },
    ])

    expect(agent('claude-code')).toMatchObject({
      install: { command: 'npm install -g example-claude', url: 'https://example.com/claude' },
      accounts: [{ id: 'default', signedIn: false, standing: 'off', limits: [] }],
    })

    // Not installed, approvals not declared, no stop, signs in with its own CLI.
    expect(agent('cursor')).toMatchObject({
      installed: false,
      login: 'cli',
      modes: ['auto', 'full'],
      can: { accounts: false, images: false, stop: false },
      install: { url: 'https://example.com/cursor' },
    })
    expect(agent('cursor')?.install?.command).toBeUndefined()
    // Asking first is declared unsupported; its chats need a harness, so no models.
    expect(agent('pi')).toMatchObject({ modes: ['auto', 'full'], models: [], can: { ask: false } })
    expect(codex.can?.ask).toBeUndefined()

    // A harness that lists no models runs whatever it's set up to.
    expect(agent('codex:wrap')?.models).toEqual([
      {
        id: '',
        name: 'Provider default',
        description: 'The model this provider is configured to use',
        default: true,
        efforts: [],
      },
    ])
    // An API connection is billed by use and has no plan limits to read.
    const api = agent('api:c1')!
    expect(api).toMatchObject({ name: 'My OpenRouter', logo: 'openrouter' })
    expect(api.can?.limits).toBe(false)
    expect(api.accounts).toMatchObject([{ id: 'default', signedIn: true, metered: true }])
    expect(api.login).toBeUndefined()
  })

  it('lets an agent that names no models run, once it is signed in', async () => {
    let answerModels: () => void = () => {}
    let signedIn = false
    let hold = false
    const { service, transport, agent, state } = start(
      (state) => {
        state.roster = ['codex', 'acp:gemini']
        state.models['acp:gemini'] = []
        state.signedIn.delete('acp:gemini@default')
      },
      {
        around: (method, answer) => {
          // Held: the list its sign-in asks for, once the refresh's own are read.
          if (method === 'auth.status') hold = signedIn
          if (method !== 'models.list' || !hold) return answer()
          return new Promise((resolve) => (answerModels = () => resolve(answer())))
        },
      },
    )
    const models = () => {
      const { models = [], modelsState } = agent('acp:gemini')!
      return [modelsState, ...models.map((model) => model.name)]
    }
    service.handle({ type: 'agents.watch' })
    await settle()
    // Signed out, it is the sign-in that is missing.
    expect(models()).toEqual(['ready'])

    state.signedIn.add('acp:gemini@default')
    signedIn = true
    service.handle({ type: 'agents.refresh', now: true })
    await settle()
    // The list from before the sign-in says nothing: it is asked again.
    expect(models()).toEqual(['loading'])
    answerModels()
    await settle()
    expect(models()).toEqual(['ready', 'Provider default'])
    expect(asked(transport, 'models.list')).toContainEqual({ provider: 'acp', agent: 'gemini' })
  })

  it('says a provider that reports no limits has none to show', async () => {
    const { service, agent } = start((state) => {
      state.signedIn.add('claude-code@default')
    })
    service.handle({ type: 'agents.watch' })
    await settle()
    // Claude Code's usage.summary answered "unsupported" in this server.
    expect(agent('claude-code')?.can?.limits).toBe(false)
    expect(agent('claude-code')?.accounts[0]?.limits).toEqual([])
    expect(agent('codex')?.can?.limits).toBeUndefined()
  })

  it('names an account by the label the user gave it, not by the server’s own', async () => {
    const { service, agent } = start()
    service.handle({ type: 'agents.watch' })
    await settle()
    const [own, work] = agent('codex')!.accounts
    // "Default" is the server's name for the account every provider has: it goes unnamed.
    expect(own?.label).toBeUndefined()
    expect(work).toMatchObject({ id: 'acc-2', label: 'Work', email: 'work@example.com' })
  })

  it('chooses, adds and removes accounts on the server', async () => {
    const { service, transport, agent } = start()
    service.handle({ type: 'agents.watch' })
    await settle()

    service.handle({ type: 'agents.use', agent: 'codex', account: 'acc-2' })
    await settle()
    expect(asked(transport, 'accounts.setActive')).toEqual([
      { provider: 'codex', accountId: 'acc-2' },
    ])
    expect(agent('codex')?.active).toBe('acc-2')

    // The account every provider has is never removed.
    service.handle({ type: 'agents.remove', agent: 'codex', account: 'default' })
    service.handle({ type: 'agents.remove', agent: 'codex', account: 'acc-2' })
    await settle()
    expect(asked(transport, 'accounts.remove')).toEqual([{ provider: 'codex', accountId: 'acc-2' }])

    // Only where the provider has further accounts.
    service.handle({ type: 'agents.add', agent: 'cursor' })
    service.handle({ type: 'agents.add', agent: 'claude-code' })
    await settle()
    expect(asked(transport, 'accounts.create')).toEqual([
      { provider: 'claude-code', label: 'Account 2', home: { kind: 'managed' } },
    ])
    // The new account goes straight to its sign-in.
    expect(asked(transport, 'auth.startLogin')).toEqual([
      { provider: 'claude-code', accountId: 'acc-3' },
    ])
  })

  it('adds one account for a double press', async () => {
    let letGo: () => void = () => {}
    const { service, transport } = start(undefined, {
      around: (method, answer) =>
        method === 'accounts.create'
          ? new Promise((resolve) => (letGo = () => resolve(answer())))
          : answer(),
    })
    service.handle({ type: 'agents.watch' })
    await settle()
    service.handle({ type: 'agents.add', agent: 'claude-code' })
    await settle()
    service.handle({ type: 'agents.add', agent: 'claude-code' })
    letGo()
    await settle()
    expect(asked(transport, 'accounts.create')).toHaveLength(1)
    expect(asked(transport, 'auth.startLogin')).toHaveLength(1)

    // Once it is there, the next press adds the next one.
    service.handle({ type: 'agents.add', agent: 'claude-code' })
    await settle()
    expect(asked(transport, 'accounts.create')).toHaveLength(2)
  })

  it('says why an account could not be added, and on no other account', async () => {
    let refuse = true
    const { service, agent } = start(undefined, {
      around: (method, answer) => {
        if (method === 'accounts.create' && refuse) throw new Error('No room for its folder')
        return answer()
      },
    })
    service.handle({ type: 'agents.watch' })
    await settle()
    service.handle({ type: 'agents.add', agent: 'claude-code' })
    await settle()
    expect(agent('claude-code')?.addProblem).toBe('No room for its folder')
    expect(agent('claude-code')?.accounts.map((one) => one.problem)).toEqual([undefined])
    expect(agent('claude-code')?.problem).toBeUndefined()
    expect(agent('codex')?.addProblem).toBeUndefined()

    refuse = false
    service.handle({ type: 'agents.add', agent: 'claude-code' })
    await settle()
    expect(agent('claude-code')?.addProblem).toBeUndefined()
  })

  it("reads one account's limits for a view that shows them", async () => {
    const { service, transport } = start()
    service.handle({ type: 'agents.watch' })
    await settle()
    const before = asked(transport, 'usage.summary').length
    service.handle({ type: 'agents.readLimits', agent: 'codex', account: 'default' })
    service.handle({ type: 'agents.readLimits', agent: 'codex', account: 'nobody' })
    await settle()
    expect(asked(transport, 'usage.summary').slice(before)).toEqual([
      { provider: 'codex', intent: 'visible' },
    ])
  })

  it('signs in through the browser and hears when it is done', async () => {
    const { service, transport, agent, state } = start()
    service.handle({ type: 'agents.watch' })
    await settle()

    service.handle({ type: 'agents.signIn', agent: 'claude-code', account: 'default' })
    await settle()
    expect(asked(transport, 'auth.startLogin')).toEqual([{ provider: 'claude-code' }])
    expect(agent('claude-code')?.accounts[0]?.signingIn).toBe('browser')

    state.signedIn.add('claude-code@default')
    transport.emit('auth.event', {
      provider: 'claude-code',
      loginId: 'login-1',
      success: true,
      error: null,
    })
    await settle()
    expect(agent('claude-code')?.accounts[0]).toMatchObject({ signedIn: true })
    expect(agent('claude-code')?.accounts[0]?.signingIn).toBeUndefined()
  })

  it('does not call an account signed out while its new sign-in is read', async () => {
    const reads: (() => void)[] = []
    let slow = false
    const { service, transport, agent, state } = start(undefined, {
      around: (method, answer) =>
        slow && method === 'auth.status'
          ? new Promise((done) => reads.push(() => done(answer())))
          : answer(),
    })
    service.handle({ type: 'agents.watch' })
    await settle()
    expect(agent('claude-code')?.accounts[0]).toMatchObject({ signedIn: false })
    service.handle({ type: 'agents.signIn', agent: 'claude-code', account: 'default' })
    await settle()
    slow = true
    state.signedIn.add('claude-code@default')
    transport.emit('auth.event', {
      provider: 'claude-code',
      loginId: 'login-1',
      success: true,
      error: null,
    })
    await settle()
    expect(agent('claude-code')?.accounts[0]?.signingIn).toBeUndefined()
    expect(agent('claude-code')?.accounts[0]).toMatchObject({ signedIn: null })
    for (const read of reads) read()
    await settle()
    expect(agent('claude-code')?.accounts[0]).toMatchObject({ signedIn: true })
  })

  describe('models after a sign-in', () => {
    /** Claude Code as an agent that lists no models while it is signed out. */
    const signedOut = () => {
      const server: { state?: ReturnType<typeof testServer>['state'] } = {}
      const made = start(
        (state) => {
          server.state = state
        },
        {
          around: (method, answer) => {
            if (method !== 'models.list') return answer()
            const listed = answer() as { models: { id: string }[] }
            const claude = listed.models.some((one) => one.id === 'claude-opus')
            if (claude && !server.state!.signedIn.has('claude-code@default'))
              throw new Error('Not signed in')
            return listed
          },
        },
      )
      const listings = () =>
        asked(made.transport, 'models.list').filter(
          (one) => (one as { provider: string }).provider === 'claude-code',
        ).length
      return { ...made, listings }
    }

    it('lists them once the sign-in in the app is done', async () => {
      const { service, transport, agent, state, listings } = signedOut()
      service.handle({ type: 'agents.watch' })
      await settle()
      expect(agent('claude-code')).toMatchObject({ models: [], modelsState: 'failed' })

      state.signedIn.add('claude-code@default')
      transport.emit('auth.event', {
        provider: 'claude-code',
        loginId: 'login-1',
        success: true,
        error: null,
      })
      await settle()
      expect(agent('claude-code')).toMatchObject({ modelsState: 'ready' })
      expect(agent('claude-code')?.models?.map((one) => one.id)).toEqual([
        'claude-opus',
        'claude-haiku',
      ])
      expect(listings()).toBe(2)
    })

    it('lists them once a sign-in made elsewhere is noticed, and not again after', async () => {
      const { service, agent, state, listings } = signedOut()
      service.handle({ type: 'agents.watch' })
      await settle()
      service.check('claude-code', undefined)
      await settle()
      // Still signed out: nothing to list.
      expect(listings()).toBe(1)
      state.signedIn.add('claude-code@default')
      service.check('claude-code', undefined)
      await settle()
      expect(agent('claude-code')).toMatchObject({ modelsState: 'ready' })
      service.check('claude-code', undefined)
      await settle()
      expect(listings()).toBe(2)
    })
  })

  it('cancels a sign-in and keeps a failed one’s reason', async () => {
    const { service, transport, agent } = start()
    service.handle({ type: 'agents.watch' })
    await settle()
    service.handle({ type: 'agents.signIn', agent: 'claude', account: 'default' })
    await settle()
    service.handle({ type: 'agents.cancelSignIn', agent: 'claude-code', account: 'default' })
    await settle()
    expect(asked(transport, 'auth.cancelLogin')).toEqual([
      { provider: 'claude-code', loginId: 'login-1' },
    ])
    expect(agent('claude-code')?.accounts[0]?.signingIn).toBeUndefined()

    transport.emit('auth.event', {
      provider: 'claude-code',
      loginId: 'login-2',
      success: false,
      error: 'The browser window was closed',
    })
    await settle()
    expect(agent('claude-code')?.accounts[0]?.problem).toBe('The browser window was closed')
  })

  describe('a sign-in cancelled before its page is known', () => {
    const slowStart = () => {
      const starts: Array<{ resolve: () => void; reject: (error: Error) => void }> = []
      const made = start(undefined, {
        around: (method, answer) =>
          method === 'auth.startLogin'
            ? new Promise((resolve, reject) => {
                const id = `login-${starts.length + 1}`
                starts.push({
                  resolve: () => resolve({ ...(answer() as object), loginId: id }),
                  reject,
                })
              })
            : answer(),
      })
      const opened: string[] = []
      vi.stubGlobal('window', { open: (url: string) => opened.push(url) })
      return { ...made, starts, opened }
    }
    afterEach(() => vi.unstubAllGlobals())
    const row = { agent: 'claude-code', account: 'default' }

    it('stays cancelled: no page opens and the login on the server is ended', async () => {
      const { service, transport, agent, starts, opened } = slowStart()
      service.handle({ type: 'agents.watch' })
      await settle()
      service.handle({ type: 'agents.signIn', ...row })
      await settle()
      expect(agent('claude-code')?.accounts[0]?.signingIn).toBe('starting')
      service.handle({ type: 'agents.cancelSignIn', ...row })
      await settle()
      starts[0]!.resolve()
      await settle()
      expect(opened).toEqual([])
      expect(asked(transport, 'auth.cancelLogin')).toEqual([
        { provider: 'claude-code', loginId: 'login-1' },
      ])
      expect(agent('claude-code')?.accounts[0]?.signingIn).toBeUndefined()
    })

    it('leaves the next attempt alone when the first one fails late', async () => {
      const { service, transport, agent, starts, opened } = slowStart()
      service.handle({ type: 'agents.watch' })
      await settle()
      service.handle({ type: 'agents.signIn', ...row })
      await settle()
      service.handle({ type: 'agents.cancelSignIn', ...row })
      service.handle({ type: 'agents.signIn', ...row })
      await settle()
      starts[0]!.reject(new Error('Provider sign-in was canceled'))
      await settle()
      expect(agent('claude-code')?.accounts[0]).toMatchObject({ signingIn: 'starting' })
      expect(agent('claude-code')?.accounts[0]?.problem).toBeUndefined()
      starts[1]!.resolve()
      await settle()
      expect(opened).toHaveLength(1)
      expect(agent('claude-code')?.accounts[0]?.signingIn).toBe('browser')

      // A change noticed elsewhere and the end of another attempt are not this one's end.
      for (const loginId of [null, 'login-1'])
        transport.emit('auth.event', {
          provider: 'claude-code',
          loginId,
          success: false,
          error: loginId && 'Provider sign-in was canceled',
        })
      await settle()
      expect(agent('claude-code')?.accounts[0]).toMatchObject({ signingIn: 'browser' })
      expect(agent('claude-code')?.accounts[0]?.problem).toBeUndefined()
    })

    it('does not wait for a sign-in that ended before its page was known', async () => {
      const { service, transport, agent, starts, opened } = slowStart()
      service.handle({ type: 'agents.watch' })
      await settle()
      service.handle({ type: 'agents.signIn', ...row })
      await settle()
      transport.emit('auth.event', {
        provider: 'claude-code',
        loginId: 'login-1',
        success: false,
        error: 'The sign-in could not start',
      })
      starts[0]!.resolve()
      await settle()
      expect(opened).toEqual([])
      expect(agent('claude-code')?.accounts[0]).toMatchObject({
        problem: 'The sign-in could not start',
      })
      expect(agent('claude-code')?.accounts[0]?.signingIn).toBeUndefined()
    })
  })

  it('forgets a failed sign-in once the account reads signed in', async () => {
    const { service, transport, agent, state } = start()
    service.handle({ type: 'agents.watch' })
    await settle()
    transport.emit('auth.event', {
      provider: 'claude-code',
      loginId: 'login-1',
      success: false,
      error: 'Provider sign-in timed out.',
    })
    await settle()
    expect(agent('claude-code')?.accounts[0]?.problem).toBe('Provider sign-in timed out.')
    // Signed in with the agent's own CLI meanwhile.
    state.signedIn.add('claude-code@default')
    service.check('claude-code', undefined)
    await settle()
    expect(agent('claude-code')?.accounts[0]).toMatchObject({ signedIn: true })
    expect(agent('claude-code')?.accounts[0]?.problem).toBeUndefined()
  })

  it('keeps what another action said until the rows are read by hand', async () => {
    const busy = 'A chat on this account is still working.'
    const { service, agent } = start(undefined, {
      around: (method, answer) => {
        if (method === 'accounts.remove') throw new Error(busy)
        return answer()
      },
    })
    service.handle({ type: 'agents.watch' })
    await settle()
    service.handle({ type: 'agents.remove', agent: 'codex', account: 'acc-2' })
    await settle()
    const problem = () => agent('codex')?.accounts.find((one) => one.id === 'acc-2')?.problem
    // A read right after it does not take it away.
    service.check('codex', 'acc-2')
    await settle()
    expect(problem()).toBe(busy)
    service.handle({ type: 'agents.refresh', now: true })
    await settle()
    expect(problem()).toBeUndefined()
  })

  // A CLI that signs in in its own terminal (Grok's device code, OpenCode's menu, Pi's and
  // agy's screens) sat at "Starting" with nothing shown: its terminal reached nobody.
  it('shows what a CLI sign-in prints, with its code and page, and takes keys for it', async () => {
    resetInstalls()
    const { service, transport, agent } = start()
    service.handle({ type: 'agents.watch' })
    await settle()
    service.handle({ type: 'agents.signIn', agent: 'pi', account: 'default' })
    await settle()
    expect(asked(transport, 'providers.launch')).toEqual([
      { provider: 'pi', columns: 320, rows: 30 },
    ])

    // A device flow that prints only its complete link: the code comes from it.
    transport.emit('terminal.output', {
      terminalId: 'login-term',
      data: 'Open https://example.test/device?user_code=WDJB-MJHT to sign in\r\n',
    })
    await settle()
    const shown = agent('pi')?.accounts[0]
    expect(shown?.signingIn).toBe('browser')
    expect(shown?.signInTerminal).toEqual({
      output: 'Open https://example.test/device?user_code=WDJB-MJHT to sign in\r\n',
      offset: 0,
      code: 'WDJB-MJHT',
      url: 'https://example.test/device?user_code=WDJB-MJHT',
    })

    // Keys typed and the size it's shown at reach that terminal; none for an account not
    // signing in.
    service.handle({ type: 'agents.signInInput', agent: 'pi', account: 'default', data: '\r' })
    service.handle({
      type: 'agents.signInResize',
      agent: 'pi',
      account: 'default',
      cols: 72,
      rows: 12,
    })
    service.handle({ type: 'agents.signInInput', agent: 'codex', account: 'default', data: 'x' })
    await settle()
    expect(asked(transport, 'terminal.input')).toEqual([{ terminalId: 'login-term', data: '\r' }])
    expect(asked(transport, 'terminal.resize')).toEqual([
      { terminalId: 'login-term', columns: 72, rows: 12 },
    ])

    // Once it ends, nothing of it is shown.
    transport.emit('terminal.exit', { terminalId: 'login-term', exitCode: 0 })
    await settle()
    expect(agent('pi')?.accounts[0]?.signInTerminal).toBeUndefined()
    resetInstalls()
  })

  it('leaves the page to a CLI that opens it itself, and keeps its address', async () => {
    for (const itself of [undefined, false, true]) {
      resetInstalls()
      const opened: string[] = []
      vi.stubGlobal('window', { open: (url: string) => opened.push(url) })
      const { service, transport, agent } = start((state) => {
        const setup = state.providers.find((one) => one.id === 'pi')!.setup!
        if (itself === undefined) delete setup.loginOpensBrowser
        else setup.loginOpensBrowser = itself
      })
      service.handle({ type: 'agents.watch' })
      await settle()
      // Only where a page is sure to open may the window promise one.
      expect(agent('pi')?.loginOpensPage).toBe(itself === undefined ? undefined : true)
      service.handle({ type: 'agents.signIn', agent: 'pi', account: 'default' })
      await settle()
      const page = 'https://example.test/oauth/authorize?state=1'
      transport.emit('terminal.output', { terminalId: 'login-term', data: `Go to ${page}\r\n` })
      await settle()
      expect(opened).toEqual(itself ? [] : [page])
      expect(agent('pi')?.accounts[0]?.signInTerminal?.url).toBe(page)
    }
    resetInstalls()
  })

  // agy goes on into its own session once signed in: its terminal never ended by itself, and
  // the row said "Signing in" until Cancel.
  it('ends a CLI sign-in whose tool stays open once the account reads signed in', async () => {
    resetInstalls()
    const server = testServer()
    const connection = createConnection(server.transport)
    const heard: HostMessage[] = []
    const service = createAgentsService({
      connection,
      roster: createRosterStore(connection),
      emit: (one) => heard.push(one),
      cliSignInCheckMs: 20,
    })
    const pi = () => {
      const last = heard.filter((one) => one.type === 'agents.state').at(-1)
      return last?.type === 'agents.state' ? last.agents.find((one) => one.id === 'pi') : undefined
    }
    service.handle({ type: 'agents.watch' })
    await settle()
    service.handle({ type: 'agents.signIn', agent: 'pi', account: 'default' })
    await settle()
    await new Promise((done) => setTimeout(done, 60))
    await settle()
    // Still signed out: it goes on, nothing is closed.
    expect(asked(server.transport, 'terminal.close')).toEqual([])
    expect(pi()?.accounts[0]?.signingIn).toBeDefined()

    server.state.signedIn.add('pi@default')
    await new Promise((done) => setTimeout(done, 80))
    await settle()
    expect(asked(server.transport, 'terminal.close')).toEqual([{ terminalId: 'login-term' }])
    expect(pi()?.accounts[0]).toMatchObject({ signedIn: true })
    expect(pi()?.accounts[0]?.signingIn).toBeUndefined()
    resetInstalls()
  })

  it('leaves a new sign-in of an account that is signed in open until it is done', async () => {
    resetInstalls()
    const server = testServer()
    server.state.signedIn.add('pi@default')
    const connection = createConnection(server.transport)
    const heard: HostMessage[] = []
    const service = createAgentsService({
      connection,
      roster: createRosterStore(connection),
      emit: (one) => heard.push(one),
      cliSignInCheckMs: 20,
    })
    const pi = () => {
      const last = heard.filter((one) => one.type === 'agents.state').at(-1)
      return last?.type === 'agents.state' ? last.agents.find((one) => one.id === 'pi') : undefined
    }
    service.handle({ type: 'agents.watch' })
    await settle()
    expect(pi()?.accounts[0]).toMatchObject({ signedIn: true })
    service.handle({ type: 'agents.signIn', agent: 'pi', account: 'default' })
    await settle()
    await new Promise((done) => setTimeout(done, 100))
    await settle()
    // It read signed in before, too: that is no sign that the person is done in its terminal.
    expect(asked(server.transport, 'terminal.close')).toEqual([])
    expect(pi()?.accounts[0]?.signingIn).toBeDefined()

    // Signed out by the tool and in again: now it is.
    server.state.signedIn.delete('pi@default')
    await new Promise((done) => setTimeout(done, 80))
    server.state.signedIn.add('pi@default')
    await new Promise((done) => setTimeout(done, 80))
    await settle()
    expect(asked(server.transport, 'terminal.close')).toEqual([{ terminalId: 'login-term' }])
    expect(pi()?.accounts[0]?.signingIn).toBeUndefined()
    resetInstalls()
  })

  it('reads limits again when asked, and takes pushed ones as they come', async () => {
    const { service, transport, agent } = start()
    service.handle({ type: 'agents.watch' })
    await settle()
    const before = asked(transport, 'usage.summary').length
    service.handle({ type: 'agents.refresh', now: true })
    await settle()
    expect(asked(transport, 'usage.summary').slice(before)).toContainEqual({
      provider: 'codex',
      intent: 'refresh',
    })

    transport.emit('usage.limits', {
      source: {
        provider: 'codex',
        status: 'ready',
        limits: [
          {
            id: 'five_hour',
            label: '5-hour limit',
            usedPercent: 100,
            windowMinutes: 300,
            resetsAt: Date.now() + 60_000,
          },
        ],
      },
    })
    await settle()
    expect(agent('codex')?.accounts[0]).toMatchObject({
      standing: 'held',
      limits: [{ percent: 100, kind: 'session' }],
    })
  })

  it('says an account is back once its window resets, with nothing new from the server', async () => {
    const { service, transport, agent } = start()
    service.handle({ type: 'agents.watch' })
    await settle()
    transport.emit('usage.limits', {
      source: {
        provider: 'codex',
        status: 'ready',
        limits: [
          {
            id: 'five_hour',
            label: '5-hour limit',
            usedPercent: 100,
            windowMinutes: 300,
            resetsAt: Date.now() + 300,
          },
        ],
      },
    })
    await settle()
    expect(agent('codex')?.accounts[0]).toMatchObject({ standing: 'held' })
    await new Promise((done) => setTimeout(done, 700))
    await settle()
    const account = agent('codex')?.accounts[0]
    expect(account).toMatchObject({ standing: 'unknown' })
    expect(account?.limits[0]?.resetsAt).toBeDefined()
  })

  it('asks a source again on focus only after a quiet minute', async () => {
    const { service, transport } = start()
    service.handle({ type: 'agents.watch' })
    await settle()
    const before = asked(transport, 'auth.status').length
    service.handle({ type: 'agents.refresh' })
    await settle()
    expect(asked(transport, 'auth.status').length).toBe(before)
  })

  it('reads one account’s sign-in again at once when a turn of it failed', async () => {
    // A signed-out agent's turn fails; the chat offers the way to sign in only when the
    // reading says signed out, and the last reading may be from before the sign-out.
    const { service, transport } = start()
    service.handle({ type: 'agents.watch' })
    await settle()
    const before = asked(transport, 'auth.status')
    service.check('codex', undefined)
    await settle()
    const after = asked(transport, 'auth.status')
    expect(after.length).toBe(before.length + 1)
    expect(after.at(-1)).toMatchObject({ provider: 'codex' })
    service.check('no-such-agent', undefined)
    await settle()
    expect(asked(transport, 'auth.status').length).toBe(after.length)
  })

  it('says the roster is complete only once every installed agent’s sign-in is in', async () => {
    let release: (() => void) | undefined
    const { service, complete, agent } = start(undefined, {
      // Claude Code's sign-in is slow to answer.
      around: (method, answer) =>
        method === 'auth.status' && release === undefined
          ? new Promise((resolve) => {
              release = () => resolve(answer())
            })
          : answer(),
    })
    service.handle({ type: 'agents.watch' })
    await settle()
    expect(agent('codex')).toBeDefined()
    expect(complete()).toBe(false)
    release?.()
    await settle()
    expect(complete()).toBe(true)
  })

  it('stops waiting for a sign-in that never answers, so the box isn’t held back for good', async () => {
    const { service, complete } = start(undefined, {
      around: (method, answer) =>
        method === 'auth.status' ? new Promise(() => undefined) : answer(),
      completeWithinMs: 400,
    })
    service.handle({ type: 'agents.watch' })
    await settle()
    expect(complete()).toBe(false)
    await new Promise((done) => setTimeout(done, 500))
    await settle()
    expect(complete()).toBe(true)
  })
})
