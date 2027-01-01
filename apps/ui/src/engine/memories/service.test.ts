import type { HostMessage, MemoriesState } from '@yolren/contracts'
import { expect, it } from 'vitest'
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import { createMemoriesService } from './service'

function setup(resolver: TestRequestResolver) {
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const said: MemoriesState[] = []
  const memories = createMemoriesService({
    connection,
    emit: (message: HostMessage) => {
      if (message.type === 'memories.state') said.push(message.memories)
    },
  })
  connection.connect()
  return { transport, memories, last: () => said.at(-1)! }
}
const settle = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}
const kept = (id: number, text: string, projectPath?: string) => ({
  id,
  text,
  createdAt: 1,
  changedAt: 1,
  ...(projectPath ? { projectPath } : {}),
})
const SHORT = kept(1, 'Keep answers short.')
const DASHES = kept(2, 'No em dashes.', 'E:/app')

it('reads what is remembered, and takes each push as the whole of it', async () => {
  const t = setup(() => ({ on: true, memories: [SHORT, { ...DASHES, folderGone: true }] }))
  t.memories.handle({ type: 'memories.watch' })
  await settle()
  expect(t.last()).toEqual({
    known: true,
    available: true,
    on: true,
    list: [
      { id: 1, text: 'Keep answers short.' },
      { id: 2, text: 'No em dashes.', project: 'E:/app', gone: true },
    ],
  })
  t.transport.emit('memories.changed', { on: false, memories: [DASHES] })
  expect(t.last()).toMatchObject({ on: false, list: [{ id: 2, project: 'E:/app' }] })
})

it('keeps one, moves one and removes one, and asks for what it was told', async () => {
  const t = setup((method, params) =>
    method === 'memories.list'
      ? { on: true, memories: [SHORT] }
      : method === 'memories.save'
        ? kept(
            (params as { id?: number }).id ?? 3,
            (params as { text: string }).text,
            (params as { projectPath?: string }).projectPath,
          )
        : {},
  )
  t.memories.handle({ type: 'memories.watch' })
  await settle()
  t.memories.handle({
    type: 'memories.save',
    memory: { text: 'Use pnpm.', project: 'E:/app' },
  })
  expect(t.last().saving).toBe(true)
  await settle()
  expect(t.last().saving).toBeUndefined()
  expect(t.last().list).toEqual([
    { id: 1, text: 'Keep answers short.' },
    { id: 3, text: 'Use pnpm.', project: 'E:/app' },
  ])
  // Without a project it holds for every one.
  t.memories.handle({ type: 'memories.save', memory: { id: 3, text: 'Use pnpm.' } })
  await settle()
  expect(t.last().list[1]).toEqual({ id: 3, text: 'Use pnpm.' })
  t.memories.handle({ type: 'memories.remove', memory: 1 })
  await settle()
  expect(t.last().list.map((one) => one.id)).toEqual([3])
  t.memories.handle({ type: 'memories.switch', on: false })
  await settle()
  expect(t.last().on).toBe(false)
  expect(t.transport.requests.filter(({ method }) => method !== 'memories.list')).toMatchObject([
    { method: 'memories.save', params: { text: 'Use pnpm.', projectPath: 'E:/app' } },
    { method: 'memories.save', params: { id: 3, text: 'Use pnpm.' } },
    { method: 'memories.remove', params: { id: 1 } },
    { method: 'memories.setOn', params: { on: false } },
  ])
})

it('says which one was refused and why, until the next thing is asked', async () => {
  const t = setup((method) => {
    if (method === 'memories.save')
      throw new Error('There is room for 20 in each project. Remove one first.')
    return { on: true, memories: [SHORT] }
  })
  t.memories.handle({ type: 'memories.watch' })
  await settle()
  t.memories.handle({
    type: 'memories.save',
    memory: { id: 1, text: 'Keep answers short.', project: 'E:/app' },
  })
  await settle()
  expect(t.last().failed).toEqual({
    what: 'save',
    id: 1,
    why: 'There is room for 20 in each project. Remove one first.',
  })
  expect(t.last().list).toEqual([{ id: 1, text: 'Keep answers short.' }])
  t.memories.handle({ type: 'memories.switch', on: true })
  expect(t.last().failed).toBeUndefined()
})

it('offers none where the server keeps none, and reads again after a read that failed', async () => {
  const old = setup(() => {
    throw new Error('Unknown method: memories.list')
  })
  old.memories.handle({ type: 'memories.watch' })
  await settle()
  expect(old.last()).toEqual({ known: true, available: false, on: true, list: [] })

  let busy = true
  const t = setup(() => {
    if (busy) throw new Error('The database is busy.')
    return { on: true, memories: [] }
  })
  t.memories.handle({ type: 'memories.watch' })
  await settle()
  expect(t.last()).toMatchObject({ known: false, failed: { what: 'read' } })
  busy = false
  t.memories.handle({ type: 'memories.watch' })
  await settle()
  expect(t.last()).toEqual({ known: true, available: true, on: true, list: [] })
})
