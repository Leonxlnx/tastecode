import { describe, expect, it } from 'vitest'
import { CONTEXT_FILES_MAX, CONTEXT_TEXT_MAX } from './contexts.js'
import { FOLDER_NAME_MAX } from './folders.js'
import { channels, methods } from './protocol.js'

const folder = { id: 'f1', name: 'Clients', createdAt: 1 }

describe('a folder of projects', () => {
  const save = methods['folders.save'].params

  it('has a name of one line', () => {
    expect(save.parse({ name: '  Kunden 🗂 ' })).toEqual({ name: 'Kunden 🗂' })
    expect(save.safeParse({ name: 'a'.repeat(FOLDER_NAME_MAX) }).success).toBe(true)
    for (const name of ['', '  ', 'a\nb', 'a\u2028b', 'a'.repeat(FOLDER_NAME_MAX + 1)])
      expect(save.safeParse({ name }).success).toBe(false)
  })

  it('is made without an id, and changed with one', () => {
    // When it was made is the server's to say.
    expect(save.parse({ ...folder, parentId: 'f0', icon: 'rocket', color: 'blue' })).toEqual({
      id: 'f1',
      name: 'Clients',
      parentId: 'f0',
      icon: 'rocket',
      color: 'blue',
    })
  })

  it('moves into a folder or to the top, itself or the projects named', () => {
    const move = methods['folders.move'].params
    for (const asked of [
      { folderId: 'f1', into: null },
      { folderId: 'f1', into: 'f2', before: 'f3' },
      { projectPaths: ['/w/a', '/w/b'], into: 'f1' },
    ])
      expect(move.parse(asked)).toEqual(asked)
    for (const asked of [{ folderId: 'f1' }, { projectPaths: [], into: 'f1' }, { into: 'f1' }])
      expect(move.safeParse(asked).success).toBe(false)
  })

  it('comes with the others and the projects in them', () => {
    const all = {
      folders: [folder, { ...folder, id: 'f2', parentId: 'f1' }],
      places: [{ projectPath: '/w/a', folderId: 'f2' }],
    }
    expect(methods['folders.list'].result.parse(all)).toEqual(all)
    expect(channels['folders.changed'].parse(all)).toEqual(all)
  })
})

describe('the context of a place', () => {
  const save = methods['contexts.save'].params
  const place = { projectPath: '/w/a' }

  it('is about one project or one folder', () => {
    expect(save.parse({ place, text: ' A shop. ', files: ['/w/a/README.md'] })).toEqual({
      place,
      text: 'A shop.',
      files: ['/w/a/README.md'],
    })
    expect(save.safeParse({ place: { folderId: 'f1' }, text: '', files: [] }).success).toBe(true)
    for (const wrong of [{}, { projectPath: '' }, { projectPath: '/w/a', folderId: 'f1' }])
      expect(save.safeParse({ place: wrong, text: 'x', files: [] }).success).toBe(false)
  })

  it('has lines, but no more than every agent can be told', () => {
    const text = (words: string) => save.safeParse({ place, text: words, files: [] }).success
    expect(text('one\ntwo')).toBe(true)
    expect(text('a'.repeat(CONTEXT_TEXT_MAX))).toBe(true)
    expect(text('a'.repeat(CONTEXT_TEXT_MAX + 1))).toBe(false)
    const files = (list: string[]) => save.safeParse({ place, text: '', files: list }).success
    expect(files(Array.from({ length: CONTEXT_FILES_MAX }, (_, at) => `/w/${at}`))).toBe(true)
    expect(files(Array.from({ length: CONTEXT_FILES_MAX + 1 }, (_, at) => `/w/${at}`))).toBe(false)
    expect(files(['/w/a\n/w/b'])).toBe(false)
  })

  it('comes with every other one', () => {
    const all = { contexts: [{ place, text: 'A shop.', files: [], changedAt: 1 }] }
    expect(methods['contexts.list'].result.parse(all)).toEqual(all)
    expect(channels['contexts.changed'].parse(all)).toEqual(all)
  })
})
