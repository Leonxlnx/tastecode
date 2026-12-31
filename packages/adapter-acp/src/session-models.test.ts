import { readFileSync } from 'node:fs'
import type { JsonRpcValue } from '@harness/proc'
import { JsonRpcError } from '@harness/proc'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AcpAdapter } from './adapter.js'
import { NewSessionResultSchema } from './protocol.js'
import { modelConfigOption, sessionModels } from './session-models.js'

/**
 * Captured session/new results (2026-10-19, Kilo 2026-12-30), trimmed to a few model options:
 * Devin and Kilo name their models only in a `model` config option; Mistral
 * Vibe sends the draft `models` list beside it.
 */
function fixture(name: string) {
  return NewSessionResultSchema.parse(
    JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')),
  )
}

/** What agents answered to initialize and session/new with nobody signed in (2026-12-30). */
const signedOut = z
  .record(
    z.string(),
    z.object({
      initialize: z.record(z.string(), z.json()),
      refused: z.object({ code: z.number(), message: z.string() }),
    }),
  )
  .parse(
    JSON.parse(
      readFileSync(new URL('./fixtures/signed-out-2026-12-30.json', import.meta.url), 'utf8'),
    ),
  )

type Answer = (params: unknown) => JsonRpcValue | Promise<JsonRpcValue>
/** How the fake agent answers the two requests a probe or a new chat makes. */
type AgentAnswers = {
  initialize: Answer
  'session/new': Answer
  'session/load'?: Answer
  'session/set_model'?: Answer
  'session/set_config_option'?: Answer
  'session/prompt'?: Answer
}
let answers: AgentAnswers | undefined
const sent: Array<{ method: string; params: unknown }> = []

vi.mock('@harness/proc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@harness/proc')>()),
  spawnCli: vi.fn(() => ({ pid: 1 })),
  StdioJsonRpc: class {
    onStderr(): void {}
    onNotification(): void {}
    onServerRequest(): void {}
    notify(): void {}
    dispose(): void {}
    async request(
      method: string,
      params: unknown,
      options: { result?: { parse(v: unknown): unknown } } = {},
    ) {
      sent.push({ method, params })
      const answer = answers?.[method as keyof AgentAnswers]
      const value = answer ? await answer(params) : null
      return options.result ? options.result.parse(value) : value
    }
  },
}))

const initialize: Answer = () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true } })

describe('ACP session models', () => {
  it('reads the model select an agent names on a new session', () => {
    const devin = fixture('session-new-devin-3000.11.3.json')
    expect(modelConfigOption(devin)?.id).toBe('model')
    const models = sessionModels(devin)
    expect(models.map((model) => model.id)).toEqual([
      'adaptive',
      'swe-2-high',
      'swe-1-7-lightning-medium',
      'claude-fable-5-1-medium',
      'gemini-4-argon-medium',
    ])
    // The session's current value is the agent's own default.
    expect(models.filter((model) => model.isDefault).map((model) => model.id)).toEqual([
      'gemini-4-argon-medium',
    ])
    expect(models[1]).toEqual({
      id: 'swe-2-high',
      displayName: 'SWE-2',
      isDefault: false,
      reasoningEfforts: [],
      serviceTiers: [],
    })
  })

  it('has the efforts of the model the session runs on, where there is a choice', () => {
    const efforts = (name: string) =>
      sessionModels(fixture(name))
        .filter((model) => model.reasoningEfforts.length > 0)
        .map((model) => [model.id, model.reasoningEfforts, model.defaultReasoningEffort])
    expect(efforts('session-new-devin-3000.11.3.json')).toEqual([
      ['gemini-4-argon-medium', ['low', 'medium', 'high'], 'high'],
    ])
    // Kilo's has "Thinking" and nothing else.
    expect(efforts('session-new-kilo-7.11.3.json')).toEqual([])
  })

  it('keeps the select apart from other config options such as effort', () => {
    const kilo = fixture('session-new-kilo-7.11.3.json')
    expect(sessionModels(kilo).map((model) => model.id)).toEqual([
      'kilo/aion-labs/aion-3.5',
      'kilo/kilo-auto/free',
      'kilo/google/gemini-3-pro-image',
    ])
  })

  it('prefers the config option over the draft models list, and falls back to it', () => {
    const vibe = fixture('session-new-vibe-acp-2.7.2.json')
    expect(sessionModels(vibe).map((model) => [model.id, model.isDefault])).toEqual([
      ['devstral-2', true],
      ['devstral-small', false],
      ['local', false],
    ])
    expect(
      sessionModels({ ...vibe, configOptions: [] }).map((model) => [model.id, model.isDefault]),
    ).toEqual([
      ['devstral-2', true],
      ['devstral-small', false],
      ['local', false],
    ])
  })

  it('flattens grouped options and drops repeats', () => {
    expect(
      sessionModels({
        configOptions: [
          {
            id: 'model',
            category: 'model',
            type: 'select',
            currentValue: 'b',
            options: [
              { group: 'fast', name: 'Fast', options: [{ value: 'a', name: 'A' }] },
              { group: 'smart', name: 'Smart', options: [{ value: 'b' }, { value: 'a' }] },
            ],
          },
        ],
      }).map((model) => [model.id, model.displayName, model.isDefault]),
    ).toEqual([
      ['a', 'A', false],
      ['b', 'b', true],
    ])
  })
})

describe('ACP session probe', () => {
  it('reports signed in with the models of the session the agent opened', async () => {
    const vibe = fixture('session-new-vibe-acp-2.7.2.json')
    answers = { initialize, 'session/new': () => vibe as JsonRpcValue }
    const probe = await new AcpAdapter('vibe').probeSession()
    expect(probe.signedIn).toBe(true)
    expect(probe.models.map((model) => model.id)).toEqual(['devstral-2', 'devstral-small', 'local'])
  })

  it('says the models hear when the agent takes sound in a prompt', async () => {
    const vibe = fixture('session-new-vibe-acp-2.7.2.json')
    const hears = async (audio: boolean) => {
      answers = {
        initialize: () => ({
          protocolVersion: 1,
          agentCapabilities: { promptCapabilities: { audio } },
        }),
        'session/new': () => vibe as JsonRpcValue,
      }
      return (await new AcpAdapter('vibe').probeSession()).models.map((model) => model.audio)
    }
    expect(await hears(true)).toEqual([true, true, true])
    expect(await hears(false)).toEqual([undefined, undefined, undefined])
  })

  it('reports signed out when the agent refuses the session with auth_required', async () => {
    answers = {
      initialize,
      // Droid 0.233.0, Copilot 1.0.100, Qoder 1.1.74 and CodeBuddy all answer so.
      'session/new': () => {
        throw new JsonRpcError(-32000, 'Authentication required')
      },
    }
    expect(await new AcpAdapter('droid').probeSession()).toEqual({ signedIn: false, models: [] })
  })

  it.each(['bob', 'minimax', 'droid', 'qoder'] as const)(
    'reads what %s answered while nobody was signed in',
    async (id) => {
      const captured = signedOut[id]!
      answers = {
        initialize: () => captured.initialize,
        'session/new': () => {
          throw new JsonRpcError(captured.refused.code, captured.refused.message)
        },
      }
      expect(await new AcpAdapter(id).probeSession()).toEqual({ signedIn: false, models: [] })
      // Its own words can hold a code for its own window; a chat names the way in the app.
      const adapter = new AcpAdapter(id)
      await expect(adapter.startThread('/tmp/project', {})).rejects.toThrow(
        /^[\w ]+ is not signed in\. Sign in under Settings › Accounts, or run `\w+(?: login)?` in a terminal\.$/,
      )
      await adapter.dispose()
    },
  )

  it('passes any other failure on', async () => {
    answers = {
      initialize,
      'session/new': () => {
        throw new JsonRpcError(-32603, 'internal error')
      },
    }
    await expect(new AcpAdapter('droid').probeSession()).rejects.toThrow('internal error')
  })

  it('applies a chat model through the select the session named', async () => {
    const devin = fixture('session-new-devin-3000.11.3.json')
    answers = { initialize, 'session/new': () => devin as JsonRpcValue }
    sent.length = 0
    const adapter = new AcpAdapter('devin')
    await adapter.startThread('/tmp/project', { model: 'swe-2-high' })
    expect(sent.filter((entry) => entry.method === 'session/set_config_option')).toEqual([
      {
        method: 'session/set_config_option',
        params: { sessionId: devin.sessionId, configId: 'model', value: 'swe-2-high' },
      },
    ])
    await adapter.dispose()
  })
})

describe('the effort of an ACP agent’s model', () => {
  const devin = fixture('session-new-devin-3000.11.3.json')
  const chosen = () =>
    sent
      .filter(({ method }) => method === 'session/set_config_option')
      .map(({ params }) => {
        const { configId, value } = params as { configId: string; value: string }
        return `${configId}=${value}`
      })

  it('is set at the start and when it changes, and never one the model does not have', async () => {
    answers = {
      initialize,
      'session/new': () => devin as JsonRpcValue,
      'session/prompt': () => ({ stopReason: 'end_turn' }),
      // Its answer has every option as it stands now: SWE-2 comes with no effort to choose.
      'session/set_config_option': (params) => {
        const { value } = params as { value: string }
        const left = devin.configOptions!.filter(
          ({ category }) => category !== 'thought_level' || value !== 'swe-2-high',
        )
        return { configOptions: left } as JsonRpcValue
      },
    }
    sent.length = 0
    const adapter = new AcpAdapter('devin')
    const thread = await adapter.startThread('/tmp/project', { effort: 'low' })
    expect(chosen()).toEqual(['thought_level=low'])
    const turn = async (settings: { model?: string; effort?: string }) => {
      const over = new Promise<void>((resolve) =>
        adapter.on('event', (event) => event.type === 'turn.completed' && resolve()),
      )
      await adapter.sendTurn(thread.id, 'go', [], settings)
      await over
    }
    await turn({ effort: 'medium' })
    await turn({ model: 'swe-2-high', effort: 'medium' })
    await turn({ model: 'gemini-4-argon-medium', effort: 'medium' })
    expect(chosen()).toEqual([
      'thought_level=low',
      'thought_level=medium',
      'model=swe-2-high',
      'model=gemini-4-argon-medium',
      'thought_level=medium',
    ])
    await adapter.dispose()
  })
})

describe('an ACP agent that lists its models the older way', () => {
  const models = {
    currentModelId: 'swift',
    availableModels: [
      { modelId: 'swift', name: 'Swift' },
      { modelId: 'deep', name: 'Deep 2 Pro' },
    ],
  }
  const asked = () =>
    sent
      .filter(({ method }) => /set_|prompt/.test(method))
      .map(({ method, params }) => [method, (params as { modelId?: string }).modelId])

  it('is told the chosen model at the start, and again when the choice changes', async () => {
    answers = {
      initialize,
      'session/new': () => ({ sessionId: 's1', models }),
      'session/prompt': () => ({ stopReason: 'end_turn' }),
    }
    sent.length = 0
    const adapter = new AcpAdapter('droid')
    const ended = () =>
      new Promise<void>((resolve) =>
        adapter.on('event', (event) => event.type === 'turn.completed' && resolve()),
      )
    const thread = await adapter.startThread(process.cwd(), { model: 'deep' })
    let end = ended()
    await adapter.sendTurn(thread.id, 'one', [], { model: 'deep' })
    await end
    end = ended()
    await adapter.sendTurn(thread.id, 'two', [], { model: 'swift' })
    await end
    expect(asked()).toEqual([
      ['session/set_model', 'deep'],
      ['session/prompt', undefined],
      ['session/set_model', 'swift'],
      ['session/prompt', undefined],
    ])
    await adapter.dispose()
  })

  it('is told again for a saved chat, but never the model it runs on', async () => {
    answers = {
      initialize,
      'session/new': () => ({ sessionId: 's1', models }),
      'session/load': () => ({ models }),
    }
    sent.length = 0
    const adapter = new AcpAdapter('droid')
    await adapter.startThread(process.cwd(), { model: 'swift' })
    expect(asked()).toEqual([])
    await adapter.resumeThread('acp-droid-s1', process.cwd(), { model: 'deep' })
    expect(asked()).toEqual([['session/set_model', 'deep']])
    await adapter.dispose()
  })

  it('is not left on another model than the one shown when it cannot change it', async () => {
    answers = {
      initialize,
      'session/new': () => ({ sessionId: 's1', models }),
      'session/set_model': () => {
        throw new JsonRpcError(-32601, 'Method not found')
      },
    }
    const adapter = new AcpAdapter('droid')
    await expect(adapter.startThread(process.cwd(), { model: 'deep' })).rejects.toThrow(
      'Droid cannot change its model here. It runs on Swift: choose that one, or change it in Droid itself.',
    )
    await adapter.startThread(process.cwd(), { model: 'swift' })
    await adapter.dispose()
  })
})

describe('ACP probe reuse', () => {
  it('asks again after a signed-out answer, so a finished sign-in shows at once', async () => {
    const { probeAgentSession } = await import('./adapter.js')
    let signedIn = false
    let sessions = 0
    answers = {
      initialize,
      'session/new': () => {
        sessions += 1
        if (!signedIn) throw new JsonRpcError(-32000, 'Authentication required')
        return { sessionId: `probe-${sessions}` }
      },
    }
    expect((await probeAgentSession('copilot')).signedIn).toBe(false)
    signedIn = true
    expect((await probeAgentSession('copilot')).signedIn).toBe(true)
    // A signed-in answer serves the model list asked for right after it.
    expect((await probeAgentSession('copilot')).signedIn).toBe(true)
    expect(sessions).toBe(2)
  })

  it('shares one probe between checks asked for at the same time', async () => {
    const { probeAgentSession } = await import('./adapter.js')
    let sessions = 0
    answers = {
      initialize,
      'session/new': () => ({ sessionId: `probe-${++sessions}` }),
    }
    const [first, second] = await Promise.all([
      probeAgentSession('cline'),
      probeAgentSession('cline'),
    ])
    expect(first).toBe(second)
    expect(sessions).toBe(1)
  })
})
