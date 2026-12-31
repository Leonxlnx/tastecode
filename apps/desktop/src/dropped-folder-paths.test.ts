import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  droppedThings,
  MAX_DROPPED_PROJECT_PATHS,
  parseDroppedPaths,
} from './dropped-folder-paths.js'

let root: string
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'tastecode-folder-drop-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

describe('droppedThings', () => {
  it('says what each thing is, in the order they came', async () => {
    const first = path.join(root, 'first')
    const inside = path.join(first, 'inside')
    const file = path.join(root, 'notes.txt')
    await mkdir(inside, { recursive: true })
    await writeFile(file, 'not a project folder')

    // A folder inside another one is a folder of its own.
    await expect(
      droppedThings([inside, file, path.join(root, 'gone'), first, '']),
    ).resolves.toEqual([
      { name: 'inside', folder: inside },
      { name: 'notes.txt', why: 'file' },
      { name: 'gone', why: 'missing' },
      { name: 'first', folder: first },
      // Dragged out of an app: it has no path.
      { name: '', why: 'file' },
    ])
  })

  it('calls a drive by its letter', async () => {
    const drive = path.parse(root).root
    const [thing] = await droppedThings([drive])
    expect(thing).toEqual({
      name: process.platform === 'win32' ? drive[0] + ':' : '/',
      folder: drive,
    })
  })

  it('opens what a shortcut leads to, by that folder’s own name', async () => {
    const folder = path.join(root, 'project')
    const link = path.join(root, 'To the project.lnk')
    const broken = path.join(root, 'Old.lnk')
    const words = path.join(root, 'notes.lnk')
    await mkdir(folder)
    for (const one of [link, broken, words]) await writeFile(one, '')
    const targets = new Map([
      [link, folder],
      [broken, path.join(root, 'moved away')],
      [words, link],
    ])
    await expect(
      droppedThings([link, broken, words], { shortcut: (file) => targets.get(file) }),
    ).resolves.toEqual([
      { name: 'project', folder },
      { name: 'Old.lnk', why: 'missing' },
      { name: 'notes.lnk', why: 'file' },
    ])
  })

  it('follows a link in the file system', async () => {
    const folder = path.join(root, 'project')
    const link = path.join(root, 'link')
    await mkdir(folder)
    await symlink(folder, link, 'junction')
    await expect(droppedThings([link])).resolves.toEqual([{ name: 'link', folder: link }])
  })

  it('does not wait for a drive or a server that never answers', async () => {
    const [thing] = await droppedThings([path.join(root, 'x')], { longest: 0 })
    // Whichever came first, the look or the time, it is no folder and says why.
    expect(['missing', 'unreadable']).toContain(thing!.why)
    expect(thing!.folder).toBeUndefined()
  })
})

describe('parseDroppedPaths', () => {
  it('takes a list of paths and nothing else', () => {
    expect(parseDroppedPaths(['/a', ''])).toEqual(['/a', ''])
    for (const bad of [undefined, '/a', [1], Array(MAX_DROPPED_PROJECT_PATHS + 1).fill('/a')])
      expect(parseDroppedPaths(bad)).toEqual([])
  })
})
