import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { ClaudeCodeAdapter } from './adapter.js'
import type { ClaudeQueryRuntime } from './sdk-runtime.js'
import { claudeProjectFolder } from './session-copy.js'

const SAVED = '66666666-6666-4666-8666-666666666666'
const WORKSPACE = path.resolve('/repo')

const dirs: string[] = []
const adapters: ClaudeCodeAdapter[] = []
const folder = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'harness-claude-carry-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const adapter of adapters.splice(0)) await adapter.dispose()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

class FakeQuery {
  readonly #messages: SDKMessage[] = []
  readonly #waiters: Array<(result: IteratorResult<SDKMessage>) => void> = []
  #closed = false

  emit(message: object): void {
    const value = { session_id: 'session-1', ...message } as unknown as SDKMessage
    const waiter = this.#waiters.shift()
    if (waiter) waiter({ value, done: false })
    else this.#messages.push(value)
  }

  close(): void {
    this.#closed = true
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined, done: true })
  }

  interrupt = async () => undefined
  setPermissionMode = async () => {}
  setModel = async () => {}
  supportedModels = async () => []
  mcpServerStatus = async () => []
  setMcpServers = async () => ({ added: [], removed: [], errors: {} })
  supportedCommands = async () => []
  initializationResult = async () => ({
    commands: [],
    agents: [],
    output_style: 'default',
    available_output_styles: [],
    models: [],
    account: {},
  });

  [Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    return {
      next: () => {
        const value = this.#messages.shift()
        if (value) return Promise.resolve({ value, done: false })
        if (this.#closed) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => this.#waiters.push(resolve))
      },
    }
  }
}

function open(options: { accountHome?: string; saveWaitMs?: number; refuse?: string } = {}) {
  const queries: FakeQuery[] = []
  const starts: Options[] = []
  const adapter = new ClaudeCodeAdapter({
    ...(options.accountHome ? { accountHome: options.accountHome } : {}),
    ...(options.saveWaitMs === undefined ? {} : { saveWaitMs: options.saveWaitMs }),
    createQuery: (input) => {
      const query = new FakeQuery()
      if (options.refuse) {
        const refusal = new Error(options.refuse)
        query.initializationResult = () => Promise.reject(refusal)
      }
      queries.push(query)
      starts.push(input.options)
      return query as unknown as ClaudeQueryRuntime
    },
  })
  adapters.push(adapter)
  return { adapter, queries, starts }
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const text = (words: string) => ({ role: 'assistant', content: [{ type: 'text', text: words }] })

describe('the end of a Claude Code conversation, as a move has to find it saved', () => {
  it('names the newest message of the main conversation, and not a helper’s', async () => {
    const { adapter, queries } = open()
    const thread = await adapter.startThread(WORKSPACE)
    expect(adapter.savedThrough()).toBeUndefined()

    await adapter.sendTurn(thread.id, 'Work')
    const prompt = adapter.savedThrough()
    expect(prompt).toMatch(/^[0-9a-f-]{36}$/)

    const seen: Array<string | undefined> = []
    const emit = async (message: object) => {
      queries[0]!.emit(message)
      await tick()
      seen.push(adapter.savedThrough())
    }
    await emit({ type: 'assistant', uuid: 'a1', parent_tool_use_id: null, message: text('One') })
    await emit({
      type: 'assistant',
      uuid: 'h1',
      parent_tool_use_id: 'call',
      message: text('Helper'),
    })
    await emit({
      type: 'user',
      uuid: 'r1',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }],
      },
    })
    await emit({
      type: 'user',
      uuid: 'h2',
      parent_tool_use_id: 'call',
      message: { role: 'user', content: [] },
    })
    await emit({ type: 'system', subtype: 'compact_boundary', uuid: 'c1', compact_metadata: {} })
    await emit({ type: 'system', subtype: 'status', uuid: 's1', status: null })
    // What the API refuses, such as a used up limit, ends the turn as an answer of its own.
    await emit({
      type: 'assistant',
      uuid: 'e1',
      parent_tool_use_id: null,
      error: 'rate_limit',
      message: { ...text('You have hit your limit'), model: '<synthetic>' },
    })
    expect(seen).toEqual(['a1', 'a1', 'r1', 'r1', 'c1', 'c1', 'e1'])

    // The chat's process may be stopped before the chat moves.
    await adapter.dispose()
    expect(adapter.savedThrough()).toBe('e1')
  })
})

describe('a move of a session whose end is saved late', () => {
  const user = (uuid: string) =>
    `${JSON.stringify({ type: 'user', uuid, sessionId: SAVED, message: { role: 'user', content: uuid } })}\n`
  const saved = () => {
    const root = folder()
    const project = path.join(root, 'projects', '-elsewhere')
    mkdirSync(project, { recursive: true })
    const transcript = path.join(project, `${SAVED}.jsonl`)
    writeFileSync(transcript, user('u1'))
    return { root, transcript }
  }
  const projectIn = (accountHome: string) =>
    path.join(accountHome, 'projects', claudeProjectFolder(WORKSPACE)!)

  it('waits for it before it starts Claude Code on the copy', async () => {
    const { root, transcript } = saved()
    const accountHome = folder()
    const { adapter, starts } = open({ accountHome })
    const moving = adapter.forkThread(WORKSPACE, {
      threadId: `claude-${SAVED}`,
      accountHome: root,
      through: 'u2',
    })
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(starts).toEqual([])
    appendFileSync(transcript, user('u2'))

    const thread = await moving
    const copy = path.join(projectIn(accountHome), `${thread.id.slice('claude-'.length)}.jsonl`)
    expect(readFileSync(copy, 'utf8')).toContain('"uuid":"u2"')
    expect(starts).toHaveLength(1)
  })

  it('rejects, starts nothing and leaves nothing when it never comes', async () => {
    const { root, transcript } = saved()
    const accountHome = folder()
    const { adapter, starts } = open({ accountHome, saveWaitMs: 60 })
    await expect(
      adapter.forkThread(WORKSPACE, {
        threadId: `claude-${SAVED}`,
        accountHome: root,
        through: 'u2',
      }),
    ).rejects.toThrow('Claude Code has not saved the end of the conversation.')
    expect(starts).toEqual([])
    expect(readdirSync(projectIn(accountHome))).toEqual([])
    expect(readFileSync(transcript, 'utf8')).toBe(user('u1'))
  })

  it("removes the session's tasks and helpers with a copy that could not be opened", async () => {
    const { root } = saved()
    const helpers = path.join(root, 'projects', '-elsewhere', SAVED, 'subagents')
    mkdirSync(helpers, { recursive: true })
    writeFileSync(path.join(helpers, 'agent-7f.jsonl'), user('h1'))
    mkdirSync(path.join(root, 'tasks', SAVED), { recursive: true })
    writeFileSync(path.join(root, 'tasks', SAVED, '1.json'), '{"id":"1"}')
    const accountHome = folder()
    const { adapter, starts } = open({
      accountHome,
      refuse: 'Claude Code returned an error result: No conversation found with session ID',
    })
    await expect(
      adapter.forkThread(WORKSPACE, { threadId: `claude-${SAVED}`, accountHome: root }),
    ).rejects.toThrow('No conversation found')
    expect(starts).toHaveLength(1)
    expect(readdirSync(projectIn(accountHome))).toEqual([])
    expect(readdirSync(path.join(accountHome, 'tasks'))).toEqual([])
    expect(existsSync(path.join(helpers, 'agent-7f.jsonl'))).toBe(true)
  })
})
