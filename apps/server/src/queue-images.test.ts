import { expect, it, vi } from 'vitest'
import { QueueImages } from './queue-images.js'
import type { KeptAttachments } from './uploaded-attachment.js'

it('resumes after a lost reply and writes only the complete picture', async () => {
  const save = vi.fn(async () => 'saved')
  const files = { save } as unknown as KeptAttachments
  const uploads = new QueueImages()
  const send = (offset: number, data: string, last = false) =>
    uploads.append(files, 'photo.jpg', 'id', offset, data, last)
  await send(0, 'YWJj')
  expect(await send(0, 'YWJj')).toEqual({ path: '', next: 4 })
  expect(save).not.toHaveBeenCalled()
  expect(await send(4, 'ZA==', true)).toEqual({ path: 'saved', next: 8 })
  expect(save).toHaveBeenCalledWith({ name: 'photo.jpg', data: 'YWJjZA==' })
  await expect(send(0, 'a'.repeat(131076))).rejects.toThrow('25 MB')
  await expect(send(0, '../.')).rejects.toThrow('Invalid')
})
