import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createChatFolder,
  isBorrowedChatFolder,
  isChatFolder,
  removeEmptyChatFolder,
  repositoryCandidates,
} from './chat-folder.js'

const roots: string[] = []

function tempRoot(): string {
  const parent = mkdtempSync(path.join(os.tmpdir(), 'tastecode-chat-folders-'))
  roots.push(parent)
  return path.join(parent, 'threads')
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('chat folders', () => {
  const now = new Date(2026, 10, 1, 9, 30)

  it('names a new folder after the local date and two words', () => {
    const root = tempRoot()
    const folder = createChatFolder(root, { now, random: () => 0 })
    expect(folder).toBe(path.join(root, '2026-11-01-amber-badger'))
    expect(existsSync(folder)).toBe(true)
    expect(readdirSync(folder)).toEqual([])
  })

  it('never reuses a folder that exists already', () => {
    const root = tempRoot()
    const taken = path.join(root, '2026-11-01-amber-badger')
    mkdirSync(taken, { recursive: true })
    let call = 0
    // The first name is taken; the retry draws the last words of both lists.
    const folder = createChatFolder(root, { now, random: () => (call++ < 2 ? 0 : 0.999) })
    expect(folder).toBe(path.join(root, '2026-11-01-velvet-wren'))
  })

  it('numbers the name once random words keep colliding', () => {
    const root = tempRoot()
    mkdirSync(path.join(root, '2026-11-01-amber-badger'), { recursive: true })
    mkdirSync(path.join(root, '2026-11-01-amber-badger-2'))
    const folder = createChatFolder(root, { now, random: () => 0 })
    expect(folder).toBe(path.join(root, '2026-11-01-amber-badger-3'))
  })

  it('takes away only an empty chat folder (a start that was refused leaves none behind)', () => {
    const root = tempRoot()
    const empty = createChatFolder(root, { now, random: () => 0 })
    expect(removeEmptyChatFolder(root, empty)).toBe(true)
    expect(existsSync(empty)).toBe(false)
    const used = createChatFolder(root, { now, random: () => 0.5 })
    writeFileSync(path.join(used, 'notes.txt'), 'kept')
    expect(removeEmptyChatFolder(root, used)).toBe(false)
    expect(readdirSync(used)).toEqual(['notes.txt'])
    const elsewhere = path.join(path.dirname(root), 'project')
    mkdirSync(elsewhere)
    expect(removeEmptyChatFolder(root, elsewhere)).toBe(false)
    expect(existsSync(elsewhere)).toBe(true)
  })

  it('recognises only folders directly inside the root', () => {
    const root = path.join(path.sep, 'home', 'me', '.tastecode', 'threads')
    expect(isChatFolder(root, path.join(root, '2026-11-01-amber-badger'))).toBe(true)
    expect(isChatFolder(root, root)).toBe(false)
    expect(isChatFolder(root, path.join(root, 'a', 'b'))).toBe(false)
    expect(isChatFolder(root, path.join(path.sep, 'repo'))).toBe(false)
  })
})

describe('repository candidates', () => {
  it('leaves every folder made for a chat without a project out of repository discovery', () => {
    const root = tempRoot()
    const chats = Array.from({ length: 300 }, (_, index) =>
      path.join(root, `2026-11-01-chat-${index}`),
    )
    const work = path.join(path.dirname(root), 'work', 'repo')
    const nested = path.join(root, '2026-11-01-chat-0', 'inner')
    expect(repositoryCandidates(root, [...chats, work, nested])).toEqual([work, nested])
  })
})

describe("other apps' folders for one chat", () => {
  it('are told by their paths, on every system', () => {
    for (const folder of [
      '/Users/sam/Library/Application Support/Claude/scratch-workspaces/a1/b2/scratch-2026-12-25-461e7d',
      'C:\\Users\\sam\\AppData\\Roaming\\Claude\\scratch-workspaces\\12\\scratch-2026-10-12-f927b5',
      '/Users/sam/Documents/Codex/2026-12-25/fix-the-login',
      'C:\\Users\\sam\\Documents\\Codex\\2026-12-25\\fix-the-login',
    ])
      expect(isBorrowedChatFolder(folder), folder).toBe(true)
  })

  it('and a project that only looks like one stays a project', () => {
    for (const folder of [
      '/Users/sam/code/scratch-2026-12-25-461e7d',
      '/Users/sam/code/scratch-workspaces',
      '/x/scratch-workspaces/a1/b2/scratch-2026-12-25-461e7d/site',
      '/Users/sam/Documents/Codex',
      '/Users/sam/Documents/Codex/2026-12-25',
      '/Users/sam/Documents/Codex/site',
      '/Users/sam/Documents/Codex/2026-12-25/fix-the-login/site',
    ])
      expect(isBorrowedChatFolder(folder), folder).toBe(false)
  })
})
