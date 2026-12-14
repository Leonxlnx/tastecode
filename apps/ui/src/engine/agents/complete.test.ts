import { describe, expect, it } from 'vitest'
import type { Source } from '../core/types'
import { rosterComplete, type CompleteInput } from './complete'
import type { AuthRead } from './state'

const source = (id: string, over: Partial<Source> = {}): Source => ({
  id,
  // Not read here.
  ref: { provider: 'codex' },
  name: id,
  installed: true,
  auth: 'unknown',
  capabilities: undefined,
  models: [],
  modelsState: 'ready',
  ...over,
})

const input = (
  sources: Source[],
  auth: Record<string, AuthRead> = {},
  over: Partial<CompleteInput> = {},
): CompleteInput => ({
  known: true,
  sources,
  checkable: (one) => one.installed === true && !one.id.startsWith('api:'),
  accountIds: () => ['default'],
  auth: new Map(Object.entries(auth)),
  ...over,
})

describe('the first full roster', () => {
  it('is not in before the server has listed the sources', () => {
    expect(rosterComplete(input([], {}, { known: false }))).toBe(false)
  })

  it('waits for every installed source’s sign-in to be asked', () => {
    const sources = [source('codex'), source('claude-code'), source('cursor', { installed: false })]
    expect(rosterComplete(input(sources, { 'codex@default': { signedIn: true } }))).toBe(false)
    expect(
      rosterComplete(
        input(sources, {
          'codex@default': { signedIn: true },
          'claude-code@default': { signedIn: false },
        }),
      ),
    ).toBe(true)
  })

  it('waits for a source still being looked for', () => {
    expect(rosterComplete(input([source('acp:gemini', { installed: null })]))).toBe(false)
  })

  it('waits for the models of a source that may run, not of one that is signed out', () => {
    const loading = (id: string) => source(id, { modelsState: 'loading' })
    expect(rosterComplete(input([loading('codex')], { 'codex@default': { signedIn: true } }))).toBe(
      false,
    )
    expect(
      rosterComplete(input([loading('opencode')], { 'opencode@default': { signedIn: false } })),
    ).toBe(true)
    // A list that failed is an answer too.
    expect(
      rosterComplete(
        input([source('codex', { modelsState: 'failed' })], {
          'codex@default': { signedIn: true },
        }),
      ),
    ).toBe(true)
  })

  it('counts a sign-in its tool couldn’t tell as asked, and waits for that source’s models', () => {
    const sources = [source('acp:gemini', { modelsState: 'loading' })]
    const auth = { 'acp:gemini@default': { problem: 'no answer' } }
    expect(rosterComplete(input(sources, auth))).toBe(false)
    expect(rosterComplete(input([source('acp:gemini')], auth))).toBe(true)
  })

  it('asks nothing of an API connection: its key decides, and its models are waited for', () => {
    expect(
      rosterComplete(input([source('api:c1', { auth: 'authenticated', modelsState: 'loading' })])),
    ).toBe(false)
    expect(rosterComplete(input([source('api:c1', { auth: 'authenticated' })]))).toBe(true)
    expect(
      rosterComplete(
        input([source('api:c2', { auth: 'unauthenticated', modelsState: 'loading' })]),
      ),
    ).toBe(true)
  })
})
