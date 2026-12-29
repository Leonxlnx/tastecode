import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import type { AccountId, Model, ProviderId } from '@harness/contracts'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountDirectory } from './account-directory.js'
import type { ProviderRuntime } from './adapters.js'
import { Orchestrator } from './orchestrator.js'
import type { CodexControlAdapter } from './provider-controls.js'
import { Store } from './store.js'

const terminals = vi.hoisted(() => ({
  keys: [] as string[],
  exit: undefined as ((terminalId: string, exitCode: number | null) => void) | undefined,
}))

// No shell runs here: a test says itself when an install, update or sign-in terminal ends.
vi.mock('./terminal.js', () => ({
  TerminalManager: class {
    #next = 0
    constructor(handlers: { onExit: (terminalId: string, exitCode: number | null) => void }) {
      terminals.exit = handlers.onExit
    }
    run(key: string) {
      terminals.keys.push(key)
      this.#next += 1
      return `terminal-${this.#next}`
    }
    async closeAll() {}
  },
}))

const root = mkdtempSync(path.join(os.tmpdir(), 'harness-provider-terminals-'))
mkdirSync(path.join(root, 'work'))
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

const accounts: AccountDirectory = {
  home: (_provider: ProviderId, accountId?: AccountId) =>
    accountId === undefined || accountId === 'default' ? undefined : path.join(root, accountId),
  active: () => 'default',
}

const model = (id: string): Model => ({
  id,
  displayName: id,
  isDefault: true,
  reasoningEfforts: [],
  serviceTiers: [],
})

/** Who the CLI is signed in as now, by account folder name; a control process reads it once. */
const signedIn = new Set<string>()
beforeEach(() => signedIn.clear())

class CodexControl extends EventEmitter {
  readonly #signedIn: boolean
  constructor(home: string | undefined) {
    super()
    this.#signedIn = signedIn.has(home ? path.basename(home) : 'default')
  }
  async start() {}
  async dispose() {}
  onUsageChanged() {}
  async account() {
    return { signedIn: this.#signedIn }
  }
  async listModels() {
    return [model(this.#signedIn ? 'gpt-signed-in' : 'gpt-signed-out')]
  }
}

function setup() {
  const listed: string[] = []
  let release = 1
  const orchestrator = new Orchestrator(new Store(':memory:'), {
    onEvent: () => {},
    onLog: () => {},
    onLogin: () => {},
    accounts,
    createCodex: (home) => new CodexControl(home) as unknown as CodexControlAdapter,
    // The shared process stays up through the test, as it does while the app polls it.
    controlIdleMs: 60_000,
    runtimeFor: (_provider, _onLog, home) =>
      ({
        listModels: async () => {
          listed.push(home ? path.basename(home) : 'default')
          return [model(`claude-opus-${release}`)]
        },
      }) as unknown as ProviderRuntime,
  })
  return { orchestrator, listed, update: () => (release += 1) }
}
const ids = (models: Model[]) => models.map((one) => one.id)

describe('when an install, update or sign-in terminal ends', () => {
  it('reads a sign-in finished in the CLI from a fresh control process', async () => {
    const { orchestrator } = setup()
    const terminal = orchestrator.launchProviderLogin('codex', 'codex login', 80, 24)
    await expect(orchestrator.account('codex')).resolves.toMatchObject({ signedIn: false })
    signedIn.add('default')
    // The process the app polls started before the sign-in was written.
    await expect(orchestrator.account('codex')).resolves.toMatchObject({ signedIn: false })

    terminals.exit?.(terminal, 0)
    await expect(orchestrator.account('codex')).resolves.toMatchObject({ signedIn: true })
    await orchestrator.disposeAll()
  })

  it("leaves the other accounts' processes alone after one account's sign-in", async () => {
    const { orchestrator } = setup()
    await orchestrator.account('codex')
    const terminal = orchestrator.launchProviderLogin('codex', 'codex login', 80, 24, {
      id: 'work',
      environment: {},
    })
    await expect(orchestrator.account('codex', undefined, 'work')).resolves.toMatchObject({
      signedIn: false,
    })
    signedIn.add('work').add('default')
    terminals.exit?.(terminal, 0)
    await expect(orchestrator.account('codex', undefined, 'work')).resolves.toMatchObject({
      signedIn: true,
    })
    await expect(orchestrator.account('codex')).resolves.toMatchObject({ signedIn: false })
    await orchestrator.disposeAll()
  })

  it("reads every account's models again after an update of the CLI they share", async () => {
    const { orchestrator, listed, update } = setup()
    await orchestrator.listModels('claude-code')
    await orchestrator.listModels('claude-code', undefined, 'work')
    expect(listed).toEqual(['default', 'work'])

    const terminal = orchestrator.installProvider('update:claude-code', 'claude update', 80, 24)
    update()
    terminals.exit?.(terminal, 0)
    // The list it had answers once more while the new one is read.
    await orchestrator.listModels('claude-code', undefined, 'work')
    await vi.waitFor(async () =>
      expect(ids(await orchestrator.listModels('claude-code', undefined, 'work'))).toEqual([
        'claude-opus-2',
      ]),
    )
    expect(listed).toEqual(['default', 'work', 'work'])
    await orchestrator.disposeAll()
  })
})

it('separates provider job keys by device while allowing the same phone to reattach', async () => {
  const { orchestrator } = setup()
  terminals.keys.length = 0
  try {
    for (const device of [undefined, 'one', 'two', 'one']) {
      orchestrator.launchProviderLogin('codex', 'test', 80, 24, undefined, undefined, device)
      orchestrator.installProvider('codex', 'test', 80, 24, device)
    }
    expect(new Set(terminals.keys).size).toBe(6)
    expect(terminals.keys.slice(6)).toEqual(terminals.keys.slice(2, 4))
  } finally {
    await orchestrator.disposeAll()
  }
})
