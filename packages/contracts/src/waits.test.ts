import { describe, expect, it } from 'vitest'
import {
  answeredLine,
  compactedLine,
  joinedWaits,
  notCompactedLine,
  saysNotCompacted,
  waitKind,
} from './waits.js'

const sizes = (from: string, to: string) => compactedLine({ from, to })

describe('the lines of what an agent waits for by itself', () => {
  it('knows them by their words, and nothing else', () => {
    expect(waitKind(compactedLine())).toBe('compaction')
    expect(waitKind(sizes('168k', '21k'))).toBe('compaction')
    expect(waitKind(notCompactedLine())).toBe('compaction')
    expect(waitKind(notCompactedLine('Not enough messages to compact.'))).toBe('compaction')
    expect(waitKind(answeredLine('Claude was overloaded', 3))).toBe('retry')
    expect(waitKind('mock rate limit 429 — retrying in 1h 5m (attempt 1)')).toBe('retry')
    for (const other of [
      undefined,
      '',
      'Compacting the conversation',
      'Compacted the conversation because you asked',
      'Started without 2 MCP servers',
      'Read the log — retrying in place is wrong',
    ])
      expect(waitKind(other)).toBeUndefined()
  })

  it('tells several compactions in a row as one, from the first size to the last', () => {
    const two = joinedWaits(sizes('168k', '90k'), sizes('90k', '21k'))
    expect(two).toBe('Compacted the conversation 2 times: 168k tokens are now 21k')
    expect(joinedWaits(two, sizes('30k', '20k'))).toBe(
      'Compacted the conversation 3 times: 168k tokens are now 20k',
    )
    expect(joinedWaits(compactedLine(), compactedLine())).toBe('Compacted the conversation 2 times')
  })

  it('tells one compaction once that was said twice', () => {
    const said = sizes('168k', '21k')
    expect(joinedWaits(compactedLine(), said)).toBe(said)
    expect(joinedWaits(said, said)).toBe(said)
    // Also when its sizes come last, after others or after a try that failed.
    const second = joinedWaits(notCompactedLine('Too long.'), compactedLine())
    expect(second).toBe('Compacted the conversation on try 2')
    expect(joinedWaits(second, said)).toBe(
      'Compacted the conversation on try 2: 168k tokens are now 21k',
    )
    expect(joinedWaits(joinedWaits(compactedLine(), compactedLine()), said)).toBe(
      'Compacted the conversation 2 times: 168k tokens are now 21k',
    )
  })

  it('never hides one that failed', () => {
    const failed = notCompactedLine('Too long.')
    expect(failed).toBe('The conversation could not be compacted: Too long.')
    expect(joinedWaits(notCompactedLine(), failed)).toBe(
      'The conversation could not be compacted in 2 tries: Too long.',
    )
    const second = joinedWaits(failed, sizes('168k', '21k'))
    expect(second).toBe('Compacted the conversation on try 2: 168k tokens are now 21k')
    expect(joinedWaits(second, sizes('30k', '20k'))).toBe(
      'Compacted the conversation 2 times in 3 tries: 168k tokens are now 20k',
    )
    expect(saysNotCompacted(failed)).toBe(true)
    expect(saysNotCompacted(notCompactedLine())).toBe(true)
    expect(saysNotCompacted(second)).toBe(false)
    expect(saysNotCompacted(undefined)).toBe(false)
    // It worked, and then did not: both are told.
    expect(joinedWaits(sizes('168k', '21k'), failed)).toBeUndefined()
  })

  it('keeps the last of several times the service was asked again', () => {
    const later = answeredLine('Claude could not be reached', 4)
    expect(joinedWaits(answeredLine('Claude was overloaded', 2), later)).toBe(later)
    expect(joinedWaits(compactedLine(), later)).toBeUndefined()
    expect(joinedWaits('Switched to Codex', 'Switched to Claude')).toBeUndefined()
  })
})
