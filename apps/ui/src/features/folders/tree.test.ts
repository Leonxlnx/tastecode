import { expect, it } from 'vitest'
import type { ProjectFolder } from '@yolren/contracts'
import { targetOf } from './drag'
import {
  fitsInto,
  foldersIn,
  hasRoomIn,
  inOrder,
  levelsOf,
  newName,
  pathTo,
  withMoved,
} from './tree'

const folder = (id: string, parent?: string): ProjectFolder => ({
  id,
  name: id.toUpperCase(),
  ...(parent === undefined ? {} : { parent }),
})
// a > b > c, a > d, e
const all = [folder('a'), folder('b', 'a'), folder('c', 'b'), folder('d', 'a'), folder('e')]
const ids = (folders: readonly ProjectFolder[]) => folders.map((one) => one.id)

it('knows what is in what', () => {
  expect(ids(foldersIn(all, null))).toEqual(['a', 'e'])
  expect(ids(foldersIn(all, 'a'))).toEqual(['b', 'd'])
  expect(ids(pathTo(all, 'c'))).toEqual(['a', 'b', 'c'])
  expect(pathTo(all, 'gone')).toEqual([])
  expect(levelsOf(all, 'a')).toBe(3)
  expect(inOrder(all).map(({ folder, depth }) => `${depth}${folder.id}`)).toEqual([
    '0a',
    '1b',
    '2c',
    '1d',
    '0e',
  ])
})

it('ends where folders are in each other, whatever a server says', () => {
  const round = [folder('x', 'y'), folder('y', 'x')]
  expect(ids(pathTo(round, 'x'))).toEqual(['y', 'x'])
  expect(inOrder(round)).toEqual([])
})

it('puts a folder neither into itself nor deeper than four', () => {
  expect(fitsInto(all, 'a', 'a')).toBe(false)
  expect(fitsInto(all, 'a', 'c')).toBe(false)
  expect(fitsInto(all, 'e', 'c')).toBe(true)
  expect(fitsInto(all, 'a', 'e')).toBe(true)
  const deep = [...all, folder('f', 'e')]
  expect(fitsInto(deep, 'a', 'f')).toBe(false)
  expect(fitsInto(deep, 'a', null)).toBe(true)
  expect(hasRoomIn(all, 'c')).toBe(true)
  expect(hasRoomIn([...all, folder('g', 'c')], 'g')).toBe(false)
})

it('moves one before another or behind them all', () => {
  expect(ids(foldersIn(withMoved(all, 'e', 'a', 'd'), 'a'))).toEqual(['b', 'e', 'd'])
  expect(ids(foldersIn(withMoved(all, 'b', null), null))).toEqual(['a', 'e', 'b'])
  expect(withMoved(all, 'b', null).find((one) => one.id === 'b')).not.toHaveProperty('parent')
  expect(withMoved(all, 'gone', null)).toEqual(all)
})

it('names a new one as no other beside it is named', () => {
  expect(newName([], null)).toBe('New folder')
  const two = [
    { id: '1', name: 'New folder' },
    { id: '2', name: 'New folder 2' },
  ]
  expect(newName(two, null)).toBe('New folder 3')
  expect(newName(two, '1')).toBe('New folder')
})

it('says where a held folder would go, and nothing where it is already', () => {
  expect(targetOf(all, 'e', { folder: 'a', at: 'row' })).toEqual({ into: 'a' })
  expect(targetOf(all, 'e', { folder: 'd', at: 'edge' })).toEqual({ into: 'a', before: 'd' })
  expect(targetOf(all, 'b', { folder: 'a', at: 'inside' })).toBeNull()
  // Just before the next one is where it stands.
  expect(targetOf(all, 'b', { folder: 'd', at: 'edge' })).toBeNull()
  expect(targetOf(all, 'd', { folder: 'b', at: 'edge' })).toEqual({ into: 'a', before: 'b' })
  expect(targetOf(all, 'a', { folder: 'c', at: 'row' })).toBeNull()
  expect(targetOf(all, 'b', null)).toEqual({ into: null })
})

it('puts a held folder behind the last one too', () => {
  // Under them all, among the projects in none.
  expect(targetOf(all, 'a', null)).toEqual({ into: null, after: 'e' })
  expect(targetOf(all, 'e', null)).toBeNull()
  expect(targetOf(all, 'a', { folder: 'e', at: 'end' })).toEqual({ into: null, after: 'e' })
  expect(targetOf(all, 'b', { folder: 'd', at: 'end' })).toEqual({ into: 'a', after: 'd' })
  // With one below it: before that one, with the line where the pointer is.
  expect(targetOf(all, 'e', { folder: 'b', at: 'end' })).toEqual({
    into: 'a',
    before: 'd',
    after: 'b',
  })
  // It stands there already.
  expect(targetOf(all, 'd', { folder: 'b', at: 'end' })).toBeNull()
  expect(targetOf(all, 'b', { folder: 'b', at: 'end' })).toBeNull()
})
