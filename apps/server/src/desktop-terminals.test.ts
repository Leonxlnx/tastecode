import { expect, it, vi } from 'vitest'
import { DesktopTerminals } from './desktop-terminals.js'

it('waits until the desktop has ended the terminals in a folder', async () => {
  const send = vi.fn()
  const terminals = new DesktopTerminals(send)
  const ended = vi.fn()
  const waiting = terminals.endIn('/trees/a').then(ended)
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: 'harness:endTerminals',
    seq: 1,
    folder: '/trees/a',
  })
  terminals.ended(7)
  await Promise.resolve()
  expect(ended).not.toHaveBeenCalled()
  terminals.ended(1)
  await waiting
  expect(ended).toHaveBeenCalledOnce()
})

it('goes on without an answer', async () => {
  await new DesktopTerminals(() => {}, 5).endIn('/trees/a')
  await new DesktopTerminals(() => {
    throw new Error('channel closed')
  }).endIn('/trees/a')
})
