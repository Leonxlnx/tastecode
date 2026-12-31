import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acpAccount, probeAgentSession } from '@harness/adapter-acp'
import type { ApprovalMode, DomainEvent } from '@harness/contracts'
import { CustomHarnessStore } from './custom-harnesses.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import { takeEdition } from './provider-edition.js'
import { detectProviders } from './providers.js'
import { Store } from './store.js'

/**
 * An agent of the library, from the tool on PATH to the chat: a stand-in answers for Kiro's
 * `kiro-cli acp` over its own process, in the edition the testers get. Each prompt is
 * something an agent does, or fails to do.
 */
const AGENT = `
import readline from 'node:readline'
import { appendFileSync, existsSync } from 'node:fs'
import path from 'node:path'
const here = process.env.STANDIN_DIR
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
const note = (line) => appendFileSync(path.join(here, 'said.jsonl'), JSON.stringify(line) + '\\n')
const signedOut = () => existsSync(path.join(here, 'signed-out'))
const refuse = (id) => send({ id, error: { code: -32000, message: 'Authentication required' } })
let asked = 0
let answer, waiting
const session = 'session-1'
const update = (update) => send({ method: 'session/update', params: { sessionId: session, update } })
const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
const over = (id, stopReason = 'end_turn') => send({ id, result: { stopReason } })
const options = [
  { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
  { optionId: 'always', name: 'Always', kind: 'allow_always' },
  { optionId: 'no', name: 'Reject', kind: 'reject_once' },
]
const models = [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'small',
  options: [{ value: 'small', name: 'Small' }, { value: 'large', name: 'Large' }] }]
async function tool(id, call) {
  const toolCallId = 'call-' + ++asked
  update({ sessionUpdate: 'tool_call', toolCallId, status: 'pending', ...call })
  const outcome = await new Promise((resolve) => {
    answer = resolve
    send({ id: 'ask-' + asked, method: 'session/request_permission', params: { sessionId: session, toolCall: { toolCallId, ...call }, options } })
  })
  const allowed = outcome?.optionId === 'yes' || outcome?.optionId === 'always'
  update({ sessionUpdate: 'tool_call_update', toolCallId, status: allowed ? 'completed' : 'failed' })
  say(allowed ? 'Done.' : 'Left alone.')
  over(id)
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line)
  note({ method, params, result })
  if (!method) return void answer?.(result?.outcome)
  if (method === 'initialize')
    return send({ id, result: { protocolVersion: 1, agentInfo: { name: 'stand-in', version: '1.0.0' },
      agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } } })
  if (method === 'session/new')
    return signedOut() ? refuse(id) : send({ id, result: { sessionId: session, configOptions: models } })
  if (method === 'session/load') return send({ id, result: { configOptions: models } })
  if (method === 'session/set_config_option') return send({ id, result: { configOptions: models } })
  if (method === 'session/cancel') return void (waiting && over(waiting, 'cancelled'))
  if (method !== 'session/prompt') return id === undefined ? undefined : send({ id, error: { code: -32601, message: 'no such method' } })
  const text = params.prompt.filter((part) => part.type === 'text').map((part) => part.text).join('\\n')
  // The first prompt carries the app's own instructions above what the person wrote.
  const says = (words) => text.split('\\n').at(-1) === words
  if (says('edit')) {
    const file = path.join(process.cwd(), 'notes.md')
    return void tool(id, { title: 'Write', kind: 'edit', locations: [{ path: file }], content: [{ type: 'diff', path: file, oldText: null, newText: 'hello' }] })
  }
  if (says('run')) return void tool(id, { title: 'npm test', kind: 'execute', rawInput: { command: 'npm test' } })
  if (says('wait')) return void (say('Working'), (waiting = id))
  if (says('crash')) return void (say('One'), setTimeout(() => process.exit(3), 50))
  if (says('sign out')) return refuse(id)
  if (says('look')) return void (say(params.prompt.filter((part) => part.type === 'image').length + ' picture'), over(id))
  say('Hel')
  say('lo')
  over(id)
})
`

let root: string
let project: string
let store: Store
let orchestrator: Orchestrator
let events: DomainEvent[]
const PATH_KEY = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
const before = process.env[PATH_KEY]

const start = () =>
  new Orchestrator(store, {
    onEvent: (_thread, event) => events.push(event),
    onLog: () => {},
    onLogin: () => {},
    mcpConfig: new McpConfigStore(path.join(root, 'mcp.json')),
    customHarnesses: new CustomHarnessStore(path.join(root, 'harnesses.json')),
  })

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'acp-agent-'))
  project = path.join(root, 'project')
  const bin = path.join(root, 'bin')
  mkdirSync(project)
  mkdirSync(bin)
  const script = path.join(bin, 'agent.mjs')
  writeFileSync(script, AGENT)
  if (process.platform === 'win32')
    writeFileSync(path.join(bin, 'kiro-cli.cmd'), `@"${process.execPath}" "%~dp0agent.mjs" %*\r\n`)
  else {
    const shim = path.join(bin, 'kiro-cli')
    writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
    chmodSync(shim, 0o755)
  }
  process.env[PATH_KEY] = `${bin}${path.delimiter}${before ?? ''}`
  process.env['STANDIN_DIR'] = root
  takeEdition({ HARNESS_EDITION: 'dev' })
  events = []
  store = new Store(':memory:')
  orchestrator = start()
})
afterEach(async () => {
  await orchestrator.disposeAll()
  store.close()
  takeEdition({})
  process.env[PATH_KEY] = before
  delete process.env['STANDIN_DIR']
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

const heard = (method: string) =>
  !existsSync(path.join(root, 'said.jsonl'))
    ? []
    : readFileSync(path.join(root, 'said.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line): { method?: string; params?: Record<string, unknown> } => JSON.parse(line))
        .filter((line) => line.method === method)
const open = (approval: ApprovalMode = 'ask', more: { model?: string } = {}) =>
  orchestrator.startThread('acp', project, { agent: 'kiro', approval, ...more })
const turnOver = (status: string) =>
  vi.waitFor(
    () =>
      expect(events.findLast((event) => event.type === 'turn.completed')).toMatchObject({ status }),
    { timeout: 20_000, interval: 25 },
  )
const request = () =>
  vi.waitFor(
    () => {
      const event = events.findLast((one) => one.type === 'approval.requested')
      if (event?.type !== 'approval.requested') throw new Error('not asked yet')
      return event.request
    },
    { timeout: 20_000, interval: 25 },
  )
const answered = () =>
  events
    .filter((event) => event.type === 'item.completed')
    .flatMap((event) =>
      event.item.type === 'message' && event.item.role === 'assistant' ? [event.item.text] : [],
    )
    .join('')

describe('an agent of the library in the developer edition', { timeout: 60_000 }, () => {
  it('is found on this computer and names its models once somebody is signed in', async () => {
    expect((await detectProviders()).find((one) => one.id === 'acp')?.installed).toBe(true)
    writeFileSync(path.join(root, 'signed-out'), '')
    expect(await orchestrator.listModels('acp', 'kiro')).toEqual([])
    rmSync(path.join(root, 'signed-out'))
    expect(await acpAccount('kiro')).toEqual({ signedIn: true })
    expect((await probeAgentSession('kiro')).models.map((model) => model.id)).toEqual([
      'small',
      'large',
    ])
  })

  it('answers a first message as it writes, on the model chosen', async () => {
    const thread = await open('ask', { model: 'large' })
    await orchestrator.sendTurn(thread.id, 'hello')
    await turnOver('completed')
    expect(answered()).toBe('Hello')
    expect(events.some((event) => event.type === 'item.delta')).toBe(true)
    expect(heard('session/set_config_option')[0]?.params).toMatchObject({
      configId: 'model',
      value: 'large',
    })
  })

  it.each([
    ['ask', 'edit', true],
    ['ask', 'run', true],
    ['auto', 'edit', false],
    ['auto', 'run', true],
    ['full', 'edit', false],
    ['full', 'run', false],
  ] as const)('on %s, asks before it may %s: %s', async (mode, act, asks) => {
    const thread = await open(mode)
    await orchestrator.sendTurn(thread.id, act)
    if (asks) {
      const { id } = await request()
      orchestrator.respondToApproval(thread.id, id, 'approve')
    }
    await turnOver('completed')
    expect(events.some((event) => event.type === 'approval.requested')).toBe(asks)
    expect(answered()).toBe('Done.')
    const row = events.findLast(
      (event) =>
        event.type === 'item.completed' &&
        (event.item.type === 'file_change' || event.item.type === 'command'),
    )
    expect(row).toMatchObject({ item: { status: 'completed' } })
  })

  it('leaves alone what was refused', async () => {
    const thread = await open('ask')
    await orchestrator.sendTurn(thread.id, 'run')
    const { id } = await request()
    orchestrator.respondToApproval(thread.id, id, 'deny')
    await turnOver('completed')
    expect(answered()).toBe('Left alone.')
  })

  it('gets the MCP servers of the project, at the start and after a restart', async () => {
    const docs = {
      id: 'docs',
      enabled: true,
      transport: { type: 'stdio' as const, command: 'docs-server', args: ['--quiet'] },
    }
    new McpConfigStore(path.join(root, 'mcp.json')).add('acp', project, docs)
    const thread = await open()
    await orchestrator.sendTurn(thread.id, 'hello')
    await turnOver('completed')
    await orchestrator.disposeAll()
    events = []
    orchestrator = start()
    await orchestrator.submitTurn(thread.id, 'hello again')
    await turnOver('completed')
    const given = { name: 'docs', command: 'docs-server', args: ['--quiet'], env: [] }
    expect(heard('session/new')[0]?.params).toMatchObject({ mcpServers: [given] })
    expect(heard('session/load')[0]?.params).toMatchObject({ mcpServers: [given] })
  })

  it('stops when it is told to', async () => {
    const thread = await open()
    await orchestrator.sendTurn(thread.id, 'wait')
    await vi.waitFor(() => expect(heard('session/prompt')).toHaveLength(1), { timeout: 20_000 })
    await orchestrator.interrupt(thread.id)
    await turnOver('interrupted')
  })

  it('goes on with the chat after the app was closed', async () => {
    const thread = await open()
    await orchestrator.sendTurn(thread.id, 'hello')
    await turnOver('completed')
    await orchestrator.disposeAll()
    events = []
    orchestrator = start()
    await orchestrator.submitTurn(thread.id, 'hello again')
    await turnOver('completed')
    expect(heard('session/load')[0]?.params).toMatchObject({ sessionId: 'session-1' })
    expect(answered()).toBe('Hello')
  })

  it('sees a picture, since it says that it can', async () => {
    const picture = path.join(root, 'dot.png')
    writeFileSync(
      picture,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64',
      ),
    )
    const thread = await open()
    await orchestrator.sendTurn(thread.id, 'look', [picture])
    await turnOver('completed')
    expect(answered()).toBe('1 picture')
  })

  it('says that it ended when it does, and starts anew for the next message', async () => {
    const thread = await open()
    await orchestrator.sendTurn(thread.id, 'crash')
    await turnOver('failed')
    expect(events.some((event) => event.type === 'thread.error')).toBe(true)
    events = []
    await orchestrator.submitTurn(thread.id, 'hello')
    await turnOver('completed')
    expect(answered()).toBe('Hello')
  })

  it('says where to sign in when it asks for that', async () => {
    const thread = await open()
    await orchestrator.sendTurn(thread.id, 'sign out')
    await turnOver('failed')
    expect(events.find((event) => event.type === 'thread.error')).toMatchObject({
      message:
        'Kiro is not signed in. Sign in under Settings › Accounts, or run `kiro-cli login` in a terminal.',
    })
    writeFileSync(path.join(root, 'signed-out'), '')
    await expect(open()).rejects.toThrow('Kiro is not signed in.')
  })
})
