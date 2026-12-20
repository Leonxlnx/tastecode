import type { Agent, AgentAccount, HostMessage } from '@yolren/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { createConnection } from '../core/connection'
import { createRosterStore } from '../core/roster'
import { resetInstalls } from '../lib/provider-install'
import { windowFull } from './limits'
import { createAgentsService } from './service'
import { caps, serverState, testServer } from './test-server'

const settle = async () => {
  for (let round = 0; round < 8; round += 1) await new Promise((done) => setTimeout(done, 0))
}

const AHEAD = 4_000_000_000_000
const window = (usedPercent: number, resetsAt: number | undefined = AHEAD) => ({
  id: 'five_hour',
  label: '5-hour limit',
  usedPercent,
  windowMinutes: 300,
  ...(resetsAt !== undefined ? { resetsAt } : {}),
})

/**
 * A server whose Claude Code (signed in) declares a limit-reset dialog of its own unless
 * `declared` is false, with `limits` as its account's readings. Codex is full too, and
 * declares none.
 */
function start(
  limits: ReturnType<typeof window>[],
  declared = true,
  refuse?: string,
  resetReread?: { firstMs: number },
) {
  const state = serverState()
  const claude = state.providers.find((one) => one.id === 'claude-code')!
  claude.capabilities = caps({
    multipleAccounts: true,
    userInput: true,
    ...(declared ? { limitResetCommand: { args: ['/limit-reset'] } } : {}),
  })
  state.signedIn.add('claude-code@default')
  state.limits['claude-code'] = limits
  state.limits['codex'] = [window(100)]
  const server = testServer(state, (method, next) => {
    if (method === 'terminal.close') return {}
    if (method !== 'usage.openLimitReset') return next()
    if (refuse) throw new Error(refuse)
    return { terminalId: 'reset-term' }
  })
  const connection = createConnection(server.transport)
  const roster = createRosterStore(connection)
  const heard: HostMessage[] = []
  const service = createAgentsService({
    connection,
    roster,
    emit: (one) => heard.push(one),
    ...(resetReread === undefined ? {} : { resetReread }),
  })
  const agents = (): Agent[] => {
    const last = heard.filter((one) => one.type === 'agents.state').at(-1)
    return last?.type === 'agents.state' ? last.agents : []
  }
  const claudeAgent = () => agents().find((one) => one.name === 'Claude Code')
  const account = (agent = claudeAgent()): AgentAccount | undefined => agent?.accounts[0]
  const asked = (method: string) =>
    server.transport.requests.filter((one) => one.method === method).map((one) => one.params)
  return { ...server, service, agents, claudeAgent, account, asked }
}

afterEach(() => resetInstalls())

describe('a limit reset in the agent itself', () => {
  it('reads a window as full the way the server does: the raw share, reset still ahead', () => {
    expect(windowFull([window(100)], 1_000)).toBe(true)
    expect(windowFull([window(100, undefined)], 1_000)).toBe(true)
    expect(windowFull([window(99.6)], 1_000)).toBe(false)
    expect(windowFull([window(100, 500)], 1_000)).toBe(false)
    // A row the person can act on (resets to spend) is never a window.
    expect(windowFull([{ ...window(100), action: 'consume-reset' as const }], 1_000)).toBe(false)
  })

  it('is offered while a window is full where the agent declares it, and opens nothing by itself', async () => {
    const { service, account, asked } = start([window(100)])
    service.handle({ type: 'agents.watch' })
    await settle()
    expect(account()?.resetInAgent).toBe(true)
    service.handle({ type: 'agents.refresh', now: true })
    await settle()
    expect(asked('usage.openLimitReset')).toEqual([])
  })

  it('is not offered below 100 %, and an ask then opens nothing', async () => {
    const { service, claudeAgent, account, asked } = start([window(99.6)])
    service.handle({ type: 'agents.watch' })
    await settle()
    expect(account()?.resetInAgent).toBeUndefined()
    service.handle({ type: 'agents.openReset', agent: claudeAgent()!.id, account: 'default' })
    await settle()
    expect(asked('usage.openLimitReset')).toEqual([])
  })

  it('is not offered where the agent declares no such dialog, even when full', async () => {
    const { service, agents, claudeAgent, account, asked } = start([window(100)], false)
    service.handle({ type: 'agents.watch' })
    await settle()
    expect(account()?.resetInAgent).toBeUndefined()
    const codex = agents().find((one) => one.name === 'Codex')!
    expect(account(codex)?.standing).toBe('held')
    expect(account(codex)?.resetInAgent).toBeUndefined()
    service.handle({ type: 'agents.openReset', agent: claudeAgent()!.id, account: 'default' })
    service.handle({ type: 'agents.openReset', agent: codex.id, account: 'default' })
    await settle()
    expect(asked('usage.openLimitReset')).toEqual([])
  })

  it('opens one terminal on the click, types nothing, and reads the limits again when it ends', async () => {
    const { service, transport, claudeAgent, account, asked } = start([window(100)])
    service.handle({ type: 'agents.watch' })
    await settle()
    const agent = claudeAgent()!.id
    service.handle({ type: 'agents.openReset', agent, account: 'default' })
    // A second click, or another window's engine, while it is open.
    service.handle({ type: 'agents.openReset', agent, account: 'default' })
    await settle()
    expect(asked('usage.openLimitReset')).toEqual([
      { provider: 'claude-code', columns: 100, rows: 30 },
    ])
    transport.emit('terminal.output', {
      terminalId: 'reset-term',
      data: 'Use a limit reset? (y/n)\r\n',
      outputOffset: 0,
    })
    await settle()
    expect(account()?.resetTerminal?.output).toContain('Use a limit reset?')
    // The control steps aside while the dialog is open.
    expect(account()?.resetInAgent).toBe(true)
    // The app itself typed nothing into it; only the person's keys go in.
    expect(asked('terminal.input')).toEqual([])
    service.handle({ type: 'agents.signInInput', agent, account: 'default', data: 'y' })
    await settle()
    expect(asked('terminal.input')).toEqual([{ terminalId: 'reset-term', data: 'y' }])

    const reads = asked('usage.summary').length
    transport.emit('terminal.exit', { terminalId: 'reset-term', exitCode: 0 })
    await settle()
    expect(account()?.resetTerminal).toBeUndefined()
    const after = asked('usage.summary').slice(reads)
    expect(after).toContainEqual({ provider: 'claude-code', intent: 'refresh' })
    // Closed: it may be opened again while the window is still full.
    service.handle({ type: 'agents.openReset', agent, account: 'default' })
    await settle()
    expect(asked('usage.openLimitReset')).toHaveLength(2)
  })

  const refreshes = (asked: (method: string) => unknown[]) =>
    asked('usage.summary').filter((one) => (one as { intent?: string }).intent === 'refresh').length

  it('does not read the limits on every byte an open dialog prints', async () => {
    const { service, transport, claudeAgent, asked } = start([window(100)])
    service.handle({ type: 'agents.watch' })
    await settle()
    service.handle({ type: 'agents.openReset', agent: claudeAgent()!.id, account: 'default' })
    await settle()
    const before = refreshes(asked)
    transport.emit('terminal.output', { terminalId: 'reset-term', data: 'x', outputOffset: 0 })
    await settle()
    // At most every 15 s.
    expect(refreshes(asked)).toBe(before)
  })

  it('reads the limits again while the agent stays open after its dialog', async () => {
    // Claude Code's `/limit-reset` is a whole session: it stays open after the dialog until the
    // person quits it, so a reset spent there must show before the terminal ends.
    const { service, transport, claudeAgent, account, asked } = start(
      [window(100)],
      true,
      undefined,
      { firstMs: 0 },
    )
    service.handle({ type: 'agents.watch' })
    await settle()
    service.handle({ type: 'agents.openReset', agent: claudeAgent()!.id, account: 'default' })
    await settle()
    const opened = refreshes(asked)
    transport.emit('terminal.output', {
      terminalId: 'reset-term',
      data: '5-hour limit reset · your weekly limit still applies\r\n',
      outputOffset: 0,
    })
    await settle()
    expect(account()?.resetTerminal).toBeDefined()
    expect(refreshes(asked)).toBeGreaterThan(opened)
    expect(asked('terminal.input')).toEqual([])
  })

  it('Cancel ends an open dialog, frees the account and reads its limits once more', async () => {
    const { service, claudeAgent, account, asked } = start([window(100)])
    service.handle({ type: 'agents.watch' })
    await settle()
    const agent = claudeAgent()!.id
    service.handle({ type: 'agents.openReset', agent, account: 'default' })
    await settle()
    expect(account()?.resetTerminal).toBeDefined()
    const before = refreshes(asked)
    // The same control a sign-in in its own terminal has.
    service.handle({ type: 'agents.cancelSignIn', agent, account: 'default' })
    await settle()
    expect(asked('terminal.close')).toEqual([{ terminalId: 'reset-term' }])
    expect(asked('terminal.input')).toEqual([])
    expect(account()?.resetTerminal).toBeUndefined()
    expect(refreshes(asked)).toBe(before + 1)
    // Freed: it may be opened again while the window is still full.
    service.handle({ type: 'agents.openReset', agent, account: 'default' })
    await settle()
    expect(asked('usage.openLimitReset')).toHaveLength(2)
  })

  it('says why when the server refuses, and may be asked again', async () => {
    const refusal = 'No limit of this account is full, so there is nothing to reset.'
    const { service, claudeAgent, account, asked } = start([window(100)], true, refusal)
    service.handle({ type: 'agents.watch' })
    await settle()
    const agent = claudeAgent()!.id
    service.handle({ type: 'agents.openReset', agent, account: 'default' })
    await settle()
    expect(account()?.problem).toContain(refusal)
    expect(account()?.resetTerminal).toBeUndefined()
    service.handle({ type: 'agents.openReset', agent, account: 'default' })
    await settle()
    expect(asked('usage.openLimitReset')).toHaveLength(2)
  })
})
