import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DomainEvent, ProviderId } from '@harness/contracts'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSession, ProviderRuntime } from './adapters.js'
import { McpConfigStore } from './mcp-config.js'
import { goneFolderMessage, Orchestrator } from './orchestrator.js'
import { Store } from './store.js'

const root = mkdtempSync(path.join(os.tmpdir(), 'harness-gone-folder-'))
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
afterEach(() => vi.unstubAllEnvs())

function folder(name: string): string {
  const made = path.join(root, `${name}-${crypto.randomUUID()}`)
  mkdirSync(made, { recursive: true })
  return made
}

function session(): AgentSession {
  const listeners: Array<(event: DomainEvent) => void> = []
  return {
    capabilities: {
      steer: false,
      fork: false,
      interrupt: true,
      reasoningItems: false,
      approvals: false,
      images: false,
    },
    sendTurn: async (threadId) => {
      const turnId = `turn-${crypto.randomUUID()}`
      setImmediate(() => {
        for (const listener of listeners) {
          listener({
            type: 'turn.started',
            turn: { id: turnId, threadId, status: 'running', createdAt: Date.now() },
          })
        }
      })
      return turnId
    },
    interrupt: async () => {},
    respondToApproval: () => {},
    dispose: () => {},
    on: (event: 'event' | 'log', listener: (value: never) => void) => {
      if (event === 'event') listeners.push(listener as (event: DomainEvent) => void)
    },
  }
}

/** Runtimes that record where they were asked to run; the folder check is the real one. */
function setup(store = new Store(':memory:')) {
  const launched: string[] = []
  const runtimeFor = (provider: ProviderId): ProviderRuntime => {
    if (provider === 'api') throw new Error('API key connections were removed.')
    return {
      async start(workspacePath) {
        launched.push(workspacePath)
        return {
          thread: {
            id: `${provider}-${crypto.randomUUID()}`,
            provider,
            workspacePath,
            createdAt: Date.now(),
          },
          session: session(),
        }
      },
      async resume(threadId, workspacePath) {
        launched.push(workspacePath)
        return {
          thread: { id: threadId, provider, workspacePath, createdAt: Date.now() },
          session: session(),
        }
      },
      async listModels() {
        return []
      },
    }
  }
  const orchestrator = new Orchestrator(store, {
    onEvent: () => {},
    onLog: () => {},
    onLogin: () => {},
    runtimeFor,
    folderExists: existsSync,
    mcpConfig: new McpConfigStore(path.join(root, `mcp-${crypto.randomUUID()}.json`)),
    worktreeRoot: path.join(root, 'trees'),
  })
  return { orchestrator, store, launched }
}

const send = (orchestrator: Orchestrator, threadId: string, text: string) =>
  orchestrator.submitTurn(threadId, text, [], {}, crypto.randomUUID())

describe('a chat whose project folder is gone', () => {
  it('names the folder when a new chat starts in it', async () => {
    const { orchestrator, launched } = setup()
    const gone = path.join(root, 'never-made')

    await expect(orchestrator.startThread('codex', gone)).rejects.toThrow(goneFolderMessage(gone))
    expect(launched).toEqual([])
    await orchestrator.disposeAll()
  })

  it('names the folder when a stored chat resumes after it was moved', async () => {
    const store = new Store(':memory:')
    const first = setup(store)
    const project = folder('moved')
    const chat = await first.orchestrator.startThread('codex', project)
    await first.orchestrator.disposeAll()
    renameSync(project, `${project}-elsewhere`)

    const { orchestrator, launched } = setup(store)
    await expect(send(orchestrator, chat.id, 'carry on')).rejects.toThrow(
      `This chat's folder ${project} is gone (moved or deleted). Put it back, or start a new chat in another project.`,
    )
    expect(launched).toEqual([])
    await orchestrator.disposeAll()
  })

  it('resumes as before while the folder is there', async () => {
    const store = new Store(':memory:')
    const first = setup(store)
    const project = folder('kept')
    const chat = await first.orchestrator.startThread('codex', project)
    await first.orchestrator.disposeAll()

    const { orchestrator, launched } = setup(store)
    await send(orchestrator, chat.id, 'carry on')
    expect(launched).toEqual([project])
    await orchestrator.disposeAll()
  })

  it('names the folder when the chat moves to another provider', async () => {
    const { orchestrator, launched } = setup()
    const project = folder('provider')
    const chat = await orchestrator.startThread('codex', project)
    rmSync(project, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })

    await expect(orchestrator.changeProvider(chat.id, { provider: 'claude-code' })).rejects.toThrow(
      goneFolderMessage(project),
    )
    expect(launched).toEqual([project])
    await orchestrator.disposeAll()
  })

  it('names the folder when a Side chat opens', async () => {
    const { orchestrator, launched } = setup()
    const project = folder('side')
    const chat = await orchestrator.startThread('codex', project)
    rmSync(project, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })

    await expect(orchestrator.startSideThread(chat.id)).rejects.toThrow(goneFolderMessage(project))
    expect(launched).toEqual([project])
    await orchestrator.disposeAll()
  })

  it('leaves a chat without a project as it was', async () => {
    const config = folder('config')
    vi.stubEnv('HARNESS_CONFIG_DIR', config)
    const { orchestrator, launched } = setup()
    const chatFolder = path.join(config, 'threads', '2026-12-14-quiet-river')

    await orchestrator.startThread('codex', chatFolder)
    expect(launched).toEqual([chatFolder])
    await orchestrator.disposeAll()
  })

  it('keeps the API connection message for an API chat', async () => {
    const store = new Store(':memory:')
    const project = path.join(root, 'api-project-gone')
    store.addProject(project)
    store.addThread({
      id: 'api-chat',
      provider: 'api',
      projectPath: project,
      title: 'Old API chat',
      createdAt: Date.now(),
    })
    const { orchestrator } = setup(store)

    await expect(send(orchestrator, 'api-chat', 'hello')).rejects.toThrow(
      'API key connections were removed.',
    )
    await orchestrator.disposeAll()
  })
})
