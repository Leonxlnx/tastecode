import { describe, expect, it } from 'vitest'
import { PRODUCT_NAME, type DomainEvent } from '@harness/contracts'
import { PLAN_ONLY_INSTRUCTION } from './plan-mode.js'
import { importedEvents } from './provider-history.js'

function savedTurn(
  turnId: string,
  userText: string,
  assistantText: string,
  createdAt: number,
  attachments?: string[],
): DomainEvent[] {
  return [
    { type: 'turn.started', turn: { id: turnId, threadId: 't1', status: 'running', createdAt } },
    {
      type: 'item.completed',
      item: {
        id: `${turnId}-u`,
        turnId,
        type: 'message',
        role: 'user',
        status: 'completed',
        text: userText,
        ...(attachments?.length ? { attachments } : {}),
        createdAt,
      },
    },
    {
      type: 'item.completed',
      item: {
        id: `${turnId}-a`,
        turnId,
        type: 'message',
        role: 'assistant',
        status: 'completed',
        text: assistantText,
        createdAt: createdAt + 100,
      },
    },
    { type: 'turn.completed', turnId, status: 'completed' },
  ]
}

describe('S082: provider-history deduplicates wrapped turns and normalized slash commands', () => {
  it('recognizes Grok ACP plan-mode turns wrapped in PLAN_ONLY_INSTRUCTION without duplicating them', () => {
    const local: DomainEvent[] = savedTurn(
      'local-1',
      'Plan the refactor',
      'Here is the plan.',
      10_000,
    )
    const native: DomainEvent[] = [
      {
        type: 'thread.started',
        thread: { id: 't1', provider: 'grok', workspacePath: '/tmp/app', createdAt: 10_000 },
      },
      ...savedTurn(
        'native-1',
        `${PLAN_ONLY_INSTRUCTION}Plan the refactor`,
        'Here is the plan.',
        10_500,
      ),
    ]

    const imported = importedEvents(native, 't1', local)
    const userMessages = imported.filter(
      ({ event }) => event.type === 'item.completed' && event.item.role === 'user',
    )
    expect(userMessages).toHaveLength(0)
  })

  it('strips PLAN_ONLY_INSTRUCTION in both current and earlier product names when importing an external chat', () => {
    const earlierInstruction = `TasteCode${PLAN_ONLY_INSTRUCTION.slice(PRODUCT_NAME.length)}`
    const native: DomainEvent[] = [
      {
        type: 'thread.started',
        thread: { id: 't1', provider: 'grok', workspacePath: '/tmp/app', createdAt: 10_000 },
      },
      ...savedTurn('native-1', `${PLAN_ONLY_INSTRUCTION}Plan A`, 'Plan A answer', 10_000),
      ...savedTurn('native-2', `${earlierInstruction}Plan B`, 'Plan B answer', 20_000),
    ]

    const imported = importedEvents(native, 'external:grok:s1', [])
    const userTexts = imported.flatMap(({ event }) =>
      event.type === 'item.completed' && event.item.role === 'user' ? [event.item.text] : [],
    )
    expect(userTexts).toEqual(['Plan A', 'Plan B'])
  })

  it('strips marked <system-instructions> blocks on echo match and import without touching user prose', () => {
    const local: DomainEvent[] = savedTurn('local-1', 'Fix the header', 'Fixed.', 10_000)
    const native: DomainEvent[] = [
      {
        type: 'thread.started',
        thread: { id: 't1', provider: 'opencode', workspacePath: '/tmp/app', createdAt: 10_000 },
      },
      ...savedTurn(
        'native-1',
        '<system-instructions>\nReply concisely.\n</system-instructions>\n\nFix the header',
        'Fixed.',
        10_400,
      ),
      ...savedTurn(
        'native-2',
        '<system-instructions> is a tag I want explained',
        'It wraps instructions.',
        20_000,
      ),
    ]

    const imported = importedEvents(native, 't1', local)
    const userTexts = imported.flatMap(({ event }) =>
      event.type === 'item.completed' && event.item.role === 'user' ? [event.item.text] : [],
    )
    // First turn was echoed and skipped; second turn is genuine user prose and stays intact.
    expect(userTexts).toEqual(['<system-instructions> is a tag I want explained'])

    const externalImported = importedEvents(native, 'external:opencode:s1', [])
    const externalTexts = externalImported.flatMap(({ event }) =>
      event.type === 'item.completed' && event.item.role === 'user' ? [event.item.text] : [],
    )
    expect(externalTexts).toEqual([
      'Fix the header',
      '<system-instructions> is a tag I want explained',
    ])
  })

  it('matches slash commands with normalized whitespace separators and canonical aliases', () => {
    const local: DomainEvent[] = [
      ...savedTurn('local-1', '/review  the login page', 'Looks good.', 10_000),
      ...savedTurn('local-2', '/review\nthe checkout flow', 'Found 1 bug.', 20_000),
      ...savedTurn('local-3', '/cost', 'Total cost: $0.12', 30_000),
      ...savedTurn('local-4', '/stats', 'Session stats', 40_000),
    ]
    const native: DomainEvent[] = [
      {
        type: 'thread.started',
        thread: { id: 't1', provider: 'claude-code', workspacePath: '/tmp/app', createdAt: 10_000 },
      },
      ...savedTurn('native-1', '/review the login page', 'Looks good.', 10_200),
      ...savedTurn('native-2', '/review the checkout flow', 'Found 1 bug.', 20_200),
      ...savedTurn('native-3', '/usage', 'Total cost: $0.12', 30_200),
      ...savedTurn('native-4', '/usage', 'Session stats', 40_200),
    ]

    const imported = importedEvents(native, 't1', local)
    const userMessages = imported.filter(
      ({ event }) => event.type === 'item.completed' && event.item.role === 'user',
    )
    expect(userMessages).toHaveLength(0)
  })

  it('does not falsely match different commands or filesystem paths', () => {
    const local: DomainEvent[] = [
      ...savedTurn('local-1', '/review auth', 'Done.', 10_000),
      ...savedTurn('local-2', '/Users/alice/foo  bar', 'Path A.', 20_000),
    ]
    const native: DomainEvent[] = [
      {
        type: 'thread.started',
        thread: { id: 't1', provider: 'claude-code', workspacePath: '/tmp/app', createdAt: 10_000 },
      },
      ...savedTurn('native-1', '/review billing', 'Other review.', 10_200),
      ...savedTurn('native-2', '/Users/alice/foo bar', 'Path B.', 20_200),
    ]

    const imported = importedEvents(native, 't1', local)
    const userTexts = imported.flatMap(({ event }) =>
      event.type === 'item.completed' && event.item.role === 'user' ? [event.item.text] : [],
    )
    expect(userTexts).toEqual(['/review billing', '/Users/alice/foo bar'])
  })
})
