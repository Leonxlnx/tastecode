// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The agents as the window last heard them: each test sets its own roster.
const roster = vi.hoisted(() => ({ agents: [] as Agent[], known: true, complete: true }))
vi.mock('../agents', () => ({
  agentsNow: () => roster,
  logoFor: () => undefined,
}))

const { editSetup } = await import('./editSetup')

const signedIn: Agent['accounts'] = [
  { id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' },
]
const agent = (over: Partial<Agent>): Agent => ({
  id: 'codex',
  name: 'Codex',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: signedIn,
  models: [],
  ...over,
})

beforeEach(() => {
  localStorage.clear()
  roster.agents = []
  roster.known = true
})

describe('the Files editor’s agent', () => {
  it('runs on the model in use, at its low level, editing without asking', () => {
    roster.agents = [
      agent({
        id: 'codex',
        models: [{ id: 'gpt-a', name: 'GPT A', efforts: ['minimal', 'low', 'medium', 'high'] }],
      }),
      agent({
        id: 'claude-code',
        name: 'Claude Code',
        models: [{ id: 'opus', name: 'Opus', efforts: ['low', 'high'], default: true }],
      }),
    ]
    expect(editSetup('codex:gpt-a')).toEqual({
      agent: 'codex',
      model: 'gpt-a',
      effort: 'low',
      mode: 'auto',
    })
    expect(editSetup('claude-code:opus')).toEqual({
      agent: 'claude-code',
      model: 'opus',
      effort: 'low',
      mode: 'auto',
    })
  })

  it('takes the chat box’s last pick when none is named', () => {
    roster.agents = [
      agent({ id: 'codex', models: [{ id: 'gpt-a', name: 'GPT A', efforts: [] }] }),
      agent({
        id: 'grok',
        name: 'Grok',
        models: [{ id: 'grok-4', name: 'Grok 4', efforts: ['high', 'max'] }],
      }),
    ]
    localStorage.setItem('yolren.models.recent', JSON.stringify(['grok:grok-4']))
    // No `low` on this model: its lowest level.
    expect(editSetup()).toMatchObject({ agent: 'grok', model: 'grok-4', effort: 'high' })
  })

  it('keeps to the modes the agent declares, and to its default level where it has none', () => {
    roster.agents = [
      agent({
        id: 'acp:gemini',
        name: 'Gemini',
        modes: ['ask', 'full'],
        models: [{ id: 'g', name: 'G', efforts: [] }],
      }),
    ]
    expect(editSetup('acp:gemini:g')).toEqual({
      agent: 'acp:gemini',
      model: 'g',
      effort: '',
      mode: 'ask',
    })
  })

  it('names no agent while none can run, so the engine decides', () => {
    roster.agents = [
      agent({
        id: 'codex',
        accounts: [{ ...signedIn[0]!, signedIn: false }],
        models: [{ id: 'gpt-a', name: 'GPT A', efforts: ['low'] }],
      }),
    ]
    expect(editSetup('codex:gpt-a')).toEqual({ agent: '', model: '', effort: '', mode: 'auto' })
  })
})
