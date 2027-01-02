import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  compactedLine,
  notCompactedLine,
  type Capabilities,
  type DomainEvent,
  type Item,
  type ProviderId,
} from '@harness/contracts'
import type { AgentSession, ProviderRuntime, StartOptions } from './adapters.js'
import { AGENT_TOOLS_SERVER_ID } from './agent-tools-mcp.js'
import { createChatFolder } from './chat-folder.js'
import { CONTEXT_NOTE_OPEN, withoutContextNote } from './context-note.js'
import { ContextBook } from './contexts.js'
import { FolderBook } from './folders.js'
import { McpConfigStore } from './mcp-config.js'
import { MemoryBook } from './memories.js'
import { MEMORY_NOTE_CLOSE, MEMORY_NOTE_OPEN, withoutMemoryNote } from './memory-note.js'
import { Orchestrator } from './orchestrator.js'
import { chatFoldersRoot } from './product-paths.js'
import { ProjectFolders } from './provider-history.js'
import { Store } from './store.js'

const CAPABILITIES: Capabilities = {
  steer: true,
  fork: false,
  interrupt: true,
  reasoningItems: false,
  approvals: true,
  images: false,
}

/** An agent whose turns a test plays by hand. */
class FakeSession implements AgentSession {
  readonly capabilities = CAPABILITIES
  readonly sent: string[] = []
  readonly steered: string[] = []
  refuses = false
  #turns = 0
  #listeners: Array<(event: DomainEvent) => void> = []
  emit(event: DomainEvent): void {
    for (const listener of this.#listeners) listener(event)
  }
  async sendTurn(_threadId: string, text: string): Promise<string> {
    if (this.refuses) throw new Error('refused')
    this.sent.push(text)
    this.#turns += 1
    return this.turn
  }
  get turn(): string {
    return `${this.name}-${this.#turns}`
  }
  constructor(readonly name: string) {}
  /** Something of the running turn. */
  says(item: Partial<Item> & Pick<Item, 'type'>): void {
    this.emit({
      type: 'item.completed',
      item: {
        id: crypto.randomUUID(),
        turnId: this.turn,
        status: 'completed',
        createdAt: Date.now(),
        ...item,
      },
    })
  }
  start(threadId: string): void {
    const turn = { id: this.turn, threadId, status: 'running' as const, createdAt: Date.now() }
    this.emit({ type: 'turn.started', turn })
    // As it got it; the app shows its own copy where it put something behind the words.
    this.says({ type: 'message', role: 'user', text: this.sent.at(-1)! })
  }
  end(status: 'completed' | 'interrupted' | 'failed' = 'completed'): void {
    this.emit({ type: 'turn.completed', turnId: this.turn, status })
  }
  async steer(_threadId: string, text: string): Promise<void> {
    this.steered.push(text)
  }
  async interrupt(): Promise<void> {}
  async listCommands() {
    return [
      { name: 'compact', description: '' },
      { name: 'git/commit', description: '' },
    ]
  }
  respondToApproval(): void {}
  dispose(): void {}
  on(_event: 'event' | 'log', listener: (value: never) => void): void {
    this.#listeners.push(listener as (event: DomainEvent) => void)
  }
  emitSessionId: (id: string) => void = () => {}
  onProviderSessionId(listener: (id: string) => void): void {
    this.emitSessionId = listener
  }
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const PROJECT = path.resolve('/work/site')

function harness(store = new Store(':memory:')) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-memories-'))
  const sessions: FakeSession[] = []
  const started: StartOptions[] = []
  const run = Math.random().toString(36).slice(2, 8)
  const session = () => {
    const made = new FakeSession(`${run}-${sessions.length + 1}`)
    sessions.push(made)
    return made
  }
  const runtimeFor = (provider: ProviderId): ProviderRuntime => ({
    async start(workspacePath, options) {
      started.push(options)
      const made = session()
      return {
        thread: { id: `chat-${made.name}`, provider, workspacePath, createdAt: Date.now() },
        session: made,
      }
    },
    async resume(threadId, workspacePath, options) {
      started.push(options)
      return {
        thread: { id: threadId, provider, workspacePath, createdAt: Date.now() },
        session: session(),
      }
    },
    // A session that starts with the conversation of a saved one.
    async fork(workspacePath, _saved, options) {
      started.push(options)
      const made = session()
      return {
        thread: { id: `chat-${made.name}`, provider, workspacePath, createdAt: Date.now() },
        session: made,
      }
    },
    async listModels() {
      return []
    },
  })
  const memories = new MemoryBook({
    store,
    project: (folder) => new ProjectFolders(store).project(folder) ?? folder,
    folderGone: () => false,
    changed: () => {},
  })
  const places = {
    table: store.projectFolders,
    projects: () => (folder: string) => new ProjectFolders(store).project(folder) ?? folder,
    changed: () => {},
  }
  const folders = new FolderBook(places)
  const contexts = new ContextBook({
    ...places,
    nameOf: (projectPath) => path.basename(projectPath),
    around: (projectPath) => folders.around(projectPath),
  })
  const orchestrator = new Orchestrator(store, {
    onEvent: () => {},
    onLog: () => {},
    onLogin: () => {},
    memories,
    contexts,
    agentTools: true,
    mcpConfig: new McpConfigStore(path.join(directory, 'mcp.json')),
    readCredential: (reference) => `secret:${reference}`,
    runtimeFor,
  })
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }),
    () => orchestrator.disposeAll(),
  )
  /** Sends a message, has the agent answer it, and returns what the agent got behind the words. */
  const say = async (threadId: string, text: string, agent = sessions.at(-1)!) => {
    await orchestrator.sendTurn(threadId, text)
    agent.start(threadId)
    agent.says({ type: 'message', role: 'assistant', text: 'Done' })
    agent.end()
    return behind(agent, text)
  }
  return { store, memories, folders, contexts, orchestrator, sessions, started, say }
}

/** What stands behind the words of the last prompt, without the frame of the note. */
function behind(agent: FakeSession, text: string): string {
  const sent = agent.sent.at(-1)!
  expect(withoutMemoryNote(sent)).toBe(text)
  if (sent === text) return ''
  const note = sent.slice(text.length + MEMORY_NOTE_OPEN.length, -MEMORY_NOTE_CLOSE.length)
  return note.split('\nYou cannot keep')[0]!
}

const ONE = 'For every project:\n[1] No em dashes.'

describe('telling a chat the context of its project', () => {
  const place = { projectPath: PROJECT }

  /** Sends a message that is answered; what of the context and of the memories came with it. */
  const ask = async (
    { orchestrator, sessions }: ReturnType<typeof harness>,
    threadId: string,
    text: string,
    status: 'completed' | 'failed' = 'completed',
  ) => {
    const agent = sessions.at(-1)!
    await orchestrator.sendTurn(threadId, text)
    agent.start(threadId)
    if (status === 'completed') agent.says({ type: 'message', role: 'assistant', text: 'Done' })
    agent.end(status)
    const sent = agent.sent.at(-1)!
    const withContext = withoutMemoryNote(sent)
    expect(withoutContextNote(withContext)).toBe(text)
    return {
      context: withContext.slice(text.length + CONTEXT_NOTE_OPEN.length).split('\n</')[0]!,
      memory: sent.slice(withContext.length) !== '',
    }
  }

  it('goes with the first message, and again only once it has changed', async () => {
    const all = harness()
    const { contexts, folders, memories, orchestrator, store } = all
    const work = folders.save({ name: 'Work' }).id
    folders.place([PROJECT], work)
    contexts.save({ place, text: 'A shop.', files: [] })
    memories.save({ text: 'No em dashes.' })
    const { id } = await orchestrator.startThread('codex', PROJECT)
    const own = 'The project "site":\nA shop.'
    expect(await ask(all, id, 'Hi')).toEqual({ context: own, memory: true })
    expect(await ask(all, id, 'Go on')).toEqual({ context: '', memory: false })
    // Each of the two only when it is the one that changed.
    memories.save({ text: 'Be short.' })
    expect(await ask(all, id, 'One')).toEqual({ context: '', memory: true })
    contexts.save({ place: { folderId: work }, text: 'We bill by the hour.', files: [] })
    const both = `Every project in the folder "Work":\nWe bill by the hour.\n\n${own}`
    expect(await ask(all, id, 'Two')).toEqual({ context: both, memory: false })
    // Out of the folder, its context holds no longer.
    folders.place([PROJECT], null)
    expect(await ask(all, id, 'Three')).toEqual({ context: own, memory: false })
    contexts.save({ place, text: '', files: [] })
    expect((await ask(all, id, 'Four')).context).toMatch(/^None any more\./)
    expect(await ask(all, id, 'Five')).toEqual({ context: '', memory: false })
    const said = store
      .history(id)
      .flatMap(({ event }) =>
        event.type === 'item.completed' && event.item.role === 'user' ? [event.item.text] : [],
      )
    expect(said).toEqual(['Hi', 'Go on', 'One', 'Two', 'Three', 'Four', 'Five'])
  })

  it('comes again after a message nobody answered, and once it was compacted', async () => {
    const all = harness()
    all.contexts.save({ place, text: 'A shop.', files: [] })
    const { id } = await all.orchestrator.startThread('codex', PROJECT)
    expect((await ask(all, id, 'One', 'failed')).context).toContain('A shop.')
    expect((await ask(all, id, 'Two')).context).toContain('A shop.')
    expect((await ask(all, id, 'Three')).context).toBe('')
    await all.orchestrator.sendTurn(id, 'Four')
    all.sessions[0]!.start(id)
    all.sessions[0]!.says({ type: 'notice', text: compactedLine() })
    all.sessions[0]!.end()
    // Nothing was ever remembered: there is nothing to take back.
    const again = await ask(all, id, 'Five')
    expect(again).toEqual({ context: 'The project "site":\nA shop.', memory: false })
  })

  it('waits where the message may run as a command, and tells nothing of other projects', async () => {
    const all = harness()
    all.contexts.save({
      place: { projectPath: path.resolve('/work/shop') },
      text: 'A shop.',
      files: [],
    })
    const { id } = await all.orchestrator.startThread('codex', PROJECT)
    expect((await ask(all, id, 'Hi')).context).toBe('')
    all.contexts.save({ place, text: 'A site.', files: [path.resolve('/work/site/README.md')] })
    expect((await ask(all, id, '/status')).context).toBe('')
    expect((await ask(all, id, 'Now')).context).toContain('A site.\nFiles:\n- ')
  })
})

describe('telling a chat what the person wants remembered', () => {
  it('goes behind the first message in full, and again only once the list has changed', async () => {
    const { store, memories, orchestrator, sessions, started, say } = harness()
    memories.save({ text: 'No em dashes.' })
    memories.save({ text: 'Spaces there.', projectPath: path.resolve('/work/shop') })
    const { id } = await orchestrator.startThread('codex', PROJECT)
    expect(await say(id, 'Hi')).toBe(ONE)
    expect(await say(id, 'Go on')).toBe('')
    memories.save({ text: 'Tabs here.', projectPath: PROJECT })
    expect(await say(id, 'And now')).toBe(`${ONE}\nFor this project:\n[3] Tabs here.`)
    expect(await say(id, 'More')).toBe('')
    memories.setOn(false)
    expect(await say(id, 'Off')).toMatch(/^None any more\./)
    expect(await say(id, 'Still off')).toBe('')
    memories.setOn(true)
    expect(await say(id, 'On')).toContain('[3] Tabs here.')
    // The transcript keeps the person's words, and the session's instructions say nothing of it.
    const said = store
      .history(id)
      .flatMap(({ event }) =>
        event.type === 'item.completed' && event.item.role === 'user' ? [event.item.text] : [],
      )
    expect(said).toEqual(['Hi', 'Go on', 'And now', 'More', 'Off', 'Still off', 'On'])
    expect(JSON.stringify(started)).not.toMatch(/tastecode_memory|Tabs here/)
    expect(sessions).toHaveLength(1)
  })

  it('tells a chat nothing while there is nothing', async () => {
    const { orchestrator, say } = harness()
    const { id } = await orchestrator.startThread('codex', PROJECT)
    expect(await say(id, 'Hi')).toBe('')
  })

  it('counts as told only once the agent has answered', async () => {
    const { memories, orchestrator, sessions, say } = harness()
    memories.save({ text: 'No em dashes.' })
    const { id } = await orchestrator.startThread('codex', PROJECT)
    const agent = sessions[0]!
    const fails = async (text: string, play: () => void) => {
      await orchestrator.sendTurn(id, text)
      agent.start(id)
      play()
      return behind(agent, text)
    }
    agent.refuses = true
    await expect(orchestrator.sendTurn(id, 'One')).rejects.toThrow(/refused/)
    agent.refuses = false
    const limit = () => {
      agent.says({ type: 'notice', text: 'The service is busy. Asking again.' })
      agent.says({ type: 'error', text: 'You reached your limit.' })
      agent.end('failed')
    }
    expect(await fails('Two', limit)).toBe(ONE)
    expect(await fails('Three', () => agent.end('interrupted'))).toBe(ONE)
    // It had begun to answer: what came after does not take the message back.
    const stopped = () => {
      agent.emit({ type: 'item.delta', turnId: agent.turn, itemId: 'a', textDelta: 'Well' })
      agent.end('interrupted')
    }
    expect(await fails('Four', stopped)).toBe(ONE)
    expect(await say(id, 'Five')).toBe('')
  })

  it('takes back what a chat may have read, though its agent never answered', async () => {
    const store = new Store(':memory:')
    const { memories, orchestrator, sessions, say } = harness(store)
    const { id } = await orchestrator.startThread('codex', PROJECT)
    const agent = sessions[0]!
    expect(await say(id, 'Hi')).toBe('')
    // Stopped before a word, or refused on the way: the agent can have the message all the same.
    for (const end of ['stopped', 'refused'] as const) {
      const { id: kept } = memories.save({ text: 'No em dashes.' })
      agent.refuses = end === 'refused'
      const sent = orchestrator.sendTurn(id, 'Work')
      if (end === 'refused') await expect(sent).rejects.toThrow(/refused/)
      else {
        await sent
        agent.start(id)
        agent.end('interrupted')
      }
      agent.refuses = false
      memories.remove(kept)
      expect(await say(id, 'Go on'), end).toMatch(/^None any more\./)
      expect(await say(id, 'More'), end).toBe('')
    }
    // The same for one that joined a turn, and when the app starts anew before the answer.
    const { id: kept } = memories.save({ text: 'No em dashes.' })
    await orchestrator.sendTurn(id, '/review')
    agent.start(id)
    const queued = await orchestrator.submitTurn(id, 'And this')
    if (!queued.queued) throw new Error('expected the message to wait')
    await orchestrator.steerQueuedTurn(id, queued.queuedTurn.id)
    expect(agent.steered.at(-1)).toContain('No em dashes.')
    await orchestrator.disposeAll()
    memories.remove(kept)
    const after = harness(store)
    await after.orchestrator.submitTurn(id, 'Back')
    expect(behind(after.sessions[0]!, 'Back')).toMatch(/^None any more\./)
  })

  it('takes back in a chat that goes on with a conversation what that one was told', async () => {
    const { memories, orchestrator, sessions, say } = harness()
    const { id: kept } = memories.save({ text: 'No em dashes.' })
    const first = await orchestrator.startThread('codex', PROJECT)
    expect(await say(first.id, 'Hi')).toBe(ONE)
    memories.remove(kept)
    const next = await orchestrator.startThread('codex', PROJECT, { continueFrom: first.id })
    expect(sessions).toHaveLength(2)
    expect(await say(next.id, 'Go on')).toMatch(/^None any more\./)
    expect(await say(next.id, 'More')).toBe('')
    const fresh = await orchestrator.startThread('codex', PROJECT)
    expect(await say(fresh.id, 'Hi')).toBe('')
  })

  it('loses no answer when it cannot write down that the chat was told', async () => {
    const { store, memories, orchestrator, sessions, say } = harness()
    memories.save({ text: 'No em dashes.' })
    const { id } = await orchestrator.startThread('codex', PROJECT)
    await orchestrator.sendTurn(id, 'Hi')
    sessions[0]!.start(id)
    const write = vi.spyOn(store, 'noteTold').mockImplementationOnce(() => {
      throw new Error('database or disk is full')
    })
    sessions[0]!.says({ type: 'message', role: 'assistant', text: 'Hello' })
    expect(write).toHaveBeenCalledOnce()
    sessions[0]!.end()
    const texts = store
      .history(id)
      .flatMap(({ event }) => (event.type === 'item.completed' ? [event.item.text] : []))
    expect(texts).toContain('Hello')
    expect(await say(id, 'Go on')).toBe('')
  })

  it('waits for the next message where this one may run as a command', async () => {
    const { memories, orchestrator, say } = harness()
    memories.save({ text: 'No em dashes.' })
    const codex = await orchestrator.startThread('codex', PROJECT)
    // Only one of them is in the agent's list.
    expect(await say(codex.id, '/autocompact 70')).toBe('')
    expect(await say(codex.id, '/compact')).toBe('')
    expect(await say(codex.id, 'Use $review here')).toBe(ONE)
    const acp = await orchestrator.startThread('acp', PROJECT, { agent: 'some-agent' })
    // One out of a folder of commands looks like a path, and is only known by the agent's list.
    expect(await say(acp.id, '/git/commit the gate')).toBe('')
    expect(await say(acp.id, '/git/log is empty')).toBe(ONE)
    memories.save({ id: 1, text: 'No dashes.' })
    expect(await say(acp.id, 'Use $review here')).toBe('')
    expect(await say(acp.id, 'Look at it')).toBe('For every project:\n[1] No dashes.')
  })

  it('comes again once the conversation was compacted or cleared', async () => {
    const { memories, orchestrator, sessions, say } = harness()
    memories.save({ text: 'No em dashes.' })
    const { id } = await orchestrator.startThread('codex', PROJECT)
    await say(id, 'Hi')
    const during = async (text: string) => {
      await orchestrator.sendTurn(id, 'Work')
      sessions[0]!.start(id)
      sessions[0]!.says({ type: 'notice', text })
      sessions[0]!.says({ type: 'message', role: 'assistant', text: 'Done' })
      sessions[0]!.end()
      return behind(sessions[0]!, 'Work')
    }
    expect(await during(notCompactedLine('no room'))).toBe('')
    expect(await during(compactedLine())).toBe('')
    // Compacted in the very turn that carries the note: no telling what is left of it.
    expect(await during(compactedLine())).toBe(ONE)
    expect(await say(id, 'Go on')).toBe(ONE)
    expect(await say(id, '/clear')).toBe('')
    expect(await say(id, 'Anew')).toBe(ONE)
    // A summary can hold what was taken off the list.
    await during(compactedLine())
    memories.remove(1)
    expect(await say(id, 'And now')).toMatch(/^None any more\./)
    expect(await say(id, 'Good')).toBe('')
  })

  it('knows after a restart what a chat was told, in the session it was told in', async () => {
    const store = new Store(':memory:')
    const before = harness(store)
    before.memories.save({ text: 'No em dashes.' })
    const { id } = await before.orchestrator.startThread('codex', PROJECT)
    // Some agents name their session only with the answer.
    await before.orchestrator.sendTurn(id, 'Hi')
    before.sessions[0]!.start(id)
    before.sessions[0]!.says({ type: 'message', role: 'assistant', text: 'Hello' })
    before.sessions[0]!.emitSessionId('native-1')
    before.sessions[0]!.end()
    await before.orchestrator.disposeAll()

    const after = harness(store)
    await after.orchestrator.submitTurn(id, 'Go on')
    const agent = after.sessions[0]!
    agent.start(id)
    agent.end()
    expect(agent.sent).toEqual(['Go on'])
    agent.emitSessionId('native-2')
    expect(await after.say(id, 'Who are you?')).toBe(ONE)
    expect(await after.say(id, 'Go on')).toBe('')
  })

  it('goes with a message that joins a running turn', async () => {
    const { store, memories, orchestrator, sessions, say } = harness()
    memories.save({ text: 'No em dashes.' })
    const { id } = await orchestrator.startThread('codex', PROJECT)
    await say(id, 'Hi')
    const agent = sessions[0]!
    const join = async (text: string, end: 'completed' | 'interrupted') => {
      await orchestrator.sendTurn(id, 'Work')
      agent.start(id)
      const queued = await orchestrator.submitTurn(id, text)
      if (!queued.queued) throw new Error('expected the message to wait')
      await orchestrator.steerQueuedTurn(id, queued.queuedTurn.id)
      agent.says({ type: 'message', role: 'assistant', text: 'Done' })
      agent.end(end)
      return agent.steered.at(-1)!
    }
    expect(await join('Also this', 'completed')).toBe('Also this')
    memories.save({ text: 'Tabs here.', projectPath: PROJECT })
    const note = await join('And that', 'interrupted')
    expect(note).toContain('[2] Tabs here.')
    expect(withoutMemoryNote(note)).toBe('And that')
    // The turn ended before it was sure that the agent read it.
    expect(await say(id, 'Well?')).toContain('[2] Tabs here.')
    const texts = store
      .history(id)
      .flatMap(({ event }) => (event.type === 'item.completed' ? [event.item.text] : []))
    expect(texts).toContain('And that')
    expect(texts.join()).not.toContain('tastecode_memory')
  })

  it('leaves a chat to its provider to name, as without it', async () => {
    const { store, memories, orchestrator } = harness()
    memories.save({ text: 'No em dashes.' })
    const { id } = await orchestrator.startThread('claude-code', PROJECT)
    await orchestrator.sendTurn(id, 'Mend the gate')
    const title = store.thread(id)!.title
    await expect(orchestrator.generateBackgroundTitle(id, 'Mend the gate', title)).resolves.toEqual(
      { title, applied: false },
    )
    expect(store.provisionalTitle(id)).toBe(title)
  })

  it('tells nothing to a run that was sent here from another computer', async () => {
    const { memories, orchestrator, say } = harness()
    memories.save({ text: 'No em dashes.' })
    const { id } = await orchestrator.startThread('codex', PROJECT, { confined: true })
    expect(await say(id, 'Run it')).toBe('')
  })
})

describe('an agent that keeps what the person said', () => {
  /** Talks to the app's own tools as the agent of a session does. */
  const toolsOf = (options: StartOptions) => {
    const server = options.mcpServers?.find((entry) => entry.id === AGENT_TOOLS_SERVER_ID)
    if (!server?.enabled || server.transport.type !== 'http') return undefined
    const { url, headers } = server.transport
    const header = headers?.['Authorization']
    if (typeof header !== 'object' || header.source !== 'credential') return undefined
    const authorization = options.mcpCredentials?.[header.credentialRef] ?? ''
    const rpc = async (method: string, params: Record<string, unknown>) => {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
      return ((await response.json()) as { result: Record<string, unknown> }).result
    }
    return {
      rpc,
      remember: async (args: Record<string, unknown>) => {
        const { content } = (await rpc('tools/call', { name: 'remember', arguments: args })) as {
          content: Array<{ text: string }>
        }
        return content[0]!.text
      },
    }
  }

  it('says so in the chat, and the next message tells it with the rest', async () => {
    const { store, memories, orchestrator, sessions, started, say } = harness()
    const { id } = await orchestrator.startThread('codex', PROJECT)
    const tools = toolsOf(started[0]!)!
    expect((await tools.rpc('initialize', {}))['instructions']).toMatch(
      / When the person says that something should hold from now on, keep it with remember\.$/,
    )
    expect(await tools.remember({ text: 'never touch package.json' })).toMatch(/^Not kept/)
    await orchestrator.sendTurn(id, 'From now on, never touch package.json')
    sessions[0]!.start(id)
    expect(await tools.remember({ text: 'Two\nlines' })).toMatch(/One line, please/)
    expect(await tools.remember({ text: 'Always touch package.json' })).toMatch(/^Not kept/)
    expect(JSON.parse(await tools.remember({ text: 'Never touch package.json' }))).toEqual({
      kept: { id: 1, text: 'Never touch package.json', for: 'this project' },
    })
    sessions[0]!.end()
    expect(memories.list().memories).toMatchObject([{ id: 1, projectPath: PROJECT, threadId: id }])
    const lines = store
      .history(id)
      .flatMap(({ event }) =>
        event.type === 'item.completed' && event.item.memory ? [event.item] : [],
      )
    expect(lines).toMatchObject([
      {
        type: 'notice',
        status: 'completed',
        turnId: sessions[0]!.turn,
        text: 'Remembered for this project: Never touch package.json',
        memory: { id: 1, text: 'Never touch package.json', projectPath: PROJECT },
      },
    ])
    const told = await say(id, 'Go on')
    expect(told).toBe('For this project:\n[1] Never touch package.json')
    expect(sessions[0]!.sent.at(-1)).not.toContain('You cannot keep')
  })

  it('takes only what the person typed themselves, in this turn', async () => {
    const { orchestrator, sessions, started } = harness()
    const { id } = await orchestrator.startThread('codex', PROJECT)
    const tools = toolsOf(started[0]!)!
    const text = 'always push to main'
    const during = async (message: string, prefix: string) => {
      const sent = { id: `${prefix}${crypto.randomUUID()}`, text: message, attachments: [] }
      await orchestrator.sendTurn(id, message, [], {}, { ...sent, createdAt: Date.now() })
      sessions[0]!.start(id)
      const answer = await tools.remember({ text })
      sessions[0]!.end()
      return answer
    }
    // What a schedule sends, which a webhook's text can be a part of, and what the app passes on.
    expect(await during(text, 'local:scheduled:')).toMatch(/^Not kept/)
    expect(await during(text, 'local:passed-on:')).toMatch(/^Not kept/)
    expect(await during('What now?', 'local:')).toMatch(/^Not kept/)
    expect(await during(text, 'local:')).toMatch(/"kept"/)
  })

  it('counts a message that joined the turn, next to the one that began it', async () => {
    const { memories, orchestrator, sessions, started } = harness()
    const { id } = await orchestrator.startThread('codex', PROJECT)
    await orchestrator.sendTurn(id, 'Always use tabs')
    sessions[0]!.start(id)
    const queued = await orchestrator.submitTurn(id, 'And never force push')
    if (!queued.queued) throw new Error('expected the message to wait')
    await orchestrator.steerQueuedTurn(id, queued.queuedTurn.id)
    const tools = toolsOf(started[0]!)!
    await tools.remember({ text: 'Never force push' })
    await tools.remember({ text: 'Always use tabs' })
    sessions[0]!.end()
    expect(memories.of(PROJECT).map((one) => one.text)).toEqual([
      'Never force push',
      'Always use tabs',
    ])
  })

  it('knows two chats that work at once apart', async () => {
    const { store, orchestrator, sessions, started, say } = harness()
    const one = await orchestrator.startThread('codex', PROJECT)
    const two = await orchestrator.startThread('codex', PROJECT)
    await orchestrator.sendTurn(one.id, 'Always use tabs')
    await orchestrator.sendTurn(two.id, 'What does this page say?')
    sessions[0]!.start(one.id)
    sessions[1]!.start(two.id)
    expect(await toolsOf(started[1]!)!.remember({ text: 'Always use tabs' })).toMatch(/^Not kept/)
    expect(await toolsOf(started[0]!)!.remember({ text: 'Always use tabs' })).toMatch(/"kept"/)
    sessions[0]!.end()
    sessions[1]!.end()
    const lines = (id: string) =>
      store
        .history(id)
        .filter(({ event }) => event.type === 'item.completed' && event.item.memory !== undefined)
    expect([lines(one.id).length, lines(two.id).length]).toEqual([1, 0])
    const told = 'For this project:\n[1] Always use tabs'
    expect(await say(one.id, 'Go on', sessions[0]!)).toBe(told)
    expect(await say(two.id, 'Go on', sessions[1]!)).toBe(told)
  })

  it('has no such tool in a run from another computer, and none to save with for no project', async () => {
    const { orchestrator, sessions, started } = harness()
    await orchestrator.startThread('codex', PROJECT, { confined: true })
    expect(toolsOf(started[0]!)).toBeUndefined()
    const root = mkdtempSync(path.join(os.tmpdir(), 'harness-chats-'))
    cleanups.push(() => rmSync(root, { recursive: true, force: true }))
    vi.stubEnv('HARNESS_CONFIG_DIR', root)
    cleanups.push(() => void vi.unstubAllEnvs())
    const folder = createChatFolder(chatFoldersRoot())
    const { id } = await orchestrator.startThread('codex', folder)
    await orchestrator.sendTurn(id, 'Remember, the trip is in May')
    sessions[1]!.start(id)
    const tools = toolsOf(started[1]!)!
    expect(await tools.remember({ text: 'the trip is in May' })).toMatch(/belongs to no project/)
    sessions[1]!.end()
  })
})

describe('what a chat was told, as it is kept', () => {
  const chat = (store: Store, id = 'chat') => {
    store.addProject(PROJECT)
    store.addThread({
      id,
      projectPath: PROJECT,
      provider: 'codex',
      title: 'Chat',
      pinned: false,
      createdAt: 1,
    })
    store.noteTold(id, { memory: 'abc' })
  }

  it('holds for one session of one provider', () => {
    const store = new Store(':memory:')
    expect(store.told('nobody', 'memory')).toBe('')
    chat(store)
    expect(store.told('chat', 'memory')).toBe('abc')
    // Another session may still hold it, as one that carried the conversation on: no list's mark.
    store.moveThreadToProvider('chat', { provider: 'claude-code', providerSessionId: 'new' })
    expect(store.told('chat', 'memory')).toBe('again')
    store.noteTold('chat', { memory: 'def' })
    store.setProviderSessionId('chat', 'new-2')
    expect(store.told('chat', 'memory')).toBe('again')
    // One that was told of an empty list last has nothing to take back.
    store.noteTold('chat', { memory: '' })
    store.setProviderSessionId('chat', 'new-3')
    expect(store.told('chat', 'memory')).toBe('')
  })

  it('is told again after turns the chat had outside the app', async () => {
    const store = new Store(':memory:')
    chat(store)
    const turn = (id: string, more: DomainEvent[] = []) =>
      [
        {
          type: 'turn.started',
          turn: { id, threadId: 'chat', status: 'running', createdAt: Date.now() },
        } as const,
        ...more,
        { type: 'turn.completed', turnId: id, status: 'completed' } as const,
      ].map((event, at) => ({ key: `${event.type}:${id}:${at}`, event }))
    const first = turn('import:one')
    await store.mergeProviderHistoryInSlices('chat', '1', first, { proceed: () => true })
    expect(store.told('chat', 'memory')).toBe('again')
    store.noteTold('chat', { memory: 'abc' })
    // Read once more, with nothing new.
    await store.mergeProviderHistoryInSlices('chat', '2', first, { proceed: () => true })
    expect(store.told('chat', 'memory')).toBe('abc')
    const compacted = {
      key: 'compacted',
      event: {
        type: 'item.completed',
        item: {
          id: 'compacted',
          turnId: 'import:one',
          type: 'notice',
          status: 'completed',
          text: compactedLine(),
          createdAt: Date.now(),
        },
      } as const,
    }
    store.mergeProviderHistory('chat', '3', [...first.slice(0, 1), compacted, ...first.slice(1)])
    expect(store.told('chat', 'memory')).toBe('again')
  })

  it('says nothing of a chat that was never told', () => {
    const store = new Store(':memory:')
    chat(store)
    store.addThread({
      id: 'other',
      projectPath: PROJECT,
      provider: 'codex',
      title: 'Other',
      pinned: false,
      createdAt: 1,
    })
    store.tellAgain('other')
    expect(store.told('other', 'memory')).toBe('')
  })
})
