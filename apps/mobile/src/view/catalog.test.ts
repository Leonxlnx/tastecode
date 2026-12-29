import { describe, expect, it, vi } from 'vitest'
import type { Model } from '@harness/contracts'

vi.mock('../../modules/tastecode-link', () => ({ TasteLink: {} }))

const { desktopChoiceKey } = await import('../state/catalog')
const { catalogView } = await import('./catalog')

const model = (id: string, patch: Partial<Model> = {}): Model => ({
  id,
  displayName: id,
  isDefault: false,
  reasoningEfforts: [],
  serviceTiers: [],
  ...patch,
})

const claude = {
  provider: 'claude-code' as const,
  key: 'claude-code',
  name: 'Claude Code',
  capabilities: undefined,
  status: 'ready' as const,
  models: [
    model('opus', { isDefault: true }),
    model('sonnet'),
    model('claude-sonnet-5'),
    model('claude/x y'),
  ],
}

describe('model menus', () => {
  it('names models the way the desktop picker keys them', () => {
    expect(desktopChoiceKey({ provider: 'codex' }, 'gpt-5.5')).toBe('codex:gpt-5.5')
    expect(desktopChoiceKey({ provider: 'acp', agent: 'kimi' }, '')).toBe('acp:kimi:automatic')
    expect(desktopChoiceKey({ provider: 'api', connectionId: 'or' }, 'a/b')).toBe('api:or:a%2Fb')
    expect(desktopChoiceKey({ provider: 'codex', accountId: 'work' }, 'm')).toBe('codex:m')
  })

  it('does not bring retired models back when another model is hidden', () => {
    const source = { ...claude, models: [model('old', { deprecated: true }), model('active')] }
    const view = catalogView({ status: 'ready', sources: [source] }, new Set(['other']))
    expect(view.sources[0]?.models.map((m) => m.id)).toEqual(['active'])
  })

  it('offers what the desktop offers, in one list, once it says what it hides', () => {
    const hidden = new Set(['claude-code:claude-sonnet-5', 'claude-code:claude%2Fx%20y'])
    expect(
      catalogView({ status: 'ready', sources: [claude] }, hidden).sources[0]?.models.map(
        (entry) => [entry.id, entry.more],
      ),
    ).toEqual([
      ['opus', false],
      ['sonnet', false],
    ])
  })

  it('puts the newest of each family first and the ones they replaced under Older Models', () => {
    const family = (id: string, name: string, patch: Partial<Model> = {}) =>
      model(id, { family: name, ...patch })
    const models = [
      family('opus', 'opus', { isDefault: true }),
      family('sonnet', 'sonnet'),
      model('own'),
      family('opus-old', 'opus'),
      family('sonnet-old', 'sonnet'),
    ]
    const more = (entries: Model[], hidden?: ReadonlySet<string>) =>
      catalogView(
        { status: 'ready', sources: [{ ...claude, models: entries }] },
        hidden,
      ).sources[0]?.models.map((entry) => [entry.id, entry.more])
    const expected = [
      ['opus', false],
      ['sonnet', false],
      ['own', false],
      ['opus-old', true],
      ['sonnet-old', true],
    ]
    expect(more(models)).toEqual(expected)
    // The same once the desktop says what its picker hides.
    expect(more(models, new Set(['claude-code:other']))).toEqual(expected)
    // A source with a short list of its own keeps to it.
    expect(more([model('a', { recommended: true }), model('b')])).toEqual([
      ['a', false],
      ['b', true],
    ])
  })
})

it('keeps hidden aliases out of both menus and shows the limit before a tap', () => {
  const source = {
    ...claude,
    limit: 'At limit',
    models: [model('Opus-20260812[1m]'), model('new')],
  }
  const choice = catalogView({ status: 'ready', sources: [source] }, new Set(['claude-code:opus']))
    .sources[0]
  expect(choice?.name).toContain('At limit')
  expect(choice?.models.map((m) => m.id)).toEqual(['new'])
})
