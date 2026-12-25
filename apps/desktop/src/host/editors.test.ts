import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EDITORS,
  editorArguments,
  findEditor,
  findEditors,
  openInEditor,
  type Places,
  type Start,
} from './editors'

const editor = (id: string) => EDITORS.find((one) => one.id === id)!

let base: string
beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'editors-'))
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

/** Puts a file on the made-up computer. */
const put = (...parts: string[]) => {
  const file = path.join(base, ...parts)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, '')
  return file
}
const places = (platform: NodeJS.Platform, folders: string[] = []): Places => ({
  platform,
  bases: platform === 'linux' ? [] : [path.join(base, 'programs')],
  folders: async () => folders.map((folder) => path.join(base, folder)),
})

describe('finding the editors', () => {
  it('finds the programs installed on Windows, in the order of the table', async () => {
    put('programs', 'Zed', 'Zed.exe')
    put('programs', 'Microsoft VS Code', 'Code.exe')
    put('programs', 'cursor', 'Cursor.exe')
    expect(await findEditors(places('win32'))).toEqual([
      { id: 'cursor', name: 'Cursor' },
      { id: 'vscode', name: 'VS Code' },
      { id: 'zed', name: 'Zed' },
    ])
  })

  it('takes the newest of several versions of one', async () => {
    put('programs', 'JetBrains', 'WebStorm 2025.3', 'bin', 'webstorm64.exe')
    const newest = put('programs', 'JetBrains', 'WebStorm 2026.10', 'bin', 'webstorm64.exe')
    put('programs', 'JetBrains', 'WebStorm 2026.2', 'bin', 'webstorm64.exe')
    expect(await findEditor(editor('webstorm'), places('win32'))).toEqual({
      file: newest,
      lead: [],
    })
  })

  it('finds the program behind a command on the PATH, never the .cmd itself', async () => {
    put('elsewhere', 'cursor', 'resources', 'app', 'bin', 'cursor.cmd')
    const exe = put('elsewhere', 'cursor', 'Cursor.exe')
    const found = await findEditor(
      editor('cursor'),
      places('win32', ['elsewhere/cursor/resources/app/bin']),
    )
    expect(found?.file).toBe(exe)
    put('shim', 'code.cmd')
    expect(await findEditor(editor('vscode'), places('win32', ['shim']))).toBeNull()
  })

  it('uses the command inside a bundle on macOS, else opens the bundle', async () => {
    const own = put('programs', 'Cursor.app', 'Contents', 'Resources', 'app', 'bin', 'cursor')
    put('programs', 'Xcode.app', 'Contents', 'Info.plist')
    expect(await findEditor(editor('cursor'), places('darwin'))).toEqual({ file: own, lead: [] })
    expect((await findEditor(editor('xcode'), places('darwin')))?.lead).toEqual([
      '-a',
      path.join(base, 'programs', 'Xcode.app'),
    ])
  })

  it('finds a command on the PATH on Linux, and says so when there is none', async () => {
    const zed = put('bin', 'zed')
    expect((await findEditor(editor('zed'), places('linux', ['bin'])))?.file).toBe(zed)
    expect(await findEditors(places('linux', ['nothing']))).toEqual([])
  })

  it('asks for the folders of the PATH once for all of them', async () => {
    const folders = vi.fn(async () => [])
    await findEditors({ ...places('linux'), folders })
    expect(folders).toHaveBeenCalledTimes(1)
  })
})

describe('what an editor is started with', () => {
  const found = { file: 'x', lead: [] }
  const place = { root: '/work/shop', file: '/work/shop/a b.ts', line: 12, col: 3 }

  it('names the line the way each editor reads it', () => {
    expect(editorArguments(editor('vscode'), found, place)).toEqual([
      '/work/shop',
      '--goto',
      '/work/shop/a b.ts:12:3',
    ])
    expect(editorArguments(editor('zed'), found, place)).toEqual([
      '/work/shop',
      '/work/shop/a b.ts:12:3',
    ])
    expect(editorArguments(editor('webstorm'), found, place)).toEqual([
      '--line',
      '12',
      '--column',
      '3',
      '/work/shop/a b.ts',
    ])
  })

  it('opens the folder alone without a file, and a file alone without a line', () => {
    expect(editorArguments(editor('vscode'), found, { root: '/work/shop' })).toEqual(['/work/shop'])
    expect(
      editorArguments(editor('vscode'), found, { root: '/work/shop', file: '/work/shop/a.ts' }),
    ).toEqual(['/work/shop', '--goto', '/work/shop/a.ts'])
  })

  it('gives a bundle only what it shall open', () => {
    const bundle = { file: '/usr/bin/open', lead: ['-a', '/Applications/Xcode.app'] }
    expect(editorArguments(editor('xcode'), bundle, place)).toEqual([
      '-a',
      '/Applications/Xcode.app',
      '/work/shop/a b.ts',
    ])
  })
})

describe('opening a place', () => {
  const start = vi.fn<Start>(async () => true)
  beforeEach(() => start.mockReset().mockResolvedValue(true))
  const open = (id: string, place: Parameters<typeof openInEditor>[1]) =>
    openInEditor(id, place, places('win32'), start)

  it('starts the editor with a file of the project at its line', async () => {
    const exe = put('programs', 'Microsoft VS Code', 'Code.exe')
    const file = put('project', 'src', 'a.ts')
    const root = path.join(base, 'project')
    expect(await open('vscode', { root, file, line: 7 })).toBeNull()
    expect(start).toHaveBeenCalledWith(exe, [root, '--goto', `${file}:7:1`])
  })

  it('refuses a file outside the project, one that is gone, and a folder that is', async () => {
    put('programs', 'Microsoft VS Code', 'Code.exe')
    put('project', 'a.ts')
    const outside = put('other', 'b.ts')
    const root = path.join(base, 'project')
    expect(await open('vscode', { root, file: outside })).toBe('gone')
    expect(await open('vscode', { root, file: path.join(root, 'none.ts') })).toBe('gone')
    expect(await open('vscode', { root: path.join(base, 'none') })).toBe('gone')
    expect(await open('vscode', { root: 'project' })).toBe('gone')
    expect(start).not.toHaveBeenCalled()
  })

  it('never starts a program out of the project itself', async () => {
    put('programs', 'Microsoft VS Code', 'Code.exe')
    expect(await open('vscode', { root: base })).toBe('missing')
    expect(start).not.toHaveBeenCalled()
  })

  it('opens a project that is the home folder or a disk, which holds the programs too', async () => {
    const exe = put('programs', 'Microsoft VS Code', 'Code.exe')
    for (const root of [homedir(), path.parse(base).root]) {
      expect(await open('vscode', { root })).toBeNull()
      expect(start).toHaveBeenLastCalledWith(exe, [root])
    }
  })

  it('says what went wrong: no such editor, not installed, not started', async () => {
    const root = path.dirname(put('project', 'a.ts'))
    expect(await open('notepad', { root })).toBe('missing')
    expect(await open('vscode', { root })).toBe('missing')
    put('programs', 'Microsoft VS Code', 'Code.exe')
    start.mockResolvedValue(false)
    expect(await open('vscode', { root })).toBe('failed')
  })
})
