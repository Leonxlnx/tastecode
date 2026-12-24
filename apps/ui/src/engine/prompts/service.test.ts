import type { HostMessage, PromptsState, SavedPrompt } from '@yolren/contracts'
import { expect, it } from 'vitest'
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import { createPromptsService } from './service'

function setup(resolver: TestRequestResolver) {
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const said: PromptsState[] = []
  const prompts = createPromptsService({
    connection,
    emit: (message: HostMessage) => {
      if (message.type === 'prompts.state') said.push(message.prompts)
    },
  })
  connection.connect()
  return { transport, prompts, last: () => said.at(-1)! }
}
const settle = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}
const REVIEW: SavedPrompt = { id: 'p1', name: 'Review', text: 'Review the diff.' }

it('reads the saved prompts, keeps a new one and hears of a change elsewhere', async () => {
  const t = setup((method) =>
    method === 'savedPrompts.list'
      ? { prompts: [REVIEW] }
      : { id: 'p2', name: 'Tests', text: 'Run the tests.' },
  )
  t.prompts.handle({ type: 'prompts.watch' })
  await settle()
  expect(t.last()).toEqual({ known: true, available: true, list: [REVIEW] })
  t.prompts.handle({ type: 'prompts.save', prompt: { name: 'Tests', text: 'Run the tests.' } })
  expect(t.last().saving).toBe(true)
  await settle()
  expect(t.last()).toMatchObject({ list: [{ id: 'p1' }, { id: 'p2' }] })
  expect(t.last().saving).toBeUndefined()
  t.transport.emit('savedPrompts.changed', { prompts: [] })
  expect(t.last().list).toEqual([])
})

it('says nothing more of a first read that failed once the prompts are here', async () => {
  let busy = true
  const t = setup(() => {
    if (busy) throw new Error('The database is busy.')
    return { prompts: [REVIEW] }
  })
  t.prompts.handle({ type: 'prompts.watch' })
  await settle()
  expect(t.last().failed).toBe('The database is busy.')
  busy = false
  t.transport.emitState('reconnecting')
  t.transport.emitState('open')
  await settle()
  expect(t.last()).toEqual({ known: true, available: true, list: [REVIEW] })
})

it('says why a save did not happen, and offers none where the server keeps none', async () => {
  const t = setup((method) => {
    if (method === 'savedPrompts.list') return { prompts: [REVIEW] }
    throw new Error('There is room for 200 saved prompts. Remove one first.')
  })
  t.prompts.handle({ type: 'prompts.watch' })
  await settle()
  t.prompts.handle({ type: 'prompts.save', prompt: { name: 'A', text: 'B' } })
  await settle()
  expect(t.last()).toMatchObject({ list: [REVIEW], failed: expect.stringContaining('room for') })

  const old = setup(() => {
    throw new Error('Unknown method: savedPrompts.list')
  })
  old.prompts.handle({ type: 'prompts.watch' })
  await settle()
  expect(old.last()).toEqual({ known: true, available: false, list: [] })
})
