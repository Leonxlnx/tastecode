import { describe as group, expect, it } from 'vitest'
import { describe } from './items'
import { ChatMirror } from './mirror'
import { folderWords, globWords, grepWords } from './search-words'

const CWD = 'E:\\work\\app'

group('search words', () => {
  // The owner's card of 19 Dec: real Claude Code searched his skills folder, and the card
  // read only "**/lexnlin-voice/**".
  it('says what a file search looks for and that its folder lies outside the chat', () => {
    expect(
      describe(
        'Glob',
        { pattern: '**/lexnlin-voice/**', path: 'C:\\Users\\User\\.claude\\skills' },
        CWD,
      ),
    ).toEqual({
      tool: 'search',
      title: 'Search',
      detail:
        'folders named "lexnlin-voice" outside the chat\'s folder, in C:\\Users\\User\\.claude\\skills',
    })
  })

  it.each([
    ['**/SKILL.md', '', 'files named "SKILL.md" in the chat\'s folder'],
    ['*.ts', 'E:\\work\\app\\src', '.ts files in src'],
    ['**/*.{ts,tsx}', 'e:/work/app', ".ts and .tsx files in the chat's folder"],
    ['src/**/*.css', '', '.css files in src'],
    ['src/**/*.css', 'C:\\other', ".css files outside the chat's folder, in C:\\other\\src"],
    ['**/node_modules/**/*', '', 'folders named "node_modules" in the chat\'s folder'],
    ['**/a*/b?.md', '', 'files matching "**/a*/b?.md" in the chat\'s folder'],
  ])('reads the file search %s in %s', (pattern, path, words) => {
    expect(globWords(pattern, path, CWD)).toBe(words)
  })

  it('says what a text search looks for, in which files and where', () => {
    expect(describe('Grep', { pattern: 'useState', glob: '*.tsx', path: 'src' }, CWD)).toEqual({
      tool: 'search',
      title: 'Search',
      detail: '"useState" in .tsx files in src',
    })
    expect(grepWords('TODO', '/home/me', CWD, { type: 'rust' })).toBe(
      '"TODO" in rust files outside the chat\'s folder, in /home/me',
    )
  })

  it('names the folder without judging it when the chat has none', () => {
    expect(folderWords('C:\\x', '')).toBe('in C:\\x')
    expect(folderWords('', '')).toBe('')
    expect(grepWords('TODO', '', '')).toBe('"TODO"')
  })

  it('reads a relative path from the chat and a parent path as outside it', () => {
    expect(folderWords('./lib', CWD)).toBe('in lib')
    expect(folderWords('..\\other', CWD)).toBe("outside the chat's folder, in ..\\other")
    // A sibling whose name starts like the chat's folder is not inside it.
    expect(folderWords('E:\\work\\app-two', CWD)).toBe(
      "outside the chat's folder, in E:\\work\\app-two",
    )
  })
})

group('a chat with no project', () => {
  // The day tester's cards of 19 Dec: a chat with no project named its own src by the full
  // path, because the chat's rows had no folder to read paths from.
  it('reads paths from the folder the server made for it', () => {
    const chat = new ChatMirror({
      cwd: '',
      setup: { agent: 'claude-code', model: '', effort: '', mode: 'ask' },
    })
    chat.useFolder('E:\\data\\threads\\golden-valley')
    chat.apply(
      {
        type: 'item.completed',
        item: {
          id: 'g1',
          turnId: 't1',
          type: 'tool_call',
          status: 'completed',
          text: 'Grep\n{"pattern":"useState","glob":"*.tsx","path":"E:\\\\data\\\\threads\\\\golden-valley\\\\src"}',
          createdAt: 1,
        },
      },
      1,
    )
    expect(chat.history().items[0]).toMatchObject({ detail: '"useState" in .tsx files in src' })
  })
})
