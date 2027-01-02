import type { FoldersState, HostMessage } from '@yolren/contracts'
import { expect, it } from 'vitest'
import { createConnection } from '../core/connection'
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createFoldersService } from './service'

function setup(resolver: TestRequestResolver) {
  const asked: [string, unknown][] = []
  const transport = new TestTransport((method, params) => {
    asked.push([method, params])
    return resolver(method, params)
  })
  const connection = createConnection(transport)
  const said: FoldersState[] = []
  const folders = createFoldersService({
    connection,
    emit: (message: HostMessage) => {
      if (message.type === 'folders.state') said.push(message.state)
    },
  })
  connection.connect()
  return { transport, folders, asked, last: () => said.at(-1)! }
}
const settle = async () => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve()
}
const LIST = {
  folders: [
    { id: 'f1', name: 'Clients', color: 'blue', createdAt: 1 },
    { id: 'f2', name: 'Bakery', parentId: 'f1', createdAt: 2 },
  ],
  places: [{ projectPath: 'E:/shop', folderId: 'f2' }],
}
const CONTEXTS = {
  contexts: [
    { place: { folderId: 'f1' }, text: 'In German.', files: [], changedAt: 1 },
    { place: { projectPath: 'E:/shop' }, text: '', files: ['E:/shop/plan.md'], changedAt: 1 },
  ],
}
const lists: TestRequestResolver = (method) =>
  method === 'folders.list'
    ? LIST
    : method === 'contexts.list'
      ? CONTEXTS
      : method === 'folders.save'
        ? { ...LIST.folders[0]!, id: 'f9' }
        : {}

it('reads the folders, what is in them and what holds there', async () => {
  const t = setup(lists)
  t.folders.handle({ type: 'folders.watch' })
  await settle()
  expect(t.last()).toEqual({
    known: true,
    available: true,
    folders: [
      { id: 'f1', name: 'Clients', color: 'blue' },
      { id: 'f2', name: 'Bakery', parent: 'f1' },
    ],
    places: { 'E:/shop': 'f2' },
    contexts: [
      { of: { folder: 'f1' }, text: 'In German.', files: [] },
      { of: { project: 'E:/shop' }, text: '', files: ['E:/shop/plan.md'] },
    ],
    answered: 0,
  })
  t.transport.emit('folders.changed', { folders: [], places: [] })
  expect(t.last()).toMatchObject({ folders: [], places: {} })
  t.transport.emit('contexts.changed', { contexts: [] })
  expect(t.last().contexts).toEqual([])
})

it('makes a folder with projects in it, and says which one it is', async () => {
  const t = setup(lists)
  t.folders.handle({ type: 'folders.watch' })
  await settle()
  t.folders.handle({
    type: 'folders.save',
    folder: { name: 'New folder', parent: 'f1' },
    projects: ['E:/shop'],
    ask: 7,
  })
  await settle()
  expect(t.asked.slice(-2)).toEqual([
    ['folders.save', { name: 'New folder', parentId: 'f1' }],
    ['folders.move', { projectPaths: ['E:/shop'], into: 'f9' }],
  ])
  expect(t.last()).toMatchObject({ answered: 1, made: { ask: 7, id: 'f9' } })
})

it('moves, removes, and keeps a context', async () => {
  const t = setup(lists)
  t.folders.handle({ type: 'folders.watch' })
  await settle()
  t.folders.handle({ type: 'folders.move', folder: 'f2', into: null, before: 'f1' })
  t.folders.handle({ type: 'folders.place', projects: ['E:/shop'], into: null })
  t.folders.handle({ type: 'folders.remove', folder: 'f2' })
  t.folders.handle({
    type: 'folders.context',
    context: { of: { project: 'E:/shop' }, text: 'A shop.', files: [] },
    ask: 3,
  })
  await settle()
  expect(t.asked.slice(-4)).toEqual([
    ['folders.move', { folderId: 'f2', into: null, before: 'f1' }],
    ['folders.move', { projectPaths: ['E:/shop'], into: null }],
    ['folders.remove', { id: 'f2' }],
    ['contexts.save', { place: { projectPath: 'E:/shop' }, text: 'A shop.', files: [] }],
  ])
  expect(t.last()).toMatchObject({ answered: 4, saved: 3 })
})

it('says why something was refused, and answers it all the same', async () => {
  const t = setup((method, params) => {
    if (method === 'contexts.save') throw new Error('This looks like it has a key in it.')
    return lists(method, params)
  })
  t.folders.handle({ type: 'folders.watch' })
  await settle()
  t.folders.handle({
    type: 'folders.context',
    context: { of: { folder: 'f1' }, text: 'x', files: [] },
    ask: 5,
  })
  await settle()
  expect(t.last()).toMatchObject({
    answered: 1,
    failed: { n: 1, ask: 5, why: 'This looks like it has a key in it.' },
  })
})

it('offers none where the server does not know them', async () => {
  const t = setup(() => {
    throw new Error('unknown method: folders.list')
  })
  t.folders.handle({ type: 'folders.watch' })
  await settle()
  expect(t.last()).toMatchObject({ known: true, available: false, folders: [] })
})
