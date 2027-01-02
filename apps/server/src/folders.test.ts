import {
  FOLDER_DEPTH_MAX,
  FOLDERS_MAX,
  type Contexts,
  type ProjectFolders,
} from '@harness/contracts'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ContextBook } from './contexts.js'
import { FolderBook } from './folders.js'
import { Store } from './store.js'

const root = path.resolve('/w')
const at = (name: string) => path.join(root, name)

let store: Store
let folders: FolderBook
let contexts: ContextBook
let told: ProjectFolders[]
let toldContexts: Contexts[]

beforeEach(() => {
  store = new Store(':memory:')
  told = []
  toldContexts = []
  // `APP` is another spelling of `app`.
  const projects = () => (folder: string) =>
    folder.endsWith('APP') ? folder.replace('APP', 'app') : folder
  folders = new FolderBook({
    table: store.projectFolders,
    projects,
    changed: (list) => told.push(list),
  })
  contexts = new ContextBook({
    table: store.projectFolders,
    projects,
    nameOf: (projectPath) => path.basename(projectPath),
    around: (projectPath) => folders.around(projectPath),
    changed: (list) => toldContexts.push(list),
  })
})
afterEach(() => store.close())

const make = (name: string, parentId?: string) => folders.save({ name, parentId }).id
/** The folders as a tree of names. */
const tree = (parentId?: string): unknown[] =>
  folders
    .list()
    .folders.filter((one) => one.parentId === parentId)
    .map((one) => {
      const inside = tree(one.id)
      return inside.length ? [one.name, inside] : one.name
    })

describe('the folders projects are kept in', () => {
  it('go inside of folders, each new one behind the others', () => {
    const work = make('Work')
    make('Play')
    make('Clients', work)
    make('Internal', work)
    expect(tree()).toEqual([['Work', ['Clients', 'Internal']], 'Play'])
    expect(told).toHaveLength(4)
    expect(told.at(-1)).toEqual(folders.list())
  })

  it('are renamed and dressed where they are', () => {
    const work = make('Work')
    const clients = make('Clients', work)
    make('Internal', work)
    folders.save({ id: clients, name: 'Kunden', icon: 'rocket', color: 'blue' })
    expect(tree()).toEqual([['Work', ['Kunden', 'Internal']]])
    expect(folders.list().folders.find((one) => one.id === clients)).toMatchObject({
      name: 'Kunden',
      parentId: work,
      icon: 'rocket',
      color: 'blue',
    })
    folders.save({ id: clients, name: 'Kunden' })
    expect(folders.list().folders.find((one) => one.id === clients)).not.toHaveProperty('icon')
    expect(() => folders.save({ id: 'gone', name: 'x' })).toThrow('not there any more')
  })

  it('move with everything in them, before another one or behind all', () => {
    const [a, b, c] = [make('A'), make('B'), make('C')]
    make('In A', a)
    folders.move(c, null, a)
    expect(tree()).toEqual(['C', ['A', ['In A']], 'B'])
    folders.move(a, b)
    expect(tree()).toEqual(['C', ['B', [['A', ['In A']]]]])
    folders.move(a, null)
    expect(tree()).toEqual(['C', 'B', ['A', ['In A']]])
  })

  it('never go into themselves, and only so deep', () => {
    const levels = [make('1')]
    while (levels.length < FOLDER_DEPTH_MAX)
      levels.push(make(String(levels.length + 1), levels.at(-1)))
    expect(() => make('too deep', levels.at(-1))).toThrow('levels deep')
    expect(() => folders.move(levels[0]!, levels[2]!)).toThrow('into itself')
    expect(() => folders.move(levels[0]!, levels[0]!)).toThrow('into itself')
    // It would fit alone, but not with what is in it.
    const pair = make('pair')
    make('inside', pair)
    expect(() => folders.move(pair, levels[2]!)).toThrow('levels deep')
    folders.move(pair, levels[1]!)
    expect(() => make('x', 'gone')).toThrow('not there any more')
    expect(() => folders.move(pair, 'gone')).toThrow('not there any more')
  })

  it('have an end', () => {
    for (let n = 0; n < FOLDERS_MAX; n += 1) make(`${n}`)
    expect(() => make('one more')).toThrow(`room for ${FOLDERS_MAX}`)
  })

  it('hold projects, each in one of them, whatever the spelling', () => {
    const [work, play] = [make('Work'), make('Play')]
    const clients = make('Clients', work)
    folders.place([at('app'), at('site')], clients)
    expect(folders.around(at('APP')).map((one) => one.name)).toEqual(['Work', 'Clients'])
    folders.place([at('APP')], play)
    expect(folders.list().places).toEqual([
      { projectPath: at('app'), folderId: play },
      { projectPath: at('site'), folderId: clients },
    ])
    folders.place([at('app')], null)
    expect(folders.around(at('app'))).toEqual([])
    expect(() => folders.place([at('app')], 'gone')).toThrow('not there any more')
  })

  it('leave what was in them where they were', () => {
    const first = make('First')
    const work = make('Work')
    make('Last')
    const clients = make('Clients', work)
    make('Internal', work)
    folders.place([at('app')], work)
    folders.place([at('site')], clients)
    folders.remove(work)
    expect(tree()).toEqual(['First', 'Clients', 'Internal', 'Last'])
    expect(folders.list().places).toEqual([{ projectPath: at('site'), folderId: clients }])
    folders.move(clients, first)
    folders.remove(clients)
    expect(folders.list().places).toEqual([{ projectPath: at('site'), folderId: first }])
    const before = told.length
    folders.remove('gone')
    expect(told).toHaveLength(before)
  })

  it('keep a project that is a checkout of another one with that one', () => {
    const [work, play] = [make('Work'), make('Play')]
    for (const name of ['app', 'copy', 'other']) store.addProject(at(name))
    folders.place([at('copy')], work)
    store.mergeCheckoutProject(at('copy'), at('app'))
    expect(folders.list().places).toEqual([{ projectPath: at('app'), folderId: work }])
    folders.place([at('other')], play)
    store.mergeCheckoutProject(at('other'), at('app'))
    expect(folders.list().places).toEqual([{ projectPath: at('app'), folderId: work }])
  })
})

describe('the context of a project', () => {
  const save = (place: { projectPath: string } | { folderId: string }, text: string, files = []) =>
    contexts.save({ place, text, files })

  it('is that of every folder around it, and then its own', () => {
    const work = make('Work')
    const clients = make('Clients', work)
    folders.place([at('app')], clients)
    save({ projectPath: at('app') }, 'A shop.')
    save({ folderId: work }, 'We bill by the hour.')
    expect(contexts.of(at('APP'))).toEqual([
      { kind: 'folder', name: 'Work', text: 'We bill by the hour.', files: [] },
      { kind: 'project', name: 'app', text: 'A shop.', files: [] },
    ])
    expect(contexts.of(at('site'))).toEqual([])
    // It follows the project.
    folders.place([at('app')], null)
    expect(contexts.of(at('app'))).toHaveLength(1)
  })

  it('is replaced as a whole, and gone without words and files', () => {
    const files = [at('app/README.md'), at('app/README.md')]
    contexts.save({ place: { projectPath: at('app') }, text: 'A shop.', files })
    expect(contexts.list().contexts).toMatchObject([
      { place: { projectPath: at('app') }, text: 'A shop.', files: [at('app/README.md')] },
    ])
    save({ projectPath: at('APP') }, 'A bakery.')
    expect(contexts.list().contexts).toMatchObject([{ text: 'A bakery.', files: [] }])
    save({ projectPath: at('app') }, '')
    expect(contexts.list().contexts).toEqual([])
    expect(toldContexts).toHaveLength(3)
  })

  it('names the files of a chat in a checkout of its own where that one has them', () => {
    const disk = mkdtempSync(path.join(tmpdir(), 'context-'))
    try {
      const [project, checkout] = [path.join(disk, 'site'), path.join(disk, 'copy')]
      mkdirSync(path.join(checkout, 'docs'), { recursive: true })
      writeFileSync(path.join(checkout, 'docs/brief.md'), '')
      const files = [
        path.join(project, 'docs/brief.md'),
        path.join(project, 'new.md'),
        path.join(disk, 'site-notes.md'),
      ]
      contexts.save({ place: { projectPath: project }, text: '', files })
      expect(contexts.of(project)[0]?.files).toEqual(files)
      expect(contexts.of(project, checkout)[0]?.files).toEqual([
        path.join(checkout, 'docs/brief.md'),
        files[1],
        files[2],
      ])
    } finally {
      rmSync(disk, { recursive: true, force: true })
    }
  })

  it('is told anew when the projects are others now, if there is any', () => {
    contexts.projectsChanged()
    folders.projectsChanged()
    expect([told.length, toldContexts.length]).toEqual([0, 0])
    save({ projectPath: at('app') }, 'A shop.')
    folders.place([at('app')], make('Work'))
    const before = [told.length, toldContexts.length]
    contexts.projectsChanged()
    folders.projectsChanged()
    expect([told.length, toldContexts.length]).toEqual(before.map((n) => n + 1))
  })

  it('is not kept with a key in it, for no folder, and not with half a path', () => {
    const place = { projectPath: at('app') }
    expect(() => save(place, 'A shop.\nThe password is hunter2222')).toThrow('Line 2 looks like')
    expect(() => save({ folderId: 'gone' }, 'x')).toThrow('not there any more')
    expect(() => contexts.save({ place, text: '', files: ['README.md'] })).toThrow('whole path')
    expect(contexts.list().contexts).toEqual([])
  })

  it('goes with its folder', () => {
    const work = make('Work')
    save({ folderId: work }, 'We bill by the hour.')
    folders.remove(work)
    expect(contexts.list().contexts).toEqual([])
  })
})
