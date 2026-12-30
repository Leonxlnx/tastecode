import { describe, expect, it } from 'vitest'
import { askedFor, grantOf, optionFor, type PermissionOption } from './approvals.js'

/** The exact option set gemini-cli offers for a shell command. */
const GEMINI: PermissionOption[] = [
  { optionId: 'proceed_always', name: 'Always Allow node', kind: 'allow_always' },
  { optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' },
  { optionId: 'cancel', name: 'Reject', kind: 'reject_once' },
]

describe('optionFor', () => {
  it('sends the matching option for each decision', () => {
    expect(optionFor(GEMINI, 'approve')).toBe('proceed_once')
    expect(optionFor(GEMINI, 'approve-session')).toBe('proceed_always')
    expect(optionFor(GEMINI, 'deny')).toBe('cancel')
    expect(optionFor(GEMINI, 'abort')).toBe('cancel')
  })

  it('never turns a refusal into an approval when the exact option is absent', () => {
    const noRejectOnce: PermissionOption[] = [
      { optionId: 'yes', kind: 'allow_once' },
      { optionId: 'never', kind: 'reject_always' },
    ]
    expect(optionFor(noRejectOnce, 'deny')).toBeUndefined()
  })

  it('never turns an approval into a refusal when the exact option is absent', () => {
    const noAllowAlways: PermissionOption[] = [
      { optionId: 'yes', kind: 'allow_once' },
      { optionId: 'no', kind: 'reject_once' },
    ]
    expect(optionFor(noAllowAlways, 'approve-session')).toBe('yes')
  })

  it('returns nothing when the agent offers no option in that direction', () => {
    const allowOnly: PermissionOption[] = [{ optionId: 'yes', kind: 'allow_once' }]
    // The caller cancels rather than picking the only option on offer, which
    // would be an approval the user did not give.
    expect(optionFor(allowOnly, 'deny')).toBeUndefined()
  })

  it('ignores options with no id rather than sending undefined', () => {
    const broken: PermissionOption[] = [{ name: 'Allow', kind: 'allow_once' }]
    expect(optionFor(broken, 'approve')).toBeUndefined()
  })

  it('returns nothing for an empty option list', () => {
    expect(optionFor([], 'approve')).toBeUndefined()
  })

  it('never expands Allow once into a lasting grant', () => {
    expect(optionFor([{ optionId: 'always', kind: 'allow_always' }], 'approve')).toBeUndefined()
  })
})

describe('grantOf', () => {
  const run = (command: string) => grantOf({ kind: 'execute', title: 'npm', rawInput: { command } })

  it('is the same only for the very same thing', () => {
    expect(run('npm test')).toBe(run('npm test'))
    expect(run('npm test')).not.toBe(run('npm publish'))
    const change = (path: string, newText: string) =>
      grantOf({ kind: 'edit', content: [{ type: 'diff', path, newText }] })
    expect(change('a.ts', 'one')).toBe(change('a.ts', 'two'))
    expect(change('a.ts', 'one')).not.toBe(change('b.ts', 'one'))
  })

  it('has none for a call that does not say what it does', () => {
    expect(grantOf({ kind: 'execute' })).toBeUndefined()
    expect(grantOf({ kind: 'execute', title: 'npm run bui...h --all' })).toBeUndefined()
    expect(grantOf({ kind: 'edit', title: 'write' })).toBeUndefined()
  })
})

describe('askedFor', () => {
  it('says what the agent said it wants to do', () => {
    expect(askedFor({ kind: 'fetch', title: 'Fetch: https://example.com' })).toBe(
      'Fetch: https://example.com',
    )
    expect(askedFor({ kind: 'delete', title: 'Delete a.ts', locations: [{ path: 'a.ts' }] })).toBe(
      'Delete a.ts',
    )
  })

  it('names the files of an edit whose title is only the tool', () => {
    expect(
      askedFor({
        kind: 'edit',
        title: 'write',
        rawInput: { file_path: '/repo/a.ts' },
        content: [{ type: 'diff', path: '/repo/b.ts', oldText: '', newText: 'x' }],
      }),
    ).toBe('/repo/b.ts, /repo/a.ts')
    expect(askedFor({ kind: 'edit', title: 'Edit' })).toBe('Edit')
  })

  it('is never empty when the call has no title', () => {
    expect(askedFor({ kind: 'execute', rawInput: { command: 'npm test' } })).toBe('npm test')
    expect(askedFor({ kind: 'read', locations: [{ path: 'notes.md' }] })).toBe('notes.md')
    expect(askedFor({ kind: 'other', rawInput: { issue: 7 } })).toBe('other {"issue":7}')
    expect(askedFor({})).toBe('tool')
  })
})
