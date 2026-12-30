// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The agents as the window last heard them: each test sets its own roster.
const roster = vi.hoisted(() => ({
  agents: [] as Agent[],
  known: true,
  complete: true,
  offered: undefined as string[] | undefined,
}))
vi.mock('../agents', () => ({
  agentsNow: () => roster,
  logoFor: () => 'logo',
}))

const { notInBuild, ownModel, ownModelKey, ownRuns } = await import('./ownModel')
const { modelById } = await import('../models')
const { runs } = await import('./outgoing')

const account = (signedIn: boolean): Agent['accounts'] => [
  { id: 'default', builtIn: true, signedIn, limits: [], standing: 'ready' },
]
const claude: Agent = {
  id: 'claude-code',
  name: 'Claude Code',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: account(true),
  models: [
    { id: 'claude-fable-5-1', name: 'Fable 5.1', efforts: ['low', 'high'] },
    { id: 'opus', name: 'Opus 5.5', efforts: ['low', 'high'], default: true },
  ],
}
/** Signed out: it lists no models. */
const grok: Agent = {
  id: 'grok',
  name: 'Grok',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: account(false),
  models: [],
}

beforeEach(() => {
  roster.agents = [claude, grok]
  roster.known = true
  roster.complete = true
  roster.offered = undefined
})

describe("a chat's own model", () => {
  it("stays the chat's agent's where that agent lists no model for it", () => {
    // What the box used to show: another agent's model.
    expect(modelById('grok:grok-4.7').provider.id).toBe('claude-code')
    const own = ownModel('grok:grok-4.7')
    expect(own).toMatchObject({ id: 'grok:grok-4.7', model: 'grok-4.7', name: 'grok-4.7' })
    expect(own.provider).toMatchObject({ id: 'grok', name: 'Grok', models: [] })
  })

  it("runs nowhere then, where `runs` would send it to the default model's agent", () => {
    expect(runs('grok:grok-4.7')).toEqual({ agent: 'claude-code', model: 'opus' })
    expect(ownRuns('grok:grok-4.7')).toBeNull()
    expect(ownRuns('claude-code:opus')).toEqual({ agent: 'claude-code', model: 'opus' })
  })

  it('is a listed model as the picker has it', () => {
    expect(ownModel('claude-code:claude-fable-5-1')).toEqual(
      modelById('claude-code:claude-fable-5-1'),
    )
  })

  it('names the provider default for a chat that names no model', () => {
    const key = ownModelKey('grok', '')
    expect(key).toBe('grok:automatic')
    expect(ownModel(key!).name).toBe('Provider default')
  })

  it("is keyed under the agent's current name", () => {
    expect(ownModelKey('claude', 'claude-opus-4-1')).toBe('claude-code:claude-opus-4-1')
    expect(ownModelKey('', 'x')).toBeNull()
  })

  it('waits for the roster like the picker does', () => {
    roster.complete = false
    expect(ownModel('grok:grok-4.7')).toEqual(modelById('grok:grok-4.7'))
    roster.complete = true
    roster.agents = [claude]
    // An agent the window doesn't know: as the picker has it.
    expect(ownModel('gone:model')).toEqual(modelById('gone:model'))
  })
})

// QA round 10, bug 4: an OpenCode chat from an older profile, in a build that doesn't offer
// OpenCode, showed Claude Code's Opus 5.5 and "Claude Code doesn't list Opus 5.5 now".
describe('a chat whose agent this build does not offer', () => {
  it('names the agent properly, from the provider the build leaves out', () => {
    const offered = ['claude-code', 'codex', 'grok', 'cursor']
    expect(notInBuild('opencode', offered)).toBe('OpenCode')
    expect(notInBuild('acp:kimi', offered)).toBe('Kimi Code')
    expect(notInBuild('claude-code', offered)).toBeUndefined()
    // A host that can't say: every provider counts as offered.
    expect(notInBuild('opencode', undefined)).toBeUndefined()
  })

  it("keeps the chat's own agent and model, never another agent's", () => {
    roster.offered = ['claude-code', 'codex', 'grok', 'cursor']
    const key = ownModelKey('opencode', 'opencode/big-pickle')!
    const entry = ownModel(key)
    expect(entry).toMatchObject({
      id: key,
      model: 'opencode/big-pickle',
      name: 'opencode/big-pickle',
      provider: { id: 'opencode', name: 'OpenCode', models: [] },
    })
    expect(ownRuns(key)).toBeNull()
  })

  it('is left as before where the host does not say what the build offers', () => {
    const key = ownModelKey('opencode', 'opencode/big-pickle')!
    expect(ownModel(key).provider.id).toBe(modelById(key).provider.id)
  })
})
