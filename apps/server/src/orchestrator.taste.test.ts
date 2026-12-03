import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capabilities, DomainEvent, ProviderId } from '@harness/contracts'
import type { AgentSession, ProviderRuntime, StartOptions } from './adapters.js'
import { AGENT_TOOLS_SERVER_ID } from './agent-tools-mcp.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import { Store } from './store.js'
import { SUBAGENT_INSTRUCTIONS } from './subagent-broker.js'
import { TASTE_PROMPT_WORDS, TasteProfileStore } from './taste-profile.js'

const CAPABILITIES: Capabilities = {
  steer: false,
  fork: false,
  interrupt: true,
  reasoningItems: false,
  approvals: false,
  images: false,
}

class FakeSession implements AgentSession {
  readonly capabilities = CAPABILITIES
  sent: string[] = []
  #listeners: Array<(event: DomainEvent) => void> = []
  constructor(readonly turnId: string) {}
  emit(event: DomainEvent): void {
    for (const listener of this.#listeners) listener(event)
  }
  async sendTurn(_threadId: string, text: string): Promise<string> {
    this.sent.push(text)
    return this.turnId
  }
  async interrupt(): Promise<void> {}
  respondToApproval(): void {}
  dispose(): void {}
  on(_event: 'event' | 'log', listener: (value: never) => void): void {
    this.#listeners.push(listener as (event: DomainEvent) => void)
  }
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** An orchestrator whose profile lives in a temporary folder, never the user's. */
function harness({ agentTools = true, profile = true } = {}) {
  const store = new Store(':memory:')
  store.setSubagentOtherProviders(true)
  const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-taste-orchestrator-'))
  const projectA = path.join(directory, 'shop')
  const projectB = path.join(directory, 'admin')
  mkdirSync(projectA)
  mkdirSync(projectB)
  const taste = new TasteProfileStore(path.join(directory, 'data'), {
    enabled: () => store.tasteProfileEnabled(),
    setEnabled: (enabled) => store.setTasteProfileEnabled(enabled),
    today: () => '2026-12-04',
  })
  const sessions: FakeSession[] = []
  const started: Array<{ provider: ProviderId; workspacePath: string; options: StartOptions }> = []
  const logs: string[] = []
  const runtimeFor = (provider: ProviderId): ProviderRuntime => ({
    async start(workspacePath, options) {
      started.push({ provider, workspacePath, options })
      const session = new FakeSession(`turn-${sessions.length + 1}`)
      sessions.push(session)
      return {
        thread: { id: `thread-${sessions.length}`, provider, workspacePath, createdAt: Date.now() },
        session,
      }
    },
    async resume(threadId, workspacePath, options) {
      started.push({ provider, workspacePath, options })
      const session = new FakeSession(`turn-${sessions.length + 1}`)
      sessions.push(session)
      return { thread: { id: threadId, provider, workspacePath, createdAt: Date.now() }, session }
    },
    async listModels() {
      return [
        {
          id: 'gpt-5.5',
          displayName: 'GPT-5.5',
          isDefault: true,
          reasoningEfforts: [],
          serviceTiers: [],
        },
      ]
    },
  })
  const orchestrator = new Orchestrator(store, {
    onEvent: () => {},
    agentTools,
    ...(profile ? { tasteProfile: taste } : {}),
    onLog: (line) => logs.push(line),
    onLogin: () => {},
    mcpConfig: new McpConfigStore(path.join(directory, 'mcp.json')),
    readCredential: (reference) => `secret:${reference}`,
    runtimeFor,
  })
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }),
    () => orchestrator.disposeAll(),
  )
  return { store, orchestrator, taste, sessions, started, logs, projectA, projectB }
}

/** One JSON-RPC call to the chat's agent tools, the way an engine makes it. */
async function agentTools(options: StartOptions, method: string, params?: unknown) {
  const server = options.mcpServers?.find((entry) => entry.id === AGENT_TOOLS_SERVER_ID)
  if (!server || server.transport.type !== 'http') throw new Error('no agent tools')
  const header = server.transport.headers?.['Authorization']
  if (!header || typeof header === 'string' || header.source !== 'credential') {
    throw new Error('no credential header')
  }
  const response = await fetch(server.transport.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: options.mcpCredentials?.[header.credentialRef] ?? '',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const body = (await response.json()) as { result: Record<string, unknown> }
  return body.result
}

const toolNames = async (options: StartOptions) =>
  ((await agentTools(options, 'tools/list'))['tools'] as Array<{ name: string }>).map(
    (tool) => tool.name,
  )

const remember = (options: StartOptions, name: string, fact: string) =>
  agentTools(options, 'tools/call', { name, arguments: { fact } }) as Promise<{
    content: Array<{ text: string }>
    isError?: boolean
  }>

const until = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 1_000 && !check(); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  expect(check()).toBe(true)
}

const words = (text: string) => (text.match(/\S+/g) ?? []).length

// The tools are reached over real HTTP; a busy machine needs more than 5 s.
describe('taste profile in a session', { timeout: 30_000 }, () => {
  it('tells every chat the profile and only a project’s chats its design notes', async () => {
    const h = harness()
    h.taste.updateProfile({ text: 'Dark, quiet, flat controls.' })
    h.taste.updateProject(h.projectA, 'Brand: teal on sand.')
    h.taste.rememberAboutProject(h.projectA, 'Uses Inter at 15/24 for body text')

    await h.orchestrator.startThread('codex', h.projectA)
    await h.orchestrator.startThread('codex', h.projectB)
    const inA = h.started[0]!.options.instructions ?? ''
    const inB = h.started[1]!.options.instructions ?? ''

    expect(inA).toContain('<user_profile>\nDark, quiet, flat controls.\n</user_profile>')
    expect(inA).toContain('<project_design>\nBrand: teal on sand.\nLearned:\n- Uses Inter')
    expect(inA).toContain('remember_about_user')
    // After the parts every session already had.
    expect(inA.indexOf('clear, capable teammate')).toBeGreaterThanOrEqual(0)
    expect(inA.indexOf('clear, capable teammate')).toBeLessThan(inA.indexOf('<user_profile>'))

    expect(inB).toContain('Dark, quiet, flat controls.')
    expect(inB).not.toContain('teal')
    expect(inB).not.toContain('<project_design>')
    // The profile never reaches a log line.
    expect(h.logs.join('\n')).not.toContain('quiet')
  })

  it('adds only the line about the tools while the profile is empty', async () => {
    const h = harness()
    await h.orchestrator.startThread('codex', h.projectA)
    const instructions = h.started[0]!.options.instructions ?? ''
    expect(instructions).toContain('remember_about_project')
    expect(instructions).not.toContain('<user_profile>')
    expect(instructions).not.toContain('<project_design>')
  })

  it('off: tells a session nothing and does not offer the tools', async () => {
    const h = harness()
    h.taste.updateProfile({ text: 'Dark, quiet, flat controls.' })
    h.taste.updateProject(h.projectA, 'Brand: teal on sand.')
    h.taste.updateProfile({ enabled: false })

    await h.orchestrator.startThread('codex', h.projectA)
    const options = h.started[0]!.options
    expect(options.instructions).not.toContain('quiet')
    expect(options.instructions).not.toContain('teal')
    expect(options.instructions).not.toContain('remember_about')
    expect(await toolNames(options)).toEqual([
      'list_agent_models',
      'start_agent',
      'wait_for_agents',
      'stop_agent',
    ])
    // A chat that listed the tools before the switch is refused in words.
    const refused = await remember(options, 'remember_about_user', 'Prefers dark UIs')
    expect(refused).toEqual({
      content: [{ type: 'text', text: 'The user turned the taste profile off.' }],
      isError: true,
    })
    expect(h.taste.profile().facts).toEqual([])
  })

  it('bounds a very long profile', async () => {
    const h = harness()
    h.taste.updateProfile({
      text: Array.from({ length: 2_000 }, (_, index) => `- rule ${index} about spacing`).join('\n'),
    })
    h.taste.updateProject(h.projectA, 'word '.repeat(7_000))
    await h.orchestrator.startThread('codex', h.projectB)
    await h.orchestrator.startThread('codex', h.projectA)
    const base = words(h.started[0]!.options.instructions ?? '')
    const withDesign = words(h.started[1]!.options.instructions ?? '')
    expect(h.started[0]!.options.instructions).toContain('- rule 0 about spacing')
    expect(h.started[0]!.options.instructions).not.toContain('- rule 1999 about spacing')
    expect(withDesign - base).toBeLessThanOrEqual(TASTE_PROMPT_WORDS + 60)
    expect(withDesign - base).toBeGreaterThan(TASTE_PROMPT_WORDS / 2)
  })

  it('gives a session the profile where the agent tools are not offered, without naming them', async () => {
    const h = harness({ agentTools: false })
    h.taste.updateProfile({ text: 'Dark, quiet, flat controls.' })
    await h.orchestrator.startThread('codex', h.projectA)
    const options = h.started[0]!.options
    expect(options.instructions).toContain('Dark, quiet, flat controls.')
    expect(options.instructions).not.toContain('remember_about')
    expect(options.mcpServers?.some((entry) => entry.id === AGENT_TOOLS_SERVER_ID)).not.toBe(true)
  })

  it('changes nothing for a server without a profile', async () => {
    const h = harness({ profile: false })
    await h.orchestrator.startThread('codex', h.projectA)
    const options = h.started[0]!.options
    expect(options.instructions).not.toContain('remember_about')
    expect(await toolNames(options)).not.toContain('remember_about_user')
  })

  it('saves a fact from a tool call to the calling chat’s project, and tells the next chat', async () => {
    const h = harness()
    await h.orchestrator.startThread('codex', h.projectA)
    const options = h.started[0]!.options
    expect(await toolNames(options)).toEqual(
      expect.arrayContaining(['remember_about_user', 'remember_about_project']),
    )

    expect(
      await remember(options, 'remember_about_project', 'Buttons are flat, 6 px radius'),
    ).toEqual({ content: [{ type: 'text', text: 'Remembered.' }] })
    expect(await remember(options, 'remember_about_user', 'Prefers dark UIs')).toEqual({
      content: [{ type: 'text', text: 'Remembered.' }],
    })
    const secret = await remember(options, 'remember_about_user', 'password: hunter2')
    expect(secret.isError).toBe(true)
    expect(secret.content[0]!.text).toContain('it looks like a secret')

    expect(h.taste.project(h.projectA).facts.map((fact) => fact.text)).toEqual([
      'Buttons are flat, 6 px radius',
    ])
    expect(h.taste.project(h.projectB).facts).toEqual([])
    expect(h.taste.profile().facts.map((fact) => fact.text)).toEqual(['Prefers dark UIs'])

    await h.orchestrator.startThread('codex', h.projectB)
    await h.orchestrator.startThread('codex', h.projectA)
    expect(h.started[1]!.options.instructions).toContain('- Prefers dark UIs')
    expect(h.started[1]!.options.instructions).not.toContain('6 px radius')
    expect(h.started[2]!.options.instructions).toContain('- Buttons are flat, 6 px radius')
    expect(h.logs.join('\n')).not.toContain('dark UIs')
  })

  it('gives a sub-agent the profile and the project’s notes, but not the tools', async () => {
    const h = harness()
    h.taste.updateProfile({ text: 'Dark, quiet, flat controls.' })
    h.taste.updateProject(h.projectA, 'Brand: teal on sand.')
    await h.orchestrator.listModels('claude-code')
    const parent = await h.orchestrator.startThread('codex', h.projectA, { approval: 'full' })
    const parentOptions = h.started[0]!.options
    h.sessions[0]!.emit({
      type: 'turn.started',
      turn: { id: 'parent-turn', threadId: parent.id, status: 'running', createdAt: Date.now() },
    })
    await agentTools(parentOptions, 'tools/call', {
      name: 'start_agent',
      arguments: { provider: 'claude-code', task: 'Review the header' },
    })
    await until(() => h.sessions[1]?.sent.length === 1)
    const child = h.started[1]!.options
    expect(child.instructions).toContain(SUBAGENT_INSTRUCTIONS)
    expect(child.instructions).toContain('Dark, quiet, flat controls.')
    expect(child.instructions).toContain('Brand: teal on sand.')
    expect(child.instructions).not.toContain('remember_about')
    expect(child.mcpServers?.some((entry) => entry.id === AGENT_TOOLS_SERVER_ID)).not.toBe(true)
  })

  it('tells a chat from an earlier run the profile as it is now, when it wakes', async () => {
    const h = harness()
    h.store.addProject(h.projectA)
    h.store.addThread({
      id: 'persisted-thread',
      projectPath: h.projectA,
      provider: 'codex',
      title: 'Persisted',
    })
    h.taste.updateProfile({ text: 'Dark, quiet, flat controls.' })
    h.taste.updateProject(h.projectA, 'Brand: teal on sand.')

    await h.orchestrator.submitTurn('persisted-thread', 'continue')

    const options = h.started[0]!.options
    expect(options.instructions).toContain('Dark, quiet, flat controls.')
    expect(options.instructions).toContain('Brand: teal on sand.')
    expect(options.instructions).toContain('remember_about_project')
    expect(await toolNames(options)).toContain('remember_about_project')
  })

  it('gives a side chat the profile without the tools', async () => {
    const h = harness()
    h.taste.updateProfile({ text: 'Dark, quiet, flat controls.' })
    const parent = await h.orchestrator.startThread('codex', h.projectA)
    h.store.append(parent.id, {
      type: 'item.completed',
      item: {
        id: 'user-1',
        turnId: 'parent-turn',
        type: 'message',
        role: 'user',
        status: 'completed',
        text: 'Explain this failure.',
        createdAt: 0,
      },
    })
    await h.orchestrator.startSideThread(parent.id, {})
    const side = h.started[1]!.options
    expect(side.instructions).toContain('temporary Side chat')
    expect(side.instructions).toContain('Dark, quiet, flat controls.')
    expect(side.instructions).not.toContain('remember_about')
  })
})
