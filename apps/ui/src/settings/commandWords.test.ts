import { describe, expect, it } from 'vitest'
import { checkRecipe, wordsOf } from './commandWords'

describe('the command of a check', () => {
  it('is parted at its spaces, and quotes keep together what has some', () => {
    expect(wordsOf('  pnpm  test --filter "a b" ')).toEqual({
      words: ['pnpm', 'test', '--filter', 'a b'],
      open: false,
    })
    expect(wordsOf(`--name='it "is"' ""`).words).toEqual(['--name=it "is"', ''])
    // A folder on Windows is a word as any other.
    expect(wordsOf('C:\\tools\\run.exe "C:\\My files"').words).toEqual([
      'C:\\tools\\run.exe',
      'C:\\My files',
    ])
  })

  it('is never read as a shell would', () => {
    expect(checkRecipe('pnpm test && rm -rf $HOME | cat')).toEqual({
      kind: 'check',
      executable: 'pnpm',
      args: ['test', '&&', 'rm', '-rf', '$HOME', '|', 'cat'],
    })
  })

  it('waits for its program, for a quote to end, and for what the server takes', () => {
    expect(checkRecipe('   ')).toBeNull()
    expect(checkRecipe('""')).toBeNull()
    expect(checkRecipe('pnpm "test')).toBeNull()
    expect(checkRecipe(`pnpm ${'a '.repeat(64)}`)?.args).toHaveLength(64)
    expect(checkRecipe(`pnpm ${'a '.repeat(65)}`)).toBeNull()
    expect(checkRecipe(`pnpm ${'a'.repeat(2049)}`)).toBeNull()
  })
})
