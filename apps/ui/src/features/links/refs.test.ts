import { describe, expect, it } from 'vitest'
import {
  filesInProse,
  insideRoot,
  looksLikePath,
  parseFileRef,
  parseFolderRef,
  webLinkKind,
} from './refs'

describe('parseFileRef', () => {
  it('reads a path and the line and column after it, as agents write them', () => {
    expect(parseFileRef('src/a.ts')).toEqual({ path: 'src/a.ts' })
    expect(parseFileRef('src/a.ts:12')).toEqual({ path: 'src/a.ts', line: 12 })
    expect(parseFileRef('src/a.ts:12:5')).toEqual({ path: 'src/a.ts', line: 12, col: 5 })
    expect(parseFileRef('src/a.ts:12-20')).toEqual({ path: 'src/a.ts', line: 12 })
    expect(parseFileRef('src/a.ts#L12')).toEqual({ path: 'src/a.ts', line: 12 })
    expect(parseFileRef('src/a.ts#L12C5')).toEqual({ path: 'src/a.ts', line: 12, col: 5 })
    expect(parseFileRef('src/a.ts#L12-L20')).toEqual({ path: 'src/a.ts', line: 12 })
    expect(parseFileRef(' Markdown.tsx ')).toEqual({ path: 'Markdown.tsx' })
    expect(parseFileRef('.env.local')).toEqual({ path: '.env.local' })
    expect(parseFileRef('Makefile')).toEqual({ path: 'Makefile' })
    expect(parseFileRef('app/[slug]/page.tsx')).toEqual({ path: 'app/[slug]/page.tsx' })
  })

  it('keeps a Windows drive and an absolute path whole', () => {
    expect(parseFileRef('C:\\repo\\src\\main.rs:12:5')).toEqual({
      path: 'C:\\repo\\src\\main.rs',
      line: 12,
      col: 5,
    })
    expect(parseFileRef('/home/me/site/index.html')).toEqual({ path: '/home/me/site/index.html' })
  })

  it('reads a Markdown link target: %-encoded, a file:// address', () => {
    expect(parseFileRef('src/my%20file.ts#L3', true)).toEqual({ path: 'src/my file.ts', line: 3 })
    expect(parseFileRef('file:///C:/repo/a.ts', true)).toEqual({ path: 'C:/repo/a.ts' })
    expect(parseFileRef('file:///home/me/a.ts:4', true)).toEqual({ path: '/home/me/a.ts', line: 4 })
  })

  it('is not a file: code, words, addresses, folders, home paths', () => {
    for (const words of [
      'foo()',
      'npm run build',
      'const a = 1',
      'x',
      '1.2.3',
      'https://example.com/a.ts',
      'mailto:a@b.c',
      'src/',
      '~/notes.md',
      '$HOME/a.ts',
      'a.ts; rm -rf',
      '<div>',
      '*.ts',
      '',
    ])
      expect(parseFileRef(words), words).toBeNull()
  })
})

describe('parseFolderRef', () => {
  it('reads a folder with a slash at its end or with more than one part', () => {
    expect(parseFolderRef('docs/')).toEqual({ path: 'docs/' })
    expect(parseFolderRef('src/parts')).toEqual({ path: 'src/parts' })
    expect(parseFolderRef('./src/')).toEqual({ path: './src/' })
    expect(parseFolderRef('my%20docs/', true)).toBeNull()
    expect(parseFolderRef('src/my-parts/', true)).toEqual({ path: 'src/my-parts/' })
  })
  it('is not a folder: one bare word, numbers, addresses, home and network paths', () => {
    for (const words of [
      'docs',
      '1/2',
      '/',
      'https://a.io/b/',
      '~/docs/',
      '//host/share/',
      'a b/',
      '../up/',
      '',
    ])
      expect(parseFolderRef(words), words).toBeNull()
  })
})

describe('looksLikePath', () => {
  it('lets a path with a folder through for the check to decide', () => {
    expect(looksLikePath('bin/run')).toBe(true)
    expect(looksLikePath('node_modules/@types/node/index.d.ts')).toBe(true)
  })
  it('takes spaces only in an absolute path', () => {
    expect(looksLikePath('E:\\My Projects\\site\\a.ts')).toBe(true)
    expect(looksLikePath('my file.ts')).toBe(false)
  })
})

describe('filesInProse', () => {
  it('finds paths with a folder or a line in running text, and their places', () => {
    const text = 'See src/chat/Markdown.tsx:142, then Files.tsx:10 and apps/ui/a.css.'
    expect(filesInProse(text).map((one) => [one.at, one.words, one.ref])).toEqual([
      [4, 'src/chat/Markdown.tsx:142', { path: 'src/chat/Markdown.tsx', line: 142 }],
      [36, 'Files.tsx:10', { path: 'Files.tsx', line: 10 }],
      [53, 'apps/ui/a.css', { path: 'apps/ui/a.css' }],
    ])
  })

  it('finds folders: a slash at the end or more than one part, a link only if the folder has it', () => {
    const text = 'Look in docs/, then src/parts and ./tools/. Not src/a.ts twice.'
    expect(filesInProse(text).map((one) => [one.at, one.words, one.ref])).toEqual([
      [8, 'docs/', { path: 'docs/' }],
      [20, 'src/parts', { path: 'src/parts' }],
      [34, './tools/', { path: './tools/' }],
      [48, 'src/a.ts', { path: 'src/a.ts' }],
    ])
    expect(filesInProse('A sentence ends at src/parts.').map((one) => one.words)).toEqual([
      'src/parts',
    ])
  })

  it('leaves words and numbers alone', () => {
    // and/or is asked for as a folder, and stays words where the chat's folder has none.
    expect(filesInProse('version 1.2/3, and/or more, e.g. this.').map((one) => one.words)).toEqual([
      'and/or',
    ])
    expect(filesInProse('12/19/2026 and 3/4 and a/1 and https://x.io/a/')).toEqual([])
    expect(filesInProse('no slash at all')).toEqual([])
    expect(filesInProse('Upper.CASE and v1.2.3 and a.zzz')).toEqual([])
  })

  it('takes a bare name of a common file type: a link only if the folder has it (resolve.ts)', () => {
    expect(
      filesInProse('I wrote run.cmd, page.html and notes.docx.').map((one) => one.words),
    ).toEqual(['run.cmd', 'page.html', 'notes.docx'])
    expect(filesInProse('Markdown.tsx has it.').map((one) => one.words)).toEqual(['Markdown.tsx'])
  })

  it('does not stop inside a longer word', () => {
    expect(filesInProse('src/a.tsx')[0]?.words).toBe('src/a.tsx')
    expect(filesInProse('see x-src/a.ts')[0]?.words).toBe('x-src/a.ts')
    expect(filesInProse('see a.ts:3x')).toEqual([])
  })
})

describe('insideRoot', () => {
  it('gives the place in the folder, with forward slashes', () => {
    expect(insideRoot('src/a.ts', '/work/site', false)).toBe('src/a.ts')
    expect(insideRoot('./src/./a.ts', '/work/site', false)).toBe('src/a.ts')
    expect(insideRoot('src/x/../a.ts', '/work/site', false)).toBe('src/a.ts')
    expect(insideRoot('/work/site/src/a.ts', '/work/site', false)).toBe('src/a.ts')
    expect(insideRoot('E:\\work\\site\\src\\a.ts', 'E:\\work\\site', true)).toBe('src/a.ts')
    expect(insideRoot('e:/WORK/site/src/a.ts', 'E:\\work\\site', true)).toBe('src/a.ts')
    expect(insideRoot('src\\a.ts', 'E:\\work\\site', true)).toBe('src/a.ts')
  })

  it('refuses everything outside the folder', () => {
    const outside: [string, string, boolean][] = [
      ['../secret.txt', '/work/site', false],
      ['src/../../secret.txt', '/work/site', false],
      ['/work/sibling/a.ts', '/work/site', false],
      ['/work/site-other/a.ts', '/work/site', false],
      ['/etc/passwd', '/work/site', false],
      ['/WORK/site/a.ts', '/work/site', false],
      ['C:\\work\\site\\a.ts', 'E:\\work\\site', true],
      ['E:\\work\\sibling\\a.ts', 'E:\\work\\site', true],
      ['\\\\server\\share\\a.ts', 'E:\\work\\site', true],
      ['//server/share/a.ts', '/work/site', false],
      ['~/a.ts', '/work/site', false],
      ['.', '/work/site', false],
      ['src/a.ts', '', false],
    ]
    for (const [path, root, caseless] of outside)
      expect(insideRoot(path, root, caseless), path).toBeNull()
  })
})

describe('webLinkKind', () => {
  it("opens https and this machine's http in the app, other http and mailto outside", () => {
    expect(webLinkKind('https://example.com')).toBe('page')
    expect(webLinkKind('http://localhost:5173/')).toBe('page')
    expect(webLinkKind('http://127.0.0.1:4311')).toBe('page')
    expect(webLinkKind('http://[::1]:3000')).toBe('page')
    expect(webLinkKind('http://tenant.localhost:3000')).toBe('page')
    expect(webLinkKind('http://localhost.example.com')).toBe('outside')
    expect(webLinkKind('http://example.com')).toBe('outside')
    expect(webLinkKind('http://192.168.1.4')).toBe('outside')
    expect(webLinkKind('mailto:someone@example.com')).toBe('outside')
  })

  it('refuses every other scheme', () => {
    for (const url of [
      'javascript:alert(1)',
      'file:///C:/a.ts',
      'data:text/html,x',
      'ftp://x',
      'src/a.ts',
    ])
      expect(webLinkKind(url), url).toBeNull()
  })
})
