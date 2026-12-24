import type { ChatCommand } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { matching } from './SlashMenu'

type CommandWithAliases = ChatCommand & { aliases?: readonly string[] }

describe('SlashMenu matching (S029 & S030)', () => {
  it('ranks an exact name match ahead of longer prefix matches (S030)', () => {
    const commands: CommandWithAliases[] = [
      { name: 'review-pr', description: 'Custom PR review', own: true },
      { name: 'review', description: 'Built-in review' },
      { name: 'review-diff', description: 'Another custom review', own: true },
    ]
    expect(matching(commands, 'review').map((one) => one.name)).toEqual([
      'review',
      'review-pr',
      'review-diff',
    ])
    expect(matching(commands, 'REVIEW').map((one) => one.name)).toEqual([
      'review',
      'review-pr',
      'review-diff',
    ])
  })

  it('ranks exact provider aliases ahead of longer prefix matches (S030)', () => {
    const commands: CommandWithAliases[] = [
      { name: 'review-pr', description: 'Custom PR review', own: true },
      { name: 'code-review', aliases: ['review'], description: 'Claude Code review' },
    ]
    expect(matching(commands, 'review').map((one) => one.name)).toEqual([
      'code-review',
      'review-pr',
    ])
    expect(matching(commands, 'REVIEW').map((one) => one.name)).toEqual([
      'code-review',
      'review-pr',
    ])
  })

  it('ranks an exact name ahead of an exact alias', () => {
    const commands: CommandWithAliases[] = [
      { name: 'code-review', aliases: ['review'], description: 'Alias match' },
      { name: 'review-pr', description: 'Prefix match', own: true },
      { name: 'review', description: 'Exact name match' },
    ]
    expect(matching(commands, 'review').map((one) => one.name)).toEqual([
      'review',
      'code-review',
      'review-pr',
    ])
  })

  it('matches only name prefixes in mid-message mode, never descriptions or substrings (S029)', () => {
    const mid: CommandWithAliases[] = [
      { name: 'rename', description: 'Rename this chat', hint: '<name>', own: true },
      { name: 'model', description: 'Switch the model', hint: '<model>', own: true },
      { name: 'effort', description: 'Set how hard it thinks', hint: '<level>', own: true },
      {
        name: 'status',
        description: 'Show the account this chat runs on, its limits and the setup',
        own: true,
      },
    ]

    // Words appearing only in command descriptions must never match mid-message.
    for (const word of ['account', 'chat', 'setup', 'set', 'run', 'think', 'limits', 'this']) {
      expect(matching(mid, word, { mid: true })).toEqual([])
    }
    // Mid-word substrings of a command name must not match mid-message either.
    expect(matching(mid, 'name', { mid: true })).toEqual([])
    expect(matching(mid, 'fort', { mid: true })).toEqual([])

    // Genuine name prefixes and exact names still match mid-message.
    expect(matching(mid, 'ren', { mid: true }).map((one) => one.name)).toEqual(['rename'])
    expect(matching(mid, 'sta', { mid: true }).map((one) => one.name)).toEqual(['status'])
    expect(matching(mid, 'status', { mid: true }).map((one) => one.name)).toEqual(['status'])
    expect(matching(mid, 'eff', { mid: true }).map((one) => one.name)).toEqual(['effort'])
    expect(matching(mid, 'mod', { mid: true }).map((one) => one.name)).toEqual(['model'])
  })

  it('still allows description matching at the start of the box', () => {
    const commands: CommandWithAliases[] = [
      {
        name: 'status',
        description: 'Show the account this chat runs on, its limits and the setup',
        own: true,
      },
    ]
    expect(matching(commands, 'limits').map((one) => one.name)).toEqual(['status'])
  })
})
