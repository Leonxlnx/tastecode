import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { MEMORIES_MAX, MemoriesSchema, type Memories } from '@harness/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { MemoryBook } from './memories.js'
import { ProjectFolders } from './provider-history.js'
import { Store } from './store.js'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

const SITE = path.resolve('/work/site')
const SHOP = path.resolve('/work/shop')

function book(store = new Store(':memory:'), gone: string[] = []) {
  const told: Memories[] = []
  const memories = new MemoryBook({
    store,
    project: (folder) => new ProjectFolders(store).project(folder) ?? folder,
    folderGone: (folder) => gone.includes(folder),
    changed: (list) => void told.push(list),
  })
  return { store, memories, told, gone }
}

function databaseFile(): string {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'harness-memories-'))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }))
  return path.join(folder, 'state.db')
}

const texts = (list: ReadonlyArray<{ text: string }>) => list.map(({ text }) => text)

describe('what the person wants every agent to hold to', () => {
  it('keeps one, changes it and removes it, and tells the whole list each time', () => {
    const { memories, told } = book()
    const made = memories.save({ text: 'No em dashes.' })
    memories.save({ text: 'Tabs here.', projectPath: SITE })
    const changed = memories.save({ id: made.id, text: 'No em dashes at all.', projectPath: SHOP })
    expect(changed).toMatchObject({ id: made.id, projectPath: SHOP, createdAt: made.createdAt })
    expect(memories.save({ id: made.id, text: 'No em dashes.' }).projectPath).toBeUndefined()
    memories.remove(made.id)
    memories.remove(made.id)
    expect(told.map((list) => texts(list.memories))).toEqual([
      ['No em dashes.'],
      ['No em dashes.', 'Tabs here.'],
      ['No em dashes at all.', 'Tabs here.'],
      ['No em dashes.', 'Tabs here.'],
      ['Tabs here.'],
    ])
    for (const list of told) expect(MemoriesSchema.parse(list)).toEqual(list)
    expect(() => memories.save({ id: made.id, text: 'Back' })).toThrow(/not remembered any more/)
  })

  it('tells a project what holds for every project first, then its own, however it is spelled', () => {
    const { store, memories } = book()
    store.addProject(SITE)
    memories.save({ text: 'Tabs here.', projectPath: SITE })
    memories.save({ text: 'No em dashes.' })
    memories.save({ text: 'Spaces here.', projectPath: SHOP })
    expect(texts(memories.of(SITE))).toEqual(['No em dashes.', 'Tabs here.'])
    expect(texts(memories.of(SHOP))).toEqual(['No em dashes.', 'Spaces here.'])
    expect(texts(memories.of(path.resolve('/work/other')))).toEqual(['No em dashes.'])
    if (process.platform !== 'win32') return
    const otherwise = SITE.toUpperCase().replaceAll('\\', '/')
    expect(texts(memories.of(otherwise))).toEqual(['No em dashes.', 'Tabs here.'])
    // Saved under the project's own path, so a list grouped by path has one group.
    expect(memories.save({ text: 'Two.', projectPath: otherwise }).projectPath).toBe(SITE)
  })

  it.runIf(process.platform === 'win32')(
    'lists them under the path the project has now, also once it was added anew otherwise',
    () => {
      const { store, memories } = book()
      const lower = `${SITE[0]!.toLowerCase()}${SITE.slice(1)}`
      store.addProject(SITE)
      memories.save({ text: 'Tabs here.', projectPath: SITE })
      store.removeProject(SITE)
      store.addProject(lower)
      expect(memories.list().memories).toMatchObject([{ projectPath: lower }])
    },
  )

  it('looks each folder up once, however many sentences hold for it', () => {
    const { store } = book()
    const looked: string[] = []
    const memories = new MemoryBook({
      store,
      project: (folder) => (looked.push(folder), folder),
      folderGone: () => false,
      changed: () => {},
    })
    for (const text of ['One.', 'Two.', 'Three.'])
      for (const projectPath of [SITE, SHOP]) store.addMemory({ text, projectPath, at: 1 })
    expect(memories.of(SITE)).toHaveLength(3)
    expect(looked.sort()).toEqual([SHOP, SITE].sort())
  })

  it('has room for so many in each project and for every one, and never keeps one twice', () => {
    const { memories, told } = book()
    for (let at = 0; at < MEMORIES_MAX; at += 1) memories.save({ text: `E${at}` })
    for (let at = 0; at < MEMORIES_MAX; at += 1)
      memories.save({ text: `S${at}`, projectPath: SITE })
    expect(() => memories.save({ text: 'More' })).toThrow(/room for 20 that hold for every project/)
    expect(() => memories.save({ text: 'More', projectPath: SITE })).toThrow(/in each project/)
    const [first] = memories.of(SITE)
    expect(() => memories.save({ id: first!.id, text: 'E0', projectPath: SITE })).toThrow(/room/)
    // Other words take no more room, and what is there already is not kept again.
    memories.save({ id: first!.id, text: 'Other words' })
    const before = told.length
    expect(memories.save({ text: 'E1' }).id).toBe(memories.of(SITE)[1]!.id)
    expect(told).toHaveLength(before)
    memories.save({ text: 'More', projectPath: SHOP })
  })

  it('while off, tells nothing and keeps nothing new, and forgets nothing', () => {
    const { memories, told } = book()
    const made = memories.save({ text: 'No em dashes.' })
    memories.setOn(false)
    memories.setOn(false)
    expect(told).toHaveLength(2)
    expect(told.at(-1)).toMatchObject({ on: false, memories: [{ text: 'No em dashes.' }] })
    expect(memories.of(SITE)).toEqual([])
    expect(() => memories.save({ text: 'More' })).toThrow(/off/)
    memories.save({ id: made.id, text: 'No dashes.' })
    memories.setOn(true)
    expect(texts(memories.of(SITE))).toEqual(['No dashes.'])
  })

  it('keeps no key and no password, and says so without repeating it', () => {
    const { memories } = book()
    const secrets = [
      'The key is sk-proj-abcdefghijklmnop1234',
      'Use ghp_abcdefghijklmnopqrstuvwxyz0123456789 for pushes',
      'AKIAIOSFODNN7EXAMPLE is the account',
      'password: hunter2',
      'Passwort: hunter2',
      'Mot de passe : hunter2',
      'pwd=hunter',
      'My PIN is 4821',
      'The password for staging is hunter22',
      'api_key=abc',
      'Connect with postgres://me:hunter2@db.example.com/app',
      'Send Authorization: Bearer abc123def456',
      'Log in with Zk3v9Qp1Lm7Xw2Rt8Yb5Nc4D',
    ]
    for (const text of secrets) {
      let said = ''
      try {
        memories.save({ text })
      } catch (error) {
        said = String(error)
      }
      expect(said, text).toMatch(/looks like a key or a password/)
      expect(said).not.toMatch(/hunter|abc|AKIA/)
    }
    const made = memories.save({ text: 'The token is stored in .env, never print it' })
    expect(() => memories.save({ id: made.id, text: secrets[0]! })).toThrow(/looks like a key/)
    for (const text of [
      'Never commit secrets or passwords',
      'Use bearer tokens for the API',
      'Das Passwort steht in .env, zeig es nie',
      'Passwort: niemals in ein Log schreiben',
      'The max token count is 200000',
      'Pin TypeScript, it is 5.9.3',
      'Always run src/app.test.ts first',
      'Our docs are at https://docs.example.com/guide/v2',
      'We use createOpenCodeHistorySourceForTests here',
    ])
      expect(memories.save({ text }).text).toBe(text)
  })

  it('says which project’s folder is gone', () => {
    const { memories, told, gone } = book()
    memories.foldersChanged()
    memories.save({ text: 'No em dashes.' })
    memories.foldersChanged()
    expect(told).toHaveLength(1)
    memories.save({ text: 'Tabs here.', projectPath: SITE })
    expect(memories.folders()).toEqual([SITE])
    gone.push(SITE)
    memories.foldersChanged()
    expect(told.at(-1)!.memories.map((one) => one.folderGone)).toEqual([undefined, true])
  })
})

describe('where they are kept', () => {
  it('never gives an id twice, also after a restart', () => {
    const file = databaseFile()
    const first = new Store(file)
    const { id } = first.addMemory({ text: 'One', at: 1 })
    first.removeMemory(id)
    first.setMemoryOn(false)
    first.close()
    const again = new Store(file)
    cleanups.push(() => again.close())
    expect(again.memoryOn()).toBe(false)
    expect(again.addMemory({ text: 'Two', projectPath: SITE, at: 2 })).toEqual({
      id: id + 1,
      text: 'Two',
      projectPath: SITE,
      createdAt: 2,
      changedAt: 2,
    })
  })

  it('opens a database from before there were any', () => {
    const file = databaseFile()
    const before = new Store(file)
    const chat = { projectPath: SITE, provider: 'codex' as const, title: 'Chat', pinned: false }
    before.addThread({ ...chat, id: 'chat', createdAt: 1 })
    before.close()
    const old = new DatabaseSync(file)
    old.exec('DROP TABLE memories; ALTER TABLE threads DROP COLUMN memory_told')
    old.close()
    const store = new Store(file)
    cleanups.push(() => store.close())
    expect(store.memories()).toEqual([])
    expect(store.memoryOn()).toBe(true)
    // Its chats were never told anything, and can be from now on.
    expect(store.told('chat', 'memory')).toBe('')
    store.noteTold('chat', { memory: 'abc' })
    expect(store.told('chat', 'memory')).toBe('abc')
  })

  it('outlives the chat it was said in, and its project on the list', () => {
    const store = new Store(':memory:')
    store.addProject(SITE)
    store.addThread({
      id: 'chat',
      projectPath: SITE,
      provider: 'codex',
      title: 'Chat',
      pinned: false,
      createdAt: 1,
    })
    store.addMemory({ text: 'Tabs here.', projectPath: SITE, threadId: 'chat', at: 1 })
    expect(store.memories()).toMatchObject([{ threadId: 'chat' }])
    store.deleteThread('chat')
    store.removeProject(SITE)
    expect(store.memories()).toMatchObject([{ text: 'Tabs here.', projectPath: SITE }])
    expect(store.memories()[0]!.threadId).toBeUndefined()
  })

  it('names no chat that was deleted the way the window deletes one', () => {
    const store = new Store(':memory:')
    const chat = { projectPath: SITE, provider: 'codex' as const, title: 'Chat', pinned: false }
    store.addThread({ ...chat, id: 'chat', createdAt: 1 })
    store.addThread({ ...chat, id: 'other', createdAt: 1 })
    store.addMemory({ text: 'Tabs here.', projectPath: SITE, threadId: 'chat', at: 1 })
    store.addMemory({ text: 'No em dashes.', threadId: 'other', at: 1 })
    store.beginThreadDelete('chat')
    expect(store.memories().map((one) => one.threadId)).toEqual([undefined, 'other'])
  })

  it('goes with a checkout that turns out to be a project’s', () => {
    const store = new Store(':memory:')
    const checkout = path.resolve('/work/checkouts/site-1')
    store.addProject(SITE)
    store.addProject(checkout)
    store.addMemory({ text: 'Tabs here.', projectPath: checkout, at: 1 })
    store.addMemory({ text: 'No em dashes.', at: 1 })
    store.mergeCheckoutProject(checkout, SITE)
    expect(store.memories().map((one) => one.projectPath)).toEqual([SITE, undefined])
  })
})
